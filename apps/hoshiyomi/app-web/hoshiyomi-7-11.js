// 星詠み7-11 本体HTML注入用JS（単一HTMLの</body>直前に挿入）
(function(){
"use strict";
var WORRIES=[["work","仕事","仕事のことが、頭の片隅にずっとありますね。"],["love","恋愛","恋愛のことで、心が少し揺れていますね。"],["money","お金","お金のことが、気になっていますね。"],["people","人間関係","人との距離感に、悩んでいますね。"],["vague","なんとなく不安","はっきりしない不安が、ありますね。"]];
var THEMES=["性格","仕事運","財運のきっかけ","結婚運","目上運（上司との付き合い方）","人生（若年・中年・晩年）"];
var PARTNERS=["恋人","配偶者","上司","同僚","親","子ども"];
function season(y,m,seed){return Math.abs((y*12+m)*7+seed*13)%3===0?"整える月":"進める月";}
function el(tag,text){var e=document.createElement(tag);e.textContent=text;return e;}
function render(){
 if(document.getElementById("hy-7-11"))return;
 var box=document.createElement("section");box.id="hy-7-11";box.style.cssText="padding:20px;color:#fff;font-family:sans-serif";
 box.appendChild(el("h2","今いちばん気になっていることは？"));
 var out=el("p","");
 WORRIES.forEach(function(w){var b=el("button",w[1]);b.style.cssText="margin:4px;padding:10px 14px;border-radius:12px";b.onclick=function(){out.textContent=w[2]+" 周りに合わせるのが上手な一方で、本音は後回しにしがちです。月子より：今日は一つだけ、自分の本音を先に置いてみてください。";try{localStorage.setItem("hy-worry",w[0]);}catch(e){}};box.appendChild(b);});
 var skip=el("button","選ばずに進む");skip.onclick=function(){out.textContent="今日の星を見ていきましょう。";};box.appendChild(skip);box.appendChild(out);
 box.appendChild(el("h3","テーマ別鑑定"));THEMES.forEach(function(t){box.appendChild(el("div",t+"（プレミアム）"));});
 var now=new Date();box.appendChild(el("h3","今月は"+season(now.getFullYear(),now.getMonth()+1,1)));
 box.appendChild(el("h3","中心の星（あなたの核）"));box.appendChild(el("p","周囲の星は補助として読みます。"));
 box.appendChild(el("h3","相性の相手"));PARTNERS.forEach(function(p){var b=el("button",p);b.style.cssText="margin:4px;padding:8px 12px;border-radius:12px";box.appendChild(b);});
 box.appendChild(el("h3","先月の鑑定を振り返って"));box.appendChild(el("p","思い当たることはありましたか？"));
 document.body.appendChild(box);
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",render);else render();
window.__hy711={worries:WORRIES,themes:THEMES,partners:PARTNERS,season:season};
})();
