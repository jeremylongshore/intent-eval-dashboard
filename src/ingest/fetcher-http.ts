/**
 * Production manifest fetcher (step 1) — HTTPS GET of `report-manifest.json`.
 *
 * Behind the {@link ManifestFetcher} interface so tests inject fixtures. The
 * default uses global `fetch` (Node 20+) with a timeout. A network timeout /
 * non-2xx / malformed JSON rejects, and the worker maps that to a step-1 crash
 * (the supervisor then keeps the prior snapshot for that repo).
 */

import { type ManifestFetcher } from './interfaces.js';
import { type ReportManifest } from './manifest.js';

/** Resolve a repo key to its manifest URL. */
export type ManifestUrlResolver = (repo: string) => string;

export class HttpManifestFetcher implements ManifestFetcher {
  private readonly bodies = new Map<string, Buffer>();

  constructor(
    private readonly resolveUrl: ManifestUrlResolver,
    private readonly timeoutMs = 5000,
  ) {}

  async fetch(repo: string): Promise<ReportManifest> {
    // A body is on record only while it belongs to the most recent fetch.
    this.bodies.delete(repo);
    const url = this.resolveUrl(repo);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`manifest fetch ${url} returned HTTP ${res.status}`);
      }
      const body = Buffer.from(await res.arrayBuffer());
      // The decoding `Response.json()` applies: UTF-8, a leading byte-order mark
      // dropped. Parsing here, from the bytes kept below, means the manifest the
      // worker verifies and the bytes a publication retains are one read.
      const json: unknown = JSON.parse(new TextDecoder('utf-8').decode(body));
      this.bodies.set(repo, body);
      return json as ReportManifest;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The exact response body of the most recent fetch for `repo`, when that fetch
   * returned a parsed manifest. Undefined before any fetch and after a failed one.
   */
  fetchedBytes(repo: string): Buffer | undefined {
    return this.bodies.get(repo);
  }
}
