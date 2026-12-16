// extract-article.js — trích nội dung bài báo từ trang hiện tại.
// Chuyển từ bookmarklet "script từ báo" (giữ nguyên thuật toán chọn vùng nội dung).
// Hàm này được chèn vào trang bằng chrome.scripting.executeScript({ func }) nên
// PHẢI tự chứa — không được tham chiếu biến bên ngoài.
function extractArticle() {
  const D = document,
    Q = (s, r = D) => r.querySelector(s),
    QA = (s, r = D) => [...r.querySelectorAll(s)],
    C = s => (s || '').replace(/[\u00A0\u2007\u202F]/g, ' ').replace(/[ \t\r\n]+/g, ' ').trim(),
    M = n => {
      const e = Q('meta[property="' + n + '"],meta[name="' + n + '"],meta[itemprop="' + n + '"]');
      return e ? C(e.content) : '';
    };
  const BAD = /caption|credit|related|share|social|comment|promo|sponsor|banner|widget|newsletter|subscribe|recommend|read-?more|breadcrumb|taboola|outbrain|(^|[\s_-])(ads?|advert\w*|tags?)([\s_-]|$)/i,
    SKIP = 'script,style,noscript,iframe,nav,aside,footer,header,form,figure,figcaption,table,button,select,svg';
  const bad = (el, root) => {
    for (let e = el; e && e !== root; e = e.parentElement) {
      if (e.matches(SKIP) || BAD.test((e.getAttribute('class') || '') + ' ' + (e.id || ''))) return true;
    }
    return false;
  };

  let root = null;
  for (const s of ['[itemprop=articleBody]', '.fck_detail', '.article-body', '.article__body', '.entry-content',
    '.post-content', '.story-body', '.detail-content', '.content-detail', 'article']) {
    const e = Q(s);
    if (e && QA('p', e).length >= 2 && C(e.textContent).length > 300) { root = e; break; }
  }
  if (!root) {
    const m = new Map();
    QA('p').forEach(p => {
      const L = C(p.textContent).length;
      if (L < 50 || bad(p, D.body)) return;
      [p.parentElement, p.parentElement.parentElement].forEach((e, i) => e && m.set(e, (m.get(e) || 0) + L / (i + 1)));
    });
    let b = 0;
    m.forEach((v, e) => { if (v > b) { b = v; root = e; } });
  }
  root = root || D.body;

  const seen = new Set();
  const body = QA('p,h2,h3,h4,blockquote,li', root)
    .filter(e => !e.querySelector('p,h2,h3,h4,blockquote,li') && !bad(e, root))
    .map(e => {
      const t = C(e.textContent), n = e.tagName;
      if (n === 'LI') return t.length > 60 ? '- ' + t : '';
      if (n[0] === 'H') return t.length > 2 ? t : '';
      const s = Q('strong,b', e);
      if (t.length >= 25 || (s && t.length < 100 && C(s.textContent) === t)) return t;
      return '';
    })
    .filter(t => t && !seen.has(t) && seen.add(t))
    .join('\n\n');

  const h1 = Q('h1'), title = C(h1 && h1.textContent) || M('og:title') || D.title;
  const by = M('author') || M('article:author');
  const tm = Q('time');
  const dt = M('article:published_time') || M('datePublished') || (tm ? tm.getAttribute('datetime') || C(tm.textContent) : '');
  const ds = M('og:description') || M('description');
  // head giữ nguyên định dạng cũ (tiêu đề / byline / giới thiệu, mỗi phần một dòng) cho "Copy tất cả"
  const head = [title, [by && 'By ' + by, dt].filter(Boolean).join(' | '), ds].filter(Boolean).join('\n');
  // byline và desc tách riêng để reader.js hiển thị thành 3 phần và TTS có thể đọc tiêu đề + giới thiệu
  return { title, byline: by, date: dt, desc: ds, head, body, source: location.href };
}