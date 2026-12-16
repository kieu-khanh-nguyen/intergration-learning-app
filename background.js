// background.js — Service worker (MV3)
// ShadowTube có 3 tool, mở từ popup của icon (hoặc phím tắt):
//   1. lookup  — bôi đen chữ trên bất kỳ trang nào → IPA + dịch (lookup.js)
//   2. youtube — panel script / loop / sóng âm trên YouTube (content.js)
//   3. article — trích script từ trang báo, mở trang đọc/copy (extract-article.js + reader.html)

importScripts('ipa.js', 'extract-article.js');

async function ensureAndSend(tabId, { css = [], js = [] }, msg) {
  try {
    await chrome.tabs.sendMessage(tabId, msg);
    return { ok: true };
  } catch {
    try {
      if (css.length) await chrome.scripting.insertCSS({ target: { tabId }, files: css });
      await chrome.scripting.executeScript({ target: { tabId }, files: js });
      await chrome.tabs.sendMessage(tabId, msg);
      return { ok: true };
    } catch (err) {
      console.error('ShadowTube: không thể kích hoạt trên tab này.', err);
      return { ok: false, error: 'Không chạy được trên trang này (trang hệ thống của Chrome / Web Store không cho phép extension).' };
    }
  }
}

async function runArticle(tab) {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractArticle });
    const data = res && res.result;
    if (!data || !data.body) return { ok: false, error: 'Không tìm thấy nội dung bài viết trên trang này.' };
    const key = 'st_reader_' + Date.now();
    await chrome.storage.local.set({ [key]: data });
    await chrome.tabs.create({ url: chrome.runtime.getURL('reader.html?k=' + key), index: tab.index + 1 });
    return { ok: true };
  } catch (err) {
    console.error('ShadowTube: lỗi trích bài báo', err);
    return { ok: false, error: 'Không đọc được trang này (trang hệ thống của Chrome không cho phép).' };
  }
}

async function runTool(tool, tab) {
  if (!tab || !tab.id) return { ok: false, error: 'Không tìm thấy tab đang mở.' };
  if (tool === 'youtube') {
    if (tab.url && !/^https:\/\/www\.youtube\.com\/watch/.test(tab.url)) {
      return { ok: false, error: 'Hãy mở một video YouTube (trang /watch) để dùng tool này.' };
    }
    return ensureAndSend(tab.id, { css: ['style.css'], js: ['content.js'] }, { type: 'TOGGLE_SHADOWTUBE' });
  }
  if (tool === 'lookup') {
    return ensureAndSend(tab.id, { js: ['lookup.js'] }, { type: 'TOGGLE_LOOKUP' });
  }
  if (tool === 'article') return runArticle(tab);
  return { ok: false, error: 'Tool không tồn tại.' };
}

// ── Phím tắt ────────────────────────────────────────────────────────────
const COMMAND_TOOL = { 'toggle-youtube': 'youtube', 'toggle-lookup': 'lookup', 'extract-article': 'article' };
chrome.commands.onCommand.addListener(async (cmd) => {
  const tool = COMMAND_TOOL[cmd];
  if (!tool) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const r = await runTool(tool, tab);
  if (!r.ok && tab && tab.id) {
    chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
    chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#C23A14' });
    setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {}), 2500);
  }
});

// ── Tra nhanh: nghĩa + IPA (US/UK) + loại từ + định nghĩa Anh–Việt / Việt–Anh ──
const VI_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
const POS_VI = {
  noun: 'danh từ', verb: 'động từ', adjective: 'tính từ', adverb: 'trạng từ', pronoun: 'đại từ',
  preposition: 'giới từ', conjunction: 'liên từ', interjection: 'thán từ', exclamation: 'thán từ',
  abbreviation: 'viết tắt', determiner: 'từ hạn định', article: 'mạo từ', particle: 'tiểu từ',
  numeral: 'số từ', prefix: 'tiền tố', suffix: 'hậu tố', 'phrasal verb': 'cụm động từ', idiom: 'thành ngữ',
  auxiliary: 'trợ động từ', 'modal verb': 'động từ khuyết thiếu', contraction: 'dạng rút gọn',
};

const TTS_DEFAULT = 'https://still-haze-1310.nguyenhuuduc1551994.workers.dev/';
// Dùng chung cho TTS_FETCH (phát nhạc) và TTS_DOWNLOAD (tải file)
async function ttsRequest(text, voice, withMime) {
  try {
    const url = ((await chrome.storage.local.get('st_tts_url')).st_tts_url || TTS_DEFAULT).replace(/\/+$/, '');
    const r = await fetch(`${url}/?text=${encodeURIComponent(String(text).slice(0, 600))}&voice=${encodeURIComponent(voice)}&rate=0`);
    if (!r.ok) return { ok: false };
    const buf = new Uint8Array(await r.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const out = { ok: true, b64: btoa(s) };
    if (withMime) out.mime = r.headers.get('content-type') || 'audio/mpeg';
    return out;
  } catch { return { ok: false }; }
}

const memo = new Map();
function memoize(key, fn) {
  if (memo.has(key)) return memo.get(key);
  const p = fn().catch(err => { memo.delete(key); throw err; });
  memo.set(key, p);
  if (memo.size > 500) memo.delete(memo.keys().next().value);
  return p;
}

function gtx(text, sl, tl) {
  return memoize(`g|${sl}|${tl}|${text}`, async () => {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx' +
      `&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&dt=bd&q=${encodeURIComponent(text)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('dữ liệu trả về không hợp lệ');
    return {
      translation: data[0].map(x => x && x[0]).filter(Boolean).join(''),
      detected: typeof data[2] === 'string' ? data[2] : '',
      groups: (data[1] || [])
        .map(gr => ({ pos: String(gr[0] || '').toLowerCase(), words: (gr[1] || []).slice(0, 6) }))
        .filter(gr => gr.words.length),
    };
  });
}

function dictEn(word) {
  return memoize('d|' + word.toLowerCase(), async () => {
    try {
      const r = await fetch('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word.toLowerCase()));
      if (!r.ok) return null;
      const arr = await r.json();
      if (!Array.isArray(arr)) return null;
      const byPos = {}, order = [], syn = {}, ant = {};
      let phon = '';
      arr.forEach(e => {
        phon = phon || e.phonetic || (e.phonetics || []).map(p => p.text).find(Boolean) || '';
        (e.meanings || []).forEach(m => {
          const pos = String(m.partOfSpeech || '').toLowerCase();
          if (!byPos[pos]) { byPos[pos] = []; syn[pos] = new Set(); ant[pos] = new Set(); order.push(pos); }
          (m.synonyms || []).forEach(x => syn[pos].add(x));
          (m.antonyms || []).forEach(x => ant[pos].add(x));
          (m.definitions || []).forEach(d => {
            byPos[pos].push({ en: d.definition || '', ex: d.example || '' });
            (d.synonyms || []).forEach(x => syn[pos].add(x));
            (d.antonyms || []).forEach(x => ant[pos].add(x));
          });
        });
      });
      const arr2 = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].slice(0, 8)]));
      return order.length ? { byPos, order, phon, syn: arr2(syn), ant: arr2(ant) } : null;
    } catch { return null; }
  });
}

const DM_TAG = { noun: 'n', verb: 'v', adjective: 'adj', adverb: 'adv' };
function datamuse(word, rel) {
  return memoize(`m|${rel}|${word.toLowerCase()}`, async () => {
    try {
      const r = await fetch(`https://api.datamuse.com/words?rel_${rel}=${encodeURIComponent(word.toLowerCase())}&md=p&max=40`);
      return r.ok ? await r.json() : [];
    } catch { return []; }
  });
}
async function relWords(word, pos, rel, have) {
  if (have && have.length) return have;
  if (!word || /\s/.test(word)) return [];
  const list = await datamuse(word, rel);
  const tag = DM_TAG[pos];
  const f = tag ? list.filter(x => (x.tags || []).includes(tag)) : list;
  return f.slice(0, 8).map(x => x.word);
}

async function trSafe(text, from, to) {
  if (!text) return '';
  try { return (await gtx(text, from, to)).translation; } catch { return ''; }
}

async function doLookup(text, lang) {
  try {
    text = String(text || '').trim();
    if (!text) return { mode: 'text', src: 'other', tl: lang, translation: '', ipaUs: '', ipaUk: '' };

    // IPA offline: tải độc lập — hỏng/không có từ điển thì vẫn tra được phần còn lại
    let dUS = null, dUK = null;
    try { dUS = await STIpa.load('us'); } catch (e) { console.warn('[ShadowTube] từ điển IPA (US) lỗi:', e); }
    const loadUK = async () => {
      if (dUK) return;
      try { dUK = await STIpa.load('uk'); } catch (e) { console.warn('[ShadowTube] từ điển IPA (UK) lỗi:', e); }
    };

    const tokens = text.match(/\S+/g) || [];
    let src = VI_RE.test(text) ? 'vi' : (/[A-Za-z]/.test(text) ? 'en' : 'other');
    const chooseTl = () => (src === 'vi' ? 'en' : (lang === 'en' ? 'vi' : lang));

    // Google Translate: nếu lỗi thì chỉ báo notice — KHÔNG được làm hỏng cả lookup,
    // vì IPA (offline) và định nghĩa từ điển vẫn còn dùng được.
    let g = null, gErr = '';
    try { g = await gtx(text, 'auto', chooseTl()); }
    catch (e) { gErr = (e && e.message) || String(e); console.warn('[ShadowTube] Google Translate lỗi:', gErr); }
    if (g && g.detected && g.detected !== 'en' && g.detected !== 'vi') src = 'other';

    const notice = g ? '' :
      '⚠️ Không dịch được (Google Translate trả lỗi' + (gErr ? ': ' + gErr : '') +
      ' — mạng/VPN/phần mềm diệt virus có thể đang chặn translate.googleapis.com). IPA và định nghĩa vẫn tra được bình thường.';

    const headOf = w => ({ word: w, us: STIpa.word(w, dUS), uk: STIpa.word(w, dUK) });

    if (tokens.length > 3 || text.length > 40) {
      const cov = d => {
        if (!d || src !== 'en') return '';
        const r = STIpa.forText(text.slice(0, 300), d);
        return r.total && (r.total - r.missing) / r.total >= 0.5 ? r.ipa : '';
      };
      if (src === 'en') await loadUK();
      return { mode: 'text', src, tl: chooseTl(), translation: g ? g.translation : '', ipaUs: cov(dUS), ipaUk: cov(dUK), notice };
    }

    let tl = chooseTl();
    if (g && g.detected === 'vi' && tl !== 'en') {
      src = 'vi'; tl = 'en';
      try { g = await gtx(text, 'auto', 'en'); }
      catch (e) { console.warn('[ShadowTube] Google Translate lỗi (chiều VI→EN):', e); }
    }
    if (g && g.detected === 'vi') src = 'vi';

    if (src === 'en') await loadUK();
    const out = { mode: 'dict', src, tl, translation: g ? g.translation : '', head: null, groups: [], notice };
    const showVi = tl === 'vi' || src === 'vi';
    const posVi = p => (showVi ? (POS_VI[p] || '') : '');
    const defTl = src === 'vi' ? 'vi' : tl;
    const pickDefs = (dict, pos, n) => {
      if (!dict) return [];
      const list = dict.byPos[pos] || dict.byPos[dict.order[0]] || [];
      return list.filter(d => d.en).slice(0, n);
    };
    const withTr = async defs => Promise.all(defs.map(async d => ({ en: d.en, ex: d.ex, tr: await trSafe(d.en, 'en', defTl) })));

    if (src === 'en' && tokens.length === 1) {
      const word = tokens[0].replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '') || text;
      const dict = await dictEn(word);   // tự có try/catch bên trong — hỏng thì trả null
      out.head = headOf(word);
      if (!out.head.us && dict && dict.phon) out.head.us = dict.phon.replace(/^\/|\/$/g, '');
      const gmap = {};
      (g ? g.groups : []).forEach(x => { gmap[x.pos] = x.words; });
      const order = dict ? dict.order.slice() : [];
      (g ? g.groups : []).forEach(x => { if (!order.includes(x.pos)) order.push(x.pos); });
      out.groups = await Promise.all(order.slice(0, 4).map(async pos => ({
        pos, posVi: posVi(pos), words: gmap[pos] || [], head: null,
        defs: dict && dict.byPos[pos] ? await withTr(dict.byPos[pos].filter(d => d.en).slice(0, 2)) : [],
        syn: await relWords(word, pos, 'syn', dict && dict.syn[pos]),
        ant: await relWords(word, pos, 'ant', dict && dict.ant[pos]),
      })));
    } else if (src === 'vi') {
      let gs = g ? g.groups.slice(0, 4) : [];
      if (!gs.length && g && g.translation && !/\s/.test(g.translation.trim())) gs = [{ pos: '', words: [g.translation.trim()] }];
      out.groups = await Promise.all(gs.map(async x => {
        const w = x.words[0];
        const single = w && !/\s/.test(w);
        const dict = single ? await dictEn(w) : null;
        const dp = dict ? (dict.byPos[x.pos] ? x.pos : dict.order[0]) : x.pos;
        return {
          pos: x.pos, posVi: posVi(x.pos), words: x.words,
          head: single ? headOf(w) : null,
          defs: await withTr(pickDefs(dict, x.pos, 1)),
          syn: single ? await relWords(w, dp, 'syn', dict && dict.syn[dp]) : [],
          ant: single ? await relWords(w, dp, 'ant', dict && dict.ant[dp]) : [],
        };
      }));
    } else {
      out.groups = (g ? g.groups.slice(0, 4) : []).map(x => ({ pos: x.pos, posVi: posVi(x.pos), words: x.words, head: null, defs: [] }));
    }
    return out;
  } catch (err) {
    console.warn('[ShadowTube] lookup lỗi', err);
    return { mode: 'text', src: 'other', tl: lang, translation: '', ipaUs: '', ipaUk: '', notice: '⚠️ Lỗi tra cứu: ' + ((err && err.message) || err) };
  }
}

function getCaptionTracksFromPage() {
  try {
    const player = document.querySelector('#movie_player');
    let tracks = null;
    if (player && typeof player.getPlayerResponse === 'function') {
      tracks = player.getPlayerResponse()?.captions?.playerCaptionsTracklistRenderer?.captionTracks || null;
    }
    if (!tracks && window.ytInitialPlayerResponse) {
      tracks = window.ytInitialPlayerResponse.captions?.playerCaptionsTracklistRenderer?.captionTracks || null;
    }
    if (!tracks || !tracks.length) return null;
    return tracks.map((t) => ({ baseUrl: t.baseUrl, languageCode: t.languageCode || '', kind: t.kind || '' }));
  } catch { return null; }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg && msg.type) {
    case 'FETCH_CAPTION_TRACKS': {
      const tabId = sender.tab?.id;
      if (!tabId) { sendResponse({ ok: false, tracks: null }); return false; }
      chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: getCaptionTracksFromPage })
        .then((results) => {
          const tracks = results && results[0] ? results[0].result : null;
          sendResponse({ ok: !!(tracks && tracks.length), tracks });
        }).catch(() => sendResponse({ ok: false, tracks: null }));
      return true;
    }
    case 'RUN_TOOL': { runTool(msg.tool, msg.tab).then(sendResponse); return true; }
    case 'LOOKUP': { doLookup(String(msg.text || ''), msg.lang || 'vi').then(sendResponse); return true; }
    case 'TTS_FETCH': { ttsRequest(msg.text, msg.voice, false).then(sendResponse); return true; }
    case 'TTS_DOWNLOAD': { ttsRequest(msg.text, msg.voice, true).then(sendResponse); return true; }
    case 'TRANSLATE': {
      gtx(String(msg.text || '').slice(0, 1000), 'auto', String(msg.tl || 'vi'))
        .then(r => sendResponse({ ok: true, translation: r.translation, detected: r.detected }))
        .catch(e => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true;
    }
    case 'LOOKUP_STATE': {
      const tabId = sender.tab?.id;
      if (tabId) {
        chrome.action.setBadgeText({ tabId, text: msg.on ? 'ON' : '' });
        chrome.action.setBadgeBackgroundColor({ tabId, color: '#316AC5' });
      }
      return false;
    }
    default: return false;
  }
});

const TTS_ORIGIN_RULE = {
  id: 1, priority: 1,
  action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Origin', operation: 'set', value: 'https://kieu-khanh-nguyen.github.io' }] },
  condition: { urlFilter: '||workers.dev/', resourceTypes: ['xmlhttprequest', 'other'] },
};
function installTtsRule() {
  chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1], addRules: [TTS_ORIGIN_RULE] }).catch(e => console.warn('ShadowTube TTS rule', e));
}
chrome.runtime.onInstalled.addListener(installTtsRule);
chrome.runtime.onStartup.addListener(installTtsRule);
installTtsRule();