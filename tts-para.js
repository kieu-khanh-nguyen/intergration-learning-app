// tts-para.js v2 — Nút ▶ / 🔁 / ⬇ từng đoạn, đi theo panel "Nghe & luyện".
//
// Luồng:
//  1) Nếu bước ③ đã tạo file nghe  → dùng window.STTts (hook, xem cuối file)
//     để tua đúng đoạn trên sóng âm, phát / loop A–B / cắt tải.
//  2) Nếu chưa có file nghe         → tạo riêng đoạn đó bằng giọng ở bước ②
//     và tốc độ đang chọn ở bước ④.
// Luôn đọc text TRỰC TIẾP từ DOM lúc bấm (không chốt lúc chèn nút).

(function () {
  'use strict';

  const CACHE = window.__stTtsCache || (window.__stTtsCache = new Map());
  const VOICE_RE = /^[a-z]{2,3}-[A-Z]{2}-/;       // vd en-US-AndrewMultilingualNeural
  const RATE_RE = /^\s*([0-9.]+)\s*[×x]\s*$/i;    // nhãn nút tốc độ: 0.5× 1× ...

  // ── Lấy text sạch (bỏ nhóm nút) ──────────────────────────────────────
  function textOf(el) {
    const c = el.cloneNode(true);
    c.querySelectorAll('.st-tts-ctrl').forEach(n => n.remove());
    return (c.innerText || c.textContent || '').replace(/\r/g, '').trim();
  }

  // ── Giọng: từ ô chọn giọng ở bước ② ──────────────────────────────────
  function panelVoice() {
    if (window.STTts && STTts.getVoice) { const v = STTts.getVoice(); if (v) return v; }
    for (const s of document.querySelectorAll('#pane-r select')) {
      if (VOICE_RE.test(s.value || '')) return s.value;
    }
    return null;
  }
  async function storedVoice() {
    try { return (await chrome.storage.local.get('st_tts_voice')).st_tts_voice || null; } catch { return null; }
  }
  function detectLang(t) {
    return /[àáạảãâăèéẹẻẽêìíịỉĩòóọỏõôơùúụủũưỳýỵỷỹđ]/i.test(t) ? 'vi' : 'en';
  }
  async function resolveVoice(text) {
    return panelVoice() || (await storedVoice()) ||
      (detectLang(text) === 'vi' ? 'vi-VN-HoaiMyNeural' : 'en-US-AriaNeural');
  }

  // ── Tốc độ: từ nhóm nút 0.5× … 1.25× ở bước ④ ───────────────────────
  function panelRate() {
    if (window.STTts && STTts.getRate) { const r = STTts.getRate(); if (r) return r; }
    for (const b of document.querySelectorAll('#pane-r button')) {
      const m = RATE_RE.exec(b.textContent);
      if (m && /\b(on|active|sel|selected)\b/.test(b.className)) return parseFloat(m[1]);
    }
    return 1;
  }
  // ── Shadowing: tốc độ + khoảng nghỉ giữa các lần lặp (dùng chung mọi đoạn) ──
  const SPEEDS = [0.5, 0.75, 0.9, 1, 1.25];
  const GAPS = [{ v: 400, l: '0.4s' }, { v: 800, l: '0.8s' }, { v: 1500, l: '1.5s' }, { v: 0, l: 'Auto' }]; // Auto = bằng thời lượng đoạn → kịp nhại theo
  const ls = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  let bar = null;                             // thanh ⏮ ▶ ⏭ (tạo trong buildBar)
  let userRate = ls.get('st_rate', null);     // null = theo panel
  let gapIdx = ls.get('st_gap', 1);
  let gapCustom = ls.get('st_gapms', null);   // ms do thanh trượt đặt; null = dùng nấc có sẵn / Auto
  let volume = ls.get('st_vol', 100);         // % (0–200)
  let pitch = ls.get('st_pitch', 0);          // nửa cung (-12…+12), gửi kèm khi TẠO âm thanh
  const gapIsAuto = () => gapCustom == null && (GAPS[gapIdx] || {}).v === 0;
  const gapLabel = () => gapCustom != null ? (gapCustom / 1000).toFixed(1) + 's' : GAPS[gapIdx].l;
  const nearestIdx = r => SPEEDS.reduce((b, v, i) => Math.abs(v - r) < Math.abs(SPEEDS[b] - r) ? i : b, 0);

  // Âm lượng: Web Audio GainNode → vượt 100% được (khuếch đại)
  let actx = null, master = null;
  function routeAudio(a) {
    try {
      if (!actx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw 0;
        actx = new AC(); master = actx.createGain(); master.connect(actx.destination);
        master.gain.value = volume / 100;
      }
      actx.resume();
      actx.createMediaElementSource(a).connect(master);
      return true;
    } catch { a.volume = Math.min(1, volume / 100); return false; }
  }
  function setVolume(v) {
    volume = v; ls.set('st_vol', v);
    if (master) master.gain.value = v / 100;
    if (cur.audio && !master) cur.audio.volume = Math.min(1, v / 100);
    if (window.STTts && STTts.setVolume) { try { STTts.setVolume(v / 100); } catch {} }
  }

  const curRate = () => userRate || panelRate();
  const curGapMs = audioDurMs => {            // audioDurMs: thời lượng đoạn ở tốc độ gốc
    const g = GAPS[gapIdx] || GAPS[1];
    if (gapCustom != null) return gapCustom;
    return g.v === 0 ? Math.round(audioDurMs / curRate()) : g.v;
  };

  function refreshChips() {
    if (!bar) return;
    const r = curRate();
    bar.speeds.forEach(x => x.classList.toggle('on', parseFloat(x.dataset.v) === r));
    bar.gap.textContent = '⏱ ' + gapLabel();
    refreshBar();
  }
  function applyRate() {
    if (cur.audio) cur.audio.playbackRate = curRate();
    if (window.STTts && STTts.setRate) { try { STTts.setRate(curRate()); } catch {} }
    refreshChips();
  }
  let syncing = false;
  function syncPanelButton(v) {               // bấm nút tương ứng ở bước ④ để panel đổi theo
    for (const b of document.querySelectorAll('#pane-r button')) {
      const m = RATE_RE.exec(b.textContent);
      if (m && parseFloat(m[1]) === v) { syncing = true; try { b.click(); } finally { syncing = false; } break; }
    }
  }
  // Bấm nút tốc độ của panel → đồng bộ về các nút ở đoạn
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('#pane-r button');
    const m = b && RATE_RE.exec(b.textContent);
    if (m && !syncing) { userRate = parseFloat(m[1]); ls.set('st_rate', userRate); setTimeout(applyRate, 0); }
  });

  // ── Tô từ đang đọc trong đoạn (CSS Custom Highlight, ước lượng theo ký tự — không đụng DOM) ──
  // Trước đây gọi window.STWords nhưng không file nào định nghĩa → tô từ không bao giờ chạy.
  const STWords = (() => {
    const ok = !!(window.CSS && CSS.highlights && window.Highlight);
    function clear() { if (ok) try { CSS.highlights.delete('st-word'); } catch {} }
    function follow(el, audio) {
      if (!ok || !el || !audio) return;
      clear();
      const off = () => clear();
      audio.addEventListener('ended', off, { once: true });
      audio.addEventListener('pause', off, { once: true });
      audio.addEventListener('timeupdate', () => {
        if (audio.paused) { clear(); return; }
        const d = audio.duration || 0;
        if (!d) return;
        const f = Math.min(1, audio.currentTime / d);
        const parts = [];
        (function walk(node) {
          if (node.nodeType === 3) {
            const re = /\S+/g; let m;
            while ((m = re.exec(node.nodeValue))) parts.push({ node, o: m.index, l: m[0].length });
          } else if (node.nodeType === 1 && !node.classList.contains('st-tts-ctrl')) {
            [...node.childNodes].forEach(walk);
          }
        })(el);
        const total = parts.reduce((s, p2) => s + p2.l, 0) || 1;
        let acc = 0;
        for (const p2 of parts) {
          const a0 = acc / total, b0 = (acc + p2.l) / total; acc += p2.l;
          if (f >= a0 && f < b0) {
            const r = document.createRange();
            r.setStart(p2.node, p2.o); r.setEnd(p2.node, p2.o + p2.l);
            try { CSS.highlights.set('st-word', new Highlight(r)); } catch {}
            return;
          }
        }
        clear();
      });
    }
    return { follow, clear };
  })();
  window.STWords = STWords;

  // ── Trạng thái phát ──────────────────────────────────────────────────
  const cur = { audio: null, btn: null, token: 0, timer: 0, el: null, loop: false, count: 0 };

  function stopAll() {
    cur.token++;
    clearTimeout(cur.timer);
    cur.el = null;
    if (window.STTts && STTts.stop) { try { STTts.stop(); } catch {} }
    if (cur.audio) {
      cur.audio.onended = null;
      try { cur.audio.pause(); } catch {}
      cur.audio.src = '';
      cur.audio = null;
    }
    { const old = cur.btn; cur.btn = null; if (old) setBtn(old, false); }
    STWords.clear();
    refreshBar();
  }

  // Nút đang chạy đổi thành ⏹ (đỏ); bấm lần nữa = dừng
  function setBtn(btn, on, label) {
    if (on) {
      if (!btn.dataset.lbl) btn.dataset.lbl = btn.textContent;
      btn.textContent = label || '⏹';
      btn.classList.add('active');
    } else {
      if (btn.dataset.lbl) btn.textContent = btn.dataset.lbl;
      delete btn.dataset.lbl;
      btn.classList.remove('active');
    }
    refreshBar();
  }

  // ── Xác định đoạn: kind + index (để tra mốc thời gian trên sóng âm) ──
  function locate(el) {
    if (el.id === 'art-title') return { kind: 'title', idx: 0 };
    if (el.id === 'art-desc') return { kind: 'desc', idx: 0 };
    const all = [...document.querySelectorAll('#body .pp')].filter(p => textOf(p));
    return { kind: 'p', idx: all.indexOf(el) };
  }
  function rangeOf(el) {
    const T = window.STTts;
    if (!T || !T.hasAudio || !T.hasAudio() || !T.rangeFor) return null;
    const { kind, idx } = locate(el);
    return T.rangeFor(kind, idx) || null;   // {start,end} giây, hoặc null nếu đoạn không nằm trong file
  }

  // ── Tạo MP3 riêng cho 1 đoạn (fallback) ──────────────────────────────
  async function fetchAudio(text, voice, download) {
    const key = `${download ? 'dl::' : ''}${voice}::p${pitch}::${text}`;
    if (CACHE.has(key)) return CACHE.get(key);
    const res = await new Promise(r => {
      try { chrome.runtime.sendMessage({ type: download ? 'TTS_DOWNLOAD' : 'TTS_FETCH', text, voice, pitch: pitch || undefined }, r); }
      catch { r(null); }
    });
    if (res && res.ok && res.b64) { CACHE.set(key, res.b64); return res.b64; }
    return null;
  }

  const busy = (btn, on) => {
    if (on) { btn._lbl = btn.textContent; btn.textContent = '⏳'; btn.disabled = true; }
    else { btn.textContent = btn._lbl || btn.textContent; btn.disabled = false; }
  };

  // ── ▶ / 🔁 (bấm lần nữa để dừng) ───────────────────────────────────
  async function play(el, loop, btn, force) {
    if (!force && cur.btn === btn) { stopAll(); return; }     // đang chạy / đang tải → dừng
    stopAll();
    const my = cur.token;
    cur.el = el; cur.loop = loop; cur.count = 0;
    selectEl(el);
    cur.btn = btn;
    if (loop && ramp.on) { userRate = ramp.from; applyRate(); syncPanelButton(userRate); }   // bắt đầu ở tốc độ thấp
    setBtn(btn, true, '⏳');

    const range = rangeOf(el);
    if (range) {                                     // dùng file nghe của bước ③
      setBtn(btn, true);
      STTts.playRange(range.start, range.end, {
        loop, rate: curRate(), gap: curGapMs(0),
        onend: () => { if (my === cur.token) stopAll(); },
        onloop: () => { cur.count++; rampTick(); },
      });
      return;
    }

    const text = textOf(el);
    if (!text) { stopAll(); return; }
    const b64 = await fetchAudio(text, await resolveVoice(text), false);
    if (my !== cur.token) return;                    // người dùng đã bấm dừng / bấm đoạn khác
    if (!b64) { stopAll(); alert('Không tạo được âm thanh (kiểm tra mạng / TTS Worker).'); return; }

    const a = new Audio('data:audio/mpeg;base64,' + b64);
    a.playbackRate = curRate();
    routeAudio(a);
    cur.audio = a;
    setBtn(btn, true);
    if (loop) {
      a.onended = () => {
        if (cur.audio !== a) return;
        cur.timer = setTimeout(() => {          // nghỉ để người nghe nhại theo
          if (cur.audio !== a) return;
          cur.count++; rampTick();               // đủ N lần → tăng một nấc tốc độ
          a.currentTime = 0; a.playbackRate = curRate(); a.play().catch(() => {});
        }, curGapMs((a.duration || 0) * 1000));
      };
    } else {
      a.onended = () => { if (cur.audio === a) stopAll(); };
    }
    STWords.follow(el, a);
    a.play().catch(e => { console.warn('[ShadowTube] play lỗi', e); if (cur.audio === a) stopAll(); });
  }

  // Phím Esc = dừng mọi thứ đang phát / loop
  document.addEventListener('keydown', e => { if (e.key === 'Escape') stopAll(); });

  // ── ⬇ ───────────────────────────────────────────────────────────────
  function save(href, name) {
    const a = document.createElement('a');
    a.href = href; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }
  async function download(el, btn) {
    const range = rangeOf(el);
    if (range && window.STTts && STTts.exportRange) {   // cắt từ file nghe → WAV
      busy(btn, true);
      try {
        const blob = await STTts.exportRange(range.start, range.end);
        const url = URL.createObjectURL(blob);
        save(url, `shadowtube_${Date.now()}.wav`);
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } finally { busy(btn, false); }
      return;
    }
    const text = textOf(el);
    if (!text) return;
    busy(btn, true);
    const b64 = await fetchAudio(text, await resolveVoice(text), true);
    busy(btn, false);
    if (!b64) return alert('Không tải được âm thanh.');
    save('data:audio/mpeg;base64,' + b64, `shadowtube_${Date.now()}.mp3`);
  }


  // ── Thẻ ⚙: Âm lượng · Tốc độ · Cao độ · Nghỉ giữa các lần lặp ────────
  function buildSettings() {
    const pop = document.createElement('div');
    pop.className = 'st-set'; pop.hidden = true;
    pop.innerHTML = `
      <div class="st-row"><span class="st-lbl">Âm lượng</span><span class="st-val" data-v="vol"></span></div>
      <input type="range" data-k="vol" min="0" max="200" step="5">
      <div class="st-note">Trên 100% là khuếch đại bằng Web Audio — quá lớn có thể bị rè.</div>
      <div class="st-two">
        <div>
          <div class="st-row"><span class="st-lbl">Tốc độ</span><span class="st-val" data-v="spd"></span></div>
          <input type="range" data-k="spd" min="-50" max="100" step="5">
        </div>
        <div>
          <div class="st-row"><span class="st-lbl">Cao độ</span><span class="st-val" data-v="pit"></span></div>
          <input type="range" data-k="pit" min="-12" max="12" step="1">
        </div>
      </div>
      <div class="st-row"><span class="st-lbl">Nghỉ giữa các lần lặp</span><span class="st-val" data-v="gap"></span></div>
      <input type="range" data-k="gap" min="0" max="3000" step="100">
      <label class="st-auto"><input type="checkbox" data-k="auto"> Auto — nghỉ bằng thời lượng đoạn (kịp nhại theo)</label>
      <div class="st-note">Cao độ áp dụng cho âm thanh tạo mới (Worker cần nhận tham số <code>pitch</code>).</div>`;
    const q = k => pop.querySelector(`[data-k="${k}"]`), v = k => pop.querySelector(`[data-v="${k}"]`);
    const sign = n => (n > 0 ? '+' : '') + n;
    function sync() {
      const p = Math.round((curRate() - 1) * 100);
      q('vol').value = volume;  v('vol').textContent = volume + '%';
      q('spd').value = p;       v('spd').textContent = sign(p) + '%';
      q('pit').value = pitch;   v('pit').textContent = sign(pitch);
      const auto = gapIsAuto(), ms = gapCustom != null ? gapCustom : (GAPS[gapIdx] || {}).v || 0;
      q('gap').value = ms; q('gap').disabled = auto;
      q('auto').checked = auto;
      v('gap').textContent = auto ? 'Auto' : ms + ' ms';
    }
    pop.addEventListener('input', e => {
      const k = e.target.dataset && e.target.dataset.k; if (!k) return;
      const n = parseFloat(e.target.value);
      if (k === 'vol') setVolume(n);
      else if (k === 'spd') {
        userRate = Math.round((1 + n / 100) * 100) / 100; ls.set('st_rate', userRate);
        applyRate();
        if (SPEEDS.includes(userRate)) syncPanelButton(userRate);
      } else if (k === 'pit') { pitch = n; ls.set('st_pitch', n); }
      else if (k === 'gap') { gapCustom = n; ls.set('st_gapms', n); }
      else if (k === 'auto') {
        if (e.target.checked) { gapCustom = null; gapIdx = GAPS.length - 1; ls.set('st_gap', gapIdx); ls.set('st_gapms', null); }
        else { gapCustom = parseFloat(q('gap').value) || 800; ls.set('st_gapms', gapCustom); }
      }
      refreshChips();
    });
    return { pop, sync };
  }

  // ── Thanh ⏮ ▶ ⏭ + tốc độ shadowing ──────────────────────────────────
  let selIdx = 0;
  const dummy = document.createElement('button');   // nút "ảo" để play() quản lý trạng thái
  const items = () => [...document.querySelectorAll('#art-title, #art-desc, #body .pp')]
    .filter(e => textOf(e).length > 0);
  let loopOn = ls.get('st_loop', false);

  function selectEl(el) {
    const list = items(), i = list.indexOf(el);
    if (i < 0) return;
    selIdx = i;
    document.querySelectorAll('.st-sel').forEach(n => n.classList.remove('st-sel'));
    el.classList.add('st-sel');
    refreshBar();
  }
  function refreshBar() {
    if (!bar) return;
    const playing = !!cur.btn;
    bar.play.textContent = playing ? '⏹' : '▶';
    bar.play.classList.toggle('active', playing);
    bar.loop.classList.toggle('on', loopOn);
    if (bar.setSync) bar.setSync();
    if (bar.ramp) { bar.ramp.classList.toggle('on', ramp.on); bar.ramp.textContent = ramp.on ? `🎚 ${ramp.from}→${ramp.to}×` : '🎚 Ngưỡng'; }
    bar.info.textContent = `${Math.min(selIdx + 1, items().length)}/${items().length} đoạn · ${curRate()}×`;
  }
  function goTo(delta) {
    const list = items();
    if (!list.length) return;
    selIdx = Math.max(0, Math.min(list.length - 1, selIdx + delta));
    const el = list[selIdx];
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (cur.btn) play(el, cur.loop, dummy, true);     // đang phát → chuyển đoạn, giữ nguyên chế độ lặp
    else selectEl(el);
  }
  function buildBar() {
    const pane = document.getElementById('pane-l');
    if (!pane || document.getElementById('st-nav')) return;
    const box = document.createElement('div');
    box.id = 'st-nav';
    const mk = (txt, title, fn, cls) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'st-nav-btn' + (cls ? ' ' + cls : '');
      b.textContent = txt; b.title = title; b.onclick = fn;
      box.appendChild(b); return b;
    };
    bar = {};
    mk('⏮', 'Đoạn trước (giữ nguyên chế độ lặp)', () => goTo(-1));
    bar.play = mk('▶', 'Phát / dừng đoạn đang chọn (Esc = dừng)', () => {
      if (cur.btn) { stopAll(); return; }
      const el = items()[selIdx]; if (el) play(el, loopOn, dummy, true);
    });
    mk('⏭', 'Đoạn kế (giữ nguyên chế độ lặp)', () => goTo(1));
    bar.loop = mk('🔁 Lặp', 'Bật / tắt lặp cho đoạn đang chọn', () => {
      loopOn = !loopOn; ls.set('st_loop', loopOn);
      if (cur.btn && cur.el) play(cur.el, loopOn, dummy, true); else refreshBar();
    });
    const sp = document.createElement('span'); sp.className = 'st-nav-speeds';
    bar.speeds = SPEEDS.map(v => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'st-nav-btn st-nav-sp'; b.dataset.v = v;
      b.textContent = v + '×'; b.title = 'Tốc độ ' + v + '×';
      b.onclick = () => { userRate = v; ls.set('st_rate', v); applyRate(); syncPanelButton(v); };
      sp.appendChild(b); return b;
    });
    box.appendChild(sp);
    bar.gap = mk('', 'Nghỉ giữa các lần lặp để nhại theo (Auto = bằng thời lượng đoạn)', () => {
      gapCustom = null; ls.set('st_gapms', null);
      gapIdx = (gapIdx + 1) % GAPS.length; ls.set('st_gap', gapIdx); refreshChips();
    });
    const opts = v => SPEEDS.map(x => `<option value="${x}"${x === v ? ' selected' : ''}>${x}×</option>`).join('');
    const pop = document.createElement('div');
    pop.className = 'st-ramp'; pop.hidden = true;
    pop.innerHTML = `
      <label><input type="checkbox" data-r="on"${ramp.on ? ' checked' : ''}> Tự tăng tốc khi lặp (ngưỡng)</label>
      <label>Từ <select data-r="from">${opts(ramp.from)}</select></label>
      <label>Đến (ngưỡng) <select data-r="to">${opts(ramp.to)}</select></label>
      <label>Mỗi <input type="number" data-r="n" min="1" max="10" value="${ramp.n}"> lần lặp</label>
      <small>Vd 0.5× → 1×, mỗi 2 lần: nghe 2 lần ở 0.5×, rồi 0.75×, 0.9×… tới 1× thì giữ nguyên.</small>`;
    pop.addEventListener('change', e => {
      const k = e.target.dataset && e.target.dataset.r; if (!k) return;
      if (k === 'on') ramp.on = e.target.checked;
      else if (k === 'n') ramp.n = Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 1));
      else ramp[k] = parseFloat(e.target.value);
      ls.set('st_ramp', ramp); refreshBar();
    });
    bar.ramp = mk('🎚', 'Ngưỡng tốc độ: tự tăng dần khi lặp', () => { pop.hidden = !pop.hidden; bar.setPop.hidden = true; });
    box.appendChild(pop);
    const st = buildSettings();
    bar.setPop = st.pop; bar.setSync = st.sync;
    bar.set = mk('⚙', 'Âm lượng · Tốc độ · Cao độ · Nghỉ giữa các lần lặp', () => { st.pop.hidden = !st.pop.hidden; pop.hidden = true; });
    box.appendChild(st.pop);
    document.addEventListener('click', e => {            // bấm ra ngoài thanh → đóng các thẻ
      if (!e.target.closest('#st-nav')) { pop.hidden = true; st.pop.hidden = true; }
    });
    bar.info = document.createElement('span'); bar.info.className = 'st-nav-info';
    box.appendChild(bar.info);
    pane.appendChild(box);
    refreshChips();
  }
  // bấm vào một đoạn để sửa/đặt con trỏ → đoạn đó thành đoạn được chọn
  document.addEventListener('focusin', e => {
    const p = e.target.closest && e.target.closest('#body .pp, #art-title, #art-desc');
    if (p) selectEl(p);
  });


  // ── Ngưỡng tốc độ (threshold) cho chế độ lặp ─────────────────────────
  const ramp = Object.assign({ on: false, from: 0.5, to: 1, n: 2 }, ls.get('st_ramp', {}));

  function rampTick() {
    if (!ramp.on || !cur.loop || cur.count % ramp.n) return;
    const i = nearestIdx(curRate()), t = SPEEDS.indexOf(ramp.to);
    if (t < 0 || i === t) return;                       // đã chạm ngưỡng → giữ nguyên
    userRate = SPEEDS[i + Math.sign(t - i)];
    applyRate(); syncPanelButton(userRate);
  }

  // ── Chèn nút (không chứa text của đoạn, không editable) ─────────────
  function inject(el) {
    if (el.querySelector('.st-tts-ctrl')) return;
    const wrap = document.createElement('span');
    wrap.className = 'st-tts-ctrl';
    wrap.contentEditable = 'false';
    wrap.setAttribute('data-nocopy', '1');
    const mk = (label, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'st-tts-btn';
      b.textContent = label; b.title = title;
      b.onmousedown = e => e.preventDefault();      // không cướp caret khi đang sửa
      b.onclick = e => { e.stopPropagation(); fn(b); };
      wrap.appendChild(b);
    };
    mk('▶', 'Phát đoạn này — bấm lại để dừng (Esc = dừng hết)', b => play(el, false, b));
    mk('🔁', 'Lặp đoạn này — bấm lại để dừng (Esc = dừng hết)', b => play(el, true, b));
    mk('⬇', 'Tải đoạn này', b => download(el, b));
    el.appendChild(wrap);
  }

  function scan() {
    document.querySelectorAll('#body .pp, #art-title, #art-desc').forEach(el => {
      if (textOf(el).length > 2) inject(el);
    });
  }

  let timer = null;
  function init() {
    scan();
    buildBar();
    const first = items()[0]; if (first) selectEl(first);
    const mo = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(scan, 300); });
    ['#body', '#art-title', '#art-desc'].forEach(s => {
      const n = document.querySelector(s);
      if (n) mo.observe(n, { childList: true, subtree: true });   // không theo dõi characterData → khỏi lặp vô hạn
    });
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();

  /* ───────── HOOK cần có trong tts.js (để nối với sóng âm bước ④) ─────────
  window.STTts = {
    hasAudio()            -> true khi đã "Tạo file nghe"
    rangeFor(kind, idx)   -> {start,end} (giây) của title | desc | p[idx], null nếu không nằm trong file
    playRange(s, e, {loop, rate, gap, onend, onloop})  -> tua tới s, phát tới e; loop = lặp A–B; onend() khi phát xong (không loop); gap = ms nghỉ giữa các lần lặp
    onloop()              -> gọi mỗi khi một lần lặp kết thúc (để đếm cho ngưỡng tốc độ)
    setRate(r)            -> (tuỳ chọn) đổi tốc độ khi đang phát
    stop()                -> dừng phát của panel
    exportRange(s, e)     -> Promise<Blob WAV> (dùng lại code "Tải WAV")
    getVoice() / getRate()-> (tuỳ chọn) giọng và tốc độ hiện tại của panel
  };
  ──────────────────────────────────────────────────────────────────────── */
})();
