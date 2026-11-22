// 走查模式：team
// 由 preview-shot.cjs 的注册表按 process.argv[3] 调用；ctx 提供 win 与 node 侧模块。
module.exports = {
  mode: "team",
  async run({ win }) {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const opened = await win.webContents.executeJavaScript(
      `(() => { const b=[...document.querySelectorAll('.ghost-btn')].find(x=>x.textContent.includes('我的风铃')); if (b) b.click(); return !!b; })()`,
    );
    await wait(700);
    const navOk = await win.webContents.executeJavaScript(
      `(() => { const b=[...document.querySelectorAll('.sf-nav-item')].find(x=>x.textContent.includes('团队')); if (b) b.click(); return !!b; })()`,
    );
    await wait(900);
    console.log(
      "TEAM",
      opened,
      navOk,
      "blocks:",
      await win.webContents.executeJavaScript(`document.querySelectorAll('.team-block').length`),
      "members:",
      await win.webContents.executeJavaScript(`document.querySelectorAll('.team-block .tm-head').length`),
    );
    // 头像与姓名必须同行：量一下头像底边是否高于姓名行顶边（同行 = 头像更靠上、两者纵向重叠）
    const sameRow = await win.webContents.executeJavaScript(`(() => {
      const head = document.querySelector('.team-block .tm-head');
      if (!head) return null;
      const av = head.querySelector('.team-av-btn')?.getBoundingClientRect();
      const nm = head.querySelector('.tm-name')?.getBoundingClientRect();
      if (!av || !nm) return null;
      return { avatarTop: Math.round(av.top), avatarBottom: Math.round(av.bottom), nameTop: Math.round(nm.top), nameBottom: Math.round(nm.bottom), overlap: av.bottom > nm.top && nm.bottom > av.top };
    })()`);
    console.log("TEAM row", JSON.stringify(sameRow));

    // 查看第一个成员的「角色与提示词」：只读面板要能展开
    const inspected = await win.webContents.executeJavaScript(
      `(() => { const b = document.querySelector('.tm-acts .sf-btn'); if (!b) return false; b.click(); return true; })()`,
    );
    await wait(900);
    console.log(
      "TEAM inspect",
      inspected,
      "panels:",
      await win.webContents.executeJavaScript(`document.querySelectorAll('.tm-sheet').length`),
    );
  },
};
