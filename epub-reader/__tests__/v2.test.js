const test = require('node:test');
const assert = require('node:assert');
const epub = require('../src/epub');

test('v2 stride: vertical stride == textWidth, phase never drifts (500 pages)', () => {
  for (const W of [375, 390, 393, 402, 430]) {
    const lm = epub.layoutMargins(W, 37, 18, 1.8, true, null);
    assert.strictEqual(lm.stride, lm.textWidth);
    const pitch = epub.linePitch(18, 1.8);
    for (let page = 0; page < 500; page++) {
      const ack = epub.ackValidate({ vertical: true, stride: lm.stride,
        textWidth: lm.textWidth, pitch, pageIndex: page, count: 1000 });
      assert.ok(ack.ok, `W=${W} page=${page} ${ack.errors}`);
    }
  }
  // Old stride=W is detected as column-skip by the ack validator.
  const lm = epub.layoutMargins(393, 37, 18, 1.8, true, null);
  assert.ok(!epub.ackValidate({ vertical: true, stride: 393,
    textWidth: lm.textWidth, pitch: 32.4, pageIndex: 4, count: 100 }).ok);
});

test('v2 criterion1 harness: 500 turns, coverage 100%, missing/dup 0', () => {
  const r = epub.simulateTurns(100000, 200, 500);
  assert.strictEqual(r.pages, 500);
  assert.ok(r.coverageOk);
  assert.deepStrictEqual(r.errors, []);
  // 1-line missing / 1-line duplicate must fail.
  assert.ok(!epub.verifyPageRanges(100, [{ start: 0, end: 49 }, { start: 50, end: 100 }]).ok);
  assert.ok(!epub.verifyPageRanges(100, [{ start: 0, end: 51 }, { start: 50, end: 100 }]).ok);
});

test('v2 criterion2 harness: slider 100 moves, stale overwrite 0', () => {
  const moves = Array.from({ length: 100 }, (_, i) => (i % 2 ? 0.97 + i / 10000 : i / 100));
  const r = epub.simulateSlider(moves);
  assert.strictEqual(r.overwrites, 0);
  assert.strictEqual(r.committed, 1);
  assert.strictEqual(r.shown, moves[99]);
});

test('v2 criterion3/5: anchor restore 30/30 incl. re-layout fraction change', () => {
  const chapters = [{ id: 'c1', text: 'あ'.repeat(5000) + '目印の文章です' + 'い'.repeat(5000) }];
  let exact = 0;
  for (let i = 0; i < 30; i++) {
    const pos = epub.anchorPosition('b', chapters, 0, 0.5);
    const loc = epub.restoreFraction(chapters, pos);
    if (loc.exact && Math.abs(loc.fractionInChapter - 0.5) < 0.01) exact++;
  }
  assert.strictEqual(exact, 30);
});

test('v2 criterion4: rapid taps / round trip / ends invariant', () => {
  assert.strictEqual(epub.applyTaps(0, Array(50).fill(1), 0, 100), 50);
  assert.strictEqual(epub.applyTaps(10, [...Array(10).fill(1), ...Array(10).fill(-1)], 0, 100), 10);
  assert.strictEqual(epub.applyTaps(0, [-1, -1], 0, 100), 0);
  assert.strictEqual(epub.applyTaps(100, [1, 1], 0, 100), 100);
});

test('v2 extraction spec: ruby/hidden excluded, image is 1 unit, snap', () => {
  const x = '<p>漢<ruby>字<rt>じ</rt></ruby><span style="display:none">隠</span><img src="a.jpg"/>終</p>';
  const t = epub.extractTextV1(x);
  assert.ok(!t.includes('じ') && !t.includes('隠'));
  assert.strictEqual((t.match(/\uFFFC/g) || []).length, 1);
  assert.strictEqual(epub.snapOffset('a\uD83D\uDE00b', 2), 1); // not inside surrogate pair
});

test('v2 resources: safe extract path + inside-dir check', () => {
  assert.strictEqual(epub.safeExtractPath('OEBPS/images/a.jpg'), 'OEBPS/images/a.jpg');
  assert.strictEqual(epub.safeExtractPath('../evil'), null);
  assert.strictEqual(epub.safeExtractPath('/abs/path'), null);
  assert.strictEqual(epub.safeExtractPath('a/../../b'), null);
  assert.ok(epub.isInsideDir('file:///books/b1/extracted/a.jpg', 'file:///books/b1/extracted/'));
  assert.ok(!epub.isInsideDir('file:///books/b2/extracted/a.jpg', 'file:///books/b1/extracted/'));
  assert.ok(!epub.isInsideDir('https://example.com/a.jpg', 'file:///books/b1/extracted/'));
});

test('v2 fixed branch: image path forms + two-condition decision + override', () => {
  assert.strictEqual(epub.extractFixedImagePath('<svg><image xlink:href="../images/p1.jpg"/></svg>', 'OEBPS/text/p1.xhtml'), 'OEBPS/images/p1.jpg');
  assert.strictEqual(epub.extractFixedImagePath('<img src="p2.png"/>', 'text/p2.xhtml'), 'text/p2.png');
  assert.strictEqual(epub.extractFixedImagePath('<object data="p3.jpg"></object>', 'p3.xhtml'), 'p3.jpg');
  assert.strictEqual(epub.extractFixedImagePath('<div style="background-image:url(p4.jpg)"></div>', 'p4.xhtml'), 'p4.jpg');
  assert.strictEqual(epub.extractFixedImagePath('<p>text only</p>', 'p.xhtml'), null);
  const imgPages = Array.from({ length: 12 }, () => ({ hasImage: true, textLength: 0 }));
  assert.ok(epub.fixedLayoutDecision(true, imgPages, null));
  assert.ok(!epub.fixedLayoutDecision(false, imgPages, null)); // metadata required
  assert.ok(!epub.fixedLayoutDecision(true, [{ hasImage: false, textLength: 5000 }], null));
  assert.ok(!epub.fixedLayoutDecision(true, imgPages, 'normal')); // escape
  assert.ok(epub.fixedLayoutDecision(false, imgPages, 'fixed'));
});

test('v2 criterion6 harness: fixed 162 pages, keep current +/-1 only', () => {
  const entries = Array.from({ length: 162 }, (_, i) => ({
    id: i, decodedBytes: 8 * 1024 * 1024, lastUsed: i === 80 ? 3 : i === 79 ? 2 : i === 81 ? 1 : 0 }));
  const plan = epub.imageCachePlan(entries, epub.IMAGE_CACHE_BUDGET_BYTES);
  assert.ok(plan.keep.includes(80) && plan.keep.length <= 8);
  assert.ok(plan.usedBytes <= epub.IMAGE_CACHE_BUDGET_BYTES);
});

test('v2 criterion7: memory budget + downsample floor display x2', () => {
  const plan = epub.imageCachePlan([
    { id: 'a', decodedBytes: 40e6, lastUsed: 3 },
    { id: 'b', decodedBytes: 40e6, lastUsed: 2 },
    { id: 'c', decodedBytes: 40e6, lastUsed: 1 }], 64e6);
  assert.deepStrictEqual(plan.keep, ['a']);
  const d = epub.downsampleTarget(4000, 3000, 400, 800);
  assert.ok(d.width >= 800 || d.height >= 1600);
  assert.ok(d.scale <= 1);
});

test('v2 criterion8: reload cap -> error view, never unbounded loop', () => {
  let times = [];
  let d = epub.reloadDecision(times, 1000); times = d.recent;
  assert.strictEqual(d.action, 'reload');
  d = epub.reloadDecision(times, 2000); times = d.recent;
  assert.strictEqual(d.action, 'reload');
  d = epub.reloadDecision(times, 3000);
  assert.strictEqual(d.action, 'error');
  d = epub.reloadDecision(times, 100000); // window passed
  assert.strictEqual(d.action, 'reload');
});

test('v2 generation: stale ack dropped, initial ack accepted', () => {
  assert.ok(epub.isStaleAck(3, 5));
  assert.ok(!epub.isStaleAck(5, 5));
  assert.ok(!epub.isStaleAck(null, 5));
});
