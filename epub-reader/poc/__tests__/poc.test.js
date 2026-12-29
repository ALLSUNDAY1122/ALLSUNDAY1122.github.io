'use strict';

/*
 * PoC tests — run with:  node --test poc/__tests__/poc.test.js
 * (or `node --test` from the poc/ directory)
 *
 * No external dependencies: the EPUB (zip) reader below uses only
 * node:fs + node:zlib. If the test books are missing they are first
 * generated with poc/generate-test-books.py (python3, stdlib only).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');

const { sanitizeChapter } = require('../sanitize.js');

const POC_DIR = path.join(__dirname, '..');
const BOOKS_DIR = path.join(POC_DIR, 'test-books');
const BOOK_NAMES = [
  'vertical.epub',
  'horizontal.epub',
  'fixed-rtl.epub',
  'malicious.epub',
  'broken.epub',
];

test.before(() => {
  const missing = BOOK_NAMES.some(
    (name) => !fs.existsSync(path.join(BOOKS_DIR, name))
  );
  if (missing) {
    execFileSync(
      'python3',
      [path.join(POC_DIR, 'generate-test-books.py'), BOOKS_DIR],
      { stdio: 'inherit' }
    );
  }
});

/* ------------------------------------------------------------------ */
/* Minimal zip reader (stored + deflate, which is all EPUB needs)      */
/* ------------------------------------------------------------------ */

function readZip(buffer) {
  // Locate the End Of Central Directory record.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.notEqual(eocd, -1, 'zip: EOCD not found');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);

  const entries = [];
  for (let n = 0; n < count; n++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'zip: bad central header');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);

    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, 'zip: bad local header');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(compressed) : zlib.inflateRawSync(compressed);

    entries.push({ name, method, data });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readBook(filename) {
  const entries = readZip(fs.readFileSync(path.join(BOOKS_DIR, filename)));
  const byName = new Map(entries.map((e) => [e.name, e]));
  return {
    entries,
    names: entries.map((e) => e.name),
    has: (name) => byName.has(name),
    text: (name) => {
      assert.ok(byName.has(name), `${filename}: missing entry ${name}`);
      return byName.get(name).data.toString('utf8');
    },
    bytes: (name) => {
      assert.ok(byName.has(name), `${filename}: missing entry ${name}`);
      return byName.get(name).data;
    },
  };
}

function manifestAndSpine(opf) {
  const manifest = new Map();
  for (const m of opf.matchAll(/<item\s+([^>]*?)\/>/g)) {
    const attrs = Object.fromEntries(
      [...m[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])
    );
    manifest.set(attrs.id, attrs);
  }
  const spineTag = /<spine([^>]*)>/.exec(opf);
  assert.ok(spineTag, 'OPF has a spine');
  const spine = [...opf.matchAll(/<itemref\s+([^>]*?)\/>/g)].map((m) =>
    Object.fromEntries(
      [...m[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])
    )
  );
  return { manifest, spine, spineAttrs: spineTag[1] };
}

function assertWellFormedBook(filename) {
  const book = readBook(filename);
  // mimetype must be the first entry, stored uncompressed.
  assert.equal(book.entries[0].name, 'mimetype', `${filename}: mimetype first`);
  assert.equal(book.entries[0].method, 0, `${filename}: mimetype stored`);
  assert.equal(book.entries[0].data.toString('utf8'), 'application/epub+zip');

  const container = book.text('META-INF/container.xml');
  const rootfile = /full-path="([^"]+)"/.exec(container);
  assert.ok(rootfile, `${filename}: container declares an OPF`);
  const opfPath = rootfile[1];
  assert.equal(opfPath, 'item/content.opf', `${filename}: item/ layout`);
  const opf = book.text(opfPath);
  const { manifest, spine, spineAttrs } = manifestAndSpine(opf);

  // Every manifest href exists under item/, every spine idref resolves,
  // and chapters live under item/xhtml/ (the on-device layout).
  for (const item of manifest.values()) {
    assert.ok(book.has(`item/${item.href}`), `${filename}: manifest file item/${item.href}`);
    if (item['media-type'] === 'application/xhtml+xml') {
      assert.match(item.href, /^xhtml\//, `${filename}: xhtml under item/xhtml/`);
    }
  }
  assert.ok(spine.length > 0, `${filename}: spine is not empty`);
  for (const ref of spine) {
    assert.ok(manifest.has(ref.idref), `${filename}: spine idref ${ref.idref} resolves`);
  }
  return { book, opf, manifest, spine, spineAttrs };
}

/* ------------------------------------------------------------------ */
/* sanitize.js                                                         */
/* ------------------------------------------------------------------ */

test('sanitize removes dangerous elements and handlers, keeps content', () => {
  const input = [
    '<html><head><title>t</title>',
    '<meta http-equiv="refresh" content="0;url=https://example.invalid/"/>',
    '<meta charset="utf-8"/>',
    '<base href="https://example.invalid/"/>',
    '</head><body>',
    '<p>SAFE <ruby>探偵<rt>たんてい</rt></ruby></p>',
    '<script>window.__pocPwned = 1; fetch("https://example.invalid/")</script>',
    '<script src="https://example.invalid/evil.js"></script>',
    '<img src="../image/safe.png" alt="safe" onerror="window.__pocPwned=1"/>',
    '<a href="javascript:window.__pocPwned=1">js</a>',
    '<a href="  JaVaScRiPt:window.__pocPwned=1">js2</a>',
    '<a href="&#106;avascript:window.__pocPwned=1">js3</a>',
    '<a href="data:text/html,&lt;script&gt;1&lt;/script&gt;">data</a>',
    '<a href="../xhtml/chapter02.xhtml">relative link</a>',
    '<a href="https://example.com/page">https link</a>',
    '<iframe src="https://example.invalid/frame"></iframe>',
    '<form action="https://example.invalid/submit"><input type="text"/></form>',
    '<object data="https://example.invalid/o"></object>',
    '<embed src="https://example.invalid/e"/>',
    '<div onclick="window.__pocPwned=1" class="keep-me">click</div>',
    '</body></html>',
  ].join('\n');

  const out = sanitizeChapter(input);

  for (const forbidden of [
    '<script', '<iframe', '<form', '<object', '<embed', '<base',
    'http-equiv="refresh"', 'onerror', 'onclick',
    'javascript:', 'JaVaScRiPt:', 'data:text/html',
    '__pocPwned', 'example.invalid',
  ]) {
    assert.ok(!out.includes(forbidden), `sanitized output must not contain ${forbidden}`);
  }
  // Body text, ruby, local image and safe links survive.
  assert.match(out, /SAFE/);
  assert.match(out, /<ruby>探偵<rt>たんてい<\/rt><\/ruby>/);
  assert.match(out, /<img src="\.\.\/image\/safe\.png" alt="safe"\/>/);
  assert.match(out, /href="\.\.\/xhtml\/chapter02\.xhtml"/);
  assert.match(out, /href="https:\/\/example\.com\/page"/);
  assert.match(out, /<meta charset="utf-8"\/>/);
  assert.match(out, /class="keep-me"/);
});

test('sanitize is a pure string function and tolerates edge cases', () => {
  const safe = '<p class="a">そのまま<ruby>漢字<rt>かんじ</rt></ruby></p>';
  assert.equal(sanitizeChapter(safe), safe);
  assert.equal(sanitizeChapter(''), '');
  assert.equal(sanitizeChapter(null), null);
  // Nested dangerous elements are removed completely.
  const nested = '<object><object data="x">inner</object></object><p>after</p>';
  assert.equal(sanitizeChapter(nested), '<p>after</p>');
});

/* ------------------------------------------------------------------ */
/* Generated EPUBs                                                     */
/* ------------------------------------------------------------------ */

test('vertical.epub: vertical-rl, rtl spine, ruby, L0001.. markers', () => {
  const { book, spineAttrs } = assertWellFormedBook('vertical.epub');
  assert.match(spineAttrs, /page-progression-direction="rtl"/);
  assert.match(book.text('item/style/style.css'), /writing-mode:\s*vertical-rl/);

  const chapters = ['01', '02', '03'].map((n) =>
    book.text(`item/xhtml/chapter${n}.xhtml`)
  );
  const all = chapters.join('\n');
  assert.match(all, /<ruby>[^<]+<rt>[^<]+<\/rt><\/ruby>/, 'ruby present');
  const markers = [...all.matchAll(/\bL(\d{4})\b/g)].map((m) => Number(m[1]));
  assert.equal(markers.length, 900, '900 numbered lines across 3 chapters');
  assert.equal(new Set(markers).size, 900, 'no duplicated markers');
  assert.equal(Math.min(...markers), 1, 'starts at L0001');
  assert.equal(Math.max(...markers), 900, 'ends at L0900');
  // Continuous sequence: a dropped line anywhere breaks this.
  assert.deepEqual(
    [...markers].sort((a, b) => a - b),
    Array.from({ length: 900 }, (_, i) => i + 1)
  );
});

test('horizontal.epub: horizontal-tb, ltr spine, markers', () => {
  const { book, spineAttrs } = assertWellFormedBook('horizontal.epub');
  assert.match(spineAttrs, /page-progression-direction="ltr"/);
  const css = book.text('item/style/style.css');
  assert.match(css, /writing-mode:\s*horizontal-tb/);
  assert.ok(!css.includes('vertical-rl'));
  const chapter1 = book.text('item/xhtml/chapter01.xhtml');
  assert.match(chapter1, /\bL0001\b/);
  assert.match(book.text('item/xhtml/chapter03.xhtml'), /\bL0900\b/);
});

test('fixed-rtl.epub: pre-paginated, rtl, spreads, SVG image pages', () => {
  const { book, opf, spine, spineAttrs } = assertWellFormedBook('fixed-rtl.epub');
  assert.match(opf, /<meta property="rendition:layout">pre-paginated<\/meta>/);
  assert.match(spineAttrs, /page-progression-direction="rtl"/);
  assert.equal(spine.length, 6, 'six fixed pages');
  assert.deepEqual(
    spine.map((ref) => /page-spread-(right|left)/.exec(ref.properties || '')?.[1]),
    ['right', 'left', 'right', 'left', 'right', 'left'],
    'RTL spread alternation starting on the right'
  );
  for (const ref of spine) {
    assert.match(ref.properties, /rendition:layout-pre-paginated/);
  }
  for (let page = 1; page <= 6; page++) {
    const n = String(page).padStart(3, '0');
    const xhtml = book.text(`item/xhtml/page${n}.xhtml`);
    assert.match(xhtml, /<meta name="viewport" content="width=600, height=800"\/>/);
    assert.match(xhtml, /<svg[\s>]/, `page ${n} is an SVG wrapper`);
    assert.match(
      xhtml,
      new RegExp(`<image[^>]*href="\\.\\./image/page${n}\\.png"`),
      `page ${n} wraps its PNG`
    );
    const png = book.bytes(`item/image/page${n}.png`);
    assert.deepEqual(
      [...png.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `page ${n} image is a real PNG`
    );
  }
});

test('malicious.epub: payloads present raw, neutralized by sanitize', () => {
  const { book, manifest } = assertWellFormedBook('malicious.epub');
  assert.match(manifest.get('chapter01').properties, /scripted/);
  const chapter = book.text('item/xhtml/chapter01.xhtml');
  for (const payload of [
    '<script', 'window.__pocPwned', 'onerror=', 'javascript:',
    'data:text/html', 'fetch(', '<iframe', '<form', '<object',
    '<embed', '<base', 'http-equiv="refresh"',
  ]) {
    assert.ok(chapter.includes(payload), `raw chapter contains ${payload}`);
  }

  const out = sanitizeChapter(chapter);
  for (const forbidden of [
    '<script', '<iframe', '<form', '<object', '<embed', '<base',
    'http-equiv="refresh"', 'onerror', 'onclick',
    'javascript:', 'data:text/html', '__pocPwned', 'example.invalid',
  ]) {
    assert.ok(!out.includes(forbidden), `sanitized chapter must not contain ${forbidden}`);
  }
  assert.match(out, /SAFE-CONTENT/);
  assert.match(out, /SAFE-END/);
  assert.match(out, /<ruby>探偵<rt>たんてい<\/rt><\/ruby>/);
  assert.match(out, /src="\.\.\/image\/safe\.png"/);
});

test('broken.epub: valid zip, container points at a missing OPF', () => {
  const book = readBook('broken.epub');
  assert.equal(book.entries[0].name, 'mimetype');
  assert.equal(book.entries[0].method, 0);
  const container = book.text('META-INF/container.xml');
  assert.match(container, /full-path="item\/content\.opf"/);
  assert.ok(!book.has('item/content.opf'), 'OPF deliberately missing');
  assert.ok(book.has('item/xhtml/orphan.xhtml'), 'orphan chapter remains');
});
