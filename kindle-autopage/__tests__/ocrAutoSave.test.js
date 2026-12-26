const test = require('node:test');
const assert = require('node:assert');
const o = require('../src/ocrAutoSave');

test('撮影待ち時間は0〜5秒、0.5秒刻みにクランプされる', () => {
  assert.strictEqual(o.clampDelaySeconds(1), 1);
  assert.strictEqual(o.clampDelaySeconds(0.3), 0.5);
  assert.strictEqual(o.clampDelaySeconds(-1), 0);
  assert.strictEqual(o.clampDelaySeconds(99), 5);
  assert.strictEqual(o.clampDelaySeconds(NaN), 1);
});

test('空テキストは保存しない', () => {
  assert.deepStrictEqual(o.shouldSave('', '前のページ'), { save: false, reason: 'empty' });
  assert.deepStrictEqual(o.shouldSave('  \n ', null), { save: false, reason: 'empty' });
});

test('完全一致（改行位置の違いのみ）は重複として保存しない', () => {
  const a = '吾輩は猫である。\n名前はまだ無い。';
  const b = '吾輩は猫である。名前はまだ無い。';
  assert.strictEqual(o.hashText(a), o.hashText(b));
  assert.deepStrictEqual(o.shouldSave(b, a), { save: false, reason: 'duplicate' });
});

test('数文字の誤認識違いは類似として重複扱いする', () => {
  const a = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。';
  const b = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶してゐる。';
  assert.ok(o.similarity(a, b) >= o.DUPLICATE_SIMILARITY_THRESHOLD);
  assert.deepStrictEqual(o.shouldSave(b, a), { save: false, reason: 'duplicate' });
});

test('別ページのテキストは保存する', () => {
  const a = '吾輩は猫である。名前はまだ無い。';
  const b = '坊ちゃんは親譲りの無鉄砲で小供の時から損ばかりしている。';
  assert.ok(o.similarity(a, b) < o.DUPLICATE_SIMILARITY_THRESHOLD);
  assert.deepStrictEqual(o.shouldSave(b, a), { save: true, reason: 'new' });
  assert.deepStrictEqual(o.shouldSave(b, null), { save: true, reason: 'new' });
});

test('保存形式にページ区切りと撮影時刻が入る', () => {
  const entry = o.formatEntry(3, '2026-12-26T13:40:00.000Z', ' 本文です。\n');
  assert.strictEqual(entry, '--- OCR 3 2026-12-26T13:40:00.000Z ---\n本文です。\n');
});
