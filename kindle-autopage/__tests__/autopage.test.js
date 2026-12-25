const test = require('node:test');
const assert = require('node:assert');
const a = require('../src/autopage');
const { buildNextPageScript, normalizeDirection } = require('../src/nextPageScript');

test('間隔は0.5〜120秒にクランプされる', () => {
  assert.strictEqual(a.clampInterval(0.1), 0.5);
  assert.strictEqual(a.clampInterval(1.3), 1.5);
  assert.strictEqual(a.clampInterval(999), 120);
  assert.strictEqual(a.clampInterval(20.4), 20.5);
  assert.strictEqual(a.clampInterval(NaN), 20);
});
test('開始→tickで残り時間が減り、0でページ送り信号', () => {
  let s = a.start(a.createState(5));
  for (let i = 0; i < 9; i++) {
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
  const js = buildNextPageScript('right');
  assert.ok(js.includes('querySelector'));
  assert.ok(js.includes('ArrowRight'));
  assert.ok(js.includes('elementFromPoint'));
  assert.ok(js.trim().endsWith('true;'));
});
test('初期値は左送り（日本語縦書き）で左エリア・ArrowLeft・左端座標', () => {
  const js = buildNextPageScript();
  assert.ok(js.includes('#kindleReader_pageTurnAreaLeft'));
  assert.ok(js.includes('ArrowLeft'));
  assert.ok(!js.includes('ArrowRight'));
  assert.ok(!js.includes('pageTurnAreaRight'));
  assert.ok(js.includes('edgeRatio = 0.08'));
});
test('右送りは右エリア・ArrowRight・右端座標', () => {
  const js = buildNextPageScript('right');
  assert.ok(js.includes('#kindleReader_pageTurnAreaRight'));
  assert.ok(js.includes('ArrowRight'));
  assert.ok(!js.includes('ArrowLeft'));
  assert.ok(js.includes('edgeRatio = 0.92'));
});
test('pointer/touch/mouseイベント一式を送る', () => {
  const js = buildNextPageScript('left');
  for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click', 'keydown', 'keyup']) {
    assert.ok(js.includes(type), type);
  }
});
test('不正な方向は左送りに倒れる', () => {
  assert.strictEqual(normalizeDirection('left'), 'left');
  assert.strictEqual(normalizeDirection('right'), 'right');
  assert.strictEqual(normalizeDirection(undefined), 'left');
  assert.strictEqual(normalizeDirection('up'), 'left');
});

const {
  buildDiagnosticScript,
  buildSingleMethodScript,
  buildPingScript,
  buildHitTestScript,
  formatDiagnosticMessage,
  appendLog,
} = require('../src/diagnostics');

test('診断スクリプトは走査とイベント記録をpostMessageで送る', () => {
  const js = buildDiagnosticScript();
  for (const s of ['kindleReader_pageTurnAreaLeft', 'kindleReader_pageTurnAreaRight',
    'pageTurn', 'aria-label', 'iframe', 'activeElement', 'isMainFrame', 'origin',
    'postMessage', 'diag-scan', 'diag-event', 'isTrusted', 'capture: true']) {
    assert.ok(js.includes(s), s);
  }
  for (const type of ['touchstart', 'touchend', 'pointerdown', 'pointerup',
    'mousedown', 'mouseup', 'click', 'keydown', 'keyup']) {
    assert.ok(js.includes(type), type);
  }
  assert.ok(js.trim().endsWith('true;'));
  // 書籍本文らしき取得をしない
  assert.ok(!js.includes('innerText'));
  assert.ok(!js.includes('textContent'));
});
test('診断スクリプトと単独検証スクリプトの構文が正しい', () => {
  new Function(buildDiagnosticScript());
  for (const m of ['left-element', 'arrow-left', 'left-edge']) {
    new Function(buildSingleMethodScript(m));
  }
});
test('単独検証は1方式だけを含む', () => {
  const el = buildSingleMethodScript('left-element');
  assert.ok(el.includes('kindleReader_pageTurnAreaLeft'));
  assert.ok(!el.includes('ArrowLeft'));
  assert.ok(!el.includes('elementFromPoint'));
  const key = buildSingleMethodScript('arrow-left');
  assert.ok(key.includes('ArrowLeft'));
  assert.ok(!key.includes('pageTurnArea'));
  assert.ok(!key.includes('elementFromPoint'));
  const edge = buildSingleMethodScript('left-edge');
  assert.ok(edge.includes('elementFromPoint'));
  assert.ok(!edge.includes('ArrowLeft'));
  assert.ok(!edge.includes('pageTurnArea'));
});
test('診断メッセージ整形とログ上限', () => {
  const scan = formatDiagnosticMessage(JSON.stringify({
    type: 'diag-scan', reason: 'install', isMainFrame: true,
    origin: 'https://read.amazon.co.jp', readyState: 'complete', iframeCount: 2,
    activeElement: { tag: 'BODY', id: '' },
    candidates: [{ tag: 'DIV', id: 'kindleReader_pageTurnAreaLeft', aria: '', via: 'id-left', rect: [0, 0, 40, 800] }],
  }));
  assert.ok(scan.includes('[scan:install]'));
  assert.ok(scan.includes('kindleReader_pageTurnAreaLeft'));
  const ev = formatDiagnosticMessage(JSON.stringify({
    type: 'diag-event', eventType: 'touchstart', isTrusted: true, isMainFrame: false,
    x: 30, y: 400, target: { tag: 'DIV', id: 'x', cls: 'a b' }, path: ['DIV#x', 'BODY'],
  }));
  assert.ok(ev.includes('touchstart'));
  assert.ok(ev.includes('trusted=true'));
  assert.ok(formatDiagnosticMessage('not json').startsWith('raw:'));
  let logs = [];
  for (let i = 0; i < 60; i++) logs = appendLog(logs, 'line' + i, 50);
  assert.strictEqual(logs.length, 50);
  assert.strictEqual(logs[0], 'line10');
});

test('v5: 走査は候補要素のrectと表示状態を取得する', () => {
  const js = buildDiagnosticScript();
  for (const s of ['getBoundingClientRect', 'getComputedStyle', 'display',
    'visibility', 'pointerEvents', 'zIndex']) {
    assert.ok(js.includes(s), s);
  }
  const scan = formatDiagnosticMessage(JSON.stringify({
    type: 'diag-scan', reason: 'manual', isMainFrame: true,
    origin: 'https://read.amazon.co.jp', readyState: 'complete', iframeCount: 0,
    activeElement: { tag: 'BODY', id: '' },
    candidates: [{ tag: 'DIV', id: 'kindleReader_pageTurnAreaLeft', aria: '', via: 'id-left',
      rect: [0, 0, 40, 800],
      style: { display: 'block', visibility: 'visible', pointerEvents: 'auto', zIndex: '10' } }],
  }));
  assert.ok(scan.includes('rect=[0,0,40,800]'));
  assert.ok(scan.includes('style=d:block,v:visible,pe:auto,z:10'));
});
test('v5: JS疎通PINGは必要項目を返し、受信時刻付きで整形される', () => {
  const js = buildPingScript('ping-1');
  new Function(js);
  for (const s of ['diag-ping', 'ping-1', 'timestamp', 'origin', 'readyState',
    'isMainFrame', 'innerWidth', 'innerHeight', 'postMessage', 'JS_EXECUTED']) {
    assert.ok(js.includes(s), s);
  }
  assert.ok(!js.includes('innerText'));
  assert.ok(!js.includes('document.cookie'));
  const line = formatDiagnosticMessage(JSON.stringify({
    type: 'diag-ping', requestId: 'ping-1', timestamp: 1000, isMainFrame: true,
    origin: 'https://read.amazon.co.jp', readyState: 'complete',
    innerWidth: 390, innerHeight: 700,
  }), 1050);
  assert.ok(line.includes('[JS_PING]'));
  assert.ok(line.includes('id=ping-1'));
  assert.ok(line.includes('jsTs=1000'));
  assert.ok(line.includes('recvTs=1050'));
  assert.ok(line.includes('inner=390x700'));
});
test('v5: ヒットテストは左右4点のelementsFromPoint上位8要素を返す', () => {
  const js = buildHitTestScript('hittest-1');
  new Function(js);
  for (const s of ['diag-hittest', 'elementsFromPoint', 'left-10px', 'left-10pct',
    'right-90pct', 'right-10px', '0.10', '0.90', 'innerWidth - 10', 'i < 8',
    'JS_EXECUTED']) {
    assert.ok(js.includes(s), s);
  }
  assert.ok(!js.includes('textContent'));
  const line = formatDiagnosticMessage(JSON.stringify({
    type: 'diag-hittest', requestId: 'hittest-1', isMainFrame: true,
    origin: 'https://read.amazon.co.jp', innerWidth: 400, innerHeight: 800,
    points: [{ label: 'left-10px', x: 10, y: 400, elements: [
      { tag: 'DIV', id: 'kindleReader_pageTurnAreaLeft', cls: 'a', aria: '',
        rect: [0, 0, 40, 800],
        style: { display: 'block', visibility: 'visible', pointerEvents: 'auto', zIndex: '5' } },
      { tag: 'BODY', id: '', cls: '', aria: '', rect: [0, 0, 400, 800], style: null },
    ] }],
  }));
  assert.ok(line.includes('[hittest]'));
  assert.ok(line.includes('left-10px@10,400'));
  assert.ok(line.includes('kindleReader_pageTurnAreaLeft'));
  assert.ok(line.includes('pe=auto'));
});
test('v5: 成功判定の段階が分離して記録される', () => {
  const single = buildSingleMethodScript('left-element');
  assert.ok(single.includes('JS_EXECUTED'));
  assert.ok(single.includes('EVENT_DISPATCHED'));
  assert.ok(single.indexOf('JS_EXECUTED') < single.indexOf('EVENT_DISPATCHED'));
  const stage = formatDiagnosticMessage(JSON.stringify({
    type: 'diag-stage', stage: 'EVENT_DISPATCHED', action: 'single:left-element',
    requestId: '', timestamp: 2000, isMainFrame: true,
  }));
  assert.ok(stage.includes('[EVENT_DISPATCHED]'));
  assert.ok(stage.includes('action=single:left-element'));
  // INJECT_REQUESTはRN側（App.js）で記録する
  const app = require('fs').readFileSync(__dirname + '/../App.js', 'utf8');
  assert.ok(app.includes('INJECT_REQUEST'));
  assert.ok(app.includes('reqTs='));
  assert.ok(app.includes('JS疎通'));
  assert.ok(app.includes('ヒットテスト'));
  // 全ログをテキスト選択可能に表示する（最新12件への切り捨てをしない）
  assert.ok(app.includes('selectable'));
  assert.ok(app.includes("logs.join('\\n')"));
  assert.ok(!app.includes('slice(-12)'));
});
