const test = require('node:test');
const assert = require('node:assert');
const epub = require('../src/epub');

const container = `<?xml version="1.0"?><container><rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

const opfVertical = `<?xml version="1.0"?><package><metadata>
<dc:title>縦書きテスト</dc:title><dc:creator>著者</dc:creator><dc:language>ja</dc:language>
<meta name="cover" content="cover"/></metadata>
<manifest>
<item id="cover" href="images/cover.jpg" media-type="image/jpeg"/>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine page-progression-direction="rtl"><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;

test('container -> opf path', () => {
  assert.strictEqual(epub.parseContainer(container), 'OEBPS/content.opf');
});

test('opf metadata, spine, cover, vertical', () => {
  const o = epub.parseOpf(opfVertical, 'OEBPS/content.opf');
  assert.strictEqual(o.title, '縦書きテスト');
  assert.strictEqual(o.spine.length, 2);
  assert.strictEqual(o.spine[0].path, 'OEBPS/text/ch1.xhtml');
  assert.strictEqual(o.cover, 'OEBPS/images/cover.jpg');
  assert.strictEqual(o.navPath, 'OEBPS/nav.xhtml');
  assert.strictEqual(epub.isVertical(o, ''), true);
});

test('nav toc', () => {
  const nav = `<html><body><nav epub:type="toc"><ol>
  <li><a href="text/ch1.xhtml">第一章</a></li>
  <li><a href="text/ch2.xhtml#s1">第二章</a></li></ol></nav></body></html>`;
  const toc = epub.parseNavToc(nav, 'OEBPS/nav.xhtml');
  assert.strictEqual(toc.length, 2);
  assert.strictEqual(toc[1].path, 'OEBPS/text/ch2.xhtml');
  assert.strictEqual(toc[1].fragment, 's1');
});

test('ncx toc', () => {
  const ncx = `<ncx><navMap><navPoint id="n1"><navLabel><text>一章</text></navLabel>
  <content src="ch1.xhtml"/></navPoint></navMap></ncx>`;
  const toc = epub.parseNcxToc(ncx, 'OEBPS/toc.ncx');
  assert.strictEqual(toc[0].label, '一章');
  assert.strictEqual(toc[0].path, 'OEBPS/ch1.xhtml');
});

test('stripHtml removes ruby readings and tags', () => {
  assert.strictEqual(epub.stripHtml('<p>漢<ruby>字<rt>じ</rt></ruby>です</p>'), '漢字です');
});

test('search across chapters', () => {
  const chapters = [{ xhtml: '<p>吾輩は猫である</p>' }, { xhtml: '<p>猫の名前はまだ無い。猫である。</p>' }];
  const r = epub.searchChapters(chapters, '猫');
  assert.strictEqual(r.length, 3);
  assert.strictEqual(r[1].chapterIndex, 1);
});

test('progress percent and pages left', () => {
  const p = epub.progress(1, 4, 0.5, 10, 3);
  assert.strictEqual(p.percent, 37.5);
  assert.strictEqual(p.pagesLeftInChapter, 6);
});

test('resolvePath with ..', () => {
  assert.strictEqual(epub.resolvePath('OEBPS/text/', '../images/a.jpg'), 'OEBPS/images/a.jpg');
});

// Structures seen in real Japanese EPUBs: the cover page is horizontal
// (hltr) while text chapters are vertical (vrtl), with no
// page-progression-direction in the OPF.
test('vertical from vrtl chapter classes, cover hltr', () => {
  const opf = epub.parseOpf(opfVertical.replace(' page-progression-direction="rtl"', ''),
    'OEBPS/content.opf');
  const chapters = [
    '<html class="hltr"><body><img src="cover.jpg"/></body></html>',
    '<html class="vrtl"><body class="p-text">本文</body></html>',
    '<html class="vrtl"><body class="p-text">本文</body></html>',
  ];
  assert.strictEqual(epub.isVertical(opf, chapters), true);
  assert.strictEqual(epub.isVertical(opf, [chapters[0]]), false);
});

test('vertical from primary-writing-mode meta', () => {
  const xml = opfVertical.replace(' page-progression-direction="rtl"', '')
    .replace('<meta name="cover" content="cover"/>',
      '<meta name="cover" content="cover"/>' +
      '<meta content="vertical-rl" name="primary-writing-mode"/>');
  const opf = epub.parseOpf(xml, 'OEBPS/content.opf');
  assert.strictEqual(opf.primaryWritingMode, 'vertical-rl');
  assert.strictEqual(epub.isVertical(opf, ['<html><body>本文</body></html>']), true);
});

test('inlineImages covers img, svg image and single quotes', () => {
  const files = {
    'item/image/a.jpg': new Uint8Array([1]),
    'item/image/b.png': new Uint8Array([2]),
    'item/image/c.jpg': new Uint8Array([3]),
  };
  const encode = () => 'QUJD';
  const xhtml = '<p><img src="../image/a.jpg"/></p>' +
    '<svg><image xlink:href="../image/b.png" width="100%"/></svg>' +
    "<p><img src='../image/c.jpg'/></p>" +
    '<p><img src="../image/missing.jpg"/></p>';
  const out = epub.inlineImages(xhtml, 'item/xhtml/ch1.xhtml', files, encode);
  assert.ok(out.includes('src="data:image/jpeg;base64,QUJD"'));
  assert.ok(out.includes('xlink:href="data:image/png;base64,QUJD"'));
  assert.ok(out.includes("src='data:image/jpeg;base64,QUJD'"));
  assert.ok(out.includes('src="../image/missing.jpg"'));
});

test('sanitizeHtml strips executable and external content', () => {
  const dirty = '<p onclick="evil()">本文</p><script>evil()</script>' +
    '<iframe src="https://example.com"></iframe>' +
    '<a href="javascript:evil()">link</a>' +
    '<p style="background:url(https://example.com/x.png)">x</p>' +
    '<p style="text-align:center">y</p><ruby>漢<rt>かん</rt></ruby>';
  const clean = epub.sanitizeHtml(dirty);
  assert.ok(!clean.includes('onclick'));
  assert.ok(!clean.includes('<script'));
  assert.ok(!clean.includes('<iframe'));
  assert.ok(!clean.includes('javascript:'));
  assert.ok(!clean.includes('url('));
  assert.ok(clean.includes('text-align:center'));
  assert.ok(clean.includes('<ruby>漢<rt>かん</rt></ruby>'));
});

test('resolveLink for footnote links', () => {
  assert.deepStrictEqual(
    epub.resolveLink('item/xhtml/ch1.xhtml', 'notes.xhtml#fn1'),
    { path: 'item/xhtml/notes.xhtml', fragment: 'fn1' });
  assert.deepStrictEqual(
    epub.resolveLink('item/xhtml/ch1.xhtml', '#fn2'),
    { path: 'item/xhtml/ch1.xhtml', fragment: 'fn2' });
});

test('cleanToc drops cover/colophon/garbage and duplicates', () => {
  const toc = [
    { label: '〈カバー〉', path: 'c.xhtml', fragment: '' },
    { label: '底本：青空文庫', path: 'b.xhtml', fragment: '' },
    { label: '�置き換え', path: 'g.xhtml', fragment: '' },
    { label: '第一章', path: 'ch1.xhtml', fragment: '' },
    { label: '第一章', path: 'ch1.xhtml', fragment: '' },
    { label: '第一章（再掲）', path: 'ch1.xhtml', fragment: '' },
    { label: '第二章', path: 'ch2.xhtml', fragment: 's1' },
    { label: '外部', path: 'outside.xhtml', fragment: '' },
  ];
  const out = epub.cleanToc(toc, ['ch1.xhtml', 'ch2.xhtml']);
  assert.deepStrictEqual(out.map((t) => t.label), ['第一章', '第二章']);
});

test('weightedProgress moves in small steps', () => {
  const lengths = [100, 10000, 10000];
  const a = epub.weightedProgress(lengths, 1, 0, 50, 0);
  const b = epub.weightedProgress(lengths, 1, 1 / 50, 50, 1);
  assert.ok(b.percent - a.percent <= 1, `${a.percent} -> ${b.percent}`);
  assert.strictEqual(b.pagesLeftInChapter, 48);
});

test('isImageOnlyChapter for cover pages', () => {
  assert.strictEqual(epub.isImageOnlyChapter('<body><svg><image href="c.jpg"/></svg></body>'), true);
  assert.strictEqual(epub.isImageOnlyChapter('<body><p>' + '本文'.repeat(30) + '</p><img src="a.jpg"/></body>'), false);
  assert.strictEqual(epub.isImageOnlyChapter('<body><p>本文のみ</p></body>'), false);
});

test('coverExtension and tapDirection', () => {
  assert.strictEqual(epub.coverExtension('images/cover.png'), 'png');
  assert.strictEqual(epub.coverExtension('images/cover'), 'jpg');
  assert.strictEqual(epub.tapDirection(true, 'left'), 1);
  assert.strictEqual(epub.tapDirection(true, 'right'), -1);
  assert.strictEqual(epub.tapDirection(false, 'left'), 1);
  assert.strictEqual(epub.tapDirection(false, 'right'), -1);
  assert.strictEqual(epub.tapDirection(true, 'center'), 0);
});

test('swipeDirection: vertical left-to-right swipe advances, horizontal reversed', () => {
  // vertical: left-to-right (dx>0) = next, right-to-left = previous
  assert.strictEqual(epub.swipeDirection(true, 80, 5), 1);
  assert.strictEqual(epub.swipeDirection(true, -80, -5), -1);
  // horizontal: reverse mapping
  assert.strictEqual(epub.swipeDirection(false, -80, 5), 1);
  assert.strictEqual(epub.swipeDirection(false, 80, -5), -1);
  // too short / mostly vertical / invalid: not a page turn
  assert.strictEqual(epub.swipeDirection(true, -39, 0), 0);
  assert.strictEqual(epub.swipeDirection(true, -80, 80), 0);
  assert.strictEqual(epub.swipeDirection(true, 0, 0), 0);
  assert.strictEqual(epub.swipeDirection(true, undefined, undefined), 0);
  assert.strictEqual(epub.swipeDirection(false, 'x', null), 0);
});

test('pageCountFor splits long chapters into many pages', () => {
  assert.strictEqual(epub.pageCountFor(390, 390), 1);
  assert.strictEqual(epub.pageCountFor(390 * 20, 390), 20);
  assert.strictEqual(epub.pageCountFor(390 * 20 + 10, 390), 21);
  assert.strictEqual(epub.pageCountFor(0, 390), 1);
});

test('verticalStride aligns page boundary to whole lines', () => {
  // 390pt wide, margin 24, font 18, lineHeight 1.8 -> pitch 32.4,
  // usable 342 -> 10 lines -> stride 324 (<= usable, multiple of pitch)
  const s = epub.verticalStride(390, 24, 18, 1.8);
  assert.ok(Math.abs(s - 324) < 0.001, String(s));
  assert.ok(s <= 390 - 48);
  // bigger font -> fewer lines per page, still aligned
  const s2 = epub.verticalStride(390, 24, 28, 1.8);
  assert.ok(s2 <= 342 && Math.abs(s2 / (28 * 1.8) - Math.round(s2 / (28 * 1.8))) < 1e-9);
  assert.strictEqual(epub.verticalStride(0, 24, 18, 1.8) > 0, true);
});

test('search finds hits for in-book search jump', () => {
  const chapters = [
    { text: 'むかしむかし、あるところに' },
    { text: 'おじいさんとおばあさんがいました。おじいさんは山へ' },
  ];
  const hits = epub.searchChapters(chapters, 'おじいさん');
  assert.strictEqual(hits.length, 2);
  assert.strictEqual(hits[0].chapterIndex, 1);
});

test('EPUB-FIX fixed margins and line-aligned stride', () => {
  assert.deepStrictEqual(epub.READER_MARGINS, { top: 90, bottom: 92, side: 37 });
  const pitch = epub.linePitch(18, 1.8);
  const stride = epub.pageStride(390, 37, 18, 1.8);
  assert.ok(stride <= 390 - 74);
  assert.ok(Math.abs(stride / pitch - Math.round(stride / pitch)) < 1e-9);
  // 100 consecutive pages: offsets are exact stride multiples, no drift
  for (let i = 0; i < 100; i++) assert.ok(Math.abs(i * stride / pitch - Math.round(i * stride / pitch)) < 1e-9);
  assert.strictEqual(epub.linesPerPage(844 - 90 - 92, 18, 1.8), Math.floor(662 / pitch));
});

test('EPUB-FIX whole-book integer percent and page estimate', () => {
  const lengths = [1000, 9000];
  assert.strictEqual(epub.bookPercentInt(lengths, 0, 0), 0);
  assert.strictEqual(epub.bookPercentInt(lengths, 1, 0), 10); // whole book, not chapter
  assert.strictEqual(epub.bookPercentInt(lengths, 1, 1), 100);
  const est = epub.estimateBookPages(lengths, 1, 90, 0);
  assert.strictEqual(est.total, 100);
  assert.strictEqual(est.current, 11);
  const est2 = epub.estimateBookPages(lengths, 1, 90, 89);
  assert.strictEqual(est2.current, 100);
});

test('EPUB-FIX slider mapping and locateFraction round-trip', () => {
  assert.strictEqual(epub.sliderToFraction(1, true), 0); // right end = book start (vertical)
  assert.strictEqual(epub.sliderToFraction(0, true), 1);
  assert.strictEqual(epub.sliderToFraction(0.25, false), 0.25);
  const loc = epub.locateFraction([1000, 9000], 0.55);
  assert.strictEqual(loc.chapterIndex, 1);
  assert.ok(Math.abs(loc.fractionInChapter - 0.5) < 1e-9);
  // chapter boundary: progress does not jump
  const a = epub.bookPercentInt([1000, 9000], 0, 1);
  const b = epub.bookPercentInt([1000, 9000], 1, 0);
  assert.strictEqual(a, b);
});

test('EPUB-FIX sanitize drops inline page breaks', () => {
  const out = epub.sanitizeHtml('<p style="page-break-before:always;color:red">x</p>');
  assert.ok(!/page-break/.test(out));
  assert.ok(/color:red/.test(out));
});

test('P0-A canonical position counts ruby-excluded chars, image unit distinct', () => {
  assert.strictEqual(epub.charCount('<p>漢<ruby>字<rt>じ</rt></ruby>です</p>'), 4);
  const p = epub.makePosition('book1', 'c2', 120);
  assert.ok(epub.isCanonicalPosition(p));
  assert.strictEqual(epub.makePosition('book1', 'img1', 999, 'image').kind, 'image');
  const chapters = [{ id: 'c1', text: 'あ'.repeat(1000) }, { id: 'c2', text: 'い'.repeat(1000) }];
  const loc = epub.positionToFraction(chapters, epub.makePosition('book1', 'c2', 500));
  assert.strictEqual(loc.bookFraction, 0.75);
  const back = epub.fractionToPosition('book1', chapters, 1, 0.5);
  assert.deepStrictEqual([back.spineId, back.offset], ['c2', 500]);
});

test('P0-A footer chapter n/m and final 100% exception', () => {
  const chapters = [{ id: 'c1', text: 'あ'.repeat(1000) }, { id: 'c2', text: 'い'.repeat(1000) }];
  const mid = epub.footerInfo(chapters, epub.makePosition('b', 'c1', 999), 9, 10);
  assert.strictEqual(mid.chapterLabel, 'この章 10/10画面');
  assert.ok(mid.percent <= 99);
  const fin = epub.footerInfo(chapters, epub.makePosition('b', 'c2', 900), 9, 10);
  assert.strictEqual(fin.percent, 100);
});

test('P0-A page ranges: one missing line and one duplicated line MUST fail', () => {
  const line = 40; // chars per line
  const good = [{ start: 0, end: 10 * line }, { start: 10 * line, end: 20 * line }];
  assert.ok(epub.verifyPageRanges(20 * line, good).ok);
  const missing = [{ start: 0, end: 10 * line }, { start: 11 * line, end: 20 * line }];
  assert.strictEqual(epub.verifyPageRanges(20 * line, missing).ok, false);
  const dup = [{ start: 0, end: 11 * line }, { start: 10 * line, end: 20 * line }];
  assert.strictEqual(epub.verifyPageRanges(20 * line, dup).ok, false);
  const blankMid = [{ start: 0, end: 100 }, { start: 100, end: 100 }, { start: 100, end: 200 }];
  assert.strictEqual(epub.verifyPageRanges(200, blankMid).ok, false);
  assert.ok(epub.verifyPageRanges(200, blankMid, [1]).ok);
  assert.ok(epub.verifyRenderedPages('abcdef', ['abc', 'def']).ok);
  assert.strictEqual(epub.verifyRenderedPages('abcdef', ['abc', 'ef']).ok, false);
  assert.strictEqual(epub.verifyRenderedPages('abcdef', ['abcd', 'cdef']).ok, false);
});

test('P0-A taps net count, ends invariant, reduce motion', () => {
  assert.strictEqual(epub.applyTaps(5, [1, 1, 1, -1, 1], 0, 20), 8);
  assert.strictEqual(epub.applyTaps(0, [-1, -1], 0, 20), 0);
  assert.strictEqual(epub.applyTaps(20, [1, 1], 0, 20), 20);
  assert.strictEqual(epub.transitionMs(true), 0);
  assert.strictEqual(epub.transitionMs(false), 180);
});

test('P0-A fixed layout detection', () => {
  assert.ok(epub.isFixedLayout('<meta property="rendition:layout">pre-paginated</meta>'));
  assert.strictEqual(epub.isFixedLayout('<meta property="rendition:layout">reflowable</meta>'), false);
});

test('P0-A migration exact/approximate, legacy kept, bookmarks individual', () => {
  const chaptersByBook = { b1: [{ id: 'c1', text: 'あ'.repeat(1000) }, { id: 'c2', text: 'い'.repeat(1000) }] };
  const legacy = { books: [], settings: {},
    positions: { b1: { chapterIndex: 1, pageIndex: 3 } },
    bookmarks: { b1: [{ chapterIndex: 0, pageIndex: 0, charOffset: 42 },
                      { chapterIndex: 1, pageIndex: 1, text: 'いいい' }] },
    highlights: {} };
  const r = epub.migrateStore(legacy, chaptersByBook);
  assert.strictEqual(r.store.formatVersion, 2);
  assert.strictEqual(r.store.migrationDone, true);
  assert.deepStrictEqual(r.store.legacyV1.positions, legacy.positions);
  assert.ok(epub.isCanonicalPosition(r.store.positions.b1));
  assert.strictEqual(r.store.bookmarks.b1[0].position.offset, 42);
  assert.strictEqual(r.exact, 2);
  assert.strictEqual(r.approximate, 1);
  const again = epub.migrateStore(r.store, chaptersByBook);
  assert.ok(again.alreadyMigrated);
});
test('P0-A layoutMargins: start side fixed, end absorbs remainder, safeArea', () => {
  const v = epub.layoutMargins(390, 37, 18, 1.8, true, { right: 0, left: 0 });
  assert.equal(v.start, 37);
  assert.ok(v.end >= 37);
  assert.ok(Math.abs(v.textWidth / epub.linePitch(18, 1.8) - Math.round(v.textWidth / epub.linePitch(18, 1.8))) < 1e-9);
  assert.equal(v.start + v.textWidth + v.end, 390);
  const h = epub.layoutMargins(390, 37, 18, 1.8, false, { left: 47, right: 47 });
  assert.equal(h.start, 37 + 47);
  assert.ok(h.end >= 37 + 47);
});
test('P0-A load fallback only after timeout and not ready', () => {
  assert.equal(epub.shouldShowLoadFallback(4999, false), false);
  assert.equal(epub.shouldShowLoadFallback(5000, false), true);
  assert.equal(epub.shouldShowLoadFallback(99999, true), false);
});

// --- Build8 crash / overlap / cover / fixed-layout regressions ---
test('Build8 slider jump: NaN and out-of-range fractions never escape', () => {
  for (const f of [NaN, Infinity, -Infinity, -1, 2, undefined, null, 'x']) {
    const loc = epub.locateFraction([1000, 9000, 500], f);
    assert.ok(loc.chapterIndex >= 0 && loc.chapterIndex <= 2);
    assert.ok(loc.fractionInChapter >= 0 && loc.fractionInChapter <= 1);
    assert.ok(epub.sliderToFraction(f, true) >= 0);
    assert.ok(epub.sliderToFraction(f, false) <= 1);
  }
  assert.deepStrictEqual(epub.locateFraction([], 0.5),
    { chapterIndex: 0, fractionInChapter: 0 });
  const end = epub.locateFraction([1000, 9000], 1);
  assert.equal(end.chapterIndex, 1);
});
test('Build8 page message normalization clamps index/count', () => {
  assert.deepStrictEqual(epub.normalizePageMessage({ index: 99, count: 43 }),
    { index: 42, count: 43 });
  assert.deepStrictEqual(epub.normalizePageMessage({ index: -3, count: 10 }),
    { index: 0, count: 10 });
  assert.equal(epub.normalizePageMessage({ index: NaN, count: 10 }), null);
  assert.equal(epub.normalizePageMessage({ index: 0, count: 0 }), null);
  assert.equal(epub.normalizePageMessage(null), null);
});
test('Build8 footer/position survive null position and bad page counts', () => {
  const chapters = [{ id: 'c1', text: 'あ'.repeat(100) }];
  const f = epub.footerInfo(chapters, null, NaN, NaN);
  assert.equal(f.chapterLabel, 'この章 1/1画面');
  assert.equal(epub.positionToFraction(chapters, null), null);
  assert.equal(epub.positionToFraction([], epub.makePosition('b', 'c1', 0)), null);
  const pos = epub.fractionToPosition('b', chapters, 99, NaN);
  assert.equal(pos.spineId, 'c1'); assert.equal(pos.offset, 0);
  assert.equal(epub.fractionToPosition('b', [], 0, 0.5), null);
});
test('Build8 estimate/scrub display stay in range and consistent', () => {
  const est = epub.estimateBookPages([1000, 9000], 99, NaN, 9999);
  assert.ok(est.current >= 1 && est.current <= est.total);
  assert.deepStrictEqual(epub.estimateBookPages([], 0, 1, 0).total, 1);
  assert.deepStrictEqual(epub.scrubDisplay(75, 0.21),
    { page: 16, percent: 21, total: 75 });
  assert.deepStrictEqual(epub.scrubDisplay(75, NaN),
    { page: 1, percent: 0, total: 75 });
  assert.equal(epub.scrubDisplay(75, 2).page, 75);
});
test('Build8 cover detection: meta order, cover href fallback, svg guard', () => {
  const opf = `<package><metadata><dc:title>t</dc:title>
    <meta content="cov" name="cover"/></metadata><manifest>
    <item id="cov" href="img/front.png" media-type="image/png"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine><itemref idref="c1"/></spine></package>`;
  assert.equal(epub.parseOpf(opf, 'OEBPS/content.opf').cover, 'OEBPS/img/front.png');
  const opf2 = `<package><metadata><dc:title>t</dc:title></metadata><manifest>
    <item id="image1" href="images/cover.jpg" media-type="image/jpeg"/>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine><itemref idref="c1"/></spine></package>`;
  assert.equal(epub.parseOpf(opf2, 'content.opf').cover, 'images/cover.jpg');
  assert.equal(epub.isRenderableCover('cover.svg'), false);
  assert.equal(epub.isRenderableCover('cover.JPG'), true);
  assert.equal(epub.isRenderableCover(null), false);
});
test('Build8 fixed-layout page image extraction', () => {
  const svgPage = '<html><body><div><svg viewBox="0 0 100 140">' +
    '<image xlink:href="p1.jpg" width="100" height="140"/></svg></div></body></html>';
  assert.ok(epub.extractFixedPageImage(svgPage).startsWith('<svg'));
  assert.equal(epub.extractFixedPageImage('<body><img src="p2.png"/></body>'),
    '<img src="p2.png"/>');
  assert.equal(epub.extractFixedPageImage('<body><p>text only</p></body>'), null);
  assert.equal(epub.extractFixedPageImage(null), null);
});
test('Build8 inlineImages skips oversized images instead of bloating HTML', () => {
  const big = new Uint8Array(17 * 1024 * 1024);
  const files = { 'img/big.jpg': big, 'img/small.jpg': new Uint8Array([1, 2, 3]) };
  const out = epub.inlineImages(
    '<img src="img/big.jpg"/><img src="img/small.jpg"/>', 'ch.xhtml', files,
    () => 'QUJD');
  assert.ok(out.includes('src="img/big.jpg"'));
  assert.ok(out.includes('data:image/jpeg;base64,QUJD'));
});

test('Build13 jumpTarget: slider 32% and bad inputs stay finite/in-range', () => {
  // 139-screen book shape: chapter lengths summing so 32% lands mid-book.
  const lengths = [1000, 5000, 3000, 4000];
  const t = epub.jumpTarget(lengths, 0.32);
  assert.ok(Number.isInteger(t.chapterIndex));
  assert.ok(t.chapterIndex >= 0 && t.chapterIndex < lengths.length);
  assert.ok(Number.isFinite(t.fractionInChapter));
  assert.ok(t.fractionInChapter >= 0 && t.fractionInChapter <= 1);
  for (const bad of [NaN, Infinity, -Infinity, -1, 2, undefined, null, 'x']) {
    const r = epub.jumpTarget(lengths, bad);
    assert.ok(r.chapterIndex >= 0 && r.chapterIndex < lengths.length, String(bad));
    assert.ok(Number.isFinite(r.fractionInChapter), String(bad));
  }
  assert.deepEqual(epub.jumpTarget([], 0.32), { chapterIndex: 0, fractionInChapter: 0 });
  assert.deepEqual(epub.jumpTarget(null, NaN), { chapterIndex: 0, fractionInChapter: 0 });
  assert.equal(epub.jumpTarget(lengths, 1).chapterIndex, lengths.length - 1);
  assert.equal(epub.jumpTarget(lengths, 0).chapterIndex, 0);
});
test('Build13 pageIndexForFraction clamps NaN/huge counts', () => {
  assert.equal(epub.pageIndexForFraction(0.32, 139), 44); // 45th screen
  assert.equal(epub.pageIndexForFraction(NaN, 139), 0);
  assert.equal(epub.pageIndexForFraction(1, 139), 138);
  assert.equal(epub.pageIndexForFraction(-5, 139), 0);
  assert.equal(epub.pageIndexForFraction(0.5, NaN), 0);
  assert.equal(epub.pageIndexForFraction(0.5, 1e12) <= 99999, true);
});
test('Build13 readerClipInsets hides adjacent lines in side margins', () => {
  assert.deepEqual(epub.readerClipInsets(true, 37, 52),
    { top: 0, right: 37, bottom: 0, left: 52 });
  assert.deepEqual(epub.readerClipInsets(false, 37, 52),
    { top: 0, right: 52, bottom: 0, left: 37 });
  assert.deepEqual(epub.readerClipInsets(true, NaN, -3),
    { top: 0, right: 0, bottom: 0, left: 0 });
});
