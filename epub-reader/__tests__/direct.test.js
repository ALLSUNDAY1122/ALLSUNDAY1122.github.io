// Build19 incident: opening a book failed with
// 「EPUB展開に失敗しました: item/xhtml/p-cover.xhtml, p-titlepage,
//  p-001〜p-009, p-credit, p-colophon」— every spine chapter failed
// extraction verification, and self-heal re-extraction failed the
// same way, so the book could not open at all.
// Build20: extraction failure falls back to reading chapter XHTML
// and images directly from the zip entries. These tests reproduce
// the device book structure (item/xhtml/p-*.xhtml) and prove every
// chapter opens from the zip alone, with no extracted files.
const test = require('node:test');
const assert = require('node:assert');
const epub = require('../src/epub');

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

// Device structure: item/xhtml/p-cover.xhtml, p-titlepage,
// p-001..p-009, p-credit, p-colophon; images under item/image/.
function deviceBookFiles() {
  const files = {};
  files['mimetype'] = enc('application/epub+zip');
  files['META-INF/container.xml'] = enc(
    '<?xml version="1.0"?><container><rootfiles>' +
    '<rootfile full-path="item/standard.opf"/></rootfiles></container>');
  const names = ['p-cover', 'p-titlepage',
    ...Array.from({ length: 9 }, (_, i) => 'p-00' + (i + 1)),
    'p-credit', 'p-colophon'];
  files['item/standard.opf'] = enc('<package><manifest>' +
    names.map((n) => `<item id="${n}" href="xhtml/${n}.xhtml"/>`).join('') +
    '</manifest><spine>' +
    names.map((n) => `<itemref idref="${n}"/>`).join('') +
    '</spine></package>');
  for (const n of names) {
    let body = `<p>${n} の本文です。</p>`;
    if (n === 'p-cover')
      body = '<svg><image xlink:href="../image/cover.jpg"/></svg>';
    if (n === 'p-001')
      body += '<img src="../image/fig1.png" alt="図"/>' +
        '<img src="https://example.com/external.png"/>';
    files[`item/xhtml/${n}.xhtml`] = enc(
      `<html><body>${body}</body></html>`);
  }
  files['item/image/cover.jpg'] = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  files['item/image/fig1.png'] = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]);
  return { files, spinePaths: names.map((n) => `item/xhtml/${n}.xhtml`) };
}

// Mirror of App.js directChapterXhtml, using the same pure helpers.
function directChapter(files, index, chapterPath) {
  const name = epub.zipEntryFor(index, chapterPath);
  assert.ok(name, 'zip entry found for ' + chapterPath);
  const xhtml = dec(files[name]);
  const dataUriByPath = {};
  for (const ref of epub.resourceRefsInChapter(xhtml, chapterPath)) {
    const entry = epub.zipEntryFor(index, ref);
    if (entry)
      dataUriByPath[ref] = 'data:' + epub.mimeForPath(ref) + ';base64,' +
        Buffer.from(files[entry]).toString('base64');
  }
  return epub.applyDataUris(xhtml, chapterPath, dataUriByPath);
}

test('reproduction: every spine chapter fails extraction verification', () => {
  const { files, spinePaths } = deviceBookFiles();
  const plan = epub.extractPlan(Object.keys(files), spinePaths);
  // Entries exist in the zip (not missing-in-zip) ...
  assert.deepStrictEqual(plan.missing, []);
  // ... yet on device all of them failed on-disk verification,
  // which is what produced the Build19 error listing every chapter.
  const decision = epub.needsReextract({
    markerExists: true, missingOnDisk: spinePaths, sizeMismatch: [] });
  assert.strictEqual(decision.reextract, true);
});

test('direct fallback: all 13 chapters open from zip alone', () => {
  const { files, spinePaths } = deviceBookFiles();
  const index = epub.zipIndex(Object.keys(files));
  for (const path of spinePaths) {
    const xhtml = directChapter(files, index, path);
    assert.ok(xhtml.includes('<body>'), path);
  }
  assert.ok(directChapter(files, index, 'item/xhtml/p-009.xhtml')
    .includes('p-009 の本文です。'));
});

test('direct fallback: cover SVG image and body image inlined', () => {
  const { files } = deviceBookFiles();
  const index = epub.zipIndex(Object.keys(files));
  const cover = directChapter(files, index, 'item/xhtml/p-cover.xhtml');
  assert.ok(cover.includes('data:image/jpeg;base64,'), cover);
  assert.ok(!cover.includes('../image/cover.jpg'), cover);
  const p1 = directChapter(files, index, 'item/xhtml/p-001.xhtml');
  assert.ok(p1.includes('data:image/png;base64,'), p1);
  // External references are never inlined or fetched.
  assert.ok(p1.includes('https://example.com/external.png'), p1);
});

test('direct fallback: percent-encoded zip entries still resolve', () => {
  const files = {
    'item/xhtml/p%2D001.xhtml': enc(
      '<html><body><p>本文</p><img src="../image/fig%201.png"/></body></html>'),
    'item/image/fig 1.png': new Uint8Array([1, 2, 3]),
  };
  const index = epub.zipIndex(Object.keys(files));
  const xhtml = directChapter(files, index, 'item/xhtml/p-001.xhtml');
  assert.ok(xhtml.includes('本文'));
  assert.ok(xhtml.includes('data:image/png;base64,'), xhtml);
});

test('mimeForPath and unresolved refs', () => {
  assert.strictEqual(epub.mimeForPath('a/b.JPG'), 'image/jpeg');
  assert.strictEqual(epub.mimeForPath('a/b.svg'), 'image/svg+xml');
  assert.strictEqual(epub.mimeForPath('a/b.unknown'),
    'application/octet-stream');
  assert.deepStrictEqual(
    epub.resourceRefsInChapter(
      '<img src="data:image/png;base64,xx"/><img src="#frag"/>',
      'item/xhtml/p-001.xhtml'), []);
  assert.strictEqual(epub.zipEntryFor({}, 'item/xhtml/none.xhtml'), null);
});
