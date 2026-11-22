import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { net, protocol } from "electron";
import { PLUGIN_SCHEME, withPluginCsp } from "../shared/plugin-url";
import { resolvePluginFile, uiPluginDirOf } from "./ui-plugins";

/**
 * U 档插件界面的自定义协议（2026-11-20）。
 *
 * 病灶：工作台/胶囊的 HTML 原来以 `srcDoc` 塞进 iframe。srcdoc 是 local scheme，
 * **继承宿主页面的 CSP**；宿主 script-src 是 'self'（没有 unsafe-inline），
 * 插件里那段 <script> 一律被 Chromium 拦掉 —— 界面画出来了、按钮全是死的。
 * 日志实证：`Executing inline script violates ... 'default-src 'self''`, source=about:srcdoc
 * （~/.lynn/logs/renderer.log，2026-11-19 / 11-20 多次）。
 *
 * 这里注册 `lynn-plugin://<插件 id>/<entry>` 并自己发文档：
 *  · 文档不再是 local scheme → 不继承宿主策略；
 *  · CSP 由我们注入（shared/plugin-url.ts 的 PLUGIN_DOC_CSP）：允许内联脚本，
 *    但 connect-src 'none' + default-src 'none'，**外联照样禁**，与 §4.2.4 一致；
 *  · 每个插件一个 origin（id 作 host），插件之间互相隔离；
 *  · 只有 `~/.lynn/plugins/<dir>/` 里的真实文件会被送出，`../` 与符号链接一律拒。
 */

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

/**
 * app ready **之前**调用一次。
 * standard+secure 是硬要求：不然 URL 解析拿不到 host，iframe 里也当不了正常文档。
 * supportFetchAPI 保持关闭——插件本来就不该 fetch（CSP 里 connect-src 是 'none'）。
 */
export function registerPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: false } },
  ]);
}

/** app ready **之后**调用：把协议接到磁盘上的插件目录 */
export function installPluginProtocol(dataRoot: string): void {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    const url = new URL(request.url);
    // host = 插件 id（每个插件一个 origin）
    const id = url.host;
    if (!id) return notFound();
    const segments = url.pathname.split("/").filter(Boolean).map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return "";
      }
    });
    const relative = segments.join("/");
    if (!relative) return notFound();

    const dir = uiPluginDirOf(dataRoot, id);
    if (!dir) return notFound();
    const file = resolvePluginFile(dir, relative);
    if (!file) return notFound();

    const ext = path.extname(file).toLowerCase();
    if (ext === ".html" || ext === ".htm") {
      // 注入 CSP 而不是交给插件自己写：插件只该管界面，安全口径由宿主定
      const html = withPluginCsp(fs.readFileSync(file, "utf-8"));
      return new Response(html, {
        headers: {
          "content-type": CONTENT_TYPES[ext] ?? "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }
    // 静态资源（图片/样式/脚本）走 Electron 自带的 file 读取，MIME 由它按扩展名判定
    return net.fetch(pathToFileURL(file).toString());
  });
}

function notFound(): Response {
  return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}
