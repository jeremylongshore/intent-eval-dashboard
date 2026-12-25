/**
 * C3 scanner — differential and size tests.
 *
 * `scanForAggregatePass` finds its scopes in one forward sweep. The scanner it
 * replaced recomputed every token's scope from scratch: it re-ran the
 * grouping-tag regex over the whole document and re-counted the scope's
 * predicate URIs once per token. That older scope logic is kept here, verbatim,
 * as the oracle. The scanner is a hard integrity gate, so the sweep must return
 * the same violations, field for field, on every page.
 */

import { describe, expect, it } from 'vitest';
import { scanForAggregatePass, type C3Violation } from './c3-scan.js';

// ── Oracle: the per-token scope logic the sweep replaced ────────────────────

const PREDICATE_URI_RE = /evals\.intentsolutions\.io\/[a-z][a-z0-9-]*\/v[0-9]+/gi;
// The oracle may use the plain token regex: its inputs here are small.
const TOKEN_RE = /[0-9]+\s*\/\s*[0-9]+\s+pass\b|[0-9]+\s*%\s+pass\b/gi;

function oracleDistinctUris(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(PREDICATE_URI_RE)) found.add(m[0].toLowerCase());
  return [...found];
}

function oracleScopeFor(text: string, matchIndex: number): { scope: string; enclosed: boolean } {
  const opens: number[] = [];
  const re = /<(li|tr|section)\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) opens.push(m.index);

  let scopeStart = 0;
  let enclosed = false;
  for (const pos of opens) {
    if (pos <= matchIndex) {
      scopeStart = pos;
      enclosed = true;
    } else {
      break;
    }
  }
  const windowEnd = Math.min(text.length, matchIndex + 400);
  let scopeEnd = windowEnd;
  for (const pos of opens) {
    if (pos > matchIndex) {
      scopeEnd = Math.min(pos, windowEnd);
      break;
    }
  }
  return { scope: text.slice(scopeStart, scopeEnd), enclosed };
}

function oracleScan(text: string): C3Violation[] {
  const violations: C3Violation[] = [];
  const docUriCount = oracleDistinctUris(text).length;
  for (const token of text.matchAll(TOKEN_RE)) {
    const index = token.index;
    const match = token[0];
    const { scope, enclosed } = oracleScopeFor(text, index);
    let uris = oracleDistinctUris(scope);
    if (!enclosed && docUriCount >= 2) uris = oracleDistinctUris(text);
    if (uris.length >= 2) {
      const start = Math.max(0, index - 60);
      const end = Math.min(text.length, index + match.length + 60);
      violations.push({
        match,
        predicateUris: uris,
        index,
        excerpt: text.slice(start, end).replace(/\s+/g, ' ').trim(),
      });
    }
  }
  return violations;
}

// ── Page generator ──────────────────────────────────────────────────────────

/** Deterministic 32-bit generator (mulberry32), so a failure names its seed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const URI = 'evals.intentsolutions.io';
const FRAGMENTS: readonly string[] = [
  // Grouping opens, in the shapes the tag regex accepts and refuses.
  '<li>',
  '<LI class="row">',
  '<tr>',
  '<Tr data-x="1">',
  '<section>',
  '<SECTION id="s">',
  '<li\n data-a="b">',
  '<li-item>',
  '<link rel="x">',
  '<trx>',
  '<sections>',
  '<li <tr>',
  '<li ',
  '<section',
  '<tr',
  '</li>',
  '</tr>',
  '</section>',
  '<p>',
  '<td>',
  '<',
  '>',
  // Predicate URIs, complete and cut short, in both cases.
  `https://${URI}/gate-result/v1`,
  `https://${URI}/gate-result/v12`,
  `https://${URI}/gate-result/v2`,
  `${URI}/human-review/v1`,
  `${URI.toUpperCase()}/GATE-RESULT/V1`,
  `${URI}/skill-refiner-pass/v1`,
  `${URI}/a/v0`,
  `${URI}/gate-result/v`,
  `${URI}/gate-result/`,
  `${URI}/9bad/v1`,
  `${URI}/x/v1/v2`,
  `evals.intentsolutions.i`,
  // Aggregate tokens and near misses.
  '3/4 pass',
  '12 / 20  PASS',
  '50% pass',
  '7 %\tPass',
  '1/1 pass',
  '1/1 passed',
  '1/1pass',
  '9/ pass',
  '100%pass',
  '4/5\npass',
  // Filler: digits, whitespace, words.
  '0',
  '1234567890',
  ' ',
  '\n',
  '\t',
  ' pass ',
  'pass',
  '/',
  '%',
  'lorem ipsum dolor ',
  'x',
];

/** Long filler, so tokens sit near and across the 400-character scope window. */
const PADS: readonly number[] = [1, 7, 60, 180, 330, 371, 389, 399, 400, 401, 420, 800];

function generatePage(seed: number): string {
  const next = prng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const pieces: string[] = [];
  const count = 1 + Math.floor(next() * 40);
  for (let i = 0; i < count; i += 1) {
    const roll = next();
    if (roll < 0.12) pieces.push('y'.repeat(pick(PADS)));
    // Any length near the window, so its end lands inside a following URI.
    else if (roll < 0.24) pieces.push('y'.repeat(330 + Math.floor(next() * 75)));
    else pieces.push(pick(FRAGMENTS));
  }
  return pieces.join('');
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('C3 scanner — differential against the per-token scope logic', () => {
  it('returns identical violations on generated pages', () => {
    const PAGES = 6000;
    let pagesWithViolations = 0;
    let violationsSeen = 0;
    for (let seed = 1; seed <= PAGES; seed += 1) {
      const page = generatePage(seed);
      const expected = oracleScan(page);
      const actual = scanForAggregatePass(page);
      if (expected.length > 0) pagesWithViolations += 1;
      violationsSeen += expected.length;
      expect(actual, `seed ${seed}: ${JSON.stringify(page)}`).toEqual(expected);
    }
    // The generator must exercise both outcomes, or the comparison proves little.
    expect(pagesWithViolations).toBeGreaterThan(PAGES / 20);
    expect(pagesWithViolations).toBeLessThan(PAGES - PAGES / 20);
    expect(violationsSeen).toBeGreaterThan(PAGES / 10);
  });

  /**
   * `<li>TOKENS FIRST yyy…SECOND`, padded so the first token's window end
   * (offset 404) cuts SECOND after `keep` characters.
   */
  function cutPage(first: string, second: string, keep: number, tokens = '1/1 pass '): string {
    const head = `<li>${tokens}${first} `;
    return head + 'y'.repeat(404 - keep - head.length) + second;
  }
  const WHOLE = `${URI}/b/v12`;

  it('counts a URI cut by the window end as the shorter URI the scope slice holds', () => {
    const page = cutPage(`${URI}/a/v1`, WHOLE, WHOLE.length - 1);
    const violations = scanForAggregatePass(page);
    expect(violations).toEqual(oracleScan(page));
    expect(violations.map((v) => v.predicateUris)).toEqual([[`${URI}/a/v1`, `${URI}/b/v1`]]);
  });

  it('does not count a URI cut before its version digit', () => {
    const page = cutPage(`${URI}/a/v1`, WHOLE, WHOLE.length - 2);
    expect(oracleScan(page)).toEqual([]);
    expect(scanForAggregatePass(page)).toEqual([]);
  });

  it('counts a URI that ends exactly at the window end', () => {
    const page = cutPage(`${URI}/a/v1`, WHOLE, WHOLE.length);
    const violations = scanForAggregatePass(page);
    expect(violations).toEqual(oracleScan(page));
    expect(violations.map((v) => v.predicateUris)).toEqual([[`${URI}/a/v1`, WHOLE]]);
  });

  it('adds nothing for a cut URI equal to one already in the group', () => {
    const page = cutPage(`${URI}/b/v1`, WHOLE, WHOLE.length - 1);
    expect(oracleScan(page)).toEqual([]);
    expect(scanForAggregatePass(page)).toEqual([]);
  });

  it('gives each token its own cut: a later token sees the whole URI', () => {
    // The second token starts 9 characters later, so its window holds all of SECOND.
    const page = cutPage(`${URI}/a/v1`, WHOLE, WHOLE.length - 1, '1/1 pass 2/2 pass ');
    const violations = scanForAggregatePass(page);
    expect(violations).toEqual(oracleScan(page));
    expect(violations.map((v) => [v.match, v.predicateUris])).toEqual([
      ['1/1 pass', [`${URI}/a/v1`, `${URI}/b/v1`]],
      ['2/2 pass', [`${URI}/a/v1`, WHOLE]],
    ]);
  });

  it.each([
    [
      'later tokens in one group see the URIs earlier windows could not reach',
      `<li>${URI}/a/v1 1/1 pass ${'y'.repeat(500)} 2/2 pass ${URI}/b/v1 3/3 pass`,
    ],
    [
      'a new group forgets the previous group URIs',
      `<li>${URI}/a/v1 ${URI}/b/v1 1/1 pass</li><li>${URI}/a/v1 2/2 pass</li>`,
    ],
    [
      'an ungrouped token on a two-predicate page is document-scoped',
      `1/1 pass ${'y'.repeat(900)}<li>${URI}/a/v1</li><li>${URI}/b/v1</li>`,
    ],
    ['a tag inside another tag attributes is not a second open', `<li <tr>${URI}/a/v1 1/1 pass`],
    ['unterminated grouping tags open nothing', `${URI}/a/v1 <li <li <li 1/1 pass ${URI}/b/v1`],
  ])('%s', (_name, page) => {
    expect(scanForAggregatePass(page)).toEqual(oracleScan(page));
  });

  it('shares one URI list between violations of a group instead of copying it', () => {
    const page = `<li>${URI}/a/v1 ${URI}/b/v1 1/1 pass 2/2 pass 3/3 pass</li>`;
    const violations = scanForAggregatePass(page);
    expect(violations).toHaveLength(3);
    expect(violations[1]?.predicateUris).toBe(violations[0]?.predicateUris);
    expect(violations[2]?.predicateUris).toBe(violations[0]?.predicateUris);
  });
});

describe('C3 scanner — large pages finish', () => {
  // Each shape took minutes at this size with per-token scopes (about 2 s at
  // 100 KB and four times that for each doubling). The bound is far above the
  // sweep's cost on a loaded host and far below the old cost.
  const BOUND_MS = 20_000;
  const SIZE = 3 * 1024 * 1024;

  function timed(page: string): { violations: C3Violation[]; ms: number } {
    const started = performance.now();
    const violations = scanForAggregatePass(page);
    return { violations, ms: performance.now() - started };
  }

  it('two predicates followed by 3 MiB of ungrouped tokens', () => {
    const unit = '1/1 pass ';
    const page = `${URI}/a/v1 ${URI}/b/v1 ` + unit.repeat(Math.ceil(SIZE / unit.length));
    const { violations, ms } = timed(page);
    expect(violations).toHaveLength(Math.ceil(SIZE / unit.length));
    expect(violations[0]?.predicateUris).toEqual([`${URI}/a/v1`, `${URI}/b/v1`]);
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it('3 MiB of unterminated grouping tags before one token', () => {
    const unit = '<li ';
    const page =
      `${URI}/a/v1 ${URI}/b/v1 ` + unit.repeat(Math.ceil(SIZE / unit.length)) + '1/1 pass';
    const { violations, ms } = timed(page);
    expect(violations).toHaveLength(1);
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it('one group holding 3 MiB of tokens and two predicates', () => {
    const unit = '1/1 pass ';
    const page =
      `<section>${URI}/a/v1 ${URI}/b/v1 ` +
      unit.repeat(Math.ceil(SIZE / unit.length)) +
      '</section>';
    const { violations, ms } = timed(page);
    expect(violations).toHaveLength(Math.ceil(SIZE / unit.length));
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it('3 MiB of closed grouping tags, each with a clean single-predicate count', () => {
    const unit = `<li>${URI}/a/v1 3/4 pass</li>`;
    const page = unit.repeat(Math.ceil(SIZE / unit.length));
    const { violations, ms } = timed(page);
    expect(violations).toEqual([]);
    expect(ms).toBeLessThan(BOUND_MS);
  });
});
