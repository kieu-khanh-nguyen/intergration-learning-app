(async () => {
  const key = new URLSearchParams(location.search).get('k');
  const $ = id => document.getElementById(id);
  const msg = t => { $('msg').textContent = t; clearTimeout(msg._t); msg._t = setTimeout(() => ($('msg').textContent = ''), 2500); };
  window.__stMsg = msg;

  let data = null;
  try { data = (await chrome.storage.local.get(key))[key]; if (data) chrome.storage.local.remove(key); } catch {}
  if (!data) { $('art-title').textContent = 'Không có dữ liệu — hãy chạy lại tool "Script từ báo" trên trang bài viết.'; return; }

  document.title = data.title || document.title;
  // ── 3 phần riêng: tiêu đề / byline (KHÔNG đọc) / giới thiệu ──
  $('art-title').textContent = data.title || '';
  $('art-byline').textContent = [data.byline && 'By ' + data.byline, data.date].filter(Boolean).join(' | ');
  $('art-desc').textContent = data.desc || '';
  const bodyBox = $('body');
  data.body.split(/\n{2,}/).map(s => s.trim()).filter(Boolean).forEach(p => {
    const d = document.createElement('div');
    d.className = 'pp';
    d.contentEditable = 'plaintext-only';
    d.spellcheck = false;
    d.textContent = p;
    bodyBox.appendChild(d);
  });
  $('src').textContent = 'Nguồn: ' + data.source;

  // ── API dùng chung cho tts.js / para.js ──
  const clean = el => (el.innerText || '').replace(/\r/g, '').trim();
  const titleText = () => clean($('art-title'));
  const descText = () => clean($('art-desc'));
  const paragraphs = () => [...bodyBox.querySelectorAll('.pp')].map(clean).filter(Boolean);
  const bylineText = () => $('art-byline').textContent.trim();
  const headText = () => [titleText(), bylineText(), descText()].filter(Boolean).join('\n');
  window.STReader = { titleText, descText, paragraphs, bylineText, bodyText: () => paragraphs().join('\n\n'), headText };

  // ── Tra nhanh (lookup.js được nạp trực tiếp, tự bật) ──
  const lk = window.__shadowTubeLookup;
  const lkBtn = $('b-lookup');
  if (lk && lkBtn) {
    const paint = on => { lkBtn.classList.toggle('on', on); lkBtn.textContent = '🔎 Tra nhanh' + (on ? ': BẬT' : ': TẮT'); };
    paint(lk.isOn());
    lk.onChange(paint);
    lkBtn.onclick = () => lk.toggle();
  } else if (lkBtn) lkBtn.style.display = 'none';

  // ── Menu "Sao chép" ──
  const menu = $('copymenu');
  $('b-copy').onclick = e => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('click', () => { menu.hidden = true; });
  menu.addEventListener('click', e => e.stopPropagation());

  async function write(text, html) {
    try {
      if (html && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        })]);
      } else await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return ok;
    }
  }

  $('b-all').onclick = async () => {
    menu.hidden = true;
    msg((await write(headText() + '\n\n' + paragraphs().join('\n\n') + '\n\nSource: ' + data.source)) ? '✓ Đã copy toàn bộ' : '⚠ Copy thất bại');
  };
  $('b-body').onclick = async () => {
    menu.hidden = true;
    msg((await write(paragraphs().join('\n\n'))) ? '✓ Đã copy nội dung' : '⚠ Copy thất bại');
  };
  async function copyTable(variant) {
    menu.hidden = true;
    msg('⏳ Đang tạo IPA...');
    const dict = await STIpa.load(variant);
    if (!dict) return msg('⚠ Không nạp được từ điển IPA');
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cell = s => (/[\t\n"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    let missing = 0;
    const rows = paragraphs().map(p => {
      const r = STIpa.forText(p, dict);
      missing += r.missing;
      return [p, r.ipa ? `/${r.ipa}/` : ''];
    });
    const tsv = rows.map(r => r.map(cell).join('\t')).join('\n');
    const html = '<table border="1" cellspacing="0" cellpadding="4"><thead><tr><th>Script</th><th>IPA (' + variant.toUpperCase() + ')</th></tr></thead><tbody>' +
      rows.map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('') + '</tbody></table>';
    const ok = await write(tsv, html);
    msg(ok ? `✓ Đã copy bảng ${rows.length} đoạn${missing ? ` (${missing} từ thiếu IPA)` : ''}` : '⚠ Copy thất bại');
  }
  $('b-table').onclick = () => copyTable('us');
  $('b-table-uk').onclick = () => copyTable('uk');
})();