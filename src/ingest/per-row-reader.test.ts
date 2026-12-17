/**
 * Per-row reading of signed evidence (Core 0.14.0, RFC 017 section 8).
 *
 * The ingest reads each statement on its own with `readEvidenceBundlePayload`
 * and each legacy body with `readGateResultV1Row`. These tests pin the four
 * rules together:
 *
 *   1. an unknown value is never a pass and never valid-and-ignored;
 *   2. a row that is not valid is recorded as not covered;
 *   3. a not-valid row never rejects the bundle;
 *   4. a statement of another predicate type is kept and not interpreted.
 *
 * And the one thing that must not move: a malformed row still fails the bundle
 * closed, with nothing persisted.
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
import { ContentStoreBundleResolver } from '../results/bundle-resolver.js';
import { StoreGateRowSource } from '../results/store-gate-row-source.js';
import { StoreTestingResolver } from '../internal-testing/store-testing-resolver.js';
import {
  REPO_GITHUB,
  mintRow,
  signingClaimsFor,
  validCanonicalBundle,
  validGateResult,
} from './__fixtures__/bundle-fixtures.js';

const REPO = 'iec';
const GITHUB_REPO = REPO_GITHUB[REPO]!;
const OTHER_PREDICATE = 'https://example.invalid/other-predicate/v1';
const UNKNOWN_DECISION = 'quarantined';

const clock: IngestClock = { nowIso: () => '2026-12-17T00:00:00.000Z', nowMs: () => 0 };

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

/** A second gate, distinct subject, otherwise valid. */
function secondGate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...validGateResult(),
    gate_id: 'j-rig:ci:second-gate',
    gate_name: 'second-gate',
    input_hash: `sha256:${'b'.repeat(64)}`,
    ...overrides,
  };
}

function gateStatement(predicate: Record<string, unknown>): Record<string, unknown> {
  return {
    _type: IN_TOTO_STATEMENT_V1_TYPE,
    subject: [
      { name: predicate['gate_id'], digest: { sha256: String(predicate['input_hash']).slice(7) } },
    ],
    predicateType: GATE_RESULT_V1_URI,
    predicate,
  };
}

function otherPredicateStatement(): Record<string, unknown> {
  return {
    _type: IN_TOTO_STATEMENT_V1_TYPE,
    subject: [{ name: 'other-tool:ci:artifact', digest: { sha256: 'f'.repeat(64) } }],
    predicateType: OTHER_PREDICATE,
    predicate: { verdict: 'pass', anything: ['a later producer emits'] },
  };
}

/** Valid row, unknown-value row, other-predicate statement: as a producer signs them. */
function mixedPayload(): EvidenceBundlePayload {
  return [
    gateStatement(validGateResult()),
    gateStatement(secondGate({ gate_decision: UNKNOWN_DECISION })),
    otherPredicateStatement(),
  ] as unknown as EvidenceBundlePayload;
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
  return { deps, snapshot, publicRows, testingRows };
}

async function expectRefusedAtIngest(manifest: ReportManifest): Promise<IngestReason> {
  const deps = depsFor(manifest);
  const persistRows = vi.spyOn(deps.gateRowStore, 'put');
  let reason: IngestReason | undefined;
  try {
    await runIngestWorker(REPO, deps);
  } catch (err: unknown) {
    if (!isIngestCrash(err)) throw err;
    reason = err.reason;
  }
  if (reason === undefined) throw new Error('expected an IngestCrash but the worker resolved');
  expect(reason.step).toBe('validate_schema');
  expect(reason.reasonCode).toBe('predicate_binding_invalid');
  expect(persistRows).not.toHaveBeenCalled();
  expect(await deps.snapshotStore.get(REPO)).toBeNull();
  return reason;
}

describe('a mixed payload keeps the bundle and reports the rows it cannot interpret', () => {
  const payload = mixedPayload();
  const bundle = validCanonicalBundle(payload);

  it('binds: the valid row is read, the other two are kept as not valid and not covered', () => {
    expect(bundle['predicate_uri_set']).toEqual([GATE_RESULT_V1_URI, OTHER_PREDICATE]);
    const binding = checkGateResultBinding(bundle, undefined, payload);
    expect(binding).toEqual({
      ok: true,
      bodies: [validGateResult()],
      evidencePayload: payload,
      rowFindings: [
        {
          index: 1,
          status: 'not_valid',
          predicateType: GATE_RESULT_V1_URI,
          covered: false,
          reasons: [
            `statement 1 predicate.gate_decision: "${UNKNOWN_DECISION}" is not a value this ` +
              `reader knows. The row is kept and is not valid. Not covered, never a pass.`,
          ],
        },
        {
          index: 2,
          status: 'other_predicate',
          predicateType: OTHER_PREDICATE,
          covered: false,
          reasons: [
            `statement 2 has predicate type ${OTHER_PREDICATE}, which this reader does not ` +
              `interpret; kept, not covered, never a pass`,
          ],
        },
      ],
    });
  });

  it('ingests through the real worker and renders only the valid row', async () => {
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const { deps, snapshot, publicRows, testingRows } = await ingestAndRender(minted.row);

    // Not rejected: the bundle is in the snapshot, and the kept rows are reported
    // where the ingest records reasons, the unknown value named.
    expect(snapshot.bundleKeys).toHaveLength(1);
    expect(snapshot.rowFindings).toEqual([
      expect.objectContaining({
        rowIndex: 0,
        statementIndex: 1,
        status: 'not_valid',
        covered: false,
        reasons: [expect.stringContaining(`"${UNKNOWN_DECISION}"`)],
      }),
      expect.objectContaining({
        rowIndex: 0,
        statementIndex: 2,
        status: 'other_predicate',
        predicateType: OTHER_PREDICATE,
        covered: false,
      }),
    ]);
    expect(await deps.snapshotStore.get(REPO)).toEqual(snapshot);

    // Never a pass: only the valid gate is rendered, on both surfaces.
    expect(publicRows).toHaveLength(1);
    expect(publicRows![0]).toMatchObject({ decision: 'pass', gateName: 'gate-7-layer' });
    expect(testingRows).toHaveLength(1);
    expect(testingRows![0]).toMatchObject({ gateId: 'j-rig:ci:gate-7-layer' });
    const rendered = JSON.stringify([publicRows, testingRows]);
    expect(rendered).not.toContain('second-gate');
    expect(rendered).not.toContain(UNKNOWN_DECISION);
    expect(rendered).not.toContain(OTHER_PREDICATE);
  });

  it('still binds every kept row to the signed metadata', () => {
    // The kept rows count toward row_count, subject_set and predicate_uri_set.
    for (const overrides of [
      { row_count: 2 },
      { predicate_uri_set: [GATE_RESULT_V1_URI] },
      { subject_set: (bundle['subject_set'] as unknown[]).slice(0, 2) },
    ]) {
      expect(checkGateResultBinding({ ...bundle, ...overrides }, undefined, payload).ok).toBe(
        false,
      );
    }
    // And the digest still covers the kept rows exactly as signed.
    const edited = [...payload];
    edited[1] = gateStatement(
      secondGate({ gate_decision: 'another-unknown' }),
    ) as unknown as (typeof payload)[number];
    expect(checkGateResultBinding(bundle, undefined, edited)).toEqual({
      ok: false,
      detail: 'evidencePayload digest does not match signed storage_key',
    });
  });

  it('accepts the producer projection as signed and rejects a disagreeing one', () => {
    const signed = payload.map((row) => row.predicate);
    expect(checkGateResultBinding(bundle, signed, payload).ok).toBe(true);
    expect(checkGateResultBinding(bundle, [validGateResult()], payload).ok).toBe(true);
    expect(
      checkGateResultBinding(
        bundle,
        [validGateResult(), secondGate({ gate_decision: 'pass' })],
        payload,
      ),
    ).toEqual({ ok: false, detail: 'gateResults do not match evidencePayload predicates' });
  });
});

describe('every closed member: an unknown value keeps the row as not valid', () => {
  it.each([
    ['gate_decision', { gate_decision: UNKNOWN_DECISION }, UNKNOWN_DECISION],
    [
      'advisory_severity',
      { gate_decision: 'advisory', advisory_severity: 'catastrophic' },
      'catastrophic',
    ],
    ['replay_fidelity_level', { replay_fidelity_level: 'RF-9' }, 'RF-9'],
    [
      'coverage_detail[].status',
      { coverage_detail: [{ id: 'seven-layer', status: 'deferred' }] },
      'deferred',
    ],
  ])('%s', async (_member, overrides, unknownValue) => {
    const payload = [
      gateStatement(validGateResult()),
      gateStatement(secondGate(overrides)),
    ] as unknown as EvidenceBundlePayload;
    const binding = checkGateResultBinding(validCanonicalBundle(payload), undefined, payload);
    expect(binding.ok && binding.bodies).toEqual([validGateResult()]);
    expect(binding.ok && binding.rowFindings?.[0]?.reasons[0]).toContain(`"${unknownValue}"`);

    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    const { snapshot, publicRows } = await ingestAndRender(minted.row);
    expect(snapshot.rowFindings?.[0]).toMatchObject({ statementIndex: 1, covered: false });
    expect(publicRows).toHaveLength(1);
  });
});

describe('a legacy single body with an unknown value', () => {
  const body = { ...validGateResult(), gate_decision: UNKNOWN_DECISION };

  it('is kept, not covered, never rendered, and does not reject the bundle', async () => {
    const minted = mintRow(REPO, GITHUB_REPO, { gateResults: [body] });
    expect(checkGateResultBinding(minted.row.bundle, minted.row.gateResults)).toEqual({
      ok: true,
      bodies: [],
      rowFindings: [
        {
          index: 0,
          status: 'not_valid',
          predicateType: GATE_RESULT_V1_URI,
          covered: false,
          reasons: [
            `statement 0 gate_decision: "${UNKNOWN_DECISION}" is not a value this reader ` +
              `knows. The row is kept and is not valid. Not covered, never a pass.`,
          ],
        },
      ],
    });

    const { deps, snapshot, publicRows, testingRows } = await ingestAndRender(minted.row);
    expect(snapshot.bundleKeys).toHaveLength(1);
    expect(snapshot.rowFindings).toEqual([
      expect.objectContaining({ rowIndex: 0, statementIndex: 0, status: 'not_valid' }),
    ]);
    // A no-data hole on both surfaces, never a pass.
    expect(publicRows).toBeNull();
    expect(testingRows).toBeNull();
    // Stored as signed, so it can be re-verified at render time.
    expect((await deps.gateRowStore.get(snapshot.bundleKeys[0]!, REPO))!.bodies).toEqual([body]);
  });

  it('still checks the digest and the signed identity', () => {
    const minted = mintRow(REPO, GITHUB_REPO, { gateResults: [body] });
    expect(
      checkGateResultBinding(minted.row.bundle, [{ ...body, gate_decision: 'later' }]).ok,
    ).toBe(false);
    const elsewhere = {
      ...(minted.row.bundle as Record<string, unknown>),
      subject_set: [{ name: 'j-rig:ci:other-gate', digest: { sha256: 'a'.repeat(64) } }],
    };
    expect(checkGateResultBinding(elsewhere, [body])).toEqual({
      ok: false,
      detail: 'gateResults[0] identity/input digest does not match signed bundle subject_set',
    });
  });
});

describe('a malformed row still fails the whole bundle closed', () => {
  const malformedRows = [
    gateStatement({ ...validGateResult(), gate_reasons: 'not an array' }),
    gateStatement(secondGate({ policy_hash: 'sha256:short' })),
    { ...otherPredicateStatement(), subject: [] },
  ];

  it('an all-malformed payload is refused at ingest with nothing persisted', async () => {
    const payload = malformedRows as unknown as EvidenceBundlePayload;
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    expect(checkGateResultBinding(minted.row.bundle, undefined, payload)).toEqual({
      ok: false,
      detail: 'evidencePayload is not a kernel EvidenceBundlePayload',
    });
    const reason = await expectRefusedAtIngest(manifestOf(minted.row));
    expect(reason.detail).toBe('evidencePayload is not a kernel EvidenceBundlePayload');
  });

  it('one malformed row beside valid and not-valid rows is still refused', async () => {
    const payload = [...mixedPayload(), malformedRows[0]] as unknown as EvidenceBundlePayload;
    const minted = mintRow(REPO, GITHUB_REPO, { evidencePayload: payload });
    await expectRefusedAtIngest(manifestOf(minted.row));
  });

  it('a payload that is not an array is refused', () => {
    expect(checkGateResultBinding(validCanonicalBundle([]), undefined, { rows: [] })).toEqual({
      ok: false,
      detail: 'evidencePayload is not a kernel EvidenceBundlePayload',
    });
  });

  it('a malformed legacy body is still refused', () => {
    const body = { ...validGateResult(), gate_reasons: 'not an array' };
    const minted = mintRow(REPO, GITHUB_REPO, { gateResults: [body] });
    expect(checkGateResultBinding(minted.row.bundle, [body])).toEqual({
      ok: false,
      detail: 'gateResults[0] is not a kernel gate-result/v1 body',
    });
  });
});
