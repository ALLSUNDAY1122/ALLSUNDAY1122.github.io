// EPUB offline reader (Kindle-equivalent reading features, no network).
// v2 (2026-12-29): stride=textWidth, file:// resources, generation control,
// reload cap, fixed-layout RN image branch, permanent back. Legacy flag kept.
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
import { unzip, unzipSync, strFromU8 } from 'fflate';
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
const DEFAULT_SETTINGS = { fontSize: 18, lineHeight: 1.8, margin: M.side, bgIndex: 0, fontIndex: 0, autoSeconds: 0, brightness: 1, legacyPaging: false };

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
const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));
// Chunked conversions: a fixed-layout book (162 page images) froze the
// JS thread when every image was base64-encoded synchronously.
// Yield to the event loop whenever the time budget is spent so the
// UI stays responsive during extraction.
async function bytesToBase64Async(bytes) {
  const parts = [];
  let lastYield = Date.now();
  for (const r of epub.base64ChunkRanges(bytes.length, 49152)) {
    parts.push(bytesToBase64(bytes.subarray(r.start, r.end)));
    if (epub.shouldYield(lastYield, Date.now(), 8)) {
      await yieldToUi(); lastYield = Date.now();
    }
  }
  return parts.join('');
}
async function base64ToBytesAsync(b64) {
  const clean = String(b64).replace(/[^A-Za-z0-9+/=]/g, '');
  const SLICE = 4 * 16384; // multiple of 4 chars = whole base64 groups
  const chunks = [];
  let total = 0, lastYield = Date.now();
  for (let i = 0; i < clean.length; i += SLICE) {
    const part = base64ToBytes(clean.slice(i, i + SLICE));
    chunks.push(part); total += part.length;
    if (epub.shouldYield(lastYield, Date.now(), 8)) {
      await yieldToUi(); lastYield = Date.now();
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
// Async unzip (fflate decompresses in chunks / worker where available)
// with a synchronous fallback; unzipSync alone blocked on large books.
function unzipAsync(bytes) {
  return new Promise((resolve, reject) => {
    try {
      unzip(bytes, (err, files) => (err ? reject(err) : resolve(files)));
    } catch (e) {
      try { resolve(unzipSync(bytes)); } catch (e2) { reject(e2); }
    }
  });
}
async function loadStore() {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      // Build17: legacy metadata stored absolute file:// URIs; the iOS
      // container UUID can change on update, killing those paths.
      // Migrate to documentDirectory-relative paths and clear cover
      // failure flags that may only reflect the dead container.
      const mig = epub.migrateBookMetaPaths(parsed.books || []);
      if (mig.changed) {
        const failedCovers = { ...(parsed.failedCovers || {}) };
        mig.changedIds.forEach((id) => { delete failedCovers[id]; });
        const next = { ...parsed, books: mig.books, failedCovers };
        AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => {});
        return next;
      }
      return parsed;
    }
  } catch (e) { /* fall through */ }
  return { books: [], settings: DEFAULT_SETTINGS, positions: {}, bookmarks: {}, highlights: {} };
}
// Current-container URI for a stored relative path (or a legacy
// absolute URI, via its books/... tail). Never use a stored absolute
// URI directly.
function bookUri(stored) {
  return epub.resolveBookUri(FileSystem.documentDirectory, stored);
}
function coverUriFor(meta) {
  if (!meta) return null;
  return bookUri(meta.coverPath || meta.coverUri) ||
    (meta.id ? BOOKS_DIR + meta.id + '/cover.jpg' : null);
}

// v2 resources: extract the EPUB once into the book directory and serve
// chapter HTML/images via file:// (base64 inlining abolished). Paths are
// validated; extraction is atomic-ish via a completion marker written last.
const extractionJobs = new Map(); // extractDir -> background Promise
async function writeExtractedEntry(files, extractDir, entry) {
  const data = files[entry.name];
  const dest = extractDir + entry.dest;
  const dir = dest.slice(0, dest.lastIndexOf('/') + 1);
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  await FileSystem.writeAsStringAsync(dest, await bytesToBase64Async(data),
    { encoding: FileSystem.EncodingType.Base64 });
}
// opts.priorityPaths: written first, in order (spine, then page
// images). opts.awaitPaths: only these are awaited; the remainder
// extracts in the background (fixed-layout books: spine + first page
// images are enough to start reading; the marker is written only
// when the background pass finishes, so an interrupted pass is
// retried on next open). Without awaitPaths everything is awaited.
async function extractBookFiles(files, extractDir, requiredPaths, opts) {
  const options = opts || {};
  await FileSystem.makeDirectoryAsync(extractDir, { intermediates: true });
  // Invalidate any previous completion marker first: if this repair is
  // interrupted, the next open must not trust a stale marker.
  await FileSystem.deleteAsync(extractDir + '.extract-complete',
    { idempotent: true }).catch(() => {});
  const plan = epub.extractPlan(Object.keys(files), requiredPaths || []);
  let expanded = 0;
  for (const entry of plan.entries) {
    expanded += files[entry.name].length;
    if (expanded > 500 * 1024 * 1024) throw new Error('EPUB展開サイズが大きすぎます');
  }
  const ordered = epub.extractionOrder(plan.entries,
    options.priorityPaths || requiredPaths || []);
  const awaitSet = options.awaitPaths
    ? new Set(options.awaitPaths.map((p) => epub.normalizeEpubPath(p)))
    : null;
  const awaited = awaitSet ? ordered.filter((e) => awaitSet.has(e.dest)) : ordered;
  const rest = awaitSet ? ordered.filter((e) => !awaitSet.has(e.dest)) : [];
  let lastYield = Date.now();
  for (const entry of awaited) {
    await writeExtractedEntry(files, extractDir, entry);
    if (epub.shouldYield(lastYield, Date.now(), 8)) {
      await yieldToUi(); lastYield = Date.now();
    }
  }
  // Verify required (spine) files actually landed with the right size
  // before claiming completion; a silent short write must not be
  // sealed by the marker.
  let bad = await verifyExtracted(files, extractDir, requiredPaths || []);
  let stillBad = bad.missingOnDisk.concat(bad.sizeMismatch)
    .filter((path) => !plan.missing.includes(path));
  if (stillBad.length) {
    // One rewrite pass for just the failed entries (transient short
    // writes), then verify again before giving up to the fallback.
    const byDest = {};
    plan.entries.forEach((e) => { byDest[e.dest] = e; });
    for (const path of stillBad) {
      const entry = byDest[epub.normalizeEpubPath(path)];
      if (entry) await writeExtractedEntry(files, extractDir, entry)
        .catch(() => {});
    }
    bad = await verifyExtracted(files, extractDir, requiredPaths || []);
    stillBad = bad.missingOnDisk.concat(bad.sizeMismatch)
      .filter((path) => !plan.missing.includes(path));
  }
  if (stillBad.length)
    throw new Error('EPUB展開に失敗しました: ' + stillBad.join(', ') +
      (bad.details && bad.details.length
        ? ' [' + bad.details.slice(0, 3).join('; ') + ']' : ''));
  const writeMarker = () => FileSystem.writeAsStringAsync(
    extractDir + '.extract-complete',
    JSON.stringify({ v: 2, files: plan.entries.length, bytes: expanded }));
  if (rest.length) {
    const job = (async () => {
      for (const entry of rest) {
        await writeExtractedEntry(files, extractDir, entry);
        await yieldToUi(); // never monopolise the JS thread
      }
      await writeMarker();
    })().catch(() => {}).finally(() => {
      if (extractionJobs.get(extractDir) === job)
        extractionJobs.delete(extractDir);
    });
    extractionJobs.set(extractDir, job);
  } else {
    await writeMarker();
  }
  return plan;
}
// Check required paths on disk against the zip contents we already
// hold in memory (existence + exact size).
async function verifyExtracted(files, extractDir, requiredPaths) {
  const plan = epub.extractPlan(Object.keys(files), requiredPaths || []);
  const byDest = {};
  plan.entries.forEach((e) => { byDest[e.dest] = e; });
  const missingOnDisk = [], sizeMismatch = [], details = [];
  for (const req of requiredPaths || []) {
    const norm = epub.normalizeEpubPath(req);
    const entry = norm ? byDest[norm] : null;
    if (!entry) continue; // absent from zip: reported via plan.missing
    const info = await FileSystem.getInfoAsync(extractDir + norm)
      .catch(() => null);
    if (!info || !info.exists) {
      missingOnDisk.push(req);
      details.push(req + ': missing on disk, zip ' +
        files[entry.name].length + 'B');
    } else if (info.size !== files[entry.name].length) {
      sizeMismatch.push(req);
      details.push(req + ': disk ' + info.size + 'B != zip ' +
        files[entry.name].length + 'B');
    }
  }
  return { missingOnDisk, sizeMismatch, missingInZip: plan.missing, details };
}
// Self-heal on open: the marker alone is not proof of completeness.
// If any spine file is missing/truncated on disk (partial extraction,
// storage cleanup, older build), re-extract from the stored book.epub
// contents instead of failing every chapter read forever.
async function ensureExtracted(meta, files, requiredPaths, opts) {
  const extractDir = BOOKS_DIR + meta.id + '/extracted/';
  const marker = await FileSystem.getInfoAsync(extractDir + '.extract-complete')
    .catch(() => null);
  const check = await verifyExtracted(files, extractDir, requiredPaths || []);
  const decision = epub.needsReextract({
    markerExists: !!(marker && marker.exists), ...check });
  let repaired = false;
  // A background pass for this book is already running: spine files
  // are verified above, so do not start a duplicate extraction.
  if (decision.reextract && !extractionJobs.has(extractDir)) {
    await extractBookFiles(files, extractDir, requiredPaths || [], opts);
    repaired = true;
  }
  return { extractDir, repaired, missingInZip: check.missingInZip,
    pending: extractionJobs.has(extractDir) };
}
// Repair path for a chapter read failure mid-reading: reload the
// stored EPUB (path re-derived from the book id, never a stored
// absolute URI) and force re-extraction, then let the caller retry.
async function repairExtraction(meta, requiredPaths) {
  const extractDir = BOOKS_DIR + meta.id + '/extracted/';
  const running = extractionJobs.get(extractDir);
  if (running) await running; // finish background pass before forcing
  const b64 = await FileSystem.readAsStringAsync(
    BOOKS_DIR + meta.id + '/book.epub',
    { encoding: FileSystem.EncodingType.Base64 });
  const files = await unzipAsync(await base64ToBytesAsync(b64));
  const plan = await extractBookFiles(files, extractDir, requiredPaths || []);
  return { extractDir, files, missingInZip: plan.missing };
}
// Direct-from-zip fallback (Build20): when extraction or its
// verification fails, read chapter XHTML and images straight from
// the zip entries held in memory. No extracted file is consulted,
// so a broken extraction can no longer make the book unopenable.
async function loadZipFiles(meta) {
  const b64 = await FileSystem.readAsStringAsync(
    BOOKS_DIR + meta.id + '/book.epub',
    { encoding: FileSystem.EncodingType.Base64 });
  const files = await unzipAsync(await base64ToBytesAsync(b64));
  return { files, index: epub.zipIndex(Object.keys(files)) };
}
function zipBytes(files, index, path) {
  const name = epub.zipEntryFor(index, path);
  return name && files[name] ? files[name] : null;
}
async function directDataUri(files, index, path) {
  const data = zipBytes(files, index, path);
  if (!data) return null;
  return 'data:' + epub.mimeForPath(path) + ';base64,' +
    (await bytesToBase64Async(data));
}
async function directChapterXhtml(files, index, chapterPath) {
  const data = zipBytes(files, index, chapterPath);
  if (!data) throw new Error('EPUB内に章ファイルがありません: ' + chapterPath);
  const xhtml = strFromU8(data);
  const refs = epub.resourceRefsInChapter(xhtml, chapterPath);
  if (!refs.length) return xhtml;
  const dataUriByPath = {};
  for (const ref of refs) {
    const uri = await directDataUri(files, index, ref);
    if (uri) dataUriByPath[ref] = uri;
  }
  return epub.applyDataUris(xhtml, chapterPath, dataUriByPath);
}

// Extracted mode: chapter images referenced by relative path cannot load
// as file subresources inside the HTML WebView (allowFileAccessFromFileURLs
// is off), so every <img> errored and the error overlay covered the body
// for the whole chapter (インザメガチャーチ). Inline them as data URIs
// with a hard cap instead; oversized/missing images are skipped and the
// in-page error handler hides them without blocking reading.
async function extractedChapterXhtml(extractDir, chapterPath) {
  const rel = epub.normalizeEpubPath(chapterPath) || chapterPath;
  const xhtml = await FileSystem.readAsStringAsync(extractDir + rel);
  const refs = epub.resourceRefsInChapter(xhtml, chapterPath);
  if (!refs.length) return xhtml;
  const dataUriByPath = {};
  let total = 0;
  for (const ref of refs) {
    try {
      const info = await FileSystem.getInfoAsync(extractDir + ref);
      if (!info.exists || !info.size || info.size > 4 * 1024 * 1024
          || total + info.size > 12 * 1024 * 1024) continue;
      const b64 = await FileSystem.readAsStringAsync(extractDir + ref,
        { encoding: FileSystem.EncodingType.Base64 });
      dataUriByPath[ref] = 'data:' + epub.mimeForPath(ref) + ';base64,' + b64;
      total += info.size;
    } catch (e) { /* skip: hidden in-page, reading continues */ }
  }
  return epub.applyDataUris(xhtml, chapterPath, dataUriByPath);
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
  const [readerError, setReaderError] = useState(null); // {title, detail}
  const [fixedImageError, setFixedImageError] = useState(false);
  const [chapterHtml, setChapterHtml] = useState({ key: '', xhtml: '' });
  const [directFixedUri, setDirectFixedUri] = useState({ key: '', uri: null });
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
  const genRef = useRef(0); // v2: move generation, only newest commits
  const reloadTimesRef = useRef([]); // v2: content-process reload cap
  const heavyTokenRef = useRef(0); // v2: one heavy job (open/extract)
  const fixedTouchRef = useRef(null);
  const nextGen = () => { genRef.current = epub.nextGeneration(genRef.current); return genRef.current; };

  useEffect(() => { loadStore().then(setStore); }, []);
  const stateRef = useRef({});
  stateRef.current = { store, book, chapterIndex, page };
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'background' && st !== 'inactive') return;
      const { store: s2, book: b2, chapterIndex: ci, page: pg } = stateRef.current;
      if (!s2) return;
      const next = b2 ? { ...s2, positions: { ...(s2.positions || {}),
        [b2.meta.id]: epub.anchorPosition(b2.meta.id, b2.chapters, ci,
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
      const files = await unzipAsync(await base64ToBytesAsync(b64));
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
      await ensureExtracted({ id }, files,
        opf.spine.filter((sp) => sp.linear).map((sp) => sp.path))
        .catch(() => {}); // open retries with verification
      let coverPath = null;
      if (opf.cover && files[opf.cover] && epub.isRenderableCover(opf.cover)) {
        coverPath = 'books/' + id + '/cover.' + epub.coverExtension(opf.cover);
        await FileSystem.writeAsStringAsync(bookUri(coverPath),
          bytesToBase64(files[opf.cover]),
          { encoding: FileSystem.EncodingType.Base64 });
      }
      const meta = { id, title: opf.title, creator: opf.creator, coverPath, addedAt: Date.now() };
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
    const heavy = ++heavyTokenRef.current; // supersede any older open
    try {
      const b64 = await FileSystem.readAsStringAsync(BOOKS_DIR + meta.id + '/book.epub',
        { encoding: FileSystem.EncodingType.Base64 });
      const files = await unzipAsync(await base64ToBytesAsync(b64));
      const text = (p) => (files[p] ? strFromU8(files[p]) : null);
      const opfPath = epub.parseContainer(text('META-INF/container.xml'));
      const opf = epub.parseOpf(text(opfPath), opfPath);
      const spine = opf.spine.filter((sp) => sp.linear);
      const spinePaths = spine.map((sp) => sp.path);
      const metaFixed = epub.isFixedLayout(text(opfPath));
      const sample = spine.slice(0, 12).map((sp) => {
        const x = text(sp.path) || '';
        return { hasImage: !!epub.extractFixedImagePath(x, sp.path),
          textLength: epub.stripHtml(x).length };
      });
      const override = store && store.fixedOverrides
        ? store.fixedOverrides[meta.id] : null;
      const fixedLayout = epub.fixedLayoutDecision(metaFixed, sample, override);
      // Fixed-layout (image) books: await only spine + first page
      // images, extract the remaining pages in the background in
      // page order. Awaiting all 162 images froze the reader.
      const fixedImagePaths = fixedLayout
        ? spine.map((sp) => epub.extractFixedImagePath(text(sp.path) || '', sp.path))
            .filter(Boolean)
        : [];
      // Extraction failure must not block opening: fall back to
      // reading directly from the zip entries (Build20).
      let ensured = null, directReason = null;
      try {
        ensured = await ensureExtracted(meta, files, spinePaths,
          fixedLayout ? {
            priorityPaths: spinePaths.concat(fixedImagePaths),
            awaitPaths: spinePaths.concat(fixedImagePaths.slice(0, 3)),
          } : { priorityPaths: spinePaths });
      } catch (e) {
        directReason = String((e && e.message) || e);
        console.warn('extraction failed, direct-from-zip fallback:', directReason);
      }
      const extractDir = ensured ? ensured.extractDir
        : BOOKS_DIR + meta.id + '/extracted/';
      if (heavy !== heavyTokenRef.current) return; // cancelled by newer open
      // Keep text + metadata only; chapter XHTML is loaded lazily from the
      // extracted directory (no all-chapter base64 / XHTML retention).
      const chapters = [];
      for (let i = 0; i < spine.length; i++) {
        const sp = spine[i];
        const xhtml = text(sp.path) || '';
        const fixedImagePath = epub.extractFixedImagePath(xhtml, sp.path);
        const txt = epub.stripHtml(xhtml);
        chapters.push({ id: sp.id, path: sp.path, xhtml: '', text: txt,
          imageOnly: fixedLayout ? !!fixedImagePath : epub.isImageOnlyChapter(xhtml),
          fixedImagePath, hasImage: !!fixedImagePath });
        if (i % 20 === 19) await yieldToUi();
      }
      if (!chapters.length) throw new Error('本文（spine）が空のEPUBです');
      let toc = [];
      if (opf.navPath && text(opf.navPath)) toc = epub.parseNavToc(text(opf.navPath), opf.navPath);
      else if (opf.ncxPath && text(opf.ncxPath)) toc = epub.parseNcxToc(text(opf.ncxPath), opf.ncxPath);
      toc = epub.cleanToc(toc, chapters.map((c) => c.path));
      if (opf.cover && files[opf.cover] && epub.isRenderableCover(opf.cover)) {
        let coverOk = false;
        const currentCoverUri = coverUriFor(meta);
        if (currentCoverUri && epub.isRenderableCover(currentCoverUri) &&
            !store.failedCovers?.[meta.id]) {
          const info = await FileSystem.getInfoAsync(currentCoverUri).catch(() => null);
          coverOk = !!(info && info.exists && info.size > 0);
        }
        if (!coverOk) {
          const coverPath = 'books/' + meta.id + '/cover.' +
            epub.coverExtension(opf.cover);
          await FileSystem.writeAsStringAsync(bookUri(coverPath),
            bytesToBase64(files[opf.cover]),
            { encoding: FileSystem.EncodingType.Base64 }).catch(() => {});
          const failedCovers = { ...(store.failedCovers || {}) };
          delete failedCovers[meta.id];
          save({ ...store, failedCovers,
            books: (store.books || []).map((b) => {
              if (b.id !== meta.id) return b;
              const next = { ...b, coverPath };
              delete next.coverUri; // never persist absolute URIs
              return next;
            }) });
        }
      }
      const vertical = fixedLayout ? false
        : epub.isVertical(opf, spine.slice(0, 8).map((sp) => text(sp.path) || ''));
      const mig = epub.migrateStore(store, { [meta.id]: chapters });
      if (!mig.alreadyMigrated) save(mig.store);
      const pos = (mig.store.positions || {})[meta.id];
      const loc = pos && epub.isCanonicalPosition(pos)
        ? epub.restoreFraction(chapters, pos) : null;
      initialPage.current = 0;
      pendingFraction.current = loc ? loc.fractionInChapter : null;
      hasPendingStart.current = true;
      pageRef.current = { index: 0, count: 1 };
      lastSavedPage.current = '';
      reloadTimesRef.current = [];
      setReaderError(null); setFixedImageError(false);
      setBook({ meta, chapters, toc, vertical, fixedLayout, extractDir,
        direct: !!directReason, directReason,
        zipFiles: directReason ? files : null,
        zipIndex: directReason ? epub.zipIndex(Object.keys(files)) : null });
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
  const chapterKey = book && chapter ? book.meta.id + ':' + chapter.path : '';
  const isFixedImagePage = !!(book && book.fixedLayout && chapter && chapter.fixedImagePath);
  useEffect(() => {
    setFixedImageError(false);
    if (!book || !chapter || isFixedImagePage) return undefined;
    let cancelled = false;
    const rel = epub.normalizeEpubPath(chapter.path) || chapter.path;
    const show = (xhtml) => { if (!cancelled) {
      setReaderError(null); setChapterHtml({ key: chapterKey, xhtml }); } };
    if (book.direct && book.zipFiles) {
      // Direct-from-zip: no extracted file is consulted.
      directChapterXhtml(book.zipFiles, book.zipIndex, chapter.path)
        .then(show)
        .catch((e) => { if (!cancelled) setReaderError(
          { title: '章を読み込めませんでした',
            detail: String((e && e.message) || e) }); });
      return () => { cancelled = true; };
    }
    extractedChapterXhtml(book.extractDir, chapter.path)
      .then(show)
      .catch(async (firstError) => {
        // Self-heal once: re-extract from the stored book.epub and
        // retry. If re-extraction itself fails, fall back to
        // reading directly from the zip instead of erroring.
        try {
          const repaired = await repairExtraction(book.meta,
            book.chapters.map((c) => c.path));
          if (repaired.missingInZip.includes(chapter.path))
            throw new Error('EPUB内に章ファイルがありません: ' + chapter.path);
          show(await extractedChapterXhtml(
            repaired.extractDir, chapter.path));
        } catch (repairError) {
          try {
            const { files, index } = await loadZipFiles(book.meta);
            const xhtml = await directChapterXhtml(files, index, chapter.path);
            if (!cancelled)
              setBook((prev) => (prev && prev.meta.id === book.meta.id
                ? { ...prev, direct: true,
                    directReason: String((repairError && repairError.message) || repairError),
                    zipFiles: files, zipIndex: index }
                : prev));
            show(xhtml);
          } catch (e) {
            if (!cancelled) setReaderError(
              { title: '章を読み込めませんでした',
                detail: String((e && e.message) || e) +
                  '（初回エラー: ' +
                  String((firstError && firstError.message) || firstError) + '）' });
          }
        }
      });
    return () => { cancelled = true; };
    // reloadKey: the reader-error retry button must re-read the
    // chapter file, not only remount the WebView.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterKey, isFixedImagePage, reloadKey]);
  // Fixed pages: keep only current +/-1 decoded (prefetch neighbours).
  useEffect(() => {
    if (!book || !book.fixedLayout || book.direct) return;
    [safeChapterIndex - 1, safeChapterIndex + 1].forEach((i) => {
      const c = book.chapters[i];
      if (c && c.fixedImagePath)
        Image.prefetch(encodeURI(book.extractDir + c.fixedImagePath)).catch(() => {});
    });
  }, [book, safeChapterIndex]);
  // Fixed-layout page image in direct mode: data URI from the zip.
  useEffect(() => {
    if (!book || !chapter || !isFixedImagePage || !book.direct || !book.zipFiles)
      return undefined;
    let cancelled = false;
    directDataUri(book.zipFiles, book.zipIndex, chapter.fixedImagePath)
      .then((uri) => { if (!cancelled) {
        setDirectFixedUri({ key: chapterKey, uri });
        if (!uri) setFixedImageError(true);
      } })
      .catch(() => { if (!cancelled) setFixedImageError(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterKey, isFixedImagePage, book && book.direct]);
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
    const loadedXhtml = chapterHtml.key === chapterKey ? chapterHtml.xhtml : '';
    const rawBody = (loadedXhtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [])[1] || loadedXhtml;
    const body = loadedXhtml ? epub.sanitizeHtml(rawBody)
      : '<p>読み込み中…</p>'; // never a silent blank page
    const imageOnly = book.fixedLayout ? !!chapter.fixedImagePath
      : chapter.imageOnly;
    const vertical = book.vertical && !imageOnly;
    const pitch = epub.linePitch(settings.fontSize, settings.lineHeight);
    const lm = epub.layoutMargins(W, side, settings.fontSize, settings.lineHeight, vertical, null);
    const startSide = lm.start, endSide = lm.end;
    // v2 new paging: vertical stride == visible text width. The old
    // stride=W skipped ~3 columns per page; legacyPaging restores it.
    const stride = vertical && !settings.legacyPaging ? lm.textWidth : W;
    const FOOTER_RESERVE = 30; // footer never overlaps the last text line
    const usableH = Math.max(pitch, H - M.top - M.bottom - FOOTER_RESERVE);
    const linesH = epub.linesPerPage(usableH, settings.fontSize, settings.lineHeight);
    const textH = linesH * pitch; // exact multiple of pitch: no cut line
    const colW = Math.max(50, vertical ? lm.textWidth : W - startSide - endSide);
    // Hide adjacent-page lines inside the fixed side margins, at rest
    // and mid-transition (they read as duplicated/overlapping text).
    // No clip-path in new paging (layer promotion); RN margin overlays
    // hide adjacent lines instead. Legacy route keeps clip insets.
    const clip = imageOnly || !settings.legacyPaging
      ? { top: 0, right: 0, bottom: 0, left: 0 }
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

${imageOnly ? `#content svg{max-width:${colW}px;max-height:${textH}px;}` : ''}
ruby rt{font-size:0.5em;line-height:1;}
.tcy{text-combine-upright:all;-webkit-text-combine:horizontal;}
mark{background:#ffe58a;color:#1a1a1a;}
</style></head><body><div id="wrap"><div id="content">${body}</div></div>
<script>
var vertical=${vertical ? 'true' : 'false'};
var stridePx=${stride};var textWidthPx=${lm.textWidth};var pitchPx=${pitch};var fixedLayout=${book.fixedLayout ? 'true' : 'false'};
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
  if(typeof applyWindow==='function')applyWindow();
  if(notify!==false&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'page',index:pageIndex,count:n,
      gen:(typeof window.__gen==='number'?window.__gen:null),stride:stridePx,
      textWidth:textWidthPx,pitch:pitchPx,vertical:vertical}));
  }
}
var blockRanges=null;
function buildBlockRanges(){
  var c=document.getElementById('content');
  var kids=Array.prototype.slice.call(c.children);
  if(kids.length===1&&kids[0].children.length>20)
    kids=Array.prototype.slice.call(kids[0].children);
  if(kids.length<20){blockRanges=null;return;}
  var cr=c.getBoundingClientRect();
  blockRanges=kids.map(function(el){
    var er=el.getBoundingClientRect();
    var a=vertical?(cr.right-er.right):(er.left-cr.left);
    var b=vertical?(cr.right-er.left):(er.right-cr.left);
    return {el:el,from:Math.floor(Math.min(a,b)/stridePx),
      to:Math.floor(Math.max(a,b)/stridePx)};
  });
}
// Paint only blocks near the current page. The whole chapter is one huge
// max-content layer (269 screens for a long chapter); rasterizing all of
// it on a slider jump terminated the content process. visibility:hidden
// keeps layout/pageCount identical while skipping paint of far blocks.
function applyWindow(){
  if(!blockRanges)return;
  var lo=pageIndex-2,hi=pageIndex+3;
  for(var i=0;i<blockRanges.length;i++){
    var r=blockRanges[i];
    var vis=(r.to>=lo&&r.from<=hi)?'visible':'hidden';
    if(r.el.style.visibility!==vis)r.el.style.visibility=vis;
  }
}
function layout(){
  buildBlockRanges();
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
  if(!fixedLayout&&e.target&&e.target.tagName==='IMG'&&window.ReactNativeWebView){
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'image',src:e.target.src}));return;}
  if(String(window.getSelection()||'').trim())return;
  if(window.ReactNativeWebView){
    var x=e.clientX/window.innerWidth;
    var side2=x<0.3?'left':(x>0.7?'right':'center');
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'tap',side:side2}));
  }
});
document.addEventListener('error',function(e){
  if(e.target&&(e.target.tagName==='IMG'||e.target.tagName==='image')){
    e.target.style.display='none';}
},true);
// Lazy/decode-async images: a long chapter must not decode every image
// up front (memory pressure on slider jumps).
document.querySelectorAll('img').forEach(function(im){
  im.loading='lazy';im.decoding='async';});
setTimeout(function(){var c=document.getElementById('content');if(c)c.style.visibility='visible';},3000);
requestAnimationFrame(function(){requestAnimationFrame(function(){highlights.forEach(function(t){window.__highlight(t);});layout();document.getElementById('content').style.visibility='visible';});});
</script></body></html>`;
    // NOTE: `store` must not be a dependency here. Saving the reading
    // position on every page message changed `store`, regenerated the
    // HTML and reloaded the WebView, looping until it crashed on jump.
  // Primitive deps only: object identities (settings/theme) must never
  // trigger an HTML regeneration / WebView reload by themselves.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, chapter, chapterHtml, chapterKey, settings.fontSize, settings.lineHeight,
    settings.fontIndex, settings.legacyPaging,
    theme.bg, theme.fg, W, H, side, highlightKey, reduceMotion]);

  const readerHtml = useMemo(() => {
    // Chapter XHTML loads lazily from the extracted directory; do not
    // consume the pending start on the placeholder build.
    if (book && chapter && !isFixedImagePage && chapterHtml.key !== chapterKey)
      return buildHtml(0, null);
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
  }, [buildHtml, book, chapter, isFixedImagePage, chapterHtml, chapterKey]);

  const goChapter = useCallback((i, fraction, pageIdx) => {
    // Same chapter: move inside the mounted WebView. Reloading the HTML
    // for this (the old accidental behavior) is what looped/crashed.
    const curBook = stateRef.current.book;
    const targetCi = curBook ? epub.clampIndex(i, curBook.chapters.length) : -1;
    if (curBook && targetCi >= 0 && targetCi === stateRef.current.chapterIndex
        && webRef.current) {
      hasPendingStart.current = false; pendingFraction.current = null;
      const gen = nextGen();
      if (fraction != null)
        webRef.current.injectJavaScript(
          `window.__gen=${gen};window.__goFraction(${epub.clamp01(fraction)});true;`);
      else
        webRef.current.injectJavaScript(
          `window.__gen=${gen};window.__go(${Math.max(0, Math.floor(Number(pageIdx)) || 0)});true;`);
      return;
    }
    nextGen();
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
    if (book.fixedLayout) { // one spine document = one page
      const target = chapterIndex + dir;
      if (target >= 0 && target < book.chapters.length) goChapter(target, 0, 0);
      return;
    }
    const nextPage = page.index + dir;
    if (nextPage >= page.count && chapterIndex < book.chapters.length - 1) goChapter(chapterIndex + 1, 0, 0);
    else if (nextPage < 0 && chapterIndex > 0) goChapter(chapterIndex - 1, null, 9999);
    else if (webRef.current) { const gen = nextGen();
      webRef.current.injectJavaScript(`window.__gen=${gen};` + (dir > 0 ? 'window.__next();true;' : 'window.__prev();true;')); }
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
    if (loc.chapterIndex === chapterIndex && webRef.current) { const gen = nextGen();
      webRef.current.injectJavaScript(
        `window.__gen=${gen};window.__goFraction(${epub.clamp01(loc.fractionInChapter)});true;`); }
    else goChapter(loc.chapterIndex, loc.fractionInChapter, 0);
    } catch (e) { /* never let a jump take the reader down */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, chapterIndex, page.index, chapter, fracInChapter, goChapter]);

  const onMessage = useCallback((event) => {
    let msg;
    try { msg = JSON.parse(event.nativeEvent.data); } catch (e) { return; }
    if (msg.type === 'page') {
      if (epub.isStaleAck(msg.gen, genRef.current)) return; // old move must not overwrite
      const norm = epub.normalizePageMessage(msg);
      if (!norm) return;
      const ack = epub.ackValidate({ vertical: !!msg.vertical, stride: msg.stride,
        textWidth: msg.textWidth, pitch: msg.pitch,
        pageIndex: norm.index, count: norm.count });
      if (!ack.ok && msg.stride != null && !settings.legacyPaging)
        setReaderError({ title: 'ページ計測が一致しません', detail: ack.errors.join(', ') });
      const { index, count } = norm;
      pageRef.current = { index, count };
      setPage((prev) => (prev.index === index && prev.count === count
        ? prev : { index, count }));
      setReaderReady(true); setLoadTimedOut(false);
      setReaderError((prev) => (prev ? null : prev));
      const latestStore = storeRef.current;
      if (book && latestStore) {
        const key = book.meta.id + ':' + chapterIndex + ':' + index + ':' + count;
        if (key !== lastSavedPage.current) {
          lastSavedPage.current = key;
          const pos = epub.anchorPosition(book.meta.id, book.chapters,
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
    else if (msg.type === 'imageError') {
      // A single broken image must not block the whole chapter: the
      // in-page handler already hid it. Never raise the reader overlay.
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
  }, [book, chapterIndex, chapter, save, turn, goChapter, settings.legacyPaging]);

  const readerSource = useMemo(() => (book && chapter && !book.direct
    ? { html: readerHtml, baseUrl: encodeURI(book.extractDir + chapter.path.slice(0, chapter.path.lastIndexOf('/') + 1)) }
    : { html: readerHtml }), [readerHtml, book, chapter]);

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
              {(item.coverPath || item.coverUri) && !store.failedCovers?.[item.id]
                ? <Image source={{ uri: coverUriFor(item) }} style={styles.cover}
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
          position: epub.anchorPosition(book.meta.id, book.chapters, chapterIndex, fracInChapter),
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
      const loc = epub.restoreFraction(book.chapters, e.position);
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
    if (['fontSize', 'lineHeight', 'margin', 'fontIndex', 'bgIndex', 'legacyPaging']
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

  const onProcessGone = () => {
    const decision = epub.reloadDecision(reloadTimesRef.current, Date.now(), 2, 60000);
    reloadTimesRef.current = decision.recent;
    if (decision.action === 'error') {
      setReaderError({ title: '表示プロセスが繰り返し終了しました',
        detail: '再読み込み上限に達しました。本棚へ戻るか、再試行してください。' });
      return;
    }
    setTimeout(() => setReloadKey((k) => k + 1), decision.delayMs);
  };
  const webView = (source, ref, interactive) => (
    <WebView key={reloadKey} ref={ref}
      originWhitelist={['about:*', 'data:*', 'file://*']} source={source}
      onMessage={interactive ? onMessage : undefined} scrollEnabled={false}
      pointerEvents={interactive ? 'auto' : 'none'}
      mixedContentMode="never" setSupportMultipleWindows={false}
      allowFileAccess allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      allowingReadAccessToURL={book ? book.extractDir : undefined}
      domStorageEnabled={false}
      onShouldStartLoadWithRequest={(req) => req.url.startsWith('about:') ||
        req.url.startsWith('data:') ||
        (book && epub.isInsideDir(decodeURI(req.url), book.extractDir))}
      onContentProcessDidTerminate={onProcessGone}
      onRenderProcessGone={onProcessGone} />
  );
  const fixedImageUri = isFixedImagePage
    ? (book.direct
        ? (directFixedUri.key === chapterKey ? directFixedUri.uri : null)
        : encodeURI(book.extractDir + chapter.fixedImagePath))
    : null;
  const marginOverlay = !isFixedImagePage && !settings.legacyPaging && !chapter.imageOnly;
  const lmNow = epub.layoutMargins(W, side, settings.fontSize, settings.lineHeight,
    book.vertical && !chapter.imageOnly, null);

  return (
    <SafeAreaView style={[styles.readerScreen, { backgroundColor: mode ? '#222' : theme.bg }]}>
      <StatusBar hidden />
      <View style={{ flex: 1 }}>
        {/* P0-A: menu open/close must not re-typeset. The single reader
            WebView stays mounted; only a scale transform is applied. */}
        <View style={{ flex: 1, backgroundColor: theme.bg, transform: mode ? [{ scale: 0.62 }] : [] }}>
          {isFixedImagePage ? (
            <View style={{ flex: 1, backgroundColor: theme.bg }}
              onTouchStart={(e) => { fixedTouchRef.current =
                { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }; }}
              onTouchEnd={(e) => {
                const st = fixedTouchRef.current; fixedTouchRef.current = null;
                if (!st || mode) return;
                const dx = e.nativeEvent.pageX - st.x;
                const dy = e.nativeEvent.pageY - st.y;
                const dir = epub.swipeDirection(false, dx, dy);
                if (dir !== 0) turn(dir); else setMode(true);
              }}>
              {fixedImageError ? (
                <View style={styles.loadFallback}>
                  <Text style={styles.bookTitle}>このページの画像を表示できませんでした</Text>
                  <TouchableOpacity style={styles.bigButton}
                    onPress={() => setFixedImageError(false)}>
                    <Text style={styles.bigButtonText}>再試行</Text></TouchableOpacity>
                  <TouchableOpacity style={styles.bigButton}
                    onPress={() => { setBook(null); setMode(false); }}>
                    <Text style={styles.bigButtonText}>本棚へ戻る</Text></TouchableOpacity>
                </View>
              ) : (
                <Image source={{ uri: fixedImageUri }} style={{ flex: 1 }}
                  resizeMode="contain" onError={async () => {
                    try {
                      await repairExtraction(book.meta,
                        book.chapters.map((c) => c.path));
                      setFixedImageError(false);
                      setReloadKey((k) => k + 1);
                    } catch (e) { setFixedImageError(true); }
                  }}
                  onLoad={() => setReaderReady(true)} />
              )}
            </View>
          ) : webView(readerSource, webRef, !mode)}
          {marginOverlay && (<>
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0,
              left: 0, width: book.vertical ? lmNow.end : lmNow.start,
              backgroundColor: theme.bg }} />
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0,
              right: 0, width: book.vertical ? lmNow.start : lmNow.end,
              backgroundColor: theme.bg }} />
          </>)}
          {readerError && (
            <View style={styles.loadFallback}>
              <Text style={styles.bookTitle}>{readerError.title}</Text>
              <Text style={styles.bookAuthor}>{readerError.detail}</Text>
              <TouchableOpacity style={styles.bigButton} onPress={() => {
                setReaderError(null); reloadTimesRef.current = [];
                setReloadKey((k) => k + 1); }}>
                <Text style={styles.bigButtonText}>再試行</Text></TouchableOpacity>
              <TouchableOpacity style={styles.bigButton}
                onPress={() => { setReaderError(null); setBook(null); setMode(false); }}>
                <Text style={styles.bigButtonText}>本棚へ戻る</Text></TouchableOpacity>
            </View>)}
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
        {!mode && (
          <TouchableOpacity style={styles.backBtn}
            onPress={() => { setBook(null); setMode(false); setPanel(null); }}
            accessibilityLabel="本棚へ戻る">
            <Text style={{ fontSize: 22, color: '#999' }}>←</Text>
          </TouchableOpacity>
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
            epub.anchorPosition(book.meta.id, book.chapters,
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
              <TouchableOpacity style={styles.bigButton}
                onPress={() => updateSettings({ legacyPaging: !settings.legacyPaging })}>
                <Text style={styles.bigButtonText}>
                  {settings.legacyPaging ? '新ページングに戻す' : '旧ページングに戻す（ロールバック）'}
                </Text></TouchableOpacity>
              <TouchableOpacity style={styles.bigButton} onPress={() => {
                const next = book.fixedLayout ? 'normal' : 'fixed';
                save({ ...store, fixedOverrides:
                  { ...(store.fixedOverrides || {}), [book.meta.id]: next } });
                setPanel(null); setBook(null);
              }}>
                <Text style={styles.bigButtonText}>
                  {book.fixedLayout ? '通常表示で開き直す' : '固定レイアウト表示で開き直す'}
                </Text></TouchableOpacity>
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
  backBtn: { position: 'absolute', top: 44, left: 24, zIndex: 4, padding: 8 },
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
