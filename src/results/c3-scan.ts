/**
 * C3 binding scanner — refuse cross-predicate aggregate PASS%.
 *
 * The hard integrity binding (DR-035 § 4 C3; CTO + CMO + VP DevRel independent
 * refusals): the rendered output must NEVER contain a laundered aggregate pass
 * metric. Specifically — any rendered text matching `<X>/<N> pass` or `<X>%
 * pass` that spans MULTIPLE distinct predicate URIs is FORBIDDEN. A count
 * scoped to a SINGLE predicate URI is acceptable (it is not laundering: the
 * predicate semantics are homogeneous).
 *
 * This module is the deterministic detector. It is consumed by:
 *   - `scripts/lint-no-aggregate-pass.ts` (the CI gate that exits non-zero), and
 *   - the synthetic C3 test (clean fixture passes; aggregate-across-two-predicate
 *     fixture fails).
 *
 * Detection model
 * ───────────────
 * 1. Find every aggregate-PASS% token: `<digits>/<digits> pass` or
 *    `<digits>% pass` (case-insensitive, whitespace-tolerant).
 * 2. For each hit, count the DISTINCT predicate URIs referenced in the same
 *    enclosing GROUPING scope. The grouping units are the elements the renderer
 *    actually uses to group results: `<li>`, `<tr>`, and `<section>`. The scope
 *    runs from the nearest enclosing grouping-open at or before the hit to the
 *    next grouping-open after it (bounded by a window). If the hit's scope
 *    references >= 2 distinct predicate URIs, it is a CROSS-PREDICATE aggregate
 *    → VIOLATION.
 * 3. A hit whose grouping scope references 0 or 1 predicate URIs is
 *    predicate-free prose or a single-predicate count → allowed.
 *
 * Conservatism: when NO grouping element encloses the hit (scopeStart falls back
 * to document start) AND the whole document references >= 2 predicate URIs, the
 * hit is treated as a violation. This is fail-closed: a laundered metric that
 * is not wrapped in any grouping element must not slip through on a page that
 * mixes predicates.
 */

/** A predicate URI lives at evals.intentsolutions.io/<name>/v<N>. */
const PREDICATE_URI_RE = /evals\.intentsolutions\.io\/[a-z][a-z0-9-]*\/v[0-9]+/gi;

/**
 * `\s` and `\w` over ONE UTF-16 unit. Neither carries a quantifier, so there is
 * nothing for the engine to backtrack over; they only keep the token scanner on
 * the engine's own definition of whitespace and of the `\b` after `pass`.
 */
const WHITESPACE_UNIT_RE = /\s/;
const WORD_UNIT_RE = /\w/;

const CODE_PERCENT = 37;
const CODE_SLASH = 47;
const CODE_ZERO = 48;
const CODE_NINE = 57;

/** One aggregate-PASS% token: where it starts and the text it spans. */
interface AggregatePassToken {
  readonly index: number;
  readonly match: string;
}

/** True when the UTF-16 unit at `index` is an ASCII digit (false past the end). */
function isDigitAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= CODE_ZERO && code <= CODE_NINE;
}

/** Offset just past the `[0-9]*` run starting at `from`. */
function skipDigits(text: string, from: number): number {
  let index = from;
  while (isDigitAt(text, index)) index += 1;
  return index;
}

/** Offset just past the `\s*` run starting at `from`. */
function skipWhitespace(text: string, from: number): number {
  let index = from;
  while (WHITESPACE_UNIT_RE.test(text.charAt(index))) index += 1;
  return index;
}

/** End offset of `\s+pass\b` (case-insensitive) at `from`, or -1 when it is not there. */
function passSuffixEnd(text: string, from: number): number {
  const word = skipWhitespace(text, from);
  if (word === from) return -1;
  const end = word + 4;
  if (text.slice(word, end).toLowerCase() !== 'pass') return -1;
  return WORD_UNIT_RE.test(text.charAt(end)) ? -1 : end;
}

/**
 * Find every aggregate-PASS% token: `X/N pass` or `X% pass` (whitespace-tolerant,
 * case-insensitive), leftmost first and non-overlapping.
 *
 * The tokens are exactly the matches of
 *
 *   /[0-9]+\s*\/\s*[0-9]+\s+pass\b|[0-9]+\s*%\s+pass\b/gi
 *
 * found with one left-to-right pass instead of that regex. The regex is
 * unanchored and opens with `[0-9]+`, so on a long digit run the engine restarts
 * at every digit and rescans the rest of the run each time: quadratic time on
 * text a publisher can influence (CodeQL `js/polynomial-redos`). Here a digit
 * run is entered once, at its first digit. That loses nothing: every part of the
 * pattern is a run of one character class followed by a character outside that
 * class, so the greedy reading is the only reading, and a token that could start
 * at a later digit of a run also starts at its first digit.
 */
function findAggregatePassTokens(text: string): AggregatePassToken[] {
  const tokens: AggregatePassToken[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    if (!isDigitAt(text, cursor)) {
      cursor += 1;
      continue;
    }
    const numberEnd = skipDigits(text, cursor);
    const separator = skipWhitespace(text, numberEnd);
    const separatorCode = text.charCodeAt(separator);
    let end = -1;
    if (separatorCode === CODE_PERCENT) {
      end = passSuffixEnd(text, separator + 1);
    } else if (separatorCode === CODE_SLASH) {
      const denominator = skipWhitespace(text, separator + 1);
      const denominatorEnd = skipDigits(text, denominator);
      if (denominatorEnd > denominator) end = passSuffixEnd(text, denominatorEnd);
    }
    if (end === -1) {
      // No token starts in this digit run; resume after it. A denominator that
      // was read on the way is still ahead of the cursor and gets its own turn.
      cursor = numberEnd;
    } else {
      tokens.push({ index: cursor, match: text.slice(cursor, end) });
      cursor = end;
    }
  }
  return tokens;
}

/**
 * Grouping-level boundaries that delimit a "scope" for predicate counting.
 * These are the elements the results renderer uses to group rows/counts —
 * deliberately NOT `<p>`/`<td>`/`<div>`, which are too granular and would split
 * a legitimate single-predicate count from the URI it belongs to.
 */
const GROUPING_TAG_NAMES = ['li', 'tr', 'section'] as const;

const CODE_ASCII_CASE_BIT = 0x20;

/** How far past a token its scope may reach when no grouping-open comes first. */
const SCOPE_WINDOW = 400;

/**
 * Offset just past a grouping tag name (`li`, `tr` or `section`, ASCII
 * case-insensitive, followed by a word boundary) at `from`, or -1.
 *
 * `name` is lowercase ASCII, so `unit | 0x20` equals a name unit only for that
 * letter in either case; no other UTF-16 unit maps onto it. That is the same
 * set a non-unicode `/i` regex accepts for an ASCII letter.
 */
function groupingNameEnd(text: string, from: number): number {
  for (const name of GROUPING_TAG_NAMES) {
    let matched = true;
    for (let offset = 0; offset < name.length; offset += 1) {
      if ((text.charCodeAt(from + offset) | CODE_ASCII_CASE_BIT) !== name.charCodeAt(offset)) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const end = from + name.length;
      return WORD_UNIT_RE.test(text.charAt(end)) ? -1 : end;
    }
  }
  return -1;
}

/**
 * Offsets of every grouping-open tag, in order.
 *
 * These are exactly the match starts of
 *
 *   /<(li|tr|section)\b[^>]*>/gi
 *
 * found with one left-to-right pass. That regex retries `[^>]*` from every
 * `<li` when no `>` follows, which is quadratic on a page with many unterminated
 * tags, and the scanner used to run it once per token. Here each `<` is visited
 * once, a tag's `>` is located with one forward search, and the search resumes
 * after it (so a `<tr` inside another tag's attributes is not a second open,
 * as with the regex). When no `>` remains, no later tag can close either.
 */
function findScopeOpens(text: string): number[] {
  const opens: number[] = [];
  let cursor = text.indexOf('<');
  while (cursor !== -1) {
    const nameEnd = groupingNameEnd(text, cursor + 1);
    if (nameEnd === -1) {
      cursor = text.indexOf('<', cursor + 1);
      continue;
    }
    const close = text.indexOf('>', nameEnd);
    if (close === -1) break;
    opens.push(cursor);
    cursor = text.indexOf('<', close + 1);
  }
  return opens;
}

/** A single C3 violation found in some text. */
export interface C3Violation {
  /** The offending aggregate-PASS% snippet. */
  readonly match: string;
  /** Distinct predicate URIs seen in the offending scope. */
  readonly predicateUris: readonly string[];
  /** Character offset of the match in the scanned text. */
  readonly index: number;
  /** Short scope excerpt around the match (for the error message). */
  readonly excerpt: string;
}

/** One predicate URI occurrence: where it sits and its lowercased text. */
interface PredicateUriHit {
  readonly index: number;
  readonly end: number;
  readonly uri: string;
}

/** Every predicate URI occurrence in `text`, in order. */
function findPredicateUris(text: string): PredicateUriHit[] {
  const hits: PredicateUriHit[] = [];
  for (const m of text.matchAll(PREDICATE_URI_RE)) {
    hits.push({ index: m.index, end: m.index + m[0].length, uri: m[0].toLowerCase() });
  }
  return hits;
}

/** Distinct URIs of `hits`, in order of first appearance. */
function distinctUris(hits: readonly PredicateUriHit[]): string[] {
  return [...new Set(hits.map((hit) => hit.uri))];
}

/**
 * Scan one text blob (HTML) for cross-predicate aggregate-PASS% violations.
 *
 * Returns every violation found. An empty array means the text is C3-clean.
 *
 * Scope of a token: from the nearest grouping-open at or before it (document
 * start when there is none) to the first grouping-open after it, bounded by
 * `SCOPE_WINDOW` characters past the token's start. The predicate URIs counted
 * for a token are the ones the URI pattern finds in that slice.
 *
 * The scan is one forward sweep. Tokens, grouping-opens and URI occurrences are
 * each found once for the whole document, and three cursors advance together:
 *
 * - Tokens arrive in order, so the enclosing grouping-open only moves forward.
 * - Within one group a later token's scope ends no earlier than an earlier
 *   token's, so the group's distinct URIs are accumulated rather than recounted.
 * - A URI occurrence that the window end cuts is re-read from its own start to
 *   the cut (at most `SCOPE_WINDOW` characters), because the slice the scope
 *   describes then holds a shorter URI, or none. A URI cannot span a
 *   grouping-open (it contains no `<`) or a token (it contains no whitespace),
 *   so the window end is the only place a cut can happen.
 *
 * Work is linear in the document plus the size of the returned violations.
 */
export function scanForAggregatePass(text: string): C3Violation[] {
  const tokens = findAggregatePassTokens(text);
  if (tokens.length === 0) return [];

  const opens = findScopeOpens(text);
  const uriHits = findPredicateUris(text);
  const documentUris = distinctUris(uriHits);
  const violations: C3Violation[] = [];

  let openCursor = 0; // opens[0 .. openCursor) start at or before the current token
  let uriCursor = 0; // first URI occurrence not yet folded into the current group
  let scopeStart = 0;
  let enclosed = false;
  let groupSeen = new Set<string>();
  let groupUris: string[] = [];
  let groupSnapshot: readonly string[] = [];

  for (const hit of tokens) {
    let entered = false;
    while (openCursor < opens.length && opens[openCursor]! <= hit.index) {
      openCursor += 1;
      entered = true;
    }
    if (entered) {
      scopeStart = opens[openCursor - 1]!;
      enclosed = true;
      groupSeen = new Set<string>();
      groupUris = [];
      groupSnapshot = [];
    }
    const windowEnd = Math.min(text.length, hit.index + SCOPE_WINDOW);
    const scopeEnd =
      openCursor < opens.length ? Math.min(opens[openCursor]!, windowEnd) : windowEnd;

    while (uriCursor < uriHits.length && uriHits[uriCursor]!.index < scopeStart) {
      uriCursor += 1;
    }
    while (uriCursor < uriHits.length && uriHits[uriCursor]!.end <= scopeEnd) {
      const { uri } = uriHits[uriCursor]!;
      if (!groupSeen.has(uri)) {
        groupSeen.add(uri);
        groupUris.push(uri);
      }
      uriCursor += 1;
    }

    // A URI the window end cuts: what the scope slice holds of it, if anything.
    let cutUri: string | undefined;
    const next = uriHits[uriCursor];
    if (next !== undefined && next.index < scopeEnd) {
      const partial = findPredicateUris(text.slice(next.index, scopeEnd))[0];
      if (partial !== undefined && !groupSeen.has(partial.uri)) cutUri = partial.uri;
    }

    let uris: readonly string[];
    if (!enclosed && documentUris.length >= 2) {
      // Fail-closed widening: if the hit is NOT wrapped in any grouping element
      // (no <li>/<tr>/<section> encloses it) and the whole document mixes >= 2
      // predicate URIs, treat the hit as document-scoped. An ungrouped aggregate
      // on a multi-predicate page must not slip through.
      uris = documentUris;
    } else if (groupUris.length + (cutUri === undefined ? 0 : 1) < 2) {
      continue;
    } else {
      // Copy the group's list only when it has grown since the last copy, so
      // violations in one group share an array instead of each taking its own.
      if (groupSnapshot.length !== groupUris.length) groupSnapshot = [...groupUris];
      uris = cutUri === undefined ? groupSnapshot : [...groupSnapshot, cutUri];
    }

    const start = Math.max(0, hit.index - 60);
    const end = Math.min(text.length, hit.index + hit.match.length + 60);
    violations.push({
      match: hit.match,
      predicateUris: uris,
      index: hit.index,
      excerpt: text.slice(start, end).replace(/\s+/g, ' ').trim(),
    });
  }
  return violations;
}

/** A per-file C3 scan result. */
export interface C3FileResult {
  readonly file: string;
  readonly violations: readonly C3Violation[];
}

/** Scan a set of (file, content) pairs; returns only files with violations. */
export function scanFiles(
  files: readonly { readonly file: string; readonly content: string }[],
): C3FileResult[] {
  const results: C3FileResult[] = [];
  for (const { file, content } of files) {
    const violations = scanForAggregatePass(content);
    if (violations.length > 0) {
      results.push({ file, violations });
    }
  }
  return results;
}
