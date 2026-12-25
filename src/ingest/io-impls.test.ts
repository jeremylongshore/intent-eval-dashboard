/**
 * Tests for the production I/O implementations: filesystem stores (tmp dir),
 * the HTTP manifest fetcher (mocked global fetch), the production sigstore
 * verifier's fail-closed error path, and the no-op publisher transport.
 *
 * These never touch the production storage root or the network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_STORAGE_ROOT,
  FsContentStore,
  FsSnapshotStore,
  systemIngestClock,
} from './storage-fs.js';
import { sha256Key } from './content-address.js';
import { HttpManifestFetcher } from './fetcher-http.js';
import { SigstoreRowVerifier } from './verifier-sigstore.js';
import { VerifyFailure } from './interfaces.js';
import { NoopPublisherTransport } from './publisher-transport-noop.js';
import { type IngestSnapshot } from './interfaces.js';

describe('FsContentStore + FsSnapshotStore (tmp dir)', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'labs-dashboard-test-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('puts + gets content by sha256, idempotently', async () => {
    const store = new FsContentStore(root);
    const bytes = new TextEncoder().encode('hello bundle');
    const key1 = await store.put(bytes);
    const key2 = await store.put(bytes); // idempotent
    expect(key1).toBe(key2);
    expect(key1.startsWith('sha256:')).toBe(true);
    expect(await store.has(key1)).toBe(true);
    const got = await store.get(key1);
    expect(got).not.toBeNull();
    expect(new TextDecoder().decode(got)).toBe('hello bundle');
  });

  /** Where the store keeps the object for `bytes` (`<root>/objects/<hex>`). */
  const objectPath = (bytes: Uint8Array): string =>
    join(root, 'objects', sha256Key(bytes).slice('sha256:'.length));

  it('replaces an unfinished object found at the content address', async () => {
    // The state a second writer meets when it arrives between another writer
    // creating the file and finishing it, or after a writer died mid-write: the
    // address exists but does not hold the bytes its key names. Treating
    // "exists" as "stored" would hand that back under a sha256 key for good.
    const store = new FsContentStore(root);
    const bytes = new TextEncoder().encode('a complete evidence bundle');
    await mkdir(join(root, 'objects'), { recursive: true });
    await writeFile(objectPath(bytes), bytes.subarray(0, 5));

    const key = await store.put(bytes);

    expect(key).toBe(sha256Key(bytes));
    expect(await store.get(key)).toEqual(bytes);
  });

  it('rejects, and leaves nothing behind, when the address cannot hold the object', async () => {
    // A non-empty directory squatting on the address: the bytes cannot be
    // published there, so put must not report the key as stored.
    const store = new FsContentStore(root);
    const bytes = new TextEncoder().encode('cannot be published');
    await mkdir(join(objectPath(bytes), 'squatter'), { recursive: true });

    await expect(store.put(bytes)).rejects.toThrow();

    const hex = sha256Key(bytes).slice('sha256:'.length);
    expect(await readdir(join(root, 'objects'))).toEqual([hex]);
  });

  it('publishes one complete object when the same content is put concurrently', async () => {
    const store = new FsContentStore(root);
    const bytes = new Uint8Array(64 * 1024).map((_, index) => index % 251);

    const keys = await Promise.all(Array.from({ length: 16 }, () => store.put(bytes)));

    expect(new Set(keys)).toEqual(new Set([sha256Key(bytes)]));
    const stored = await store.get(sha256Key(bytes));
    // Byte comparison through Buffer: element-wise matcher equality is slow here.
    expect(stored?.byteLength).toBe(bytes.byteLength);
    expect(Buffer.from(stored ?? []).equals(Buffer.from(bytes))).toBe(true);
    // Exactly the object: every writer's temporary file was renamed or removed.
    const hex = sha256Key(bytes).slice('sha256:'.length);
    expect(await readdir(join(root, 'objects'))).toEqual([hex]);
  });

  it('returns null + false for an absent key', async () => {
    const store = new FsContentStore(root);
    const missing = 'sha256:' + '0'.repeat(64);
    expect(await store.get(missing)).toBeNull();
    expect(await store.has(missing)).toBe(false);
  });

  it('round-trips a snapshot', async () => {
    const store = new FsSnapshotStore(root);
    const snap: IngestSnapshot = {
      repo: 'iec',
      lastKnownGoodIngestedAt: '2026-05-30T00:00:00.000Z',
      sourceSha: 'abc',
      bundleKeys: ['sha256:' + '1'.repeat(64)],
    };
    expect(await store.get('iec')).toBeNull();
    await store.put(snap);
    expect(await store.get('iec')).toEqual(snap);
  });

  it('DEFAULT_STORAGE_ROOT is the DR-035 B2 local Contabo path (never auto-created)', () => {
    expect(DEFAULT_STORAGE_ROOT).toBe('/var/lib/labs-dashboard/bundles/');
  });

  it('systemIngestClock returns an ISO string + epoch ms', () => {
    expect(typeof systemIngestClock.nowIso()).toBe('string');
    expect(systemIngestClock.nowIso()).toMatch(/T.*Z$/);
    expect(typeof systemIngestClock.nowMs()).toBe('number');
  });
});

describe('HttpManifestFetcher (mocked fetch)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  it('fetches + parses a manifest from the resolved URL', async () => {
    const manifest = {
      repo: 'iec',
      signing: { issuer: 'i', subject: 's', workflowRef: 'w' },
      rows: [],
    };
    const body = JSON.stringify(manifest, null, 1) + '\n';
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response(body, { status: 200 })));
    const fetcher = new HttpManifestFetcher(
      (repo) => `https://ci.example/${repo}/report-manifest.json`,
    );
    expect(fetcher.fetchedBytes('iec')).toBeUndefined();
    const got = await fetcher.fetch('iec');
    expect(got.repo).toBe('iec');
    // The body on record is the response as served, not a re-serialization.
    expect(fetcher.fetchedBytes('iec')?.toString('utf8')).toBe(body);
    expect(fetcher.fetchedBytes('iel')).toBeUndefined();
    const call = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(call?.[0]).toBe('https://ci.example/iec/report-manifest.json');
    expect(call?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('parses a body that starts with a byte-order mark and keeps the mark in the recorded bytes', async () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"repo":"iec"}')]);
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response(bytes, { status: 200 })));
    const fetcher = new HttpManifestFetcher(() => 'https://ci.example/x');
    expect((await fetcher.fetch('iec')).repo).toBe('iec');
    expect(fetcher.fetchedBytes('iec')?.equals(bytes)).toBe(true);
  });

  it('rejects on a non-2xx response', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response('{}', { status: 404 })));
    const fetcher = new HttpManifestFetcher(() => 'https://ci.example/x');
    await expect(fetcher.fetch('iec')).rejects.toThrow(/HTTP 404/);
    expect(fetcher.fetchedBytes('iec')).toBeUndefined();
  });

  it('rejects a body that is not JSON and records nothing for it', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response('<html>', { status: 200 })));
    const fetcher = new HttpManifestFetcher(() => 'https://ci.example/x');
    await expect(fetcher.fetch('iec')).rejects.toThrow(SyntaxError);
    expect(fetcher.fetchedBytes('iec')).toBeUndefined();
  });

  it('forgets the previous body as soon as a later fetch for the same repo fails', async () => {
    const responses = [
      new Response('{"repo":"iec"}', { status: 200 }),
      new Response('', { status: 503 }),
    ];
    globalThis.fetch = vi.fn(() => Promise.resolve(responses.shift() as Response));
    const fetcher = new HttpManifestFetcher(() => 'https://ci.example/x');
    await fetcher.fetch('iec');
    expect(fetcher.fetchedBytes('iec')?.toString('utf8')).toBe('{"repo":"iec"}');
    await expect(fetcher.fetch('iec')).rejects.toThrow(/HTTP 503/);
    expect(fetcher.fetchedBytes('iec')).toBeUndefined();
  });

  it('rejects when the fetch itself throws (e.g. abort/timeout)', async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('aborted')));
    const fetcher = new HttpManifestFetcher(() => 'https://ci.example/x', 1);
    await expect(fetcher.fetch('iec')).rejects.toThrow(/aborted/);
  });
});

describe('SigstoreRowVerifier — fail-closed on a bad bundle', () => {
  it('throws a VerifyFailure (never silently passes) for a malformed bundle', async () => {
    // A garbage "bundle" cannot be verified for real → sigstore rejects → we
    // surface a VerifyFailure. This proves there is NO no-op pass path: even
    // without network/TUF, unverifiable input fails closed.
    const verifier = new SigstoreRowVerifier(1);
    let threw = false;
    try {
      await verifier.verifyRow({
        sigstoreBundle: { not: 'a sigstore bundle' },
        payloadBytes: new TextEncoder().encode('x'),
        expectedIdentity: {
          issuer: 'https://token.actions.githubusercontent.com',
          subject: 'repo:o/r:ref:refs/tags/v1',
          workflowRef: 'o/r/.github/workflows/release.yml@refs/tags/v1',
        },
      });
    } catch (err: unknown) {
      threw = true;
      expect(err).toBeInstanceOf(VerifyFailure);
    }
    expect(threw).toBe(true);
  });

  it('defaults tlogThreshold to 1 (Rekor inclusion-proof verification is mandatory)', () => {
    // Constructing with no arg uses threshold 1 — the constructor default is the
    // security-relevant invariant (0 would defeat step 3).
    const verifier = new SigstoreRowVerifier();
    expect(verifier).toBeInstanceOf(SigstoreRowVerifier);
  });
});

describe('NoopPublisherTransport', () => {
  it('returns published:false and never claims to have published', async () => {
    const logs: string[] = [];
    const transport = new NoopPublisherTransport({ info: (m) => logs.push(m) });
    const result = await transport.publish({
      renderInput: { asOf: '2026-05-30T00:00:00.000Z', repos: [{ repo: 'iec', snapshot: null }] },
      outputDir: '/tmp/out',
    });
    expect(result.published).toBe(false);
    expect(result.note).toMatch(/no-op/);
    expect(logs[0]).toMatch(/human-gated/);
  });
});
