/** Stage public refresh output in a clean index. Refuse unexpected new routes. */
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { ownsGeneratedRoute } from '../dist/ingest/generation-routes.js';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const paths = (output) => output.split('\0').filter(Boolean);
if (git('diff', '--cached', '--name-only', '-z'))
  throw new Error('public refresh needs a clean index');
const roots = ['site/', 'site-evals/'];
const changed = paths(git('diff', '--name-only', '-z', '--', ...roots));
const added = paths(git('ls-files', '--others', '--exclude-standard', '-z', '--', ...roots));
for (const path of added) {
  if (!path.startsWith('site/') || !ownsGeneratedRoute('public', path.slice('site/'.length))) {
    throw new Error('unexpected new file in public refresh');
  }
}
const files = [...changed, ...added];
for (const path of files) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('public refresh cannot stage a nonregular file');
}
if (files.length) {
  execFileSync(
    'git',
    ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
    { input: files.join('\0') + '\0' },
  );
}
