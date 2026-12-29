// Build17/18 regressions: chapter "is not readable" self-heal,
// relative-path migration, fixed-layout extraction freeze avoidance.
const test = require('node:test');
const assert = require('node:assert');
const epub = require('../src/epub');

test('legacy absolute coverUri -> relative, resolves in new container', () => {
  const old = 'file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/books/book-1798442267011/cover.jpg';
  assert.strictEqual(epub.toRelativeBookPath(old),
    'books/book-1798442267011/cover.jpg');
  assert.strictEqual(
    epub.resolveBookUri('file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/',
      epub.toRelativeBookPath(old)),
    'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/books/book-1798442267011/cover.jpg');
  assert.strictEqual(epub.toRelativeBookPath('books/book-1/cover.png'),
    'books/book-1/cover.png');
  assert.strictEqual(epub.toRelativeBookPath('https://example.com/x.jpg'), null);
  assert.strictEqual(epub.resolveBookUri('file:///Documents/', 'books/../evil'), null);
  assert.strictEqual(epub.resolveBookUri('file:///Documents', 'books/b1/cover.jpg'),
    'file:///Documents/books/b1/cover.jpg');
});

test('migrateBookMetaPaths converts and reports changed ids', () => {
  const books = [
    { id: 'book-1', title: 'A',
      coverUri: 'file:///OLD/Documents/books/book-1/cover.jpg' },
    { id: 'book-2', title: 'B', coverPath: 'books/book-2/cover.png' },
    { id: 'book-3', title: 'C', coverUri: 'file:///OLD/elsewhere/x.jpg' },
  ];
  const r = epub.migrateBookMetaPaths(books);
  assert.strictEqual(r.changed, true);
  assert.deepStrictEqual(r.changedIds, ['book-1', 'book-3']);
  assert.strictEqual(r.books[0].coverPath, 'books/book-1/cover.jpg');
  assert.strictEqual('coverUri' in r.books[0], false);
  assert.strictEqual(r.books[1], books[1]); // untouched identity
  assert.strictEqual('coverUri' in r.books[2], false); // dead URI dropped
  const again = epub.migrateBookMetaPaths(r.books);
  assert.strictEqual(again.changed, false); // idempotent
});

test('extractPlan: percent-encoded entry matches decoded spine path', () => {
  const plan = epub.extractPlan(
    ['text/part%200005.html', 'text/part0006.html', '__MACOSX/x', 'mimetype'],
    ['text/part 0005.html', 'text/part0006.html']);
  assert.deepStrictEqual(plan.missing, []);
  assert.deepStrictEqual(plan.entries.map((e) => e.dest),
    ['text/part 0005.html', 'text/part0006.html']);
  assert.strictEqual(epub.normalizeEpubPath('text/part%200005.html'),
    'text/part 0005.html');
});

test('extractPlan: missing-in-zip and unsafe entries are separated', () => {
  const plan = epub.extractPlan(
    ['text/part0001.html', '../evil.html', '/abs.html'],
    ['text/part0001.html', 'text/part0005.html']);
  assert.deepStrictEqual(plan.missing, ['text/part0005.html']);
  assert.deepStrictEqual(plan.rejected, ['../evil.html', '/abs.html']);
  assert.strictEqual(plan.entries.length, 1);
});

test('needsReextract: marker alone is not proof of completeness', () => {
  assert.deepStrictEqual(epub.needsReextract({ markerExists: true }),
    { reextract: false, reason: 'verified' });
  assert.strictEqual(epub.needsReextract(
    { markerExists: true, missingOnDisk: ['text/part0005.html'] }).reextract, true);
  assert.strictEqual(epub.needsReextract(
    { markerExists: true, sizeMismatch: ['text/part0005.html'] }).reason,
    'size-mismatch');
  assert.strictEqual(epub.needsReextract({ markerExists: false }).reason,
    'no-marker');
});

test('base64ChunkRanges: 3-byte aligned, covers exactly', () => {
  const ranges = epub.base64ChunkRanges(100000, 49152);
  assert.strictEqual(ranges[0].start, 0);
  assert.strictEqual(ranges[ranges.length - 1].end, 100000);
  for (let i = 0; i < ranges.length; i++) {
    if (i > 0) assert.strictEqual(ranges[i].start, ranges[i - 1].end);
    if (i < ranges.length - 1)
      assert.strictEqual((ranges[i].end - ranges[i].start) % 3, 0);
  }
  assert.deepStrictEqual(epub.base64ChunkRanges(0), []);
  // chunked encoding equals whole-buffer encoding
  const bytes = Buffer.from(Array.from({ length: 100000 },
    (_, i) => i % 251));
  const joined = epub.base64ChunkRanges(bytes.length, 49152)
    .map((r) => bytes.subarray(r.start, r.end).toString('base64')).join('');
  assert.strictEqual(joined, bytes.toString('base64'));
});

test('extractionOrder: spine and first pages first, stable rest', () => {
  const entries = ['img/p003.jpg', 'text/p1.html', 'img/p001.jpg',
    'text/p2.html', 'img/p002.jpg', 'style.css']
    .map((dest) => ({ name: dest, dest }));
  const ordered = epub.extractionOrder(entries,
    ['text/p1.html', 'text/p2.html', 'img/p001.jpg', 'img/p002.jpg', 'img/p003.jpg']);
  assert.deepStrictEqual(ordered.map((e) => e.dest),
    ['text/p1.html', 'text/p2.html', 'img/p001.jpg', 'img/p002.jpg',
     'img/p003.jpg', 'style.css']);
  assert.strictEqual(epub.shouldYield(1000, 1007, 8), false);
  assert.strictEqual(epub.shouldYield(1000, 1008, 8), true);
  assert.strictEqual(epub.isSkippedEntry('__MACOSX/._x'), true);
  assert.strictEqual(epub.isSkippedEntry('images/cover.jpg'), false);
});
