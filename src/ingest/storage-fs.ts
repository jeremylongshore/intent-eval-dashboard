/**
 * Filesystem-backed content + snapshot stores (production default).
 *
 * Content objects are written under `<root>/objects/<hex>` keyed by sha256;
 * snapshots under `<root>/snapshots/<repo>.json`. The configurable `root`
 * defaults to `/var/lib/labs-dashboard/bundles/` per DR-035 B2 (CISO binding:
 * local Contabo disk, NOT GCP object storage). Tests pass a tmp dir — this code
 * NEVER creates the production path on import; the path is only touched when a
 * store instance actually writes.
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256Key } from './content-address.js';
import { type ContentStore, type IngestSnapshot, type SnapshotStore } from './interfaces.js';

/** DR-035 B2 default storage root (local Contabo disk). */
export const DEFAULT_STORAGE_ROOT = '/var/lib/labs-dashboard/bundles/';

function keyToPath(root: string, key: string): string {
  // key is `sha256:<hex>` — store under objects/<hex> to keep filenames clean.
  const hex = key.startsWith('sha256:') ? key.slice('sha256:'.length) : key;
  return join(root, 'objects', hex);
}

export class FsContentStore implements ContentStore {
  constructor(private readonly root: string) {}

  /**
   * Store `bytes` under their sha256 key and return the key.
   *
   * The object is written to a private temporary file beside its address and
   * then renamed onto it, so a reader, or a second writer of the same content,
   * cannot observe a file that exists but is not finished, and a process that
   * dies mid-write leaves the address untouched. The file is not flushed before
   * the rename, so this is not a guarantee against power loss: a host that
   * loses power right after a first put can keep the name and lose the data
   * (the gate-row store has the same limit). There is deliberately no "already there, skip"
   * test first. A file at the address is not proof that it holds the bytes the
   * key names (objects used to be written in place, so an interrupted write
   * left a short one there), and acting on such a test leaves a window between
   * the check and the write. Putting the same content again replaces the object
   * with identical bytes.
   */
  async put(bytes: Uint8Array): Promise<string> {
    const key = sha256Key(bytes);
    const path = keyToPath(this.root, key);
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
    } finally {
      // Gone already after a successful rename; left behind only on failure.
      await rm(temporary, { force: true });
    }
    return key;
  }

  async get(key: string): Promise<Uint8Array | null> {
    const path = keyToPath(this.root, key);
    if (!existsSync(path)) return null;
    const buf = await readFile(path);
    return new Uint8Array(buf);
  }

  has(key: string): Promise<boolean> {
    return Promise.resolve(existsSync(keyToPath(this.root, key)));
  }
}

export class FsSnapshotStore implements SnapshotStore {
  constructor(private readonly root: string) {}

  private path(repo: string): string {
    return join(this.root, 'snapshots', `${repo}.json`);
  }

  async put(snapshot: IngestSnapshot): Promise<void> {
    const path = this.path(snapshot.repo);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
  }

  async get(repo: string): Promise<IngestSnapshot | null> {
    const path = this.path(repo);
    if (!existsSync(path)) return null;
    const text = await readFile(path, 'utf8');
    return JSON.parse(text) as IngestSnapshot;
  }
}

/** Default ISO + epoch clock. */
export const systemIngestClock = {
  nowIso: (): string => new Date().toISOString(),
  nowMs: (): number => Date.now(),
};
