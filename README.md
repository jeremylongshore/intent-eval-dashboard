# intent-eval-dashboard

<!-- intent-select-partner:start -->
<p><a href="https://intentsolutions.io/"><img src="assets/brand/claude-select-partner.svg" alt="Intent Solutions: Claude Partner Network Select Services Partner" width="300" height="95" /></a></p>

Intent Solutions is a Claude Partner Network Select Services Partner.
<!-- intent-select-partner:end -->

Part of the **[Intent Eval Platform](https://github.com/intent-solutions-io/intent-eval-platform)** — the umbrella grouping the platform's six repos: five converge via a shared Evidence Bundle schema (`intent-eval-core`, `intent-eval-lab`, `audit-harness`, `j-rig-skill-binary-eval`, `intent-rollout-gate`), and this repo — `intent-eval-dashboard` — is the satellite consumer (not part of the convergence taxonomy).

> Public reports dashboard for the Intent Eval Platform. Live at [labs.intentsolutions.io](https://labs.intentsolutions.io).

The 6th member of the Intent Eval Platform. Renders eval-set methodology + signed Evidence Bundles + gate results from the 5 platform repos and selected external consumers. Methodology-first surface — the eval-set browser ships before any results browser.

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/U5S225PTME)

## Where this fits

| Repo | Role |
|---|---|
| [`intent-eval-core`](https://github.com/jeremylongshore/intent-eval-core) | Canonical contracts kernel — types, schemas, validators |
| [`intent-eval-lab`](https://github.com/jeremylongshore/intent-eval-lab) | Methodology + Decision Records + Blueprints (constitution) |
| [`intent-audit-harness`](https://github.com/jeremylongshore/intent-audit-harness) | Deterministic gates + emit-evidence |
| [`j-rig-skill-binary-eval`](https://github.com/jeremylongshore/j-rig-skill-binary-eval) | Behavioral eval + provider adapters |
| [`intent-rollout-gate`](https://github.com/jeremylongshore/intent-rollout-gate) | GitHub Action consuming Evidence Bundles for ship/no-ship decisions |
| **`intent-eval-dashboard`** | **Renders the above for public + tailnet-internal audiences** |

## Status

**Built and live at [labs.intentsolutions.io](https://labs.intentsolutions.io).** The eval-set browser, results browser (`gate-result/v1` rows from verified ingest snapshots), freshness + decision-mix strip, `/status` USE-method view, operator-internal view, retraction protocol, and ops-lite alerting are all shipped (beads puxu.6/.7/.9/.10/.11). The 6-worker verify-before-render ingest tree and the live ingest→render pipeline are running in the daily cron. Tracking at [issue #1](https://github.com/jeremylongshore/intent-eval-dashboard/issues/1) (umbrella).

Ratified by ISEDC Session 8 — see [DR-035](https://github.com/jeremylongshore/intent-eval-lab/blob/main/000-docs/035-AT-DECR-isedc-council-session-8-labs-dashboard-2026-05-29.md) on the lab repo.

## What's here at v0.1.0

- **Eval-set browser** at `labs.intentsolutions.io/eval-sets/` — versioned, lineage-tracked spec rendering
- **Public anonymous root** — methodology docs, freshness strip (stub at v0.1.0), end-to-end signed example
- **Operator-internal view** — separate tailnet-only hostname, Tailscale identity, all reports regardless of public visibility tags
- **J-Rig unified report surface** — explicit cell metrics + Raw Run lineage under `site-internal/`, clearly labeled as an unsigned local projection

**Site format:** single-file HTML per page at v0.1.0 (zero build step; pure rsync deploy). Astro adopted at Phase 2 when interactive surfaces arrive. Acting-head decision 2026-05-30 — see plan file for reasoning.

## Operator-internal view (tailnet-only) — `site-internal/`

The public results browser at `/results/` renders **only publicly-visible rows** — it applies the visibility-tier filter, so Tier-2-no-consent, Tier-3, and Tier-1-under-embargo rows are absent. The **operator-internal view is the inverse**: it renders **every** verified row regardless of visibility tier, for operators on the tailnet, and annotates each row with its tier so an operator can see *why* a row is or isn't public.

| Concern | Public browser | Operator-internal view |
|---|---|---|
| Generator | `src/results/generate.ts` + `scripts/generate-results.ts` | `src/results/generate-internal.ts` + `scripts/generate-internal.ts` |
| Visibility filter | applies `filterPubliclyVisible` | **skips it** — all tiers render |
| Per-row tier annotation | n/a | `tier N — public` / `… — internal-only` badge per row |
| View-model / 4-timestamp surface | `row-model.ts` | **same** `row-model.ts` |
| HTML helpers | `render-html.ts` | reuses `render-html.ts` + adds a Visibility column (`render-internal.ts`) |
| USE-method view | `/status` | embedded on the internal index (reuses `freshness/render-strip.ts`) |
| Output directory | `site/` | **`site-internal/`** (never `site/`) |
| C3 no-aggregate-PASS% gate | enforced | **also enforced** (per-predicate counts only) |

Generate it with:

```bash
pnpm run generate:internal      # writes site-internal/internal/results/*
pnpm run lint:c3:internal       # C3 gate over the internal output
```

(Both are wired into `pnpm run check`.)

### Strict `site/` vs `site-internal/` separation — the load-bearing binding

`site-internal/` is **tailnet-only and must never be served from the public origin.** The separation is enforced structurally:

- The public Caddy block serves `/srv/intent-eval-dashboard/site/` only.
- The public `deploy.yml` triggers on `paths: ['site/**']` (a change to `site-internal/**` does **not** redeploy the public site), and its smoke-file checks, C3 scan, and predicate-URI scan all target `site` only.
- Every operator-internal writer **refuses** to write into the public origin: the target may not be `site/`, anywhere inside it (`site/sub`), or a symlink that resolves into it. The check is one shared guard, `src/lib/operator-internal-root.ts`, enforced inside the library writers so scripts and the live ingest-render path all inherit it; the scripts exit 2.
- The internal pages are `noindex, nofollow` with no public `canonical`, and self-identify via `<meta name="iep-surface" content="tailnet-only">`.

`site-internal/`'s generated HTML *is* committed (so the VPS `git reset --hard` checkout has it on disk for the future tailnet block); only build artifacts under it are gitignored, mirroring `site/`.

### Deploy is a documented human-gated follow-up (NOT in this change)

The tailnet-only **hostname** (e.g. `labs-internal.<tailnet>`), the **Tailscale-identity-gated Caddy block** that serves `site-internal/`, and the DNS/port wiring are a **human-gated VPS ops step** — they are intentionally **not** implemented here. This change builds the generator + its output only. Per the puxu.9 bead and the VP DevRel binding (DR-035 § 8): **no basicauth on this hostname — Tailscale identity is the gate.** It matches the existing tailnet-only infra pattern (Netdata at `intentsolutions:19999`, ntfy at `intentsolutions:8080`). Until that ops step is done, there is **no route** to this output.

## J-Rig unified evaluation report (tailnet-only)

The dashboard has a narrow consumer lane for the versioned JSON emitted by
J-Rig's `report --unified --json` command. It renders the selected immutable
Grader snapshot, explicit Task × Config × Model cell metrics, Wilson uncertainty,
and Raw Run lifecycle lineage at:

```text
site-internal/internal/eval-reports/j-rig/index.html
```

Generate it only when an operator supplies a concrete report file:

```bash
pnpm run build
pnpm run generate:eval-report -- /path/to/unified-report.json site-internal
```

This page is `noindex, nofollow`, tailnet-only, and explicitly **not** a signed
Evidence Bundle or rollout decision. The parser fails closed on malformed input,
the writer refuses `site/`, and no-data is rendered loudly. The upstream wire
contract is documented in J-Rig's `034-AT-SPEC-unified-report-json-markdown`
document; the dashboard is only a defensive consumer and renderer.

## Beyond the v0.1.0 baseline (shipped)

The dashboard now consumes `@intentsolutions/core@0.10.0` (`pre_registration_hash`, `retraction/v1`, `dashboard-render/v1`, and the `UsageEvent`/`HumanReview` entities behind the per-skill signals surface) and the following are **built and committed** on top of the original v0.1.0 methodology-first cut: the 6-worker verify-before-render ingest supervision tree, the results browser, the retraction protocol with its Caddy 410 kill-switch, ops-lite alerting, the Phase A.0 symmetric-render HTML structural-diff gate (puxu.12), the internal teaching-dashboard testing lane (`site-internal/internal/testing/`), and the public per-skill adoption + human-trust signals surface (`site/skills/`). See `CLAUDE.md` for the per-feature module map.

Still genuinely deferred: the Astro migration (the site remains single-file HTML) and the tailnet/basicauth VPS deploy wiring for the operator-internal surfaces (a documented human-gated ops step).

## Anti-goals (hard refusal triggers — see DR-035 § 8)

- **No predicate URIs at `labs.*`** — predicate URIs live exclusively at `evals.intentsolutions.io`
- **No aggregate PASS%** across heterogeneous predicates (information-architecture lock + CI lint)
- **No partner-implicated bundle publication** without written consent
- **No asymmetric Phase A.0 rendering** — symmetric arms or blog-only fallback

## License

Apache 2.0.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). DCO sign-off required; conventional-commit titles; partner-name vendor-generic discipline enforced via CI grep gate.

## Collector restart telemetry

After building, `node --experimental-strip-types scripts/ingest-render.ts --supervised`
runs the existing verify-before-render workers through their one-for-one supervisor.
The daily/manual `regenerate.yml` invocation selects this mode. The eight repo workers retain serial execution across fetch, verification and
persistence; verified gate-row sidecars are scoped by repo even when bundle bytes are shared. Failed workers
are retried independently; activation can increase total requests, not active worker concurrency.
Serialization prevents overlapping worker writes; repository-scoped storage preserves both
verified associations when two repos share a bundle key. Each repo keeps the existing budget of three
restarts in a rolling hour. History is scoped to this invocation, not persisted across
cron runs; attempts spanning an hour do not have a hard four-attempt ceiling.

The status view reports observed restart events and supervisor escalation for this
collection. Successful verification still precedes snapshot/body publication; a failed
repo cannot change a healthy sibling's verified result. The seven-day-silence paging
policy is unchanged. This does not measure restarts of the outer workflow or VPS process.
Without `--supervised`, collection retains one attempt per repo and the status card
shows **Not recorded**, rather than inventing a measured zero.

The prepared workflow change requires reviewed delivery before live activation can be
claimed. Regeneration commits generated HTML and explicitly dispatches the deployment
workflow, so do not use a live dispatch as a local test. Review the additional retry requests and collection duration before activation. Rollback removes `--supervised` from the
regeneration command (or reverts this bounded change), restoring single-pass/unknown
telemetry without deleting the last-known-good store or changing verification policy.

## Repository-scoped gate-row storage

Gate-row sidecars are written to `gate-rows/v2/<repo>/<bundle-digest>.json`.
The worker supplies the repo only after its pinned identity and signed evidence
checks pass. Both public and internal readers carry the requested repo from the
render state, require a matching stored repo, and retain signed-body validation.
Identical bundle bytes from different repos therefore retain distinct sidecars
and fallback Rekor anchors. This fixes attribution overwrite; no authentication
bypass was demonstrated in the previous implementation.

A missing v2 file may read `gate-rows/<bundle-digest>.json` only if that legacy
record names the requested repo. Present malformed, mismatched or unreadable v2
files never fall back to legacy data. Writes do not modify the legacy namespace.
Earlier overwritten associations cannot be reconstructed from that shared file;
verified re-ingest is required. Missing evidence stays visibly no-data.

Writes use a private, exclusive sibling temporary file and atomic rename, with
cleanup after ordinary failures. Readers observe complete old or new rows during
replacement. This is not a transaction with snapshot persistence, a power-loss
durability guarantee, or protection against a malicious local filesystem writer.
An abruptly killed process can leave an unused temporary file; readers ignore it.
The change does not increase worker concurrency or change signing/visibility policy.

This describes prepared code, not confirmed live deployment or store migration.
Do not flatten v2 records into the shared legacy namespace. An old binary ignores
v2 and can revive stale or colliding legacy associations, so blind downgrade is
not a safe rollback. Retain a v2-aware reader while reverting unrelated behavior,
or stop collection and serve the last verified generated site while preparing a
corrected forward fix. Preserve both namespaces and snapshots; do not delete data
or re-label cached rows to manufacture provenance.

## Private evidence ingestion

The opt-in `scripts/ingest-private.ts` command uses protected enrollment and
repository-bound credentials to collect release manifests into an isolated private
store and internal testing output. State and output use the same authentication
policy/enrollment generation; old or copied caches are not promoted. It never joins the public regeneration,
freshness/status, cache or deployment path. See the
[private collection runbook](000-docs/004-RR-RUNB-private-evidence-ingestion-2026-11-12.md)
for configuration, limits, authenticated-serving requirements and rollback.
Implementation qualification does not authorize real source enrollment or serving.
