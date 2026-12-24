/**
 * Proves the pull-request escape-scan step refuses what it exists to refuse,
 * and never reports success when it scanned nothing. Each case commits a
 * change in a throwaway worktree of this repository and runs the same script
 * CI runs, so the scanner, its policy file and the hash manifest are the real
 * ones.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'scripts/escape-scan-change.sh');
const scratch = mkdtempSync(join(tmpdir(), 'escape-scan-change-'));
const tree = join(scratch, 'tree');
const git = (cwd, ...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=escape-scan-test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd, encoding: 'utf8' },
  ).trim();

git(root, 'worktree', 'add', '--quiet', '--detach', tree, 'HEAD');
after(() => {
  git(root, 'worktree', 'remove', '--force', tree);
  rmSync(scratch, { recursive: true, force: true });
});
const base = git(tree, 'rev-parse', 'HEAD');

/** Commit one change on top of the base and scan it. */
function scan(change) {
  git(tree, 'checkout', '--quiet', '--detach', base);
  change();
  git(tree, 'add', '--all');
  git(tree, 'commit', '--quiet', '--no-verify', '--message', 'test change');
  return spawnSync(script, [base, 'HEAD'], { cwd: tree, encoding: 'utf8' });
}
// Assembled at run time so this file does not itself add a skip marker to a diff.
const skipped = `\nit.${'skip'}('is switched off', () => {});\n`;
const testFile = join(tree, 'src/results/c3-scan.test.ts');

test('an ordinary change passes', () => {
  const run = scan(() => appendFileSync(join(tree, 'README.md'), '\nA sentence.\n'));
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /1 changed file\(s\)/);
});

test('an added skipped test fails', () => {
  const run = scan(() => appendFileSync(testFile, skipped));
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /CHALLENGE/);
});

// audit-harness before 3.1.0 lost its findings on a diff larger than a pipe
// buffer and reported it clean.
test('an added skipped test fails inside a diff larger than a pipe buffer', () => {
  const run = scan(() => {
    appendFileSync(testFile, skipped);
    writeFileSync(join(tree, 'src/results/large-fixture.txt'), 'filler line\n'.repeat(8_000));
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
});

test('a change to a hash-pinned file without a new pin is refused', () => {
  const run = scan(() => appendFileSync(join(tree, 'tests/TESTING.md'), '\nAn unpinned edit.\n'));
  assert.equal(run.status, 2, run.stdout + run.stderr);
});

test('a scan of nothing is a failure, not a pass', () => {
  git(tree, 'checkout', '--quiet', '--detach', base);
  const same = spawnSync(script, [base, base], { cwd: tree, encoding: 'utf8' });
  assert.equal(same.status, 2);
  assert.match(same.stderr, /nothing was scanned/);
  const unknown = spawnSync(script, [base, '0'.repeat(40)], { cwd: tree, encoding: 'utf8' });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /nothing was scanned/);
  const missing = spawnSync(script, [base], { cwd: tree, encoding: 'utf8' });
  assert.equal(missing.status, 2);
});
