(async () => {
  const status = document.getElementById('status');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isYT = !!(tab && tab.url && /^https:\/\/www\.youtube\.com\/watch/.test(tab.url));
  const yt = document.getElementById('t-youtube');
  if (tab && tab.url && !isYT) {
    yt.disabled = true;
    yt.title = 'Chỉ dùng được trên trang video YouTube (youtube.com/watch)';
  }
  document.querySelectorAll('.tool').forEach(btn => {
    btn.addEventListener('click', async () => {
      status.textContent = '';
      const r = await chrome.runtime.sendMessage({
        type: 'RUN_TOOL', tool: btn.dataset.tool,
        tab: tab ? { id: tab.id, url: tab.url, index: tab.index } : null,
      });
      if (r && r.ok) window.close();
      else status.textContent = '⚠ ' + ((r && r.error) || 'Có lỗi xảy ra.');
    });
  });
})();
