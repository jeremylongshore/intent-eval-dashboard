/**
 * Ingest module public surface.
 *
 * The verify-before-render ingest pipeline + supervision-tree assembly for the
 * Intent Eval Platform public dashboard (DR-035 § 4.B / amber-lighthouse
 * Epic 2.2). See `README.md` in this directory for the architecture + the
 * production-wired vs interface-seamed map.
 */

// --- structured crash reasons ---
export {
  IngestCrash,
  isIngestCrash,
  type IngestReason,
  type IngestReasonCode,
  type IngestStep,
} from './reason.js';

// --- manifest ---
export {
  isReportManifestShape,
  type ManifestRow,
  type ManifestSigningClaims,
  type ReportManifest,
} from './manifest.js';

// --- injectable interfaces ---
export {
  VerifyFailure,
  type ContentStore,
  type IngestClock,
  type IngestRowFinding,
  type IngestSnapshot,
  type ManifestFetcher,
  type SigstoreVerifier,
  type SnapshotStore,
  type VerifyFailureKind,
  type VerifyRowInput,
} from './interfaces.js';

// --- step 2: OIDC allowlist (pure) + loader ---
export {
  checkOidcAllowlist,
  matchesPinnedPattern,
  type OidcCheckResult,
  type PinnedRepoEntry,
  type PinnedSubjects,
} from './oidc-allowlist.js';
export {
  defaultPinnedSubjectsPath,
  loadPinnedSubjects,
  parsePinnedSubjects,
} from './pinned-loader.js';

// --- step 5: schema validation (kernel-backed) ---
export { validateEvidenceBundle, type SchemaCheckResult } from './schema-validate.js';

// --- step 6: content addressing ---
export { canonicalJsonBytes, sha256Key, stableStringify } from './content-address.js';

// --- storage ---
export { MemoryContentStore, MemorySnapshotStore } from './storage-memory.js';
export {
  DEFAULT_STORAGE_ROOT,
  FsContentStore,
  FsSnapshotStore,
  systemIngestClock,
} from './storage-fs.js';

// --- verifiers (production sigstore + offline real-crypto) ---
export { SigstoreRowVerifier } from './verifier-sigstore.js';
export {
  OfflineRowVerifier,
  computeMerkleRootHex,
  dssePae,
  merkleLeafHashHex,
  type DsseEnvelope,
  type MerkleInclusionProof,
  type OfflineBundle,
} from './verifier-offline.js';

// --- fetcher ---
export { HttpManifestFetcher, type ManifestUrlResolver } from './fetcher-http.js';
export {
  REPLAY_INPUTS_DIR,
  REPLAY_INPUTS_INDEX,
  REPLAY_INPUTS_SCHEMA,
  REPLAY_INPUT_MAX_BYTES,
  buildReplayInputFiles,
  replayInputPath,
  type ReplayInputEntry,
  type ReplayInputFiles,
  type ReplayInputSkipReason,
  type ReplayInputSource,
} from './replay-inputs.js';

// --- manifest URL resolver (step-1 wiring: repo → Release asset URL) ---
export {
  makeManifestUrlResolver,
  manifestUrlForGithubRepo,
  manifestUrlForGithubRepoTag,
  REPORT_MANIFEST_ASSET,
} from './manifest-urls.js';

// --- gate-row store (verified gate-result bodies, keyed by bundle content key) ---
export {
  FsGateRowStore,
  MemoryGateRowStore,
  type GateRowStore,
  type StoredGateRows,
} from './gate-row-store.js';

// --- Rekor anchor extraction (post-verification read of the sigstore bundle) ---
export { verifiedRekorLogIndices } from './rekor-anchor.js';

// --- live ingest pass (verified worker → snapshots + gate-rows → RenderInput) ---
export {
  CachingManifestFetcher,
  runLivePass,
  type LivePassDeps,
  type LivePassResult,
} from './live-pass.js';

// --- worker (the 8-step contract) ---
export { runIngestWorker, type IngestWorkerDeps } from './worker.js';

// --- renderer + publisher nodes ---
export {
  Renderer,
  buildRenderInput,
  type RenderInput,
  type RenderRepoState,
  type RenderSink,
  type RepoPassOutcome,
} from './renderer.js';
export {
  Publisher,
  type PublishRequest,
  type PublishResult,
  type PublisherTransport,
} from './publisher.js';
export { NoopPublisherTransport, type NoopLogger } from './publisher-transport-noop.js';

// --- tree assembly ---
export {
  DEFAULT_INGEST_BUDGET,
  INGEST_REPOS,
  buildDeploySupervisorSpec,
  buildIngestSupervisorSpec,
  runDeployPass,
  type DeployPassResult,
  type IngestRepo,
} from './tree.js';
