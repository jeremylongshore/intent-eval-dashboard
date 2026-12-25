# Changelog

All notable changes to `intent-eval-dashboard` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This repository is **pre-release** (`0.1.0-pre`, no tagged versions yet). Everything
built toward the first `0.1.0` cut is recorded below under `[Unreleased]`.

## [Unreleased]

The public reports dashboard for the Intent Eval Platform at `labs.intentsolutions.io`
— the 6th platform repo. Methodology-first: the eval-set browser ships before any
results browser. Architecture is locked by DR-035 (ISEDC Session 8, ratified
2026-05-29) and the implementation plan tracked under bd epic `bd_000-projects-puxu`.

### Added

- A local commit gate (bd_000-projects-31azs.2.3). The repository had no git
  hooks, so a weakened test was first seen by CI. `.beads/hooks/pre-commit` now
  runs `audit-harness verify` and `audit-harness escape-scan --staged` on every
  commit and refuses to pass when the scanner is not installed. `pnpm install`
  activates the hooks through `scripts/install-git-hooks.sh`, which does nothing
  in CI so the regenerate job's commits are unaffected.
  `scripts/test-commit-hooks.mjs` proves each refusal on every CI run. `.gitignore`
  now excludes everything under `.beads/` except the store pointer and the hooks,
  so a task-record export written there cannot be committed.
- Each publication now carries the source manifests it was rendered from
  (bd_000-projects-g0ziy.33). `site/replay-inputs/<repo>.json` holds the exact
  bytes fetched for every source verified in the run, and
  `site/replay-inputs/index.json` records each file's size and SHA-256.
  `verify.sh` reads them from the selected publication, so a page can be
  replayed after a source republishes without the reader having saved anything.
  Before this, a page that depended on a frequently republished source could be
  reproduced for only a few hours. The replay receipt gains `manifest_source`
  (`publication`, `directory` or `live`). A copy that does not match its
  recorded digest fails the replay. Publications made earlier, and sources
  served from an earlier snapshot, carry no copy and still use the live source
  or `--manifests`.
- Activated verified result generation on the public site. Current rows use
  verified producer inputs and include signed rollout reasons. Signed
  withdrawals return HTTP 410; historical routes without verified evidence
  return HTTP 404. Regeneration retains private operator state separately from
  the public output.
  [Verified generation](https://github.com/jeremylongshore/intent-eval-dashboard/pull/121) ·
  [Route handling](https://github.com/jeremylongshore/intent-eval-dashboard/pull/119) ·
  [Operator state](https://github.com/jeremylongshore/intent-eval-dashboard/pull/120)
- Added a public verifier that regenerates result HTML from signed producer
  inputs and compares bytes. The replay establishes reproducibility. Producer signatures authenticate the inputs.
  [HTML replay](https://github.com/jeremylongshore/intent-eval-dashboard/pull/123)
- The deployed Evals registry links to the Core 0.12.1 schema index and serves
  four released schema identifiers. Labs and Evals also link to the
  release-decision comparison on synthetic, precomputed signed evidence.
  [Registry](https://github.com/jeremylongshore/intent-eval-dashboard/pull/127) ·
  [Schema routes](https://github.com/jeremylongshore/intent-eval-dashboard/pull/128) ·
  [Benchmark links](https://github.com/jeremylongshore/intent-eval-dashboard/pull/129)

- Add an opt-in configured private GitHub evidence collector with repository-bound
  credentials, bounded downloads, isolated private output and shared strict
  signature/proof verification. Real enrollment and authenticated deployment
  remain operator-gated; private DSSE admission is explicit.

- Prepare isolated verification-generation stores and exact owned-route migration
  candidates. Bind local application to committed inputs and compiled bytes;
  refuse implicit legacy trust reuse and distinguish preparation from deployment.
  Production migration remains unactivated.

- Reject public manifests with no evidence rows before verification or persistence.
  Empty acquisitions report failure and preserve any prior verified snapshot;
  first acquisition remains honest no-data.

- Enforce literal complete workflow certificate identities, exact DSSE artifact
  binding and actual inclusion proofs in the public Sigstore verifier. Real
  offline certificate, SCT, signature, worker-persistence and independent-log
  controls cover all three boundaries while preserving signed blob compatibility.
  Fixture dependencies also resolve compatible Sigstore core, protobuf and TUF
  transitive patches; qualification covers that graph.

- Align the dashboard's kernel consumer with exact `@intentsolutions/core@0.10.0`
  so verified ingest and report rendering use the current canonical schemas.

- **Repository scaffolding** per DR-035 — README, CLAUDE.md, governance docs, license,
  contributor docs, `tests/TESTING.md` skeleton per the IS Testing SOP, vendored
  `@intentsolutions/audit-harness` dev dependency, and reserved directories `site/`
  (static HTML pages) and `cmd/labs-tui/` (Go TUI deferred to v0.2.0+ pending validated
  demand).
- **v0.1.0 single-file HTML site** (puxu.3) — zero-build static site: Claude-generated
  self-contained HTML per page with one shared `/style.css`. Outsiders can
  `curl` + `view-source` and inspect the entire page. Includes the eval-set browser at
  `/eval-sets/`, anonymous public root, and `/healthz`.
- **VPS deploy workflow** (puxu.3) — GitHub Actions → Tailscale OIDC → force-command SSH
  → rsync of static HTML → `caddy reload` (never restart), per the partner-portals deploy
  pattern in the platform runbook (runbook step 7).
- **Daily-cron eval-set regenerator** (puxu.13) — `scripts/regenerate.py` refreshes the
  eval-set pages on a schedule and commits the result.
- **Evidence Bench j-rig-bench scorecard** (#2) — added the signature-pending Phase A.0
  scorecard (initially not deployed pending signing).
- **Phase A.0 walkthrough + worked example** (#6, #7) — plain-English "what we did + how +
  proof" narrative plus a worked example, the 60-skill list, and an honest scope caveat
  on the Phase A.0 page.
- **Signed Evidence Bench scorecard on the homepage** (#5) — surfaced the signed scorecard
  on the landing page after the Rekor attestation landed.
- **Umbrella back-link** (#8) — link back to the Intent Eval Platform umbrella.
- **Armstrong supervision tree + verify-before-render ingest workers** (puxu.5, #9) — the
  6-worker ingest supervision tree (iec, iel, iah, iaj, iar, ccp) that verifies OIDC
  issuer/subject/`workflow_ref`, Rekor inclusion proof, DSSE signature, and kernel schema
  per row before any render. On failure a worker crashes with a structured reason and the
  supervisor marks `last_known_good_stale_since`.
- **Public results browser** (puxu.6, #10) — renders `gate-result/v1` rows from VERIFIED
  ingest snapshots through the `RenderInput` verify-before-render seam. Ships per-predicate
  counts only, visibility-tier gating (`src/results/visibility.ts`, fail-closed to Tier 2),
  and the **C3 no-aggregate-PASS gate** (`src/results/c3-scan.ts` +
  `scripts/lint-no-aggregate-pass.ts`) wired as a required CI gate that rejects any
  cross-predicate `X/N pass` / `X% pass`.
- **Freshness + decision-mix strip and `/status` USE view** (puxu.7, #11) — top-of-landing
  24-hourly-bucket decision-mix strip plus the `/status` USE-method view of the 6-worker
  ingest pipeline. Absence is shown loudly (`no-data` colored as loudly as `fail`, never
  carried forward), per DR-035 C4.
- **Operator-internal view generator** (puxu.9, #14) — the inverse of the public results
  browser: renders every verified row regardless of tier (no `filterPubliclyVisible`),
  annotates each with WHY it is / isn't public, and emits to `site-internal/` (tailnet-only,
  `noindex`). Reuses the same view-model + render helpers as the public browser.
- **Retraction protocol** (puxu.10, #15) — closed-set `reason_class` denylist
  (`retractions.json`), kernel-validated signed `retraction/v1` Statement (predicate URI at
  `evals.*`, never `labs.*`), a Caddy **410 Gone** snippet generator, and tombstone pages.
  No site rebuild in the takedown path; 4h SLO runbook at
  `000-docs/001-RR-RUNB-retraction-protocol-4h-slo-runbook-2026-06-04.md`.
- **Ops-lite alerting** (puxu.11, #16) — minimal ntfy pager that fires only when a source
  goes silent > 7 days (`SEVEN_DAYS_MS` is the only threshold, fail-closed on clock skew),
  a no-uptime grep-guard (`scripts/check-uptime-claims.ts`) wired as a required CI gate, and
  a best-effort single-operator liveness footer. No PagerDuty, no uptime-SLA claims.
- **Gated teaching-dashboard render lane** (#18) — internal-testing Pillar 1 render lane,
  gated and separate from the public origin.
- **Production `ManifestUrlResolver`** (#19) — wires `iec` to its GitHub Release manifest so
  ingest pulls a real upstream attestation.
- **Live ingest → render pipeline** (#20) — end-to-end verify-before-render pipeline proven
  on `iec`, turning the ingest workers into a working render path.
- **Live ingest-render in the daily cron** (nr75.10, #21) — the daily regenerator now runs
  the live ingest-render pass in addition to the eval-set refresh.
- **Pinned-OIDC-subject confirmations** (nr75.11–nr75.13, #23, #24, #25) — confirmed pinned
  OIDC subjects / tag-ref workflows for `iaj`, `iah` (plus a harness-hash explainer), and
  `iel`.
- **Last-known-good ingest store** (nr75.17, #27) — persists the last-known-good ingest store
  so a partial fetch miss no longer regresses already-rendered rows.
- **HTML structural-diff CI gate for Phase A.0 arm symmetry** (puxu.12, #29) — CI gate that
  structurally diffs the rendered HTML to enforce symmetric Phase A.0 arms.
- **Tailnet-only J-Rig unified-report consumer** (IEP-EVAL-EVOLUTION-001,
  `bd_000-projects-htjt.5`) — validates J-Rig's `j-rig/unified-report/v1` JSON,
  renders explicit cell-level metrics with Wilson uncertainty and Raw Run lineage,
  makes no-data loud, and refuses to write the unsigned local projection into
  the public `site/` origin. Operator command: `pnpm run generate:eval-report`.

### Changed

- **Read signed evidence one row at a time** — the kernel dependency moves from
  `@intentsolutions/core` 0.13.0 to 0.14.0. Ingest and render-time re-verification now
  read statement payloads with `readEvidenceBundlePayload` and legacy bodies with
  `readGateResultV1Row` (Core RFC 017 section 8). A row whose closed member
  (`gate_decision`, `advisory_severity`, `replay_fidelity_level`,
  `coverage_detail[].status`) holds a value this kernel does not know, or a statement of
  another predicate type, no longer rejects the whole bundle. The row is kept, recorded
  in the snapshot's `rowFindings` as not valid and not covered with the unknown value
  named, and never rendered, so it is never a pass. A malformed row still fails the
  bundle closed, and every kept row still counts toward the signed digest, `row_count`,
  `subject_set` and `predicate_uri_set` checks.

- **Read signed evidence with the kernel's reader schemas** — the kernel dependency moves
  from `@intentsolutions/core` 0.10.0 to 0.13.0. Ingest and render-time re-verification now
  read `gate-result/v1` bodies and statement payloads with `GateResultV1ReaderSchema` and
  `EvidenceBundlePayloadReaderSchema`. A row whose producer added a field this kernel does
  not know is ingested instead of crashing the worker, and that field never reaches a
  rendered page. Every known field and cross-field invariant is enforced as before.
  Signature, identity, transparency-log and digest checks are unchanged: digests still cover
  the producer's bytes. An unknown key on the signed bundle metadata or the statement
  envelope is still refused.

- **Documented report CLI separator compatibility** (`bd_000-projects-htjt.4.2`, #69) —
  `generate:eval-report` now accepts the literal `--` passed by some pnpm versions,
  while retaining direct invocation compatibility and the public-site refusal.

- **Site format: Astro → single-file HTML** for v0.1.0 — replaced the original plan-rank
  Astro choice with Claude-generated self-contained HTML + one shared `/style.css` (zero
  build step; deploy is rsync of `.html` files). Astro is adopted at Phase 2 when interactive
  surfaces arrive (results browser puxu.6 + freshness strip puxu.7). Acting-head decision
  2026-05-30; DR-035 council-ratified bindings unaffected (site generator was a plan-level
  choice, not a council item).
- **Phase A.0 attestation: PENDING → signed** (#3) — flipped the Phase A.0 attestation to
  signed against Rekor index 1689291334.
- **Consume `@intentsolutions/core@0.2.0` from npm** (#12) — switched the kernel dependency
  to the published `0.2.0` npm package and dropped the `file:` bridge.
- **Bump `@intentsolutions/audit-harness`** (#13) — upgraded the vendored harness dev
  dependency from `^0.1.0` to `^1.1.5`.
- **Cron deploy trigger after self-update** (nr75.10, #22) — the regenerator now triggers a
  deploy after its own cron commit so refreshed pages actually ship.

### Fixed

- **The aggregate-pass scanner now runs in time proportional to the page**
  (bd_000-projects-g0ziy.32). `scanForAggregatePass` recomputed each token's
  scope from scratch: it re-ran the grouping-tag regex over the whole document
  and re-counted the scope's predicate URIs once per token, so a page a
  publisher can influence could hold the required C3 gate for minutes (about
  2 s at 100 KB, four times that per doubling; 23 s at 200 KB for a run of
  unterminated `<li`). Scopes are now found in one forward sweep. Findings are
  unchanged: a differential test compares the sweep with the previous scope
  logic on 6,000 generated pages, and both agree on every file under `site/`.
  A 3 MiB page of tokens scans in about 2 s.

- Preserve repository-specific gate-row provenance and fallback Rekor anchors
  for identical bundle keys, with atomic v2 sidecar writes and matching-only
  legacy reads (puxu.23). Public and internal consumers retain repo context and
  signed-body checks; no live migration or deployment is claimed.

- **Marketplace ingest pin follows the source repo rename** (`ingest/pinned-subjects.json`, `ccp`):
  `jeremylongshore/claude-code-plugins-plus-skills` became `jeremylongshore/tons-of-skills-marketplace`
  on GitHub, so every new certificate's OIDC subject and `workflow_ref` carried the new slug and
  the pin rejected every nightly manifest as `oidc_subject_mismatch` from 2026-08-26 to 2026-09-06
  (twelve nights of `ccp: no-data`, last-known-good rendered behind a stale badge). Pin repointed;
  `pinConsistencyIssues()` added to `pinned-loader.ts` and
  `pinned-subjects.consistency.test.ts` asserts every shipped pin names its own repo, with a
  negative test proving the pre-rename shape is caught. Found by the 2026-09 conference audit
  (intent-os `000-docs/215-PP-PLAN-intent-conference-strategy-2026.md`).
- **Raw Rekor API links on the scorecard** (#4) — switched the scorecard to raw Rekor API
  links because `search.sigstore.dev` deep-links were returning 403 / flaking.
- **Guard the cron against transient manifest-fetch blackouts** (#26) — the regenerator no
  longer regresses rows on a transient upstream manifest-fetch failure.
- **Loud-absence carry-through + iar OIDC tag-ref pin** (#28) — corrected loud-absence
  carry-through behavior and pinned the `iar` OIDC tag-ref.

[Unreleased]: https://github.com/jeremylongshore/intent-eval-dashboard
