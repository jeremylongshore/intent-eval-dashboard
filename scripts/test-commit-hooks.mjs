/**
 * Proves the local pre-commit hook refuses what it exists to refuse, never
 * reports success when it checked nothing, and that the installer stays out of
 * CI. Each hook case stages a change in a throwaway worktree of this repository
 * and runs the tracked hook file, so the scanner, its policy file and the hash
 * manifest are the real ones.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'commit-hooks-'));
const tree = join(scratch, 'tree');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// The hook's first section calls the Beads CLI when one is installed. These
// cases test the repository's own gates, so that CLI is kept off the path.
const pathWithoutBeads = (process.env.PATH ?? '')
  .split(delimiter)
  .filter((dir) => dir !== '' && !existsSync(join(dir, 'bd')))
  .join(delimiter);
const env = { ...process.env, PATH: pathWithoutBeads };
delete env.CI;

git(root, 'worktree', 'add', '--quiet', '--detach', tree, 'HEAD');
after(() => {
  git(root, 'worktree', 'remove', '--force', tree);
  rmSync(scratch, { recursive: true, force: true });
});
const base = git(tree, 'rev-parse', 'HEAD');
const installed = join(tree, 'node_modules');

/** Stage one change on top of the base and run the hook, as `git commit` would. */
function commitHook(change, { harnessInstalled = true } = {}) {
  git(tree, 'reset', '--quiet', '--hard', base);
  if (existsSync(installed)) unlinkSync(installed);
  if (harnessInstalled) symlinkSync(join(root, 'node_modules'), installed, 'dir');
  for (const file of change()) git(tree, 'add', '--', file);
  return spawnSync(join(tree, '.beads/hooks/pre-commit'), [], { cwd: tree, encoding: 'utf8', env });
}
// Assembled at run time so this file does not itself add a skip marker to a diff.
const skipped = `\nit.${'skip'}('is switched off', () => {});\n`;

test('an ordinary staged change passes, and the scan reports that it ran', () => {
  const run = commitHook(() => {
    appendFileSync(join(tree, 'README.md'), '\nA sentence.\n');
    return ['README.md'];
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /escape-scan: REFUSE=0 CHALLENGE=0 FLAG=0/);
});

test('a staged skipped test is refused', () => {
  const run = commitHook(() => {
    appendFileSync(join(tree, 'src/results/c3-scan.test.ts'), skipped);
    return ['src/results/c3-scan.test.ts'];
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /CHALLENGE=1/);
});

test('an edit to a hash-pinned file without a new pin is refused', () => {
  const run = commitHook(() => {
    appendFileSync(join(tree, 'tests/TESTING.md'), '\nAn unpinned edit.\n');
    return ['tests/TESTING.md'];
  });
  assert.notEqual(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /tests\/TESTING\.md/);
});

test('a checkout without the scanner installed is refused, not passed', () => {
  const run = commitHook(
    () => {
      appendFileSync(join(tree, 'README.md'), '\nA sentence.\n');
      return ['README.md'];
    },
    { harnessInstalled: false },
  );
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /nothing was checked/);
});

test('the installer points a clone at the tracked hooks, and does nothing in CI', () => {
  const clone = join(scratch, 'clone');
  mkdirSync(clone);
  git(clone, 'init', '--quiet');
  const installer = join(root, 'scripts/install-git-hooks.sh');
  const hooksPath = () =>
    spawnSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: clone,
      encoding: 'utf8',
    }).stdout.trim();

  const inCi = spawnSync(installer, [], {
    cwd: clone,
    encoding: 'utf8',
    env: { ...env, CI: 'true' },
  });
  assert.equal(inCi.status, 0, inCi.stderr);
  assert.equal(hooksPath(), '');

  const local = spawnSync(installer, [], { cwd: clone, encoding: 'utf8', env });
  assert.equal(local.status, 0, local.stderr);
  assert.equal(hooksPath(), '.beads/hooks');

  // Outside a git checkout (a packed copy, a container build) it is a no-op.
  const outside = spawnSync(installer, [], {
    cwd: scratch,
    encoding: 'utf8',
    env: { ...env, GIT_DIR: join(scratch, 'no-such-git-dir') },
  });
  assert.equal(outside.status, 0, outside.stderr);
});
