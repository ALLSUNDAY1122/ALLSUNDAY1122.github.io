/*
 * sanitize.js — pure-function XHTML sanitizer for the EPUB PoC.
 *
 * Intended use: foliate-js `transformTarget` (or any place where a
 * chapter's XHTML string is available before it reaches the DOM).
 *
 *   const { sanitizeChapter } = require('./sanitize.js')   // Node / CJS
 *   import sanitize from './sanitize.js'                   // ESM (CJS interop)
 *   window.PocSanitize.sanitizeChapter(html)               // browser <script>
 *
 * It is deliberately string-based (no DOMParser) so the exact same code
 * runs in Node tests and in a WebView, and so it can run *before* the
 * markup is parsed/executed by the browser.
 *
 * Removed:
 *   - elements: script, iframe, object, embed, form, base,
 *               meta[http-equiv="refresh"]
 *   - attributes: on* event handlers, srcdoc
 *   - URLs: javascript:, vbscript:, data:text/html in URL-bearing
 *           attributes (href, src, xlink:href, action, formaction, ...)
 *   - style attributes containing javascript:/expression(
 *
 * Everything else — body text, ruby/rt, local image references,
 * relative/https links, classes, ids — is preserved as-is.
 *
 * This is a PoC sanitizer, not a general-purpose HTML sanitizer:
 * it assumes reasonably well-formed XHTML from an EPUB chapter.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.PocSanitize = api;
  }
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DANGEROUS_ELEMENTS = ['script', 'iframe', 'object', 'embed', 'form', 'base'];

  // Attributes whose value is (or can be) a URL.
  var URL_ATTRIBUTES = {
    href: true, src: true, 'xlink:href': true, action: true,
    formaction: true, poster: true, background: true, cite: true,
    data: true, manifest: true, ping: true, longdesc: true, usemap: false,
  };

  function decodeEntitiesForCheck(value) {
    return value
      .replace(/&#x([0-9a-fA-F]+);?/g, function (_, hex) {
        return String.fromCharCode(parseInt(hex, 16));
      })
      .replace(/&#(\d+);?/g, function (_, dec) {
        return String.fromCharCode(parseInt(dec, 10));
      })
      .replace(/&colon;/gi, ':')
      .replace(/&tab;/gi, '\t')
      .replace(/&newline;/gi, '\n')
      .replace(/&amp;/gi, '&');
  }

  function isDangerousUrl(rawValue) {
    if (rawValue == null) return false;
    // Strip quotes the caller may have left on, then normalize the way
    // browsers do before scheme dispatch: entities decoded, and ASCII
    // whitespace/control characters ignored inside the scheme.
    var value = String(rawValue).trim();
    if (
      (value.charAt(0) === '"' && value.charAt(value.length - 1) === '"') ||
      (value.charAt(0) === "'" && value.charAt(value.length - 1) === "'")
    ) {
      value = value.slice(1, -1);
    }
    var normalized = decodeEntitiesForCheck(value)
      .replace(/[\u0000-\u0020\u007f]/g, '')
      .toLowerCase();
    return (
      normalized.indexOf('javascript:') === 0 ||
      normalized.indexOf('vbscript:') === 0 ||
      normalized.indexOf('data:text/html') === 0
    );
  }

  function removeDangerousElements(html) {
    var result = html;
    for (var i = 0; i < DANGEROUS_ELEMENTS.length; i++) {
      var tag = DANGEROUS_ELEMENTS[i];
      // Paired element including its contents. Repeat for nesting
      // (e.g. <object><object>...</object></object>); the non-greedy
      // match removes the innermost complete pair each pass, and any
      // leftover opening/closing tags are removed below.
      var paired = new RegExp(
        '<' + tag + '\\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>[\\s\\S]*?</' + tag + '\\s*>',
        'gi'
      );
      var previous;
      do {
        previous = result;
        result = result.replace(paired, '');
      } while (result !== previous);
      // Self-closing / void / stray opening or closing tags.
      var single = new RegExp(
        '</?' + tag + '\\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*/?>',
        'gi'
      );
      result = result.replace(single, '');
    }
    return result;
  }

  function removeMetaRefresh(html) {
    return html.replace(
      /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*\/?>/gi,
      function (tagText) {
        var match = /http-equiv\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+))/i.exec(tagText);
        if (!match) return tagText;
        var value = (match[1] || match[2] || match[3] || '').trim().toLowerCase();
        return value === 'refresh' ? '' : tagText;
      }
    );
  }

  function sanitizeAttributes(html) {
    // Match a start tag, tolerating '>' inside quoted attribute values.
    var tagPattern = /<([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
    return html.replace(tagPattern, function (whole, tagName, attrText, slash) {
      if (!attrText || !attrText.trim()) return whole;
      var kept = [];
      var attrPattern = /([^\s"'<>\/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>=`]+))?/g;
      var match;
      var sawAttribute = false;
      while ((match = attrPattern.exec(attrText)) !== null) {
        sawAttribute = true;
        var name = match[1];
        var value = match[2]; // includes quotes when quoted; may be undefined
        var lower = name.toLowerCase();

        if (lower.length > 2 && lower.indexOf('on') === 0) continue; // on* handlers
        if (lower === 'srcdoc') continue;
        if (URL_ATTRIBUTES[lower] && isDangerousUrl(value)) continue;
        if (lower === 'style' && value) {
          var styleCheck = decodeEntitiesForCheck(value).toLowerCase();
          if (styleCheck.indexOf('javascript:') !== -1 ||
              styleCheck.indexOf('expression(') !== -1) {
            continue;
          }
        }
        kept.push(value === undefined ? name : name + '=' + value);
      }
      if (!sawAttribute) return whole;
      return '<' + tagName +
        (kept.length ? ' ' + kept.join(' ') : '') +
        (slash ? '/' : '') + '>';
    });
  }

  /**
   * Sanitize one chapter's XHTML string.
   * @param {string} xhtml
   * @returns {string} sanitized XHTML (input returned unchanged if not a string)
   */
  function sanitizeChapter(xhtml) {
    if (typeof xhtml !== 'string') return xhtml;
    var result = removeDangerousElements(xhtml);
    result = removeMetaRefresh(result);
    result = sanitizeAttributes(result);
    // Attribute stripping cannot resurrect elements, but a second
    // element pass guards against constructs the first pass could only
    // see after a nested removal (defense in depth, still pure).
    result = removeDangerousElements(result);
    result = removeMetaRefresh(result);
    return result;
  }

  return {
    sanitizeChapter: sanitizeChapter,
    sanitize: sanitizeChapter,
    isDangerousUrl: isDangerousUrl,
    default: sanitizeChapter,
  };
});
