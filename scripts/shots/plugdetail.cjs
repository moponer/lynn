// 走查模式：plugdetail（2026-11-20）
// 能力中心 → 插件 → 详情 → 文件 → 点开一个文件。
// 守的是"同名包只出现一次"和"详情像仓库那样能看结构/代码"。
module.exports = {
  mode: "plugdetail",
  async run({ win }) {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const opened = await win.webContents.executeJavaScript(
      `(() => { const b=[...document.querySelectorAll('.ghost-btn')].find(x=>x.textContent.includes('我的风铃')); if (b) b.click(); return !!b; })()`,
    );
    await wait(700);
    const navOk = await win.webContents.executeJavaScript(
      `(() => { const b=[...document.querySelectorAll('.sf-nav-item')].find(x=>x.textContent.includes('能力')); if (b) b.click(); return !!b; })()`,
    );
    await wait(900);
    const cards = await win.webContents.executeJavaScript(`document.querySelectorAll('.plug-card').length`);
    const names = await win.webContents.executeJavaScript(
      `[...document.querySelectorAll('.plug-card-t b')].map((b) => b.textContent.trim())`,
    );
    console.log("PLUG detail", opened, navOk, "cards:", cards, JSON.stringify(names));
    const clicked = await win.webContents.executeJavaScript(
      `(() => { const b = document.querySelector('.plug-card-f .sf-btn'); if (!b) return false; b.click(); return true; })()`,
    );
    await wait(700);
    // LYNN_SHOT_OVERVIEW=1：停在概览页（看 README 渲染），其余走文件页
    if (process.env.LYNN_SHOT_OVERVIEW === "1") {
      console.log("PLUG overview only");
      return;
    }
    // 第二个页签 = 文件
    const tabbed = await win.webContents.executeJavaScript(
      `(() => { const tabs = document.querySelectorAll('.plug-tab'); if (tabs[1]) { tabs[1].click(); return true; } return false; })()`,
    );
    await wait(700);
    const picked = await win.webContents.executeJavaScript(
      `(() => { const f = document.querySelector('.plug-file'); if (!f) return false; f.click(); return true; })()`,
    );
    await wait(800);
    console.log(
      "PLUG files",
      clicked,
      tabbed,
      picked,
      "files:",
      await win.webContents.executeJavaScript(`document.querySelectorAll('.plug-file').length`),
      "code:",
      await win.webContents.executeJavaScript(`document.querySelectorAll('.hl-code').length`),
    );
  },
};
