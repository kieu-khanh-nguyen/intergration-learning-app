// practice.js — Ghép các câu TTS thành 1 file nghe, vẽ sóng âm, loop A–B, đổi tốc độ để luyện nghe.
// API: window.STPractice.build(list, { fetchAudio, gap, note })
(() => {
  'use strict';
  const PPS = 400;                       // số "đỉnh" lưu cho mỗi giây (vẽ sóng)
  const SR = 24000;                      // sample rate của file ghép
  const SPEEDS = [['0.5×', 0.5], ['0.75×', 0.75], ['0.9×', 0.9], ['1×', 1], ['1.25×', 1.25]];

  let panel = null, cv = null, g2 = null, audio = null, ro = null;
  let S = null;                          // { pcm, dur, sents[], peaks, peakMax, url }
  let A = null, B = null, loopOn = false, speed = 1;
  let view = [0, 1], drag = null, hoverT = null, raf = 0, buildTok = 0, curIdx = -1;

  const $ = id => panel.querySelector('#' + id);
  const fmt = (t, d = 1) => {
    if (t == null || !isFinite(t)) return '--';
    const m = Math.floor(t / 60), s = t - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(d);
  };

  // ── dựng panel ───────────────────────────────────────────────────────────
  function ensurePanel() {
    if (panel && panel.isConnected) return;
    panel = document.createElement('div');
    panel.className = 'pr';
    panel.innerHTML = `
      <div class="pr-row">
        <b class="pr-title"><i>4</i> Luyện cả bài — sóng âm &amp; loop A–B</b>
        <span id="pr-info" class="pr-info"></span>
        <button id="pr-close" title="Đóng">✕</button>
      </div>
      <div class="pr-row">
        <button id="pr-play">▶ Phát</button>
        <button id="pr-a" title="Đặt điểm A tại vị trí đang phát">A ◂ đặt</button>
        <button id="pr-b" title="Đặt điểm B tại vị trí đang phát">đặt ▸ B</button>
        <button id="pr-loop" title="Bật / tắt loop A–B (chưa đặt A–B = lặp cả file)">⟳ Loop A–B</button>
        <button id="pr-clear" title="Xoá A–B">✕ A–B</button>
        <span class="pr-speeds" id="pr-speeds"></span>
        <button id="pr-fit" title="Thu/phóng khung nhìn cho vừa vùng loop (bấm lại = cả file)">⤢ Khớp</button>
        <button id="pr-list" title="Hiện / ẩn danh sách câu">☰ Câu</button>
        <button id="pr-dl" title="Tải file nghe (.wav)">💾 Tải WAV</button>
      </div>
      <div id="pr-wrap" class="pr-wrap"><canvas id="pr-cv"></canvas></div>
      <div class="pr-hint">Click = tua · Kéo trên sóng = chọn vùng loop · Kéo cờ A/B = chỉnh · Shift+click = A · Ctrl+click = B · Lăn chuột = thu/phóng · Giữ Alt = tắt bắt dính câu</div>
      <div id="pr-sents" class="pr-sents" hidden title="Click câu = loop câu đó · Shift+click = mở rộng vùng loop"></div>`;
    const anchor = document.querySelector('.tts');
    (anchor || document.getElementById('pane-r')).after(panel);

    SPEEDS.forEach(([l, v]) => {
      const b = document.createElement('button');
      b.textContent = l; b.dataset.v = v; b.className = 'pr-sp';
      b.onclick = () => setSpeed(v);
      $('pr-speeds').appendChild(b);
    });

    audio = new Audio();
    audio.preservesPitch = true;
    audio.addEventListener('play', () => {
      $('pr-play').textContent = '⏸ Tạm dừng'; kick();
      try { if (window.STPara && STPara.stop) STPara.stop(); } catch {}   // nghe cả bài thì đoạn đang lặp tự dừng
    });
    audio.addEventListener('pause', () => { $('pr-play').textContent = '▶ Phát'; draw(); });
    audio.addEventListener('seeked', () => { draw(); paintCurrent(); });
    audio.addEventListener('ended', () => {
      if (loopOn && A == null && S) { audio.currentTime = 0; audio.play(); }
      else { $('pr-play').textContent = '▶ Phát'; draw(); }
    });

    cv = $('pr-cv'); g2 = cv.getContext('2d');
    ro = new ResizeObserver(draw); ro.observe($('pr-wrap'));
    wireCanvas();

    $('pr-close').onclick = close;
    $('pr-play').onclick = togglePlay;
    $('pr-a').onclick = () => { if (S) { A = audio.currentTime; if (B != null && B <= A) B = null; refresh(); } };
    $('pr-b').onclick = () => {
      if (!S) return;
      B = audio.currentTime;
      if (A == null || A >= B) A = Math.max(0, B - 3);
      loopOn = true; refresh();
    };
    $('pr-loop').onclick = () => { loopOn = !loopOn; refresh(); };
    $('pr-clear').onclick = () => { A = B = null; refresh(); };
    $('pr-fit').onclick = fitToggle;
    $('pr-dl').onclick = download;
    $('pr-list').onclick = () => { const b = $('pr-sents'); b.hidden = !b.hidden; $('pr-list').classList.toggle('on', !b.hidden); };
    try { chrome.storage.local.get('st_pr_speed').then(r => { if (r && r.st_pr_speed) setSpeed(r.st_pr_speed, true); }); } catch {}
    paintSpeed();
  }

  function setSpeed(v, quiet) {
    speed = v;
    if (audio) audio.playbackRate = v;
    paintSpeed();
    if (!quiet) try { chrome.storage.local.set({ st_pr_speed: v }); } catch {}
  }
  function paintSpeed() {
    if (!panel) return;
    panel.querySelectorAll('.pr-sp').forEach(b => b.classList.toggle('on', Math.abs(+b.dataset.v - speed) < 1e-6));
  }

  // ── tạo file nghe ────────────────────────────────────────────────────────
  async function build(list, opt) {
    const { fetchAudio, gap = 400, note = () => {}, conc = 5 } = opt;
    // Nhận cả string lẫn { text, kind, idx } — kind/idx để STTts.rangeFor tua đúng đoạn trên sóng âm
    const items = (list || []).map(x => (typeof x === 'string' ? { text: x } : x)).filter(x => x && x.text);
    const my = ++buildTok;
    ensurePanel();
    try { if (window.STPara && STPara.stop) STPara.stop(); } catch {}     // không phát chồng với luyện đoạn
    if (audio) audio.pause();
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
    const chunks = new Array(list.length); // lưu theo chỉ số câu → đúng thứ tự dù câu nào xong trước
    try {
      // Chạy song song `conc` luồng; mỗi luồng lấy câu kế tiếp khi xong câu của mình.
      let next = 0, done = 0, fail = null;
      let lanes = Math.max(1, Math.min(conc | 0 || 1, 12, list.length));
      const one = async i => {
        let lastErr;
        for (let t = 0; t < 3; t++) {            // thử lại tối đa 3 lần (Worker có thể giới hạn tốc độ)
          if (my !== buildTok) throw new Error('Đã huỷ');
          try {
            const url = await fetchAudio(items[i].text);
            const ab = await (await fetch(url)).arrayBuffer();
            const dec = await ctx.decodeAudioData(ab);
            return Float32Array.from(dec.getChannelData(0));
          } catch (e) {
            lastErr = e;
            if (/\b429\b|\b5\d\d\b/.test(String(e && e.message))) lanes = Math.max(1, lanes - 1); // bị giới hạn → giảm luồng
            await new Promise(r => setTimeout(r, 500 * (t + 1)));
          }
        }
        throw lastErr;
      };
      let active = 0;
      const lane = async id => {
        while (!fail && next < list.length) {
          if (id >= lanes) { await new Promise(r => setTimeout(r, 300)); continue; } // luồng bị tắt do 429
          const i = next++;
          active++;
          try { chunks[i] = await one(i); }
          catch (e) { fail = fail || e; }
          finally { active--; }
          note(`⏳ Đang tạo file nghe ${++done}/${items.length}… (${lanes} luồng)`);
        }
      };
      note(`⏳ Đang tạo file nghe 0/${items.length}… (${lanes} luồng)`);
      await Promise.all(Array.from({ length: lanes }, (_, id) => lane(id)));
      if (fail) throw fail;
    } finally { try { ctx.close(); } catch {} }
    if (my !== buildTok) return;

    const gapN = Math.round(gap / 1000 * SR);
    const total = chunks.reduce((s, c) => s + c.length, 0) + gapN * (chunks.length - 1);
    const pcm = new Float32Array(total);
    const sents = [];
    let off = 0;
    chunks.forEach((c, i) => {
      pcm.set(c, off);
      sents.push({ text: items[i].text, start: off / SR, end: (off + c.length) / SR, kind: items[i].kind, idx: items[i].idx });
      off += c.length + gapN;
    });

    // đỉnh để vẽ
    const n = Math.ceil(total / SR * PPS), step = SR / PPS;
    const peaks = new Float32Array(n);
    let pmax = 0.001;
    for (let k = 0; k < n; k++) {
      let m = 0;
      const a = Math.floor(k * step), b = Math.min(total, Math.floor((k + 1) * step));
      for (let i = a; i < b; i++) { const v = Math.abs(pcm[i]); if (v > m) m = v; }
      peaks[k] = m; if (m > pmax) pmax = m;
    }

    if (S && S.url) URL.revokeObjectURL(S.url);
    const blob = pcmToWav(pcm, SR);
    S = { pcm, dur: total / SR, sents, peaks, peakMax: pmax, url: URL.createObjectURL(blob), blob };
    A = B = null; loopOn = false; curIdx = -1;
    view = [0, S.dur];
    audio.src = S.url;
    audio.playbackRate = speed;
    audio.currentTime = 0;
    buildSentList();
    panel.hidden = false;
    document.dispatchEvent(new Event('st-practice-open'));
    refresh();
  }

  function pcmToWav(f32, sr) {
    const n = f32.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const s = Math.max(-1, Math.min(1, f32[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function download() {
    if (!S) return;
    const a = document.createElement('a');
    a.href = S.url;
    a.download = ((document.title || 'shadowtube').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'shadowtube') + '.wav';
    document.body.appendChild(a); a.click(); a.remove();
  }

  function close() {
    buildTok++;
    if (audio) audio.pause();
    if (S && S.url) URL.revokeObjectURL(S.url);
    S = null;
    if (window.STHL) window.STHL.clear();
    if (panel) panel.hidden = true;
    document.dispatchEvent(new Event('st-practice-close'));
  }

  // ── danh sách câu ────────────────────────────────────────────────────────
  function buildSentList() {
    const box = $('pr-sents');
    box.textContent = '';
    S.sents.forEach((s, i) => {
      const d = document.createElement('div');
      d.className = 'pr-s';
      const num = document.createElement('b'); num.textContent = (i + 1) + '.';
      const tx = document.createElement('span'); tx.textContent = ' ' + s.text;
      const tm = document.createElement('small'); tm.textContent = fmt(s.start);
      d.append(num, tx, tm);
      d.onclick = e => {
        if (e.shiftKey && A != null) { A = Math.min(A, s.start); B = Math.max(B == null ? s.end : B, s.end); }
        else { A = s.start; B = s.end; }
        loopOn = true;
        audio.currentTime = A;
        audio.play();
        fitLoop();
        refresh();
      };
      box.appendChild(d);
    });
  }
  function sentIdxAt(t) {
    const ss = S.sents;
    for (let i = 0; i < ss.length; i++) {
      const nextStart = i + 1 < ss.length ? ss[i + 1].start : S.dur + 1;
      if (t >= ss[i].start && t < nextStart) return i;
    }
    return -1;
  }
  function paintCurrent() {
    if (!S) return;
    const i = sentIdxAt(audio.currentTime);
    if (i === curIdx) return;
    const rows = $('pr-sents').children;
    if (curIdx >= 0 && rows[curIdx]) rows[curIdx].classList.remove('on');
    curIdx = i;
    if (i >= 0 && window.STHL) window.STHL.show(S.sents[i].text);
    if (i >= 0 && rows[i]) {
      rows[i].classList.add('on');
      if (!audio.paused && !$('pr-sents').hidden) {
        const box = $('pr-sents'), r = rows[i];
        if (r.offsetTop < box.scrollTop || r.offsetTop + r.offsetHeight > box.scrollTop + box.clientHeight)
          box.scrollTop = Math.max(0, r.offsetTop - 20);
      }
    }
  }

  // ── phát / loop ──────────────────────────────────────────────────────────
  function togglePlay() {
    if (!S) return;
    if (audio.paused) {
      const t = audio.currentTime;
      if (loopOn && A != null && B != null && (t < A || t >= B)) audio.currentTime = A;
      audio.play();
    } else audio.pause();
  }
  function kick() { if (!raf) raf = requestAnimationFrame(tick); }
  function tick() {
    raf = 0;
    if (!S) return;
    const t = audio.currentTime;
    if (loopOn && A != null && B != null && B > A && t >= B - 0.015 && !audio.paused) audio.currentTime = A;
    follow(t);
    draw();
    paintCurrent();
    if (!audio.paused) raf = requestAnimationFrame(tick);
  }
  function follow(t) {
    const span = view[1] - view[0];
    if (span >= S.dur - 1e-6 || drag) return;
    if (t < view[0] || t > view[1] - span * 0.1) setView(t - span * 0.3, span);
  }
  function setView(v0, span) {
    span = Math.min(S.dur, Math.max(1, span));
    v0 = Math.max(0, Math.min(S.dur - span, v0));
    view = [v0, v0 + span];
  }
  function fitLoop() {
    if (A == null || B == null) return;
    const pad = Math.max(0.3, (B - A) * 0.1);
    setView(A - pad, B - A + pad * 2);
  }
  function fitToggle() {
    if (!S) return;
    const whole = view[1] - view[0] >= S.dur - 1e-6;
    if (whole && A != null && B != null) fitLoop(); else view = [0, S.dur];
    draw();
  }
  function refresh() {
    if (!S || !panel) return;
    $('pr-loop').classList.toggle('on', loopOn);
    const ab = A != null && B != null ? ` · A ${fmt(A)} → B ${fmt(B)} (${(B - A).toFixed(1)}s)` : '';
    $('pr-info').textContent = `${S.sents.length} câu · ${fmt(S.dur, 0)}${ab}`;
    paintSpeed();
    draw();
  }

  // ── vẽ sóng ──────────────────────────────────────────────────────────────
  function draw() {
    if (!S || !cv || !panel || panel.hidden) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = g2;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    const [v0, v1] = view, span = v1 - v0;
    const px = t => (t - v0) / span * W;

    if (A != null && B != null) {
      g.fillStyle = loopOn ? 'rgba(255,205,0,.42)' : 'rgba(255,205,0,.2)';
      g.fillRect(px(A), 0, px(B) - px(A), H);
    }
    // ranh giới câu + số thứ tự
    g.font = '10px Tahoma, sans-serif'; g.textBaseline = 'top';
    let lastLabelX = -99;
    S.sents.forEach((s, i) => {
      if (s.end < v0 || s.start > v1) return;
      const x = Math.round(px(s.start)) + .5;
      g.strokeStyle = '#C9C5B8'; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
      if (x - lastLabelX > 18) { g.fillStyle = '#666'; g.fillText(String(i + 1), x + 3, 2); lastLabelX = x; }
    });
    // sóng
    const mid = H / 2, amp = (H / 2 - 14) / S.peakMax;
    g.fillStyle = '#2F63C8';
    for (let x = 0; x < W; x++) {
      const t0 = v0 + x / W * span, t1 = v0 + (x + 1) / W * span;
      const ia = Math.max(0, Math.floor(t0 * PPS)), ib = Math.max(ia, Math.floor(t1 * PPS - 1e-9));
      let m = 0;
      for (let k = ia; k <= ib && k < S.peaks.length; k++) if (S.peaks[k] > m) m = S.peaks[k];
      const h = Math.max(m > 0 ? 1 : 0, m * amp);
      if (h) g.fillRect(x, mid - h, 1, h * 2);
    }
    g.fillStyle = '#9DB2DE'; g.fillRect(0, Math.round(mid), W, 1);
    // cờ A / B
    const flag = (t, label) => {
      if (t == null || t < v0 || t > v1) return;
      const x = Math.round(px(t)) + .5;
      g.strokeStyle = '#B35A00'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.lineWidth = 1;
      g.fillStyle = '#B35A00'; g.fillRect(label === 'A' ? x : x - 14, H - 15, 14, 15);
      g.fillStyle = '#fff'; g.font = 'bold 10px Tahoma'; g.fillText(label, label === 'A' ? x + 4 : x - 10, H - 13);
    };
    flag(A, 'A'); flag(B, 'B');
    // hover
    if (hoverT != null && hoverT >= v0 && hoverT <= v1) {
      const x = Math.round(px(hoverT)) + .5;
      g.strokeStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
      g.fillStyle = '#000'; g.font = '10px Tahoma'; g.fillText(fmt(hoverT, 2), Math.min(x + 4, W - 40), 14);
    }
    // đầu phát
    const t = audio.currentTime;
    if (t >= v0 && t <= v1) {
      const x = Math.round(px(t)) + .5;
      g.strokeStyle = '#D0021B'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.lineWidth = 1;
    }
    // thanh thời gian
    g.fillStyle = '#333'; g.font = '10px Tahoma'; g.textBaseline = 'bottom';
    g.fillText(fmt(v0, 1), 3, H - 2);
    const e = fmt(v1, 1); g.fillText(e, W - g.measureText(e).width - 3, H - 2);
    g.textBaseline = 'top';
  }

  // ── chuột trên sóng ──────────────────────────────────────────────────────
  function wireCanvas() {
    const tAt = e => {
      const r = cv.getBoundingClientRect();
      return view[0] + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (view[1] - view[0]);
    };
    const secPerPx = () => (view[1] - view[0]) / cv.clientWidth;
    const snap = (t, e) => {
      if (e.altKey || !S) return t;
      const tol = secPerPx() * 10;
      let best = t, bd = tol;
      S.sents.forEach(s => [s.start, s.end].forEach(c => { const d = Math.abs(c - t); if (d < bd) { bd = d; best = c; } }));
      return best;
    };
    const hit = t => {
      const tol = secPerPx() * 6;
      if (A != null && Math.abs(t - A) <= tol) return 'a';
      if (B != null && Math.abs(t - B) <= tol) return 'b';
      return null;
    };
    cv.addEventListener('mousedown', e => {
      if (!S || e.button) return;
      e.preventDefault();
      const t = tAt(e);
      if (e.shiftKey) { A = snap(t, e); if (B != null && B <= A) B = null; refresh(); return; }
      if (e.ctrlKey || e.metaKey) { B = snap(t, e); if (A == null || A >= B) A = Math.max(0, B - 3); loopOn = true; refresh(); return; }
      const h = hit(t);
      drag = h ? { mode: h } : { mode: 'pending', x0: e.clientX, t0: t };
    });
    window.addEventListener('mousemove', e => {
      if (!S || !cv) return;
      const over = e.target === cv;
      if (over || drag) hoverT = tAt(e);
      if (drag) {
        const t = snap(tAt(e), e);
        if (drag.mode === 'pending' && Math.abs(e.clientX - drag.x0) > 4) drag.mode = 'select';
        if (drag.mode === 'select') { A = Math.min(drag.t0, t); B = Math.max(drag.t0, t); }
        else if (drag.mode === 'a') { A = Math.min(t, (B ?? S.dur) - 0.05); }
        else if (drag.mode === 'b') { B = Math.max(t, (A ?? 0) + 0.05); }
        refresh();
      } else if (over) {
        cv.style.cursor = hit(hoverT) ? 'ew-resize' : 'crosshair';
        draw();
      }
    });
    cv.addEventListener('mouseleave', () => { hoverT = null; draw(); });
    window.addEventListener('mouseup', e => {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.mode === 'pending') { audio.currentTime = Math.max(0, Math.min(S.dur, d.t0)); draw(); }
      else if (d.mode === 'select' && B - A > 0.1) { loopOn = true; audio.currentTime = A; audio.play(); refresh(); }
      else if (d.mode === 'select') { A = B = null; refresh(); }
      else refresh();
    });
    cv.addEventListener('wheel', e => {
      if (!S) return;
      e.preventDefault();
      const t = tAt(e), span = view[1] - view[0];
      const ns = Math.min(S.dur, Math.max(1, span * (e.deltaY > 0 ? 1.25 : 0.8)));
      const frac = (t - view[0]) / span;
      setView(t - frac * ns, ns);
      draw();
    }, { passive: false });
  }

  // pause() dùng bởi para.js: nghe đoạn thì cả bài tự dừng
  function pause() { try { if (audio) audio.pause(); } catch {} }
// ── Cầu nối STTts cho tts-para.js: phát / lặp / cắt WAV từ file nghe đã ghép (bước ③+④) ──
  // Trước đây tts-para.js kỳ vọng hook này nhưng không file nào định nghĩa → luôn rơi về tạo audio riêng.
  let seg = null;
  function stopSeg() {
    if (!seg) return;
    const s = seg; seg = null;
    clearTimeout(s.timer);
    try { s.a.pause(); } catch {}
  }
  window.STTts = {
    hasAudio() { return !!S; },
    getVoice() { try { return (window.STTTS && STTTS.cfg) ? STTTS.cfg().voice : null; } catch { return null; } },
    getRate() { return speed; },
    setRate(r) { speed = r; try { audio.playbackRate = r; } catch {} if (seg) seg.a.playbackRate = r; },
    setVolume(v) { if (seg) seg.a.volume = Math.min(1, v); },
    stop() { stopSeg(); },
    rangeFor(kind, idx) {
      if (!S) return null;
      const s = S.sents.find(x => x.kind === kind && x.idx === idx);
      return s ? { start: s.start, end: s.end } : null;
    },
    exportRange(s0, e0) {
      if (!S) return Promise.reject(new Error('Chưa có file nghe — bấm "Tạo file nghe" ở bước ③ trước'));
      const a = Math.max(0, Math.floor(s0 * SR)), b = Math.min(S.pcm.length, Math.ceil(e0 * SR));
      return Promise.resolve(pcmToWav(S.pcm.slice(a, b), SR));   // tận dụng lại pcmToWav có sẵn
    },
    playRange(s0, e0, opt) {
      if (!S) return;
      stopSeg();
      const { loop = false, rate = 1, gap = 0, onend = null, onloop = null } = opt || {};
      const a = new Audio(S.url);
      a.preservesPitch = true;
      const sg = seg = { a, on: true, timer: null };
      a.playbackRate = rate;
      const sent = S.sents.find(x => Math.abs(x.start - s0) < 0.01);
      const kick = () => {
        if (window.STHL && sent) { STHL.reset(); STHL.show(sent.text); }   // tô vàng câu đang đọc trong bài
        a.currentTime = s0;
        a.play().catch(() => {});
      };
      a.addEventListener('timeupdate', () => {
        if (sg !== seg || !sg.on) return;
        if (a.currentTime >= e0 - 0.02) {
          a.pause();
          if (loop) sg.timer = setTimeout(() => { if (sg === seg && sg.on) { kick(); onloop && onloop(); } }, Math.max(0, gap));
          else { stopSeg(); onend && onend(); }
        }
      });
      a.addEventListener('ended', () => { if (sg === seg && sg.on) { stopSeg(); onend && onend(); } });
      kick();
    },
  };
  window.STPractice = { build, close, pause };
})();