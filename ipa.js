// ipa.js — tra IPA từ ipa-en.json (dùng chung cho service worker và trang reader)
(function (g) {
  // Hai từ điển: 'us' (ipa-en.json, ~126k từ) và 'uk' (ipa-en-uk.json, ~65k từ — Anh-Anh chuẩn RP)
  const FILES = { us: 'ipa-en.json', uk: 'ipa-en-uk.json' };
  const cache = {}, pend = {};

  function load(variant) {
    const v = variant === 'uk' ? 'uk' : 'us';
    if (cache[v]) return Promise.resolve(cache[v]);
    if (!pend[v]) {
      pend[v] = fetch(chrome.runtime.getURL(FILES[v]))
        .then(r => r.json())
        .then(d => (cache[v] = d))
        .catch(err => { console.warn('[ShadowTube] không nạp được ' + FILES[v], err); pend[v] = null; return null; });
    }
    return pend[v];
  }

  function lookupWord(raw, d) {
    const w = raw.toLowerCase().replace(/[’‘]/g, "'").replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '').replace(/^'+|'+$/g, '');
    if (!w) return null;
    if (d[w]) return d[w];
    if (w.endsWith("'s") && d[w.slice(0, -2)]) {
      const base = d[w.slice(0, -2)];
      if (/[szʃʒ]$|tʃ$|dʒ$/.test(base)) return base + 'ɪz';
      if (/[ptkfθ]$/.test(base)) return base + 's';
      return base + 'z';
    }
    if (w.includes('-')) {
      const parts = w.split('-').filter(Boolean).map(x => d[x]);
      if (parts.length && parts.every(Boolean)) return parts.join('');
    }
    return null;
  }

  // → { ipa, total, missing }  (từ không có trong từ điển giữ nguyên chữ gốc)
  function forText(text, d) {
    const words = text.match(/\S+/g) || [];
    let missing = 0;
    const out = words.map(w => {
      const ipa = lookupWord(w, d);
      if (ipa) return ipa;
      if (/[a-zA-Z]/.test(w)) missing++;
      return w.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '');
    }).filter(Boolean);
    return { ipa: out.join(' '), total: words.length, missing };
  }

  // IPA của một từ (không có → '')
  function word(w, d) { return (d && lookupWord(w, d)) || ''; }

  g.STIpa = { load, forText, word };
})(self);
