import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";
import { readBuildStamp } from "./scripts/build-stamp.mjs";
import { resolve } from "node:path";

/**
 * 构建号（2026-11-13 审计 #19）：优先 git 提交计数（同一仓库前后端必然一致且单调），
 * CI/打包环境没有 git 时回落到时间戳（退回旧行为）。时间戳取自构建机时钟，
 * 跨机器/时钟回拨会把"谁更旧"判错——git 计数才是单调可比的。
 */
/**
 * 构建号（2026-11-28）：优先用**共享构建标记**（scripts/build-stamp.mjs），
 * 让主进程与渲染层拿到同一个 id/时间——两边各算各的会差几十秒，
 * 而安装目录没有 git，判定退回比时间戳时就误报「后台是旧版本」。
 */
function computeBuildId(): string {
  const shared = readBuildStamp();
  if (shared?.id) {
    try {
      const n = execSync("git rev-list --count HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
      // 有 git 时仍用提交计数（单调可比），但时间戳统一走共享标记
      if (/^\d+$/.test(n)) return `git-${n}`;
    } catch {
      /* 无 git：用共享标记的 id */
    }
    return shared.id;
  }
  try {
    const n = execSync("git rev-list --count HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (/^\d+$/.test(n)) return `git-${n}`;
  } catch {
    /* 无 git（打包机/CI shallow 也算有效，count 是同一 commit 的一致值） */
  }
  return `t-${Date.now()}`;
}

// 渲染层构建：产物带相对路径，供 Electron 以 file:// 加载
export default defineConfig({
  root: ".",
  base: "./",
  plugins: [react()],
  // 构建号 + 时间戳：前端先用 buildId 判"内核是不是比我旧"，buildId 不可比时退回时间戳（见 App 的 app.info 握手）
  define: {
    __LYNN_BUILD_ID__: JSON.stringify(computeBuildId()),
    __LYNN_BUILD_AT__: JSON.stringify(readBuildStamp().at),
  },
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    /**
     * 体积告警门槛（2026-11-16；P1-#18 修订 2026-11-22）：500 kB 的默认值对桌面端过严。
     * 当前超过它的是两个**按需加载**的第三方库整包，拆不开也拆不动（拆单个库没收益）：
     *   index-*.js（@js-preview/excel，xlsx 预览时才 import）约 1.69 MB——它与入口 chunk
     *     同名前缀但不是一个块；CI 的入口体积闸按 index.html 的 module script 定位真入口
     *   pptx-preview.es（pptx 预览时才 import）约 1.25 MB
     * 头像数据不在其列：运行时走构建期生成的 avatars.generated.ts（约 102 KB）；DeskView
     * 懒加载后随 MemberAvatar 进 Desk/SettingsModal 的共享块（两个都是 lazy 块，不进入口），
     * @dicebear 只在 scripts/gen-avatars.mjs 里用，渲染层零 import。
     * 入口 chunk 瘦身前 729 KB；SettingsModal / ConsoleDesk / CaptureOverlay 改 React.lazy
     * 后 vite 报 519.73 kB；Wizard / Standby 再懒加载后 vite 报 506.37 kB；DeskView 整棵
     * 懒加载 + BootScreen 期预载后 vite 报 207.48 kB（2026-11-22 收尾）。
     * 注意 vite 报告按字符数计：中文 UTF-8 一字 3 字节，落盘实为 232,790 字节（227.33 KiB），
     * 由 CI 的 500 KB（=512,000 字节）闸看住，余量约 272.7 KiB；再瘦的候选见 ci.yml 注释。
     * 门槛设 1700 kB 是为让**新增**的大块仍然报出来。
     */
    chunkSizeWarningLimit: 1700,
    rollupOptions: {
      output: {
        // 曾有 @dicebear → "avatars" 分支（P1-#18 删除）：头像改为构建期生成
        // （scripts/gen-avatars.mjs → desk/avatars.generated.ts），渲染层不再 import
        // @dicebear，那条分支永远匹配不到，纯属死代码。
        manualChunks(id) {
          // Markdown / 语法高亮是一条独立的重活：单独成块，主聊天 bundle 不背它。
          if (/node_modules\/(react-markdown|remark-|rehype-|micromark|mdast|hast|unist|vfile|unified|highlight\.js|property-information|space-separated-tokens|comma-separated-tokens|zwitch|longest-streak|ccount|trim-lines|bail|is-plain-obj|trough|character-entities|decode-named-character-reference)/.test(id)) {
            return "rich-text";
          }
          // React 运行时单独成块（2026-11-16）：主 chunk 此前把 React 和全部界面代码打在一起，
          // 一改界面就得整块重下；拆开后 React 块只在升级 React 时变化。
          if (/node_modules\/(react|react-dom|scheduler|use-sync-external-store)\//.test(id)) return "react-vendor";
        },
      },
    },
  },
  resolve: {
    alias: {
      "@shared": resolve(__dirname, "src/shared"),
      // 桌宠形象素材（短发 v3，assets/pet-dafeiyu）：静态 import 进前端 bundle，
      // 走 Vite 资源管线（file:// + 相对路径），不联网、不碰 CSP。
      "@pet": resolve(__dirname, "assets/pet-dafeiyu"),
    },
  },
});
