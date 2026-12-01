import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertAvailable,
  comparePublicBytes,
  pageSources,
  publishedClocks,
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
