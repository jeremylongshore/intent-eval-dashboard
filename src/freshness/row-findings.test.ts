/**
 * `/status` row-findings tests.
 *
 * A verified bundle can keep a row this kernel cannot interpret (Core RFC 017
 * section 8): the ingest worker records it on the snapshot as a not-covered
 * `rowFinding`. These tests pin that `/status` itemizes each one (source,
 * bundle, row index, status, predicate type, finding text), escapes the
 * bundle-supplied text, never counts or rolls them up (DR-035 C3), and renders
 * nothing extra when there are none.
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildFreshnessStrip } from './bucket-model.js';
import { computeIngestUse, type SupervisionPressure } from './use-model.js';
import { renderRowFindings, renderStatusPage, type StatusRowFinding } from './render-strip.js';
import {
  buildFreshness,
  generateFreshnessFiles,
  rowFindingsFromRenderInput,
  type FreshnessInputs,
} from './generate.js';
import { scanForAggregatePass } from '../results/c3-scan.js';
import { type RenderInput } from '../ingest/renderer.js';
import { type IngestSnapshot } from '../ingest/interfaces.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LANDING_FIXTURE = join(HERE, '__fixtures__', 'landing-fixture.html');

const REPOS = ['iec', 'iah'] as const;
const NOW = '2026-06-04T12:30:00.000Z';
const PRESSURE: SupervisionPressure = { restartCount: 0, restartBudget: 6, escalatedChildIds: [] };

const KEY_A = `sha256:${'a'.repeat(64)}`;
const KEY_B = `sha256:${'b'.repeat(64)}`;

const HOSTILE: StatusRowFinding = {
  repo: 'iah',
  bundleKey: KEY_B,
  rowIndex: 1,
  statementIndex: 2,
  status: 'not_valid',
  predicateType: 'https://evals.example/<b>gate</b>?a=1&b="2"',
  reasons: [`gate_decision holds unknown value "<script>alert('x')</script>"`],
};

const OTHER: StatusRowFinding = {
  repo: 'iec',
  bundleKey: KEY_A,
  rowIndex: 0,
  statementIndex: 0,
  status: 'other_predicate',
  predicateType: 'https://example.test/other-predicate/v1',
  reasons: ['predicate type https://example.test/other-predicate/v1 is not interpreted'],
};

function statusFor(findings?: readonly StatusRowFinding[]): string {
  const strip = buildFreshnessStrip(REPOS, [], NOW);
  const use = computeIngestUse(
    REPOS.map((repo) => ({ repo, fresh: true })),
    PRESSURE,
    strip,
    NOW,
  );
  return findings === undefined
    ? renderStatusPage(use, strip)
    : renderStatusPage(use, strip, findings);
}

/** The `<section class="row-findings">…</section>` block, or '' if absent. */
function findingsSection(html: string): string {
  return /<section class="row-findings"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
}

describe('/status row findings — itemized', () => {
  it('lists every finding with source, bundle, row, statement, status, predicate type and text', () => {
    const section = findingsSection(statusFor([OTHER, HOSTILE]));
    expect(section).not.toBe('');
    expect(section).toContain('Rows not counted');
    const rows = section.split('<tbody>')[1]?.match(/<tr>/g) ?? [];
    expect(rows).toHaveLength(2);
    // OTHER, in the order given.
    expect(section).toContain('<td><code>iec</code></td>');
    expect(section).toContain(`<td><code>${KEY_A}</code></td>`);
    expect(section).toContain('<td><code>other_predicate</code></td>');
    expect(section).toContain('<td><code>https://example.test/other-predicate/v1</code></td>');
    expect(section).toContain(
      '<li>predicate type https://example.test/other-predicate/v1 is not interpreted</li>',
    );
    // HOSTILE row index 1 + statement index 2 render as their own cells.
    expect(section).toContain(
      `<td><code>${KEY_B}</code></td>\n                    <td>1</td>\n                    <td>2</td>`,
    );
    expect(section.indexOf('iec')).toBeLessThan(section.indexOf('<td><code>iah</code></td>'));
  });

  it('escapes all bundle-supplied text (findings come from untrusted bundles)', () => {
    const html = statusFor([HOSTILE]);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>gate</b>');
    expect(html).toContain(
      '<li>gate_decision holds unknown value &quot;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&quot;</li>',
    );
    expect(html).toContain(
      '<code>https://evals.example/&lt;b&gt;gate&lt;/b&gt;?a=1&amp;b=&quot;2&quot;</code>',
    );
    const hostileRepo = renderRowFindings([{ ...HOSTILE, repo: '<i>x</i>', bundleKey: '"><x' }]);
    expect(hostileRepo).toContain('<code>&lt;i&gt;x&lt;/i&gt;</code>');
    expect(hostileRepo).toContain('<code>&quot;&gt;&lt;x</code>');
  });

  it('itemizes only: no count, ratio, percent or rollup of findings (DR-035 C3)', () => {
    const section = findingsSection(statusFor([OTHER, HOSTILE]));
    // The prose above the table states no number at all: no count of findings.
    const prose = [...section.matchAll(/<(?:h2|p)\b[^>]*>([^<]*)</g)].map((m) => m[1]).join(' ');
    expect(prose).toContain('never counted as a pass');
    expect(prose).not.toMatch(/\d/);
    expect(section).not.toContain('%');
    expect(section).not.toMatch(/\d+\s*\/\s*\d+/);
    expect(scanForAggregatePass(statusFor([OTHER, HOSTILE]))).toEqual([]);
  });

  it('labels a missing bundle key and a finding with no reason instead of leaving blanks', () => {
    const { bundleKey: _drop, ...noKey } = OTHER;
    const section = renderRowFindings([{ ...noKey, reasons: [] }]);
    expect(section).toContain('<td><em>not recorded</em></td>');
    expect(section).toContain('<em>No reason recorded</em>');
  });

  it('renders nothing extra when there are no findings', () => {
    expect(renderRowFindings([])).toBe('');
    const none = statusFor([]);
    expect(none).toBe(statusFor());
    expect(none).not.toContain('row-findings');
    expect(none).not.toContain('Rows not counted');
  });
});

describe('rowFindingsFromRenderInput', () => {
  const snap = (repo: string, extra: Partial<IngestSnapshot> = {}): IngestSnapshot => ({
    repo,
    lastKnownGoodIngestedAt: NOW,
    sourceSha: 'c'.repeat(40),
    bundleKeys: [KEY_A, KEY_B],
    ...extra,
  });

  it('maps each snapshot finding to its repo and bundle content key, in input order', () => {
    const input: RenderInput = {
      asOf: NOW,
      repos: [
        { repo: 'iec', snapshot: null },
        {
          repo: 'iah',
          snapshot: snap('iah', {
            rowFindings: [
              {
                rowIndex: 1,
                statementIndex: 2,
                status: 'not_valid',
                predicateType: HOSTILE.predicateType,
                covered: false,
                reasons: HOSTILE.reasons,
              },
              {
                rowIndex: 5,
                statementIndex: 0,
                status: 'other_predicate',
                predicateType: OTHER.predicateType,
                covered: false,
                reasons: OTHER.reasons,
              },
            ],
          }),
          staleSince: NOW,
        },
        { repo: 'iar', snapshot: snap('iar') },
      ],
    };
    expect(rowFindingsFromRenderInput(input)).toEqual([
      HOSTILE,
      {
        repo: 'iah',
        rowIndex: 5,
        statementIndex: 0,
        status: 'other_predicate',
        predicateType: OTHER.predicateType,
        reasons: OTHER.reasons,
      },
    ]);
  });

  it('returns no findings when no snapshot records any', () => {
    expect(
      rowFindingsFromRenderInput({ asOf: NOW, repos: [{ repo: 'iec', snapshot: snap('iec') }] }),
    ).toEqual([]);
  });
});

describe('generateFreshnessFiles — findings reach /status only', () => {
  const inputs = (rowFindings?: readonly StatusRowFinding[]): FreshnessInputs => ({
    repos: [...REPOS],
    rows: [],
    liveness: REPOS.map((repo) => ({ repo, fresh: true })),
    pressure: PRESSURE,
    nowIso: NOW,
    ...(rowFindings !== undefined ? { rowFindings } : {}),
  });

  it('writes the findings into status/index.html and leaves the landing page alone', async () => {
    const landing = await readFile(LANDING_FIXTURE, 'utf8');
    const files = generateFreshnessFiles(buildFreshness(inputs([OTHER])), landing);
    const status = files.find((f) => f.path === 'status/index.html')?.html ?? '';
    const index = files.find((f) => f.path === 'index.html')?.html ?? '';
    expect(findingsSection(status)).toContain('other_predicate');
    expect(index).not.toContain('row-findings');
    const plain = generateFreshnessFiles(buildFreshness(inputs()), landing);
    expect(plain.find((f) => f.path === 'status/index.html')?.html).not.toContain('row-findings');
  });
});
