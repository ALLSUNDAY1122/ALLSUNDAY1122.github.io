// EPUB offline reader (Kindle-equivalent reading features, no network).
// EPUB-FIX-20261228-05: fixed safe margins, line-aligned pagination,
// Kindle-style operation mode, permanent footer, settings/TOC/search sheets.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, FlatList, Modal, TextInput, Image,
  StyleSheet, Alert, ScrollView, Linking, StatusBar, useWindowDimensions, AppState, SafeAreaView, AccessibilityInfo,
} from 'react-native';
import { WebView } from 'react-native-webview';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { unzipSync, strFromU8 } from 'fflate';
import Slider from '@react-native-community/slider';
import epub from './src/epub';

let EpubDict = null;
try { EpubDict = require('./modules/epub-dict'); } catch (e) { EpubDict = null; }

const BOOKS_DIR = FileSystem.documentDirectory + 'books/';
const STORE_KEY = 'epub-reader-store-v1';
const M = epub.READER_MARGINS; // top 90 / bottom 92 / side 37 (fixed)
const BACKGROUNDS = [
  { name: '白', bg: '#ffffff', fg: '#1a1a1a' },
  { name: 'セピア', bg: '#f4ecd8', fg: '#3b2f1e' },
  { name: '黒', bg: '#000000', fg: '#e8e8e8' },
];
const FONTS = [
  { name: '明朝', css: '"Hiragino Mincho ProN", "YuMincho", serif' },
  { name: 'ゴシック', css: '"Hiragino Sans", "YuGothic", sans-serif' },
];
const DEFAULT_SETTINGS = { fontSize: 18, lineHeight: 1.8, margin: M.side, bgIndex: 0, fontIndex: 0, autoSeconds: 0, brightness: 1 };

function base64ToBytes(b64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const len = Math.floor(clean.length * 3 / 4);
  const bytes = new Uint8Array(len);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = lookup[clean.charCodeAt(i)], b = lookup[clean.charCodeAt(i + 1)];
    const c = lookup[clean.charCodeAt(i + 2)], d = lookup[clean.charCodeAt(i + 3)];
    if (p < len) bytes[p++] = (a << 2) | (b >> 4);
    if (p < len) bytes[p++] = ((b & 15) << 4) | (c >> 2);
    if (p < len) bytes[p++] = ((c & 3) << 6) | d;
  }
  return bytes;
}
function bytesToBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] || 0, c = bytes[i + 2] || 0;
    out += chars[a >> 2] + chars[((a & 3) << 4) | (b >> 4)] +
      (i + 1 < bytes.length ? chars[((b & 15) << 4) | (c >> 2)] : '=') +
      (i + 2 < bytes.length ? chars[c & 63] : '=');
  }
  return out;
}
async function loadStore() {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* fall through */ }
  return { books: [], settings: DEFAULT_SETTINGS, positions: {}, bookmarks: {}, highlights: {} };
}

export default function App() {
  const { width: W, height: H } = useWindowDimensions();
  const [store, setStore] = useState(null);
  const [book, setBook] = useState(null);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [page, setPage] = useState({ index: 0, count: 1 });
  const [mode, setMode] = useState(false); // Kindle-style operation mode
  const [panel, setPanel] = useState(null); // toc|settings|marks|search|selection|pages|other
  const [settingsTab, setSettingsTab] = useState('フォント');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selection, setSelection] = useState('');
  const [imageUri, setImageUri] = useState(null);
  const [returnPos, setReturnPos] = useState(null); // {chapterIndex,pageIndex,label}
  const [scrub, setScrub] = useState(null); // fraction while slider scrubbing
  const [readerReady, setReaderReady] = useState(false);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => { AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => sub.remove(); }, []);
  useEffect(() => { setReaderReady(false); setLoadTimedOut(false);
    const t = setTimeout(() => setLoadTimedOut(epub.shouldShowLoadFallback(epub.LOAD_TIMEOUT_MS, false)), epub.LOAD_TIMEOUT_MS);
    return () => clearTimeout(t); }, [book, chapterIndex, reloadKey]);
  const webRef = useRef(null);
  const autoTimer = useRef(null);
  const pendingFragment = useRef(null);
  const pendingSearch = useRef(null);
  const pendingFraction = useRef(null); // fraction in chapter after (re)layout
  const initialPage = useRef(0);
  const hasPendingStart = useRef(false); // goChapter/openBook/settings set a start
  const pageRef = useRef({ index: 0, count: 1 }); // latest page, for HTML rebuilds
  const lastSavedPage = useRef(''); // dedupe page saves (reload-loop guard)
  const lastJumpRef = useRef({ at: 0, target: null }); // slider jump throttle

  useEffect(() => { loadStore().then(setStore); }, []);
  const stateRef = useRef({});
  stateRef.current = { store, book, chapterIndex, page };
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'background' && st !== 'inactive') return;
      const { store: s2, book: b2, chapterIndex: ci, page: pg } = stateRef.current;
      if (!s2) return;
      const next = b2 ? { ...s2, positions: { ...(s2.positions || {}),
        [b2.meta.id]: epub.fractionToPosition(b2.meta.id, b2.chapters, ci,
          pg.count > 0 ? pg.index / pg.count : 0) } } : s2;
      AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => {});
    });
    return () => sub.remove();
  }, []);
  const storeRef = useRef(null);
  storeRef.current = store;
  const save = useCallback((next) => {
    storeRef.current = next;
    setStore(next);
    AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => {});
  }, []);
  // Build13 crash fix: settings MUST keep a stable identity across
  // renders. A fresh object every render made buildHtml/readerHtml
  // regenerate on every render (slider scrub, page save, menu toggle),
  // so the WebView reloaded its HTML in a loop and the native process
  // crashed on slider jump; the reload also flashed old+new text
  // (double display). Memoize on the stored settings object identity,
  // which save() preserves when only positions change.
  const storedSettings = store ? store.settings : null;
  const settings = useMemo(
    () => ({ ...DEFAULT_SETTINGS, ...(storedSettings || {}) }),
    [storedSettings]);
  const theme = BACKGROUNDS[settings.bgIndex] || BACKGROUNDS[0];
  const side = Math.max(20, Math.min(64, settings.margin || M.side));

  const importFromUri = useCallback(async (uri) => {
    try {
      const info = await FileSystem.getInfoAsync(uri);
      if (info.size && info.size > 200 * 1024 * 1024) throw new Error('EPUBが大きすぎます（200MB超）');
      const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      const files = unzipSync(base64ToBytes(b64));
      let expanded = 0;
      for (const [name, data] of Object.entries(files)) {
        if (name.startsWith('/') || name.split('/').includes('..')) throw new Error('不正なEPUBパス: ' + name);
        expanded += data.length;
        if (expanded > 500 * 1024 * 1024) throw new Error('EPUB展開サイズが大きすぎます');
      }
      const text = (p) => (files[p] ? strFromU8(files[p]) : null);
      const opfPath = epub.parseContainer(text('META-INF/container.xml'));
      const opf = epub.parseOpf(text(opfPath), opfPath);
      const id = 'book-' + Date.now();
      await FileSystem.makeDirectoryAsync(BOOKS_DIR + id, { intermediates: true });
      await FileSystem.copyAsync({ from: uri, to: BOOKS_DIR + id + '/book.epub' });
      let coverUri = null;
      if (opf.cover && files[opf.cover] && epub.isRenderableCover(opf.cover)) {
        coverUri = BOOKS_DIR + id + '/cover.' + epub.coverExtension(opf.cover);
        await FileSystem.writeAsStringAsync(coverUri, bytesToBase64(files[opf.cover]),
          { encoding: FileSystem.EncodingType.Base64 });
      }
      const meta = { id, title: opf.title, creator: opf.creator, coverUri, addedAt: Date.now() };
      save({ ...store, books: [meta, ...(store.books || [])] });
    } catch (e) { Alert.alert('取り込みに失敗しました', String((e && e.message) || e)); }
  }, [store, save]);

  const importBook = useCallback(async () => {
    const picked = await DocumentPicker.getDocumentAsync({
      type: ['application/epub+zip', 'public.data'], copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets || !picked.assets[0]) return;
    await importFromUri(picked.assets[0].uri);
  }, [importFromUri]);

  useEffect(() => {
    if (!store) return undefined;
    const handle = (url) => { if (url && /\.epub($|\?)/i.test(url)) importFromUri(url); };
    Linking.getInitialURL().then(handle).catch(() => {});
    const sub = Linking.addEventListener('url', (e) => handle(e.url));
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!store]);

  const openBook = useCallback(async (meta) => {
    try {
      const b64 = await FileSystem.readAsStringAsync(BOOKS_DIR + meta.id + '/book.epub',
        { encoding: FileSystem.EncodingType.Base64 });
      const files = unzipSync(base64ToBytes(b64));
      const text = (p) => (files[p] ? strFromU8(files[p]) : null);
      const opfPath = epub.parseContainer(text('META-INF/container.xml'));
      const opf = epub.parseOpf(text(opfPath), opfPath);
      // Fixed-layout books open as image pages (one fitted page image
      // per spine document) instead of being rejected.
      const fixedLayout = epub.isFixedLayout(text(opfPath));
      const chapters = opf.spine.filter((s) => s.linear).map((s) => {
        const xhtml = text(s.path) || '';
        const fixedImage = fixedLayout ? epub.extractFixedPageImage(xhtml) : null;
        return { id: s.id, path: s.path, xhtml, text: epub.stripHtml(xhtml),
          imageOnly: fixedLayout ? !!fixedImage : epub.isImageOnlyChapter(xhtml),
          fixedImage };
      });
      if (!chapters.length) throw new Error('本文（spine）が空のEPUBです');
      let toc = [];
      if (opf.navPath && text(opf.navPath)) toc = epub.parseNavToc(text(opf.navPath), opf.navPath);
      else if (opf.ncxPath && text(opf.ncxPath)) toc = epub.parseNcxToc(text(opf.ncxPath), opf.ncxPath);
      toc = epub.cleanToc(toc, chapters.map((c) => c.path));
      if (opf.cover && files[opf.cover] && epub.isRenderableCover(opf.cover)) {
        let coverOk = false;
        if (meta.coverUri && epub.isRenderableCover(meta.coverUri) &&
            !store.failedCovers?.[meta.id]) {
          const info = await FileSystem.getInfoAsync(meta.coverUri).catch(() => null);
          coverOk = !!(info && info.exists && info.size > 0);
        }
        if (!coverOk) {
          const coverUri = BOOKS_DIR + meta.id + '/cover.' + epub.coverExtension(opf.cover);
          await FileSystem.writeAsStringAsync(coverUri, bytesToBase64(files[opf.cover]),
            { encoding: FileSystem.EncodingType.Base64 }).catch(() => {});
          const failedCovers = { ...(store.failedCovers || {}) };
          delete failedCovers[meta.id];
          save({ ...store, failedCovers,
            books: (store.books || []).map((b) => b.id === meta.id ? { ...b, coverUri } : b) });
        }
      }
      const vertical = fixedLayout ? false
        : epub.isVertical(opf, chapters.map((c) => c.xhtml));
      chapters.forEach((ch) => {
        ch.xhtml = epub.inlineImages(ch.xhtml, ch.path, files, bytesToBase64);
        if (ch.fixedImage) ch.fixedImage =
          epub.inlineImages(ch.fixedImage, ch.path, files, bytesToBase64);
      });
      // P0-A: migrate legacy store once (legacy kept under legacyV1),
      // restore from the single canonical position.
      const mig = epub.migrateStore(store, { [meta.id]: chapters });
      if (!mig.alreadyMigrated) save(mig.store);
      const pos = (mig.store.positions || {})[meta.id];
      const loc = pos && epub.isCanonicalPosition(pos)
        ? epub.positionToFraction(chapters, pos) : null;
      initialPage.current = 0;
      pendingFraction.current = loc ? loc.fractionInChapter : null;
      hasPendingStart.current = true;
      pageRef.current = { index: 0, count: 1 };
      lastSavedPage.current = '';
      setBook({ meta, chapters, toc, vertical, fixedLayout });
      setChapterIndex(loc ? loc.chapterIndex : 0);
      setPage({ index: 0, count: 1 });
      setMode(false); setPanel(null); setReturnPos(null);
    } catch (e) { Alert.alert('本を開けませんでした', String((e && e.message) || e)); }
  }, [store, save]);

  const safeChapterIndex = book
    ? epub.clampIndex(chapterIndex, book.chapters.length) : 0;
  const chapter = book && safeChapterIndex >= 0
    ? book.chapters[safeChapterIndex] : null;
  // Fixed-layout pages weigh equally so the slider visits every page.
  const lengths = book ? (book.fixedLayout
    ? book.chapters.map(() => 1000)
    : book.chapters.map((c) => (c.text || '').length)) : [];
  const fracInChapter = page.count > 0 ? page.index / page.count : 0;
  const percentInt = book ? epub.bookPercentInt(lengths, chapterIndex, fracInChapter) : 0;
  const est = book ? epub.estimateBookPages(lengths, chapterIndex, page.count, page.index)
    : { total: 1, current: 1, pagesPerChapter: [] };
  const bookFraction = book ? epub.weightedProgress(lengths, chapterIndex, fracInChapter, page.count, page.index).percent / 100 : 0;

  const highlightKey = book ? JSON.stringify(
    (((store && store.highlights) || {})[book.meta.id] || [])
      .filter((h) => h.chapterIndex === safeChapterIndex && h.text)
      .map((h) => h.text)) : '[]';
  // --- reader HTML: fixed margins, line-aligned stride, 1 page = screen ---
  const buildHtml = useCallback((startPage, startFraction) => {
    if (!book || !chapter) return '';
    const rawBody = (chapter.xhtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [])[1] || chapter.xhtml;
    // Fixed-layout: show only the page image, fitted to the screen.
    const fixedBody = book.fixedLayout && chapter.fixedImage
      ? epub.sanitizeHtml(chapter.fixedImage) : null;
    const body = fixedBody || epub.sanitizeHtml(rawBody);
    const imageOnly = book.fixedLayout ? !!chapter.fixedImage
      : epub.isImageOnlyChapter(chapter.xhtml);
    const vertical = book.vertical && !imageOnly;
    const pitch = epub.linePitch(settings.fontSize, settings.lineHeight);
    const lm = epub.layoutMargins(W, side, settings.fontSize, settings.lineHeight, vertical, null);
    const startSide = lm.start, endSide = lm.end;
    const stride = vertical ? W : W; // one screen per page; text block is pitch-aligned
    const FOOTER_RESERVE = 30; // footer never overlaps the last text line
    const usableH = Math.max(pitch, H - M.top - M.bottom - FOOTER_RESERVE);
    const linesH = epub.linesPerPage(usableH, settings.fontSize, settings.lineHeight);
    const textH = linesH * pitch; // exact multiple of pitch: no cut line
    const colW = Math.max(50, vertical ? lm.textWidth : W - startSide - endSide);
    // Hide adjacent-page lines inside the fixed side margins, at rest
    // and mid-transition (they read as duplicated/overlapping text).
    const clip = imageOnly ? { top: 0, right: 0, bottom: 0, left: 0 }
      : epub.readerClipInsets(vertical, startSide, endSide);
    let hl = [];
    try { hl = JSON.parse(highlightKey || '[]'); } catch (e) { hl = []; }
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<style>
html,body{margin:0;padding:0;background:${theme.bg};color:${theme.fg};height:100%;overflow:hidden;}
#wrap{position:absolute;top:0;bottom:0;left:0;right:0;overflow:hidden;background:${theme.bg};
 clip-path:inset(${clip.top}px ${clip.right}px ${clip.bottom}px ${clip.left}px);}
#content{position:absolute;box-sizing:border-box;background:${theme.bg};visibility:hidden;
 padding:${M.top}px ${vertical ? startSide : endSide}px ${M.bottom + 30}px ${vertical ? endSide : startSide}px;
 font-family:${(FONTS[settings.fontIndex] || FONTS[0]).css};font-size:${settings.fontSize}px;
 line-height:${pitch}px;letter-spacing:0;text-orientation:mixed;
 ${imageOnly
   ? 'top:0;left:0;right:0;height:100%;display:flex;align-items:center;justify-content:center;writing-mode:horizontal-tb;'
   : vertical
   ? `top:0;right:0;height:${M.top + textH + M.bottom}px;width:max-content;min-width:100vw;writing-mode:vertical-rl;-webkit-writing-mode:vertical-rl;`
   : `top:0;left:0;height:${M.top + textH + M.bottom}px;width:max-content;min-width:100vw;writing-mode:horizontal-tb;column-width:${colW}px;column-gap:${startSide + endSide}px;column-fill:auto;`}
}
#content p,#content div,#content span,#content li,#content td,#content th,#content blockquote,#content a,#content em,#content strong,#content ruby,#content section,#content article{
 font-size:1em !important;line-height:${pitch}px !important;margin:0 !important;padding:0 !important;}
#content p{text-indent:1em;}
#content h1,#content h2,#content h3,#content h4,#content h5,#content h6{
 margin:0 !important;padding:0 !important;line-height:${pitch}px !important;
 break-after:avoid;-webkit-column-break-after:avoid;break-inside:avoid;}
#content h1{font-size:1.4em !important;} #content h2{font-size:1.25em !important;}
#content h3{font-size:1.12em !important;} #content h4,#content h5,#content h6{font-size:1em !important;}
#content img,#content svg{max-width:${colW}px;max-height:${textH}px;width:auto;height:auto;object-fit:contain;}
#content svg image{width:100%;height:100%;}
${imageOnly ? `#content svg{width:${colW}px;height:${textH}px;}` : ''}
ruby rt{font-size:0.5em;line-height:1;}
.tcy{text-combine-upright:all;-webkit-text-combine:horizontal;}
mark{background:#ffe58a;color:#1a1a1a;}
</style></head><body><div id="wrap"><div id="content">${body}</div></div>
<script>
var vertical=${vertical ? 'true' : 'false'};
var stridePx=${vertical ? stride : W};
var pageIndex=${startPage || 0};
var startFraction=${startFraction == null ? -1 : startFraction};
var highlights=${JSON.stringify(hl)};
// Tate-chu-yoko: 1-2 digit numbers upright in vertical text.
if(vertical){(function(){
  var walker=document.createTreeWalker(document.getElementById('content'),NodeFilter.SHOW_TEXT);
  var nodes=[];var n;while((n=walker.nextNode()))nodes.push(n);
  nodes.forEach(function(node){
    if(node.parentNode&&/^(RT|RP|A)$/.test(node.parentNode.tagName))return;
    if(!/[0-9]/.test(node.nodeValue))return;
    var frag=document.createDocumentFragment();var last=0;var m;
    var re=/(?<![0-9])[0-9]{1,2}(?![0-9])/g;
    while((m=re.exec(node.nodeValue))){
      frag.appendChild(document.createTextNode(node.nodeValue.slice(last,m.index)));
      var s=document.createElement('span');s.className='tcy';s.textContent=m[0];frag.appendChild(s);
      last=m.index+m[0].length;
    }
    if(last===0)return;
    frag.appendChild(document.createTextNode(node.nodeValue.slice(last)));
    node.parentNode.replaceChild(frag,node);
  });
})();}
function pageCount(){
  var c=document.getElementById('content');
  if(vertical){
    var textWidth=Math.max(0,c.offsetWidth-${startSide + endSide});
    return Math.min(100000,Math.max(1,Math.ceil((textWidth-1)/stridePx)));
  }
  return Math.min(100000,Math.max(1,Math.ceil((c.scrollWidth-1)/stridePx)));
}
var lastGoAt=0;
function go(i,notify,animate){
  var n=pageCount();
  var target=Number(i);
  if(!isFinite(target))target=0;
  pageIndex=Math.max(0,Math.min(Math.floor(target),n-1));
  var c=document.getElementById('content');
  var offset=pageIndex*stridePx;
  // No slide transition at all: animating the huge max-content layer
  // showed old+new text overlapping (double display) after page turns
  // and stressed the native compositor on long slider jumps.
  lastGoAt=Date.now();
  c.style.transition='none';
  c.style.transform=vertical?('translateX('+offset+'px)'):('translateX('+(-offset)+'px)');
  if(notify!==false&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'page',index:pageIndex,count:n}));
  }
}
function layout(){
  if(startFraction>=0){var n=pageCount();go(Math.floor(startFraction*n),true,false);startFraction=-1;}
  else go(pageIndex,true,false);
}
window.__next=function(){go(pageIndex+1);};
window.__prev=function(){go(pageIndex-1);};
window.__go=function(i){go(i,true,false);};
window.__goFraction=function(f){var v=Number(f);if(!isFinite(v))v=0;
  v=Math.max(0,Math.min(1,v));go(Math.floor(v*pageCount()),true,false);};
function pageOfRect(er){
  var c=document.getElementById('content');var cr=c.getBoundingClientRect();
  var offset=vertical?(cr.right-er.right):(er.left-cr.left);
  return Math.max(0,Math.floor(offset/stridePx));
}
window.__goToId=function(id){var el=document.getElementById(id);if(el)go(pageOfRect(el.getBoundingClientRect()));};
function findText(t){
  var walker=document.createTreeWalker(document.getElementById('content'),NodeFilter.SHOW_TEXT);
  var node;while((node=walker.nextNode())){
    var i=node.nodeValue.indexOf(t);if(i>=0)return {node:node,index:i};
  }return null;
}
window.__goToText=function(t){
  var hit=findText(t);if(!hit)return;
  var range=document.createRange();range.setStart(hit.node,hit.index);
  range.setEnd(hit.node,hit.index+t.length);go(pageOfRect(range.getBoundingClientRect()));
};
window.__highlight=function(t){
  var hit=findText(t);if(!hit)return;
  try{var range=document.createRange();range.setStart(hit.node,hit.index);
    range.setEnd(hit.node,hit.index+t.length);
    var mark=document.createElement('mark');range.surroundContents(mark);}catch(e){}
};
document.addEventListener('selectionchange',function(){
  var s=String(window.getSelection()||'').trim();
  if(s&&window.ReactNativeWebView)
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'selection',text:s.slice(0,200)}));
});
// Swipe paging: horizontal swipe turns the page (direction judged on
// the RN side by writing direction); a tap only toggles the menu.
// Suppress the click that follows a swipe so it cannot toggle the menu.
var touchStart=null;var suppressClickUntil=0;
document.addEventListener('touchstart',function(e){
  if(e.touches&&e.touches.length===1)
    touchStart={x:e.touches[0].clientX,y:e.touches[0].clientY,t:Date.now()};
  else touchStart=null;
},{passive:true});
document.addEventListener('touchend',function(e){
  if(!touchStart)return;
  var t=(e.changedTouches&&e.changedTouches[0])||null;
  var dx=t?t.clientX-touchStart.x:0;
  var dy=t?t.clientY-touchStart.y:0;
  touchStart=null;
  if(String(window.getSelection()||'').trim())return;
  if(Math.abs(dx)>=40&&Math.abs(dx)>=Math.abs(dy)*1.5){
    suppressClickUntil=Date.now()+500;
    if(window.ReactNativeWebView)
      window.ReactNativeWebView.postMessage(JSON.stringify({type:'swipe',dx:dx,dy:dy}));
  }
},{passive:true});
document.addEventListener('click',function(e){
  if(Date.now()<suppressClickUntil)return;
  var a=e.target&&e.target.closest?e.target.closest('a'):null;
  if(a&&a.getAttribute('href')){e.preventDefault();
    if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({type:'link',href:a.getAttribute('href')}));return;}
  if(e.target&&e.target.tagName==='IMG'&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'image',src:e.target.src}));return;}
  if(String(window.getSelection()||'').trim())return;
  if(window.ReactNativeWebView){
    var x=e.clientX/window.innerWidth;
    var side2=x<0.3?'left':(x>0.7?'right':'center');
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'tap',side:side2}));
  }
});
setTimeout(function(){var c=document.getElementById('content');if(c)c.style.visibility='visible';},3000);
requestAnimationFrame(function(){requestAnimationFrame(function(){highlights.forEach(function(t){window.__highlight(t);});layout();document.getElementById('content').style.visibility='visible';});});
</script></body></html>`;
    // NOTE: `store` must not be a dependency here. Saving the reading
    // position on every page message changed `store`, regenerated the
    // HTML and reloaded the WebView, looping until it crashed on jump.
  // Primitive deps only: object identities (settings/theme) must never
  // trigger an HTML regeneration / WebView reload by themselves.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, chapter, settings.fontSize, settings.lineHeight, settings.fontIndex,
    theme.bg, theme.fg, W, H, side, highlightKey, reduceMotion]);

  const readerHtml = useMemo(() => {
    // Consume a pending start exactly once. A rebuild without one
    // (highlight/settings change) resumes at the current page instead
    // of a stale initialPage/pendingFraction from an earlier jump.
    const startFraction = hasPendingStart.current ? pendingFraction.current : null;
    const startPage = hasPendingStart.current
      ? initialPage.current : pageRef.current.index;
    hasPendingStart.current = false;
    pendingFraction.current = null;
    return buildHtml(startPage, startFraction);
    // page.index deliberately excluded: turning pages must not reload/repaginate
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildHtml]);

  const goChapter = useCallback((i, fraction, pageIdx) => {
    // Same chapter: move inside the mounted WebView. Reloading the HTML
    // for this (the old accidental behavior) is what looped/crashed.
    const curBook = stateRef.current.book;
    const targetCi = curBook ? epub.clampIndex(i, curBook.chapters.length) : -1;
    if (curBook && targetCi >= 0 && targetCi === stateRef.current.chapterIndex
        && webRef.current) {
      hasPendingStart.current = false; pendingFraction.current = null;
      if (fraction != null)
        webRef.current.injectJavaScript(
          `window.__goFraction(${epub.clamp01(fraction)});true;`);
      else
        webRef.current.injectJavaScript(
          `window.__go(${Math.max(0, Math.floor(Number(pageIdx)) || 0)});true;`);
      return;
    }
    pendingFraction.current = fraction == null ? null : epub.clamp01(fraction);
    const safePage = Math.max(0, Math.floor(Number(pageIdx)) || 0);
    initialPage.current = safePage;
    hasPendingStart.current = true;
    pageRef.current = { index: safePage, count: Math.max(1, safePage + 1) };
    setChapterIndex((prev) => {
      const len = stateRef.current.book
        ? stateRef.current.book.chapters.length : 0;
      const ci = epub.clampIndex(i, len);
      return ci >= 0 ? ci : prev;
    });
    setPage({ index: safePage, count: Math.max(1, safePage + 1) });
  }, []);

  const turn = useCallback((dir) => {
    if (!book) return;
    setMode(false); // paging closes operation mode / bars
    const nextPage = page.index + dir;
    if (nextPage >= page.count && chapterIndex < book.chapters.length - 1) goChapter(chapterIndex + 1, 0, 0);
    else if (nextPage < 0 && chapterIndex > 0) goChapter(chapterIndex - 1, null, 9999);
    else if (webRef.current) webRef.current.injectJavaScript(dir > 0 ? 'window.__next();true;' : 'window.__prev();true;');
  }, [book, page, chapterIndex, goChapter]);

  useEffect(() => {
    if (autoTimer.current) clearInterval(autoTimer.current);
    if (book && settings.autoSeconds > 0 && !mode && !panel)
      autoTimer.current = setInterval(() => turn(1), settings.autoSeconds * 1000);
    return () => { if (autoTimer.current) clearInterval(autoTimer.current); };
  }, [book, settings.autoSeconds, turn, mode, panel]);

  useEffect(() => {
    if (!book || !pendingFragment.current) return;
    const fragment = pendingFragment.current; pendingFragment.current = null;
    const t = setTimeout(() => { if (webRef.current)
      webRef.current.injectJavaScript(`window.__goToId(${JSON.stringify(fragment)});true;`); }, 200);
    return () => clearTimeout(t);
  }, [book, chapterIndex]);
  useEffect(() => {
    if (!book || !pendingSearch.current) return;
    const q = pendingSearch.current; pendingSearch.current = null;
    const t = setTimeout(() => { if (webRef.current)
      webRef.current.injectJavaScript(`window.__goToText(${JSON.stringify(q)});true;`); }, 250);
    return () => clearTimeout(t);
  }, [book, chapterIndex]);

  const jumpToFraction = useCallback((fraction, keepReturn) => {
    if (!book || !isFinite(Number(fraction))) return;
    // Throttle: slider completion can fire repeatedly / race the menu
    // unmount; a burst of jumps (each reloading or re-transforming the
    // huge chapter layer) crashed the native process at ~32%.
    const now = Date.now();
    const targetKey = Math.round(epub.clamp01(fraction) * 1000);
    if (now - lastJumpRef.current.at < 400
        && lastJumpRef.current.target === targetKey) return;
    lastJumpRef.current = { at: now, target: targetKey };
    try {
    if (keepReturn) setReturnPos({ chapterIndex, pageIndex: page.index,
      label: chapter ? chapter.text.slice(Math.floor(fracInChapter * chapter.text.length),
        Math.floor(fracInChapter * chapter.text.length) + 24) : '' });
    const loc = epub.jumpTarget(lengths, fraction);
    if (!book.chapters[loc.chapterIndex]) return;
    if (loc.chapterIndex === chapterIndex && webRef.current)
      webRef.current.injectJavaScript(
        `window.__goFraction(${epub.clamp01(loc.fractionInChapter)});true;`);
    else goChapter(loc.chapterIndex, loc.fractionInChapter, 0);
    } catch (e) { /* never let a jump take the reader down */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, chapterIndex, page.index, chapter, fracInChapter, goChapter]);

  const onMessage = useCallback((event) => {
    let msg;
    try { msg = JSON.parse(event.nativeEvent.data); } catch (e) { return; }
    if (msg.type === 'page') {
      const norm = epub.normalizePageMessage(msg);
      if (!norm) return;
      const { index, count } = norm;
      pageRef.current = { index, count };
      setPage((prev) => (prev.index === index && prev.count === count
        ? prev : { index, count }));
      setReaderReady(true); setLoadTimedOut(false);
      const latestStore = storeRef.current;
      if (book && latestStore) {
        const key = book.meta.id + ':' + chapterIndex + ':' + index + ':' + count;
        if (key !== lastSavedPage.current) {
          lastSavedPage.current = key;
          const pos = epub.fractionToPosition(book.meta.id, book.chapters,
            chapterIndex, count > 0 ? index / count : 0);
          if (pos) save({ ...latestStore,
            positions: { ...(latestStore.positions || {}),
              [book.meta.id]: pos } });
        }
      }
    } else if (msg.type === 'tap' && book) {
      // Tap only toggles the menu; pages turn by swipe (see below).
      setMode((m) => !m);
    } else if (msg.type === 'swipe' && book) {
      const dir = epub.swipeDirection(book.vertical, msg.dx, msg.dy);
      if (dir !== 0) turn(dir);
    } else if (msg.type === 'selection') {
      const text = String(msg.text || '').trim();
      if (text) { setSelection((prev) => (prev === text ? prev : text));
        setPanel((prev) => (prev === 'selection' ? prev : 'selection')); }
    }
    else if (msg.type === 'image') setImageUri(msg.src);
    else if (msg.type === 'link' && book && chapter) {
      if (/^(https?:|mailto:)/.test(msg.href || '')) return;
      const target = epub.resolveLink(chapter.path, msg.href);
      const i = book.chapters.findIndex((c) => c.path === target.path);
      if (i < 0) return;
      if (i === chapterIndex) {
        if (target.fragment && webRef.current)
          webRef.current.injectJavaScript(`window.__goToId(${JSON.stringify(target.fragment)});true;`);
      } else { pendingFragment.current = target.fragment || null; goChapter(i, 0, 0); }
    }
  }, [book, chapterIndex, chapter, save, turn, goChapter]);

  const readerSource = useMemo(() => ({ html: readerHtml }), [readerHtml]);

  if (!store) return <View style={styles.center}><Text>読み込み中…</Text></View>;

  if (!book) {
    return (
      <View style={styles.screen}>
        <StatusBar hidden={false} />
        <Text style={styles.title}>本棚</Text>
        <TouchableOpacity style={styles.bigButton} onPress={importBook}>
          <Text style={styles.bigButtonText}>＋ EPUBを取り込む</Text></TouchableOpacity>
        <FlatList data={store.books || []} keyExtractor={(b) => b.id}
          ListEmptyComponent={<Text style={styles.empty}>まだ本がありません。EPUBを取り込んでください。</Text>}
          renderItem={({ item }) => (
            <TouchableOpacity style={[styles.bookRow, styles.shelfRow]}
              onPress={() => openBook(item)}>
              {item.coverUri && !store.failedCovers?.[item.id]
                ? <Image source={{ uri: item.coverUri }} style={styles.cover}
                    resizeMode="cover"
                    onError={() => save({ ...store, failedCovers:
                      { ...(store.failedCovers || {}), [item.id]: true } })} />
                : <View style={[styles.cover, styles.coverFallback]}>
                    <Text style={styles.coverText} numberOfLines={4}>{item.title}</Text></View>}
              <View style={{ flex: 1 }}>
                <Text style={styles.bookTitle}>{item.title}</Text>
                <Text style={styles.bookAuthor}>{item.creator}</Text>
              </View>
            </TouchableOpacity>)} />
      </View>
    );
  }

  if (!chapter) {
    return (
      <View style={styles.center}>
        <Text style={styles.bookTitle}>この本の本文を表示できませんでした</Text>
        <TouchableOpacity style={styles.bigButton}
          onPress={() => { setBook(null); setMode(false); setPanel(null); }}>
          <Text style={styles.bigButtonText}>本棚へ戻る</Text></TouchableOpacity>
      </View>);
  }
  const marks = (store.bookmarks || {})[book.meta.id] || [];
  const highlights = (store.highlights || {})[book.meta.id] || [];
  const isBookmarked = marks.some((m) => m.chapterIndex === chapterIndex && m.pageIndex === page.index);
  const toggleBookmark = () => {
    const next = isBookmarked
      ? marks.filter((m) => !(m.chapterIndex === chapterIndex && m.pageIndex === page.index))
      : [...marks, { chapterIndex, pageIndex: page.index, at: Date.now(),
          position: epub.fractionToPosition(book.meta.id, book.chapters, chapterIndex, fracInChapter),
          text: chapter.text.slice(Math.floor(fracInChapter * chapter.text.length),
            Math.floor(fracInChapter * chapter.text.length) + 40) }];
    save({ ...store, bookmarks: { ...(store.bookmarks || {}), [book.meta.id]: next } });
  };
  const addHighlight = () => {
    const offset = chapter.text.indexOf(selection);
    const entry = { chapterIndex, pageIndex: page.index, at: Date.now(), text: selection,
      note: '', charOffset: offset >= 0 ? offset : Math.floor(fracInChapter * chapter.text.length) };
    save({ ...store, highlights: { ...(store.highlights || {}),
      [book.meta.id]: [...highlights, entry] } });
    if (selection && webRef.current)
      webRef.current.injectJavaScript(`window.__highlight(${JSON.stringify(selection)});true;`);
    setPanel(null);
  };
  const jumpToEntry = (e) => {
    if (!e || typeof e !== 'object') return;
    if (e.chapterIndex != null)
      e = { ...e, chapterIndex: Math.max(0,
        epub.clampIndex(e.chapterIndex, book.chapters.length)) };
    setReturnPos({ chapterIndex, pageIndex: page.index, label: '' });
    setPanel(null); setMode(false);
    if (e.position && epub.isCanonicalPosition(e.position)) {
      const loc = epub.positionToFraction(book.chapters, e.position);
      if (loc) { if (loc.chapterIndex === chapterIndex && webRef.current)
          webRef.current.injectJavaScript(`window.__goFraction(${loc.fractionInChapter});true;`);
        else goChapter(loc.chapterIndex, loc.fractionInChapter, 0);
        return; }
    }
    if (e.chapterIndex === chapterIndex && webRef.current) {
      if (e.text) webRef.current.injectJavaScript(`window.__goToText(${JSON.stringify(e.text)});true;`);
      else webRef.current.injectJavaScript(`window.__go(${e.pageIndex || 0});true;`);
    } else {
      if (e.text) pendingSearch.current = e.text;
      const target = book.chapters[e.chapterIndex];
      goChapter(e.chapterIndex, e.charOffset != null && target && target.text.length
        ? e.charOffset / target.text.length : null, e.pageIndex || 0);
    }
  };
  const jumpToChapterPath = (path, fragment) => {
    const i = book.chapters.findIndex((c) => c.path === path);
    if (i >= 0) {
      setReturnPos({ chapterIndex, pageIndex: page.index, label: '' });
      if (i === chapterIndex && fragment && webRef.current)
        webRef.current.injectJavaScript(`window.__goToId(${JSON.stringify(fragment)});true;`);
      else { pendingFragment.current = fragment || null; goChapter(i, 0, 0); }
    }
    setPanel(null); setMode(false);
  };
  const updateSettings = (patch) => {
    // Keep reading position: re-layout lands on the same fraction.
    // Only layout-affecting patches rebuild the HTML; a pending start
    // left by brightness/auto-page would be stale at the next rebuild.
    if (['fontSize', 'lineHeight', 'margin', 'fontIndex', 'bgIndex']
        .some((k) => k in patch)) {
      pendingFraction.current = fracInChapter;
      initialPage.current = page.index;
      hasPendingStart.current = true;
    }
    save({ ...store, settings: { ...settings, ...patch } });
  };
  const tocPageOf = (item) => {
    const i = book.chapters.findIndex((c) => c.path === item.path);
    if (i < 0) return '';
    const before = (est.pagesPerChapter || []).slice(0, i).reduce((a, b) => a + b, 0);
    return String(before + 1);
  };
  const scrubFraction = epub.clamp01(scrub == null ? bookFraction : scrub);
  const scrubInfo = epub.scrubDisplay(est.total, scrubFraction);

  const webView = (source, ref, interactive) => (
    <WebView key={reloadKey} ref={ref} originWhitelist={['about:*', 'data:*']} source={source}
      onMessage={interactive ? onMessage : undefined} scrollEnabled={false}
      pointerEvents={interactive ? 'auto' : 'none'}
      mixedContentMode="never" setSupportMultipleWindows={false}
      allowFileAccess={false} allowUniversalAccessFromFileURLs={false}
      onShouldStartLoadWithRequest={(req) => req.url.startsWith('about:') || req.url.startsWith('data:')}
      onContentProcessDidTerminate={() => setReloadKey((k) => k + 1)}
      onRenderProcessGone={() => setReloadKey((k) => k + 1)} />
  );

  return (
    <SafeAreaView style={[styles.readerScreen, { backgroundColor: mode ? '#222' : theme.bg }]}>
      <StatusBar hidden />
      <View style={{ flex: 1 }}>
        {/* P0-A: menu open/close must not re-typeset. The single reader
            WebView stays mounted; only a scale transform is applied. */}
        <View style={{ flex: 1, backgroundColor: theme.bg, transform: mode ? [{ scale: 0.62 }] : [] }}>
          {webView(readerSource, webRef, !mode)}
          {loadTimedOut && !readerReady && (
            <View style={styles.loadFallback}>
              <Text style={styles.bookTitle}>読み込みに時間がかかっています</Text>
              <TouchableOpacity style={styles.bigButton} onPress={() => setReloadKey((k) => k + 1)}>
                <Text style={styles.bigButtonText}>再読み込み</Text></TouchableOpacity>
              <TouchableOpacity style={styles.bigButton} onPress={() => { setBook(null); setMode(false); }}>
                <Text style={styles.bigButtonText}>本棚へ戻る</Text></TouchableOpacity>
            </View>)}
        </View>
        {settings.brightness < 1 && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill,
            { backgroundColor: `rgba(0,0,0,${(1 - settings.brightness) * 0.7})` }]} />
        )}
        {/* bookmark toggle, top-right inside fixed top margin */}
        {!mode && (
          <TouchableOpacity style={styles.bookmarkBtn} onPress={toggleBookmark}
            accessibilityLabel="しおり">
            <Text style={{ fontSize: 22, color: isBookmarked ? '#d97706' : '#bbb' }}>
              {isBookmarked ? '🔖' : '🏷'}</Text>
          </TouchableOpacity>
        )}
        {/* permanent footer inside fixed bottom margin */}
        {!mode && (() => {
          const footer = epub.footerInfo(book.chapters,
            epub.fractionToPosition(book.meta.id, book.chapters,
              safeChapterIndex, fracInChapter),
            page.index, page.count);
          return (
            <View style={[styles.footer, { backgroundColor: theme.bg }]}
              pointerEvents="none">
              <Text style={styles.footerText}>{book.fixedLayout
                ? `${safeChapterIndex + 1}/${book.chapters.length}ページ`
                : footer.chapterLabel}</Text>
              <Text style={styles.footerText}>{book.fixedLayout
                ? percentInt : footer.percent}%</Text>
            </View>);
        })()}
        {mode && (
          <View style={StyleSheet.absoluteFill}>
            <TouchableOpacity style={styles.modeTapBack} onPress={() => setMode(false)} />
            <View style={styles.modeTop}>
              <View style={styles.modeIcons}>
                {[['←', () => setBook(null), '本棚へ戻る'], ['☰', () => setPanel('toc'), '目次'],
                  ['🔍', () => setPanel('search'), '検索'], ['✎', () => setPanel('marks'), '注釈'],
                  ['Aa', () => setPanel('settings'), '表示設定'], ['⋯', () => setPanel('other'), 'その他'],
                ].map(([label, fn, a11y]) => (
                  <TouchableOpacity key={a11y} style={styles.modeIcon} onPress={fn} accessibilityLabel={a11y}>
                    <Text style={styles.modeIconText}>{label}</Text></TouchableOpacity>
                ))}
              </View>
              <Text style={styles.modeTitle} numberOfLines={1}>{book.meta.title}</Text>
            </View>
            <View style={styles.modeBottom}>
              {returnPos && (
                <TouchableOpacity style={styles.returnThumb} onPress={() => {
                  const r = returnPos; setReturnPos(null); setMode(false);
                  if (r.chapterIndex === chapterIndex && webRef.current)
                    webRef.current.injectJavaScript(`window.__go(${r.pageIndex});true;`);
                  else goChapter(r.chapterIndex, null, r.pageIndex);
                }}>
                  <Text style={styles.returnText}>元の位置へ戻る{r.label ? `\n${r.label}…` : ''}</Text>
                </TouchableOpacity>
              )}
              <View style={styles.modePageRow}>
                <Text style={styles.modePageText}>{est.total}ページ中の{est.current}ページ目</Text>
                <Text style={styles.modePageText}>{percentInt}%</Text>
                <TouchableOpacity onPress={() => setPanel('pages')} accessibilityLabel="ページ一覧">
                  <Text style={styles.modePageText}>▦ 一覧</Text></TouchableOpacity>
              </View>
              <View style={styles.bubbleRow}>
                {scrub != null && (
                  <Text style={styles.bubble}>{scrubInfo.page}ページ・{scrubInfo.percent}%</Text>
                )}
              </View>
              <View style={styles.sliderWrap}>
              <Slider minimumValue={0} maximumValue={1}
                value={epub.clamp01(epub.fractionToSlider(
                  scrub == null ? bookFraction : scrub, book.vertical))}
                onValueChange={(v) => setScrub(epub.sliderToFraction(v, book.vertical))}
                onSlidingComplete={(v) => {
                  const target = epub.sliderToFraction(v, book.vertical);
                  setScrub(null); setMode(false);
                  // Defer the jump until the slider/menu unmount settles.
                  setTimeout(() => jumpToFraction(target, true), 60);
                }} />
              </View>
            </View>
          </View>
        )}
      </View>

      {/* sheets */}
      <Modal visible={!!panel} transparent animationType="slide" onRequestClose={() => setPanel(null)}>
        <TouchableOpacity style={styles.sheetBackdrop} onPress={() => setPanel(null)} />
        <View style={[styles.sheet, panel === 'settings' && { height: '54%' },
          (panel === 'search' || panel === 'pages') && { height: '92%' }]}>
          {panel === 'settings' && (
            <View style={{ flex: 1 }}>
              <View style={[styles.preview, { backgroundColor: theme.bg }]}>
                <Text style={{ color: theme.fg, fontSize: settings.fontSize,
                  lineHeight: epub.linePitch(settings.fontSize, settings.lineHeight),
                  fontFamily: settings.fontIndex === 0 ? 'Hiragino Mincho ProN' : 'Hiragino Sans' }}
                  numberOfLines={3}>
                  {chapter.text.slice(Math.floor(fracInChapter * chapter.text.length),
                    Math.floor(fracInChapter * chapter.text.length) + 120) || 'プレビュー'}
                </Text>
              </View>
              <View style={styles.row}>
                {['フォント', 'レイアウト', 'テーマ', 'その他'].map((t) => (
                  <TouchableOpacity key={t} style={[styles.chip, settingsTab === t && styles.chipOn]}
                    onPress={() => setSettingsTab(t)}>
                    <Text style={styles.chipText}>{t}</Text></TouchableOpacity>
                ))}
              </View>
              <ScrollView style={{ flex: 1 }}>
                {settingsTab === 'フォント' && (<>
                  <Text style={styles.label}>書体</Text>
                  <View style={styles.row}>{FONTS.map((f, i) => (
                    <TouchableOpacity key={f.name} style={[styles.chip, settings.fontIndex === i && styles.chipOn]}
                      onPress={() => updateSettings({ fontIndex: i })}>
                      <Text style={styles.chipText}>{f.name}</Text></TouchableOpacity>))}</View>
                  <Text style={styles.label}>文字サイズ {settings.fontSize}</Text>
                  <Slider minimumValue={12} maximumValue={32} step={1} value={settings.fontSize}
                    onValueChange={(v) => updateSettings({ fontSize: v })} />
                </>)}
                {settingsTab === 'レイアウト' && (<>
                  <Text style={styles.label}>行間 {settings.lineHeight.toFixed(1)}</Text>
                  <Slider minimumValue={1.2} maximumValue={2.6} step={0.1} value={settings.lineHeight}
                    onValueChange={(v) => updateSettings({ lineHeight: Math.round(v * 10) / 10 })} />
                  <Text style={styles.label}>左右余白 {side}pt（上下は固定）</Text>
                  <Slider minimumValue={20} maximumValue={64} step={1} value={side}
                    onValueChange={(v) => updateSettings({ margin: v })} />
                </>)}
                {settingsTab === 'テーマ' && (<>
                  <Text style={styles.label}>背景色</Text>
                  <View style={styles.row}>{BACKGROUNDS.map((b, i) => (
                    <TouchableOpacity key={b.name} style={[styles.chip, settings.bgIndex === i && styles.chipOn]}
                      onPress={() => updateSettings({ bgIndex: i })}>
                      <Text style={styles.chipText}>{b.name}</Text></TouchableOpacity>))}</View>
                </>)}
                {settingsTab === 'その他' && (<>
                  <Text style={styles.label}>自動ページ送り（秒、0で停止） {settings.autoSeconds}</Text>
                  <Slider minimumValue={0} maximumValue={60} step={5} value={settings.autoSeconds}
                    onValueChange={(v) => updateSettings({ autoSeconds: v })} />
                </>)}
              </ScrollView>
              <Text style={styles.label}>明るさ</Text>
              <Slider minimumValue={0.2} maximumValue={1} step={0.05} value={settings.brightness}
                onValueChange={(v) => save({ ...store, settings: { ...settings, brightness: v } })} />
            </View>
          )}
          {panel === 'toc' && (
            <View style={{ flex: 1 }}>
              <Text style={styles.sheetTitle}>目次</Text>
              {returnPos && <TouchableOpacity style={styles.bigButton} onPress={() => {
                const r = returnPos; setReturnPos(null); setPanel(null);
                if (r.chapterIndex === chapterIndex && webRef.current)
                  webRef.current.injectJavaScript(`window.__go(${r.pageIndex});true;`);
                else goChapter(r.chapterIndex, null, r.pageIndex);
              }}><Text style={styles.bigButtonText}>元の位置へ戻る</Text></TouchableOpacity>}
              <FlatList data={book.toc} keyExtractor={(t, i) => String(i)}
                ListEmptyComponent={<Text style={styles.empty}>目次がありません</Text>}
                renderItem={({ item }) => {
                  const i = book.chapters.findIndex((c) => c.path === item.path);
                  const current = i === chapterIndex;
                  return (
                    <TouchableOpacity style={[styles.tocRow, current && styles.tocCurrent]}
                      onPress={() => jumpToChapterPath(item.path, item.fragment)}>
                      <Text style={[styles.bookTitle, { flex: 1 }, current && { fontWeight: 'bold' }]}>
                        {item.label}</Text>
                      <Text style={styles.bookAuthor}>{tocPageOf(item)}</Text>
                    </TouchableOpacity>);
                }} />
            </View>
          )}
          {panel === 'search' && (
            <View style={{ flex: 1 }}>
              <Text style={styles.sheetTitle}>本文検索</Text>
              <TextInput style={styles.searchInput} placeholder="検索したい言葉を入力してください"
                value={query} onChangeText={(q) => { setQuery(q);
                  setResults(epub.searchChapters(book.chapters, q)); }}
                autoFocus returnKeyType="search" />
              <Text style={styles.bookAuthor}>入力するとすぐに結果が表示されます。結果をタップするとその場所へ移動します。</Text>
              <FlatList data={results} keyExtractor={(r, i) => String(i)}
                ListEmptyComponent={<Text style={styles.empty}>{query ? '見つかりませんでした' : ''}</Text>}
                renderItem={({ item }) => (
                  <TouchableOpacity style={styles.bookRow} onPress={() => {
                    setReturnPos({ chapterIndex, pageIndex: page.index, label: '' });
                    setPanel(null); setMode(false);
                    if (item.chapterIndex === chapterIndex && webRef.current)
                      webRef.current.injectJavaScript(`window.__goToText(${JSON.stringify(query)});true;`);
                    else { pendingSearch.current = query; goChapter(item.chapterIndex, null, 0); }
                  }}><Text>章{item.chapterIndex + 1}：{item.snippet}</Text></TouchableOpacity>)} />
            </View>
          )}
          {panel === 'marks' && (
            <ScrollView>
              <Text style={styles.sheetTitle}>注釈（しおり・ハイライト・メモ）</Text>
              {marks.map((m, i) => (
                <TouchableOpacity key={'b' + i} style={styles.bookRow} onPress={() => jumpToEntry(m)}>
                  <Text style={styles.bookTitle}>🔖 章{m.chapterIndex + 1}・ページ{m.pageIndex + 1}
                    {m.text ? `　${m.text}…` : ''}</Text></TouchableOpacity>))}
              {highlights.map((h, i) => (
                <View key={'h' + i} style={styles.bookRow}>
                  <TouchableOpacity onPress={() => jumpToEntry(h)}>
                    <Text style={styles.bookTitle}>✎ {h.text}</Text></TouchableOpacity>
                  <TextInput style={styles.noteInput} placeholder="メモ" defaultValue={h.note}
                    onEndEditing={(e) => { const next = highlights.slice();
                      next[i] = { ...h, note: e.nativeEvent.text };
                      save({ ...store, highlights: { ...(store.highlights || {}), [book.meta.id]: next } }); }} />
                </View>))}
              {!marks.length && !highlights.length &&
                <Text style={styles.empty}>まだ注釈がありません</Text>}
            </ScrollView>
          )}
          {panel === 'pages' && (
            <View style={{ flex: 1 }}>
              <Text style={styles.sheetTitle}>ページ一覧</Text>
              <FlatList numColumns={3}
                data={Array.from({ length: Math.min(est.total, 600) }, (_, i) => i)}
                keyExtractor={(i) => String(i)}
                renderItem={({ item: i }) => {
                  const f = est.total > 1 ? i / (est.total - 1) : 0;
                  const loc = epub.locateFraction(lengths, f);
                  const ch = book.chapters[loc.chapterIndex];
                  const at = Math.floor(loc.fractionInChapter * ch.text.length);
                  return (
                    <TouchableOpacity style={[styles.pageCell,
                      i + 1 === est.current && styles.tocCurrent]}
                      onPress={() => { setPanel(null); setMode(false); jumpToFraction(f, true); }}>
                      <Text numberOfLines={5} style={{ fontSize: 11 }}>{ch.text.slice(at, at + 60)}</Text>
                      <Text style={styles.bookAuthor}>{i + 1}</Text>
                    </TouchableOpacity>);
                }} />
            </View>
          )}
          {panel === 'other' && (
            <View>
              <Text style={styles.sheetTitle}>その他</Text>
              <TouchableOpacity style={styles.bigButton} onPress={() => { setPanel('pages'); }}>
                <Text style={styles.bigButtonText}>ページ一覧</Text></TouchableOpacity>
              <TouchableOpacity style={styles.bigButton} onPress={() => { setBook(null); setPanel(null); setMode(false); }}>
                <Text style={styles.bigButtonText}>本棚へ戻る</Text></TouchableOpacity>
            </View>
          )}
          {panel === 'selection' && (
            <View>
              <Text style={styles.label}>「{selection}」</Text>
              <TouchableOpacity style={styles.bigButton} onPress={addHighlight}>
                <Text style={styles.bigButtonText}>ハイライト・メモに追加</Text></TouchableOpacity>
              <TouchableOpacity style={styles.bigButton} onPress={() => {
                if (EpubDict && EpubDict.showDictionary) EpubDict.showDictionary(selection);
                else Alert.alert('辞書', 'このビルドでは辞書モジュールが有効になっていません');
                setPanel(null);
              }}><Text style={styles.bigButtonText}>辞書で引く</Text></TouchableOpacity>
            </View>
          )}
          <TouchableOpacity style={styles.bigButton} onPress={() => setPanel(null)}>
            <Text style={styles.bigButtonText}>閉じる</Text></TouchableOpacity>
        </View>
      </Modal>

      <Modal visible={!!imageUri} transparent onRequestClose={() => setImageUri(null)}>
        <TouchableOpacity style={styles.imageModal} onPress={() => setImageUri(null)}>
          <Image source={{ uri: imageUri }} style={styles.fullImage} resizeMode="contain" />
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingTop: 56, paddingHorizontal: 16, backgroundColor: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 28, fontWeight: 'bold', marginBottom: 16 },
  bigButton: { backgroundColor: '#1a5fb4', borderRadius: 12, paddingVertical: 16,
    alignItems: 'center', marginVertical: 8 },
  bigButtonText: { color: '#fff', fontSize: 18, fontWeight: 'bold' },
  empty: { fontSize: 16, color: '#666', marginTop: 24 },
  bookRow: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#ddd' },
  cover: { width: 56, height: 80, borderRadius: 4, marginRight: 14 },
  coverFallback: { backgroundColor: '#e8e8e8', alignItems: 'center', justifyContent: 'center' },
  coverText: { color: '#888', fontWeight: 'bold' },
  bookTitle: { fontSize: 18 },
  bookAuthor: { fontSize: 14, color: '#888', marginTop: 4 },
  readerScreen: { flex: 1 },
  footer: { position: 'absolute', left: 37, right: 37, bottom: 16, zIndex: 3,
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    minHeight: 20, paddingHorizontal: 2 },
  shelfRow: { flexDirection: 'row', alignItems: 'center' },
  footerText: { fontSize: 9, color: '#999' },
  bookmarkBtn: { position: 'absolute', top: 44, right: 24, zIndex: 3, padding: 8 },
  loadFallback: { position: 'absolute', top: '30%', left: 32, right: 32, zIndex: 5,
    backgroundColor: '#fff', borderRadius: 14, padding: 20 },
  modeTapBack: { position: 'absolute', top: '18%', bottom: '22%', left: '20%', right: '20%' },
  modeTop: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 54,
    paddingHorizontal: 16, backgroundColor: 'rgba(34,34,34,0.92)' },
  modeIcons: { flexDirection: 'row', justifyContent: 'space-between' },
  modeIcon: { padding: 10, minWidth: 44, alignItems: 'center' },
  modeIconText: { color: '#fff', fontSize: 20, fontWeight: 'bold' },
  modeTitle: { color: '#fff', fontSize: 16, textAlign: 'center', paddingVertical: 10 },
  modeBottom: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 20,
    paddingBottom: 40, paddingTop: 12, backgroundColor: 'rgba(34,34,34,0.92)' },
  modePageRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 2, minHeight: 20, alignItems: 'center' },
  bubbleRow: { height: 24, justifyContent: 'center' },
  sliderWrap: { height: 40, justifyContent: 'center' },
  modePageText: { color: '#ddd', fontSize: 14 },
  bubble: { color: '#fff', textAlign: 'center', fontSize: 15 },
  returnThumb: { alignSelf: 'flex-start', backgroundColor: '#444', borderRadius: 8,
    padding: 10, marginBottom: 10, maxWidth: '70%' },
  returnText: { color: '#fff', fontSize: 13 },
  sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { height: '72%', backgroundColor: '#fff', borderTopLeftRadius: 18,
    borderTopRightRadius: 18, paddingHorizontal: 18, paddingTop: 14, paddingBottom: 24 },
  sheetTitle: { fontSize: 20, fontWeight: 'bold', marginBottom: 10 },
  preview: { borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 14,
    marginBottom: 12, minHeight: 84 },
  tocRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: '#eee' },
  tocCurrent: { backgroundColor: '#eaf2fb' },
  pageCell: { flex: 1, margin: 4, borderWidth: 1, borderColor: '#ddd', borderRadius: 8,
    padding: 8, minHeight: 110 },
  label: { fontSize: 16, fontWeight: 'bold', marginTop: 16, marginBottom: 6 },
  row: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: { paddingVertical: 10, paddingHorizontal: 16, backgroundColor: '#eee',
    borderRadius: 10, marginRight: 8, marginBottom: 8 },
  chipOn: { backgroundColor: '#bcd6f5' },
  chipText: { fontSize: 16 },
  searchInput: { borderWidth: 1, borderColor: '#bbb', borderRadius: 10,
    padding: 14, fontSize: 18, marginBottom: 8 },
  noteInput: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 10,
    fontSize: 16, marginTop: 8 },
  imageModal: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center' },
  fullImage: { width: '100%', height: '100%' },
});
