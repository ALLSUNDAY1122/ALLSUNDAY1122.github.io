// EPUB offline reader (Kindle-equivalent reading features, no network).
// Books are imported into the app sandbox and rendered chapter by chapter
// in a WebView with CSS column pagination. All state stays on device.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, FlatList, Modal, TextInput, Image,
  StyleSheet, Alert, Dimensions, ScrollView, Linking,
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
const BACKGROUNDS = [
  { name: '白', bg: '#ffffff', fg: '#1a1a1a' },
  { name: 'セピア', bg: '#f4ecd8', fg: '#3b2f1e' },
  { name: '黒', bg: '#000000', fg: '#e8e8e8' },
];
const FONTS = [
  { name: '明朝', css: '"Hiragino Mincho ProN", "YuMincho", serif' },
  { name: 'ゴシック', css: '"Hiragino Sans", "YuGothic", sans-serif' },
];
const DEFAULT_SETTINGS = { fontSize: 18, lineHeight: 1.8, margin: 24, bgIndex: 0, fontIndex: 0, autoSeconds: 0 };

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
  const [store, setStore] = useState(null);
  const [book, setBook] = useState(null); // {meta, chapters, toc, vertical}
  const [chapterIndex, setChapterIndex] = useState(0);
  const [page, setPage] = useState({ index: 0, count: 1 });
  const [panel, setPanel] = useState(null); // toc|settings|marks|search|selection
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selection, setSelection] = useState('');
  const [imageUri, setImageUri] = useState(null);
  const webRef = useRef(null);
  const autoTimer = useRef(null);
  const pendingFragment = useRef(null);
  const pendingSearch = useRef(null);
  const [chrome, setChrome] = useState(true);
  const [failedCovers, setFailedCovers] = useState({});
  const [flash, setFlash] = useState(null);
  const chromeTimer = useRef(null);
  const showChrome = useCallback(() => {
    setChrome(true);
    if (chromeTimer.current) clearTimeout(chromeTimer.current);
    chromeTimer.current = setTimeout(() => setChrome(false), 4000);
  }, []);

  useEffect(() => { loadStore().then(setStore); }, []);
  const save = useCallback((next) => {
    setStore(next);
    AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const settings = (store && store.settings) || DEFAULT_SETTINGS;
  const theme = BACKGROUNDS[settings.bgIndex] || BACKGROUNDS[0];

  const importFromUri = useCallback(async (uri) => {
    const asset = { uri };
    try {
      const info = await FileSystem.getInfoAsync(asset.uri);
      if (info.size && info.size > 200 * 1024 * 1024) throw new Error('EPUBが大きすぎます（200MB超）');
      const b64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      const files = unzipSync(base64ToBytes(b64));
      // ZIP Slip / zip-bomb guard: reject absolute or traversing paths and huge expansions.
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
      await FileSystem.copyAsync({ from: asset.uri, to: BOOKS_DIR + id + '/book.epub' });
      let coverUri = null;
      if (opf.cover && files[opf.cover]) {
        coverUri = BOOKS_DIR + id + '/cover.' + epub.coverExtension(opf.cover);
        await FileSystem.writeAsStringAsync(coverUri, bytesToBase64(files[opf.cover]),
          { encoding: FileSystem.EncodingType.Base64 });
      }
      const meta = { id, title: opf.title, creator: opf.creator, coverUri, addedAt: Date.now() };
      save({ ...store, books: [meta, ...(store.books || [])] });
    } catch (e) {
      Alert.alert('取り込みに失敗しました', String(e && e.message || e));
    }
  }, [store, save]);

  const importBook = useCallback(async () => {
    const picked = await DocumentPicker.getDocumentAsync({
      type: ['application/epub+zip', 'public.data'], copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets || !picked.assets[0]) return;
    await importFromUri(picked.assets[0].uri);
  }, [importFromUri]);

  // Import from Files / share sheet (CFBundleDocumentTypes in app.json).
  useEffect(() => {
    if (!store) return undefined;
    const handle = (url) => {
      if (url && /\.epub($|\?)/i.test(url)) importFromUri(url);
    };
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
      const chapters = opf.spine.filter((s) => s.linear).map((s) => {
        const xhtml = text(s.path) || '';
        return { path: s.path, xhtml, text: epub.stripHtml(xhtml) };
      });
      let toc = [];
      if (opf.navPath && text(opf.navPath)) toc = epub.parseNavToc(text(opf.navPath), opf.navPath);
      else if (opf.ncxPath && text(opf.ncxPath)) toc = epub.parseNcxToc(text(opf.ncxPath), opf.ncxPath);
      toc = epub.cleanToc(toc, chapters.map((c) => c.path));
      // Backfill bookshelf cover for books imported by older builds
      // (cover.img without a real extension did not render on iOS).
      if (opf.cover && files[opf.cover] &&
          (!meta.coverUri || /cover\.img$/.test(meta.coverUri))) {
        const coverUri = BOOKS_DIR + meta.id + '/cover.' + epub.coverExtension(opf.cover);
        await FileSystem.writeAsStringAsync(coverUri, bytesToBase64(files[opf.cover]),
          { encoding: FileSystem.EncodingType.Base64 }).catch(() => {});
        save({ ...store, books: (store.books || []).map((b) =>
          b.id === meta.id ? { ...b, coverUri } : b) });
      }
      // Vertical detection must look at all chapters: cover/title pages are
      // horizontal even in vertical books.
      const vertical = epub.isVertical(opf, chapters.map((c) => c.xhtml));
      // inline images as data URIs so the WebView needs no file/network access
      chapters.forEach((ch) => {
        ch.xhtml = epub.inlineImages(ch.xhtml, ch.path, files, bytesToBase64);
      });
      const pos = (store.positions || {})[meta.id] || { chapterIndex: 0, pageIndex: 0 };
      setBook({ meta, chapters, toc, vertical });
      setChapterIndex(Math.min(pos.chapterIndex || 0, chapters.length - 1));
      setPage({ index: pos.pageIndex || 0, count: 1 });
      showChrome();
    } catch (e) {
      Alert.alert('本を開けませんでした', String(e && e.message || e));
    }
  }, [store, showChrome]);

  const chapter = book ? book.chapters[chapterIndex] : null;
  const prog = book ? epub.weightedProgress(
    book.chapters.map((c) => c.text.length), chapterIndex,
    page.count > 0 ? page.index / page.count : 0, page.count, page.index)
    : { percent: 0, pagesLeftInChapter: 0 };

  const readerHtml = useMemo(() => {
    if (!book || !chapter) return '';
    const rawBody = (chapter.xhtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [])[1] || chapter.xhtml;
    const body = epub.sanitizeHtml(rawBody);
    const imageOnly = epub.isImageOnlyChapter(chapter.xhtml);
    const vertical = book.vertical && !imageOnly;
    const m = settings.margin;
    const chapterHighlights = ((store && store.highlights) || {})[book.meta.id] || [];
    const hlTexts = chapterHighlights.filter((h) => h.chapterIndex === chapterIndex && h.text)
      .map((h) => h.text);
    // Pagination (fixed 2026-12-28): page axis is always the screen WIDTH.
    // Horizontal: CSS columns of width (100vw-2m) with gap 2m, stride 100vw.
    // Vertical (vertical-rl): lines are columns flowing right->left inside a
    // height:100% box anchored to the right edge; next page translates +100vw.
    // The old code used innerHeight/scrollHeight for vertical, which is
    // always exactly one page, so long chapters were clipped.
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{margin:0;padding:0;background:${theme.bg};color:${theme.fg};height:100%;}
#wrap{position:absolute;top:0;bottom:0;left:0;right:0;overflow:hidden;}
#content{position:absolute;top:0;height:100%;box-sizing:border-box;padding:${m}px;
 font-family:${FONTS[settings.fontIndex].css};font-size:${settings.fontSize}px;
 line-height:${settings.lineHeight};
 ${imageOnly
   ? 'left:0;right:0;display:flex;align-items:center;justify-content:center;writing-mode:horizontal-tb;'
   : vertical
   ? 'right:0;width:max-content;min-width:100vw;writing-mode:vertical-rl;-webkit-writing-mode:vertical-rl;'
   : `left:0;width:max-content;min-width:100vw;writing-mode:horizontal-tb;column-width:calc(100vw - ${2 * m}px);column-gap:${2 * m}px;column-fill:auto;`}
}
#content p,#content div,#content span,#content li,#content td,#content th,#content blockquote,#content a,#content em,#content strong,#content ruby,#content section,#content article{
 font-size:1em !important;line-height:${settings.lineHeight} !important;}
#content h1{font-size:1.6em !important;} #content h2{font-size:1.4em !important;}
#content h3{font-size:1.2em !important;} #content h4,#content h5,#content h6{font-size:1.05em !important;}
#content p{margin:0;margin-block-end:0.8em;text-indent:1em;}
#content img,#content svg{max-width:calc(100vw - ${2 * m}px);max-height:calc(100vh - ${2 * m}px);
 width:auto;height:auto;object-fit:contain;}
#content svg image{width:100%;height:100%;}
${imageOnly ? '#content svg{width:calc(100vw - ' + (2*m) + 'px);height:calc(100vh - ' + (2*m) + 'px);}' : ''}
ruby rt{font-size:0.5em;}
mark{background:#ffe58a;color:#1a1a1a;}
</style></head><body><div id="wrap"><div id="content">${body}</div></div>
<script>
var vertical=${vertical ? 'true' : 'false'};
var pageIndex=${page.index};
var highlights=${JSON.stringify(hlTexts)};
function pageWidth(){return window.innerWidth;}
var marginPx=${m};
function stride(){
  if(!vertical)return pageWidth();
  var pitch=Math.max(1,${settings.fontSize}*${settings.lineHeight});
  var usable=Math.max(pitch,pageWidth()-2*marginPx);
  return Math.max(1,Math.floor(usable/pitch))*pitch;
}
function pageCount(){
  var c=document.getElementById('content');
  if(vertical){
    var textWidth=Math.max(0,c.offsetWidth-2*marginPx);
    return Math.max(1,Math.ceil((textWidth-1)/stride()));
  }
  return Math.max(1,Math.ceil((c.scrollWidth-1)/pageWidth()));
}
function go(i,notify){
  var n=pageCount();
  pageIndex=Math.max(0,Math.min(i,n-1));
  var c=document.getElementById('content');
  var offset=pageIndex*stride();
  c.style.transition='transform 0.25s ease';
  c.style.transform=vertical?('translateX('+offset+'px)'):('translateX('+(-offset)+'px)');
  if(notify!==false&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'page',index:pageIndex,count:n}));
  }
}
function layout(){go(pageIndex);}
window.__next=function(){go(pageIndex+1);};
window.__prev=function(){go(pageIndex-1);};
window.__go=function(i){go(i);};
function pageOfRect(er){
  var c=document.getElementById('content');
  var cr=c.getBoundingClientRect();
  var offset=vertical?(cr.right-er.right):(er.left-cr.left);
  return Math.max(0,Math.floor(offset/stride()));
}
window.__goToId=function(id){
  var el=document.getElementById(id);
  if(el)go(pageOfRect(el.getBoundingClientRect()));
};
function findText(t){
  var walker=document.createTreeWalker(document.getElementById('content'),NodeFilter.SHOW_TEXT);
  var node;
  while((node=walker.nextNode())){
    var i=node.nodeValue.indexOf(t);
    if(i>=0)return {node:node,index:i};
  }
  return null;
}
window.__goToText=function(t){
  var hit=findText(t);
  if(!hit)return;
  var range=document.createRange();
  range.setStart(hit.node,hit.index);
  range.setEnd(hit.node,hit.index+t.length);
  go(pageOfRect(range.getBoundingClientRect()));
};
window.__highlight=function(t){
  var hit=findText(t);
  if(!hit)return;
  try{
    var range=document.createRange();
    range.setStart(hit.node,hit.index);
    range.setEnd(hit.node,hit.index+t.length);
    var mark=document.createElement('mark');
    range.surroundContents(mark);
  }catch(e){}
  layout();
};
document.addEventListener('selectionchange',function(){
  var s=String(window.getSelection()||'').trim();
  if(s&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'selection',text:s.slice(0,200)}));
  }
});
document.addEventListener('click',function(e){
  var a=e.target&&e.target.closest?e.target.closest('a'):null;
  if(a&&a.getAttribute('href')){
    e.preventDefault();
    if(window.ReactNativeWebView){
      window.ReactNativeWebView.postMessage(JSON.stringify({type:'link',href:a.getAttribute('href')}));
    }
    return;
  }
  if(e.target&&e.target.tagName==='IMG'&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'image',src:e.target.src}));
    return;
  }
  if(String(window.getSelection()||'').trim())return;
  if(window.ReactNativeWebView){
    var x=e.clientX/window.innerWidth;
    var side=x<0.3?'left':(x>0.7?'right':'center');
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'tap',side:side}));
  }
});
window.addEventListener('resize',layout);
setTimeout(function(){
  highlights.forEach(function(t){window.__highlight(t);});
  layout();
},60);
</script></body></html>`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, chapter, chapterIndex, settings, theme]);

  const turn = useCallback((dir) => {
    if (!book) return;
    setFlash(dir > 0 ? (book.vertical ? '◀' : '▶') : (book.vertical ? '▶' : '◀'));
    setTimeout(() => setFlash(null), 350);
    const nextPage = page.index + dir;
    if (nextPage >= page.count && chapterIndex < book.chapters.length - 1) {
      setChapterIndex(chapterIndex + 1); setPage({ index: 0, count: 1 });
    } else if (nextPage < 0 && chapterIndex > 0) {
      setChapterIndex(chapterIndex - 1); setPage({ index: 9999, count: 1 });
    } else if (webRef.current) {
      webRef.current.injectJavaScript(dir > 0 ? 'window.__next();true;' : 'window.__prev();true;');
    }
  }, [book, page, chapterIndex]);

  // auto page turn
  useEffect(() => {
    if (autoTimer.current) clearInterval(autoTimer.current);
    if (book && settings.autoSeconds > 0) {
      autoTimer.current = setInterval(() => turn(1), settings.autoSeconds * 1000);
    }
    return () => { if (autoTimer.current) clearInterval(autoTimer.current); };
  }, [book, settings.autoSeconds, turn]);

  // After jumping to another chapter via an in-book link, scroll to the
  // linked fragment (e.g. a footnote) once the new chapter has laid out.
  useEffect(() => {
    if (!book || !pendingFragment.current) return;
    const fragment = pendingFragment.current;
    pendingFragment.current = null;
    const t = setTimeout(() => {
      if (webRef.current) {
        webRef.current.injectJavaScript(
          `window.__goToId(${JSON.stringify(fragment)});true;`);
      }
    }, 150);
    return () => clearTimeout(t);
  }, [book, chapterIndex]);

  useEffect(() => {
    if (!book || !pendingSearch.current) return;
    const q = pendingSearch.current;
    pendingSearch.current = null;
    const t = setTimeout(() => {
      if (webRef.current) {
        webRef.current.injectJavaScript(
          `window.__goToText(${JSON.stringify(q)});true;`);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [book, chapterIndex]);

  const onMessage = useCallback((event) => {
    let msg;
    try { msg = JSON.parse(event.nativeEvent.data); } catch (e) { return; }
    if (msg.type === 'page') {
      const index = Math.min(msg.index, msg.count - 1);
      setPage({ index, count: msg.count });
      if (book && store) {
        save({ ...store, positions: { ...(store.positions || {}),
          [book.meta.id]: { chapterIndex, pageIndex: index } } });
      }
    } else if (msg.type === 'tap' && book) {
      const dir = epub.tapDirection(book.vertical, msg.side);
      if (dir === 0) { if (chrome) setChrome(false); else showChrome(); }
      else turn(dir);
    } else if (msg.type === 'selection') {
      setSelection(msg.text); setPanel('selection');
    } else if (msg.type === 'image') {
      setImageUri(msg.src);
    } else if (msg.type === 'link' && book && chapter) {
      if (/^(https?:|mailto:)/.test(msg.href || '')) return; // offline reader
      const target = epub.resolveLink(chapter.path, msg.href);
      const i = book.chapters.findIndex((c) => c.path === target.path);
      if (i < 0) return;
      if (i === chapterIndex) {
        if (target.fragment && webRef.current) {
          webRef.current.injectJavaScript(
            `window.__goToId(${JSON.stringify(target.fragment)});true;`);
        }
      } else {
        pendingFragment.current = target.fragment || null;
        setChapterIndex(i);
        setPage({ index: 0, count: 1 });
      }
    }
  }, [book, store, chapterIndex, chapter, save, chrome, showChrome, turn]);

  if (!store) return <View style={styles.center}><Text>読み込み中…</Text></View>;

  if (!book) {
    return (
      <View style={styles.screen}>
        <Text style={styles.title}>本棚</Text>
        <TouchableOpacity style={styles.bigButton} onPress={importBook}>
          <Text style={styles.bigButtonText}>＋ EPUBを取り込む</Text>
        </TouchableOpacity>
        <FlatList
          data={store.books || []}
          keyExtractor={(b) => b.id}
          ListEmptyComponent={<Text style={styles.empty}>まだ本がありません。EPUBを取り込んでください。</Text>}
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.bookRow} onPress={() => openBook(item)}>
              {item.coverUri && !failedCovers[item.id]
                ? <Image source={{ uri: item.coverUri }} style={styles.cover}
                    onError={() => setFailedCovers((f) => ({ ...f, [item.id]: true }))} />
                : <View style={[styles.cover, styles.coverFallback]}><Text style={styles.coverText} numberOfLines={4}>{item.title}</Text></View>}
              <View style={{ flex: 1 }}>
                <Text style={styles.bookTitle}>{item.title}</Text>
                <Text style={styles.bookAuthor}>{item.creator}</Text>
              </View>
            </TouchableOpacity>
          )}
        />
      </View>
    );
  }

  const marks = (store.bookmarks || {})[book.meta.id] || [];
  const highlights = (store.highlights || {})[book.meta.id] || [];
  const addMark = (kind) => {
    const entry = { chapterIndex, pageIndex: page.index, at: Date.now(),
      text: kind === 'highlight' ? selection : '', note: '' };
    const key = kind === 'highlight' ? 'highlights' : 'bookmarks';
    save({ ...store, [key]: { ...(store[key] || {}), [book.meta.id]: [...(store[key]?.[book.meta.id] || []), entry] } });
    if (kind === 'highlight' && selection && webRef.current) {
      webRef.current.injectJavaScript(
        `window.__highlight(${JSON.stringify(selection)});true;`);
    }
    setPanel(null);
  };
  const jumpToChapterPath = (path, fragment) => {
    const i = book.chapters.findIndex((c) => c.path === path);
    if (i >= 0) {
      if (i === chapterIndex && fragment && webRef.current) {
        webRef.current.injectJavaScript(
          `window.__goToId(${JSON.stringify(fragment)});true;`);
      } else {
        pendingFragment.current = fragment || null;
        setChapterIndex(i); setPage({ index: 0, count: 1 });
      }
    }
    setPanel(null);
  };

  return (
    <View style={[styles.readerScreen, { backgroundColor: theme.bg }]}>
      <View style={{ flex: 1 }}>
        <WebView ref={webRef} originWhitelist={['about:*', 'data:*']}
          source={{ html: readerHtml }}
          onMessage={onMessage} scrollEnabled={false}
          mixedContentMode="never" setSupportMultipleWindows={false}
          allowFileAccess={false} allowUniversalAccessFromFileURLs={false}
          onShouldStartLoadWithRequest={(req) =>
            req.url.startsWith('about:') || req.url.startsWith('data:')} />
        {flash && (
          <View style={styles.flash} pointerEvents="none">
            <Text style={styles.flashText}>{flash}</Text>
          </View>
        )}
        {chrome && (
          <View style={[styles.chromeTop, { backgroundColor: theme.bg }]}>
            <TouchableOpacity style={styles.barButton} onPress={() => setBook(null)}>
              <Text style={styles.barText}>本棚</Text></TouchableOpacity>
            <Text style={[styles.progressText, { color: theme.fg }]} numberOfLines={1}>
              {book.meta.title}　{prog.percent}%・章の残り{prog.pagesLeftInChapter}ページ（{page.index + 1}/{page.count}）
            </Text>
          </View>
        )}
        {chrome && (
          <View style={[styles.chromeBottom, { backgroundColor: theme.bg }]}>
            {[['目次', 'toc'], ['表示', 'settings'], ['しおり', 'marks'], ['検索', 'search']].map(([label, key]) => (
              <TouchableOpacity key={key} style={styles.barButton} onPress={() => setPanel(key)}>
                <Text style={styles.barText}>{label}</Text></TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.barButton} onPress={() => addMark('bookmark')}>
              <Text style={styles.barText}>＋しおり</Text></TouchableOpacity>
          </View>
        )}
      </View>

      <Modal visible={!!panel} animationType="slide" onRequestClose={() => setPanel(null)}>
        <View style={styles.screen}>
          <TouchableOpacity style={styles.bigButton} onPress={() => { setPanel(null); showChrome(); }}>
            <Text style={styles.bigButtonText}>閉じる</Text></TouchableOpacity>
          {panel === 'toc' && (
            <FlatList data={book.toc} keyExtractor={(t, i) => String(i)}
              ListEmptyComponent={<Text style={styles.empty}>目次がありません</Text>}
              renderItem={({ item }) => (
                <TouchableOpacity style={styles.bookRow} onPress={() => jumpToChapterPath(item.path, item.fragment)}>
                  <Text style={styles.bookTitle}>{item.label}</Text></TouchableOpacity>)} />
          )}
          {panel === 'settings' && (
            <ScrollView>
              <Text style={styles.label}>文字サイズ {settings.fontSize}</Text>
              <Slider minimumValue={12} maximumValue={32} step={1} value={settings.fontSize}
                onValueChange={(v) => save({ ...store, settings: { ...settings, fontSize: v } })} />
              <Text style={styles.label}>行間 {settings.lineHeight.toFixed(1)}</Text>
              <Slider minimumValue={1.2} maximumValue={2.6} step={0.1} value={settings.lineHeight}
                onValueChange={(v) => save({ ...store, settings: { ...settings, lineHeight: v } })} />
              <Text style={styles.label}>余白 {settings.margin}</Text>
              <Slider minimumValue={8} maximumValue={64} step={4} value={settings.margin}
                onValueChange={(v) => save({ ...store, settings: { ...settings, margin: v } })} />
              <Text style={styles.label}>書体</Text>
              <View style={styles.row}>
                {FONTS.map((f, i) => (
                  <TouchableOpacity key={f.name} style={styles.chip}
                    onPress={() => save({ ...store, settings: { ...settings, fontIndex: i } })}>
                    <Text style={styles.chipText}>{f.name}{settings.fontIndex === i ? ' ✓' : ''}</Text>
                  </TouchableOpacity>))}
              </View>
              <Text style={styles.label}>背景色</Text>
              <View style={styles.row}>
                {BACKGROUNDS.map((b, i) => (
                  <TouchableOpacity key={b.name} style={styles.chip}
                    onPress={() => save({ ...store, settings: { ...settings, bgIndex: i } })}>
                    <Text style={styles.chipText}>{b.name}{settings.bgIndex === i ? ' ✓' : ''}</Text>
                  </TouchableOpacity>))}
              </View>
              <Text style={styles.label}>自動ページ送り（秒、0で停止） {settings.autoSeconds}</Text>
              <Slider minimumValue={0} maximumValue={60} step={5} value={settings.autoSeconds}
                onValueChange={(v) => save({ ...store, settings: { ...settings, autoSeconds: v } })} />
            </ScrollView>
          )}
          {panel === 'marks' && (
            <ScrollView>
              <Text style={styles.label}>しおり</Text>
              {marks.map((m, i) => (
                <TouchableOpacity key={'b' + i} style={styles.bookRow} onPress={() => {
                  setPanel(null); showChrome();
                  if (m.chapterIndex === chapterIndex && webRef.current) {
                    webRef.current.injectJavaScript(`window.__go(${m.pageIndex});true;`);
                  } else {
                    setChapterIndex(m.chapterIndex); setPage({ index: m.pageIndex, count: 1 });
                  }
                }}><Text style={styles.bookTitle}>章{m.chapterIndex + 1}・ページ{m.pageIndex + 1}</Text></TouchableOpacity>))}
              <Text style={styles.label}>ハイライト・メモ</Text>
              {highlights.map((h, i) => (
                <View key={'h' + i} style={styles.bookRow}>
                  <Text style={styles.bookTitle}>{h.text}</Text>
                  <TextInput style={styles.noteInput} placeholder="メモ" defaultValue={h.note}
                    onEndEditing={(e) => {
                      const next = highlights.slice();
                      next[i] = { ...h, note: e.nativeEvent.text };
                      save({ ...store, highlights: { ...(store.highlights || {}), [book.meta.id]: next } });
                    }} />
                </View>))}
            </ScrollView>
          )}
          {panel === 'search' && (
            <View style={{ flex: 1 }}>
              <TextInput style={styles.searchInput} placeholder="本文を検索" value={query}
                onChangeText={setQuery} returnKeyType="search"
                onSubmitEditing={() => setResults(epub.searchChapters(book.chapters, query))} />
              <TouchableOpacity style={styles.bigButton}
                onPress={() => setResults(epub.searchChapters(book.chapters, query))}>
                <Text style={styles.bigButtonText}>検索</Text></TouchableOpacity>
              <FlatList data={results} keyExtractor={(r, i) => String(i)}
                renderItem={({ item }) => (
                  <TouchableOpacity style={styles.bookRow} onPress={() => {
                    pendingSearch.current = query;
                    setChapterIndex(item.chapterIndex); setPage({ index: 0, count: 1 }); setPanel(null);
                    if (item.chapterIndex === chapterIndex && webRef.current) {
                      webRef.current.injectJavaScript(
                        `window.__goToText(${JSON.stringify(query)});true;`);
                    }
                  }}><Text>章{item.chapterIndex + 1}：{item.snippet}</Text></TouchableOpacity>)} />
            </View>
          )}
          {panel === 'selection' && (
            <View>
              <Text style={styles.label}>「{selection}」</Text>
              <TouchableOpacity style={styles.bigButton} onPress={() => addMark('highlight')}>
                <Text style={styles.bigButtonText}>ハイライト・メモに追加</Text></TouchableOpacity>
              <TouchableOpacity style={styles.bigButton} onPress={() => {
                if (EpubDict && EpubDict.showDictionary) EpubDict.showDictionary(selection);
                else Alert.alert('辞書', 'このビルドでは辞書モジュールが有効になっていません');
                setPanel(null);
              }}><Text style={styles.bigButtonText}>辞書で引く</Text></TouchableOpacity>
            </View>
          )}
        </View>
      </Modal>

      <Modal visible={!!imageUri} transparent onRequestClose={() => setImageUri(null)}>
        <TouchableOpacity style={styles.imageModal} onPress={() => setImageUri(null)}>
          <Image source={{ uri: imageUri }} style={styles.fullImage} resizeMode="contain" />
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingTop: 56, paddingHorizontal: 16, backgroundColor: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 28, fontWeight: 'bold', marginBottom: 16 },
  bigButton: { backgroundColor: '#1a5fb4', borderRadius: 12, paddingVertical: 18,
    alignItems: 'center', marginBottom: 16 },
  bigButtonText: { color: '#fff', fontSize: 20, fontWeight: 'bold' },
  empty: { fontSize: 17, color: '#666', marginTop: 24 },
  bookRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: '#ddd' },
  cover: { width: 56, height: 80, borderRadius: 4, marginRight: 14 },
  coverFallback: { backgroundColor: '#e8e8e8', alignItems: 'center', justifyContent: 'center' },
  coverText: { color: '#888', fontWeight: 'bold' },
  bookTitle: { fontSize: 19 },
  bookAuthor: { fontSize: 15, color: '#666', marginTop: 4 },
  readerBar: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8 },
  barButton: { paddingVertical: 14, paddingHorizontal: 16, backgroundColor: '#eee',
    borderRadius: 10, marginRight: 8 },
  barText: { fontSize: 17, fontWeight: 'bold' },
  progressText: { flex: 1, fontSize: 15 },
  tapZone: { position: 'absolute', top: 0, bottom: 0, width: '30%', zIndex: 2 },
  centerZone: { position: 'absolute', top: 0, bottom: 0, left: '30%', right: '30%', zIndex: 2 },
  readerScreen: { flex: 1 },
  chromeTop: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3,
    flexDirection: 'row', alignItems: 'center', paddingTop: 52, paddingHorizontal: 12, paddingBottom: 8 },
  chromeBottom: { position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 3,
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10 },
  flash: { position: 'absolute', top: '45%', left: 0, right: 0, zIndex: 4, alignItems: 'center' },
  flashText: { fontSize: 44, color: 'rgba(128,128,128,0.55)', fontWeight: 'bold' },
  label: { fontSize: 18, fontWeight: 'bold', marginTop: 20, marginBottom: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: { paddingVertical: 14, paddingHorizontal: 20, backgroundColor: '#eee',
    borderRadius: 10, marginRight: 10, marginBottom: 10 },
  chipText: { fontSize: 18 },
  searchInput: { borderWidth: 1, borderColor: '#bbb', borderRadius: 10,
    padding: 16, fontSize: 19, marginBottom: 12 },
  noteInput: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 10,
    fontSize: 16, marginTop: 8, minWidth: 220 },
  imageModal: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center' },
  fullImage: { width: '100%', height: '100%' },
});
