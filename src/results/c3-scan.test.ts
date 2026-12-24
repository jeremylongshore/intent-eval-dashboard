/**
 * C3 binding — SYNTHETIC integrity test.
 *
 * The hard binding (DR-035 § 4 C3; CTO + CMO + VP DevRel triple-refusal): the
 * rendered output must NEVER contain an aggregate `<X>/<N> pass` or `<X>% pass`
 * spanning MULTIPLE distinct predicate URIs. A count scoped to a single
 * predicate is acceptable.
 *
 * This test proves the scanner is REAL, not a doc:
 *   - the clean fixture (per-predicate counts + a single-predicate fraction)
 *     passes,
 *   - the violation fixture (a pass-rate composited across two predicates)
 *     FAILS — the scanner returns violations AND the CLI lint exits non-zero.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanFiles, scanForAggregatePass } from './c3-scan.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLEAN = join(HERE, '__fixtures__', 'c3-clean.html');
const VIOLATION = join(HERE, '__fixtures__', 'c3-violation.html');

describe('C3 scanner — synthetic fixtures', () => {
  it('passes the CLEAN fixture (per-predicate + single-predicate counts)', async () => {
    const html = await readFile(CLEAN, 'utf8');
    expect(scanForAggregatePass(html)).toEqual([]);
  });

  it('FAILS the VIOLATION fixture (aggregate PASS% across two predicate URIs)', async () => {
    const html = await readFile(VIOLATION, 'utf8');
    const violations = scanForAggregatePass(html);
    expect(violations.length).toBeGreaterThanOrEqual(1);
    // The violation must name >= 2 distinct predicate URIs.
    for (const v of violations) {
      expect(v.predicateUris.length).toBeGreaterThanOrEqual(2);
    }
    // both the fraction form and the percent form are caught
    const matches = violations.map((v) => v.match.toLowerCase());
    expect(matches.some((m) => m.includes('/'))).toBe(true);
  });

  it('scanFiles aggregates per-file results, omitting clean files', async () => {
    const clean = await readFile(CLEAN, 'utf8');
    const bad = await readFile(VIOLATION, 'utf8');
    const results = scanFiles([
      { file: CLEAN, content: clean },
      { file: VIOLATION, content: bad },
    ]);
    expect(results.map((r) => r.file)).toEqual([VIOLATION]);
  });
});

describe('C3 scanner — unit edge cases', () => {
  it('allows a single-predicate fraction', () => {
    const html =
      '<section><p><code>https://evals.intentsolutions.io/gate-result/v1</code></p><p>3/4 pass</p></section>';
    expect(scanForAggregatePass(html)).toEqual([]);
  });

  it('allows aggregate PASS% with NO predicate URIs in scope (predicate-free prose)', () => {
    const html = '<p>Overall 9/10 pass across our internal CI.</p>';
    expect(scanForAggregatePass(html)).toEqual([]);
  });

  it('flags a fraction spanning two predicates in one scope', () => {
    const html =
      '<li><code>https://evals.intentsolutions.io/gate-result/v1</code> + <code>https://evals.intentsolutions.io/validation-result/v1</code>: 5/8 pass</li>';
    expect(scanForAggregatePass(html).length).toBe(1);
  });

  it('flags a percent form spanning two predicates', () => {
    const html =
      '<p><code>https://evals.intentsolutions.io/gate-result/v1</code> <code>https://evals.intentsolutions.io/eval-verdict/v1</code> 88% pass</p>';
    expect(scanForAggregatePass(html).length).toBe(1);
  });

  it('is whitespace-tolerant on the aggregate token', () => {
    const html =
      '<li><code>https://evals.intentsolutions.io/gate-result/v1</code> <code>https://evals.intentsolutions.io/validation-result/v1</code> 7 / 10  pass</li>';
    expect(scanForAggregatePass(html).length).toBe(1);
  });

  it('fail-closed: aggregate with no local scope but document mixes predicates is flagged', () => {
    // No block tag before the match; doc mixes two predicate URIs at top.
    const html =
      'https://evals.intentsolutions.io/gate-result/v1 https://evals.intentsolutions.io/validation-result/v1 ... 4/5 pass';
    expect(scanForAggregatePass(html).length).toBe(1);
  });

  it('ungrouped aggregate on a single-predicate document is allowed (not fail-closed)', () => {
    // enclosed=false but doc has only ONE predicate URI => not widened to a
    // violation (exercises the !enclosed branch with docUriCount < 2).
    const html =
      'https://evals.intentsolutions.io/gate-result/v1 prose ... 4/5 pass with no grouping element';
    expect(scanForAggregatePass(html)).toEqual([]);
  });

  it('scopes a per-group count to its OWN <li>, not the next group (scopeEnd found)', () => {
    // Two sibling <li>s, each single-predicate. The first <li>'s count must be
    // scoped to itself, NOT bleed into the second <li>'s different predicate.
    const html =
      '<ul>' +
      '<li><code>https://evals.intentsolutions.io/gate-result/v1</code> 3/4 pass</li>' +
      '<li><code>https://evals.intentsolutions.io/validation-result/v1</code> 2/2 pass</li>' +
      '</ul>';
    // Each count is single-predicate within its own <li> => no violation.
    expect(scanForAggregatePass(html)).toEqual([]);
  });

  it('flags when two predicates share ONE <li> even with later sibling groups', () => {
    const html =
      '<ul>' +
      '<li><code>https://evals.intentsolutions.io/gate-result/v1</code> ' +
      '<code>https://evals.intentsolutions.io/validation-result/v1</code> 5/6 pass</li>' +
      '<li>unrelated later group</li>' +
      '</ul>';
    expect(scanForAggregatePass(html).length).toBe(1);
  });
});

/**
 * The aggregate-PASS% token used to be matched by this regex. It is kept here,
 * verbatim, only as the reference the linear scanner must agree with: the regex
 * is quadratic on a long digit run (CodeQL `js/polynomial-redos`), so the
 * scanner replaced it, and these tests pin that the accepted tokens did not
 * move. It only ever runs on the short strings built below.
 */
const REFERENCE_TOKEN_RE = /[0-9]+\s*\/\s*[0-9]+\s+pass\b|[0-9]+\s*%\s+pass\b/gi;

/**
 * Two predicate URIs and no grouping element: every aggregate-PASS% token in the
 * text after this prefix is reported, so the scanner's public result exposes
 * exactly the tokens it matched (text and offset).
 */
const TWO_PREDICATES =
  'evals.intentsolutions.io/gate-result/v1 evals.intentsolutions.io/validation-result/v1 ';

interface TokenHit {
  readonly match: string;
  readonly index: number;
}

function referenceTokens(text: string): TokenHit[] {
  return [...text.matchAll(REFERENCE_TOKEN_RE)].map((m) => ({ match: m[0], index: m.index }));
}

function scannedTokens(text: string): TokenHit[] {
  return scanForAggregatePass(text).map((v) => ({ match: v.match, index: v.index }));
}

/** Deterministic PRNG (mulberry32) so the generated cases never vary by run. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('C3 scanner — aggregate token matching is unchanged', () => {
  const accepted: readonly string[] = [
    '3/4 pass',
    '3 / 4 pass',
    '3\t/\n4\u00a0pass',
    '007/010  PASS',
    '88% pass',
    '88 % Pass',
    '88%\u2028pAsS',
    '5/8 pass.',
    '5/8 pass-rate',
    '100% pass</td>',
  ];

  it.each(accepted)('still matches %j', (token) => {
    const text = `${TWO_PREDICATES}${token}`;
    expect(referenceTokens(text).length).toBe(1);
    expect(scannedTokens(text)).toEqual(referenceTokens(text));
  });

  const rejected: readonly string[] = [
    '3/4pass', // `\s+` needs at least one whitespace unit
    '88%pass',
    '3/4 passed', // `\b` after pass
    '3/4 pass_rate',
    '3/4 pass9',
    '3/ pass', // denominator required
    '/4 pass', // numerator required
    '3 4 pass',
    '3/4 pas',
    '3/4 fail',
    '3/4\u200bpass', // zero-width space is not `\s`
    '3/4 pa\u017fs', // long s is not matched by /s/i without the u flag
    '3% / 4 pass',
    'three/4 pass',
  ];

  it.each(rejected)('still rejects %j', (token) => {
    // The `x` keeps the `1` that ends the prefix from pairing with the case.
    const text = `${TWO_PREDICATES}x ${token}`;
    expect(referenceTokens(text)).toEqual([]);
    expect(scannedTokens(text)).toEqual([]);
  });

  it('reports adjacent tokens leftmost-first, without overlap', () => {
    const text = `${TWO_PREDICATES}x 1/2 pass 3% pass 44/55 pass`;
    expect(scannedTokens(text).map((t) => t.match)).toEqual(['1/2 pass', '3% pass', '44/55 pass']);
    expect(scannedTokens(text)).toEqual(referenceTokens(text));
  });

  it('a failed fraction does not hide the token that starts at its denominator', () => {
    // `1/2` has no ` pass`, but `2% pass` starts at that same `2`.
    const text = `${TWO_PREDICATES}x 1/2% pass`;
    expect(scannedTokens(text).map((t) => t.match)).toEqual(['2% pass']);
    expect(scannedTokens(text)).toEqual(referenceTokens(text));
  });

  it('agrees with the reference pattern on 20,000 generated near-miss strings', () => {
    const numerators = ['0', '7', '12', '007', ''];
    const gaps = ['', '', ' ', '  ', '\t', '\n', '\u00a0', '\u2028', '\u200b'];
    const separators = ['/', '/', '%', '%', '/ /', ':', ''];
    const denominators = ['10', '4', '0', ''];
    const spaces = [' ', ' ', '  ', '\n', '\ufeff', '', '\u200b'];
    const words = ['pass', 'pass', 'PASS', 'Pass', 'pAsS', 'pas', 'pa\u017fs', 'fail'];
    const tails = ['', ' ', '.', ', ', 'ed', '_', '9', '-', '\u212a', '%', '/'];
    const random = seededRandom(0xc3);
    const pick = (options: readonly string[]): string =>
      options[Math.floor(random() * options.length)] ?? '';

    let tokensSeen = 0;
    let stringsWithoutToken = 0;
    // Disagreements are collected and asserted once: one matcher call per sample
    // would dominate the run time.
    const disagreements: { text: string; expected: TokenHit[]; scanned: TokenHit[] }[] = [];
    for (let sample = 0; sample < 20_000; sample += 1) {
      let body = '';
      const pieces = 1 + Math.floor(random() * 3);
      for (let piece = 0; piece < pieces; piece += 1) {
        const separator = pick(separators);
        body +=
          pick(numerators) +
          pick(gaps) +
          separator +
          pick(gaps) +
          (separator === '%' ? '' : pick(denominators)) +
          pick(spaces) +
          pick(words) +
          pick(tails);
      }
      const text = `${TWO_PREDICATES}x ${body}`;
      const expected = referenceTokens(text);
      const scanned = scannedTokens(text);
      if (JSON.stringify(scanned) !== JSON.stringify(expected)) {
        disagreements.push({ text, expected, scanned });
      }
      tokensSeen += expected.length;
      if (expected.length === 0) stringsWithoutToken += 1;
    }
    expect(disagreements).toEqual([]);
    // The generator must exercise both outcomes heavily, or agreement is vacuous.
    expect(tokensSeen).toBeGreaterThan(2_000);
    expect(stringsWithoutToken).toBeGreaterThan(2_000);
  });
});

describe('C3 scanner — linear time on a long digit run (CodeQL js/polynomial-redos)', () => {
  // The pumping string CodeQL reports: many repetitions of `0`. The replaced
  // regex restarted at every digit and rescanned the rest of the run, which is
  // tens of seconds at this length; one pass over it is about a millisecond.
  const DIGIT_RUN = '0'.repeat(100_000);
  const BUDGET_MS = 2_000;

  it('finishes a 100,000-digit run inside the budget', () => {
    const started = performance.now();
    const violations = scanForAggregatePass(DIGIT_RUN);
    const elapsed = performance.now() - started;
    expect(violations).toEqual([]);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });

  it('still reports the aggregate that follows a 100,000-digit run', () => {
    // A long digit run must not be a way to stall the gate before it reaches a
    // real cross-predicate aggregate further down the page.
    const text = `${TWO_PREDICATES}x ${DIGIT_RUN} then 4/5 pass`;
    const started = performance.now();
    const violations = scanForAggregatePass(text);
    const elapsed = performance.now() - started;
    expect(violations.map((v) => v.match)).toEqual(['4/5 pass']);
    expect(violations[0]?.index).toBe(text.indexOf('4/5 pass'));
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });
});
