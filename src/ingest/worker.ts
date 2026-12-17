/**
 * The per-repo ingest worker — the 8-step B1 verify-before-render contract.
 *
 * DR-035 § 4.B / amber-lighthouse Epic 2.2. SECURITY-CRITICAL.
 *
 * The hard binding (CTO + CISO independent refusals): "render-without-reverify"
 * is forbidden. This worker FAILS CLOSED — on ANY verification failure it
 * crashes with a structured {@link IngestReason} and writes NOTHING to staging.
 * The supervisor then marks the repo stale and the renderer keeps serving the
 * PRIOR good snapshot (never the unverified one).
 *
 * Ordering is load-bearing and enforced:
 *   1. fetch manifest
 *   2. OIDC issuer + subject + workflow_ref vs pinned allowlist
 *   3. Rekor inclusion proof, row-by-row
 *   4. DSSE signature, row-by-row
 *   5. kernel schema validation, row-by-row
 *   6. content-address each verified bundle by sha256
 *   7. emit snapshot + set last_known_good_ingested_at
 *   8. (any failure above) → crash with structured reason
 *
 * The snapshot is emitted ONLY after every row clears steps 3-6, so a tampered
 * row can never leave a half-written snapshot behind.
 */

import { canonicalJsonBytes } from './content-address.js';
import {
  type ContentStore,
  type IngestClock,
  type IngestRowFinding,
  type IngestSnapshot,
  type ManifestFetcher,
  type SigstoreVerifier,
  type SnapshotStore,
  VerifyFailure,
} from './interfaces.js';
import { isReportManifestShape } from './manifest.js';
import { checkOidcAllowlist, type PinnedSubjects } from './oidc-allowlist.js';
import {
  IngestCrash,
  type IngestReason,
  type IngestReasonCode,
  type IngestStep,
} from './reason.js';
import { validateEvidenceBundle } from './schema-validate.js';
import { checkGateResultBinding } from './gate-result-binding.js';
import { verifiedRekorLogIndices } from './rekor-anchor.js';
import { type GateRowStore } from './gate-row-store.js';

/** Everything a worker needs, all behind interfaces (deterministically testable). */
export interface IngestWorkerDeps {
  readonly fetcher: ManifestFetcher;
  readonly verifier: SigstoreVerifier;
  readonly contentStore: ContentStore;
  readonly snapshotStore: SnapshotStore;
  /**
   * Predicate-body sink. Verified bodies MUST be written before the snapshot
   * that makes those rows renderable is committed.
   */
  readonly gateRowStore: GateRowStore;
  readonly clock: IngestClock;
  /** The loaded pinned allowlist (`ingest/pinned-subjects.json`). */
  readonly pinned: PinnedSubjects;
}

function crash(
  repo: string,
  step: IngestStep,
  reasonCode: IngestReasonCode,
  detail: string,
  rowIndex?: number,
): never {
  const reason: IngestReason =
    rowIndex === undefined
      ? { repo, step, reasonCode, detail }
      : { repo, step, reasonCode, detail, rowIndex };
  throw new IngestCrash(reason);
}

/**
 * Map a {@link VerifyFailure.kind} to the correct crash step + reason code.
 * Step 3 (Rekor inclusion) and step 4 (DSSE signature) are distinct steps;
 * an identity mismatch surfaced by the cryptographic verifier is attributed to
 * step 4's DSSE check (the cert/identity binding lives with signature verify).
 */
function crashFromVerifyFailure(repo: string, rowIndex: number, failure: VerifyFailure): never {
  switch (failure.kind) {
    case 'rekor_inclusion':
      return crash(
        repo,
        'verify_rekor_inclusion',
        'rekor_inclusion_invalid',
        failure.message,
        rowIndex,
      );
    case 'dsse_signature':
      return crash(
        repo,
        'verify_dsse_signature',
        'dsse_signature_invalid',
        failure.message,
        rowIndex,
      );
    case 'identity_mismatch':
      return crash(
        repo,
        'verify_dsse_signature',
        'dsse_signature_invalid',
        failure.message,
        rowIndex,
      );
  }
}

/**
 * Run one ingest pass for `repo`. Resolves with the emitted snapshot on full
 * success; throws {@link IngestCrash} on any verification failure.
 *
 * This is the function each supervised `ingest_worker:<repo>` child runs.
 */
export async function runIngestWorker(
  repo: string,
  deps: IngestWorkerDeps,
): Promise<IngestSnapshot> {
  // --- Step 1: fetch manifest ---
  let manifestRaw: unknown;
  try {
    manifestRaw = await deps.fetcher.fetch(repo);
  } catch (err: unknown) {
    return crash(
      repo,
      'fetch_manifest',
      'manifest_unreachable',
      err instanceof Error ? err.message : String(err),
    );
  }
  if (!isReportManifestShape(manifestRaw)) {
    return crash(
      repo,
      'fetch_manifest',
      'manifest_malformed',
      'manifest failed structural shape check',
    );
  }
  const manifest = manifestRaw;
  // Claimed signing metadata alone is not evidence: an empty manifest performs
  // no row verification and must never replace a last-known-good snapshot.
  if (manifest.rows.length === 0) {
    return crash(
      repo,
      'fetch_manifest',
      'manifest_malformed',
      'manifest contains no evidence rows',
    );
  }

  // --- Step 2: OIDC issuer + subject + workflow_ref vs pinned allowlist ---
  const oidc = checkOidcAllowlist(deps.pinned, repo, manifest.signing);
  if (!oidc.ok) {
    return crash(repo, 'verify_oidc', oidc.code, oidc.detail);
  }

  // Verify each row through steps 3, 4, 5, 6. Accumulate content keys; emit only
  // after ALL rows clear (verify-before-render — no partial snapshot on failure).
  const bundleKeys: string[] = [];
  const rowFindings: IngestRowFinding[] = [];
  const verifiedGateRows: {
    readonly bundleKey: string;
    readonly bodies: readonly unknown[];
    readonly evidencePayload?: unknown;
    readonly rekorLogIndices: readonly number[];
  }[] = [];

  for (let i = 0; i < manifest.rows.length; i++) {
    const row = manifest.rows[i];
    /* v8 ignore next -- index in range; guard only for noUncheckedIndexedAccess. */
    if (row === undefined) continue;

    // Canonical bytes the DSSE envelope attests to + we content-address.
    const payloadBytes = canonicalJsonBytes(row.bundle);

    // --- Steps 3 + 4: Rekor inclusion + DSSE signature (REAL crypto) ---
    try {
      await deps.verifier.verifyRow({
        sigstoreBundle: row.sigstoreBundle,
        payloadBytes,
        expectedIdentity: manifest.signing,
      });
    } catch (err: unknown) {
      if (err instanceof VerifyFailure) {
        return crashFromVerifyFailure(repo, i, err);
      }
      // A non-VerifyFailure throw from a verifier is treated as a DSSE-step
      // failure (fail-closed — an unexpected verifier error must not pass).
      return crash(
        repo,
        'verify_dsse_signature',
        'dsse_signature_invalid',
        `verifier threw: ${err instanceof Error ? err.message : String(err)}`,
        i,
      );
    }

    // --- Step 5: kernel schema validation (REAL @intentsolutions/core Zod) ---
    const schema = validateEvidenceBundle(row.bundle);
    if (!schema.ok) {
      return crash(repo, 'validate_schema', 'schema_invalid', schema.detail, i);
    }

    // The signature covers the strict EvidenceBundle metadata, while the
    // predicate body is an adjacent manifest field. Prove the body's canonical
    // hash, identity, input digest, count, and predicate URI match the signed
    // metadata before accepting either object.
    const binding = checkGateResultBinding(row.bundle, row.gateResults, row.evidencePayload);
    if (!binding.ok) {
      return crash(repo, 'validate_schema', 'predicate_binding_invalid', binding.detail, i);
    }

    // --- Step 6: content-address by sha256 ---
    let key: string;
    try {
      key = await deps.contentStore.put(payloadBytes);
    } catch (err: unknown) {
      return crash(
        repo,
        'content_address',
        'content_address_failed',
        err instanceof Error ? err.message : String(err),
        i,
      );
    }
    bundleKeys.push(key);
    // A kept row this kernel cannot interpret did not reject the bundle. Record
    // it with its reason; it is never rendered, so it is never a pass.
    for (const finding of binding.rowFindings ?? []) {
      rowFindings.push({
        rowIndex: i,
        statementIndex: finding.index,
        status: finding.status,
        predicateType: finding.predicateType,
        covered: finding.covered,
        reasons: finding.reasons,
      });
    }
    // The Rekor anchor is read off the row's sigstore bundle, NOT off the signed
    // EvidenceBundle (whose `rekor_log_indices` cannot hold an index that only
    // exists after its own bytes were signed). Safe under verify-before-render:
    // steps 3+4 above already proved this bundle's Rekor inclusion + DSSE
    // signature + identity. An unreadable index yields `[]` — a loud no-anchor
    // cell, never a guess.
    verifiedGateRows.push({
      bundleKey: key,
      // Persist the producer's bodies as supplied when it sent them, not the
      // read form. A legacy bundle signs the digest of its one body, so a copy
      // with an unknown field dropped could not be re-verified at render time.
      // Every reader re-derives the read form through the same binding check.
      bodies: row.gateResults ?? binding.bodies,
      ...(binding.evidencePayload !== undefined
        ? { evidencePayload: binding.evidencePayload }
        : {}),
      rekorLogIndices: verifiedRekorLogIndices(row.sigstoreBundle),
    });
  }

  // --- Step 7: persist bound rows, then emit the snapshot that references them ---
  // A failed sidecar write may leave an unreferenced object/sidecar, but the
  // prior-good snapshot remains authoritative and no incomplete new snapshot
  // can become renderable.
  // The interface makes this mandatory for TypeScript callers. Keep the
  // runtime guard so plain JavaScript and unsafe casts also fail closed.
  const gateRowStore = (deps as Partial<IngestWorkerDeps>).gateRowStore;
  if (gateRowStore === undefined) {
    return crash(
      repo,
      'emit_snapshot',
      'gate_row_emit_failed',
      'gate row store is required before snapshot commit',
    );
  }
  try {
    for (const row of verifiedGateRows) {
      await gateRowStore.put(row.bundleKey, {
        repo,
        bodies: row.bodies,
        ...(row.evidencePayload !== undefined ? { evidencePayload: row.evidencePayload } : {}),
        rekorLogIndices: row.rekorLogIndices,
      });
    }
  } catch (err: unknown) {
    return crash(
      repo,
      'emit_snapshot',
      'gate_row_emit_failed',
      err instanceof Error ? err.message : String(err),
    );
  }

  const snapshot: IngestSnapshot = {
    repo,
    lastKnownGoodIngestedAt: deps.clock.nowIso(),
    sourceSha: manifest.rows[0]?.sourceSha ?? '',
    bundleKeys,
    ...(rowFindings.length > 0 ? { rowFindings } : {}),
  };
  try {
    await deps.snapshotStore.put(snapshot);
  } catch (err: unknown) {
    return crash(
      repo,
      'emit_snapshot',
      'snapshot_emit_failed',
      err instanceof Error ? err.message : String(err),
    );
  }

  return snapshot;
}
