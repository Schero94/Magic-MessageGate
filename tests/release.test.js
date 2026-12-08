'use strict';

/**
 * Release pipeline contract: semantic-release configuration and the
 * release/CI workflows. The local release notes plugin is covered by
 * tests/release-notes.test.mjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const readText = (file) => readFileSync(join(root, file), 'utf8');

test('releases use their own tag format, so the old magic-whatsapp tags are ignored and the first release is 1.0.0', () => {
  const config = JSON.parse(readText('.releaserc.json'));
  assert.equal(config.tagFormat, 'messagegate-v${version}');
  assert.deepEqual(config.branches, ['main']);
  const names = config.plugins.map((p) => (Array.isArray(p) ? p[0] : p));
  const npm = config.plugins.find((p) => (Array.isArray(p) ? p[0] : p) === '@semantic-release/npm');
  assert.ok(!Array.isArray(npm) || npm[1].npmPublish !== false, 'npm publishing is enabled');
  assert.ok(!names.includes('@semantic-release/release-notes-generator'));
  assert.ok(names.indexOf('./scripts/release-unreleased.mjs') > names.indexOf('@semantic-release/changelog'));
  assert.ok(names.indexOf('./scripts/release-unreleased.mjs') < names.indexOf('@semantic-release/git'));
});

test('the CHANGELOG has at most one [Unreleased] section above every release and no co-author trailers', () => {
  const text = readText('CHANGELOG.md');
  assert.doesNotMatch(text, /co-authored-by/i);
  const headings = text.match(/^## \[Unreleased\]/gm) || [];
  assert.ok(headings.length <= 1);
  if (headings.length === 1 && /^#{1,2} \[\d/m.test(text)) {
    assert.ok(text.indexOf('## [Unreleased]') < text.search(/^#{1,2} \[\d/m));
  }
});

const SHA_PIN = /uses:\s*[\w.-]+\/[\w.-]+(?:\/[\w.-]+)?@[0-9a-f]{40}\b/;

test('every workflow pins actions to a commit SHA and keeps the token read-only by default', () => {
  for (const file of ['release.yml', 'ci.yml', 'pages.yml', 'dependency-auto-merge.yml']) {
    const text = readText(`.github/workflows/${file}`);
    const uses = text.split('\n').filter((line) => /^\s*-?\s*uses:/.test(line));
    assert.ok(uses.length > 0, `${file} uses actions`);
    for (const line of uses) assert.match(line, SHA_PIN, `${file}: ${line.trim()}`);
    assert.match(text, /^permissions:\n {2}contents: read/m, `${file} defaults to read-only`);
  }
});

test('the release job runs the full gate and publishes with OIDC, a token fallback and provenance', () => {
  const text = readText('.github/workflows/release.yml');
  for (const step of [
    'npm ci --ignore-scripts',
    'npm run lint',
    'npm run format:check',
    'npm run build',
    'npm test',
    'npm run verify',
    'npm audit --omit=dev',
    'npm install --global npm@11',
  ]) {
    assert.ok(text.includes(step), `release.yml runs ${step}`);
  }
  assert.match(text, /id-token: write/);
  assert.match(text, /NPM_TOKEN: \$\{\{ secrets\.NPM_TOKEN \}\}/);
  assert.match(text, /NODE_AUTH_TOKEN: \$\{\{ secrets\.NPM_TOKEN \}\}/);
  assert.match(text, /NPM_CONFIG_PROVENANCE: 'true'/);
  assert.ok(text.indexOf('npm audit --omit=dev') < text.indexOf('npx --no-install semantic-release'));
});

test('CI covers every Node major in engines, the Strapi peer floor and a digest-pinned PostgreSQL 16 service', () => {
  const text = readText('.github/workflows/ci.yml');
  const pkg = JSON.parse(readText('package.json'));
  // Node majors engines.node allows: "^22.21.0 || >=24.9.0 <=26.x.x" -> 22, 24, 25, 26; odd majors are not LTS.
  const majors = [...pkg.engines.node.matchAll(/(\d+)\.(?:\d+|x)\.(?:\d+|x)/g)].map((m) => Number(m[1]));
  const lts = [];
  for (let major = Math.min(...majors); major <= Math.max(...majors); major += 2) lts.push(String(major));
  const matrix = text.match(/node: \[([^\]]+)\]/);
  assert.ok(matrix, 'ci.yml has a node matrix');
  assert.deepEqual(
    matrix[1].split(',').map((v) => v.trim().replace(/'/g, '')),
    lts,
    'CI tests every LTS major that engines.node allows'
  );
  const floor = pkg.peerDependencies['@strapi/strapi'].replace(/^\^/, '');
  assert.ok(
    text.includes(`npm install --no-save --ignore-scripts @strapi/strapi@${floor}`),
    `CI tests the @strapi/strapi peer floor ${floor}`
  );
  assert.match(text, /image: postgres:16[\w.-]*@sha256:[0-9a-f]{64}/);
  assert.ok(text.includes('npm run test:pg'));
  assert.ok(text.includes('MG_TEST_PG_URL'));
  for (const step of [
    'npm run lint',
    'npm run format:check',
    'npm test',
    'npm run verify',
    'npm pack --dry-run',
    'npm audit --omit=dev',
  ]) {
    assert.ok(text.includes(step), `ci.yml runs ${step}`);
  }
});

test('Dependabot waits before proposing releases and never proposes versions the Strapi admin cannot run', () => {
  const text = readText('.github/dependabot.yml');
  assert.match(text, /package-ecosystem: npm/);
  assert.match(text, /package-ecosystem: github-actions/);
  assert.match(text, /semver-major-days: 14/);
  assert.match(text, /semver-minor-days: 7/);
  assert.match(text, /semver-patch-days: 7/);
  for (const name of [
    'react',
    'react-dom',
    'react-intl',
    'react-router-dom',
    'styled-components',
    '@strapi/*',
    '@strapi/design-system',
    '@strapi/icons',
    'typescript',
  ]) {
    assert.ok(text.includes(`dependency-name: '${name}'`), `ignores ${name}`);
  }
});
