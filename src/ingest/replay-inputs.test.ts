import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  REPLAY_INPUTS_INDEX,
  REPLAY_INPUT_MAX_BYTES,
  buildReplayInputFiles,
  replayInputPath,
} from './replay-inputs.js';
import { ownsGeneratedRoute } from './generation-routes.js';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const jrig = Buffer.from('{\n  "repo": "jrig",\n  "rows": []\n}\n');
const iec = Buffer.from('{"repo":"iec","note":"\u00e9\u2713 ok"}');

/**
 * The index text for the two sources above. `scripts/test-public-render-replay.mjs`
 * parses this same text with the replay script's own reader, so a change to the
 * shape written here fails one of the two tests until both sides agree.
 */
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

describe('replay inputs', () => {
  it('keeps each verified manifest byte for byte and indexes it by source', () => {
    const built = buildReplayInputFiles([
      { repo: 'jrig', body: jrig },
      { repo: 'iec', body: iec },
    ]);
    expect(built.skipped).toEqual([]);
    expect(built.files.map((file) => file.path)).toEqual([
      'replay-inputs/iec.json',
      'replay-inputs/jrig.json',
      REPLAY_INPUTS_INDEX,
    ]);
    // What is written to disk is the UTF-8 encoding of `html`: the original bytes.
    expect(Buffer.from(built.files[0]!.html, 'utf8').equals(iec)).toBe(true);
    expect(Buffer.from(built.files[1]!.html, 'utf8').equals(jrig)).toBe(true);
    expect(built.entries).toEqual([
      { repo: 'iec', path: 'replay-inputs/iec.json', sha256: sha256(iec), bytes: iec.length },
      { repo: 'jrig', path: 'replay-inputs/jrig.json', sha256: sha256(jrig), bytes: jrig.length },
    ]);
    expect(built.files[2]!.html).toBe(GOLDEN_INDEX);
  });

  it('gives the same files whatever order the sources arrive in', () => {
    const forward = buildReplayInputFiles([
      { repo: 'iec', body: iec },
      { repo: 'jrig', body: jrig },
    ]);
    const reverse = buildReplayInputFiles([
      { repo: 'jrig', body: jrig },
      { repo: 'iec', body: iec },
    ]);
    expect(reverse).toEqual(forward);
  });

  it('writes an index with no entries when nothing was verified', () => {
    const built = buildReplayInputFiles([]);
    expect(built.files).toEqual([
      {
        path: REPLAY_INPUTS_INDEX,
        html: '{\n  "schema": "dashboard-replay-inputs/v1",\n  "inputs": []\n}\n',
      },
    ]);
  });

  it('keeps a body that starts with a byte-order mark unchanged', () => {
    const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{}')]);
    const built = buildReplayInputFiles([{ repo: 'iec', body }]);
    expect(Buffer.from(built.files[0]!.html, 'utf8').equals(body)).toBe(true);
    expect(built.entries[0]).toMatchObject({ sha256: sha256(body), bytes: 5 });
  });

  it('skips a body that would not survive being written as text, rather than storing it altered', () => {
    const body = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]);
    const built = buildReplayInputFiles([
      { repo: 'iec', body },
      { repo: 'jrig', body: jrig },
    ]);
    expect(built.skipped).toEqual([{ repo: 'iec', reason: 'not-utf8' }]);
    expect(built.entries.map((entry) => entry.repo)).toEqual(['jrig']);
    expect(built.files.map((file) => file.path)).toEqual([
      'replay-inputs/jrig.json',
      REPLAY_INPUTS_INDEX,
    ]);
  });

  it('keeps a body at the size bound and skips one byte more', () => {
    const atBound = Buffer.alloc(REPLAY_INPUT_MAX_BYTES, 0x20);
    const over = Buffer.alloc(REPLAY_INPUT_MAX_BYTES + 1, 0x20);
    expect(buildReplayInputFiles([{ repo: 'iec', body: atBound }]).entries).toHaveLength(1);
    const built = buildReplayInputFiles([{ repo: 'iec', body: over }]);
    expect(built.skipped).toEqual([{ repo: 'iec', reason: 'too-large' }]);
    expect(built.entries).toEqual([]);
  });

  it('refuses two bodies for one source', () => {
    expect(() =>
      buildReplayInputFiles([
        { repo: 'iec', body: iec },
        { repo: 'iec', body: jrig },
      ]),
    ).toThrow(/duplicate replay input for iec/);
  });

  it('writes only paths the public generation owns', () => {
    expect(ownsGeneratedRoute('public', REPLAY_INPUTS_INDEX)).toBe(true);
    for (const repo of ['iec', 'iel', 'iah', 'iaj', 'iar', 'ccp', 'jrig', 'qmd']) {
      expect(ownsGeneratedRoute('public', replayInputPath(repo))).toBe(true);
      expect(ownsGeneratedRoute('internal', replayInputPath(repo))).toBe(false);
    }
    for (const path of [
      'replay-inputs/other.json',
      'replay-inputs/iec.json\n',
      'replay-inputs/iec.jsonx',
      'replay-inputs/iec.html',
      'replay-inputs/iec/index.json',
      'replay-inputs/index.json/x',
      'replay-inputs/',
      'replay-inputs',
      'results/replay-inputs/iec.json',
      'replay-inputs/../index.html',
      'replay-inputs/IEC.json',
    ]) {
      expect(ownsGeneratedRoute('public', path), path).toBe(false);
    }
    expect(ownsGeneratedRoute('internal', REPLAY_INPUTS_INDEX)).toBe(false);
  });
});
