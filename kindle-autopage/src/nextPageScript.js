// Kindle Cloud Reader 次ページ操作のJS注入（複数方式フォールバック）
// direction: 'left' = 左送り（日本語縦書きの次ページ、初期値）
//            'right' = 右送り（横書きの次ページ）
// 順序: 1) ページ送りエリア要素へ pointer/touch/mouse 一式
//       2) キーイベント（左: ArrowLeft / 右: ArrowRight、共通 PageDown / Space）
//       3) 画面端座標（左: 幅8% / 右: 幅92%）へ pointer/touch/mouse 一式
// 書籍データの取得・保存はしない。操作イベント送信のみ。
function normalizeDirection(direction) {
  return direction === 'right' ? 'right' : 'left';
}

function buildNextPageScript(direction) {
  const dir = normalizeDirection(direction);
  const isLeft = dir === 'left';
  const selectors = isLeft
    ? [
        '#kindleReader_pageTurnAreaLeft',
        '.pageTurnAreaLeft',
        '[class*="page-turn" i][class*="left" i]',
        '[class*="pageTurn" i][class*="Left" i]',
        '[aria-label*="次"]',
      ]
    : [
        '#kindleReader_pageTurnAreaRight',
        '.pageTurnAreaRight',
        '[class*="page-turn" i][class*="right" i]',
        '[class*="pageTurn" i][class*="Right" i]',
        '[aria-label*="Next" i]',
        '[aria-label*="次"]',
        'button[class*="next" i]',
      ];
  const arrowKey = isLeft ? 'ArrowLeft' : 'ArrowRight';
  const edgeRatio = isLeft ? 0.08 : 0.92;

  return `
(function(){
  try {
    var selectors = ${JSON.stringify(selectors)};
    var arrowKey = ${JSON.stringify(arrowKey)};
    var edgeRatio = ${edgeRatio};

    function isVisible(el) {
      if (!el) return false;
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (r && (r.width <= 0 || r.height <= 0)) return false;
      var style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      return true;
    }

    function makeTouch(target, x, y, id) {
      try {
        return new Touch({identifier: id, target: target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y});
      } catch (e) {
        return {identifier: id, target: target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y};
      }
    }

    // pointer / touch / mouse を一式送る。Cloud Reader側がどのイベントで
    // ページ送りを受けるか実機未確定のため、取りこぼしを減らす。
    function dispatchTap(target, x, y) {
      var common = {bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 1};
      function firePointer(type, buttons) {
        var init = Object.assign({}, common, {pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: buttons});
        var ev;
        try { ev = new PointerEvent(type, init); }
        catch (e) { ev = new MouseEvent(type, init); }
        target.dispatchEvent(ev);
      }
      function fireMouse(type, buttons) {
        target.dispatchEvent(new MouseEvent(type, Object.assign({}, common, {buttons: buttons})));
      }
      function fireTouch(type, active) {
        var touch = makeTouch(target, x, y, 1);
        var init = {bubbles: true, cancelable: true, composed: true,
          touches: active ? [touch] : [], targetTouches: active ? [touch] : [], changedTouches: [touch]};
        var ev;
        try { ev = new TouchEvent(type, init); }
        catch (e) {
          ev = new Event(type, {bubbles: true, cancelable: true, composed: true});
          ev.touches = init.touches; ev.targetTouches = init.targetTouches; ev.changedTouches = init.changedTouches;
        }
        target.dispatchEvent(ev);
      }
      firePointer('pointerdown', 1);
      fireTouch('touchstart', true);
      fireMouse('mousedown', 1);
      firePointer('pointerup', 0);
      fireTouch('touchend', false);
      fireMouse('mouseup', 0);
      fireMouse('click', 0);
    }

    // 1) ページ送りエリア要素
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el && isVisible(el)) {
        var rect = el.getBoundingClientRect();
        var ex = Math.floor(rect.left + rect.width / 2);
        var ey = Math.floor(rect.top + rect.height / 2);
        dispatchTap(el, ex, ey);
        return 'element:' + selectors[i];
      }
    }

    // 2) キーイベント（keydown + keyup）
    var keys = [arrowKey, 'PageDown', ' '];
    for (var j = 0; j < keys.length; j++) {
      var code = keys[j] === ' ' ? 'Space' : keys[j];
      ['keydown', 'keyup'].forEach(function(type){
        var ev = new KeyboardEvent(type, {key: keys[j], code: code, bubbles: true, cancelable: true, composed: true});
        document.dispatchEvent(ev);
        if (document.body) document.body.dispatchEvent(ev);
        if (document.activeElement) document.activeElement.dispatchEvent(ev);
      });
    }

    // 3) 画面端座標
    var x = Math.floor(window.innerWidth * edgeRatio);
    var y = Math.floor(window.innerHeight * 0.5);
    var target = document.elementFromPoint(x, y) || document.body;
    if (target) dispatchTap(target, x, y);
    return 'fallback:key+tap';
  } catch (e) {
    return 'error:' + (e && e.message ? e.message : String(e));
  }
})();
true;
`;
}
module.exports = { buildNextPageScript, normalizeDirection };
