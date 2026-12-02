/** Exercise the deployed Caddy routing contract using only synthetic local files. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { tombstoneSitePath } from '../dist/retraction/paths.js';
import { renderSnippet } from '../dist/retraction/snippet.js';

test('Labs result routes and evals schema identifiers use separate host contracts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'result-routes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const live = `/results/iec/sha256-${'a'.repeat(64)}/`;
  const withdrawn = `/results/iec/sha256-${'b'.repeat(64)}/`;
  const unavailable = `/results/iec/sha256-${'c'.repeat(64)}/`;
  const hidden = `/results/iec/sha256-${'d'.repeat(64)}/`;
  const entry = {
    content_hash: `sha256:${'b'.repeat(64)}`,
    deep_url_path: withdrawn,
    reason_class: 'partner-request',
    retracted_at: '2026-01-01T00:00:00Z',
  };
  for (const [path, contents] of [
    [`${live}index.html`, 'verified'],
    [`${withdrawn}index.html`, 'withdrawn result'],
    [tombstoneSitePath(withdrawn), 'withdrawal notice'],
    ['/healthz', 'ok'],
  ]) {
    const target = join(root, 'site', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  await writeFile(join(root, 'retractions.snippet'), renderSnippet([entry]));
  await copyFile(
    new URL('../deploy/result-links.caddy', import.meta.url),
    join(root, 'result-links.caddy'),
  );
  const schemas = ['dashboard-render', 'gate-result', 'retraction', 'skill-refiner-pass'];
  await copyFile(
    new URL('../deploy/evals-schema-ids.caddy', import.meta.url),
    join(root, 'evals-schema-ids.caddy'),
  );
  for (const name of schemas) {
    const dir = join(root, 'site-evals', name, 'v1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.html'), 'predicate ' + name);
  }
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const origin = `http://127.0.0.1:${reservation.address().port}`;
  const evals = `http://localhost:${reservation.address().port}`;
  await new Promise((resolve) => reservation.close(resolve));
  const config = join(root, 'Caddyfile');
  await writeFile(
    config,
    `{\n admin off\n auto_https off\n}\n${origin} {\n root * "${root}/site"\n import result-links.caddy\n}\n` +
      `${evals} {\n root * "${root}/site-evals"\n import evals-schema-ids.caddy\n try_files {path} {path}/index.html\n file_server\n}\n`,
  );
  execFileSync('caddy', ['validate', '--config', config], { stdio: 'pipe' });
  const server = spawn('caddy', ['run', '--config', config], { stdio: 'inherit' });
  try {
    let ready = false;
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      try {
        ready = (await (await fetch(`${origin}/healthz`)).text()) === 'ok';
      } catch {
        /* Caddy is starting. */
      }
      if (ready) break;
      await setTimeout(50);
    }
    assert.ok(ready, 'Caddy started and served the fixture');
    for (const [base, status, message] of [
      [live, 200, 'verified'],
      [withdrawn, 410, 'withdrawal notice'],
      [unavailable, 404, 'Browse verified results'],
      [hidden, 404, 'Browse verified results'],
    ]) {
      for (const path of [base, base.slice(0, -1), `${base}index.html`]) {
        const response = await fetch(origin + path);
        assert.equal(response.status, status, path);
        assert.ok((await response.text()).includes(message), path);
      }
    }
    assert.equal(
      await (await fetch(origin + hidden)).text(),
      await (await fetch(origin + unavailable)).text(),
    );
    assert.equal((await fetch(`${origin}/unrelated`)).status, 404);
    for (const name of schemas) {
      const id = `/${name}/v1.schema.json`;
      const response = await fetch(evals + id, { redirect: 'manual' });
      assert.equal(response.status, 307);
      assert.equal(
        response.headers.get('location'),
        `https://cdn.jsdelivr.net/npm/@intentsolutions/core@0.12.1/schemas/v1/${name}.schema.json`,
      );
      assert.equal(await (await fetch(`${evals}/${name}/v1/`)).text(), 'predicate ' + name);
      assert.equal((await fetch(origin + id, { redirect: 'manual' })).status, 404);
    }
    for (const path of ['/unknown/v1.schema.json', '/gate-result/v2.schema.json', '/unrelated']) {
      assert.equal((await fetch(evals + path, { redirect: 'manual' })).status, 404);
    }
  } finally {
    if (server.exitCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
  }
});
