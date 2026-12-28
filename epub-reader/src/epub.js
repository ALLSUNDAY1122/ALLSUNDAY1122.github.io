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
  const coverMeta = String(xml).match(/<meta[^>]*name\s*=\s*"cover"[^>]*>/);
  if (coverMeta) { const cid = attr(coverMeta[0], 'content'); if (cid && manifest[cid]) cover = manifest[cid].path; }
  if (!cover) {
    const c = Object.values(manifest).find((i) => /(^|\s)cover-image(\s|$)/.test(i.properties));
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
function inlineImages(xhtml, chapterPath, files, encodeBase64) {
  const base = dirOf(chapterPath);
  const toDataUri = (src) => {
    if (/^(data:|https?:)/.test(src)) return null;
    const p = resolvePath(base, src);
    const ext = (p.split('.').pop() || '').toLowerCase();
    if (files[p] && IMAGE_MIME[ext]) {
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
  const lengths = (chapterLengths || []).map((n) => Math.max(1, n || 0));
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  const before = lengths.slice(0, chapterIndex).reduce((a, b) => a + b, 0);
  const frac = Math.min(1, Math.max(0, fractionInChapter || 0));
  const overall = (before + (lengths[chapterIndex] || 0) * frac) / total;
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

// Tap direction: vertical books advance on left tap, horizontal on right.
function tapDirection(vertical, side) {
  // EPUB-FIX-20261228-05: left tap = next, right tap = previous,
  // centre tap = toggle operation mode (both writing directions).
  if (side === 'center') return 0;
  return side === 'left' ? 1 : -1;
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
module.exports.tapDirection = tapDirection;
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
  return Math.max(1, (fontSize || 18) * (lineHeight || 1.8));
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
  const lengths = (chapterLengths || []).map((n) => Math.max(1, n || 0));
  const curLen = lengths[chapterIndex] || 1;
  const charsPerPage = Math.max(1, curLen / Math.max(1, pagesInChapter || 1));
  const pagesPerChapter = lengths.map((n) => Math.max(1, Math.round(n / charsPerPage)));
  const total = pagesPerChapter.reduce((a, b) => a + b, 0);
  const before = pagesPerChapter.slice(0, chapterIndex).reduce((a, b) => a + b, 0);
  const current = Math.min(total, before + Math.min(pageInChapter || 0, pagesPerChapter[chapterIndex] - 1) + 1);
  return { total, current, pagesPerChapter, charsPerPage };
}
// Map a whole-book fraction (slider / page list) to chapter + fraction.
function locateFraction(chapterLengths, fraction) {
  const lengths = (chapterLengths || []).map((n) => Math.max(1, n || 0));
  const total = lengths.reduce((a, b) => a + b, 0) || 1;
  let target = Math.min(1, Math.max(0, fraction || 0)) * total;
  for (let i = 0; i < lengths.length; i++) {
    if (target < lengths[i] || i === lengths.length - 1) {
      return { chapterIndex: i, fractionInChapter: Math.min(1, target / lengths[i]) };
    }
    target -= lengths[i];
  }
  return { chapterIndex: 0, fractionInChapter: 0 };
}
// Slider mapping: vertical books put the start of the book at the right end.
function sliderToFraction(value, vertical) {
  const v = Math.min(1, Math.max(0, value || 0));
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
