/** Independent public result replay. The isolated checkout owns all renderer and policy imports. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const iso = (value) => {
  if (typeof value !== 'string' || new Date(value).toISOString() !== value)
    throw new Error('Missing or invalid published render timestamp');
  return value;
};

/** Clock inputs come from independently selected Git history, never from HTML under test. */
export function publishedClocks(results, status, repos) {
  const table = results.match(/<table class="freshness-strip">([\s\S]*?)<\/table>/)?.[1];
  if (!table) throw new Error('Published source freshness table unavailable');
  const clocks = new Map();
  for (const match of table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    if (!match[1].includes('<td>')) continue;
    const source = match[1].match(
      /<td><a href="\/results\/([a-z]+)\/"><code>([a-z]+)<\/code><\/a><\/td>/,
    );
    const timestamp = match[1].match(/<td><code>([^<]+)<\/code><\/td>/)?.[1];
    if (!source || source[1] !== source[2] || !repos.includes(source[1]) || clocks.has(source[1]))
      throw new Error('Unexpected source in published freshness table');
    clocks.set(source[1], match[1].includes('class="badge badge--fresh"') ? iso(timestamp) : null);
  }
  if (clocks.size !== repos.length) throw new Error('Incomplete published source inventory');
  return {
    clocks,
    renderedAt: iso(
      status.match(/<p class="status-updated">Snapshot from <time datetime="([^"]+)"/)?.[1],
    ),
  };
}

export function pageSources(route, repos) {
  if (route === '/evals/' || route === '/results/') return repos;
  const m = /^\/results\/([a-z]+)\/(?:sha256-[0-9a-f]{64}\/)?$/.exec(route);
  if (!m || !repos.includes(m[1]) || m[0] !== route)
    throw new Error('Unsupported public result URL');
  // Per-repository indexes include the oldest ingest timestamp across all sources.
  return route.includes('/sha256-') ? [m[1]] : repos;
}

/** Directory, unslashed and explicit-index retractions all withdraw the same public page. */
export function assertAvailable(entries, route) {
  for (const entry of entries) {
    let base = entry.deep_url_path;
    if (base.endsWith('/index.html')) base = base.slice(0, -'/index.html'.length);
    let end = base.length;
    while (end && base[end - 1] === '/') end--;
    if (base.slice(0, end) + '/' === route) throw new Error('Result withdrawn in this publication');
  }
}

export function comparePublicBytes(replayed, published, observed) {
  if (!replayed.equals(published))
    throw new Error('Reconstructed bytes differ from the selected publication');
  if (!replayed.equals(observed))
    throw new Error('Observed HTML differs from the verified reconstruction');
  return digest(replayed);
}

async function getBytes(url, follow = false) {
  const response = await fetch(url, {
    redirect: follow ? 'follow' : 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('Public fetch returned HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { html: { type: 'string' }, manifests: { type: 'string' } },
  });
  const [checkout, scratch, publication, route] = positionals;
  if (positionals.length !== 4 || !/^[0-9a-f]{40}$/.test(publication))
    throw new Error('Invalid invocation; use verify.sh');
  const verifierRoot = fileURLToPath(new URL('..', import.meta.url));
  const published = (path) =>
    execFileSync(
      'git',
      ['--no-replace-objects', '-C', verifierRoot, 'show', publication + ':site/' + path],
      { maxBuffer: 32 * 1024 * 1024 },
    );
  const git = (...args) =>
    execFileSync('git', ['--no-replace-objects', '-C', checkout, ...args], {
      encoding: 'utf8',
    }).trim();
  const load = (path) => import(pathToFileURL(join(checkout, path)).href);
  const { verifyBuildProvenance } = await load('scripts/build-provenance.mjs');
  const build = verifyBuildProvenance(checkout);
  const { parsePinnedSubjects } = await load('dist/ingest/pinned-loader.js');
  const { publicVerificationGeneration, artifactMarker } = await load(
    'dist/ingest/verification-generation.js',
  );
  const policy = parsePinnedSubjects(
    JSON.parse(await readFile(join(checkout, 'ingest/pinned-subjects.json'), 'utf8')),
  );
  const renderer = git('rev-parse', 'HEAD'),
    generation = publicVerificationGeneration(policy);
  if (
    published('.verification-generation.json').toString() !== artifactMarker(generation, renderer)
  )
    throw new Error('Published marker disagrees with the selected renderer or policy');
  const { INGEST_REPOS } = await load('dist/ingest/tree.js');
  const selected = pageSources(route, INGEST_REPOS);
  const { RetractionDenylistSchema } = await load('dist/retraction/denylist.js');
  const retractions = RetractionDenylistSchema.parse(
    JSON.parse(
      execFileSync(
        'git',
        [
          '--no-replace-objects',
          '-C',
          verifierRoot,
          'show',
          publication + ':src/retraction/retractions.json',
        ],
        { encoding: 'utf8' },
      ),
    ),
  );
  assertAvailable(retractions, route);
  const { clocks, renderedAt } = publishedClocks(
    published('results/index.html').toString(),
    published('status/index.html').toString(),
    INGEST_REPOS,
  );
  const { makeManifestUrlResolver } = await load('dist/ingest/manifest-urls.js');
  const { SigstoreRowVerifier } = await load('dist/ingest/verifier-sigstore.js');
  const { MemoryContentStore, MemorySnapshotStore } = await load('dist/ingest/storage-memory.js');
  const { MemoryGateRowStore } = await load('dist/ingest/gate-row-store.js');
  const { runIngestWorker } = await load('dist/ingest/worker.js');
  const { canonicalJsonBytes } = await load('dist/ingest/content-address.js');
  const { ContentStoreBundleResolver } = await load('dist/results/bundle-resolver.js');
  const { StoreGateRowSource } = await load('dist/results/store-gate-row-source.js');
  const { buildPublicResultsView, generateResultsFiles } = await load('dist/results/generate.js');
  const contentStore = new MemoryContentStore();
  const snapshotStore = new MemorySnapshotStore();
  const gateRowStore = new MemoryGateRowStore();
  const deps = {
    contentStore,
    snapshotStore,
    gateRowStore,
    pinned: policy,
    verifier: new SigstoreRowVerifier(1),
  };
  const urlFor = makeManifestUrlResolver(policy);
  const repos = [];
  const inputs = [];
  for (const repo of selected) {
    const ingestedAt = clocks.get(repo);
    if (!ingestedAt) throw new Error('Replay requires a fresh input for ' + repo);
    const url = urlFor(repo);
    const manifest = values.manifests
      ? await readFile(join(resolve(values.manifests), repo + '.json'))
      : await getBytes(url, true);
    const snapshot = await runIngestWorker(repo, {
      ...deps,
      fetcher: { fetch: async () => JSON.parse(manifest.toString('utf8')) },
      clock: { nowIso: () => ingestedAt, nowMs: () => Date.parse(ingestedAt) },
    });
    if (!snapshot.bundleKeys.length) throw new Error('No authenticated input bundles for ' + repo);
    repos.push({ repo, snapshot });
    inputs.push({
      repo,
      source_url: url,
      manifest_sha256: digest(manifest),
      ingested_at: ingestedAt,
      snapshot_sha256: digest(canonicalJsonBytes(snapshot)),
      verified_bundles: snapshot.bundleKeys.length,
    });
  }
  const view = await buildPublicResultsView(
    { repos, asOf: renderedAt },
    new ContentStoreBundleResolver(contentStore, new StoreGateRowSource(gateRowStore)),
    renderedAt,
  );
  const filePath = route.slice(1) + 'index.html';
  const file = generateResultsFiles(view).find((entry) => entry.path === filePath);
  if (!file) throw new Error('Page absent from verified public inputs');
  const output = join(scratch, 'output'),
    page = join(output, 'site', filePath);
  await mkdir(dirname(page), { recursive: true });
  await mkdir(join(output, 'site-evals'), { recursive: true });
  await writeFile(page, file.html);
  execFileSync(
    process.execPath,
    ['--experimental-strip-types', join(checkout, 'scripts/sync-public-analytics.ts')],
    { cwd: output, stdio: 'pipe' },
  );
  const observed = values.html
    ? await readFile(resolve(values.html))
    : await getBytes('https://labs.intentsolutions.io' + route);
  const rendered_sha256 = comparePublicBytes(await readFile(page), published(filePath), observed);
  console.log(
    JSON.stringify(
      {
        schema: 'public-result-replay/v1',
        route,
        publication,
        renderer,
        renderer_inputs: build.inputDigest,
        configuration_digest: generation.configurationDigest,
        rendered_at: renderedAt,
        rendered_sha256,
        inputs,
      },
      null,
      2,
    ),
  );
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main(process.argv.slice(2)).catch((error) => {
    console.error('Public render replay failed:', error.message);
    process.exitCode = 1;
  });
