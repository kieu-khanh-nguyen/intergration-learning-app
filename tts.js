// tts.js — Panel phải "Nghe & luyện": chọn nội dung → chọn giọng Azure → tạo file nghe (Cloudflare Worker)
// → đẩy sang practice.js (luyện cả bài: sóng âm + loop A–B). Tô vàng câu đang đọc trong cả bài
// (tiêu đề, giới thiệu, nội dung). Kéo thanh giữa để đổi kích thước 2 panel.
// Nội dung đọc = Tiêu đề (nếu tick) → Giới thiệu (nếu tick) → các đoạn bài; dòng Byline KHÔNG đọc.
(() => {
  'use strict';
  const DEFAULT_URL = 'https://still-haze-1310.nguyenhuuduc1551994.workers.dev/';
  const artEl = document.getElementById('art');            // root tô vàng + theo dõi sửa chữ (tiêu đề + giới thiệu + nội dung)
  const tbBtn = document.getElementById('b-tts');
  if (!artEl || !tbBtn) return;

  // [nhãn nhóm, locale, [Tên:giới tính(:ok = ✅ đã kiểm chứng)]]  → id = <locale>-<Tên>Neural
  const VOICES = [
    ['🇺🇸 Anh–Mỹ', 'en-US', ['Aria:f:ok', 'Jenny:f', 'Michelle:f', 'Emma:f', 'Ava:f', 'Ana:f', 'EmmaMultilingual:f:ok', 'AvaMultilingual:f:ok',
      'Guy:m', 'Davis:m', 'Christopher:m', 'Eric:m', 'Andrew:m', 'Brian:m', 'Roger:m', 'Steffan:m', 'AndrewMultilingual:m:ok', 'BrianMultilingual:m:ok']],
    ['🇬🇧 Anh–Anh', 'en-GB', ['Sonia:f', 'Libby:f', 'Maisie:f', 'Ryan:m', 'Thomas:m']],
    ['🇦🇺 Anh–Úc', 'en-AU', ['Natasha:f', 'William:m:ok']],
    ['🇨🇦 Anh–Canada', 'en-CA', ['Clara:f', 'Liam:m']],
    ['🇮🇳 Anh–Ấn Độ', 'en-IN', ['Neerja:f', 'Prabhat:m']],
    ['🇮🇪 Anh–Ireland', 'en-IE', ['Emily:f', 'Connor:m']],
    ['🇳🇿 Anh–New Zealand', 'en-NZ', ['Molly:f', 'Mitchell:m']],
    ['🇸🇬 Anh–Singapore', 'en-SG', ['Luna:f', 'Wayne:m']],
    ['🇿🇦 Anh–Nam Phi', 'en-ZA', ['Leah:f', 'Luke:m']],
    ['🇭🇰 Anh–Hong Kong', 'en-HK', ['Yan:f', 'Sam:m']],
    ['🇰🇪 Anh–Kenya', 'en-KE', ['Asilia:f', 'Chilemba:m']],
    ['🇳🇬 Anh–Nigeria', 'en-NG', ['Ezinne:f', 'Abeo:m']],
    ['🇵🇭 Anh–Philippines', 'en-PH', ['Rosa:f', 'James:m']],
    ['🇹🇿 Anh–Tanzania', 'en-TZ', ['Imani:f', 'Elimu:m']],
    ['🇻🇳 Tiếng Việt', 'vi-VN', ['HoaiMy:f', 'NamMinh:m']],
    ['🇨🇳 中文', 'zh-CN', ['Xiaoxiao:f', 'Xiaoyi:f', 'Yunjian:m', 'Yunxi:m', 'Yunxia:m', 'Yunyang:m']],
    ['🇯🇵 日本語', 'ja-JP', ['Nanami:f', 'Keita:m']],
    ['🇰🇷 한국어', 'ko-KR', ['SunHi:f', 'InJoon:m']],
    ['🇫🇷 Français', 'fr-FR', ['Denise:f', 'Eloise:f', 'Henri:m']],
    ['🇨🇦 Français (CA)', 'fr-CA', ['Sylvie:f', 'Jean:m']],
    ['🇩🇪 Deutsch', 'de-DE', ['Katja:f', 'Conrad:m']],
    ['🇪🇸 Español (ES)', 'es-ES', ['Elvira:f', 'Alvaro:m']],
    ['🇲🇽 Español (MX)', 'es-MX', ['Dalia:f', 'Jorge:m']],
    ['🇧🇷 Português', 'pt-BR', ['Francisca:f', 'Antonio:m']],
    ['🇮🇹 Italiano', 'it-IT', ['Elsa:f', 'Diego:m', 'Isabella:f']],
    ['🇷🇺 Русский', 'ru-RU', ['Svetlana:f', 'Dmitry:m']],
    ['🇹🇭 ไทย', 'th-TH', ['Premwadee:f', 'Niwat:m']],
    ['🇮🇩 Indonesia', 'id-ID', ['Gadis:f', 'Ardi:m']],
  ];
  const SAMPLES = {
    en: 'Hello, this is a sample of my voice. How does it sound to you?', vi: 'Xin chào, đây là giọng đọc thử. Bạn thấy giọng này thế nào?',
    zh: '你好，这是试听。', ja: 'こんにちは、これは試聴です。', ko: '안녕하세요, 시험 음성입니다.', fr: 'Bonjour, ceci est un essai de voix.',
    de: 'Hallo, das ist eine Hörprobe.', es: 'Hola, esta es una prueba de voz.', pt: 'Olá, esta é uma amostra de voz.',
    ru: 'Привет, это пробный голос.', it: 'Ciao, questa è una prova vocale.', th: 'สวัสดี นี่คือเสียงตัวอย่าง', id: 'Halo, ini contoh suara.',
  };
  const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/;

  // ── Panel phải (2 panel: trái = script, phải = Nghe & luyện) ──
  const splitEl = document.getElementById('split'), paneL = document.getElementById('pane-l'), paneR = document.getElementById('pane-r'), gutter = document.getElementById('gutter');
  paneR.innerHTML = `
    <div class="side-head">🔊 Nghe &amp; luyện</div>
    <div class="tts">
      <div class="step">
        <div class="step-h"><i>1</i> Chọn nội dung cần nghe</div>
        <div class="tts-row">
          <label title="Đọc tiêu đề bài báo (câu số 1…)"><input type="checkbox" id="t-title" checked> Tiêu đề</label>
          <label title="Đọc phần giới thiệu / sapo (tiếp sau tiêu đề)"><input type="checkbox" id="t-desc" checked> Giới thiệu</label>
          <select id="t-scope" title="Phần muốn nghe">
            <option value="all">Toàn bộ</option>
            <option value="range">Từ câu … đến câu …</option>
            <option value="sel">Phần bôi đen</option>
          </select>
          <span id="t-rangebox">Câu <input id="t-from" type="number" min="1" value="1"> → <input id="t-to" type="number" min="1" value="5"></span>
          <button id="t-pick" title="Bôi đen đoạn trong bài rồi bấm nút này">📌 Lấy phần bôi đen</button>
          <button id="t-list" class="lnk" title="Click = đặt câu bắt đầu · Shift+click = đặt câu kết thúc">☰ Chọn theo câu</button>
          <span id="t-count" class="tts-count"></span>
        </div>
        <div id="t-sents" class="tts-sents" hidden></div>
      </div>
      <div class="step">
        <div class="step-h"><i>2</i> Chọn giọng đọc</div>
        <div class="tts-row">
          <select id="t-voice"></select>
          <input id="t-vcustom" type="text" placeholder="vd: en-GB-SoniaNeural" spellcheck="false" hidden>
          <button id="t-prev" title="Nghe thử giọng này">🔈 Thử</button>
        </div>
        <div class="tts-row">
          <label>Tốc độ <input id="t-rate" type="range" min="-50" max="100" step="5" value="0"><span id="t-ratev">0%</span></label>
          <label>Cao độ <input id="t-pitch" type="range" min="-50" max="50" step="5" value="0"><span id="t-pitchv">0%</span></label>
        </div>
      </div>
      <div class="step">
        <div class="step-h"><i>3</i> Tạo file nghe</div>
        <div class="tts-row">
          <button id="t-make" class="pri" title="Đọc từng câu bằng giọng đã chọn, ghép thành 1 file, rồi đẩy sang bước 4">🎧 Tạo file nghe</button>
          <button id="t-adv" class="lnk">⚙ Nâng cao ▾</button>
        </div>
        <div id="t-now" class="step-now"></div>
        <div id="t-advbox" class="tts-adv" hidden>
          <label>Nghỉ giữa các câu <input id="t-gap" type="number" min="0" step="100" value="400"> ms</label>
          <label title="Số câu tải cùng lúc. Tăng = nhanh hơn, nhưng Worker có thể trả lỗi 429 nếu quá cao">Luồng song song <input id="t-conc" type="number" min="1" max="12" step="1" value="5"></label>
          <label style="width:100%">Worker <input id="t-url" type="text" spellcheck="false" title="URL Cloudflare Worker TTS"></label>
        </div>
      </div>
    </div>
    <div id="t-ph" class="ph"><i>4</i> Luyện cả bài (sóng âm &amp; loop A–B) sẽ hiện ở đây sau khi tạo file nghe.</div>`;
  const $ = id => paneR.querySelector('#' + id);

  // giọng nói: optgroup theo vùng miền (✅ = đã kiểm chứng)
  const vsel = $('t-voice');
  VOICES.forEach(([label, loc, names]) => {
    const og = document.createElement('optgroup');
    og.label = label + ' · ' + loc;
    names.forEach(n => {
      const [name, g, ok] = n.split(':');
      const o = document.createElement('option');
      o.value = `${loc}-${name}Neural`;
      o.textContent = (ok ? '✅ ' : '') + name.replace(/Multilingual$/, ' Multilingual') + ' · ' + (g === 'f' ? 'Female' : 'Male') + ' (' + loc.split('-')[1] + ')';
      og.appendChild(o);
    });
    vsel.appendChild(og);
  });
  const oc = document.createElement('option');
  oc.value = '__custom'; oc.textContent = '✏ Nhập tên giọng khác…';
  vsel.appendChild(oc);
  vsel.value = 'en-US-AriaNeural';

  // ── Mở / đóng panel phải + kéo đổi kích thước (có nhớ) ──
  const ST = 'st_pane';
  let paneSt = { open: true, pct: 55 };
  function paintPane() {
    splitEl.classList.toggle('solo', !paneSt.open);
    paneL.style.setProperty('--lw', paneSt.pct + '%');
    tbBtn.classList.toggle('on', paneSt.open);
    if (paneSt.open) sync();
  }
  function savePane() { try { chrome.storage.local.set({ [ST]: paneSt }); } catch {} }
  tbBtn.onclick = () => { paneSt.open = !paneSt.open; paintPane(); savePane(); };
  gutter.addEventListener('pointerdown', e => {
    e.preventDefault();
    gutter.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    const mv = ev => {
      const r = splitEl.getBoundingClientRect();
      paneSt.pct = Math.round(Math.min(78, Math.max(25, (ev.clientX - r.left) / r.width * 100)) * 10) / 10;
      paneL.style.setProperty('--lw', paneSt.pct + '%');
    };
    const up = () => {
      gutter.removeEventListener('pointermove', mv); gutter.removeEventListener('pointerup', up);
      document.body.classList.remove('dragging'); savePane();
    };
    gutter.addEventListener('pointermove', mv); gutter.addEventListener('pointerup', up);
  });
  gutter.addEventListener('dblclick', () => { paneSt.pct = 55; paintPane(); savePane(); });
  $('t-adv').onclick = () => { const b = $('t-advbox'); b.hidden = !b.hidden; $('t-adv').textContent = b.hidden ? '⚙ Nâng cao ▾' : '⚙ Nâng cao ▴'; };
  document.addEventListener('st-practice-open', () => {
    $('t-ph').hidden = true;
    setTimeout(() => { const p = paneR.querySelector('.pr'); if (p) p.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 60);
  });
  document.addEventListener('st-practice-close', () => { $('t-ph').hidden = false; });

  // ── Lưu cài đặt ──
  const FIELDS = ['t-scope', 't-from', 't-to', 't-title', 't-desc', 't-voice', 't-vcustom', 't-rate', 't-pitch', 't-gap', 't-conc', 't-url'];
  const KEY = 'st_tts_cfg';
  $('t-url').value = DEFAULT_URL;
  const save = () => {
    const o = {};
    FIELDS.forEach(f => { const el = $(f); o[f] = el.type === 'checkbox' ? el.checked : el.value; });
    try { chrome.storage.local.set({ [KEY]: o, st_tts_url: $('t-url').value.trim() || DEFAULT_URL }); } catch {}
  };
  const ready = (async () => {
    try {
      const r = await chrome.storage.local.get([KEY, ST]);
      const o = r[KEY];
      if (o) FIELDS.forEach(f => {
        const el = $(f);
        if (el.type === 'checkbox') el.checked = o[f] === true || o[f] === 'on' || o[f] === 'true';
        else if (o[f] != null && o[f] !== '') el.value = o[f];
      });
      if (!vsel.value) vsel.value = 'en-US-AriaNeural';
      if (r[ST]) paneSt = Object.assign(paneSt, r[ST]);
    } catch {}
    paintPane();
  })();

  // ── Tách câu ──
  const ABBR = /\b(Mr|Mrs|Ms|Dr|Prof|St|vs|Jr|Sr|No|Inc|Ltd|U\.S|U\.K|e\.g|i\.e)\.$/;
  function split(text) {
    const out = [];
    text.split(/\n+/).map(s => s.trim().replace(/^- /, '')).filter(Boolean).forEach(p => {
      const parts = p.split(/(?<=[.!?…]["”’')\]]*)\s+/);
      let cur = '';
      parts.forEach(s => {
        cur = cur ? cur + ' ' + s : s;
        if (!ABBR.test(cur)) { out.push(cur.trim()); cur = ''; }
      });
      if (cur.trim()) out.push(cur.trim());
    });
    return out.filter(s => /[\p{L}\p{N}]/u.test(s));
  }

  // ── Nội dung đọc: Tiêu đề (tick) → Giới thiệu (tick) → các đoạn bài, đánh số 1,2,3… liên tục.
  //    Dòng Byline KHÔNG nằm trong nội dung đọc. ──
  let pickedSel = '';
  // Mỗi đơn vị là { text, kind, idx } — kind: 'title' | 'desc' | 'p' | 'sel';
  // kind/idx để STTts.rangeFor tua đúng đoạn trên sóng âm bước ④.
  function units() {
    const out = [];
    const R = window.STReader;
    if (!R) return out;
    if ($('t-title').checked) split(R.titleText()).forEach((s, i) => out.push({ text: s, kind: 'title', idx: i }));
    if ($('t-desc').checked) split(R.descText()).forEach((s, i) => out.push({ text: s, kind: 'desc', idx: i }));
    R.paragraphs().forEach((s, i) => out.push({ text: s, kind: 'p', idx: i }));
    return out;
  }

  function getRange() {
    const scope = $('t-scope').value;
    if (scope === 'sel') return split(pickedSel || (getSelection().toString() || '').trim()).map(s => ({ text: s, kind: 'sel', idx: 0 }));
    const all = units();
    if (scope === 'all') return all;
    const a = Math.max(1, parseInt($('t-from').value) || 1);
    const b = Math.max(a, parseInt($('t-to').value) || a);
    return all.slice(a - 1, b);
  }

  function effVoice() { return vsel.value === '__custom' ? $('t-vcustom').value.trim() : vsel.value; }
  function sync() {
    const scope = $('t-scope').value;
    $('t-rangebox').style.display = scope === 'range' ? '' : 'none';
    $('t-pick').style.display = scope === 'sel' ? '' : 'none';
    $('t-list').style.display = scope === 'sel' ? 'none' : '';
    $('t-vcustom').hidden = vsel.value !== '__custom';
    $('t-ratev').textContent = $('t-rate').value + '%';
    $('t-pitchv').textContent = $('t-pitch').value + '%';
    const total = units().length, n = getRange().length;
    $('t-count').textContent = `${n}/${total} câu`;
  }
  FIELDS.forEach(f => $(f).addEventListener('input', () => { sync(); save(); }));
  new MutationObserver(() => { if (paneSt.open) sync(); }).observe(artEl, { childList: true, characterData: true, subtree: true });

  $('t-pick').addEventListener('mousedown', e => e.preventDefault());
  $('t-pick').onclick = () => {
    const t = getSelection().toString().trim();
    if (!t) { now('⚠ Hãy bôi đen một đoạn trong bài trước.'); return; }
    pickedSel = t; sync(); now('✓ Đã chọn phần bôi đen (' + split(t).length + ' câu)');
  };
  $('t-list').onclick = () => {
    const box = $('t-sents');
    box.hidden = !box.hidden;
    if (box.hidden) return;
    box.textContent = '';
    units().forEach((s, i) => {
      const d = document.createElement('div');
      d.className = 'tts-s';
      d.textContent = (i + 1) + '. ' + s.text;
      d.onclick = e => {
        $('t-scope').value = 'range';
        if (e.shiftKey) $('t-to').value = i + 1; else { $('t-from').value = i + 1; if (+$('t-to').value < i + 1) $('t-to').value = i + 1; }
        sync(); save();
      };
      box.appendChild(d);
    });
  };

  // ── Tô vàng câu đang đọc trong bài (CSS Custom Highlight) — tìm trong CẢ #art
  //    (tiêu đề + giới thiệu + nội dung), không chỉ phần nội dung ──
  const hlOK = !!(window.CSS && CSS.highlights && window.Highlight);
  let hlLast = 0;
  const HL = {
    reset() { hlLast = 0; },
    clear() { if (hlOK) CSS.highlights.delete('st-now'); },
    show(text) {
      if (!hlOK || !text) return;
      const w = document.createTreeWalker(artEl, NodeFilter.SHOW_TEXT);
      const ns = [], starts = [];
      let full = '', n;
      while ((n = w.nextNode())) { ns.push(n); starts.push(full.length); full += n.nodeValue; }
      let idx = full.indexOf(text, hlLast);
      if (idx < 0) idx = full.indexOf(text);
      if (idx < 0) { HL.clear(); return; }
      hlLast = idx;
      const loc = pos => { let i = starts.length - 1; while (i > 0 && starts[i] > pos) i--; return [ns[i], pos - starts[i]]; };
      const [sn, so] = loc(idx), [en, eo] = loc(idx + text.length);
      const r = new Range();
      r.setStart(sn, so); r.setEnd(en, eo);
      CSS.highlights.set('st-now', new Highlight(r));
      const rc = r.getBoundingClientRect(), pr = paneL.getBoundingClientRect();
      if (rc.top < pr.top + 40 || rc.bottom > pr.bottom - 40) paneL.scrollBy({ top: rc.top - pr.top - pr.height * 0.3, behavior: 'smooth' });
    },
  };
  window.STHL = HL;

  // ── Âm thanh từ Worker ──
  const cache = new Map();
  function now(t) { $('t-now').textContent = t; }
  function fetchAudio(text, voiceOverride) {
    const base = ($('t-url').value.trim() || DEFAULT_URL).replace(/\/+$/, '');
    const voice = voiceOverride || effVoice(), rate = $('t-rate').value, pitch = $('t-pitch').value;
    if (!VOICE_RE.test(voice)) return Promise.reject(new Error('Tên giọng không hợp lệ (dạng en-GB-SoniaNeural)'));
    const key = [voice, rate, pitch, base, text].join('|');
    if (!cache.has(key)) {
      const p = fetch(`${base}/?text=${encodeURIComponent(text)}&voice=${encodeURIComponent(voice)}&rate=${rate}&pitch=${pitch}`)
        .then(async r => {
          if (!r.ok) throw new Error('Worker lỗi ' + r.status + ': ' + (await r.text()).slice(0, 120));
          return URL.createObjectURL(await r.blob());
        })
        .catch(e => { cache.delete(key); throw e; });
      cache.set(key, p);
      if (cache.size > 200) {
        const k = cache.keys().next().value;
        cache.get(k).then(u => URL.revokeObjectURL(u)).catch(() => {});
        cache.delete(k);
      }
    }
    return cache.get(key);
  }
  // API cho para.js: lấy giọng Bước 2 / tách câu / tải audio — dùng được cả khi panel phải đang đóng
  window.STTTS = {
    fetchAudio, effVoice, split,
    cfg: () => ({ voice: effVoice(), rate: $('t-rate').value, pitch: $('t-pitch').value }),
  };

  // thử giọng
  const pv = new Audio();
  $('t-prev').onclick = async () => {
    const v = effVoice();
    const sample = SAMPLES[(v.split('-')[0] || 'en')] || SAMPLES.en;
    now('⏳ Đang lấy giọng thử…');
    try { const u = await fetchAudio(sample); pv.src = u; await pv.play(); now('🔈 ' + v); }
    catch (e) { now('⚠ ' + (e.message || e)); }
  };

  // ── Tạo file nghe → luyện cả bài ──
  $('t-make').onclick = async () => {
    await ready;
    const list = getRange();
    if (!list.length) { now('⚠ Không có nội dung để tạo file (kiểm tra phạm vi / phần bôi đen).'); return; }
    if (!window.STPractice) { now('⚠ Thiếu practice.js'); return; }
    $('t-make').disabled = true;
    try {
      await window.STPractice.build(list, { fetchAudio, gap: Math.max(0, parseInt($('t-gap').value) || 0), conc: Math.min(12, Math.max(1, parseInt($('t-conc').value) || 5)), note: now });
      now(`✓ Đã tạo file nghe ${list.length} câu — luyện cả bài ở bước 4 bên dưới`);
      HL.reset();
    } catch (e) { now('⚠ ' + (e.message || e) + ' — kiểm tra URL Worker / CORS.'); }
    finally { $('t-make').disabled = false; }
  };

  sync();
})();