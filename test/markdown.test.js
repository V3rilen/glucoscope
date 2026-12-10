// T-023: article Markdown is the XSS boundary for the app's one `| raw` (contracts.md I2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { renderMarkdown } from '../src/lib/markdown.js';
import { slugFromTitle } from '../src/middleware/validation/articles.js';

test('AC7 typed HTML is escaped, unsafe links are not linked, images are not rendered', () => {
  const html = renderMarkdown(
    [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[a](javascript:alert(1))',
      '[b](JAVASCRIPT:alert(1))',
      '[c](&#106;avascript:alert(1))',
      '<javascript:alert(1)>',
      '![pic](https://example.com/a.png)',
    ].join('\n\n'),
  );
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img/i);
  assert.doesNotMatch(html, /href="\s*javascript/i);
  assert.match(html, /&lt;script&gt;/);
});

test('normal Markdown renders, and links carry rel="noopener noreferrer" with no target', () => {
  const html = renderMarkdown('## Step\n\n1. **Open** [xDrip+](https://example.com/x)\n');
  assert.match(html, /<h2>Step<\/h2>/);
  assert.match(html, /<ol>\s*<li><strong>Open<\/strong> <a href="https:\/\/example\.com\/x" rel="noopener noreferrer">xDrip\+<\/a><\/li>/);
  assert.doesNotMatch(html, /target=/);
});

test('AC7 `| raw` appears in exactly one template: pages/article.liquid (I2)', async () => {
  const root = path.resolve('src/views');
  const found = [];
  for (const file of await fs.readdir(root, { recursive: true })) {
    if (!file.endsWith('.liquid')) continue;
    const text = await fs.readFile(path.join(root, file), 'utf8');
    if (/\|\s*raw\b/.test(text)) found.push(file.split(path.sep).join('/'));
  }
  assert.deepEqual(found, ['pages/article.liquid']);
});

test('a slug made from a title is lowercase, dash-separated, at most 80 characters and never ends in a dash', () => {
  assert.equal(slugFromTitle('Connect xDrip+ to Glucoscope'), 'connect-xdrip-to-glucoscope');
  assert.equal(slugFromTitle('  ¿Qué?  '), 'qu');
  assert.equal(slugFromTitle('日本語'), '');
  const long = slugFromTitle(`${'a'.repeat(79)} b`);
  assert.equal(long, 'a'.repeat(79));
  assert.ok(long.length <= 80);
});
