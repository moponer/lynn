// 走查模式：jobs
// 由 preview-shot.cjs 的注册表按 process.argv[3] 调用；ctx 提供 win 与 node 侧模块。
module.exports = {
  mode: "jobs",
  async run({ win, app, fs, path, writeJson, out, W, H }) {
    const ok = await win.webContents.executeJavaScript(
      `(() => { const b=[...document.querySelectorAll('.rail-seg-item')][1]; if (b) b.click(); return !!b; })()`,
    );
    await new Promise((r) => setTimeout(r, 600));
    if (process.env.LYNN_PREVIEW_FOCUS_SEARCH) {
      const info = await win.webContents.executeJavaScript(
        `(() => {
          const input = document.querySelector('.search input');
          if (input) input.focus();
          const shell = document.querySelector('.search');
          const cs = shell ? getComputedStyle(shell) : null;
          return { focused: document.activeElement === input, shadow: cs?.boxShadow ?? null };
        })()`,
      );
      console.log("SEARCH_FOCUS", JSON.stringify(info));
      await new Promise((r) => setTimeout(r, 200));
    }
    console.log("JOBS", ok, "rows:", await win.webContents.executeJavaScript(`document.querySelectorAll('.job').length`));
  },
};
