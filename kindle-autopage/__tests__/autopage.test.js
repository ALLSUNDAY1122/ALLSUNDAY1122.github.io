const test = require('node:test');
const assert = require('node:assert');
const a = require('../src/autopage');
const { buildNextPageScript } = require('../src/nextPageScript');

test('間隔は5〜120秒にクランプされる', () => {
  assert.strictEqual(a.clampInterval(1), 5);
  assert.strictEqual(a.clampInterval(999), 120);
  assert.strictEqual(a.clampInterval(20.4), 20);
  assert.strictEqual(a.clampInterval(NaN), 20);
});
test('開始→tickで残り時間が減り、0でページ送り信号', () => {
  let s = a.start(a.createState(5));
  for (let i = 0; i < 4; i++) {
    const r = a.tick(s); s = r.state;
    assert.strictEqual(r.shouldTurnPage, false);
  }
  const r = a.tick(s);
  assert.strictEqual(r.shouldTurnPage, true);
  assert.strictEqual(r.state.remaining, 5);
});
test('停止中・一時停止中はtickしても進まない', () => {
  let s = a.createState(10);
  assert.strictEqual(a.tick(s).state.remaining, 10);
  s = a.pause(a.start(s));
  const r = a.tick(s);
  assert.strictEqual(r.shouldTurnPage, false);
  assert.strictEqual(r.state.remaining, 10);
});
test('バックグラウンドで一時停止、復帰で再開', () => {
  let s = a.start(a.createState(10));
  s = a.onAppStateChange(s, 'background');
  assert.strictEqual(s.status, 'paused');
  s = a.onAppStateChange(s, 'active');
  assert.strictEqual(s.status, 'running');
});
test('間隔変更で残り時間が間隔を超えない', () => {
  let s = a.start(a.createState(60));
  s = a.setIntervalSeconds(s, 10);
  assert.strictEqual(s.interval, 10);
  assert.ok(s.remaining <= 10);
});
test('次ページJSに3方式のフォールバックが含まれる', () => {
  const js = buildNextPageScript();
  assert.ok(js.includes('querySelector'));
  assert.ok(js.includes('ArrowRight'));
  assert.ok(js.includes('elementFromPoint'));
  assert.ok(js.trim().endsWith('true;'));
});
