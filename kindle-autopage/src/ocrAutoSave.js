// OCR自動保存の純粋ロジック（React Native非依存、単体テスト対象）
// ページ送り後に撮影したテキストの重複判定と保存形式を担当する。

const DEFAULT_DELAY_SECONDS = 1;
const MIN_DELAY_SECONDS = 0;
const MAX_DELAY_SECONDS = 5;
const DUPLICATE_SIMILARITY_THRESHOLD = 0.92;

// 撮影待ち時間（秒）を0〜5秒、0.5秒刻みに丸める。不正値は初期値1秒。
function clampDelaySeconds(seconds) {
  if (!Number.isFinite(seconds)) return DEFAULT_DELAY_SECONDS;
  return Math.min(MAX_DELAY_SECONDS, Math.max(MIN_DELAY_SECONDS, Math.round(seconds * 2) / 2));
}

// 比較用に空白・改行を落とす（OCRの改行位置の揺れで別ページ扱いしないため）
function normalizeText(text) {
  return String(text || '').replace(/\s+/g, '');
}

// 簡易ハッシュ（FNV-1a 32bit）。完全一致の高速判定用。
function hashText(text) {
  const normalized = normalizeText(text);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function bigrams(normalized) {
  const set = new Map();
  for (let i = 0; i + 1 < normalized.length; i++) {
    const gram = normalized.slice(i, i + 2);
    set.set(gram, (set.get(gram) || 0) + 1);
  }
  return set;
}

// 文字bigramのDice係数（0〜1）。OCRの誤認識が数文字あっても同一ページとみなすため。
function similarity(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length < 2 || nb.length < 2) return 0;
  const ga = bigrams(na);
  const gb = bigrams(nb);
  let overlap = 0;
  for (const [gram, count] of ga) {
    overlap += Math.min(count, gb.get(gram) || 0);
  }
  return (2 * overlap) / (na.length - 1 + (nb.length - 1));
}

// 保存すべきか判定する。戻り値 {save, reason}
// reason: 'empty' | 'duplicate' | 'new'
function shouldSave(newText, lastSavedText, threshold = DUPLICATE_SIMILARITY_THRESHOLD) {
  if (!normalizeText(newText)) return { save: false, reason: 'empty' };
  if (lastSavedText && hashText(newText) === hashText(lastSavedText)) {
    return { save: false, reason: 'duplicate' };
  }
  if (lastSavedText && similarity(newText, lastSavedText) >= threshold) {
    return { save: false, reason: 'duplicate' };
  }
  return { save: true, reason: 'new' };
}

// 保存ファイルへ追記する1ページ分の形式。ページ区切りと撮影時刻を含む。
function formatEntry(seq, timestampIso, text) {
  return '--- OCR ' + seq + ' ' + timestampIso + ' ---\n' + String(text || '').trim() + '\n';
}

module.exports = {
  DEFAULT_DELAY_SECONDS,
  MIN_DELAY_SECONDS,
  MAX_DELAY_SECONDS,
  DUPLICATE_SIMILARITY_THRESHOLD,
  clampDelaySeconds,
  normalizeText,
  hashText,
  similarity,
  shouldSave,
  formatEntry,
};
