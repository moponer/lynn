/**
 * U 档插件文档的 URL 与 CSP（2026-11-20）。
 *
 * 为什么插件界面不能再走 `srcDoc`：iframe 的 srcdoc 属于 **local scheme**，
 * 按 CSP 规范继承宿主文档的策略。宿主 index.html 的 script-src 是 'self'
 * （没有 'unsafe-inline'），于是插件里的内联脚本一律被拦——工作台"点按钮没反应"、
 * 胶囊永远停在初始文案，都是这个原因（~/.lynn/logs/renderer.log 里的原文：
 * `Executing inline script violates ... 'default-src 'self''`，source=about:srcdoc）。
 *
 * 换成注册过的自定义协议 `lynn-plugin://` 后，插件文档不再是 local scheme，
 * 拿到的是**它自己的** CSP：既能跑内联脚本（U 插件本来就是单文件 HTML），
 * 又仍然禁外联（§4.2.4 的"第三方 iframe 无外联"没有被放松）。
 * 顺带修掉第二个坑：srcdoc 里 `<img src="icon.png">` 按 about:srcdoc 解析（必然 404），
 * 走协议 URL 后按插件自己的目录解析。
 *
 * 纯字符串逻辑，不碰 fs / electron：主进程 scan 与 node 测试都要直接用它。
 */

export const PLUGIN_SCHEME = "lynn-plugin";

/**
 * 插件文档的 CSP。与宿主同一条纪律——**禁外联**，只放行插件自己目录里的资源：
 *  - 'self' 在插件文档里指 `lynn-plugin://<插件 id>`，即它自己的目录；
 *  - connect-src 'none'：fetch/XHR/WebSocket 全灭，插件只能经 postMessage 找宿主；
 *  - 内联脚本/样式必须放行：模板 `ui-u` 就是"一个 HTML 里带 <script>"的写法。
 */
export const PLUGIN_DOC_CSP =
  "default-src 'none'; " +
  "script-src 'self' 'unsafe-inline'; " +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self' data:; media-src 'self'; " +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'";

/** 插件文档 URL：`lynn-plugin://<id>/<entry>`（每插件一个 origin，互相隔离） */
export function uiPluginUrl(id: string, entry: string): string {
  const safe = entry
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `${PLUGIN_SCHEME}://${id}/${safe}`;
}

/**
 * 把插件自己的 CSP 塞进文档最前面：`<meta http-equiv>` 只在文档开头、
 * 任何脚本之前才生效。插件自己再声明一份也照样生效（CSP 取交集，更严的赢）。
 */
export function withPluginCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_DOC_CSP}">`;
  const head = /<head[^>]*>/i.exec(html);
  if (!head) return meta + html;
  const at = head.index + head[0].length;
  return html.slice(0, at) + meta + html.slice(at);
}
