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
