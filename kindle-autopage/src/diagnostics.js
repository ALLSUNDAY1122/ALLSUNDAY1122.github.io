// Kindle Cloud Reader 診断用JS注入（v5）
// 目的: ページ送りが効かない原因の切り分け。DOM構造とイベント種別のみ記録し、
// 書籍本文・書籍データの取得や保存はしない。URLはoriginのみ送る。
//
// - buildDiagnosticScript(): 全フレーム初期注入用。走査結果と、手動タップ等の
//   イベント記録を ReactNativeWebView.postMessage でアプリへ送る。
// - buildSingleMethodScript(method): 単独検証用。1方式だけ実行する。
//   'left-element' | 'arrow-left' | 'left-edge'
// - buildPingScript(requestId): JS疎通確認。JS_PINGをpostMessageで返す。
// - buildHitTestScript(requestId): 画面左右のelementsFromPoint上位8要素を返す。
// 成功判定は INJECT_REQUEST（RN側記録）／JS_EXECUTED／EVENT_DISPATCHED を分離する。
// - formatDiagnosticMessage(raw): postMessage文字列を1行ログに整形する。
// - appendLog(logs, line, cap): ログ配列へ追加し上限で古いものを落とす。

function buildDiagnosticScript() {
  return `
(function(){
  try {
    if (window.__kindleDiagInstalled) return true;
    window.__kindleDiagInstalled = true;

    function send(obj) {
      try {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(obj));
        }
      } catch (e) {}
    }
    function trunc(s, n) {
      s = s == null ? '' : String(s);
      return s.length > n ? s.slice(0, n) : s;
    }
    function describe(el) {
      if (!el || !el.tagName) return null;
      var r = null;
      try { r = el.getBoundingClientRect(); } catch (e) {}
      var cs = null;
      try { cs = window.getComputedStyle ? window.getComputedStyle(el) : null; } catch (e) {}
      return {
        tag: el.tagName,
        id: trunc(el.id, 80),
        cls: trunc(typeof el.className === 'string' ? el.className : '', 120),
        aria: trunc(el.getAttribute ? el.getAttribute('aria-label') : '', 80),
        rect: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null,
        style: cs ? {
          display: cs.display || '',
          visibility: cs.visibility || '',
          pointerEvents: cs.pointerEvents || '',
          zIndex: cs.zIndex || ''
        } : null
      };
    }
    function scan(reason) {
      var candidates = [];
      var seen = [];
      function add(el, via) {
        if (!el || seen.indexOf(el) >= 0) return;
        seen.push(el);
        var d = describe(el);
        if (d) { d.via = via; candidates.push(d); }
      }
      add(document.getElementById('kindleReader_pageTurnAreaLeft'), 'id-left');
      add(document.getElementById('kindleReader_pageTurnAreaRight'), 'id-right');
      var sels = ['[id*="pageTurn" i]', '[class*="pageTurn" i]',
                  '[aria-label*="Next" i]', '[aria-label*="Previous" i]',
                  '[aria-label*="次"]', '[aria-label*="前"]'];
      for (var i = 0; i < sels.length; i++) {
        try {
          var list = document.querySelectorAll(sels[i]);
          for (var j = 0; j < list.length && candidates.length < 20; j++) add(list[j], sels[i]);
        } catch (e) {}
      }
      var frames = [];
      try {
        var iframes = document.querySelectorAll('iframe');
        for (var k = 0; k < iframes.length && k < 10; k++) {
          var srcOrigin = '';
          try { srcOrigin = iframes[k].src ? new URL(iframes[k].src).origin : ''; } catch (e) {}
          frames.push({ id: trunc(iframes[k].id, 60), cls: trunc(iframes[k].className, 80), srcOrigin: srcOrigin });
        }
      } catch (e) {}
      send({
        type: 'diag-scan',
        reason: reason,
        origin: window.location ? window.location.origin : '',
        isMainFrame: window === window.top,
        readyState: document.readyState,
        iframeCount: document.querySelectorAll ? document.querySelectorAll('iframe').length : -1,
        iframes: frames,
        activeElement: describe(document.activeElement),
        candidates: candidates
      });
    }
    window.__kindleDiagScan = function(){ scan('manual'); };

    var EVENT_TYPES = ['touchstart','touchend','pointerdown','pointerup',
                       'mousedown','mouseup','click','keydown','keyup'];
    EVENT_TYPES.forEach(function(type){
      window.addEventListener(type, function(ev){
        var pathIds = [];
        try {
          var path = ev.composedPath ? ev.composedPath() : [];
          for (var i = 0; i < path.length && i < 6; i++) {
            if (path[i] && path[i].tagName) {
              pathIds.push(path[i].tagName + (path[i].id ? '#' + trunc(path[i].id, 60) : ''));
            }
          }
        } catch (e) {}
        send({
          type: 'diag-event',
          eventType: ev.type,
          isTrusted: !!ev.isTrusted,
          key: ev.key || '',
          code: ev.code || '',
          pointerType: ev.pointerType || '',
          x: typeof ev.clientX === 'number' ? Math.round(ev.clientX) : null,
          y: typeof ev.clientY === 'number' ? Math.round(ev.clientY) : null,
          isMainFrame: window === window.top,
          target: describe(ev.target),
          path: pathIds
        });
      }, { capture: true, passive: true });
    });

    scan('install');
    if (document.readyState !== 'complete') {
      window.addEventListener('load', function(){ scan('load'); });
    }
    setTimeout(function(){ scan('delayed-3s'); }, 3000);
  } catch (e) {
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify(
        { type: 'diag-error', message: String(e && e.message ? e.message : e) }));
    } catch (e2) {}
  }
  return true;
})();
true;
`;
}

function buildSingleMethodScript(method) {
  const bodies = {
    'left-element': `
      var el = document.getElementById('kindleReader_pageTurnAreaLeft');
      if (!el) return 'not-found';
      el.click();
      return 'clicked';`,
    'arrow-left': `
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      ['keydown','keyup'].forEach(function(type){
        var ev = new KeyboardEvent(type, {key:'ArrowLeft', code:'ArrowLeft', keyCode:37, which:37,
          bubbles:true, cancelable:true, composed:true});
        document.dispatchEvent(ev);
        if (document.body) document.body.dispatchEvent(ev);
      });
      return 'sent';`,
    'left-edge': `
      var x = Math.floor(window.innerWidth * 0.08);
      var y = Math.floor(window.innerHeight * 0.5);
      var target = document.elementFromPoint(x, y) || document.body;
      if (!target) return 'no-target';
      ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function(type){
        target.dispatchEvent(new MouseEvent(type, {clientX:x, clientY:y, bubbles:true, cancelable:true, composed:true}));
      });
      return 'sent:' + (target.tagName || '') + (target.id ? '#' + target.id : '');`,
  };
  const body = bodies[method] || bodies['left-element'];
  const label = bodies[method] ? method : 'left-element';
  return `
(function(){
${SEND_HELPER}
  __diagStage('JS_EXECUTED', ${JSON.stringify('single:' + label)}, '');
  var result;
  try { result = (function(){ ${body} })(); }
  catch (e) { result = 'error:' + (e && e.message ? e.message : String(e)); }
  __diagStage('EVENT_DISPATCHED', ${JSON.stringify('single:' + label)}, '');
  __diagSend({ type: 'diag-single', method: ${JSON.stringify(label)}, result: String(result) });
  return true;
})();
true;
`;
}

// 注入スクリプト共通の送信・段階記録ヘルパ（文字列として埋め込む）
const SEND_HELPER = `
    function __diagSend(obj) {
      try {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(obj));
        }
      } catch (e) {}
    }
    function __diagStage(stage, action, requestId) {
      __diagSend({ type: 'diag-stage', stage: stage, action: action,
        requestId: requestId || '', timestamp: Date.now(),
        isMainFrame: window === window.top });
    }
    function __diagTrunc(s, n) {
      s = s == null ? '' : String(s);
      return s.length > n ? s.slice(0, n) : s;
    }
    function __diagDescribe(el) {
      if (!el || !el.tagName) return null;
      var r = null;
      try { r = el.getBoundingClientRect(); } catch (e) {}
      var cs = null;
      try { cs = window.getComputedStyle ? window.getComputedStyle(el) : null; } catch (e) {}
      return {
        tag: el.tagName,
        id: __diagTrunc(el.id, 80),
        cls: __diagTrunc(typeof el.className === 'string' ? el.className : '', 120),
        aria: __diagTrunc(el.getAttribute ? el.getAttribute('aria-label') : '', 80),
        rect: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null,
        style: cs ? { display: cs.display || '', visibility: cs.visibility || '',
          pointerEvents: cs.pointerEvents || '', zIndex: cs.zIndex || '' } : null
      };
    }
`;

function buildPingScript(requestId) {
  const id = String(requestId || '');
  return `
(function(){
${SEND_HELPER}
  __diagStage('JS_EXECUTED', 'ping', ${JSON.stringify(id)});
  __diagSend({
    type: 'diag-ping',
    requestId: ${JSON.stringify(id)},
    timestamp: Date.now(),
    origin: window.location ? window.location.origin : '',
    readyState: document.readyState,
    isMainFrame: window === window.top,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight
  });
  return true;
})();
true;
`;
}

function buildHitTestScript(requestId) {
  const id = String(requestId || '');
  return `
(function(){
${SEND_HELPER}
  __diagStage('JS_EXECUTED', 'hittest', ${JSON.stringify(id)});
  var y = Math.floor(window.innerHeight * 0.5);
  var points = [
    { label: 'left-10px', x: 10 },
    { label: 'left-10pct', x: Math.floor(window.innerWidth * 0.10) },
    { label: 'right-90pct', x: Math.floor(window.innerWidth * 0.90) },
    { label: 'right-10px', x: window.innerWidth - 10 }
  ];
  var results = points.map(function(p){
    var els = [];
    try { els = document.elementsFromPoint(p.x, y) || []; } catch (e) {}
    var top = [];
    for (var i = 0; i < els.length && i < 8; i++) top.push(__diagDescribe(els[i]));
    return { label: p.label, x: p.x, y: y, elements: top };
  });
  __diagSend({
    type: 'diag-hittest',
    requestId: ${JSON.stringify(id)},
    timestamp: Date.now(),
    origin: window.location ? window.location.origin : '',
    isMainFrame: window === window.top,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    points: results
  });
  return true;
})();
true;
`;
}

function formatDiagnosticMessage(raw, receivedAt) {
  let obj;
  try { obj = JSON.parse(raw); } catch (e) { return 'raw: ' + String(raw).slice(0, 200); }
  if (!obj || typeof obj !== 'object') return 'raw: ' + String(raw).slice(0, 200);
  if (obj.type === 'diag-scan') {
    const cand = (obj.candidates || [])
      .map((c) => `${c.tag}${c.id ? '#' + c.id : ''}${c.aria ? '[' + c.aria + ']' : ''} via=${c.via} rect=${JSON.stringify(c.rect)}` +
        (c.style ? ` style=d:${c.style.display},v:${c.style.visibility},pe:${c.style.pointerEvents},z:${c.style.zIndex}` : ''))
      .join(' | ');
    return `[scan:${obj.reason}] main=${obj.isMainFrame} origin=${obj.origin} ready=${obj.readyState} iframes=${obj.iframeCount} active=${obj.activeElement ? obj.activeElement.tag + (obj.activeElement.id ? '#' + obj.activeElement.id : '') : '-'} candidates=${(obj.candidates || []).length}${cand ? ' :: ' + cand : ''}`;
  }
  if (obj.type === 'diag-event') {
    const t = obj.target || {};
    return `[event] ${obj.eventType} trusted=${obj.isTrusted} main=${obj.isMainFrame}` +
      `${obj.key ? ' key=' + obj.key : ''}${obj.pointerType ? ' pointer=' + obj.pointerType : ''}` +
      `${obj.x != null ? ' xy=' + obj.x + ',' + obj.y : ''}` +
      ` target=${t.tag || '-'}${t.id ? '#' + t.id : ''}${t.cls ? '.' + t.cls.split(' ')[0] : ''}` +
      `${obj.path && obj.path.length ? ' path=' + obj.path.join('>') : ''}`;
  }
  if (obj.type === 'diag-ping') {
    return `[JS_PING] id=${obj.requestId || '-'} jsTs=${obj.timestamp}` +
      `${receivedAt != null ? ' recvTs=' + receivedAt : ''}` +
      ` main=${obj.isMainFrame} origin=${obj.origin} ready=${obj.readyState}` +
      ` inner=${obj.innerWidth}x${obj.innerHeight}`;
  }
  if (obj.type === 'diag-hittest') {
    const pts = (obj.points || []).map((p) => {
      const els = (p.elements || [])
        .map((e) => `${e.tag}${e.id ? '#' + e.id : ''}${e.cls ? '.' + e.cls.split(' ')[0] : ''}` +
          `${e.aria ? '[' + e.aria + ']' : ''} rect=${JSON.stringify(e.rect)}` +
          (e.style ? ` pe=${e.style.pointerEvents} z=${e.style.zIndex}` : ''))
        .join(' > ');
      return `${p.label}@${p.x},${p.y}: ${els || '(none)'}`;
    }).join(' | ');
    return `[hittest] id=${obj.requestId || '-'} main=${obj.isMainFrame} origin=${obj.origin}` +
      ` inner=${obj.innerWidth}x${obj.innerHeight} :: ${pts}`;
  }
  if (obj.type === 'diag-stage') {
    return `[${obj.stage}] action=${obj.action}${obj.requestId ? ' id=' + obj.requestId : ''}` +
      ` main=${obj.isMainFrame} jsTs=${obj.timestamp}`;
  }
  if (obj.type === 'diag-single') return `[single] ${obj.method} -> ${obj.result}`;
  if (obj.type === 'diag-error') return `[diag-error] ${obj.message}`;
  return 'raw: ' + String(raw).slice(0, 200);
}

function appendLog(logs, line, cap) {
  const limit = cap || 50;
  const next = logs.concat([line]);
  return next.length > limit ? next.slice(next.length - limit) : next;
}

module.exports = {
  buildDiagnosticScript,
  buildSingleMethodScript,
  buildPingScript,
  buildHitTestScript,
  formatDiagnosticMessage,
  appendLog,
};
