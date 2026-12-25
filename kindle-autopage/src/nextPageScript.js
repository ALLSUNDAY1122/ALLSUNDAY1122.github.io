// Kindle Cloud Reader 次ページ操作のJS注入（複数方式フォールバック）
// 順序: 1) 要素探索（次へボタン系） 2) キーイベント ArrowRight / PageDown / Space
//       3) 右端クリック座標（タップ相当）
// 書籍データの取得・保存はしない。操作イベント送信のみ。
function buildNextPageScript() {
  return `
(function(){
  try {
    // 1) 要素探索
    var selectors = [
      '[aria-label*="Next" i]', '[aria-label*="次" ]',
      'button[class*="next" i]', '[class*="page-turn" i][class*="right" i]',
      '#kindleReader_pageTurnAreaRight', '.pageTurnAreaRight'
    ];
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el) { el.click(); return 'element:' + selectors[i]; }
    }
    // 2) キーイベント
    var keys = ['ArrowRight', 'PageDown', ' '];
    for (var j = 0; j < keys.length; j++) {
      var ev = new KeyboardEvent('keydown', {key: keys[j], code: keys[j] === ' ' ? 'Space' : keys[j], bubbles: true});
      document.dispatchEvent(ev);
      if (document.body) document.body.dispatchEvent(ev);
    }
    // 3) 右端クリック座標
    var x = Math.floor(window.innerWidth * 0.92);
    var y = Math.floor(window.innerHeight * 0.5);
    var target = document.elementFromPoint(x, y) || document.body;
    ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function(type){
      target.dispatchEvent(new MouseEvent(type, {clientX: x, clientY: y, bubbles: true}));
    });
    return 'fallback:key+click';
  } catch (e) {
    return 'error:' + (e && e.message ? e.message : String(e));
  }
})();
true;
`;
}
module.exports = { buildNextPageScript };
