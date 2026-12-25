import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  assertAvailable,
  checkRetainedManifest,
  comparePublicBytes,
  pageSources,
  parseRetainedInputs,
  publicationReader,
  publishedClocks,
  selectManifest,
} from './replay-public-results.mjs';

const timestamp = '2026-12-01T20:33:55.895Z';
const status = '<p class="status-updated">Snapshot from <time datetime="' + timestamp + '">';
const repos = ['iec', 'jrig'];
const directory = '/results/iec/sha256-' + '4'.repeat(64) + '/';
const table = (...rows) =>
  '<table class="freshness-strip"><tbody>' + rows.join('') + '</tbody></table>';
const row = (repo, state = 'fresh') =>
  '<tr><td><a href="/results/' +
  repo +
  '/"><code>' +
  repo +
  '</code></a></td><td><span class="badge badge--' +
  state +
  '">1 row</span></td><td><code>' +
  timestamp +
  '</code></td></tr>';

test('uses the public sources required by each result view and confines requests to generated paths', () => {
  for (const route of ['/evals/', '/results/', '/results/iec/'])
    assert.deepEqual(pageSources(route, repos), repos);
  assert.deepEqual(pageSources(directory, repos), ['iec']);
  for (const route of [
    '/internal/results/',
    '/results/private/',
    '/healthz',
    directory + 'index.html',
    directory + '\n',
    '/results/iec/../',
  ])
    assert.throws(() => pageSources(route, repos));
});
test('reads clock context from the pinned status and source inventory and preserves unavailable states', () => {
  const { clocks, renderedAt } = publishedClocks(
    table(row('iec'), row('jrig', 'stale')),
    status,
    repos,
  );
  assert.equal(renderedAt, timestamp);
  assert.equal(clocks.get('iec'), timestamp);
  assert.equal(clocks.get('jrig'), null);
  for (const html of [
    table(row('iec')),
    table(row('iec'), row('iec')),
    table(row('iec'), row('unknown')),
    table(row('iec'), row('jrig').replace(timestamp, 'today')),
  ])
    assert.throws(() => publishedClocks(html, status, repos));
  assert.throws(() => publishedClocks(table(...repos.map((r) => row(r))), '', repos));
});
test('refuses each alias for a withdrawn result', () => {
  for (const alias of [directory, directory.slice(0, -1), directory + 'index.html'])
    assert.throws(() => assertAvailable([{ deep_url_path: alias }], directory), /withdrawn/);
  assert.doesNotThrow(() => assertAvailable([{ deep_url_path: directory }], '/results/iec/'));
});
test('requires byte equality against both the selected Git publication and the observed page', () => {
  const a = Buffer.from('abc');
  const b = Buffer.from('abc\n');
  assert.equal(
    comparePublicBytes(a, a, a),
    'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.throws(() => comparePublicBytes(a, b, b), /publication/);
  assert.throws(() => comparePublicBytes(a, a, b), /Observed/);
});

// The index text `buildReplayInputFiles` writes for these two bodies. The same
// text is asserted in src/ingest/replay-inputs.test.ts, so the writer and this
// reader cannot drift apart without one of the two tests failing.
const iecBody = Buffer.from('{"repo":"iec","note":"\u00e9\u2713 ok"}');
const jrigBody = Buffer.from('{\n  "repo": "jrig",\n  "rows": []\n}\n');
const GOLDEN_INDEX =
  '{\n' +
  '  "schema": "dashboard-replay-inputs/v1",\n' +
  '  "inputs": [\n' +
  '    {\n' +
  '      "repo": "iec",\n' +
  '      "path": "replay-inputs/iec.json",\n' +
  '      "sha256": "86ca41d751bad0d603a0d9816213b1b7e6144a55a0bb3111c4b7fecb9a20a767",\n' +
  '      "bytes": 32\n' +
  '    },\n' +
  '    {\n' +
  '      "repo": "jrig",\n' +
  '      "path": "replay-inputs/jrig.json",\n' +
  '      "sha256": "b986214a2d3203462fad465e1c8765868be24c222d7e63f342850fa8ddc634b2",\n' +
  '      "bytes": 35\n' +
  '    }\n' +
  '  ]\n' +
  '}\n';
const neverLive = () => assert.fail('the live source must not be contacted');

test('reads the index a publication writes and accepts only the fixed path of a known source', () => {
  const retained = parseRetainedInputs(GOLDEN_INDEX, repos);
  assert.deepEqual([...retained.keys()], ['iec', 'jrig']);
  assert.deepEqual(retained.get('jrig'), {
    path: 'replay-inputs/jrig.json',
    sha256: 'b986214a2d3203462fad465e1c8765868be24c222d7e63f342850fa8ddc634b2',
    bytes: 35,
  });
  assert.equal(
    parseRetainedInputs('{"schema":"dashboard-replay-inputs/v1","inputs":[]}', repos).size,
    0,
  );
  const index = JSON.parse(GOLDEN_INDEX);
  const broken = (change) => {
    const copy = structuredClone(index);
    change(copy);
    return JSON.stringify(copy);
  };
  for (const text of [
    'not json',
    'null',
    '[]',
    broken((i) => (i.schema = 'dashboard-replay-inputs/v2')),
    broken((i) => (i.extra = true)),
    broken((i) => delete i.inputs),
    broken((i) => (i.inputs = {})),
    broken((i) => (i.inputs[0] = null)),
    broken((i) => (i.inputs[0].repo = 'unknown')),
    broken((i) => (i.inputs[1].repo = 'iec')),
    broken((i) => Object.assign(i.inputs[0], { repo: 'qmd', path: 'replay-inputs/qmd.json' })),
    broken((i) => Object.assign(i.inputs[1], { repo: 'iec', path: 'replay-inputs/iec.json' })),
    broken((i) => (i.inputs[0].path = 'results/index.html')),
    broken((i) => (i.inputs[0].path = 'replay-inputs/jrig.json')),
    broken((i) => (i.inputs[0].path = '../../README.md')),
    broken((i) => (i.inputs[0].sha256 = i.inputs[0].sha256.toUpperCase())),
    broken((i) => (i.inputs[0].sha256 = i.inputs[0].sha256.slice(1))),
    broken((i) => (i.inputs[0].sha256 = i.inputs[0].sha256 + '\n')),
    broken((i) => (i.inputs[0].bytes = '33')),
    broken((i) => (i.inputs[0].bytes = -1)),
    broken((i) => (i.inputs[0].bytes = 1.5)),
    broken((i) => (i.inputs[0].note = 'x')),
    broken((i) => delete i.inputs[0].bytes),
  ])
    assert.throws(() => parseRetainedInputs(text, repos), undefined, text);
});

test('refuses a retained manifest that is not the bytes its index describes', () => {
  const entry = parseRetainedInputs(GOLDEN_INDEX, repos).get('jrig');
  assert.equal(checkRetainedManifest('jrig', entry, jrigBody), jrigBody);
  const sameLength = Buffer.from(jrigBody);
  sameLength[10] ^= 1;
  for (const bytes of [sameLength, jrigBody.subarray(1), Buffer.concat([jrigBody, jrigBody])])
    assert.throws(() => checkRetainedManifest('jrig', entry, bytes), /recorded digest/);
});

test('prefers a supplied directory, then the publication copy, and only then the live source', async () => {
  const retained = parseRetainedInputs(GOLDEN_INDEX, repos);
  const readPublished = (path) => ({ 'replay-inputs/iec.json': iecBody })[path];
  const dir = mkdtempSync(join(tmpdir(), 'replay-dir-'));
  try {
    writeFileSync(join(dir, 'iec.json'), 'from the reader');
    assert.deepEqual(
      await selectManifest('iec', {
        directory: dir,
        retained,
        readPublished,
        fetchLive: neverLive,
      }),
      { bytes: Buffer.from('from the reader'), source: 'directory' },
    );
    await assert.rejects(
      selectManifest('jrig', { directory: dir, retained, readPublished, fetchLive: neverLive }),
      /ENOENT/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(await selectManifest('iec', { retained, readPublished, fetchLive: neverLive }), {
    bytes: iecBody,
    source: 'publication',
  });
  // A publication that kept no copy for this source, and one that predates retention.
  const live = Buffer.from('current release');
  for (const none of [new Map(), null])
    assert.deepEqual(
      await selectManifest('iec', { retained: none, readPublished, fetchLive: async () => live }),
      { bytes: live, source: 'live' },
    );
  // A damaged copy fails the replay. It never falls back to the live source.
  await assert.rejects(
    selectManifest('iec', { retained, readPublished: () => jrigBody, fetchLive: neverLive }),
    /recorded digest/,
  );
});

test('replays the inputs of an earlier publication after its source has republished', async () => {
  const root = mkdtempSync(join(tmpdir(), 'replay-publication-'));
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_AUTHOR_NAME: 'fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    }).trim();
  const publish = (files) => {
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(join(root, 'site', path, '..'), { recursive: true });
      writeFileSync(join(root, 'site', path), bytes);
    }
    git('add', '-A');
    git('commit', '--quiet', '--no-gpg-sign', '--allow-empty', '-m', 'publication');
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '--quiet');
    // Before retention existed: pages only.
    const before = publish({ 'results/index.html': 'page 0' });
    // The publication under review, rendered from the bodies above.
    const reviewed = publish({
      'results/index.html': 'page 1',
      'replay-inputs/index.json': GOLDEN_INDEX,
      'replay-inputs/iec.json': iecBody,
      'replay-inputs/jrig.json': jrigBody,
    });
    // The next day jrig has republished and the dashboard has published again.
    const republished = Buffer.from('{\n  "repo": "jrig",\n  "rows": ["new"]\n}\n');
    publish({ 'results/index.html': 'page 2', 'replay-inputs/jrig.json': republished });

    const replay = async (publication, fetchLive) => {
      const { read, has } = publicationReader(root, publication);
      const retained = has('replay-inputs/index.json')
        ? parseRetainedInputs(read('replay-inputs/index.json').toString('utf8'), repos)
        : null;
      const picked = {};
      for (const repo of repos)
        picked[repo] = await selectManifest(repo, { retained, readPublished: read, fetchLive });
      return picked;
    };

    // The reviewed publication still yields the bytes it was rendered from, with
    // no network, although both the live source and the repository head moved on.
    const picked = await replay(reviewed, neverLive);
    assert.deepEqual(picked.jrig, { bytes: jrigBody, source: 'publication' });
    assert.deepEqual(picked.iec, { bytes: iecBody, source: 'publication' });

    // The older publication has nothing retained: it can only ask the source,
    // which now serves different bytes. This is the gap retention closes.
    const old = await replay(before, async () => republished);
    assert.deepEqual(old.jrig, { bytes: republished, source: 'live' });

    // The head publication changed jrig's file but not the index: that copy no
    // longer matches its recorded digest and is refused.
    const { read } = publicationReader(root, git('rev-parse', 'HEAD'));
    const stale = parseRetainedInputs(read('replay-inputs/index.json').toString('utf8'), repos);
    await assert.rejects(
      selectManifest('jrig', { retained: stale, readPublished: read, fetchLive: neverLive }),
      /recorded digest/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
