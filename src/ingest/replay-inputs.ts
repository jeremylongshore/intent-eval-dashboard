/**
 * Replay inputs: the source manifests one publication was rendered from.
 *
 * `verify.sh` regenerates a published page from each source's signed manifest.
 * A source's release asset is replaced whenever that source republishes, so a
 * page stopped being reproducible a few hours after it was published unless the
 * reader had saved the manifests. The publication now carries them: the exact
 * bytes fetched for every source verified in the run, plus an index naming each
 * file's size and SHA-256.
 *
 * What the index is for: it lets a reader detect a damaged or mismatched copy.
 * It is written by the same publication that holds the copies, so it is not
 * evidence of authenticity. Authenticity comes from the replay itself, which
 * verifies every row's signature against the pinned identities exactly as the
 * ingest did.
 *
 * This module is pure. It decides what to keep and how to describe it; the
 * generation-route reconciliation writes and removes the files.
 */

import { createHash } from 'node:crypto';

/** Directory, under the public root, that holds the retained manifests. */
export const REPLAY_INPUTS_DIR = 'replay-inputs';
/** The index file, relative to the public root. */
export const REPLAY_INPUTS_INDEX = `${REPLAY_INPUTS_DIR}/index.json`;
export const REPLAY_INPUTS_SCHEMA = 'dashboard-replay-inputs/v1';

/**
 * Largest manifest kept. The largest source manifest is about 180 KB; this
 * bound stops one oversized release asset from being committed into the public
 * repository's history, where it could never be removed.
 */
export const REPLAY_INPUT_MAX_BYTES = 4 * 1024 * 1024;

/** Public-root path of the retained manifest for `repo`. */
export function replayInputPath(repo: string): string {
  return `${REPLAY_INPUTS_DIR}/${repo}.json`;
}

/** A manifest body as it was fetched for a source verified in this run. */
export interface ReplayInputSource {
  readonly repo: string;
  readonly body: Uint8Array;
}

export interface ReplayInputEntry {
  readonly repo: string;
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** Why a verified source's manifest was not kept. The page is unaffected. */
export type ReplayInputSkipReason = 'not-utf8' | 'too-large';

export interface ReplayInputFiles {
  /** Files for the public root: one per kept manifest, then the index. */
  readonly files: readonly { readonly path: string; readonly html: string }[];
  readonly entries: readonly ReplayInputEntry[];
  readonly skipped: readonly { readonly repo: string; readonly reason: ReplayInputSkipReason }[];
}

/**
 * Build the public files that retain `sources`.
 *
 * Route files are written as UTF-8 text, so a body is kept only when decoding
 * and re-encoding it gives back the same bytes. Anything else is skipped rather
 * than stored altered: a copy that differs from what was verified would be worse
 * than no copy, and the reader can still supply the manifest another way.
 *
 * The index is always produced, including with no entries, so a publication made
 * by this code is distinguishable from an older one that predates retention.
 */
export function buildReplayInputFiles(sources: readonly ReplayInputSource[]): ReplayInputFiles {
  const seen = new Set<string>();
  const files: { path: string; html: string }[] = [];
  const entries: ReplayInputEntry[] = [];
  const skipped: { repo: string; reason: ReplayInputSkipReason }[] = [];
  for (const source of [...sources].sort((a, b) =>
    a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0,
  )) {
    if (seen.has(source.repo)) throw new Error(`duplicate replay input for ${source.repo}`);
    seen.add(source.repo);
    const body = Buffer.from(source.body);
    if (body.length > REPLAY_INPUT_MAX_BYTES) {
      skipped.push({ repo: source.repo, reason: 'too-large' });
      continue;
    }
    const text = body.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(body)) {
      skipped.push({ repo: source.repo, reason: 'not-utf8' });
      continue;
    }
    const path = replayInputPath(source.repo);
    files.push({ path, html: text });
    entries.push({
      repo: source.repo,
      path,
      sha256: createHash('sha256').update(body).digest('hex'),
      bytes: body.length,
    });
  }
  files.push({
    path: REPLAY_INPUTS_INDEX,
    html: JSON.stringify({ schema: REPLAY_INPUTS_SCHEMA, inputs: entries }, null, 2) + '\n',
  });
  return { files, entries, skipped };
}
