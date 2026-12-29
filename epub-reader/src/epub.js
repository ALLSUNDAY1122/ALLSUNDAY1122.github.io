// EPUB parsing core (pure JS, no network). Files come from the unzipped EPUB
// as a map of path -> string (text) or Uint8Array (binary).
'use strict';

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

// Defensive numeric guards: slider / WebView messages can deliver NaN or
// out-of-range values; a single bad value must never crash the reader.
function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}
function clampIndex(i, length) {
  const len = Math.floor(Number(length) || 0);
  if (len <= 0) return -1;
  const n = Math.floor(Number(i) || 0);
  return Math.min(len - 1, Math.max(0, Number.isFinite(n) ? n : 0));
}
// Normalize a {index,count} page message from the WebView; null if unusable.
function normalizePageMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const count = Math.floor(Number(msg.count));
  const index = Math.floor(Number(msg.index));
  if (!Number.isFinite(count) || !Number.isFinite(index) || count < 1) return null;
  const safeCount = Math.min(count, 100000);
  return { count: safeCount, index: Math.min(safeCount - 1, Math.max(0, index)) };
}

function attr(tag, name) {
  const m = tag.match(new RegExp(name + '\\s*=\\s*"([^"]*)"')) ||
            tag.match(new RegExp(name + "\\s*=\\s*'([^']*)'"));
  return m ? decodeEntities(m[1]) : null;
}

function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
}

function resolvePath(baseDir, href) {
  const clean = decodeURIComponent(String(href).split('#')[0]);
  const parts = (baseDir + clean).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '' || p === '.') continue;
    if (p === '..') out.pop(); else out.push(p);
  }
  return out.join('/');
}

function parseContainer(xml) {
  const m = String(xml).match(/<rootfile[^>]*full-path\s*=\s*"([^"]+)"/);
  if (!m) throw new Error('EPUB container.xml: rootfile not found');
  return m[1];
}

function parseOpf(xml, opfPath) {
  const base = dirOf(opfPath);
  const title = decodeEntities((String(xml).match(/<dc:title[^>]*>([^<]*)<\/dc:title>/) || [])[1] || '無題');
  const creator = decodeEntities((String(xml).match(/<dc:creator[^>]*>([^<]*)<\/dc:creator>/) || [])[1] || '');
  const language = (String(xml).match(/<dc:language[^>]*>([^<]*)<\/dc:language>/) || [])[1] || '';
  // Japanese EPUBs declare vertical writing in several ways:
  // <meta name="primary-writing-mode" content="vertical-rl"/> (calibre/Kindle
  // conversions) or <meta property="ebpaj:primary-writing-mode">vertical-rl</meta>.
  let primaryWritingMode = '';
  for (const m of String(xml).matchAll(/<meta\s[^>]*(?:\/>|>([\s\S]*?)<\/meta>)/g)) {
    const name = attr(m[0], 'name') || attr(m[0], 'property') || '';
    if (/primary-writing-mode$/.test(name)) {
      primaryWritingMode = attr(m[0], 'content') || (m[1] || '').trim();
      break;
    }
  }
  const manifest = {};
  for (const m of String(xml).matchAll(/<item\s[^>]*>/g)) {
    const id = attr(m[0], 'id'), href = attr(m[0], 'href');
    if (id && href) manifest[id] = {
      id, href, path: resolvePath(base, href),
      mediaType: attr(m[0], 'media-type') || '',
      properties: attr(m[0], 'properties') || '',
    };
  }
  const spineTag = (String(xml).match(/<spine[^>]*>/) || [''])[0];
  const pageProgression = attr(spineTag, 'page-progression-direction') || 'default';
  const spine = [];
  for (const m of String(xml).matchAll(/<itemref\s[^>]*>/g)) {
    const idref = attr(m[0], 'idref');
    if (idref && manifest[idref]) spine.push({ ...manifest[idref], linear: attr(m[0], 'linear') !== 'no' });
  }
  let cover = null;
  // <meta name="cover" content="id"/> in either attribute order.
  for (const m of String(xml).matchAll(/<meta\s[^>]*>/g)) {
    if (attr(m[0], 'name') === 'cover') {
      const cid = attr(m[0], 'content');
      if (cid && manifest[cid]) { cover = manifest[cid].path; break; }
    }
  }
  const items = Object.values(manifest);
  const isImage = (i) => /^image\//.test(i.mediaType || '') ||
    /\.(jpe?g|png|gif|webp|svg)$/i.test(i.href || '');
  if (!cover) {
    const c = items.find((i) => /(^|\s)cover-image(\s|$)/.test(i.properties));
    if (c) cover = c.path;
  }
  if (!cover) { // id/href literally says cover (very common in JP EPUBs)
    const c = items.find((i) => isImage(i) && /cover/i.test(i.id + ' ' + i.href));
    if (c) cover = c.path;
  }
  if (cover && !isRenderableCover(cover)) {
    // e.g. SVG wrapper cover: prefer a raster cover-ish image if present.
    const c = items.find((i) => isImage(i) && isRenderableCover(i.path) &&
      /cover/i.test(i.id + ' ' + i.href));
    if (c) cover = c.path;
  }
  const nav = Object.values(manifest).find((i) => /(^|\s)nav(\s|$)/.test(i.properties));
  const ncx = Object.values(manifest).find((i) => i.mediaType === 'application/x-dtbncx+xml');
  return { title, creator, language, primaryWritingMode, manifest, spine, pageProgression, cover,
           navPath: nav ? nav.path : null, ncxPath: ncx ? ncx.path : null, baseDir: base };
}

function parseNavToc(xhtml, navPath) {
  const base = dirOf(navPath);
  const toc = [];
  const navMatch = String(xhtml).match(/<nav[^>]*epub:type\s*=\s*"toc"[^>]*>([\s\S]*?)<\/nav>/);
  const body = navMatch ? navMatch[1] : String(xhtml);
  for (const m of body.matchAll(/<a\s[^>]*href\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const label = decodeEntities(m[2].replace(/<[^>]+>/g, '')).trim();
    if (label) toc.push({ label, path: resolvePath(base, m[1]), fragment: (m[1].split('#')[1] || '') });
  }
  return toc;
}

function parseNcxToc(xml, ncxPath) {
  const base = dirOf(ncxPath);
  const toc = [];
  for (const m of String(xml).matchAll(/<navPoint[\s\S]*?<text>([^<]*)<\/text>[\s\S]*?<content[^>]*src\s*=\s*"([^"]+)"/g)) {
    toc.push({ label: decodeEntities(m[1]).trim(), path: resolvePath(base, m[2]),
               fragment: (m[2].split('#')[1] || '') });
  }
  return toc;
}

// `sample` is one chapter's XHTML or an array of chapter XHTML strings.
// Checking only the first spine item is not enough: cover/title pages are
// usually horizontal (hltr) even in vertical books, while the text chapters
// carry class="vrtl" on <html> (EBPAJ-style EPUBs) with the actual
// writing-mode rule living in the book's CSS, which the reader replaces.
function isVertical(opf, sample) {
  if (opf.pageProgression === 'rtl') return true;
  if (/vertical/.test(opf.primaryWritingMode || '')) return true;
  const s = Array.isArray(sample) ? sample.join('\n') : String(sample || '');
  if (/writing-mode\s*:\s*vertical-rl/.test(s) || /-epub-writing-mode\s*:\s*vertical-rl/.test(s)) return true;
  let vrtl = 0, hltr = 0;
  for (const m of s.matchAll(/class\s*=\s*"([^"]*)"|class\s*=\s*'([^']*)'/g)) {
    const tokens = (m[1] || m[2] || '').split(/\s+/);
    if (tokens.includes('vrtl') || tokens.includes('vertical-rl')) vrtl++;
    if (tokens.includes('hltr') || tokens.includes('horizontal-tb')) hltr++;
  }
  return vrtl > 0 && vrtl >= hltr;
}

const IMAGE_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

// Inline chapter images as data URIs so the WebView needs no file/network
// access. Covers <img src>, single-quoted attributes, srcset, and SVG
// <image xlink:href>/<image href> wrappers (used for cover and illustration
// pages in many Japanese EPUBs).
const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_INLINE_TOTAL_BYTES = 48 * 1024 * 1024;
function inlineImages(xhtml, chapterPath, files, encodeBase64) {
  const base = dirOf(chapterPath);
  let inlinedBytes = 0;
  const toDataUri = (src) => {
    if (/^(data:|https?:)/.test(src)) return null;
    const p = resolvePath(base, src);
    const ext = (p.split('.').pop() || '').toLowerCase();
    if (files[p] && IMAGE_MIME[ext]) {
      // A chapter HTML bloated with huge base64 images can kill the
      // WebView content process on jump; skip oversized images instead.
      const size = files[p].length || 0;
      if (size > MAX_INLINE_IMAGE_BYTES ||
          inlinedBytes + size > MAX_INLINE_TOTAL_BYTES) return null;
      inlinedBytes += size;
      return `data:${IMAGE_MIME[ext]};base64,${encodeBase64(files[p])}`;
    }
    return null;
  };
  let out = String(xhtml).replace(
    /(<(?:img|image)\b[^>]*?\s)(src|xlink:href|href)(\s*=\s*)("([^"]+)"|'([^']+)')/gi,
    (whole, pre, name, eq, quoted, dq, sq) => {
      const uri = toDataUri(dq || sq);
      if (!uri) return whole;
      const q = quoted.charAt(0);
      return `${pre}${name}${eq}${q}${uri}${q}`;
    });
  out = out.replace(/(<img\b[^>]*?\ssrcset\s*=\s*")([^"]+)(")/gi,
    (whole, pre, value, post) => {
      const mapped = value.split(',').map((entry) => {
        const parts = entry.trim().split(/\s+/);
        const uri = parts[0] && toDataUri(parts[0]);
        return uri ? [uri, ...parts.slice(1)].join(' ') : entry.trim();
      });
      return pre + mapped.join(', ') + post;
    });
  return out;
}

// Resolve an in-book link href against the chapter it appears in.
function resolveLink(chapterPath, href) {
  const raw = String(href || '');
  const hash = raw.indexOf('#');
  const fragment = hash >= 0 ? decodeURIComponent(raw.slice(hash + 1)) : '';
  if (hash === 0 || raw === '') return { path: chapterPath, fragment };
  return { path: resolvePath(dirOf(chapterPath), raw), fragment };
}

// Books are untrusted input rendered in a WebView that runs the reader's
// own pagination script. Strip anything executable or externally loading
// from chapter markup before it reaches the WebView: script/iframe/object/
// form elements, event-handler attributes, javascript:/data:text/html URLs,
// and inline styles that fetch external resources.
function sanitizeHtml(xhtml) {
  return String(xhtml)
    .replace(/<(script|iframe|object|embed|form|base|style|link|meta)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|iframe|object|embed|form|base|style|link|meta)\b[^>]*\/?>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(srcdoc|formaction|ping)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/((?:href|src|xlink:href|action)\s*=\s*)("|\')\s*(?:javascript:|vbscript:|data\s*:\s*text\/html)[^"\']*\2/gi, '$1$2#$2')
    .replace(/(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi, (whole, pre, quoted, dq, sq) => {
      const value = dq != null ? dq : sq;
      if (/url\s*\(|expression\s*\(|javascript:/i.test(value)) return '';
      // Drop book-specified page breaks inside a chapter: they produced
      // half-blank pages on device. Chapter boundaries (spine) still break.
      const cleaned = value.replace(/(?:page-break-(?:before|after|inside)|break-(?:before|after|inside))\s*:[^;]+;?/gi, '');
      return pre + quoted.charAt(0) + cleaned + quoted.charAt(0);
    });
}

function stripHtml(xhtml) {
  return decodeEntities(String(xhtml)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<rt[^>]*>[\s\S]*?<\/rt>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, ' ')
    .replace(/<br[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ').trim();
}

function searchChapters(chapters, query, limit) {
  const q = String(query || '').trim();
  if (!q) return [];
  const max = limit || 100;
  const results = [];
  chapters.forEach((ch, index) => {
    const text = ch.text || stripHtml(ch.xhtml || '');
    let pos = 0;
    while (results.length < max) {
      const i = text.indexOf(q, pos);
      if (i < 0) break;
      results.push({ chapterIndex: index, offset: i,
        snippet: text.slice(Math.max(0, i - 30), i + q.length + 30) });
      pos = i + q.length;
    }
  });
  return results;
}

// progress: chapterIndex + fraction within chapter -> overall percent and pages left estimate
function progress(chapterIndex, chapterCount, fractionInChapter, pagesInChapter, pageInChapter) {
  const frac = Math.min(1, Math.max(0, fractionInChapter || 0));
  const overall = chapterCount > 0 ? (chapterIndex + frac) / chapterCount : 0;
  const pagesLeftInChapter = Math.max(0, (pagesInChapter || 1) - (pageInChapter || 0) - 1);
  return { percent: Math.round(overall * 1000) / 10, pagesLeftInChapter };
}

module.exports = { decodeEntities, resolvePath, parseContainer, parseOpf,
  parseNavToc, parseNcxToc, isVertical, inlineImages, resolveLink,
  sanitizeHtml, stripHtml, searchChapters, progress };

// --- APP-20261228-05-EPUB-FIX helpers ---

// TOC entries that are not body content (cover / title / colophon-source
// pages, replacement-char garbage) and exact duplicates are dropped.
// Entries pointing outside the spine are also dropped when spinePaths given.
const NON_BODY_LABEL = /^(〈?\s*(カバー|表紙|裏表紙|大扉|扉|cover|back\s*cover|タイトルページ|title\s*page|底本|奥付|目次|contents?|toc)\s*〉?)$/i;
function cleanToc(toc, spinePaths) {
  const spine = spinePaths && spinePaths.length ? new Set(spinePaths) : null;
  const seen = new Set();
  const out = [];
  for (const t of toc || []) {
    const label = String(t.label || '').replace(/\s+/g, ' ').trim();
    if (!label || label.includes('�')) continue;
    if (NON_BODY_LABEL.test(label)) continue;
    if (/底本/.test(label)) continue;
    if (spine && !spine.has(t.path)) continue;
    const key = label + '|' + t.path + '|' + (t.fragment || '');
    const key2 = t.path + '|' + (t.fragment || '');
    if (seen.has(key) || seen.has(key2)) continue;
    seen.add(key); seen.add(key2);
    out.push({ ...t, label });
  }
  return out;
}

// Progress weighted by chapter text length, so one page turn moves the
// percent by a small step even when chapters differ greatly in length.
function weightedProgress(chapterLengths, chapterIndex, fractionInChapter, pagesInChapter, pageInChapter) {
  const lengths = (chapterLengths || []).map((n) => Math.max(1, Number(n) || 0));
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  const ci = clampIndex(chapterIndex, lengths.length);
  const before = ci > 0 ? lengths.slice(0, ci).reduce((a, b) => a + b, 0) : 0;
  const frac = clamp01(fractionInChapter);
  const overall = ci < 0 ? 0 : (before + lengths[ci] * frac) / total;
  const pagesLeftInChapter = Math.max(0, (pagesInChapter || 1) - (pageInChapter || 0) - 1);
  return { percent: Math.round(overall * 1000) / 10, pagesLeftInChapter };
}

// A chapter that is essentially just a cover/illustration image.
function isImageOnlyChapter(xhtml) {
  const s = String(xhtml || '');
  if (!/<(img|svg|image)\b/i.test(s)) return false;
  return stripHtml(s).length < 20;
}

function coverExtension(coverPath) {
  const ext = (String(coverPath || '').split('.').pop() || '').toLowerCase();
  return ['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext) ? ext : 'jpg';
}
// RN <Image> cannot render an SVG file URI (and writing SVG bytes into a
// .jpg file renders nothing), so such covers must not be saved as-is.
function isRenderableCover(coverPath) {
  const ext = (String(coverPath || '').split('.').pop() || '').toLowerCase();
  return ['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext);
}

// Tap direction: vertical books advance on left tap, horizontal on right.
function tapDirection(vertical, side) {
  // EPUB-FIX-20261228-05: left tap = next, right tap = previous,
  // centre tap = toggle operation mode (both writing directions).
  if (side === 'center') return 0;
  return side === 'left' ? 1 : -1;
}

// Swipe paging (2026-12-29, Kohei): tapping the far edge every page is
// hard for a right-handed reader, so pages turn by swipe and taps only
// toggle the menu. Vertical (right-to-left progression): swipe
// left-to-right (dx>0) = next page, right-to-left = previous
// (2026-12-29 device check: previous mapping felt reversed).
// Horizontal books use the reverse mapping. Short or mostly-vertical
// gestures are not page turns (return 0).
const SWIPE_MIN_DX = 40;
function swipeDirection(vertical, dx, dy) {
  const x = Number(dx) || 0;
  const y = Number(dy) || 0;
  if (Math.abs(x) < SWIPE_MIN_DX) return 0;
  if (Math.abs(x) < Math.abs(y) * 1.5) return 0;
  if (vertical) return x > 0 ? 1 : -1;
  return x < 0 ? 1 : -1;
}

// Pagination math shared with the WebView script: total content width in
// the paging axis divided by one page width.
function pageCountFor(totalWidth, pageWidth) {
  if (!pageWidth || pageWidth <= 0) return 1;
  return Math.max(1, Math.ceil((totalWidth - 1) / pageWidth));
}

module.exports.cleanToc = cleanToc;
module.exports.weightedProgress = weightedProgress;
module.exports.isImageOnlyChapter = isImageOnlyChapter;
module.exports.coverExtension = coverExtension;
module.exports.isRenderableCover = isRenderableCover;
module.exports.clamp01 = clamp01;
module.exports.clampIndex = clampIndex;
module.exports.normalizePageMessage = normalizePageMessage;
module.exports.tapDirection = tapDirection;
module.exports.swipeDirection = swipeDirection;
module.exports.SWIPE_MIN_DX = SWIPE_MIN_DX;
module.exports.pageCountFor = pageCountFor;

// Vertical pagination stride: whole lines per page, so a page boundary
// never cuts a line in half. Lines are fontSize*lineHeight apart; the
// usable width excludes both margins.
function verticalStride(pageWidth, margin, fontSize, lineHeight) {
  const pitch = Math.max(1, (fontSize || 18) * (lineHeight || 1.8));
  const usable = Math.max(pitch, (pageWidth || 0) - 2 * (margin || 0));
  return Math.max(1, Math.floor(usable / pitch)) * pitch;
}
module.exports.verticalStride = verticalStride;

// --- EPUB-FIX-20261228-05 helpers ---
// Fixed reader margins (pt): text never under Dynamic Island / status
// indicators (top) or the permanent footer (bottom).
const READER_MARGINS = { top: 90, bottom: 92, side: 37 };
function linePitch(fontSize, lineHeight) {
  const fs = Number.isFinite(Number(fontSize)) && Number(fontSize) > 0 ? Number(fontSize) : 18;
  const lh = Number.isFinite(Number(lineHeight)) && Number(lineHeight) > 0 ? Number(lineHeight) : 1.8;
  return Math.max(1, fs * lh);
}
// Whole lines that fit in `usable` pt at this pitch (>=1).
function linesPerPage(usable, fontSize, lineHeight) {
  return Math.max(1, Math.floor(Math.max(0, usable) / linePitch(fontSize, lineHeight)));
}
// Page stride in the paging axis: an exact multiple of the line pitch,
// never wider than the usable width, so no line is cut or repeated.
function pageStride(screenWidth, sideMargin, fontSize, lineHeight) {
  const usable = Math.max(linePitch(fontSize, lineHeight), screenWidth - 2 * sideMargin);
  return linesPerPage(usable, fontSize, lineHeight) * linePitch(fontSize, lineHeight);
}
// Integer percent of the WHOLE book (footer), weighted by chapter length.
function bookPercentInt(chapterLengths, chapterIndex, fractionInChapter) {
  const p = weightedProgress(chapterLengths, chapterIndex, fractionInChapter, 1, 0);
  return Math.max(0, Math.min(100, Math.round(p.percent)));
}
// Estimated whole-book pagination: chars/page is calibrated from the
// current chapter's real page count, other chapters scale by text length.
function estimateBookPages(chapterLengths, chapterIndex, pagesInChapter, pageInChapter) {
  const lengths = (chapterLengths || []).map((n) => Math.max(1, Number(n) || 0));
  if (!lengths.length) return { total: 1, current: 1, pagesPerChapter: [], charsPerPage: 1 };
  const ci = clampIndex(chapterIndex, lengths.length);
  const curLen = lengths[ci] || 1;
  const pages = Math.max(1, Math.floor(Number(pagesInChapter)) || 1);
  const charsPerPage = Math.max(1, curLen / pages);
  const pagesPerChapter = lengths.map((n) => Math.max(1, Math.round(n / charsPerPage)));
  const total = Math.max(1, pagesPerChapter.reduce((a, b) => a + b, 0));
  const before = pagesPerChapter.slice(0, ci).reduce((a, b) => a + b, 0);
  const pageIn = Math.min(Math.max(0, Math.floor(Number(pageInChapter)) || 0),
    pagesPerChapter[ci] - 1);
  const current = Math.min(total, Math.max(1, before + pageIn + 1));
  return { total, current, pagesPerChapter, charsPerPage };
}
// Consistent slider-bubble display: page and % from the same fraction.
function scrubDisplay(totalPages, fraction) {
  const total = Math.max(1, Math.floor(Number(totalPages)) || 1);
  const f = clamp01(fraction);
  return { page: Math.min(total, Math.max(1, Math.round(f * total) || 1)),
    percent: Math.round(f * 100), total };
}
// Map a whole-book fraction (slider / page list) to chapter + fraction.
function locateFraction(chapterLengths, fraction) {
  const lengths = (chapterLengths || []).map((n) => Math.max(1, Number(n) || 0));
  if (!lengths.length) return { chapterIndex: 0, fractionInChapter: 0 };
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  let target = clamp01(fraction) * total;
  for (let i = 0; i < lengths.length; i++) {
    if (target < lengths[i] || i === lengths.length - 1) {
      return { chapterIndex: i, fractionInChapter: clamp01(target / lengths[i]) };
    }
    target -= lengths[i];
  }
  return { chapterIndex: 0, fractionInChapter: 0 };
}
// Slider mapping: vertical books put the start of the book at the right end.
function sliderToFraction(value, vertical) {
  const v = clamp01(value);
  return vertical ? 1 - v : v;
}
function fractionToSlider(fraction, vertical) { return sliderToFraction(fraction, vertical); }
module.exports.READER_MARGINS = READER_MARGINS;
module.exports.linePitch = linePitch;
module.exports.linesPerPage = linesPerPage;
module.exports.pageStride = pageStride;
module.exports.bookPercentInt = bookPercentInt;
module.exports.estimateBookPages = estimateBookPages;
module.exports.locateFraction = locateFraction;
module.exports.sliderToFraction = sliderToFraction;
module.exports.fractionToSlider = fractionToSlider;
module.exports.scrubDisplay = scrubDisplay;

// --- EPUB-FIX-20261228-05-RESUME P0-A core (pure, testable) ---
// Canonical position: exactly one kind. {v:2, bookId, spineId, offset, kind}
// offset counts characters via countText() only (ruby readings excluded).
// kind: 'text' | 'image' (image chapters are a position unit of their own).
const POSITION_VERSION = 2;
function countText(xhtmlOrText) {
  const s = String(xhtmlOrText || '');
  return /</.test(s) ? stripHtml(s) : s.replace(/\s+/g, ' ').trim();
}
function charCount(xhtmlOrText) { return countText(xhtmlOrText).length; }
function makePosition(bookId, spineId, offset, kind) {
  return { v: POSITION_VERSION, bookId: String(bookId), spineId: String(spineId),
    offset: Math.max(0, Math.floor(offset || 0)), kind: kind === 'image' ? 'image' : 'text' };
}
function isCanonicalPosition(p) {
  return !!p && p.v === POSITION_VERSION && typeof p.bookId === 'string' &&
    typeof p.spineId === 'string' && Number.isInteger(p.offset) && p.offset >= 0 &&
    (p.kind === 'text' || p.kind === 'image');
}
// chapters: [{id(spineId), text|xhtml, imageOnly}] in spine order.
function positionToFraction(chapters, pos) {
  if (!Array.isArray(chapters) || !chapters.length || !pos ||
      typeof pos.spineId !== 'string') return null;
  const lens = chapters.map((c) => Math.max(1, charCount(c && (c.text != null ? c.text : c.xhtml))));
  const i = chapters.findIndex((c) => String(c.id) === String(pos.spineId));
  if (i < 0) return null;
  const total = lens.reduce((a, b) => a + b, 0);
  const before = lens.slice(0, i).reduce((a, b) => a + b, 0);
  const offset = Number.isFinite(Number(pos.offset)) ? Math.max(0, Number(pos.offset)) : 0;
  const within = pos.kind === 'image' ? 0 : Math.min(offset, lens[i]);
  return { chapterIndex: i, fractionInChapter: within / lens[i],
    bookFraction: (before + within) / total, lengths: lens };
}
function fractionToPosition(bookId, chapters, chapterIndex, fractionInChapter) {
  if (!Array.isArray(chapters) || !chapters.length) return null;
  const c = chapters[clampIndex(chapterIndex, chapters.length)];
  if (!c) return null;
  const len = charCount(c.text != null ? c.text : c.xhtml);
  const image = !!c.imageOnly;
  return makePosition(bookId, c.id, image ? 0 : Math.floor(
    clamp01(fractionInChapter) * len), image ? 'image' : 'text');
}
// Footer: left "この章 n/m画面", right whole-book % by char ratio.
// Final screen of the book is exactly 100% (exception); before that, cap 99.
function footerInfo(chapters, pos, pageInChapter, pagesInChapter) {
  const loc = positionToFraction(chapters, pos);
  const safe = normalizePageMessage({ index: pageInChapter, count: pagesInChapter }) ||
    { index: 0, count: 1 };
  const n = safe.index + 1;
  const m = safe.count;
  const isLastChapter = loc && Array.isArray(chapters) &&
    loc.chapterIndex === chapters.length - 1;
  const isFinalScreen = !!isLastChapter && n >= m;
  let percent = loc ? Math.floor(loc.bookFraction * 100) : 0;
  if (isFinalScreen) percent = 100; else percent = Math.min(99, percent);
  return { chapterLabel: `この章 ${n}/${m}画面`, percent, isFinalScreen };
}
// Pagination verification layer 2: pages are half-open [start,end) ranges
// over the chapter text. Any gap (missing line) or overlap (duplicated
// line) is a failure; blank pages are only allowed at chapter end,
// source-specified breaks, or before images (caller flags allowedBlank).
function verifyPageRanges(textLength, ranges, allowedBlankIndexes) {
  const allowed = new Set(allowedBlankIndexes || []);
  const errors = [];
  let cursor = 0;
  (ranges || []).forEach((r, i) => {
    if (r.start > cursor) errors.push({ type: 'missing', page: i, from: cursor, to: r.start });
    if (r.start < cursor) errors.push({ type: 'duplicate', page: i, from: r.start, to: cursor });
    if (r.end < r.start) errors.push({ type: 'inverted', page: i });
    if (r.end === r.start && !allowed.has(i) && i !== (ranges.length - 1))
      errors.push({ type: 'blank', page: i });
    cursor = Math.max(cursor, r.end);
  });
  if (cursor < textLength) errors.push({ type: 'missing', page: (ranges || []).length, from: cursor, to: textLength });
  return { ok: errors.length === 0, errors };
}
// Layer 1+3 helper: compare rendered page texts against source text.
// Rendered pages joined must equal source exactly (no missing/dup lines).
function verifyRenderedPages(sourceText, renderedPageTexts) {
  const joined = (renderedPageTexts || []).join('');
  if (joined === sourceText) return { ok: true, errors: [] };
  let i = 0;
  while (i < Math.min(joined.length, sourceText.length) && joined[i] === sourceText[i]) i++;
  return { ok: false, errors: [{ type: joined.length < sourceText.length ? 'missing' : 'duplicate', at: i }] };
}
// Fixed-layout detection (OPF rendition:layout / pre-paginated).
function isFixedLayout(opfXml) {
  const s = String(opfXml || '');
  return /rendition:layout[^<]*pre-paginated/.test(s) ||
    /name\s*=\s*"fixed-layout"\s+content\s*=\s*"true"/.test(s) ||
    /property\s*=\s*"rendition:layout"[^>]*>\s*pre-paginated/.test(s);
}
// Tap queue: rapid taps finish transitions immediately; final position must
// equal start + net input count, clamped at both ends (invariant).
function applyTaps(start, dirs, min, max) {
  let pos = start;
  for (const d of dirs || []) pos = Math.max(min, Math.min(max, pos + (d > 0 ? 1 : -1)));
  return pos;
}
function transitionMs(reduceMotion) { return reduceMotion ? 0 : 180; }
// Fixed-layout page: extract the page image markup (img or svg wrapper)
// so the page can be shown as one fitted image instead of rejecting
// the whole book. Returns null when the page has no image.
function extractFixedPageImage(xhtml) {
  const s = String(xhtml || '');
  const svg = s.match(/<svg\b[\s\S]*?<\/svg\s*>/i);
  if (svg && /<(image|img)\b/i.test(svg[0])) return svg[0];
  const img = s.match(/<img\b[^>]*>/i);
  if (img) return img[0];
  if (svg) return svg[0];
  return null;
}
// Store migration: keep legacy data untouched under legacyV1, add version +
// migration flag, convert positions/bookmarks individually. Exact restore
// when legacy charOffset/text anchor exists; otherwise approximate (counted).
function migrateStore(store, chaptersByBook) {
  const src = store || {};
  if (src.formatVersion === POSITION_VERSION && src.migrationDone) {
    return { store: src, exact: 0, approximate: 0, alreadyMigrated: true };
  }
  let exact = 0, approximate = 0;
  const convert = (bookId, legacy) => {
    if (!legacy) return null;
    if (isCanonicalPosition(legacy)) { exact++; return legacy; }
    const chapters = (chaptersByBook || {})[bookId] || [];
    const c = chapters[legacy.chapterIndex || 0];
    if (!c) { approximate++; return makePosition(bookId, '', 0, 'text'); }
    if (legacy.charOffset != null) { exact++; return makePosition(bookId, c.id, legacy.charOffset, c.imageOnly ? 'image' : 'text'); }
    if (legacy.text) {
      const at = countText(c.text != null ? c.text : c.xhtml).indexOf(String(legacy.text).slice(0, 20));
      if (at >= 0) { exact++; return makePosition(bookId, c.id, at, 'text'); }
    }
    approximate++;
    return fractionToPosition(bookId, chapters, legacy.chapterIndex || 0,
      legacy.pageCount ? (legacy.pageIndex || 0) / legacy.pageCount : 0) ||
      makePosition(bookId, c.id, 0, 'text');
  };
  const positions = {};
  for (const [bookId, legacy] of Object.entries(src.positions || {})) positions[bookId] = convert(bookId, legacy);
  const bookmarks = {};
  for (const [bookId, list] of Object.entries(src.bookmarks || {})) {
    bookmarks[bookId] = (list || []).map((b) => ({ ...b, position: convert(bookId, b) }));
  }
  return { exact, approximate, alreadyMigrated: false,
    store: { ...src, formatVersion: POSITION_VERSION, migrationDone: true,
      legacyV1: src.legacyV1 || { positions: src.positions || {}, bookmarks: src.bookmarks || {} },
      positions, bookmarks } };
}
Object.assign(module.exports, { POSITION_VERSION, countText, charCount, makePosition,
  isCanonicalPosition, positionToFraction, fractionToPosition, footerInfo,
  verifyPageRanges, verifyRenderedPages, isFixedLayout, applyTaps, transitionMs, migrateStore,
  extractFixedPageImage });
// Start-side margin fixed; remainder absorbed on the end side so the text
// block is an exact multiple of line pitch. Vertical: start=right.
// safe = {left,right,top,bottom} safe-area insets; start side never shrinks
// below side+safeStart.
function layoutMargins(screenWidth, side, fontSize, lineHeight, vertical, safe) {
  const s = safe || {};
  const safeStart = vertical ? (s.right || 0) : (s.left || 0);
  const safeEnd = vertical ? (s.left || 0) : (s.right || 0);
  const start = Math.max(0, side) + safeStart;
  const pitch = linePitch(fontSize, lineHeight);
  const usable = Math.max(pitch, screenWidth - start - Math.max(0, side) - safeEnd);
  const textWidth = linesPerPage(usable, fontSize, lineHeight) * pitch;
  const end = Math.max(Math.max(0, side) + safeEnd, screenWidth - start - textWidth);
  return { start, end, textWidth, stride: vertical ? textWidth : screenWidth }; // v2: vertical stride == visible textWidth (was W: ~3 columns skipped/page)
}
const LOAD_TIMEOUT_MS = 5000;
function shouldShowLoadFallback(elapsedMs, ready) {
  return !ready && elapsedMs >= LOAD_TIMEOUT_MS;
}
Object.assign(module.exports, { layoutMargins, LOAD_TIMEOUT_MS, shouldShowLoadFallback });

// --- Build13: slider-jump crash + double-display fixes (pure helpers) ---
// Resolve a whole-book slider fraction to a safe jump target. Any bad
// input (NaN/Infinity/out-of-range/empty book) yields a finite, in-range
// target instead of propagating into the WebView or position save.
function jumpTarget(chapterLengths, fraction) {
  const lengths = Array.isArray(chapterLengths) ? chapterLengths : [];
  if (!lengths.length) return { chapterIndex: 0, fractionInChapter: 0 };
  const loc = locateFraction(lengths, clamp01(fraction));
  const ci = clampIndex(loc.chapterIndex, lengths.length);
  return { chapterIndex: ci >= 0 ? ci : 0,
    fractionInChapter: clamp01(loc.fractionInChapter) };
}
// Page index for a fraction of a chapter with `count` pages; always a
// finite integer in [0, count-1] (mirrors the in-WebView guard).
function pageIndexForFraction(fraction, count) {
  const n = Math.max(1, Math.min(100000, Math.floor(Number(count)) || 1));
  return Math.min(n - 1, Math.max(0, Math.floor(clamp01(fraction) * n)));
}
// Clip insets (px) for the reader viewport so adjacent-page lines never
// show inside the fixed side margins (rest or mid-transition), which
// looked like duplicated/overlapping text. Vertical: start=right.
function readerClipInsets(vertical, startSide, endSide) {
  const start = Math.max(0, Math.floor(Number(startSide)) || 0);
  const end = Math.max(0, Math.floor(Number(endSide)) || 0);
  return vertical
    ? { top: 0, right: start, bottom: 0, left: end }
    : { top: 0, right: end, bottom: 0, left: start };
}
Object.assign(module.exports, { jumpTarget, pageIndexForFraction, readerClipInsets });

// --- Improvement plan v2 (2026-12-29): measurement, canonical position,
// async control, resources, <=2 WebViews, new paging, fixed branch ---
// Extraction spec v1 for canonical offsets: entities decoded, ruby
// readings excluded, hidden/script/style excluded, image = 1 unit
// (U+FFFC). Whitespace is collapsed for search/anchor compatibility with
// positions saved by earlier builds; spec version is recorded so a future
// change migrates instead of silently shifting saved positions.
const EXTRACT_SPEC_VERSION = 1;
function extractTextV1(xhtml) {
  return decodeEntities(String(xhtml || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<rt[^>]*>[\s\S]*?<\/rt>/gi, '')
    .replace(/<rp[^>]*>[\s\S]*?<\/rp>/gi, '')
    .replace(/<[^>]*\bhidden\b[^>]*>[\s\S]*?<\/[^>]+>/gi, ' ')
    .replace(/<[^>]*style\s*=\s*"[^"]*display\s*:\s*none[^"]*"[^>]*>[\s\S]*?<\/[^>]+>/gi, ' ')
    .replace(/<(img|image|object|embed)\b[^>]*>/gi, '\uFFFC')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, ' ')
    .replace(/<br[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ').trim();
}
// Snap a page/position boundary so it never splits a surrogate pair or a
// base+combining-mark sequence.
function snapOffset(text, offset) {
  const s = String(text || '');
  let i = Math.max(0, Math.min(s.length, Math.floor(Number(offset) || 0)));
  if (i > 0 && i < s.length) {
    const prev = s.charCodeAt(i - 1), next = s.charCodeAt(i);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) i--;
    while (i < s.length && /[\u0300-\u036f\u3099\u309a]/.test(s[i])) i++;
  }
  return i;
}
// Canonical position with a text anchor: restore finds the anchor in the
// chapter text first (same place after re-layout), else the offset ratio.
function anchorPosition(bookId, chapters, chapterIndex, fractionInChapter) {
  const pos = fractionToPosition(bookId, chapters, chapterIndex, fractionInChapter);
  if (!pos) return null;
  const c = chapters[clampIndex(chapterIndex, chapters.length)];
  const text = c ? countText(c.text != null ? c.text : c.xhtml) : '';
  const at = snapOffset(text, pos.offset);
  return { ...pos, offset: at, spec: EXTRACT_SPEC_VERSION,
    anchor: text.slice(at, at + 32) };
}
function restoreFraction(chapters, pos) {
  const loc = positionToFraction(chapters, pos);
  if (!loc) return null;
  const c = chapters[loc.chapterIndex];
  const text = c ? countText(c.text != null ? c.text : c.xhtml) : '';
  if (pos.anchor && text.length) {
    const at = text.indexOf(String(pos.anchor).slice(0, 32));
    if (at >= 0) return { ...loc, fractionInChapter: at / text.length, exact: true };
  }
  return { ...loc, exact: false };
}
// Generation control: every move gets a generation; only the newest
// generation may commit. Stale acks are dropped (slider overwrite = 0).
function nextGeneration(current) { return (Math.floor(Number(current) || 0) + 1); }
function isStaleAck(ackGeneration, latestGeneration) {
  if (ackGeneration == null) return false; // initial layout ack
  return Number(ackGeneration) < Number(latestGeneration);
}
// Content-process reload cap: at most `max` reloads per window, then an
// error view with a way back (never an unbounded reload loop).
function reloadDecision(timestamps, now, max, windowMs) {
  const limit = max || 2, win = windowMs || 60000;
  const recent = (timestamps || []).filter((t) => now - t < win);
  if (recent.length >= limit) return { action: 'error', recent };
  return { action: 'reload', delayMs: recent.length ? 800 * recent.length : 0,
    recent: [...recent, now] };
}
// Safe extraction path inside the book directory; null = reject.
function safeExtractPath(name) {
  const raw = String(name || '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null;
  const parts = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}
function isInsideDir(url, dirUri) {
  return typeof url === 'string' && typeof dirUri === 'string' &&
    (url === dirUri || url.startsWith(dirUri.endsWith('/') ? dirUri : dirUri + '/'));
}
// Fixed-layout page image path: img, SVG <image> wrapper, object/embed,
// CSS background. Returns the resolved in-book path or null.
function extractFixedImagePath(xhtml, chapterPath) {
  const s = String(xhtml || '');
  const patterns = [
    /<img\b[^>]*\ssrc\s*=\s*"([^"]+)"/i, /<img\b[^>]*\ssrc\s*=\s*'([^']+)'/i,
    /<image\b[^>]*(?:xlink:href|href)\s*=\s*"([^"]+)"/i,
    /<image\b[^>]*(?:xlink:href|href)\s*=\s*'([^']+)'/i,
    /<(?:object|embed)\b[^>]*(?:data|src)\s*=\s*"([^"]+)"/i,
    /background(?:-image)?\s*:[^;]*url\(\s*"?([^")]+)"?\s*\)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1] && !/^(data:|https?:|javascript:)/i.test(m[1])) {
      const p = safeExtractPath(resolvePath(dirOf(chapterPath || ''), m[1]));
      if (p) return p;
    }
  }
  return null;
}
// Fixed branch needs BOTH metadata and image-dominant pages; a per-book
// override ('fixed'|'normal') always wins (escape from mis-detection).
function fixedLayoutDecision(metaFixed, samplePages, override) {
  if (override === 'fixed') return true;
  if (override === 'normal') return false;
  if (!metaFixed) return false;
  const pages = samplePages || [];
  if (!pages.length) return true;
  const imagePages = pages.filter((p) => p && p.hasImage && (p.textLength || 0) < 200).length;
  return imagePages / pages.length >= 0.5;
}
// Memory budget: keep current +/-1 decoded images; evict the rest.
// Downsample target never below display size x2 (Retina floor).
const IMAGE_CACHE_BUDGET_BYTES = 64 * 1024 * 1024;
function imageCachePlan(entries, budgetBytes) {
  const budget = budgetBytes || IMAGE_CACHE_BUDGET_BYTES;
  const sorted = [...(entries || [])].sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
  let used = 0; const keep = [], evict = [];
  for (const e of sorted) {
    const size = Math.max(0, Number(e.decodedBytes) || 0);
    if (used + size <= budget || keep.length === 0) { keep.push(e.id); used += size; }
    else evict.push(e.id);
  }
  return { keep, evict, usedBytes: used, withinBudget: used <= budget || keep.length <= 1 };
}
function downsampleTarget(imgW, imgH, displayW, displayH) {
  const floorW = Math.max(1, (displayW || 1) * 2), floorH = Math.max(1, (displayH || 1) * 2);
  const scale = Math.min(1, Math.max(floorW / Math.max(1, imgW || 1),
    floorH / Math.max(1, imgH || 1)));
  return { width: Math.max(1, Math.round((imgW || 1) * scale)),
    height: Math.max(1, Math.round((imgH || 1) * scale)), scale };
}
// Page table layer 1: half-open offset ranges covering the chapter.
function buildPageRanges(totalUnits, unitsPerPage) {
  const total = Math.max(0, Math.floor(Number(totalUnits) || 0));
  const per = Math.max(1, Math.floor(Number(unitsPerPage) || 1));
  const ranges = [];
  for (let start = 0; start < total; start += per)
    ranges.push({ start, end: Math.min(total, start + per) });
  return ranges.length ? ranges : [{ start: 0, end: 0 }];
}
// Ack validation: vertical stride must equal visible text width and stay
// phase-aligned to the line pitch on every page (column-skip detector).
function ackValidate(ack) {
  const errors = [];
  if (!ack) return { ok: false, errors: ['no-ack'] };
  if (ack.vertical) {
    if (Math.abs(ack.stride - ack.textWidth) > 0.01) errors.push('stride!=textWidth');
    const phase = ack.pitch > 0 ? (ack.pageIndex * ack.stride) % ack.pitch : 0;
    if (Math.min(phase, ack.pitch - phase) > 0.01) errors.push('phase-drift');
  }
  if (!(ack.count >= 1) || ack.pageIndex < 0 || ack.pageIndex >= ack.count)
    errors.push('page-out-of-range');
  return { ok: errors.length === 0, errors };
}
// --- ack harness (pure simulation of the acceptance criteria) ---
function simulateTurns(totalUnits, unitsPerPage, turns) {
  const ranges = buildPageRanges(totalUnits, unitsPerPage);
  const seen = [];
  let page = 0;
  for (let i = 0; i < turns; i++) { seen.push(ranges[page]); page = Math.min(ranges.length - 1, page + 1); }
  const coverage = verifyPageRanges(totalUnits, ranges);
  return { pages: ranges.length, coverageOk: coverage.ok, errors: coverage.errors, seen: seen.length };
}
function simulateSlider(moves) {
  let latest = 0, committed = 0, overwrites = 0, shown = -1;
  const pending = [];
  (moves || []).forEach((target, i) => { latest = nextGeneration(latest); pending.push({ gen: latest, target }); });
  // Completions arrive in reverse order (worst case): only newest commits.
  for (const p of pending.reverse()) {
    if (isStaleAck(p.gen, latest)) continue;
    if (shown !== -1) overwrites++;
    shown = p.target; committed++;
  }
  return { committed, overwrites, shown };
}
Object.assign(module.exports, { EXTRACT_SPEC_VERSION, extractTextV1, snapOffset,
  anchorPosition, restoreFraction, nextGeneration, isStaleAck, reloadDecision,
  safeExtractPath, isInsideDir, extractFixedImagePath, fixedLayoutDecision,
  IMAGE_CACHE_BUDGET_BYTES, imageCachePlan, downsampleTarget, buildPageRanges,
  ackValidate, simulateTurns, simulateSlider });

// --- Build17 self-heal: relative paths + extraction verification ---
// iOS app-container UUIDs can change across updates, so any absolute
// file:// URI persisted in AsyncStorage (legacy coverUri) may point at
// a dead container. Persist only paths relative to documentDirectory
// ("books/<id>/cover.jpg") and re-resolve against the CURRENT
// documentDirectory on every launch.
function toRelativeBookPath(value) {
  if (typeof value !== 'string' || !value) return null;
  let s = value;
  try { s = decodeURI(s); } catch (e) { /* keep raw */ }
  s = s.replace(/\\/g, '/');
  const idx = s.indexOf('/books/');
  if (idx >= 0) s = s.slice(idx + 1);
  else if (s.startsWith('books/')) { /* already relative */ }
  else return null;
  const safe = safeExtractPath(s);
  return safe && safe.startsWith('books/') ? safe : null;
}
function resolveBookUri(documentDirectory, relativePath) {
  const rel = toRelativeBookPath(relativePath) ||
    (typeof relativePath === 'string' && relativePath.startsWith('books/')
      ? safeExtractPath(relativePath) : null);
  if (!documentDirectory || !rel) return null;
  const base = String(documentDirectory).endsWith('/')
    ? String(documentDirectory) : String(documentDirectory) + '/';
  return base + rel.split('/').map(encodeURIComponent).join('/');
}
// Migrate legacy absolute URIs in stored book metadata to relative
// paths. Returns { books, changed, changedIds }; callers clear any
// per-book failure flags for changedIds (a cover that "failed" only
// because its container UUID died must be retried).
function migrateBookMetaPaths(books) {
  const pairs = [['coverUri', 'coverPath'], ['epubUri', 'epubPath'],
    ['fileUri', 'epubPath'], ['extractDir', 'extractPath']];
  let changed = false;
  const changedIds = [];
  const out = (books || []).map((b) => {
    if (!b || typeof b !== 'object') return b;
    let next = b;
    for (const [oldKey, newKey] of pairs) {
      if (b[oldKey] == null && b[newKey] == null) continue;
      const rel = toRelativeBookPath(b[newKey]) || toRelativeBookPath(b[oldKey]);
      if (rel && (b[newKey] !== rel || b[oldKey] != null)) {
        if (next === b) next = { ...b };
        next[newKey] = rel;
        delete next[oldKey];
      } else if (!rel && b[oldKey] != null && b[newKey] == null) {
        // Unrecognisable legacy value: drop it rather than keep a
        // dead absolute URI; openBook re-derives cover/epub paths
        // from the book id.
        if (next === b) next = { ...b };
        delete next[oldKey];
      }
    }
    if (next !== b) { changed = true; if (b.id) changedIds.push(b.id); }
    return next;
  });
  return { books: out, changed, changedIds };
}
// Normalised in-EPUB path used both as extraction destination and as
// chapter read path, so the two can never disagree (percent-encoded
// zip entries vs decoded OPF hrefs, NFC/NFD, "." segments).
function normalizeEpubPath(name) {
  let s = String(name || '');
  try { s = decodeURIComponent(s); } catch (e) { /* keep raw */ }
  const safe = safeExtractPath(s);
  return safe ? safe.normalize('NFC') : null;
}
// Plan extraction from zip entry names. requiredPaths are spine paths
// that MUST exist after extraction; missing = required but absent
// from the zip itself (re-extraction cannot fix those), rejected =
// unsafe entry names (skipped, never written).
function extractPlan(entryNames, requiredPaths) {
  const byDest = new Map();
  const rejected = [];
  for (const name of entryNames || []) {
    if (!name || String(name).endsWith('/')) continue;
    const dest = normalizeEpubPath(name);
    if (!dest) { rejected.push(name); continue; }
    if (isSkippedEntry(dest)) continue; // __MACOSX/.DS_Store/mimetype
    byDest.set(dest, { name, dest }); // last duplicate wins
  }
  const missing = [];
  for (const req of requiredPaths || []) {
    const norm = normalizeEpubPath(req);
    if (!norm || !byDest.has(norm)) missing.push(req);
  }
  return { entries: [...byDest.values()], missing, rejected };
}
// Decide whether extracted files must be (re)written. The completion
// marker alone is NOT proof: a chapter file can be missing/truncated
// while the marker survives, which previously made the book
// permanently unreadable ("is not readable" on every open).
function needsReextract(state) {
  const s = state || {};
  if (!s.markerExists) return { reextract: true, reason: 'no-marker' };
  if ((s.missingOnDisk || []).length)
    return { reextract: true, reason: 'missing-on-disk' };
  if ((s.sizeMismatch || []).length)
    return { reextract: true, reason: 'size-mismatch' };
  return { reextract: false, reason: 'verified' };
}
Object.assign(module.exports, { toRelativeBookPath, resolveBookUri,
  migrateBookMetaPaths, normalizeEpubPath, extractPlan, needsReextract });

// --- Build18 freeze avoidance: chunked conversion + extraction order ---
// Converting 162 page images to base64 in one synchronous loop blocks
// the JS thread (fixed-layout book froze on open). Conversion and
// extraction are therefore chunked with event-loop yields, spine
// files are written first, and for fixed-layout books only the spine
// plus the first page images are awaited; the rest extract in the
// background in page order.
function base64ChunkRanges(totalBytes, chunkBytes) {
  const total = Math.max(0, Math.floor(Number(totalBytes) || 0));
  let chunk = Math.max(3, Math.floor(Number(chunkBytes) || 49152));
  chunk -= chunk % 3; // base64 groups are 3 bytes; only last may pad
  const ranges = [];
  for (let start = 0; start < total; start += chunk)
    ranges.push({ start, end: Math.min(total, start + chunk) });
  return ranges;
}
function shouldYield(startedAt, now, budgetMs) {
  return now - startedAt >= (budgetMs == null ? 8 : budgetMs);
}
const EXTRACT_SKIP = /(^|\/)(__MACOSX\/|\.DS_Store$)|^mimetype$/;
function isSkippedEntry(dest) { return EXTRACT_SKIP.test(String(dest || '')); }
// Priority paths first (in the given order), then the rest in their
// original order. Entries are extractPlan entries {name, dest}.
function extractionOrder(entries, priorityPaths) {
  const rank = new Map();
  (priorityPaths || []).forEach((p, i) => {
    const norm = normalizeEpubPath(p);
    if (norm && !rank.has(norm)) rank.set(norm, i);
  });
  return [...(entries || [])].sort((a, b) => {
    const ra = rank.has(a.dest) ? rank.get(a.dest) : Infinity;
    const rb = rank.has(b.dest) ? rank.get(b.dest) : Infinity;
    return ra - rb; // stable sort keeps original order within a rank
  });
}
Object.assign(module.exports, { base64ChunkRanges, shouldYield,
  isSkippedEntry, extractionOrder });

// --- Build20 direct-from-zip fallback ---
// If extraction (or its verification) fails on device, the book must
// still open: chapter XHTML and images are read straight from the
// in-memory zip entries, with image references inlined as data URIs.
// Nothing in this path depends on extracted files.
function mimeForPath(path) {
  const ext = String(path || '').split('.').pop().toLowerCase();
  return {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    bmp: 'image/bmp', avif: 'image/avif',
  }[ext] || 'application/octet-stream';
}
// dest (normalised) -> raw zip entry name, same normalisation as
// extraction, so spine paths find their entries even when the zip
// stores percent-encoded or differently-normalised names.
function zipIndex(entryNames) {
  const index = {};
  for (const entry of extractPlan(entryNames || [], []).entries)
    index[entry.dest] = entry.name;
  return index;
}
function zipEntryFor(index, path) {
  const norm = normalizeEpubPath(path);
  return norm && index ? (index[norm] || null) : null;
}
const RESOURCE_ATTR_RE =
  /(<(?:img|image|source|input)\b[^>]*?\s(?:src|xlink:href|href)\s*=\s*)("([^"]*)"|'([^']*)')/gi;
function resolveResourceRef(chapterPath, ref) {
  const raw = String(ref || '').trim();
  if (!raw || raw.startsWith('#') ||
      /^(data:|https?:|javascript:|file:|blob:)/i.test(raw)) return null;
  try {
    return safeExtractPath(resolvePath(dirOf(chapterPath || ''), raw));
  } catch (e) { return null; }
}
// Resolved in-book paths of every image-like reference in a chapter.
function resourceRefsInChapter(xhtml, chapterPath) {
  const out = [];
  const seen = new Set();
  String(xhtml || '').replace(RESOURCE_ATTR_RE, (whole, pre, quoted, dq, sq) => {
    const resolved = resolveResourceRef(chapterPath, dq != null ? dq : sq);
    if (resolved && !seen.has(resolved)) { seen.add(resolved); out.push(resolved); }
    return whole;
  });
  return out;
}
// Replace image references with data URIs from dataUriByPath
// (resolved path -> data URI). Unresolved references are left as-is.
function applyDataUris(xhtml, chapterPath, dataUriByPath) {
  return String(xhtml || '').replace(RESOURCE_ATTR_RE,
    (whole, pre, quoted, dq, sq) => {
      const resolved = resolveResourceRef(chapterPath, dq != null ? dq : sq);
      const uri = resolved && dataUriByPath ? dataUriByPath[resolved] : null;
      return uri ? pre + '"' + uri + '"' : whole;
    });
}
Object.assign(module.exports, { mimeForPath, zipIndex, zipEntryFor,
  resourceRefsInChapter, applyDataUris });
