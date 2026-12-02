import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PREDICATE_URIS } from '@intentsolutions/core';
import { describe, expect, it } from 'vitest';
import { SITE_HEADER } from './results/render-html.js';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const publicPages = [
  'index.html',
  'start/index.html',
  'how-it-works/index.html',
  'examples/index.html',
  'eval-sets/index.html',
  'methodology/index.html',
];

describe('plain-language public journey', () => {
  it('leads with business decisions, broad scope and a usable next step', () => {
    const home = read('site/index.html');
    const front = home.split('<!-- FRESHNESS-STRIP:START')[0] ?? '';
    for (const text of [
      'what to fund, fix or stop',
      'agent',
      'loops',
      'skills',
      'workflows',
      'cost',
      'human',
    ]) {
      expect(front.toLowerCase()).toContain(text);
    }
    expect(front).toContain('href="/start/"');
    expect(front).toContain('href="/examples/"');
    expect(front).toContain('href="/evals/"');
    expect(front).toContain('Loops and workflows need a custom test setup.');
  });

  it('uses one navigation across public pages and retains all network destinations', () => {
    const check = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) check(path);
        else if (entry.name.endsWith('.html')) {
          const html = readFileSync(path, 'utf8');
          expect(/<header class="site-header">[\s\S]*?<\/header>/.exec(html)?.[0], path).toBe(
            SITE_HEADER.trim(),
          );
        }
      }
    };
    check(join(process.cwd(), 'site'));
    for (const domain of ['demos', 'learn', 'evals']) {
      expect(SITE_HEADER).toContain(`https://${domain}.intentsolutions.io/`);
    }
  });

  it('carries exactly the canonical Intent Solutions estate bar on every labs and evals page', () => {
    // The strip's single source is intent-solutions-landing/estate-bar, vendored by
    // scripts/sync-estate-bar.sh. The canonical checker verifies the vendored files
    // against their manifest and that each page holds exactly one bar equal to the
    // canonical fragment: same labels, order and hrefs. It refuses to pass on zero files.
    const vendor = 'vendor/estate-bar';
    for (const [site, glob] of [
      ['labs', 'site/**/*.html'],
      ['evals', 'site-evals/**/*.html'],
    ] as const) {
      const result = spawnSync(
        'python3',
        [`${vendor}/check_estate_bar.py`, '--site', site, '--vendor', vendor, '--glob', glob],
        { encoding: 'utf8' },
      );
      expect(result.status, `${site}: ${result.stderr}`).toBe(0);
    }
    // What the two origins serve must be the vendored bytes, not an edited copy.
    for (const served of ['site/estate-bar', 'site-evals/estate-bar']) {
      for (const file of ['estate-bar.css', 'fonts/JetBrainsMono-Medium.woff2']) {
        expect(
          readFileSync(join(served, file)).equals(readFileSync(join(vendor, file))),
          `${served}/${file}`,
        ).toBe(true);
      }
    }
    expect(
      read('site/style.css')
        .trimStart()
        .replace(/^\/\*[\s\S]*?\*\/\s*/, ''),
    ).toMatch(/^@import url\("\/estate-bar\/estate-bar\.css"\);/);
  });

  it('keeps local visitor paths valid, including technical anchors', () => {
    for (const page of publicPages) {
      for (const match of read(`site/${page}`).matchAll(/href="(\/[^"]*)"/g)) {
        const [path = '', anchor] = (match[1] ?? '').split('#');
        const target = join('site', path.endsWith('/') ? `${path}index.html` : path);
        expect(existsSync(target), `${page}: ${match[1]}`).toBe(true);
        if (anchor) expect(read(target)).toContain(`id="${anchor}"`);
      }
    }
  });

  it('links the documented runner and grader and the release evidence examples', () => {
    const method = read('site/methodology/index.html');
    expect(method).toContain('@intentsolutions/jrig-cli@0.5.1');
    expect(method).toContain('<code>j-rig run</code>');
    expect(method).toContain('<code>j-rig grade</code>');
    const examples = read('site/examples/index.html');
    expect(examples).toContain('We withdrew the claim that the loop performed better');
    expect(examples).toContain('href="/eval-sets/j-rig-bench/phase-a0/"');
    expect(examples).toContain('intent-rollout-gate/releases/tag/v1.0.0');
    expect(examples).toContain('intent-eval-core/releases/tag/v0.12.1');
    expect(examples).toContain('href="/evals/"');
    expect(method).toContain('opt-in');
    expect(read('site/how-it-works/index.html')).toContain('not an ROI guarantee');
    expect(read('site/start/index.html')).toContain('not a file-upload service');
  });

  it('identifies the render schema as staging and points to its independent verification prerequisite', () => {
    const page = read('site-evals/dashboard-render/v1/index.html');
    expect(page).toContain('sigstore_staging');
    expect(page).toContain('DR-035');
    expect(page).toContain('independent verifier');
    expect(page).toContain('HTML bytes');
    expect(page).not.toMatch(
      /production Rekor transparency log|cosign verify-blob|Live, verifiable examples/,
    );
  });

  it('lists each Core predicate identifier in the registry and sitemap', () => {
    const registry = read('site-evals/index.html');
    const sitemap = read('site-evals/sitemap.xml');
    for (const uri of Object.values(PREDICATE_URIS)) {
      const { pathname } = new URL(uri);
      expect(registry).toContain(`href="${pathname}"`);
      expect(sitemap).toContain(`<loc>${uri}</loc>`);
      expect(read(`site-evals${pathname}/index.html`)).toContain(uri);
    }
  });

  it('distinguishes a reserved cost predicate from its released entity schema', () => {
    const page = read('site-evals/cost-attribution/v1/index.html');
    expect(page).toContain('status--RESERVED');
    expect(page).toMatch(/intent-eval-core\/[a-f0-9]{40}\/schemas\/v1\/cost-record\.schema\.json/);
    expect(page).not.toContain('cost-attribution.schema.json');
  });

  it('keeps registry maturity separate from test outcomes', () => {
    const registry = read('site-evals/index.html');
    expect(registry).toContain('not whether a system passed its tests');
    for (const state of ['NORMATIVE', 'DRAFT', 'RESERVED']) expect(registry).toContain(state);
    expect(registry).toContain('https://labs.intentsolutions.io/how-it-works/');
  });
});
