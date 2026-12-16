// content.js — ShadowTube (Chrome extension build)
//
// Converted from the original bookmarklet/userscript. Behaviour is the same
// (loop A-B, speed control, translate, merge/split segments, context menu,
// floating translate box) but the rendering pipeline was rewritten to fix
// the things that made the original version feel laggy on long videos:
//
//   1. The old code called one big `render()` on almost every click, which
//      rebuilt the *entire* segment list (innerHTML) and rebound 4 listeners
//      per row, every time. For a 1h video with ~1000 segments that's
//      thousands of closures recreated per click. Now the list is only
//      rebuilt when segments themselves change (merge/split/initial load);
//      everything else just toggles CSS classes on cached element refs.
//   2. Row click/selection/right-click handlers used to be bound one-by-one
//      per row. Now there is exactly one delegated listener per event type
//      on the (stable) #st-list container.
//   3. The "which segment is playing" tracker used to be a 300ms
//      setInterval that ran forever (even while paused) and did a linear
//      scan + attribute-selector DOM query every tick. It's now driven by
//      the video's own `timeupdate`/`seeked` events (so it naturally does
//      nothing while paused) and uses a binary search + cached element
//      array instead of querySelector.
//   4. Styling moved from giant per-render inline style strings to CSS
//      classes (style.css), so toggling state is a classList.toggle call
//      instead of rebuilding strings.

(() => {
  'use strict';

  const PANEL_ID = 'st-panel';

  // Guard against double-injection (e.g. background.js's on-demand inject
  // firing on a page where the declarative content script already loaded).
  if (window.__shadowTubeLoaded) return;
  window.__shadowTubeLoaded = true;

  // ── Trusted Types helper (some sites enforce a CSP that blocks innerHTML) ──
  let _policy;
  function setHTML(el, html) {
    try {
      if (!_policy && window.trustedTypes?.createPolicy) {
        _policy = trustedTypes.createPolicy('shadowtube#html', { createHTML: s => s });
      }
      el.innerHTML = _policy ? _policy.createHTML(html) : html;
    } catch {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      el.replaceChildren(...doc.body.childNodes);
    }
  }

  const LANGS = [
    { code: 'vi', label: '🇻🇳 Tiếng Việt' },
    { code: 'en', label: '🇺🇸 English' },
    { code: 'zh', label: '🇨🇳 中文' },
    { code: 'ja', label: '🇯🇵 日本語' },
    { code: 'ko', label: '🇰🇷 한국어' },
    { code: 'fr', label: '🇫🇷 Français' },
    { code: 'de', label: '🇩🇪 Deutsch' },
    { code: 'es', label: '🇪🇸 Español' },
  ];

  const t2s = str => {
    const p = str.trim().split(':').map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  };
  const s2t = s => { s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ── Per-session state (reset on every init()) ────────────────────────────
  let video, panel, listEl;
  let segments = [];
  let segEls = [];    // cached .st-seg row elements, index-aligned with `segments`
  let transEls = [];  // cached .seg-trans elements,  index-aligned with `segments`
  let loopStart = null, loopEnd = null;
  let loopInterval = null, isLooping = false;
  let externalLoopMode = false; // when on, hand boundaries to another loop extension instead of looping internally
  let speed = 1;
  let translateCache = {};
  let translateLang = 'vi';
  let showTranslations = false;
  let translatingAll = false;
  let currentActiveIndex = -1;
  let currentActiveWordEl = null;
  let preciseSyncActive = false;
  let nudgeStep = 0.5;
  let cachedCaptionCues = null; // parsed caption cues, kept so merge/split can re-align without re-fetching
  let wordSyncSegCount = 0;     // how many segments actually got exact (aligned) per-word timing, vs estimate
  let userScrolling = false;
  let userScrollTimer = null;
  let lastHighlightCheck = 0;
  let showIpa = false;   // 🔤 IPA transcript: hiện /IPA/ dưới mỗi đoạn script

  // ── UI prefs: trạng thái thu gọn từng panel, vị trí/kích thước cửa sổ, sóng âm
  let uiPrefs = { collapsed: {}, rect: null, waveH: null, waveWin: 10, scriptH: null, autoScroll: false, boost: 1 };
  const DEFAULT_COLLAPSED = { wave: false, loop: false, script: false, trans: true, copy: true };
  let uiSaveTimer = null;
  function saveUiPrefs() {
    clearTimeout(uiSaveTimer);
    uiSaveTimer = setTimeout(() => { try { chrome.storage.local.set({ st_ui: uiPrefs }); } catch {} }, 400);
  }

  function inRange(i) {
    return loopStart !== null && loopEnd !== null && segments[i] &&
      segments[i].start >= loopStart && segments[i].start < loopEnd;
  }

  // Segments are sorted ascending by `start` (always true: load order, and
  // merge/split preserve it) — binary search instead of a linear scan.
  function findSegmentIndex(time) {
    if (!segments.length || time < segments[0].start) return -1;
    let lo = 0, hi = segments.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].start <= time) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return time < segments[ans].end ? ans : -1;
  }

  // ── Nudge hint: which segment does a BẮT ĐẦU/KẾT THÚC time land in? ────────
  // findSegmentIndex() above collapses every "not inside a segment" case to
  // -1, which is enough for playback highlighting but not for telling the
  // user *where* a nudged mark actually ended up (before everything / in the
  // silence between two segments / past the last one). Same binary search,
  // but always returns the nearest segment plus which of those buckets it's in.
  function locateTime(time) {
    if (!segments.length) return null;
    if (time < segments[0].start) return { i: 0, where: 'before' };
    let lo = 0, hi = segments.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].start <= time) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (time < segments[ans].end) return { i: ans, where: 'in' };
    if (ans === segments.length - 1) return { i: ans, where: 'after' };
    return { i: ans, where: 'gap' }; // silence between segments[ans] and segments[ans + 1]
  }

  function snippet(text, n = 30) {
    text = text.trim();
    return text.length > n ? text.slice(0, n).trimEnd() + '…' : text;
  }

  // Short label for the panel + a fuller string for the tooltip (same
  // hover-for-detail pattern already used by the "⚡ khớp từng từ" count).
  // Called from updateControls(), so it stays correct no matter *how*
  // loopStart/loopEnd changed — nudge, BẮT ĐẦU/KẾT THÚC, clicking a row,
  // looping a segment from the context menu, all of it.
  function segmentHint(time) {
    const loc = locateTime(time);
    if (!loc) return { short: '', title: '' };
    const seg = segments[loc.i];
    if (loc.where === 'before') {
      return { short: '→ trước đoạn 1', title: `Trước cả đoạn 1: "${snippet(segments[0].text)}"` };
    }
    if (loc.where === 'after') {
      return {
        short: `→ sau đoạn ${loc.i + 1} (cuối)`,
        title: `Sau đoạn cuối cùng — đoạn ${loc.i + 1} (${s2t(seg.start)}–${s2t(seg.end)}): "${snippet(seg.text)}"`,
      };
    }
    if (loc.where === 'gap') {
      const next = segments[loc.i + 1];
      return {
        short: `→ khoảng lặng (${loc.i + 1}→${loc.i + 2})`,
        title: `Không nằm trong đoạn nào — giữa đoạn ${loc.i + 1} (kết thúc ${s2t(seg.end)}) và đoạn ${loc.i + 2} (bắt đầu ${s2t(next.start)})`,
      };
    }
    return {
      short: `→ đoạn ${loc.i + 1}`,
      title: `Đoạn ${loc.i + 1} (${s2t(seg.start)}–${s2t(seg.end)}): "${snippet(seg.text)}"`,
    };
  }

  // ── Nudge preview: which words are kept vs cut at a mark ───────────────
  // The nudge buttons move a mark by fractions of a second, but the raw
  // seconds value alone never tells the user what that actually changed:
  // "0:12.4" doesn't say whether the loop now starts mid-word, swallows the
  // previous segment, or sits in the silence between two segments. So every
  // time a mark changes we render a small preview strip showing, in text,
  // exactly which words get cut (struck through), which get kept (bright),
  // and — when the mark lands in a gap or past an edge — which neighbouring
  // segment gets pulled in by the expansion. The cut point is computed with
  // the same wordIndexFor() that drives the karaoke highlight, so the preview
  // is as precise as the timing we have (exact ASR word timing when
  // available, even-pace estimate otherwise). A plain-text twin of the same
  // info feeds the +/- buttons' tooltips, so hovering shows the outcome of
  // the NEXT click before you make it.

  function previewHTML(time, isStart) {
    const loc = locateTime(time);
    if (!loc) return '';
    const seg = segments[loc.i];
    if (loc.where === 'in') {
      const words = seg.text.match(/\S+/g) || [];
      const wIdx = wordIndexFor(seg, time);
      if (isStart) {
        // Cut everything before the mark, keep from the mark onwards.
        const removed = words.slice(0, wIdx).join(' ');
        const kept = words.slice(wIdx).join(' ');
        return `<span class="np-tag">đoạn ${loc.i + 1}</span>` +
          (removed ? `<span class="np-cut">${removed}</span><span class="np-sep">▎</span>` : '') +
          `<span class="np-keep">${kept || '(đã quá cuối đoạn)'}</span>`;
      }
      // End mark: keep up to and including the word being spoken at `time`.
      const kept = words.slice(0, wIdx + 1).join(' ');
      const removed = words.slice(wIdx + 1).join(' ');
      return `<span class="np-tag">đoạn ${loc.i + 1}</span>` +
        `<span class="np-keep">${kept || '(chưa tới đoạn)'}</span>` +
        (removed ? `<span class="np-sep">▎</span><span class="np-cut">${removed}</span>` : '');
    }
    // Mark landed outside any segment — the interesting cases are the
    // expansions: pulling a neighbouring segment into the loop.
    if (isStart) {
      if (loc.where === 'before') {
        return `<span class="np-added">➕ mở rộng từ đầu — trước đoạn 1 "${snippet(seg.text, 35)}"</span>`;
      }
      if (loc.where === 'gap') {
        return `<span class="np-added">➕ mở rộng lên — gộp đoạn ${loc.i + 1} "...${snippet(segments[loc.i].text, 30)}" + (lặng) + đoạn ${loc.i + 2} "${snippet(seg.text, 30)}"</span>`;
      }
      return `<span class="np-cut">⚠ đã sau đoạn cuối (${loc.i + 1}) "${snippet(seg.text, 35)}"</span>`;
    }
    if (loc.where === 'before') {
      return `<span class="np-cut">⚠ trước cả đoạn 1 — chưa tới nội dung nào</span>`;
    }
    if (loc.where === 'gap') {
      return `<span class="np-added">➕ mở rộng xuống — qua đoạn ${loc.i + 1} "...${snippet(seg.text, 30)}" + (lặng) + đoạn ${loc.i + 2} "${snippet(segments[loc.i + 1].text, 30)}"</span>`;
    }
    return `<span class="np-added">➕ mở rộng qua đoạn cuối — sau "${snippet(seg.text, 35)}"</span>`;
  }

  // Plain-text version of previewHTML(), for button tooltips.
  function previewText(time, isStart) {
    const loc = locateTime(time);
    if (!loc) return '';
    const seg = segments[loc.i];
    if (loc.where === 'in') {
      const words = seg.text.match(/\S+/g) || [];
      const wIdx = wordIndexFor(seg, time);
      if (isStart) {
        const removed = words.slice(0, wIdx).join(' ');
        const kept = words.slice(wIdx).join(' ');
        return `đoạn ${loc.i + 1}: ${removed ? `[cắt: ${removed}] ` : ''}${kept || '(đã quá cuối đoạn)'}`;
      }
      const kept = words.slice(0, wIdx + 1).join(' ');
      const removed = words.slice(wIdx + 1).join(' ');
      return `đoạn ${loc.i + 1}: ${kept || '(chưa tới đoạn)'}${removed ? ` [cắt: ${removed}]` : ''}`;
    }
    if (isStart) {
      if (loc.where === 'before') return `➕ mở rộng từ đầu — trước đoạn 1 "${snippet(seg.text, 35)}"`;
      if (loc.where === 'gap') return `➕ mở rộng lên — gộp đoạn ${loc.i + 1} "...${snippet(segments[loc.i].text, 30)}" + (lặng) + đoạn ${loc.i + 2}`;
      return `⚠ đã sau đoạn cuối (${loc.i + 1}) "${snippet(seg.text, 35)}"`;
    }
    if (loc.where === 'before') return '⚠ trước cả đoạn 1 — chưa tới nội dung nào';
    if (loc.where === 'gap') return `➕ mở rộng xuống — qua đoạn ${loc.i + 1} + (lặng) + đoạn ${loc.i + 2} "${snippet(segments[loc.i + 1].text, 30)}"`;
    return `➕ mở rộng qua đoạn cuối — sau "${snippet(seg.text, 35)}"`;
  }

  // Renders the two-column preview strip under the marks row. Called from
  // updateControls() so it stays correct no matter how the marks changed
  // (nudge, BẮT ĐẦU/KẾT THÚC, row click, context-menu loop, all of it).
  function updateNudgePreview() {
    if (!panel) return;
    const pv = panel.querySelector('#st-nudge-preview');
    if (!pv) return;
    if (loopStart === null && loopEnd === null) {
      pv.classList.remove('st-show');
      pv.innerHTML = '';
      return;
    }
    pv.classList.add('st-show');
    setHTML(pv,
      `<div class="np-col">` +
        `<div class="np-label np-label-start">BẮT ĐẦU ${loopStart !== null ? s2t(loopStart) : '—'}</div>` +
        `<div class="np-body">${loopStart !== null ? previewHTML(loopStart, true) : '<span class="np-none">chưa đặt</span>'}</div>` +
      `</div>` +
      `<div class="np-col">` +
        `<div class="np-label np-label-end">KẾT THÚC ${loopEnd !== null ? s2t(loopEnd) : '—'}</div>` +
        `<div class="np-body">${loopEnd !== null ? previewHTML(loopEnd, false) : '<span class="np-none">chưa đặt</span>'}</div>` +
      `</div>`
    );
    // Hovering a nudge button reveals what the NEXT click would do.
    panel.querySelectorAll('.st-nudge-btn').forEach(btn => {
      const target = btn.dataset.target;
      const dir = parseFloat(btn.dataset.dir);
      const base = target === 'start' ? loopStart : loopEnd;
      if (base === null) {
        btn.title = 'Đặt ' + (target === 'start' ? 'BẮT ĐẦU' : 'KẾT THÚC') + ' trước';
        return;
      }
      const next = Math.max(0, base + nudgeStep * dir);
      btn.title = previewText(next, target === 'start');
    });
  }

  // Brief "landed here" flash on the matching row in the list. The
  // persistent st-boundary-start/end left-border only lights up when a mark
  // sits exactly on a real segment edge — after nudging away from one
  // (almost always, since nudgeStep rarely divides evenly into a segment's
  // length) there'd otherwise be nothing in the list showing where it went.
  let nudgeFlashEl = null, nudgeFlashTimer = null;
  let auditionTimer = null, auditioning = false;
  function flashSegmentAt(time, target) {
    const cls = target === 'end' ? 'st-nudge-flash-end' : 'st-nudge-flash-start';
    if (nudgeFlashEl) nudgeFlashEl.classList.remove('st-nudge-flash-start', 'st-nudge-flash-end');
    clearTimeout(nudgeFlashTimer);
    nudgeFlashEl = null;
    const loc = locateTime(time);
    const el = loc && segEls[loc.i] ? segEls[loc.i] : null;
    if (!el) return;
    el.classList.add(cls);
    if (!userScrolling) scrollListTo(el);
    nudgeFlashEl = el;
    nudgeFlashTimer = setTimeout(() => {
      el.classList.remove(cls);
      nudgeFlashEl = null;
    }, 900);
  }

  // Chỉ cuộn bên trong #st-list (scrollIntoView sẽ cuộn luôn .st-body và cả trang
  // YouTube → panel Script "tràn" lên các panel khác).
  function scrollListTo(el) {
    if (!listEl || !el) return;
    const top = el.offsetTop - listEl.offsetTop;
    const bottom = top + el.offsetHeight;
    const pad = 6;
    if (top < listEl.scrollTop + pad) listEl.scrollTo({ top: Math.max(0, top - pad), behavior: 'smooth' });
    else if (bottom > listEl.scrollTop + listEl.clientHeight - pad) {
      listEl.scrollTo({ top: bottom - listEl.clientHeight + pad, behavior: 'smooth' });
    }
  }

  // ── Precise timing from YouTube's caption track (best-effort enhancement) ──
  // The Transcript panel only exposes a *start* time per row, so we'd
  // otherwise have to guess each row's end as "next row's start" — which
  // swallows trailing silence/gaps and is the root cause of loop points and
  // the "currently speaking" highlight drifting from the audio. If we can
  // reach the video's real caption track, we read its actual per-cue
  // duration (and, for auto-generated captions, per-word offsets) and use
  // ONLY the timing from it — the text shown stays exactly what we already
  // scraped from the DOM, so nothing changes if this fails or the data
  // doesn't line up. Any failure here just leaves the original approximate
  // timing in place; nothing else in the panel depends on this succeeding.

  function fetchCaptionTracks() {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage({ type: 'FETCH_CAPTION_TRACKS' }, res => {
          resolve(res && res.ok ? res.tracks : null);
        });
      } catch { resolve(null); }
    });
  }

  function pickCaptionTrack(tracks) {
    if (!tracks || !tracks.length) return null;
    // Auto-generated (ASR) tracks carry per-word offsets — prefer those.
    return tracks.find(t => t.kind === 'asr') || tracks[0];
  }

  async function fetchCaptionCues(track) {
    if (!track?.baseUrl) return null;
    try {
      const sep = track.baseUrl.includes('?') ? '&' : '?';
      const res = await fetch(track.baseUrl + sep + 'fmt=json3');
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data.events) ? data.events : null;
    } catch { return null; }
  }

  // Converts YouTube's json3 caption events into {start, end, words?} cues.
  // `words` (when present) holds per-word {start, end} from the ASR offsets.
  function parseCaptionEvents(events) {
    const cues = [];
    for (const ev of events) {
      if (!ev || !Array.isArray(ev.segs) || typeof ev.tStartMs !== 'number') continue;
      if (!ev.segs.some(s => (s.utf8 || '').trim())) continue;
      const start = ev.tStartMs / 1000;
      const dur = (typeof ev.dDurationMs === 'number' ? ev.dDurationMs : 3000) / 1000;
      const end = start + dur;
      let words = null;
      if (ev.segs.some(s => typeof s.tOffsetMs === 'number')) {
        words = [];
        for (const s of ev.segs) {
          const text = (s.utf8 || '').trim();
          if (!text) continue;
          words.push({ start: start + (s.tOffsetMs || 0) / 1000, end: 0, text });
        }
        for (let i = 0; i < words.length; i++) {
          words[i].end = words[i + 1] ? words[i + 1].start : end;
        }
      }
      cues.push({ start, end, words });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  // ── Word-level alignment ─────────────────────────────────────────────
  // The transcript PANEL's text (what loadSegments() scrapes) and the
  // caption TRACK's per-word timestamps (fetched here) are two
  // independently-tokenized descriptions of the same speech — punctuation,
  // contractions, dropped filler words, or a manually-edited panel line can
  // all make them diverge by a word or two anywhere in a segment. Assuming
  // "word i in the panel = word i in the ASR track" (the old approach)
  // breaks silently the moment that's untrue, and every word after the
  // break inherits the same offset — that's the drift. Instead, align the
  // two word sequences properly (matching equal words in order, a standard
  // LCS alignment) so a mismatched word only affects itself, not the rest
  // of the segment; anything that doesn't align gets its time interpolated
  // from its nearest aligned neighbours rather than losing precision for
  // the whole segment.

  function normWord(w) {
    return w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  }

  // Returns [domIndex, asrIndex] pairs for every word that matches (equal
  // after normalizing), in order. domNorm/asrNorm are same-length arrays of
  // normalized words for the two sides being aligned.
  function alignWords(domNorm, asrNorm) {
    const n = domNorm.length, m = asrNorm.length;
    const dp = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = (domNorm[i] && domNorm[i] === asrNorm[j])
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const pairs = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (domNorm[i] && domNorm[i] === asrNorm[j]) { pairs.push([i, j]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    return pairs;
  }

  // Builds a {start,end}[] the same length as domWords: exact ASR timing for
  // every word that aligned, linearly interpolated timing (from the nearest
  // aligned neighbours) for every word that didn't. Returns null if nothing
  // aligned at all — caller keeps the even-pace estimate in that case.
  function buildWordTimings(domWords, cueWords, segStart, segEnd) {
    const domNorm = domWords.map(normWord);
    const asrNorm = cueWords.map(w => normWord(w.text));
    const pairs = alignWords(domNorm, asrNorm);
    if (!pairs.length) return null;

    const n = domWords.length;
    const anchors = new Array(n).fill(null);
    for (const [di, ai] of pairs) anchors[di] = { start: cueWords[ai].start, end: cueWords[ai].end };

    const starts = new Array(n);
    for (let i = 0; i < n; i++) {
      if (anchors[i]) { starts[i] = anchors[i].start; continue; }
      let prev = i - 1; while (prev >= 0 && !anchors[prev]) prev--;
      let next = i + 1; while (next < n && !anchors[next]) next++;
      const prevT = prev >= 0 ? anchors[prev].end : segStart;
      const nextT = next < n ? anchors[next].start : segEnd;
      starts[i] = prevT + (nextT - prevT) * ((i - prev) / (next - prev));
    }
    return starts.map((s, i) => ({ start: s, end: i + 1 < n ? starts[i + 1] : segEnd }));
  }

  // Groups caption cues onto `segments` (by time) and, per segment, aligns
  // its displayed words against the group's ASR words. Safe to call more
  // than once (e.g. again after merge/split) — it always recomputes from
  // scratch over the current `segments` array, no cross-call state.
  function applyCaptionCuesToSegments(cues) {
    let cp = 0;
    let matchedSegs = 0;
    wordSyncSegCount = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const nextStart = i + 1 < segments.length ? segments[i + 1].start : Infinity;
      const cutoff = nextStart - 0.4; // slack for the DOM's whole-second-rounded timestamps
      const group = [];
      while (cp < cues.length && cues[cp].start < cutoff) { group.push(cues[cp]); cp++; }
      if (!group.length) continue;

      if (Math.abs(group[0].start - seg.start) < 2) seg.start = group[0].start;
      const last = group[group.length - 1];
      if (last.end > seg.start) seg.end = last.end;
      matchedSegs++;

      const cueWords = [];
      for (const c of group) if (c.words) cueWords.push(...c.words);
      seg.words = null;
      if (cueWords.length) {
        const domWords = seg.text.match(/\S+/g) || [];
        const aligned = buildWordTimings(domWords, cueWords, seg.start, seg.end);
        if (aligned) { seg.words = aligned; wordSyncSegCount++; }
      }
    }
    if (!matchedSegs) {
      console.log('[ShadowTube] applyCaptionCuesToSegments: không khớp được đoạn nào với caption track (lệch thời gian quá nhiều?)');
      return;
    }
    preciseSyncActive = wordSyncSegCount > 0;
    console.log(`[ShadowTube] đồng bộ: ${matchedSegs}/${segments.length} đoạn khớp mốc thời gian, ${wordSyncSegCount}/${segments.length} đoạn khớp chính xác từng từ`);
    updateCount();
    updateBoundaryHighlighting();
  }

  async function refineTimingFromCaptions() {
    try {
      let cues = cachedCaptionCues;
      if (!cues) {
        const tracks = await fetchCaptionTracks();
        const track = pickCaptionTrack(tracks);
        if (!track) { console.log('[ShadowTube] refineTimingFromCaptions: video này không có caption track nào'); return; }
        const events = await fetchCaptionCues(track);
        if (!events) { console.log('[ShadowTube] refineTimingFromCaptions: không tải được nội dung caption track'); return; }
        cues = parseCaptionEvents(events);
        if (!cues.length) { console.log('[ShadowTube] refineTimingFromCaptions: caption track rỗng'); return; }
        if (!cues.some(c => c.words && c.words.length)) {
          console.log('[ShadowTube] refineTimingFromCaptions: track không có mốc theo từng từ (không phải phụ đề tự động ASR) — chỉ khớp được theo câu, không khớp được theo từ.');
        }
        cachedCaptionCues = cues;
      }
      applyCaptionCuesToSegments(cues);
      if (isLooping) startLoop(); // re-snap to the now-more-accurate end point
    } catch (err) {
      console.warn('[ShadowTube] refineTimingFromCaptions lỗi (bỏ qua, giữ nguyên ước lượng):', err);
    }
  }

  // Word index within a segment at a given time. Uses the aligned ASR timing
  // when available (guaranteed same length as the rendered word count, since
  // it's built from that exact tokenization — see buildWordTimings above);
  // otherwise assumes an even speaking pace across the segment's start/end.
  function wordCountOf(seg) {
    if (seg._wcText !== seg.text) {
      seg._wc = (seg.text.match(/\S+/g) || []).length || 1;
      seg._wcText = seg.text;
    }
    return seg._wc;
  }
  function wordIndexFor(seg, time) {
    const n = wordCountOf(seg);
    if (seg.words && seg.words.length === n) {
      let lo = 0, hi = seg.words.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (seg.words[mid].start <= time) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      return Math.max(0, Math.min(ans, n - 1));
    }
    const span = (seg.end - seg.start) / n;
    if (span <= 0) return -1;
    return Math.max(0, Math.min(Math.floor((time - seg.start) / span), n - 1));
  }

  // ── Persisted prefs (remember language & speed across videos) ───────────
  async function loadPrefs() {
    try {
      const r = await chrome.storage.local.get(['st_lang', 'st_speed', 'st_ext_loop', 'st_ui']);
      if (r.st_lang) translateLang = r.st_lang;
      if (r.st_speed) speed = r.st_speed;
      if (r.st_ext_loop) externalLoopMode = true;
      if (r.st_ui && typeof r.st_ui === 'object') {
        uiPrefs = { ...uiPrefs, ...r.st_ui, collapsed: { ...(r.st_ui.collapsed || {}) } };
      }
    } catch { /* storage unavailable — fall back to defaults */ }
  }
  function savePrefs() {
    try { chrome.storage.local.set({ st_lang: translateLang, st_speed: speed, st_ext_loop: externalLoopMode }); } catch {}
  }

  // ── Translation ───────────────────────────────────────────────────────────
  async function translateText(text, targetLang) {
    const cacheKey = `${targetLang}::${text}`;
    if (translateCache[cacheKey]) return translateCache[cacheKey];
    let result = null;
    // 1) Qua background: có host_permission, ổn định hơn fetch thẳng từ trang (phụ thuộc CORS của YouTube)
    try {
      const r = await chrome.runtime.sendMessage({ type: 'TRANSLATE', text: text.slice(0, 1000), tl: targetLang });
      if (r && r.ok && typeof r.translation === 'string') result = r.translation;
    } catch {}
    // 2) Fallback trực tiếp (phòng background chưa sẵn sàng), có timeout 8s
    if (result === null) {
      try {
        const ctl = new AbortController();
        const to = setTimeout(() => ctl.abort(), 8000);
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(text)}`;
        const res = await fetch(url, { signal: ctl.signal });
        clearTimeout(to);
        const data = await res.json();
        result = (data[0] || []).map(x => x && x[0]).join('');
      } catch { result = '⚠️ Lỗi dịch'; }
    }
    // LRU: giới hạn cache ~500 mục, video dài không lo tràn RAM
    const keys = Object.keys(translateCache);
    if (keys.length > 500) delete translateCache[keys[0]];
    translateCache[cacheKey] = result;
    return result;
  }

  async function translateSegment(idx) {
    const seg = segments[idx];
    const cacheKey = `${translateLang}::${seg.text}`;
    if (translateCache[cacheKey]) return translateCache[cacheKey];
    const el = transEls[idx];
    if (el) { el.textContent = '⏳ Đang dịch...'; el.classList.add('st-show'); }
    const result = await translateText(seg.text, translateLang);
    if (el) { el.textContent = result; el.classList.add('st-translated'); }
    return result;
  }

  function revealAllTranslationRows() { transEls.forEach(el => el && el.classList.add('st-show')); }
  function hideAllTranslationRows() { transEls.forEach(el => el && el.classList.remove('st-show')); }

  async function translateAll() {
    if (translatingAll) return;
    translatingAll = true;
    showTranslations = true;
    translateCache = {};
    updateControls();
    revealAllTranslationRows();
    transEls.forEach(el => { if (el) el.textContent = '...'; });

    const batchSize = 5;
    for (let i = 0; i < segments.length; i += batchSize) {
      const idxs = [];
      for (let j = i; j < Math.min(i + batchSize, segments.length); j++) idxs.push(j);
      await Promise.all(idxs.map(j => translateSegment(j)));
      await sleep(120);
    }
    translatingAll = false;
    updateControls();
  }

  // ── Floating "quick translate" box (selection / right-click) ────────────
  async function showTranslateBox(text, anchorX, anchorY) {
    document.getElementById('st-translate-box')?.remove();
    const box = document.createElement('div');
    box.id = 'st-translate-box';
    box.className = 'st-translate-box';
    box.style.left = anchorX + 'px';
    box.style.top = (anchorY + 10) + 'px';
    setHTML(box, `
      <div class="tb-header">
        <span class="tb-title">🌐 Dịch nhanh</span>
        <div class="tb-controls">
          <select id="tb-lang" class="tb-lang">
            ${LANGS.map(l => `<option value="${l.code}" ${l.code === translateLang ? 'selected' : ''}>${l.label}</option>`).join('')}
          </select>
          <button id="tb-close" class="st-icon-btn">✕</button>
        </div>
      </div>
      <div class="tb-source">"${text.slice(0, 120)}${text.length > 120 ? '…' : ''}"</div>
      <div id="tb-result" class="tb-result">⏳ Đang dịch...</div>
    `);
    document.body.appendChild(box);
    requestAnimationFrame(() => {
      const r = box.getBoundingClientRect();
      if (r.right > window.innerWidth - 10) box.style.left = (window.innerWidth - r.width - 10) + 'px';
      if (r.bottom > window.innerHeight - 10) box.style.top = (anchorY - r.height - 10) + 'px';
    });
    box.querySelector('#tb-close').onclick = () => box.remove();
    const doTranslate = async (lang) => {
      const resultEl = box.querySelector('#tb-result');
      if (resultEl) resultEl.textContent = '⏳ Đang dịch...';
      const result = await translateText(text, lang);
      if (resultEl) resultEl.textContent = result;
    };
    box.querySelector('#tb-lang').onchange = e => { translateLang = e.target.value; savePrefs(); doTranslate(translateLang); };
    doTranslate(translateLang);
    setTimeout(() => document.addEventListener('click', e => {
      if (!box.contains(e.target)) box.remove();
    }, { once: true }), 100);
  }

  // ── Tra từ trong Script YouTube: từ /IPA US·UK/ · loại từ · nghĩa ──────
  // Bôi đen MỘT từ trong danh sách script (hoặc chuột phải → "🔤 Tra từ ...")
  // → hộp nhỏ hiện: từ, IPA US/UK (offline từ ipa-en.json / ipa-en-uk.json,
  // nguồn chung qua background LOOKUP), nghĩa chính, nghĩa theo loại từ +
  // định nghĩa Anh → Việt, nút 🔊 đọc giọng Mỹ / Anh / Việt.
  let wbAudio = null;
  async function speakWord(text, voice) {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'TTS_FETCH', text: String(text).slice(0, 300), voice });
      if (r && r.ok) {
        try { if (wbAudio) wbAudio.pause(); } catch {}
        wbAudio = new Audio('data:audio/mpeg;base64,' + r.b64);
        wbAudio.play();
      }
    } catch {}
  }

  function removeWordBox() {
    const b = document.getElementById('st-word-box');
    if (b) b.remove();
  }

  async function showWordLookup(text, anchorX, anchorY) {
    removeWordBox();
    text = String(text || '').trim();
    if (!text) return;
    const box = document.createElement('div');
    box.id = 'st-word-box';
    box.className = 'st-translate-box st-word-box';
    box.style.left = ((anchorX || 200) + 8) + 'px';
    box.style.top = ((anchorY || 200) + 14) + 'px';
    setHTML(box, `
      <div class="tb-header">
        <span class="tb-title">🔤 Tra từ</span>
        <div class="tb-controls"><button class="st-icon-btn" data-wb="close" title="Đóng">✕</button></div>
      </div>
      <div class="wb-body"><div class="tb-result">⏳ Đang tra...</div></div>
    `);
    document.body.appendChild(box);
    requestAnimationFrame(() => {
      const r = box.getBoundingClientRect();
      if (r.right > window.innerWidth - 10) box.style.left = Math.max(10, window.innerWidth - r.width - 10) + 'px';
      if (r.bottom > window.innerHeight - 10) box.style.top = Math.max(10, window.innerHeight - r.height - 10) + 'px';
    });
    box.querySelector('[data-wb="close"]').onclick = removeWordBox;
    setTimeout(() => document.addEventListener('click', e => {
      if (!box.contains(e.target)) removeWordBox();
    }, { once: true }), 100);

    let r = null;
    try { r = await chrome.runtime.sendMessage({ type: 'LOOKUP', text: text.slice(0, 300), lang: 'vi' }); } catch {}
    if (!box.isConnected) return;
    const body = box.querySelector('.wb-body');
    if (!body) return;
    if (!r) {
      setHTML(body, '<div class="tb-result">⚠️ Không tra được (kiểm tra kết nối mạng).</div>');
      return;
    }
    if (r.mode === 'text') {
      // đoạn/câu dài: IPA cả câu (US/UK) + bản dịch
      setHTML(body, `
        <div class="tb-source">"${escHTML(text.slice(0, 140))}${text.length > 140 ? '…' : ''}"</div>
        <div class="wb-head">
          ${r.ipaUs ? `<span class="wb-ipa-row">🇺🇸 /${escHTML(r.ipaUs)}/ <button class="wb-spk" data-say="${escHTML(text)}" data-voice="en-US-AriaNeural">🔊</button></span>` : ''}
          ${r.ipaUk ? `<span class="wb-ipa-row">🇬🇧 /${escHTML(r.ipaUk)}/ <button class="wb-spk" data-say="${escHTML(text)}" data-voice="en-GB-SoniaNeural">🔊</button></span>` : ''}
        </div>
        <div class="wb-tr"><span class="wb-tr-txt">${escHTML(r.translation || '')}</span></div>
      `);
    } else {
      const head = r.head || { word: text, us: '', uk: '' };
      const groups = (r.groups || []).filter(g => (g.defs && g.defs.length) || (g.words && g.words.length));
      setHTML(body, `
        <div class="wb-head">
          <b class="wb-word">${escHTML(head.word)}</b>
          ${head.us ? `<span class="wb-ipa-row">🇺🇸 /${escHTML(head.us)}/ <button class="wb-spk" data-say="${escHTML(head.word)}" data-voice="en-US-AriaNeural" title="Đọc giọng Mỹ">🔊</button></span>` : ''}
          ${head.uk ? `<span class="wb-ipa-row">🇬🇧 /${escHTML(head.uk)}/ <button class="wb-spk" data-say="${escHTML(head.word)}" data-voice="en-GB-SoniaNeural" title="Đọc giọng Anh (UK)">🔊</button></span>` : ''}
        </div>
        ${r.translation ? `<div class="wb-tr"><span class="wb-tr-txt">${escHTML(r.translation)}</span>${r.src !== 'vi' ? `<button class="wb-spk" data-say="${escHTML(r.translation)}" data-voice="vi-VN-HoaiMyNeural" title="Đọc bản dịch">🔊</button>` : ''}</div>` : ''}
        ${groups.length ? groups.slice(0, 4).map(g => `
          <div class="wb-g">
            <span class="wb-pos">${escHTML(g.pos || '?')}${g.posVi ? ' · ' + escHTML(g.posVi) : ''}</span><span class="wb-words">${escHTML((g.words || []).join(', '))}</span>
            ${(g.defs || []).slice(0, 2).map(d => `
              <div class="wb-def">
                <div class="wb-def-en">${escHTML(d.en)}${d.ex ? ` <i>&ldquo;${escHTML(d.ex)}&rdquo;</i>` : ''}</div>
                ${d.tr ? `<div class="wb-def-vi">&rarr; ${escHTML(d.tr)}</div>` : ''}
              </div>`).join('')}
          </div>`).join('') : '<div class="wb-none">Không có dữ liệu loại từ / định nghĩa (có thể là tên riêng hoặc từ chia dạng).</div>'}
      `);
    }
    body.querySelectorAll('.wb-spk').forEach(b => {
      b.onclick = () => speakWord(b.dataset.say, b.dataset.voice);
    });
  }

  // ── 🔤 IPA transcript: hiện /IPA (US)/ dưới mỗi đoạn script ───────────
  async function applySegmentIpa() {
    const dict = await STIpa.load('us');
    if (!dict) return;
    segments.forEach((seg, i) => {
      const el = segEls[i];
      if (!el) return;
      let d = el.querySelector('.seg-ipa');
      if (!d) {
        d = document.createElement('div');
        d.className = 'seg-ipa';
        el.appendChild(d);
      }
      const rr = STIpa.forText(seg.text, dict);
      d.textContent = rr.ipa ? `/${rr.ipa}/` : '(không có IPA)';
      d.title = rr.missing ? `${rr.missing} từ thiếu IPA (từ điển US ~126k từ)` : 'IPA (US) — tra offline từ ipa-en.json';
    });
  }

  // ── Load transcript segments from YouTube's own transcript panel ────────
  function loadSegments() {
    let items = [...document.querySelectorAll('transcript-segment-view-model')];
    if (items.length) {
      segments = items.map((el, i) => {
        const tEl = el.querySelector('[class*="Timestamp"]:not([class*="A11y"])');
        // YouTube has shipped this segment text under a few different class
        // names over time (yt-core-attributed-string -> ytAttributedStringHost).
        // Try known classes first, then fall back to any role="text" span so
        // future renames degrade gracefully instead of returning nothing.
        const txEl = el.querySelector('.yt-core-attributed-string')
          || el.querySelector('.ytAttributedStringHost')
          || el.querySelector('span[role="text"]');
        return {
          id: i,
          start: tEl ? t2s(tEl.textContent.trim()) : 0,
          text: txEl ? txEl.textContent.trim() : '',
        };
      }).filter(s => s.text);
      segments.forEach((s, i) => { s.end = segments[i + 1] ? segments[i + 1].start : s.start + 5; });
      console.log(`[ShadowTube] loadSegments: đọc được ${segments.length} đoạn qua <transcript-segment-view-model>`);
      return segments.length > 0;
    }

    items = [...document.querySelectorAll('ytd-transcript-segment-renderer')];
    if (!items.length) {
      console.warn('[ShadowTube] loadSegments: không thấy <transcript-segment-view-model> lẫn <ytd-transcript-segment-renderer> trong DOM — panel Transcript của YouTube có thể chưa mở, hoặc YouTube đã đổi tên thẻ này.');
      return false;
    }
    segments = items.map((el, i) => {
      const tEl = el.querySelector('.segment-timestamp');
      const txEl = el.querySelector('yt-formatted-string, .segment-text');
      return { id: i, start: tEl ? t2s(tEl.textContent) : 0, text: txEl ? txEl.textContent.trim() : '' };
    }).filter(s => s.text);
    segments.forEach((s, i) => { s.end = segments[i + 1] ? segments[i + 1].start : s.start + 5; });
    console.log(`[ShadowTube] loadSegments: đọc được ${segments.length} đoạn qua <ytd-transcript-segment-renderer>`);
    return segments.length > 0;
  }

  async function waitForSegments(maxWait = 8000, interval = 300) {
    const deadline = Date.now() + maxWait;
    while (Date.now() < deadline) {
      if (loadSegments()) return true;
      await sleep(interval);
    }
    return false;
  }

  // Text used to find the "Show transcript" button by its label. YouTube's
  // button text/aria-label is localized to the viewer's UI language, so an
  // English-only match (the original list) silently finds nothing on a
  // non-English YouTube. The Vietnamese entries below are a best-effort
  // guess, not verified against a live Vietnamese YouTube session — if
  // they're wrong, the structural fallback further below (matching
  // YouTube's transcript-section element instead of any label text) is
  // what actually saves this; it doesn't depend on this list at all.
  const TRANSCRIPT_BTN_HINTS = [
    'transcript', 'show transcript',                   // en
    'bản ghi', 'hiển thị bản ghi', 'hiện bản ghi',      // vi (best-effort)
  ];

  async function openTranscript() {
    const expandBtn = document.querySelector(
      'tp-yt-paper-button#expand, ' +
      'ytd-text-inline-expander tp-yt-paper-button, ' +
      'yt-button-shape button[aria-label*="more"], ' +
      '#description-inline-expander button'
    );
    if (expandBtn) {
      expandBtn.click();
      console.log('[ShadowTube] openTranscript: đã bấm nút mở rộng mô tả');
      await sleep(500);
    } else {
      console.log('[ShadowTube] openTranscript: không thấy nút mở rộng mô tả (có thể mô tả đã mở sẵn — không sao)');
    }

    const allBtns = [...document.querySelectorAll('button, tp-yt-paper-button')];
    const tBtn = allBtns.find(b => {
      const txt = (b.textContent || b.getAttribute('aria-label') || '').trim().toLowerCase();
      return TRANSCRIPT_BTN_HINTS.some(hint => txt.includes(hint));
    });
    if (tBtn) {
      console.log('[ShadowTube] openTranscript: tìm thấy nút transcript qua text/aria-label, đang bấm...');
      tBtn.click();
      await sleep(600);
      return;
    }

    const secBtn = document.querySelector(
      'ytd-video-description-transcript-section-renderer button, ' +
      'ytd-video-description-transcript-section-renderer yt-button-shape button'
    );
    if (secBtn) {
      console.log('[ShadowTube] openTranscript: tìm thấy nút transcript qua cấu trúc DOM (không phụ thuộc ngôn ngữ), đang bấm...');
      secBtn.click();
      await sleep(600);
    } else {
      console.warn('[ShadowTube] openTranscript: KHÔNG tìm thấy nút "Show transcript" bằng cả hai cách. ' +
        'Có thể YouTube đã đổi giao diện, hoặc nút transcript chỉ nằm trong menu "···" thay vì mô tả video. ' +
        'Nếu loadSegments() sau đây cũng báo không thấy, đây chính là chỗ cần sửa — gửi lại nội dung log này giúp mình.');
    }
  }

  // ── A-B loop ──────────────────────────────────────────────────────────────
  // When `externalLoopMode` is on, we don't loop the video ourselves at all —
  // instead we fill in the start/end fields of another installed loop
  // extension's panel (matched by its `#loop-start-time-0` / `#loop-end-time-0`
  // / `#loop-portion-checkbox` / `#loop-slider-padding-0` IDs) and let *it*
  // drive playback, so the loop boundary comes from our accurate utterance
  // timing instead of being re-derived inside that other tool.
  //
  // This is reverse-engineered purely from the DOM you shared — I can't run
  // that extension myself to confirm the exact time format it expects or
  // whether the synthetic dblclick actually engages its loop. If it doesn't
  // take effect, try double-clicking that extension's slider once yourself
  // after the fields get filled, and tell me what you see so this can be
  // adjusted.
  function pushToExternalLooper(start, end) {
    const startInput = document.querySelector('#loop-start-time-0');
    const endInput = document.querySelector('#loop-end-time-0');
    if (!startInput || !endInput) return false;

    const setVal = (el, text) => {
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    setVal(startInput, s2t(start));
    setVal(endInput, s2t(end));

    const portionCheckbox = document.querySelector('#loop-portion-checkbox');
    if (portionCheckbox && portionCheckbox.getAttribute('aria-checked') === 'false') {
      portionCheckbox.click();
    }

    const sliderPadding = document.querySelector('#loop-slider-padding-0');
    if (sliderPadding) {
      sliderPadding.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    }
    return true;
  }

  // ── Audition: nghe thử 0.5s tại mốc ─────────────────────────────────────
  // Phát một đoạn âm thanh ngắn ngay tại mốc vừa chỉnh để TAI NGƯỜI DÙNG
  // tự xác nhận điểm cắt rơi vào âm/từ nào — chính xác tuyệt đối hơn mọi
  // ước lượng text, vì nghe trực tiếp từ audio gốc. Cách phát:
  //   BẮT ĐẦU: phát [t, t+0.5]  → đoạn âm thanh sẽ nằm TRONG loop.
  //   KẾT THÚC: phát [t-0.5, t] → 0.5s cuối cùng còn được giữ lại.
  // Trong lúc audition, loop (nếu đang chạy) bị đình hoãn, tốc độ phát đưa
  // về ×1 để nghe phát âm tự nhiên; khi xong thì khôi phục nguyên trạng
  // (chạy lại loop / tiếp tục phát từ chỗ cũ / giữ pause) và trả lại tốc độ.
  const AUDITION_MS = 500;

  function auditionAt(time, isStart) {
    if (!video) return;
    clearTimeout(auditionTimer);
    const wasLooping = isLooping;
    const wasPaused = video.paused;
    const resumeTime = video.currentTime;
    const prevRate = video.playbackRate;
    const from = isStart ? Math.max(0, time) : Math.max(0, time - AUDITION_MS / 1000);

    auditioning = true;
    video.pause();
    video.playbackRate = 1; // nghe phát âm tự nhiên, bất kể tốc độ học hiện tại
    video.currentTime = from;
    video.play();

    auditionTimer = setTimeout(() => {
      video.pause();
      video.playbackRate = prevRate;
      auditioning = false;
      auditionTimer = null;
      if (wasLooping) {
        startLoop(); // tua về loopStart, nạp lại đúng tốc độ học
      } else if (!wasPaused) {
        video.currentTime = resumeTime;
        video.play();
      }
    }, AUDITION_MS);
  }

  function startLoop() {
    if (loopStart === null || loopEnd === null || loopEnd <= loopStart) return;
    if (externalLoopMode) {
      clearInterval(loopInterval); loopInterval = null;
      const handed = pushToExternalLooper(loopStart, loopEnd);
      isLooping = handed;
      if (!handed) {
        alert('Không tìm thấy panel loop của extension khác trên trang.\nHãy mở loop panel của extension đó trước, hoặc tắt "🔗 Loop ngoài" để dùng loop có sẵn của ShadowTube.');
      }
      updateControls();
      updateBoundaryHighlighting();
      return;
    }
    clearInterval(loopInterval);
    isLooping = true;
    video.currentTime = loopStart;
    video.playbackRate = speed;
    video.play();
    loopInterval = setInterval(() => {
      if (auditioning || waveScan) return; // audition đang chiếm loa — đừng tua về loopStart
      if (video.currentTime >= loopEnd - 0.08) {
        video.currentTime = loopStart;
        video.play();
      }
    }, 100);
    updateControls();
    updateBoundaryHighlighting();
  }
  function stopLoop() {
    clearInterval(loopInterval);
    loopInterval = null;
    isLooping = false;
    updateControls();
  }
  function toggleLoop() { isLooping ? stopLoop() : startLoop(); }
  function toggleExternalLoopMode() {
    externalLoopMode = !externalLoopMode;
    savePrefs();
    if (isLooping) stopLoop();
    updateControls();
  }
  function loopSegment(idx) {
    loopStart = segments[idx].start;
    loopEnd = segments[idx].end;
    startLoop();
  }

  // ── Merge / split (structural — these rebuild the list) ──────────────────
  function mergeDown(idx) {
    if (idx >= segments.length - 1) return;
    segments[idx].text += ' ' + segments[idx + 1].text;
    segments[idx].end = segments[idx + 1].end;
    segments[idx].words = null;
    segments.splice(idx + 1, 1);
    segments.forEach((s, i) => s.id = i);
    renderList();
    if (cachedCaptionCues) applyCaptionCuesToSegments(cachedCaptionCues);
  }
  function mergeUp(idx) {
    if (idx <= 0) return;
    segments[idx - 1].text += ' ' + segments[idx].text;
    segments[idx - 1].end = segments[idx].end;
    segments[idx - 1].words = null;
    segments.splice(idx, 1);
    segments.forEach((s, i) => s.id = i);
    renderList();
    if (cachedCaptionCues) applyCaptionCuesToSegments(cachedCaptionCues);
  }

  // ── Context menu ──────────────────────────────────────────────────────────
  function removeCtxMenu() { document.getElementById('st-ctx-menu')?.remove(); }

  function showCtxMenu(x, y, idx, selectedText) {
    removeCtxMenu();
    const menu = document.createElement('div');
    menu.id = 'st-ctx-menu';
    menu.className = 'st-ctx-menu';
    const items = [
      { icon: '⟳', label: 'Loop đoạn này', action: () => loopSegment(idx) },
      { icon: '⬆', label: 'Merge với đoạn trên', action: () => mergeUp(idx), disabled: idx <= 0 },
      { icon: '⬇', label: 'Merge với đoạn dưới', action: () => mergeDown(idx), disabled: idx >= segments.length - 1 },
      { icon: '✂', label: 'Split đoạn này', action: () => { removeCtxMenu(); showSplitPicker(idx, selectedText); } },
      { sep: true },
      { icon: '🌐', label: 'Dịch đoạn này', action: () => { removeCtxMenu(); showTranslateBox(segments[idx].text, x, y); } },
      {
        icon: '🌐',
        label: `Dịch "${(selectedText || '').slice(0, 20)}${(selectedText || '').length > 20 ? '…' : ''}"`,
        action: () => { removeCtxMenu(); showTranslateBox(selectedText, x, y); },
        disabled: !selectedText,
      },
      { sep: true },
      {
        icon: '🔤',
        label: `Tra từ "${(selectedText || '').slice(0, 22)}${(selectedText || '').length > 22 ? '…' : ''}"`,
        action: () => { showWordLookup(selectedText, x, y); },
        disabled: !selectedText || selectedText.length > 120,
      },
    ];
    items.forEach(item => {
      if (item.sep) {
        const sep = document.createElement('div');
        sep.className = 'st-ctx-sep';
        menu.appendChild(sep);
        return;
      }
      const el = document.createElement('div');
      el.className = 'st-ctx-item' + (item.disabled ? ' disabled' : '');
      setHTML(el, `<span class="st-ctx-icon">${item.icon}</span><span>${item.label}</span>`);
      if (!item.disabled) el.onclick = () => { item.action(); removeCtxMenu(); };
      menu.appendChild(el);
    });
    if (selectedText) {
      const p = document.createElement('div');
      p.className = 'st-ctx-quote';
      p.textContent = `"${selectedText.slice(0, 60)}${selectedText.length > 60 ? '…' : ''}"`;
      menu.insertBefore(p, menu.firstChild);
    }
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    document.body.appendChild(menu);
    requestAnimationFrame(() => {
      const r = menu.getBoundingClientRect();
      if (r.right > window.innerWidth - 10) menu.style.left = (window.innerWidth - r.width - 10) + 'px';
      if (r.bottom > window.innerHeight - 10) menu.style.top = (y - r.height - 8) + 'px';
    });
    setTimeout(() => document.addEventListener('click', removeCtxMenu, { once: true }), 50);
  }

  // ── Split picker ──────────────────────────────────────────────────────────
  function showSplitPicker(idx, hint) {
    const seg = segments[idx];
    const words = seg.text.split(' ');
    if (words.length < 2) { alert('Đoạn quá ngắn!'); return; }
    document.getElementById('st-split-picker')?.remove();
    const picker = document.createElement('div');
    picker.id = 'st-split-picker';
    picker.className = 'st-split-picker';
    setHTML(picker, `
      <div class="sp-header">
        <span class="sp-title">✂ Chọn điểm tách</span>
        <button id="sp-close" class="st-icon-btn">✕</button>
      </div>
      <p class="sp-hint">Click vào từ để chọn điểm tách</p>
      <div id="sp-words" class="sp-words"></div>
      <div id="sp-preview" class="sp-preview">← Chọn từ để xem trước</div>
      <div class="sp-actions">
        <button id="sp-do" class="sp-do" disabled>✂ Tách</button>
        <button id="sp-cancel" class="sp-cancel">Hủy</button>
      </div>
    `);
    document.body.appendChild(picker);

    let selectedAt = null;
    const wordBox = picker.querySelector('#sp-words');
    const preview = picker.querySelector('#sp-preview');
    const doBtn = picker.querySelector('#sp-do');

    words.forEach((w, i) => {
      if (i === 0) return;
      const isHint = hint && w.toLowerCase() === hint.trim().split(' ')[0]?.toLowerCase();
      const btn = document.createElement('button');
      btn.textContent = w;
      btn.className = 'sp-word' + (isHint ? ' hint' : '');
      btn.onclick = () => {
        selectedAt = i;
        wordBox.querySelectorAll('.sp-word').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        setHTML(preview, `
          <div class="sp-before">▶ "${words.slice(0, i).join(' ')}"</div>
          <div class="sp-after">▶ "${words.slice(i).join(' ')}"</div>`);
        doBtn.disabled = false;
        doBtn.classList.add('ready');
      };
      wordBox.appendChild(btn);
    });

    doBtn.onclick = () => {
      if (selectedAt === null) return;
      const ws = seg.text.split(' ');
      const mid = seg.start + (seg.end - seg.start) * (selectedAt / ws.length);
      segments.splice(idx, 1,
        { id: idx, start: seg.start, end: mid, text: ws.slice(0, selectedAt).join(' ') },
        { id: idx + 1, start: mid, end: seg.end, text: ws.slice(selectedAt).join(' ') },
      );
      segments.forEach((s, i) => s.id = i);
      picker.remove();
      renderList();
      if (cachedCaptionCues) applyCaptionCuesToSegments(cachedCaptionCues);
    };
    picker.querySelector('#sp-close').onclick = picker.querySelector('#sp-cancel').onclick = () => picker.remove();
  }

  // ── Panel shell — built ONCE; only the list is rebuilt on data changes ──

  // ── Panel thu/gọn, kéo thả & đổi kích thước cửa sổ ───────────────────────
  let chromeRO = null;

  function initSections() {
    panel.querySelectorAll('.st-sec').forEach(sec => {
      const key = sec.dataset.sec;
      const collapsed = key in uiPrefs.collapsed ? uiPrefs.collapsed[key] : DEFAULT_COLLAPSED[key];
      sec.classList.toggle('st-collapsed', !!collapsed);
      const head = sec.querySelector('.st-sec-head');
      head.setAttribute('role', 'button');
      head.title = 'Bấm để thu gọn / mở rộng';
      head.addEventListener('click', e => {
        if (e.target.closest('button')) return;
        sec.classList.toggle('st-collapsed');
        uiPrefs.collapsed[key] = sec.classList.contains('st-collapsed');
        saveUiPrefs();
        if (key === 'wave') waveKick();
      });
    });
  }

  function initWindowChrome() {
    const vw = window.innerWidth, vh = window.innerHeight;
    const r = uiPrefs.rect || {};
    const w = Math.max(320, Math.min(r.w || 420, vw - 16));
    const h = Math.max(240, Math.min(r.h || (vh - 76), vh - 16));
    const l = Math.max(0, Math.min(r.l != null ? r.l : (vw - w - 12), vw - 80));
    const t = Math.max(0, Math.min(r.t != null ? r.t : 60, vh - 40));
    Object.assign(panel.style, { width: w + 'px', height: h + 'px', left: l + 'px', top: t + 'px' });

    const saveRect = () => {
      if (!panel || panel.classList.contains('st-shaded')) return;
      const b = panel.getBoundingClientRect();
      uiPrefs.rect = { l: Math.round(b.left), t: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) };
      saveUiPrefs();
    };

    const bar = panel.querySelector('#st-titlebar');
    bar.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const b = panel.getBoundingClientRect();
      const dx = e.clientX - b.left, dy = e.clientY - b.top;
      bar.setPointerCapture(e.pointerId);
      const move = ev => {
        panel.style.left = Math.max(-b.width + 80, Math.min(window.innerWidth - 80, ev.clientX - dx)) + 'px';
        panel.style.top = Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - dy)) + 'px';
      };
      const up = () => {
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', up);
        bar.removeEventListener('pointercancel', up);
        saveRect();
      };
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up);
      bar.addEventListener('pointercancel', up);
    });

    // Đổi kích thước từ mọi cạnh / góc (thay cho resize: both chỉ có góc dưới phải)
    panel.querySelectorAll('.st-rz').forEach(h => {
      h.addEventListener('pointerdown', e => {
        if (e.button !== 0 || panel.classList.contains('st-shaded')) return;
        e.preventDefault();
        const dir = h.dataset.rz;
        const b = panel.getBoundingClientRect();
        const x0 = e.clientX, y0 = e.clientY;
        const MINW = 300, MINH = 160;
        h.setPointerCapture(e.pointerId);
        const move = ev => {
          let l = b.left, t = b.top, w = b.width, hh = b.height;
          const dx = ev.clientX - x0, dy = ev.clientY - y0;
          if (dir.includes('e')) w = Math.max(MINW, Math.min(window.innerWidth - l, b.width + dx));
          if (dir.includes('s')) hh = Math.max(MINH, Math.min(window.innerHeight - t, b.height + dy));
          if (dir.includes('w')) { w = Math.max(MINW, b.width - dx); l = b.right - w; if (l < 0) { l = 0; w = b.right; } }
          if (dir.includes('n')) { hh = Math.max(MINH, b.height - dy); t = b.bottom - hh; if (t < 0) { t = 0; hh = b.bottom; } }
          Object.assign(panel.style, { left: l + 'px', top: t + 'px', width: w + 'px', height: hh + 'px' });
        };
        const up = () => {
          h.removeEventListener('pointermove', move);
          h.removeEventListener('pointerup', up);
          h.removeEventListener('pointercancel', up);
          saveRect();
        };
        h.addEventListener('pointermove', move);
        h.addEventListener('pointerup', up);
        h.addEventListener('pointercancel', up);
      });
    });

    const toggleShade = () => {
      panel.classList.toggle('st-shaded');
      if (!panel.classList.contains('st-shaded')) waveKick();
    };
    panel.querySelector('#st-min').onclick = toggleShade;
    bar.addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleShade(); });

    if (window.ResizeObserver) {
      chromeRO = new ResizeObserver(() => saveRect());
      chromeRO.observe(panel);
    }
  }

  // Thanh kéo đổi chiều cao (dùng cho sóng âm + danh sách script).
  // onDrag(newHeightPx) được gọi liên tục; onDone() khi thả; onReset() khi bấm đúp.
  function makeVGrip(grip, getH, min, max, onDrag, onDone, onReset) {
    grip.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const y0 = e.clientY, h0 = getH();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('st-grip-on');
      const move = ev => onDrag(Math.max(min, Math.min(max, Math.round(h0 + ev.clientY - y0))));
      const up = () => {
        grip.classList.remove('st-grip-on');
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        onDone && onDone();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    if (onReset) grip.addEventListener('dblclick', onReset);
  }

  function applyScriptHeight() {
    const sec = panel && panel.querySelector('[data-sec="script"]');
    if (!sec || !listEl) return;
    const fixed = !!uiPrefs.scriptH;
    sec.classList.toggle('st-fixed', fixed);
    listEl.style.height = fixed ? uiPrefs.scriptH + 'px' : '';
  }

  function initScriptResize() {
    applyScriptHeight();
    makeVGrip(panel.querySelector('#st-list-grip'),
      () => listEl.getBoundingClientRect().height, 60, 4000,
      h => { uiPrefs.scriptH = h; applyScriptHeight(); },
      () => saveUiPrefs(),
      () => { uiPrefs.scriptH = null; applyScriptHeight(); saveUiPrefs(); });
  }

  // ── Sóng âm ──────────────────────────────────────────────────────────────
  // Sóng âm được GHI LẠI khi video phát (đọc qua Web Audio AnalyserNode, mỗi
  // 1/WAVE_BPS giây lưu một mức đỉnh). Đoạn nào đã phát rồi thì còn nguyên khi
  // tua lại / loop; đoạn chưa phát hiện đường chấm.
  const WAVE_BPS = 25;
  let waveCanvas = null, waveRaf = null, waveBuf = null, waveAudio = null, waveRO = null;
  let waveWin = 10, waveFit = false, waveHoverT = null;
  let waveFreeze = null; // [t0,t1] cố định khung nhìn trong lúc kéo chuột
  let waveDrag = null;   // { mode:'pending'|'select'|'a'|'b', x0, t0 }
  let waveStore = null; // { vid, peaks } — giữ lại khi tắt/mở panel trên cùng video
  let wavePeaks = new Uint8Array(WAVE_BPS * 600);

  function waveVisible() {
    if (!panel || document.hidden || panel.classList.contains('st-shaded')) return false;
    const sec = panel.querySelector('[data-sec="wave"]');
    return !!sec && !sec.classList.contains('st-collapsed');
  }

  function waveKick() {
    if (!panel || !video || waveRaf) return;
    waveRaf = requestAnimationFrame(waveTick);
  }

  function waveTick() {
    waveRaf = null;
    if (!panel || !video) return;
    sampleAudio();
    if (waveVisible()) drawWave();
    if (!video.paused) waveRaf = requestAnimationFrame(waveTick);
  }

  function sampleAudio() {
    if (!waveAudio || video.paused) return;
    const an = waveAudio.an;
    if (!waveBuf || waveBuf.length !== an.fftSize) waveBuf = new Uint8Array(an.fftSize);
    an.getByteTimeDomainData(waveBuf);
    let m = 0;
    for (let i = 0; i < waveBuf.length; i++) { const d = Math.abs(waveBuf[i] - 128); if (d > m) m = d; }
    const idx = Math.floor(video.currentTime * WAVE_BPS);
    if (idx < 0) return;
    if (idx >= wavePeaks.length) {
      const grown = new Uint8Array(Math.max(wavePeaks.length * 2, idx + WAVE_BPS * 60));
      grown.set(wavePeaks);
      wavePeaks = grown;
      if (waveStore) waveStore.peaks = grown;
    }
    const v = 1 + Math.round(Math.min(1, m / 128) * 254); // 0 = chưa ghi, 1..255 = mức âm
    if (v > wavePeaks[idx]) wavePeaks[idx] = v;
  }

  // ── Quét sóng âm tự động ─────────────────────────────────────────────────
  // Sóng âm chỉ ghi được khi video phát. Để người dùng thấy sóng âm của cả video
  // (chỉnh các đoạn bị lệch) mà không phải nghe hết, extension tua video êm
  // (tắt tiếng, tốc độ x4) từ đầu tới cuối, ghi mức âm qua ScriptProcessor, rồi
  // trả video về đúng vị trí / trạng thái cũ.
  const SCAN_RATE = 4;
  let waveScan = null;
  const scannedVids = new Set();

  function growPeaks(idx) {
    if (idx < wavePeaks.length) return;
    const grown = new Uint8Array(Math.max(wavePeaks.length * 2, idx + WAVE_BPS * 60));
    grown.set(wavePeaks);
    wavePeaks = grown;
    if (waveStore) waveStore.peaks = grown;
  }

  function scanOnAudio(ev) {
    if (!waveScan) return;
    waveScan.cb = (waveScan.cb || 0) + 1;
    const d = ev.inputBuffer.getChannelData(0);
    const sr = ev.inputBuffer.sampleRate;
    const k = video.playbackRate / sr;
    const ct = video.currentTime;
    let curIdx = -1, m = 0;
    const flush = () => {
      if (curIdx < 0) return;
      growPeaks(curIdx);
      const v = 1 + Math.round(Math.min(1, m) * 254);
      if (v > wavePeaks[curIdx]) wavePeaks[curIdx] = v;
    };
    for (let i = 0; i < d.length; i++) {
      const idx = Math.floor((ct + i * k) * WAVE_BPS);
      if (idx !== curIdx) { flush(); curIdx = idx; m = 0; }
      const a = d[i] < 0 ? -d[i] : d[i];
      if (a > m) m = a;
    }
    if (m > (waveScan.max || 0)) waveScan.max = m;
    flush();
  }

  function stopWaveScan(restorePosition, completed) {
    const sc = waveScan;
    if (!sc) return;
    waveScan = null;
    clearInterval(sc.timer);
    clearTimeout(sc.dog);
    if (completed) scannedVids.add(sc.vid);
    try { video.muted = sc.muted; video.volume = sc.volume; } catch {}
    try { sc.proc.onaudioprocess = null; sc.proc.disconnect(); } catch {}
    try { waveAudio && waveAudio.src.disconnect(sc.proc); } catch {}
    try { if (waveAudio && waveAudio.out) waveAudio.out.gain.value = getBoost(); } catch {}
    video.playbackRate = sc.rate;
    if (restorePosition) {
      video.currentTime = sc.time;
      if (sc.paused) video.pause(); else video.play();
    }
    if (!sc.failMsg) setWaveStatus(completed ? '✓ Đã quét xong' : '');
    const b = panel && panel.querySelector('#wave-scan');
    if (b) { b.textContent = '⚡ Quét sóng'; b.classList.remove('active'); }
    waveKick();
  }

  function startWaveScan() {
    if (waveScan || !video || !waveAudio || !waveAudio.out) return;
    const dur = video.duration;
    if (!isFinite(dur) || dur < 3) return;
    // bắt đầu từ chỗ đầu tiên chưa có dữ liệu
    let first = 0;
    while (first < dur * WAVE_BPS && first < wavePeaks.length && wavePeaks[first] > 0) first++;
    if (first >= dur * WAVE_BPS - WAVE_BPS) { setWaveStatus('✓ Đã có sóng âm'); return; }
    const ctx = waveAudio.src.context;
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    proc.onaudioprocess = scanOnAudio;
    waveAudio.src.connect(proc);
    proc.connect(ctx.destination); // đầu ra của proc luôn im lặng
    waveAudio.out.gain.value = 0;  // tắt tiếng loa trong lúc quét
    const sc = waveScan = {
      proc, dur, time: video.currentTime, paused: video.paused, rate: video.playbackRate,
      last: first / WAVE_BPS, timer: null, cb: 0, max: 0, dog: null,
      muted: video.muted, volume: video.volume,
      vid: new URLSearchParams(location.search).get('v') || '',
    };
    // Loa đã bị gain=0 chặn nên có thể mở âm lượng/mute của <video> để graph luôn có tín hiệu
    try { video.muted = false; video.volume = 1; } catch {}
    console.log('[ShadowTube wave] bắt đầu quét từ', sc.last.toFixed(1), 's, ctx =', ctx.state);
    // Sau 2.5s mà không có tín hiệu → báo rõ lý do thay vì im lặng
    sc.dog = setTimeout(() => {
      if (waveScan !== sc) return;
      if (sc.cb === 0 || sc.max === 0) {
        sc.failMsg = true;
        const why = sc.cb === 0
          ? 'ScriptProcessor không chạy (AudioContext: ' + ctx.state + ')'
          : 'âm thanh toàn số 0 (cb=' + sc.cb + ')';
        console.warn('[ShadowTube wave] quét thất bại:', why);
        setWaveStatus('⚠ Quét không thu được âm', why + ' — thử tải lại tab YouTube rồi bấm ⚡ Quét sóng.');
        stopWaveScan(true, false);
      }
    }, 2500);
    video.currentTime = sc.last;
    video.playbackRate = SCAN_RATE;
    video.play();
    const b = panel && panel.querySelector('#wave-scan');
    if (b) { b.textContent = '■ Dừng quét'; b.classList.add('active'); }
    sc.timer = setInterval(() => {
      if (waveScan !== sc) return;
      const ct = video.currentTime;
      if (ct < sc.last - 0.5 || ct > sc.last + 8 * SCAN_RATE) { stopWaveScan(false); return; } // người dùng tua
      if (video.paused && !video.ended) { stopWaveScan(false); return; }                        // người dùng dừng
      sc.last = ct;
      if (video.ended || ct >= sc.dur - 0.4) { stopWaveScan(true, true); return; }
      setWaveStatus('⏳ Quét sóng âm ' + Math.round(ct / sc.dur * 100) + '%');
    }, 250);
  }

  function maybeAutoScan() {
    const vid = new URLSearchParams(location.search).get('v') || '';
    if (waveScan || scannedVids.has(vid) || !waveAudio) return;
    setTimeout(startWaveScan, 600);
  }

  // ── Khuếch đại âm lượng 100% → 300% ────────────────────────────────────
  // Dùng GainNode `out` (sau analyser nên sóng âm vẽ ra không bị đổi). Có bộ
  // limiter ở cuối để âm không bị vỡ khi nhân lên >100%.
  function getBoost() { const b = Number(uiPrefs.boost); return isFinite(b) ? Math.min(3, Math.max(1, b)) : 1; }
  function applyBoost() {
    try { if (waveAudio && waveAudio.out && !waveScan) waveAudio.out.gain.value = getBoost(); } catch {}
  }

  function setWaveStatus(txt, title) {
    const el = panel && panel.querySelector('#st-wave-status');
    if (el) { el.textContent = txt || ''; el.title = title || ''; }
  }

  async function tryHookAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('Trình duyệt không hỗ trợ Web Audio');
      const ctx = window.__stCtx || (window.__stCtx = new Ctx());
      if (ctx.state !== 'running') {
        // resume() bị Chrome chặn sẽ treo (pending) chứ không reject → không được await vô hạn
        try { await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 400))]); } catch {}
      }
      if (ctx.state !== 'running') {
        // Chưa gắn vào <video> — gắn khi AudioContext còn "suspended" sẽ làm video mất tiếng.
        setWaveStatus('⚠ Click vào panel để bật sóng âm', 'Trình duyệt chặn Web Audio cho tới khi bạn tương tác với trang.');
        if (panel && !panel.__stWaveClickHook) {
          panel.__stWaveClickHook = true;
          panel.addEventListener('pointerdown', () => { panel.__stWaveClickHook = false; tryHookAudio(); }, { once: true });
        }
        return;
      }
      let a = window.__stAudio;
      if (!a || a.video !== video) {
        console.log('[ShadowTube wave] gắn Web Audio vào <video>, ctx =', ctx.state);
        const src = ctx.createMediaElementSource(video);
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        an.smoothingTimeConstant = 0;
        const out = ctx.createGain();
        src.connect(an);
        an.connect(out);
        const lim = ctx.createDynamicsCompressor(); // limiter chống vỡ tiếng khi tăng >100%
        lim.threshold.value = -6; lim.knee.value = 0; lim.ratio.value = 20;
        lim.attack.value = 0.003; lim.release.value = 0.15;
        out.connect(lim);
        lim.connect(ctx.destination);
        a = window.__stAudio = { video, src, an, out, lim };
      }
      waveAudio = a;
      setWaveStatus('');
      applyBoost();
      waveKick();
      maybeAutoScan();
    } catch (err) {
      setWaveStatus('⚠ Không đọc được âm thanh', String((err && err.message) || err) +
        ' — thử tải lại tab YouTube.');
    }
  }

  function waveRange() {
    if (waveFreeze) return waveFreeze;
    const cur = video.currentTime;
    if (waveFit) {
      let a, b;
      if (loopStart !== null && loopEnd !== null) { a = loopStart; b = loopEnd; }
      else {
        const i = findSegmentIndex(cur);
        if (i >= 0) { a = segments[i].start; b = segments[i].end; }
      }
      if (a !== undefined && b > a) {
        const pad = Math.max(0.3, (b - a) * 0.06);
        return [Math.max(0, a - pad), b + pad];
      }
    }
    const t0 = Math.max(0, cur - waveWin * 0.35);
    return [t0, t0 + waveWin];
  }

  function fmtAxis(t, step) {
    const m = Math.floor(t / 60);
    const sec = t - m * 60;
    return step < 1 ? `${m}:${sec.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(sec)).padStart(2, '0')}`;
  }

  function drawWave() {
    const c = waveCanvas;
    if (!c || !video) return;
    const W = c.width, H = c.height;
    if (!W || !H) return;
    const g = c.getContext('2d');
    const dpr = W / (c.clientWidth || W);
    const [t0, t1] = waveRange();
    const span = Math.max(0.1, t1 - t0);
    const px = t => (t - t0) / span * W;
    const top = 13 * dpr, bot = H - 13 * dpr, mid = (top + bot) / 2, amp = Math.max(4, (bot - top) / 2 - 1);
    const cur = video.currentTime;

    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);

    // câu đang phát
    const ai = findSegmentIndex(cur);
    if (ai >= 0) {
      g.fillStyle = '#E4EDFC';
      g.fillRect(px(segments[ai].start), 0, px(segments[ai].end) - px(segments[ai].start), H);
    }
    // khoảng loop
    if (loopStart !== null && loopEnd !== null) {
      g.fillStyle = '#FFF0A0';
      g.fillRect(px(loopStart), 0, px(loopEnd) - px(loopStart), H);
    }

    // ranh giới + chữ đầu các câu
    g.font = `${10 * dpr}px Tahoma, Arial, sans-serif`;
    g.textBaseline = 'alphabetic';
    let i0 = findSegmentIndex(t0);
    if (i0 < 0) i0 = 0;
    for (let i = i0; i < segments.length && segments[i].start < t1; i++) {
      const sg = segments[i];
      const x = px(sg.start);
      const xe = px(sg.end);
      if (x >= 0) { g.fillStyle = '#BDBDBD'; g.fillRect(Math.round(x), 0, 1, H); }
      const lx = Math.max(x, 0) + 3 * dpr;
      const lw = Math.min(xe, W) - lx - 2 * dpr;
      if (lw > 24 * dpr) {
        g.save();
        g.beginPath(); g.rect(lx, 0, lw, top); g.clip();
        g.fillStyle = '#000';
        g.fillText(sg.text, lx, 10.5 * dpr);
        g.restore();
      }
    }

    // đường giữa + cột sóng
    g.fillStyle = '#D4D0C8';
    g.fillRect(0, Math.round(mid), W, Math.max(1, Math.round(dpr)));
    const playedX = px(cur);
    for (let x = 0; x < W; x++) {
      const ta = t0 + x / W * span, tb = t0 + (x + 1) / W * span;
      if (tb < 0) continue;
      const ia = Math.max(0, Math.floor(ta * WAVE_BPS));
      const ib = Math.max(ia, Math.floor(tb * WAVE_BPS - 1e-9));
      let m = 0;
      for (let k = ia; k <= ib && k < wavePeaks.length; k++) if (wavePeaks[k] > m) m = wavePeaks[k];
      if (m === 0) {
        if (x % 4 < 2) { g.fillStyle = '#8A8A8A'; g.fillRect(x, Math.round(mid), 1, Math.max(1, Math.round(dpr))); }
        continue;
      }
      const lvl = (m - 1) / 254;
      const h = Math.max(1, Math.sqrt(lvl) * amp);
      g.fillStyle = x <= playedX ? '#1F4FBF' : '#8FAEE6';
      g.fillRect(x, mid - h, 1, h * 2);
    }

    // mốc loop + cờ A / B (kéo được)
    const flag = (t, col, label, right) => {
      const x = px(t);
      if (x < -20 * dpr || x > W + 20 * dpr) return;
      g.fillStyle = col; g.fillRect(Math.round(x) - dpr, 0, 2 * dpr, H);
      const fw = 14 * dpr, fh = 14 * dpr, fy = top + 2 * dpr;
      const fx = right ? x - fw : x;
      g.fillStyle = col; g.fillRect(fx, fy, fw, fh);
      g.fillStyle = '#fff'; g.font = `bold ${10 * dpr}px Tahoma, Arial, sans-serif`;
      g.textAlign = 'center'; g.fillText(label, fx + fw / 2, fy + 11 * dpr); g.textAlign = 'left';
      g.font = `${10 * dpr}px Tahoma, Arial, sans-serif`;
    };
    if (loopStart !== null) flag(loopStart, '#C46A00', 'A', false);
    if (loopEnd !== null) flag(loopEnd, '#B00000', 'B', true);

    // trục thời gian
    const pxPerSec = W / span;
    const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s * pxPerSec >= 56 * dpr) || 600;
    g.fillStyle = '#000';
    for (let t = Math.ceil(t0 / step) * step; t < t1; t += step) {
      const x = Math.round(px(t));
      g.fillRect(x, bot + dpr, 1, 3 * dpr);
      g.fillText(fmtAxis(t, step), x + 3 * dpr, H - 2 * dpr);
    }

    // vị trí hover
    if (waveHoverT !== null && waveHoverT >= t0 && waveHoverT <= t1) {
      const x = Math.round(px(waveHoverT));
      g.fillStyle = 'rgba(0,0,0,.35)';
      g.fillRect(x, 0, 1, H);
      const label = fmtAxis(waveHoverT, 0.5);
      const tw = g.measureText(label).width + 6 * dpr;
      const lx = Math.min(W - tw, x + 4 * dpr);
      g.fillStyle = '#FFFFE1';
      g.fillRect(lx, top, tw, 12 * dpr);
      g.strokeStyle = '#000';
      g.lineWidth = 1;
      g.strokeRect(lx + .5, top + .5, tw - 1, 12 * dpr - 1);
      g.fillStyle = '#000';
      g.fillText(label, lx + 3 * dpr, top + 9.5 * dpr);
    }

    // đầu phát
    if (playedX >= 0 && playedX <= W) {
      g.fillStyle = '#E00000';
      g.fillRect(Math.round(playedX) - Math.floor(dpr / 2), 0, Math.max(1, Math.round(2 * dpr)), H);
      g.beginPath();
      g.moveTo(playedX - 4 * dpr, 0); g.lineTo(playedX + 4 * dpr, 0); g.lineTo(playedX, 5 * dpr);
      g.closePath(); g.fill();
    }
  }

  function waveTimeAt(e) {
    const rect = waveCanvas.getBoundingClientRect();
    const [t0, t1] = waveRange();
    return Math.max(0, t0 + (e.clientX - rect.left) / rect.width * (t1 - t0));
  }

  function onWaveVideoEvt(e) {
    if (e && e.type === 'play' && !waveAudio) tryHookAudio();
    waveKick();
  }

  function initWaveform() {
    waveCanvas = panel.querySelector('#st-wave');
    const wrap = panel.querySelector('#st-wave-wrap');
    waveWin = uiPrefs.waveWin || 10;
    if (uiPrefs.waveH) wrap.style.height = uiPrefs.waveH + 'px';

    const vid = new URLSearchParams(location.search).get('v') || '';
    if (!waveStore || waveStore.vid !== vid) waveStore = { vid, peaks: new Uint8Array(WAVE_BPS * 600) };
    wavePeaks = waveStore.peaks;

    const winLabel = panel.querySelector('#wave-win');
    const fitBtn = panel.querySelector('#wave-fit');
    const refreshBar = () => {
      winLabel.textContent = waveFit ? 'tự khớp' : `${Math.round(waveWin)}s`;
      fitBtn.classList.toggle('active', waveFit);
    };
    const zoom = f => {
      waveFit = false;
      waveWin = Math.max(3, Math.min(120, waveWin * f));
      uiPrefs.waveWin = waveWin; saveUiPrefs();
      refreshBar(); waveKick();
    };
    panel.querySelector('#wave-zoom-in').onclick = () => zoom(1 / 1.4);
    panel.querySelector('#wave-zoom-out').onclick = () => zoom(1.4);
    panel.querySelector('#wave-scan').onclick = () => { if (waveScan) stopWaveScan(true); else startWaveScan(); };
    fitBtn.onclick = () => { waveFit = !waveFit; refreshBar(); waveKick(); };
    const boostEl = panel.querySelector('#wave-boost');
    const boostVal = panel.querySelector('#wave-boost-val');
    const showBoost = () => {
      const pct = Math.round(getBoost() * 100);
      boostEl.value = pct; boostVal.textContent = pct + '%';
      boostVal.style.color = pct > 100 ? '#B00000' : '';
    };
    boostEl.oninput = () => { uiPrefs.boost = boostEl.value / 100; showBoost(); applyBoost(); saveUiPrefs(); };
    boostVal.ondblclick = () => { uiPrefs.boost = 1; showBoost(); applyBoost(); saveUiPrefs(); };
    showBoost();
    refreshBar();

    // ── Chọn A–B / kéo vùng loop trên sóng âm ─────────────────────────────
    const r2 = t => Math.round(t * 100) / 100;
    const snap = (t, e) => {
      if (e && e.altKey) return t;
      const rect = waveCanvas.getBoundingClientRect();
      const [a, b] = waveRange();
      return snapTime(t, 8 / Math.max(1, rect.width) * (b - a));
    };
    function snapTime(t, tol) {
      if (!segments.length) return t;
      let lo = 0, hi = segments.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (segments[m].end < t) lo = m + 1; else hi = m; }
      let best = t, bd = tol;
      for (let i = Math.max(0, lo - 1); i <= Math.min(segments.length - 1, lo + 1); i++) {
        for (const c of [segments[i].start, segments[i].end]) {
          const d = Math.abs(c - t);
          if (d <= bd) { bd = d; best = c; }
        }
      }
      return best;
    }
    const xOf = t => { const rect = waveCanvas.getBoundingClientRect(); const [a, b] = waveRange(); return rect.left + (t - a) / (b - a) * rect.width; };
    const hitMarker = e => {
      const HIT = 9;
      const da = loopStart !== null ? Math.abs(e.clientX - xOf(loopStart)) : 1e9;
      const db = loopEnd !== null ? Math.abs(e.clientX - xOf(loopEnd)) : 1e9;
      if (da > HIT && db > HIT) return null;
      return da <= db ? 'a' : 'b';
    };
    const commitAB = (startPlaying) => {
      if (loopStart !== null && loopEnd !== null && loopEnd > loopStart) {
        if (startPlaying || isLooping) startLoop();
      }
      updateControls();
      updateBoundaryHighlighting();
      waveKick();
    };
    // API dùng chung cho nút A/B, kéo, shift/ctrl+click
    const setA = t => {
      loopStart = Math.max(0, r2(t));
      if (loopEnd !== null && loopEnd <= loopStart + 0.05) loopEnd = null;
    };
    const setB = t => {
      loopEnd = Math.max(0, r2(t));
      if (loopStart !== null && loopStart >= loopEnd - 0.05) loopStart = null;
    };

    waveCanvas.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const t = waveTimeAt(e);
      if (e.shiftKey) { setA(snap(t, e)); commitAB(false); return; }
      if (e.ctrlKey || e.metaKey) { setB(snap(t, e)); commitAB(false); return; }
      waveFreeze = waveRange();            // đứng yên khung nhìn khi đang kéo
      const hit = hitMarker(e);
      waveDrag = { mode: hit || 'pending', x0: e.clientX, t0: t, moved: false };
      waveCanvas.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    waveCanvas.addEventListener('pointermove', e => {
      waveHoverT = waveTimeAt(e);
      if (!waveDrag) {
        waveCanvas.style.cursor = hitMarker(e) ? 'ew-resize' : 'crosshair';
        if (video.paused) waveKick();
        return;
      }
      const d = waveDrag;
      if (d.mode === 'pending' && Math.abs(e.clientX - d.x0) > 4) d.mode = 'select';
      if (d.mode === 'pending') return;
      d.moved = true;
      const t = snap(waveTimeAt(e), e);
      if (d.mode === 'a') { loopStart = Math.max(0, r2(Math.min(t, (loopEnd ?? Infinity) - 0.05))); }
      else if (d.mode === 'b') { loopEnd = Math.max(0, r2(Math.max(t, (loopStart ?? 0) + 0.05))); }
      else if (d.mode === 'select') {
        const a = snap(d.t0, e);
        loopStart = Math.max(0, r2(Math.min(a, t)));
        loopEnd = Math.max(0, r2(Math.max(a, t)));
      }
      waveKick();
    });
    const endDrag = e => {
      const d = waveDrag;
      waveDrag = null;
      waveFreeze = null;
      if (!d) return;
      if (d.mode === 'pending') {              // click không kéo → tua
        video.currentTime = waveTimeAt(e);
        waveKick();
        return;
      }
      if (d.mode === 'select' && (loopEnd === null || loopStart === null || loopEnd - loopStart < 0.15)) {
        loopStart = null; loopEnd = null;      // kéo quá ngắn → bỏ
        updateControls(); updateBoundaryHighlighting(); waveKick();
        return;
      }
      commitAB(d.mode === 'select');           // kéo chọn vùng xong → tự loop
    };
    waveCanvas.addEventListener('pointerup', endDrag);
    waveCanvas.addEventListener('pointercancel', () => { waveDrag = null; waveFreeze = null; waveKick(); });
    waveCanvas.addEventListener('mouseleave', () => { waveHoverT = null; if (video.paused) waveKick(); });

    // Nút A / B / Loop / Xoá
    panel.querySelector('#wave-set-a').onclick = () => { setA(video.currentTime); commitAB(false); };
    panel.querySelector('#wave-set-b').onclick = () => { setB(video.currentTime); commitAB(false); };
    panel.querySelector('#wave-loop').onclick = () => {
      if (loopStart === null || loopEnd === null) return;
      toggleLoop();
    };
    panel.querySelector('#wave-clear').onclick = () => {
      stopLoop();
      loopStart = null; loopEnd = null;
      updateControls(); updateBoundaryHighlighting(); waveKick();
    };
    makeVGrip(panel.querySelector('#st-wave-grip'),
      () => wrap.getBoundingClientRect().height, 56, 500,
      h => { wrap.style.height = h + 'px'; },
      () => { uiPrefs.waveH = wrap.clientHeight; saveUiPrefs(); });
    waveCanvas.addEventListener('wheel', e => {
      e.preventDefault();
      zoom(e.deltaY > 0 ? 1.25 : 1 / 1.25);
    }, { passive: false });

    const resizeCanvas = () => {
      if (!waveCanvas) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(wrap.clientWidth * dpr));
      const h = Math.max(1, Math.round(wrap.clientHeight * dpr));
      if (waveCanvas.width !== w) waveCanvas.width = w;
      if (waveCanvas.height !== h) waveCanvas.height = h;
      waveKick();
    };
    if (window.ResizeObserver) {
      let first = true;
      waveRO = new ResizeObserver(() => {
        resizeCanvas();
        if (first) { first = false; return; }
        if (wrap.clientHeight > 30) { uiPrefs.waveH = wrap.clientHeight; saveUiPrefs(); }
      });
      waveRO.observe(wrap);
    }
    resizeCanvas();

    ['play', 'pause', 'seeked', 'ratechange'].forEach(ev => video.addEventListener(ev, onWaveVideoEvt, { passive: true }));
    tryHookAudio();
    waveKick();
  }

  function updateWaveAB() {
    if (!panel) return;
    const info = panel.querySelector('#wave-ab-info');
    if (!info) return;
    const a = loopStart !== null ? fmtAxis(loopStart, 0.5) : '—';
    const b = loopEnd !== null ? fmtAxis(loopEnd, 0.5) : '—';
    const len = loopStart !== null && loopEnd !== null ? ` · ${(loopEnd - loopStart).toFixed(1)}s` : '';
    info.textContent = `A ${a}  B ${b}${len}`;
    const lp = panel.querySelector('#wave-loop');
    if (lp) {
      lp.disabled = loopStart === null || loopEnd === null;
      lp.classList.toggle('active', isLooping);
    }
  }

  function waveCleanup() {
    if (waveScan) stopWaveScan(true, false);
    if (waveRaf) cancelAnimationFrame(waveRaf);
    waveRaf = null;
    if (video) ['play', 'pause', 'seeked', 'ratechange'].forEach(ev => video.removeEventListener(ev, onWaveVideoEvt));
    if (waveRO) waveRO.disconnect();
    if (chromeRO) chromeRO.disconnect();
    waveRO = chromeRO = null;
    waveCanvas = null;
    waveAudio = null; // graph <video> → analyser → loa vẫn giữ nguyên để không mất tiếng
  }

  // ── Copy script (không timestamp) / bảng Script + IPA ───────────────────
  // Phạm vi: nếu đã đặt BẮT ĐẦU + KẾT THÚC thì chỉ copy các đoạn trong
  // khoảng loop; nếu chưa thì copy toàn bộ transcript.
  // IPA tra qua STIpa chung (ipa.js — nạp cùng content script qua manifest), không nhân bản code.

  const escHTML = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const tsvCell = s => (/[\t\n"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);

  async function writeClipboard(text, html) {
    try {
      if (html && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        })]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      return true;
    } catch {
      try {                                                   // fallback cũ
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch { return false; }
    }
  }

  let copyFlashTimer = null;
  function flashCopyBtn(btn, msg) {
    if (!btn) return;
    if (btn._orig === undefined) btn._orig = btn.textContent;
    btn.textContent = msg;
    clearTimeout(copyFlashTimer);
    copyFlashTimer = setTimeout(() => { if (btn) btn.textContent = btn._orig; btn._orig = undefined; }, 1800);
  }

  async function copyPlainScript(btn) {
    const { list } = copySegments();
    if (!list.length) return flashCopyBtn(btn, '⚠ Không có đoạn nào');
    const ok = await writeClipboard(list.map(s => s.text).join('\n'));
    flashCopyBtn(btn, ok ? `✓ Đã copy ${list.length} đoạn` : '⚠ Copy thất bại');
  }

  async function copyScriptIpaTable(btn) {
    const { list } = copySegments();
    if (!list.length) return flashCopyBtn(btn, '⚠ Không có đoạn nào');
    flashCopyBtn(btn, '⏳ Đang tạo IPA...');
    const dict = await STIpa.load('us');
    if (!dict) return flashCopyBtn(btn, '⚠ Không nạp được từ điển IPA');
    let total = 0, missing = 0;
    const rows = list.map(s => {
      const r = STIpa.forText(s.text, dict);
      total += r.total; missing += r.missing;
      return [s.text, r.ipa ? `/${r.ipa}/` : ''];
    });
    const tsv = rows.map(r => r.map(tsvCell).join('\t')).join('\n');
    const html = '<table border="1" cellspacing="0" cellpadding="4"><thead><tr><th>Script</th><th>IPA</th></tr></thead><tbody>' +
      rows.map(r => `<tr><td>${escHTML(r[0])}</td><td>${escHTML(r[1])}</td></tr>`).join('') + '</tbody></table>';
    const ok = await writeClipboard(tsv, html);
    flashCopyBtn(btn, ok ? `✓ Đã copy bảng ${list.length} đoạn${missing ? ` (${missing} từ thiếu IPA)` : ''}` : '⚠ Copy thất bại');
  }

  function updateCopyScope() {
    const el = panel && panel.querySelector('#st-copy-scope');
    if (!el) return;
    const { list, hasRange } = copySegments();
    const txt = hasRange ? `${list.length} đoạn trong khoảng loop` : `tất cả ${list.length} đoạn`;
    el.textContent = txt;
    const sum = panel.querySelector('#sum-copy');
    if (sum) sum.textContent = txt;
  }

  function renderShell() {
    panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.className = 'st-panel';
    document.body.appendChild(panel);

    setHTML(panel, `
      <div class="st-rz st-rz-n" data-rz="n"></div><div class="st-rz st-rz-s" data-rz="s"></div>
      <div class="st-rz st-rz-w" data-rz="w"></div><div class="st-rz st-rz-e" data-rz="e"></div>
      <div class="st-rz st-rz-nw" data-rz="nw"></div><div class="st-rz st-rz-ne" data-rz="ne"></div>
      <div class="st-rz st-rz-sw" data-rz="sw"></div><div class="st-rz st-rz-se" data-rz="se"></div>
      <div class="st-header" id="st-titlebar" title="Kéo để di chuyển · bấm đúp để thu gọn cả cửa sổ">
        <div class="st-brand">
          <svg width="14" height="14" viewBox="0 0 16 16"><polygon points="2,2 14,8 2,14" fill="#fff"/></svg>
          <span>ShadowTube</span>
        </div>
        <div class="st-winbtns">
          <button id="st-min" class="st-icon-btn st-min-btn" title="Thu gọn / mở cả cửa sổ">_</button>
          <button id="st-close" class="st-icon-btn" title="Đóng">✕</button>
        </div>
      </div>

      <div class="st-body">

        <section class="st-sec" data-sec="wave">
          <div class="st-sec-head"><span class="st-sec-title">Sóng âm</span><span id="st-wave-status" class="st-sec-sum"></span></div>
          <div class="st-sec-body">
            <div class="st-wave-bar">
              <button id="wave-zoom-out" class="st-wave-btn" title="Xem rộng hơn (thu nhỏ)">−</button>
              <span id="wave-win" class="st-wave-win">10s</span>
              <button id="wave-zoom-in" class="st-wave-btn" title="Xem chi tiết hơn (phóng to)">+</button>
              <button id="wave-fit" class="st-wave-btn" title="Tự khớp khung nhìn vào khoảng loop (hoặc câu đang phát)">⟷ Khớp loop/câu</button>
              <button id="wave-scan" class="st-wave-btn" title="Tua êm (tắt tiếng, x4) cả video để vẽ sóng âm đầy đủ, rồi quay lại vị trí cũ">⚡ Quét sóng</button>
              <span class="st-wave-win" title="Khuếch đại âm lượng (double-click để về 100%)">🔊</span>
              <input id="wave-boost" type="range" min="100" max="300" step="10" value="100" style="width:90px;vertical-align:middle">
              <span id="wave-boost-val" class="st-wave-win" style="cursor:pointer">100%</span>
            </div>
            <div class="st-wave-bar st-wave-ab">
              <button id="wave-set-a" class="st-wave-btn st-ab-a" title="Đặt điểm A (BẮT ĐẦU) = vị trí đang phát">A ◂ đặt</button>
              <button id="wave-set-b" class="st-wave-btn st-ab-b" title="Đặt điểm B (KẾT THÚC) = vị trí đang phát">đặt ▸ B</button>
              <button id="wave-loop" class="st-wave-btn st-ab-loop" title="Bật / tắt loop A–B">⟳ Loop A–B</button>
              <button id="wave-clear" class="st-wave-btn" title="Xoá A–B">✕</button>
              <span id="wave-ab-info" class="st-wave-abinfo"></span>
            </div>
            <div id="st-wave-wrap" class="st-wave-wrap">
              <canvas id="st-wave"></canvas>
            </div>
            <div id="st-wave-grip" class="st-grip" title="Kéo để đổi chiều cao sóng âm"></div>
            <div class="st-wave-hint"><b>Kéo trên sóng</b>: chọn vùng loop · <b>Kéo cờ A/B</b>: chỉnh điểm · Click: tua · Shift+click: A · Ctrl+click: B · Alt: không bắt dính câu · Lăn chuột: thu/phóng</div>
          </div>
        </section>

        <section class="st-sec" data-sec="loop">
          <div class="st-sec-head"><span class="st-sec-title">Loop &amp; tốc độ</span><span id="sum-loop" class="st-sec-sum"></span></div>
          <div class="st-sec-body">
            <div class="st-row st-marks">
              <div class="st-mark-group">
                <div class="st-mark-top">
                  <button id="btn-batdau" class="st-mark-btn st-mark-start"></button>
                  <div class="st-nudge-group">
                    <button class="st-nudge-btn" data-target="start" data-dir="-1" title="Lùi start">−</button>
                    <button class="st-nudge-btn" data-target="start" data-dir="+1" title="Tiến start">+</button>
                  </div>
                  <button class="st-audition-btn" data-target="start" title="🔊 Nghe thử 0.5s tại mốc BẮT ĐẦU">🔊</button>
                </div>
                <div id="hint-start" class="st-mark-hint"></div>
              </div>
              <div class="st-step-group">
                <label class="st-step-label">±<input id="st-step" type="number" min="0.1" max="2" step="0.1" value="0.5">s</label>
              </div>
              <div class="st-mark-group">
                <div class="st-mark-top">
                  <button id="btn-ketthuc" class="st-mark-btn st-mark-end"></button>
                  <div class="st-nudge-group">
                    <button class="st-nudge-btn" data-target="end" data-dir="-1" title="Lùi end">−</button>
                    <button class="st-nudge-btn" data-target="end" data-dir="+1" title="Tiến end">+</button>
                  </div>
                  <button class="st-audition-btn" data-target="end" title="🔊 Nghe thử 0.5s tại mốc KẾT THÚC">🔊</button>
                </div>
                <div id="hint-end" class="st-mark-hint"></div>
              </div>
            </div>

            <div id="st-nudge-preview" class="st-row st-nudge-preview"></div>

            <div class="st-row st-loopspeed">
              <button id="btn-loop" class="st-loop-btn">⟳ LOOP</button>
              <button id="btn-ext-loop" class="st-ext-loop-btn" title="Gửi điểm loop sang panel loop của extension khác (nếu có) thay vì tự loop">🔗 Loop ngoài</button>
              <div class="st-speed-group">
                ${[['×0.5', 0.5], ['×.75', 0.75], ['×1', 1], ['×1.25', 1.25], ['×1.5', 1.5]]
                  .map(([l, v]) => `<button class="st-speed-btn" data-v="${v}">${l}</button>`).join('')}
              </div>
            </div>
          </div>
        </section>

        <section class="st-sec st-sec-grow" data-sec="script">
          <div class="st-sec-head"><span class="st-sec-title">Script</span><span id="st-count" class="st-sec-sum"></span></div>
          <div class="st-sec-body">
            <div class="st-hint-line"><span>Bôi đen 1 từ → tra /IPA/ · loại từ · nghĩa · chuột phải → menu (loop, merge, split, dịch, tra từ)</span><button id="btn-autoscroll" class="st-copy-btn"></button><button id="btn-seg-ipa" class="st-copy-btn" title="Hiện / ẩn IPA (US) dưới mỗi đoạn script — tra offline từ ipa-en.json">🔤 IPA</button></div>
            <div id="st-list" class="st-list"></div>
            <div id="st-list-grip" class="st-grip" title="Kéo để đổi chiều cao danh sách script · bấm đúp để tự co giãn"></div>
          </div>
        </section>

        <section class="st-sec" data-sec="trans">
          <div class="st-sec-head"><span class="st-sec-title">Dịch</span><span id="sum-trans" class="st-sec-sum"></span></div>
          <div class="st-sec-body">
            <div class="st-row st-translate-bar">
              <span class="st-globe">🌐</span>
              <select id="sel-lang" class="st-lang-select">
                ${LANGS.map(l => `<option value="${l.code}">${l.label}</option>`).join('')}
              </select>
              <button id="btn-trans-toggle" class="st-trans-toggle">Hiện dịch</button>
              <button id="btn-trans-all" class="st-trans-all" title="Dịch toàn bộ transcript">⬇ Tất cả</button>
            </div>
          </div>
        </section>

        <section class="st-sec" data-sec="copy">
          <div class="st-sec-head"><span class="st-sec-title">Sao chép</span><span id="sum-copy" class="st-sec-sum"></span></div>
          <div class="st-sec-body">
            <div class="st-row st-copy-row">
              <button id="btn-copy-plain" class="st-copy-btn" title="Copy thuần: mỗi đoạn một dòng, không timestamp">📋 Copy script</button>
              <button id="btn-copy-table" class="st-copy-btn" title="Copy dạng bảng 2 cột: Script | IPA (dán thẳng vào Excel / Google Sheets / Word)">📋 Bảng + IPA</button>
              <span id="st-copy-scope" class="st-copy-scope" title="Đặt BẮT ĐẦU + KẾT THÚC để chỉ copy một khoảng"></span>
            </div>
          </div>
        </section>

      </div>
    `);

    listEl = panel.querySelector('#st-list');

    panel.querySelector('#st-close').onclick = destroy;

    panel.querySelectorAll('.st-audition-btn').forEach(btn => {
      btn.onclick = () => {
        const target = btn.dataset.target;
        const t = target === 'start' ? loopStart : loopEnd;
        if (t === null) return; // chưa đặt mốc thì không có gì để nghe
        auditionAt(t, target === 'start');
      };
    });

    // Nudge start/end time by custom step
    panel.querySelectorAll('.st-nudge-btn').forEach(btn => {
      btn.onclick = () => {
        const target = btn.dataset.target;
        const dir = parseFloat(btn.dataset.dir);
        const delta = nudgeStep * dir;
        if (target === 'start' && loopStart !== null) {
          loopStart = Math.max(0, loopStart + delta);
          if (loopEnd !== null && loopEnd <= loopStart) loopEnd = null;
          if (isLooping) startLoop();
          flashSegmentAt(loopStart, 'start');
          auditionAt(loopStart, true); // phát thử 0.5s từ mốc mới
        } else if (target === 'end' && loopEnd !== null) {
          loopEnd = Math.max(0, loopEnd + delta);
          if (loopStart !== null && loopStart >= loopEnd) loopStart = null;
          if (isLooping) startLoop();
          flashSegmentAt(loopEnd, 'end');
          auditionAt(loopEnd, false); // phát thử 0.5s cuối trước mốc mới
        }
        updateControls();
        updateBoundaryHighlighting();
      };
    });
    const stepInput = panel.querySelector('#st-step');
    if (stepInput) {
      stepInput.onchange = e => {
        let v = parseFloat(e.target.value);
        if (isNaN(v)) v = 0.5;
        v = Math.max(0.1, Math.min(2, Math.round(v * 10) / 10));
        nudgeStep = v;
        e.target.value = v;
      };
    }

    panel.querySelector('#btn-batdau').onclick = () => {
      const i = findSegmentIndex(video.currentTime);
      loopStart = i >= 0 ? segments[i].start : video.currentTime;
      if (loopEnd !== null && loopEnd <= loopStart) loopEnd = null;
      if (isLooping) startLoop();
      updateControls();
      updateBoundaryHighlighting();
    };
    panel.querySelector('#btn-ketthuc').onclick = () => {
      const i = findSegmentIndex(video.currentTime);
      loopEnd = i >= 0 ? segments[i].end : video.currentTime;
      if (loopStart !== null && loopStart >= loopEnd) loopStart = null;
      if (isLooping) startLoop();
      updateControls();
      updateBoundaryHighlighting();
    };
    panel.querySelector('#btn-loop').onclick = toggleLoop;
    panel.querySelector('#btn-ext-loop').onclick = toggleExternalLoopMode;
    panel.querySelectorAll('.st-speed-btn').forEach(b => {
      b.onclick = () => {
        speed = parseFloat(b.dataset.v);
        video.playbackRate = speed;
        savePrefs();
        updateControls();
      };
    });
    panel.querySelector('#sel-lang').onchange = e => {
      translateLang = e.target.value;
      translateCache = {};
      savePrefs();
      if (showTranslations) translateAll();
    };
    panel.querySelector('#btn-trans-toggle').onclick = () => {
      showTranslations = !showTranslations;
      if (showTranslations) translateAll();
      else { hideAllTranslationRows(); updateControls(); }
    };
    panel.querySelector('#btn-copy-plain').onclick = e => copyPlainScript(e.currentTarget);
    panel.querySelector('#btn-copy-table').onclick = e => copyScriptIpaTable(e.currentTarget);
    panel.querySelector('#btn-trans-all').onclick = () => {
      showTranslations = true;
      translateAll();
    };

    const scrollBtn = panel.querySelector('#btn-autoscroll');
    const paintScrollBtn = () => {
      scrollBtn.textContent = uiPrefs.autoScroll ? '↕ Tự cuộn: BẬT' : '↕ Tự cuộn: TẮT';
      scrollBtn.title = 'Bật / tắt tự cuộn script theo video';
      scrollBtn.classList.toggle('active', !!uiPrefs.autoScroll);
    };
    paintScrollBtn();
    scrollBtn.onclick = () => {
      uiPrefs.autoScroll = !uiPrefs.autoScroll;
      paintScrollBtn();
      saveUiPrefs();
      if (uiPrefs.autoScroll) scrollListTo(segEls[currentActiveIndex]);
    };

    panel.querySelector('#btn-seg-ipa').onclick = async (ev) => {
      showIpa = !showIpa;
      ev.currentTarget.classList.toggle('active', showIpa);
      ev.currentTarget.title = showIpa ? 'Ẩn IPA dưới mỗi đoạn' : 'Hiện /IPA (US)/ dưới mỗi đoạn script';
      if (showIpa) await applySegmentIpa();
      else segEls.forEach(el => el && el.querySelector('.seg-ipa')?.remove());
    };

    // Scroll cooldown — pauses auto-scroll while the user is scrolling by hand.
    listEl.addEventListener('scroll', () => {
      userScrolling = true;
      clearTimeout(userScrollTimer);
      userScrollTimer = setTimeout(() => { userScrolling = false; }, 3000);
    }, { passive: true });

    // Event delegation: ONE listener per event type instead of N per row.
    // #st-list itself is never recreated, only its innerHTML changes, so
    // these stay attached across every renderList() call.
    listEl.addEventListener('click', handleListClick);
    listEl.addEventListener('mouseup', handleListMouseUp);
    listEl.addEventListener('contextmenu', handleListContextMenu);

    initSections();
    initWindowChrome();
    initWaveform();
    initScriptResize();

    updateControls();
  }

  function handleListClick(e) {
    const transBtn = e.target.closest('.btn-trans-one');
    if (!transBtn) return;
    e.stopPropagation();
    const idx = parseInt(transBtn.dataset.i, 10);
    const transEl = transEls[idx];
    if (transEl) { transEl.classList.add('st-show'); transEl.textContent = '⏳ Đang dịch...'; }
    translateSegment(idx).then(result => {
      if (transEl) { transEl.textContent = result; transEl.classList.add('st-translated'); }
    });
  }

  function handleListMouseUp(e) {
    const row = e.target.closest('.st-seg');
    if (!row) return;
    const idx = parseInt(row.dataset.i, 10);
    const sel = window.getSelection();
    const selectedText = sel?.toString().trim();
    if (selectedText && selectedText.length > 1) {
      e.preventDefault(); e.stopPropagation();
      // 1 từ duy nhất → hộp tra từ (IPA + loại từ + nghĩa); nhiều từ → menu
      if (/^\S{1,45}$/.test(selectedText)) {
        showWordLookup(selectedText, e.clientX, e.clientY);
        return;
      }
      showCtxMenu(e.clientX, e.clientY, idx, selectedText);
      return;
    }
    if (e.button === 0 && !e.target.closest('.btn-trans-one')) {
      video.currentTime = segments[idx].start;
      video.play();
      loopStart = segments[idx].start;
      if (isLooping) {
        // Đang loop → chuyển loop sang nguyên đoạn vừa bấm (không giữ mốc kết thúc cũ,
        // nếu không sẽ loop một khoảng rất nhỏ giữa đầu đoạn mới và cuối đoạn cũ).
        loopEnd = segments[idx].end;
        startLoop();
      } else if (loopEnd !== null && loopEnd <= loopStart + 0.3) loopEnd = null;
      updateControls();
      updateBoundaryHighlighting();
    }
  }

  function handleListContextMenu(e) {
    const row = e.target.closest('.st-seg');
    if (!row) return;
    e.preventDefault();
    const idx = parseInt(row.dataset.i, 10);
    const sel = window.getSelection()?.toString().trim() || '';
    showCtxMenu(e.clientX, e.clientY, idx, sel);
  }

  // Wraps each word in its own span so checkActiveWord() can highlight the
  // one currently being spoken, instead of lighting up the whole row.
  function wordSpansHTML(text) {
    const words = text.match(/\S+/g) || [];
    return words.map((w, i) => `<span class="w" data-w="${i}">${w}</span>`).join(' ');
  }

  // ── List rendering — only called when `segments` actually changes shape ──
  function renderList() {
    setHTML(listEl, segments.map((seg, i) => `
      <div class="st-seg" data-i="${i}">
        <div class="st-seg-row">
          <span class="seg-meta"><span class="seg-ts">${s2t(seg.start)}</span><span class="seg-tag"></span></span>
          <span class="seg-txt">${wordSpansHTML(seg.text)}</span>
          <button class="btn-trans-one" data-i="${i}" title="Dịch đoạn này">🌐</button>
        </div>
        <div class="seg-trans"></div>
      </div>
    `).join(''));

    segEls = [...listEl.querySelectorAll('.st-seg')];
    transEls = segEls.map(el => el.querySelector('.seg-trans'));
    currentActiveIndex = -1;
    currentActiveWordEl = null;
    waveKick();
    updateBoundaryHighlighting();
    updateCount();

    if (showTranslations) revealAllTranslationRows();
    // Re-apply any translations already cached for the current language
    // (e.g. after a merge/split, so existing translations aren't lost).
    segments.forEach((seg, i) => {
      const cacheKey = `${translateLang}::${seg.text}`;
      if (translateCache[cacheKey] && transEls[i]) {
        transEls[i].textContent = translateCache[cacheKey];
        transEls[i].classList.add('st-translated');
      }
    });
 

    if (showIpa) applySegmentIpa();
  }

  function updateCount() {
    if (!panel) return; // panel may have been closed while an async op (translate-all, caption sync) was still running
    const countEl = panel.querySelector('#st-count');
    if (!countEl) return;
    let extra = '';
    if (preciseSyncActive) extra = ` · ⚡ ${wordSyncSegCount}/${segments.length} khớp từng từ`;
    countEl.textContent = `✓ ${segments.length} đoạn${extra}`;
    updateCopyScope();
    countEl.title = preciseSyncActive
      ? `${wordSyncSegCount}/${segments.length} đoạn có mốc thời gian từng từ khớp chính xác với caption gốc; các đoạn còn lại dùng ước lượng tốc độ đọc đều.`
      : '';
  }

  // Cheap, class-only update for loop markers — O(n) but only runs on
  // explicit user actions (mark start/end, click a row, loop a segment),
  // never on a timer.
  function updateBoundaryHighlighting() {
    segEls.forEach((el, i) => {
      el.classList.toggle('st-in-range', inRange(i));
      el.classList.toggle('st-boundary-start', loopStart !== null && Math.abs(segments[i].start - loopStart) < 0.1);
      el.classList.toggle('st-boundary-end', loopEnd !== null && Math.abs(segments[i].end - loopEnd) < 0.2);
    });
  }

  // Updates only the small, fixed set of control elements — never touches
  // the (potentially huge) segment list.
  function updateControls() {
    if (!panel) return; // same race as updateCount() above — see comment there
    updateCopyScope();
    const batdau = panel.querySelector('#btn-batdau');
    batdau.textContent = `Bắt đầu${loopStart !== null ? ' ' + s2t(loopStart) : ''}`;
    batdau.classList.toggle('active', loopStart !== null);

    const ketthuc = panel.querySelector('#btn-ketthuc');
    ketthuc.textContent = `Kết thúc${loopEnd !== null ? ' ' + s2t(loopEnd) : ''}`;
    ketthuc.classList.toggle('active', loopEnd !== null);

    // Which segment BẮT ĐẦU/KẾT THÚC currently falls in/near — the thing a
    // user actually needs after nudging, since the raw seconds value alone
    // doesn't say "that's now back in the previous line".
    const hintStart = panel.querySelector('#hint-start');
    if (hintStart) {
      const h = loopStart !== null ? segmentHint(loopStart) : { short: '', title: '' };
      hintStart.textContent = h.short;
      hintStart.title = h.title;
    }
    const hintEnd = panel.querySelector('#hint-end');
    if (hintEnd) {
      const h = loopEnd !== null ? segmentHint(loopEnd) : { short: '', title: '' };
      hintEnd.textContent = h.short;
      hintEnd.title = h.title;
    }

    panel.querySelector('#btn-loop').classList.toggle('active', isLooping);
    panel.querySelector('#btn-ext-loop').classList.toggle('active', externalLoopMode);

    panel.querySelectorAll('.st-speed-btn').forEach(b => {
      b.classList.toggle('active', parseFloat(b.dataset.v) === speed);
    });

    panel.querySelector('#sel-lang').value = translateLang;

    const transToggle = panel.querySelector('#btn-trans-toggle');
    transToggle.textContent = showTranslations ? '✓ Ẩn dịch' : 'Hiện dịch';
    transToggle.classList.toggle('active', showTranslations);

    const transAll = panel.querySelector('#btn-trans-all');
    transAll.textContent = translatingAll ? '⏳' : '⬇ Tất cả';
    transAll.classList.toggle('loading', translatingAll);

    updateNudgePreview();
    updateWaveAB();

    // Tóm tắt hiện ngay trên thanh tiêu đề của panel đang thu gọn
    const sumLoop = panel.querySelector('#sum-loop');
    if (sumLoop) {
      const range = (loopStart !== null || loopEnd !== null)
        ? `${loopStart !== null ? s2t(loopStart) : '?'} → ${loopEnd !== null ? s2t(loopEnd) : '?'}`
        : 'chưa đặt mốc';
      sumLoop.textContent = `${range} · ×${speed}${isLooping ? ' · ⟳' : ''}`;
    }
    const sumTrans = panel.querySelector('#sum-trans');
    if (sumTrans) sumTrans.textContent = `${translateLang.toUpperCase()} · ${showTranslations ? 'đang hiện' : 'tắt'}`;
    waveKick();
  }

  // ── "Which segment is playing" — driven by video events, not a timer ────
  function checkActiveSegment() {
    const cur = findSegmentIndex(video.currentTime);
    if (cur !== currentActiveIndex) {
      if (currentActiveIndex >= 0 && segEls[currentActiveIndex]) {
        segEls[currentActiveIndex].classList.remove('st-active');
      }
      if (cur >= 0 && segEls[cur]) {
        segEls[cur].classList.add('st-active');
        if (uiPrefs.autoScroll && !userScrolling) {
          scrollListTo(segEls[cur]);
        }
      }
      currentActiveIndex = cur;
    }
    if (cur >= 0) checkActiveWord(cur);
    else if (currentActiveWordEl) { currentActiveWordEl.classList.remove('w-active'); currentActiveWordEl = null; }
  }

  // Runs every tick (not just on segment change) since the active *word*
  // keeps advancing within the same row while it's playing.
  function checkActiveWord(idx) {
    const seg = segments[idx];
    if (!seg) return;
    const wIdx = wordIndexFor(seg, video.currentTime);
    const rowEl = segEls[idx];
    const wordEl = wIdx >= 0 && rowEl ? rowEl.querySelector(`.seg-txt .w[data-w="${wIdx}"]`) : null;
    if (wordEl === currentActiveWordEl) return;
    if (currentActiveWordEl) currentActiveWordEl.classList.remove('w-active');
    if (wordEl) wordEl.classList.add('w-active');
    currentActiveWordEl = wordEl;
  }
  function onVideoTimeUpdate() {
    const now = performance.now();
    if (now - lastHighlightCheck < 150) return; // light throttle, safety net
    lastHighlightCheck = now;
    checkActiveSegment();
  }
  function onVideoSeeked() { checkActiveSegment(); }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  function destroy() {
    stopLoop();
    waveCleanup();
    if (video) {
      video.removeEventListener('timeupdate', onVideoTimeUpdate);
      video.removeEventListener('seeked', onVideoSeeked);
    }
    clearTimeout(userScrollTimer);
    clearTimeout(nudgeFlashTimer);
    clearTimeout(auditionTimer);
    auditioning = false;
    nudgeFlashEl = null;
    document.getElementById('st-ctx-menu')?.remove();
    document.getElementById('st-translate-box')?.remove();
    document.getElementById('st-split-picker')?.remove();
    removeWordBox();
    try { if (wbAudio) wbAudio.pause(); } catch {}
    panel?.remove();
    panel = null; listEl = null; segEls = []; transEls = [];
    currentActiveWordEl = null;
    preciseSyncActive = false;
    cachedCaptionCues = null; // must not leak into the next video — see init()/refineTimingFromCaptions()
    wordSyncSegCount = 0;
  }

  async function init() {
    console.log('[ShadowTube] init() bắt đầu');
    video = document.querySelector('video');
    if (!video) { alert('Không tìm thấy video!'); return; }

    await loadPrefs();

    if (!loadSegments()) {
      await openTranscript();
      let ok = await waitForSegments(10000, 300);
      if (!ok) {
        await openTranscript();
        ok = await waitForSegments(5000, 300);
        if (!ok) {
          alert('⚠️ Không tìm thấy transcript sau 15s.\nHãy mở transcript thủ công rồi bật lại ShadowTube.');
          return;
        }
      }
    }

    renderShell();
    renderList();

    video.playbackRate = speed;
    video.addEventListener('timeupdate', onVideoTimeUpdate, { passive: true });
    video.addEventListener('seeked', onVideoSeeked, { passive: true });
    refineTimingFromCaptions(); // async, best-effort — never blocks the UI

    console.log(`✅ ShadowTube ready — ${segments.length} đoạn`);
  }

  function toggleShadowTube() {
    if (document.getElementById(PANEL_ID)) destroy();
    else init();
  }

  // YouTube is a single-page app: clicking a suggested video, etc. swaps the
  // video without a full page reload, so this content script keeps running
  // with the OLD video's segments/state — the panel would silently show a
  // stale transcript until manually toggled off/on. `yt-navigate-finish` is
  // the custom event YouTube's own router dispatches once a client-side
  // navigation completes, so we use it to reload automatically instead.
  // Debounced because YouTube can fire it more than once per navigation;
  // only acts if the panel is actually open right now.
  let navDebounce = null;
  document.addEventListener('yt-navigate-finish', () => {
    clearTimeout(navDebounce);
    navDebounce = setTimeout(() => {
      if (document.getElementById(PANEL_ID)) {
        console.log('[ShadowTube] phát hiện chuyển video (SPA) — nạp lại transcript...');
        destroy();
        init();
      }
    }, 500);
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'TOGGLE_SHADOWTUBE') toggleShadowTube();
  });
})();