/**
 * Forward-compatible reading of evidence someone else signed.
 *
 * Kernel 0.13.0 ships reader schemas (DR-064 rule (a), FORWARD). The dashboard
 * reads `gate-result/v1` bodies and statement payloads with them, so a row whose
 * producer added a field this kernel does not know is still ingested, with that
 * field left out of everything the dashboard renders.
 *
 * These tests pin the three properties that must hold together:
 *
 *   1. an unknown field in the predicate body no longer fails the row;
 *   2. every known field and cross-field invariant is enforced exactly as before;
 *   3. signature, identity, transparency-log and digest checks are untouched:
 *      the digests still cover the producer's bytes, unknown field included.
 *
 * The rows are minted with REAL crypto (Ed25519 DSSE + RFC-6962 inclusion proof)
 * and run through the real worker and both render-time resolvers.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  IN_TOTO_STATEMENT_V1_TYPE,
  type EvidenceBundlePayload,
} from '@intentsolutions/core/validators/v1/evidence-statement';
import { GATE_RESULT_V1_URI } from '@intentsolutions/core/validators/v1/gate-result-v1';
import { runIngestWorker, type IngestWorkerDeps } from './worker.js';
import { isIngestCrash, type IngestReason } from './reason.js';
import { OfflineRowVerifier } from './verifier-offline.js';
import { MemoryContentStore, MemorySnapshotStore } from './storage-memory.js';
import { type IngestClock } from './interfaces.js';
import { type ManifestRow, type ReportManifest } from './manifest.js';
import { type PinnedSubjects } from './oidc-allowlist.js';
import { MemoryGateRowStore } from './gate-row-store.js';
import { checkGateResultBinding } from './gate-result-binding.js';
import { validateEvidenceBundle } from './schema-validate.js';
import { ContentStoreBundleResolver } from '../results/bundle-resolver.js';
import { StoreGateRowSource } from '../results/store-gate-row-source.js';
import { StoreTestingResolver } from '../internal-testing/store-testing-resolver.js';
import {
  REPO_GITHUB,
  mintRow,
  signingClaimsFor,
  validCanonicalBundle,
  validEvidenceBundle,
  validGateResult,
} from './__fixtures__/bundle-fixtures.js';

const REPO = 'iec';
const GITHUB_REPO = REPO_GITHUB[REPO]!;
const UNKNOWN_FIELD = 'field_from_a_later_kernel';

const clock: IngestClock = { nowIso: () => '2026-12-16T00:00:00.000Z', nowMs: () => 0 };

const PINNED: PinnedSubjects = {
  issuer: 'https://token.actions.githubusercontent.com',
  repos: {
    [REPO]: {
      githubRepo: GITHUB_REPO,
      subjects: [`repo:${GITHUB_REPO}:ref:refs/tags/*`],
      workflowRefs: [`${GITHUB_REPO}/.github/workflows/release.yml@refs/tags/*`],
      operatorConfirmed: true,
    },
  },
};

/** A known-valid body plus one field this kernel does not define. */
function bodyWithUnknownField(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...validGateResult(), [UNKNOWN_FIELD]: 'not understood here', ...overrides };
}

/**
 * Statements built by hand, as a later producer would emit them. The fixture
 * helper `validEvidencePayload` cannot be used: it parses with the WRITER schema,
 * which rejects the unknown field by design.
 */
function statementsFor(bodies: readonly Record<string, unknown>[]): EvidenceBundlePayload {
  return bodies.map((predicate) => ({
    _type: IN_TOTO_STATEMENT_V1_TYPE,
    subject: [
      { name: predicate['gate_id'], digest: { sha256: String(predicate['input_hash']).slice(7) } },
    ],
    predicateType: GATE_RESULT_V1_URI,
    predicate,
  })) as unknown as EvidenceBundlePayload;
}

function manifestOf(...rows: ManifestRow[]): ReportManifest {
  return { repo: REPO, signing: signingClaimsFor(REPO, GITHUB_REPO), rows };
}

function depsFor(manifest: ReportManifest): IngestWorkerDeps {
  return {
    fetcher: { fetch: () => Promise.resolve(manifest) },
    verifier: new OfflineRowVerifier(),
    contentStore: new MemoryContentStore(),
    snapshotStore: new MemorySnapshotStore(),
    gateRowStore: new MemoryGateRowStore(),
    clock,
    pinned: PINNED,
  };
}

async function expectCrash(promise: Promise<unknown>): Promise<IngestReason> {
  try {
    await promise;
  } catch (err: unknown) {
    if (isIngestCrash(err)) return err.reason;
    throw err;
  }
  throw new Error('expected an IngestCrash but the worker resolved');
}

/** Assert the worker refused the manifest and left nothing renderable behind. */
async function expectRefusedAtIngest(
  manifest: ReportManifest,
  reasonCode: IngestReason['reasonCode'],
): Promise<IngestReason> {
  const deps = depsFor(manifest);
  const persistRows = vi.spyOn(deps.gateRowStore, 'put');
  const reason = await expectCrash(runIngestWorker(REPO, deps));
  expect(reason.step).toBe('validate_schema');
  expect(reason.reasonCode).toBe(reasonCode);
  expect(persistRows).not.toHaveBeenCalled();
  expect(await deps.snapshotStore.get(REPO)).toBeNull();
  return reason;
}

/** Ingest one row, then resolve it through the public and internal render paths. */
async function ingestAndRender(row: ManifestRow) {
  const deps = depsFor(manifestOf(row));
  const snapshot = await runIngestWorker(REPO, deps);
  const key = snapshot.bundleKeys[0]!;
  const publicRows = await new ContentStoreBundleResolver(
    deps.contentStore,
    new StoreGateRowSource(deps.gateRowStore),
  ).resolve(key, REPO);
  const testingRows = await new StoreTestingResolver(deps.contentStore, deps.gateRowStore).resolve(
    key,
    REPO,
  );
  return { deps, key, snapshot, publicRows, testingRows };
}

describe('a row carrying one unknown field is ingested with the field dropped', () => {
  it.each([
    ['with the producer projection', true],
    ['without a projection', false],
  ])('canonical statement payload, %s', async (_label, keepProjection) => {
    const payload = statementsFor([bodyWithUnknownField()]);
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const { gateResults: projection, ...withoutProjection } = minted.row;
    // The producer's own projection carries the unknown field too.
    expect(projection).toEqual([bodyWithUnknownField()]);
    const row: ManifestRow = keepProjection ? minted.row : withoutProjection;

    // Schema validation at ingest: accepted, and the read form has no unknown key.
    const binding = checkGateResultBinding(row.bundle, row.gateResults, row.evidencePayload);
    expect(binding.ok).toBe(true);
    if (!binding.ok) throw new Error(binding.detail);
    expect(binding.bodies).toEqual([validGateResult()]);
    expect(binding.bodies[0]).not.toHaveProperty(UNKNOWN_FIELD);
    // The statements are handed back exactly as signed, for later digest checks.
    expect(binding.evidencePayload).toBe(payload);

    // The whole worker (real DSSE + inclusion proof + identity) accepts the row
    // and both render paths resolve it from what was stored.
    const { deps, key, publicRows, testingRows } = await ingestAndRender(row);
    expect(publicRows).toHaveLength(1);
    expect(publicRows![0]).toMatchObject({ decision: 'pass', gateName: 'gate-7-layer' });
    expect(testingRows).toHaveLength(1);
    expect(JSON.stringify([publicRows, testingRows])).not.toContain(UNKNOWN_FIELD);
    expect((await deps.gateRowStore.get(key, REPO))!.evidencePayload).toEqual(payload);
  });

  it('legacy single-body bundle', async () => {
    const body = bodyWithUnknownField();
    const minted = mintRow(REPO, GITHUB_REPO, { gateResults: [body] });

    const binding = checkGateResultBinding(minted.row.bundle, minted.row.gateResults);
    expect(binding).toEqual({ ok: true, bodies: [validGateResult()] });

    const { deps, key, publicRows, testingRows } = await ingestAndRender(minted.row);
    expect(publicRows).toHaveLength(1);
    expect(testingRows).toHaveLength(1);
    expect(JSON.stringify([publicRows, testingRows])).not.toContain(UNKNOWN_FIELD);
    // Stored as signed: the legacy digest is over this exact body, so a copy
    // with the unknown field dropped could not be re-verified at render time.
    expect((await deps.gateRowStore.get(key, REPO))!.bodies).toEqual([body]);
  });

  it('drops an unknown field nested inside a known object', async () => {
    const body = {
      ...validGateResult(),
      coverage: {
        dimensions_evaluated: ['seven-layer'],
        dimensions_skipped: [],
        [UNKNOWN_FIELD]: 1,
      },
    };
    const payload = statementsFor([body]);
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const binding = checkGateResultBinding(minted.row.bundle, undefined, payload);
    expect(binding.ok && binding.bodies).toEqual([validGateResult()]);
    expect((await ingestAndRender(minted.row)).testingRows).toHaveLength(1);
  });
});

describe('a known-field violation is still rejected', () => {
  // An out-of-enum value in a closed member is no longer a rejection: the row is
  // kept as not valid (Core 0.14.0 per-row readers). See per-row-reader.test.ts.
  it.each([
    ['a wrong-typed known field', { gate_reasons: 'all layers passed' }],
    ['a malformed digest', { policy_hash: 'sha256:short' }],
    ['a missing required field', { gate_name: undefined }],
    ['advisory without advisory_severity (cross-field)', { gate_decision: 'advisory' }],
    ['fail with no reasons (cross-field)', { gate_decision: 'fail', gate_reasons: [] }],
    [
      'coverage_detail naming an undeclared dimension (cross-field)',
      { coverage_detail: [{ id: 'not-declared', status: 'evaluated' }] },
    ],
  ])('%s, in a canonical payload that also carries an unknown field', async (_label, bad) => {
    const body = JSON.parse(JSON.stringify(bodyWithUnknownField(bad))) as Record<string, unknown>;
    const payload = statementsFor([body]);
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const reason = await expectRefusedAtIngest(manifestOf(minted.row), 'predicate_binding_invalid');
    expect(reason.detail).toMatch(/not a kernel EvidenceBundlePayload/);
  });

  it.each([
    ['a wrong-typed known field', { gate_reasons: 'all layers passed' }],
    ['advisory without advisory_severity (cross-field)', { gate_decision: 'advisory' }],
  ])('%s, in a legacy body that also carries an unknown field', async (_label, bad) => {
    const minted = mintRow(REPO, GITHUB_REPO, { gateResults: [bodyWithUnknownField(bad)] });
    const reason = await expectRefusedAtIngest(manifestOf(minted.row), 'predicate_binding_invalid');
    expect(reason.detail).toMatch(/not a kernel gate-result\/v1 body/);
  });

  it('a statement whose subject does not match its predicate (invariants I1 and I2)', async () => {
    const [statement] = statementsFor([bodyWithUnknownField()]);
    for (const subject of [
      [{ name: 'j-rig:ci:another-gate', digest: { sha256: 'a'.repeat(64) } }],
      [{ name: 'j-rig:ci:gate-7-layer', digest: { sha256: 'e'.repeat(64) } }],
    ]) {
      const payload = [{ ...statement!, subject }] as unknown as EvidenceBundlePayload;
      const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
      await expectRefusedAtIngest(manifestOf(minted.row), 'predicate_binding_invalid');
    }
  });
});

describe('what the reader schemas do not relax', () => {
  it('an unknown key on the in-toto statement envelope is rejected', async () => {
    const [statement] = statementsFor([validGateResult()]);
    const payload = [{ ...statement!, [UNKNOWN_FIELD]: true }] as unknown as EvidenceBundlePayload;
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const reason = await expectRefusedAtIngest(manifestOf(minted.row), 'predicate_binding_invalid');
    expect(reason.detail).toMatch(/not a kernel EvidenceBundlePayload/);
  });

  it('an unknown key on the signed EvidenceBundle metadata is rejected', async () => {
    const bundle = { ...validEvidenceBundle(), [UNKNOWN_FIELD]: true };
    expect(validateEvidenceBundle(bundle).ok).toBe(false);
    // Signed over the bundle with the extra key, so steps 3 and 4 pass and the
    // schema step is what refuses it.
    const minted = mintRow(REPO, GITHUB_REPO, { bundle });
    await expectRefusedAtIngest(manifestOf(minted.row), 'schema_invalid');
  });
});

describe('digests still cover the producer bytes, unknown field included', () => {
  const body = bodyWithUnknownField();
  const payload = statementsFor([body]);
  const [statement] = payload;

  it.each([
    ['removed after signing', validGateResult()],
    ['changed after signing', bodyWithUnknownField({ [UNKNOWN_FIELD]: 'rewritten' })],
  ])('rejects a canonical payload whose unknown field was %s', async (_label, swapped) => {
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const tampered = [{ ...statement!, predicate: swapped }];
    const result = checkGateResultBinding(minted.row.bundle, undefined, tampered);
    expect(result).toEqual({
      ok: false,
      detail: 'evidencePayload digest does not match signed storage_key',
    });
    await expectRefusedAtIngest(
      manifestOf({ ...minted.row, gateResults: [swapped], evidencePayload: tampered }),
      'predicate_binding_invalid',
    );
  });

  it.each([
    ['removed after signing', validGateResult()],
    ['changed after signing', bodyWithUnknownField({ [UNKNOWN_FIELD]: 'rewritten' })],
  ])('rejects a legacy body whose unknown field was %s', async (_label, swapped) => {
    const minted = mintRow(REPO, GITHUB_REPO, { gateResults: [body] });
    const reason = await expectRefusedAtIngest(
      manifestOf({ ...minted.row, gateResults: [swapped] }),
      'predicate_binding_invalid',
    );
    expect(reason.detail).toMatch(/storage_key/);
  });

  it('rejects the signed bundle of one row presented with the payload of another', () => {
    const signed = validCanonicalBundle(payload);
    const other = statementsFor([validGateResult()]);
    expect(checkGateResultBinding(signed, undefined, other).ok).toBe(false);
    expect(checkGateResultBinding(validCanonicalBundle(other), undefined, payload).ok).toBe(false);
  });

  it('re-verifies at render time: a stored row edited after ingest stops resolving', async () => {
    for (const row of [
      mintRow(REPO, GITHUB_REPO, { evidencePayload: payload }).row,
      mintRow(REPO, GITHUB_REPO, { gateResults: [body] }).row,
    ]) {
      const { deps, key, publicRows } = await ingestAndRender(row);
      expect(publicRows).toHaveLength(1);
      const stored = (await deps.gateRowStore.get(key, REPO))!;
      await deps.gateRowStore.put(key, {
        ...stored,
        bodies: [validGateResult()],
        ...(stored.evidencePayload !== undefined
          ? { evidencePayload: statementsFor([validGateResult()]) }
          : {}),
      });
      const source = new StoreGateRowSource(deps.gateRowStore);
      expect(await source.rowsFor(key, row.bundle, REPO)).toBeNull();
      expect(
        await new StoreTestingResolver(deps.contentStore, deps.gateRowStore).resolve(key, REPO),
      ).toBeNull();
    }
  });
});

describe('the redundant gateResults projection beside a canonical payload', () => {
  const payload = statementsFor([bodyWithUnknownField()]);
  const bundle = validCanonicalBundle(payload);

  it('is accepted as signed (unknown field kept) or as read (unknown field dropped)', () => {
    expect(checkGateResultBinding(bundle, [bodyWithUnknownField()], payload).ok).toBe(true);
    expect(checkGateResultBinding(bundle, [validGateResult()], payload).ok).toBe(true);
  });

  it.each([
    ['a known field', bodyWithUnknownField({ gate_decision: 'fail', gate_reasons: ['no'] })],
    ['the unknown field', bodyWithUnknownField({ [UNKNOWN_FIELD]: 'something else' })],
    ['an extra key of its own', { ...validGateResult(), another_unknown: true }],
  ])('is rejected when it disagrees with the statements on %s', (_label, projection) => {
    expect(checkGateResultBinding(bundle, [projection], payload)).toEqual({
      ok: false,
      detail: 'gateResults do not match evidencePayload predicates',
    });
  });
});
