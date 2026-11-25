module.exports = { mode: "realshot", async run({ win, fs, path, out }) {
  await win.webContents.executeJavaScript(`localStorage.setItem('lynn.mode','light'); location.reload();`);
  await new Promise((r) => setTimeout(r, 2600));
  for (let i = 0; i < 8; i++) {
    const more = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.feed-history:not(.feed-history-cap)'); if (b) { b.click(); return true; } return false; })()`);
    if (!more) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  win.show();
  await new Promise((r) => setTimeout(r, 400));
  const target = process.env.LYNN_SCROLL_TARGET || "top";
  const pos = await win.webContents.executeJavaScript(`(() => {
    window.dispatchEvent(new Event('lynn:feed-pause-follow'));
    const n = document.querySelector('[data-feed-scroll]');
    const tgt = ${JSON.stringify(target)};
    if (!n) return { err: "no scroll" };
    if (tgt === "top") { n.scrollTop = 0; }
    else if (tgt === "bottom") { n.scrollTop = n.scrollHeight; }
    else {
      const t = [...document.querySelectorAll('.feed-item')].find((x) => (x.textContent || '').includes(tgt));
      if (t) n.scrollTop = n.scrollTop + (t.getBoundingClientRect().top - 150);
    }
    window.dispatchEvent(new Event('lynn:feed-pause-follow'));
    return { top: Math.round(n.scrollTop), h: Math.round(n.scrollHeight) };
  })()`);
  console.log('POS', JSON.stringify(pos));
  await new Promise((r) => setTimeout(r, 800));
}};