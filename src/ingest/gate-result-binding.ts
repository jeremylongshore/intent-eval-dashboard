/**
 * Verify that the gate-result body adjacent to a signed EvidenceBundle is the
 * exact body the signed bundle commits to.
 *
 * The signed metadata content-addresses an adjacent `evidencePayload`: the
 * kernel's ordered array of invariant-checked in-toto statements. Legacy
 * producers may still supply exactly one `gateResults` body committed by its
 * own digest. A supplied canonical payload must be read; it never falls back
 * to legacy binding. Both ingest and render-time readers use this boundary.
 *
 * The rows here were signed by someone else, so they are read with the kernel's
 * PER-ROW readers (`readEvidenceBundlePayload`, `readGateResultV1Row`; Core
 * RFC 017 section 8, DR-064 rule (a), FORWARD). Each row gets its own status:
 *
 *   - `valid`: every member this kernel knows is well formed, every cross-field
 *     invariant holds, and any field a later kernel added is dropped from the
 *     returned `bodies`. Only these rows are rendered.
 *   - `not_valid`: a closed member (`gate_decision`, `advisory_severity`,
 *     `replay_fidelity_level`, `coverage_detail[].status`) holds a value this
 *     kernel does not know. The row is kept and reported in `rowFindings` with
 *     the unknown value named. It is not covered and never a pass, and it never
 *     rejects the bundle.
 *   - `other_predicate`: a well-formed statement of a predicate type this reader
 *     does not interpret. Kept, reported, never interpreted, never a pass.
 *   - `malformed`: the bundle fails closed, exactly as before.
 *
 * Two things do not move:
 *
 *   - every digest is computed over the value AS SUPPLIED, unknown fields
 *     included, never over the parsed copy, so the signed `storage_key` still
 *     covers each byte the producer emitted, kept rows included;
 *   - the signed EvidenceBundle metadata and the in-toto statement envelope stay
 *     closed-world (the kernel ships no reader form for the first and keeps the
 *     second strict). Every kept row, valid or not, still counts toward the
 *     signed `row_count`, `subject_set` and `predicate_uri_set` checks.
 */

import {
  readGateResultV1Row,
  GATE_RESULT_V1_URI,
  type GateResultV1,
  type GateResultV1ReadFinding,
} from '@intentsolutions/core/validators/v1/gate-result-v1';
import { EvidenceBundleSchema } from '@intentsolutions/core/validators/v1/evidence-bundle';
import { readEvidenceBundlePayload } from '@intentsolutions/core/validators/v1/evidence-statement';
import { canonicalJsonBytes, sha256Key, stableStringify } from './content-address.js';

/**
 * A row the bundle keeps but this kernel cannot interpret. It is not covered,
 * never a pass, and never rejects the bundle (Core RFC 017 section 8).
 */
export interface GateResultRowFinding {
  /** Statement index in the payload (0 for a legacy single body). */
  readonly index: number;
  readonly status: 'not_valid' | 'other_predicate';
  /** The statement's predicate type as signed. */
  readonly predicateType: string;
  /** Always false: a row that is not valid is recorded as not covered. */
  readonly covered: false;
  /** Human-readable reasons, each naming the unknown value or predicate type. */
  readonly reasons: readonly string[];
}

export type GateResultBindingCheck =
  | {
      readonly ok: true;
      /** The bodies as READ: known fields only. Render from these. */
      readonly bodies: readonly GateResultV1[];
      /** The canonical statements exactly as supplied, for digest re-checks. */
      readonly evidencePayload?: unknown;
      /** Kept rows that are not valid. Present only when there is at least one. */
      readonly rowFindings?: readonly GateResultRowFinding[];
    }
  | { readonly ok: false; readonly detail: string };

/**
 * Validate the producer contract for one signed manifest row.
 *
 * Canonical payloads support multiple statements. The legacy body-only format
 * remains restricted to one body and one subject, with its original digest.
 */
export function checkGateResultBinding(
  bundleRaw: unknown,
  gateResultsRaw: unknown,
  evidencePayloadRaw?: unknown,
): GateResultBindingCheck {
  const bundleResult = EvidenceBundleSchema.safeParse(bundleRaw);
  if (!bundleResult.success) {
    return { ok: false, detail: 'cannot bind gate results to an invalid EvidenceBundle' };
  }
  const bundle = bundleResult.data;

  if (evidencePayloadRaw !== undefined) {
    const reading = readEvidenceBundlePayload(evidencePayloadRaw);
    // A malformed row fails the whole bundle closed, exactly as before. Only a
    // row that is well formed but not valid, or of another predicate type, is
    // kept without rejecting the bundle.
    if (reading.status !== 'read' || reading.rows.some((row) => row.status === 'malformed')) {
      return { ok: false, detail: 'evidencePayload is not a kernel EvidenceBundlePayload' };
    }
    // The envelope of every non-malformed row was read strictly, so each raw
    // statement is an in-toto statement with a subject array.
    const rawStatements = evidencePayloadRaw as readonly { readonly subject: readonly unknown[] }[];
    if (bundle.storage_key !== sha256Key(canonicalJsonBytes(evidencePayloadRaw))) {
      return { ok: false, detail: 'evidencePayload digest does not match signed storage_key' };
    }
    if (bundle.row_count !== reading.rows.length) {
      return { ok: false, detail: 'evidencePayload length does not match signed row_count' };
    }

    const subjects = new Set(
      reading.rows.flatMap((row) =>
        (row.statement?.subject ?? rawStatements[row.index]!.subject).map(stableStringify),
      ),
    );
    const signedSubjects = bundle.subject_set.map(stableStringify);
    if (
      subjects.size !== signedSubjects.length ||
      new Set(signedSubjects).size !== signedSubjects.length ||
      signedSubjects.some((subject) => !subjects.has(subject))
    ) {
      return { ok: false, detail: 'evidencePayload subjects do not match signed subject_set' };
    }
    const predicates = new Set<string>(reading.rows.map((row) => row.predicate_type!));
    if (
      predicates.size !== bundle.predicate_uri_set.length ||
      new Set(bundle.predicate_uri_set).size !== bundle.predicate_uri_set.length ||
      bundle.predicate_uri_set.some((uri) => !predicates.has(uri))
    ) {
      return {
        ok: false,
        detail: 'evidencePayload predicates do not match signed predicate_uri_set',
      };
    }

    const bodies: GateResultV1[] = [];
    const rowFindings: GateResultRowFinding[] = [];
    for (const row of reading.rows) {
      if (row.statement !== undefined) {
        bodies.push(row.statement.predicate);
      } else {
        rowFindings.push(keptRowFinding(row.index, row.status, row.predicate_type!, row.findings));
      }
    }
    // A redundant projection is allowed for transitional producers and stored
    // sidecars, but it cannot disagree with the content-addressed statements.
    // It must equal their predicates either as signed (a producer's own
    // projection, unknown fields included) or as read (a sidecar this dashboard
    // derived). The two forms are the same value unless a predicate carries a
    // field this kernel does not know.
    if (gateResultsRaw !== undefined) {
      const projection = stableStringify(gateResultsRaw);
      if (
        projection !== stableStringify(bodies) &&
        projection !== stableStringify(signedPredicates(evidencePayloadRaw))
      ) {
        return { ok: false, detail: 'gateResults do not match evidencePayload predicates' };
      }
    }
    return {
      ok: true,
      bodies,
      evidencePayload: evidencePayloadRaw,
      ...(rowFindings.length > 0 ? { rowFindings } : {}),
    };
  }

  if (!Array.isArray(gateResultsRaw)) {
    return { ok: false, detail: 'gateResults must be an array' };
  }
  if (bundle.row_count !== 1 || gateResultsRaw.length !== 1) {
    return {
      ok: false,
      detail:
        `v1 requires exactly one gate result per bundle ` +
        `(bundle row_count=${bundle.row_count}, manifest bodies=${gateResultsRaw.length})`,
    };
  }
  if (!bundle.predicate_uri_set.includes(GATE_RESULT_V1_URI)) {
    return { ok: false, detail: `bundle does not claim ${GATE_RESULT_V1_URI}` };
  }

  const bodyRaw: unknown = gateResultsRaw[0];
  const read = readGateResultV1Row(bodyRaw);
  if (read.status === 'malformed') {
    return { ok: false, detail: 'gateResults[0] is not a kernel gate-result/v1 body' };
  }
  // Over the body as supplied, not the parsed copy: see the module comment.
  const expectedStorageKey = sha256Key(canonicalJsonBytes(bodyRaw));
  if (bundle.storage_key !== expectedStorageKey) {
    return {
      ok: false,
      detail: `gateResults[0] canonical digest does not match signed bundle storage_key`,
    };
  }

  if (bundle.subject_set.length !== 1) {
    return {
      ok: false,
      detail: `v1 requires exactly one signed subject (found ${bundle.subject_set.length})`,
    };
  }
  const subject = bundle.subject_set[0]!;
  // The per-row reader validated `gate_id` and the sha256-prefixed `input_hash`
  // even for a row it marked not valid, so the raw identity is safe to compare.
  const identity = read.row ?? (bodyRaw as { gate_id: string; input_hash: string });
  const inputDigest = identity.input_hash.slice('sha256:'.length);
  if (subject.name !== identity.gate_id || subject.digest.sha256 !== inputDigest) {
    return {
      ok: false,
      detail: 'gateResults[0] identity/input digest does not match signed bundle subject_set',
    };
  }

  if (read.row === undefined) {
    // Not valid: kept, not covered, never a pass, and not rendered.
    return {
      ok: true,
      bodies: [],
      rowFindings: [keptRowFinding(0, 'not_valid', GATE_RESULT_V1_URI, read.findings)],
    };
  }
  return { ok: true, bodies: [read.row] };
}

/** Describe one kept row that is not valid, naming what this kernel did not know. */
function keptRowFinding(
  index: number,
  status: string,
  predicateType: string,
  findings: readonly GateResultV1ReadFinding[],
): GateResultRowFinding {
  const reasons =
    status === 'other_predicate'
      ? [
          `statement ${index} has predicate type ${predicateType}, which this reader does not ` +
            `interpret; kept, not covered, never a pass`,
        ]
      : findings.map(
          (finding) =>
            `statement ${index} ${finding.path.join('.')}: ${finding.message} ` +
            `Not covered, never a pass.`,
        );
  return {
    index,
    status: status === 'other_predicate' ? 'other_predicate' : 'not_valid',
    predicateType,
    covered: false,
    reasons,
  };
}

/**
 * The predicates of a payload exactly as the producer supplied them.
 *
 * Call only after every statement's envelope was read (no row malformed), which
 * proves it is an array of statements that each carry a `predicate`.
 */
function signedPredicates(evidencePayloadRaw: unknown): readonly unknown[] {
  return (evidencePayloadRaw as readonly { readonly predicate: unknown }[]).map(
    (row) => row.predicate,
  );
}
