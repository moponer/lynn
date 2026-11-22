// 桌面 GUI 驱动（2026-11-20，P1/P2）：
//
// 成员验收一个 GUI 应用时，不能只会"跑命令"——Wails/WebView2 既没有 CDP 端口，
// 应用 DOM 也不进 UIA 树，唯一可靠的层是：窗口截图 + 窗口相对坐标点击 + 原生对话框 UIA。
//
// 本模块只做四件事：
//  1. 用 node-screenshots 枚举窗口、按窗口截图（不依赖 CDP / 不读 DOM）；
//  2. 用 PowerShell(user32) 做聚焦、鼠标、键盘（SendKeys / 剪贴板粘贴）；
//  3. 用 PowerShell(UI Automation) 读原生控件树 / 对原生对话框填值；
//  4. 用 Windows.Media.Ocr 做离线 OCR（可用则用，不可用如实说）。
//
// 授权纪律：**一个任务只能绑定一个窗口**（gui_windows 绑定，落
// <dataRoot>/tasks/<taskId>/gui-grant.json）；之后所有截图/点击/输入都必须
// 命中这个 hwnd，窗口关了就失败。成员不能借 GUI 工具操作任意桌面。
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

interface NativeImage {
  readonly width: number;
  readonly height: number;
  cropSync(x: number, y: number, width: number, height: number): NativeImage;
  toPngSync(copyOutputData?: boolean): Buffer;
}
interface NativeMonitor {
  id(): number;
  x(): number;
  y(): number;
  width(): number;
  height(): number;
  scaleFactor(): number;
  isPrimary(): boolean;
}
interface NativeWindow {
  id(): number;
  pid(): number;
  appName(): string;
  title(): string;
  x(): number;
  y(): number;
  width(): number;
  height(): number;
  isMinimized(): boolean;
  isFocused(): boolean;
  currentMonitor(): NativeMonitor;
  captureImageSync(): NativeImage;
}
interface NativeModule {
  Window: { all(): NativeWindow[] };
  Monitor: { all(): NativeMonitor[]; fromPoint(x: number, y: number): NativeMonitor | null };
}

let engine: NativeModule | null = null;
function loadEngine(): NativeModule {
  if (engine) return engine;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  engine = require("node-screenshots") as NativeModule;
  return engine;
}

export interface GuiDriverOptions {
  /** 任务 id：窗口授权与证据都按任务隔离 */
  taskId: string;
  dataRoot: string;
}
export interface GuiWindowView {
  hwnd: number;
  pid: number;
  app: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
  className?: string;
  scaleFactor?: number;
}
export interface GuiGrant extends GuiWindowView {
  boundAt: string;
}
export interface GuiShot {
  /** 工作区相对路径（不在工作区时给绝对路径） */
  path: string;
  /** 任务卷宗内相对路径（preview.read 用它，永远可预览） */
  ref: string;
  absPath: string;
  width: number;
  height: number;
  sha256: string;
  window: GuiWindowView;
}

const psPath = (): string => {
  const root = process.env.SystemRoot || "C:\\Windows";
  const full = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(full) ? full : "powershell.exe";
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

function inside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** PowerShell 的公共前置：DPI 感知 + user32 声明 */
const PS_HEAD = `
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class LynnGuiNative {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, int e);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
"@
try { [void][LynnGuiNative]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
`;

/**
 * 一个任务一个 GUI 驱动实例；窗口授权落在任务目录，跨成员调用有效。
 * 只允许绑定一个窗口：成员不能拿它当“全桌面自动化”。
 */
export class GuiDriver {
  private readonly taskDir: string;
  private readonly evidenceDir: string;

  constructor(
    private readonly root: string,
    private readonly opts: GuiDriverOptions,
  ) {
    if (!opts.taskId || !/^[A-Za-z0-9._-]+$/.test(opts.taskId)) {
      throw new Error("GUI 工具缺少合法的任务 id（窗口授权必须按任务隔离）");
    }
    this.taskDir = path.join(opts.dataRoot, "tasks", opts.taskId);
    // 默认落任务卷宗 artifacts/gui：preview.read 只放行 tasks/<id>/ 内的路径，
    // 用户点截图才能直接打开；自定义 out 仍按工作区校验。
    this.evidenceDir = path.join(this.taskDir, "artifacts", "gui");
  }

  // ---------- 窗口枚举 / 绑定 ----------

  private windows(): NativeWindow[] {
    let all: NativeWindow[] = [];
    try {
      all = loadEngine().Window.all();
    } catch (err) {
      throw new Error(`截图引擎不可用（node-screenshots）：${err instanceof Error ? err.message : String(err)}`);
    }
    return all.filter((w) => {
      try {
        return !w.isMinimized() && w.width() > 0 && w.height() > 0;
      } catch {
        return false;
      }
    });
  }

  private view(w: NativeWindow, className?: string): GuiWindowView {
    let scaleFactor: number | undefined;
    try {
      scaleFactor = w.currentMonitor().scaleFactor();
    } catch {
      scaleFactor = undefined;
    }
    return {
      hwnd: w.id(),
      pid: w.pid(),
      app: w.appName(),
      title: w.title(),
      x: w.x(),
      y: w.y(),
      width: w.width(),
      height: w.height(),
      focused: w.isFocused(),
      ...(className ? { className } : {}),
      ...(scaleFactor ? { scaleFactor } : {}),
    };
  }

  /** 列出可见窗口；带 hwnd/pid/title 且 bind=true 时绑定为目标窗口 */
  async windowsTool(args: Record<string, unknown>): Promise<string> {
    const wins = this.windows();
    const list = wins.map((w) => this.view(w));
    const wantHwnd = Number(args.hwnd ?? 0);
    const wantPid = Number(args.pid ?? 0);
    const wantTitle = String(args.title ?? "").trim().toLowerCase();
    const shouldBind = args.bind === true || wantHwnd > 0 || wantPid > 0 || Boolean(wantTitle);
    if (!shouldBind) return JSON.stringify({ ok: true, windows: list, note: "要操作某个窗口，带 hwnd 或 pid/title 再调用一次完成绑定" });
    const matched = list.filter(
      (w) =>
        (wantHwnd > 0 && w.hwnd === wantHwnd) ||
        (wantPid > 0 && w.pid === wantPid && (!wantTitle || w.title.toLowerCase().includes(wantTitle))) ||
        (wantTitle && w.title.toLowerCase().includes(wantTitle)),
    );
    if (matched.length !== 1) {
      return JSON.stringify({
        ok: false,
        windows: matched.length ? matched : list,
        error:
          matched.length === 0
            ? "没有匹配的窗口：先看 windows 列表，用 hwnd 精确绑定"
            : "匹配到多个窗口：请用 hwnd 精确绑定（一个任务只能绑一个窗口）",
      });
    }
    const picked = matched[0];
    const className = await this.className(picked.hwnd);
    const grant: GuiGrant = { ...picked, ...(className ? { className } : {}), boundAt: new Date().toISOString() };
    fs.mkdirSync(this.taskDir, { recursive: true });
    fs.writeFileSync(this.grantPath(), JSON.stringify(grant, null, 2), "utf-8");
    const profile = await this.probeProfile(grant);
    this.writeHarness(profile);
    this.audit("bind", { hwnd: grant.hwnd, pid: grant.pid, title: grant.title, className: grant.className });
    return JSON.stringify({ ok: true, bound: true, window: grant, harness: profile });
  }

  private grantPath(): string {
    return path.join(this.taskDir, "gui-grant.json");
  }

  /** GUI 动作审计：窗口绑定、截图、点击、输入、UIA 调用都留痕（不记录输入正文） */
  private audit(event: string, detail: Record<string, unknown>): void {
    try {
      fs.mkdirSync(this.taskDir, { recursive: true });
      fs.appendFileSync(
        path.join(this.taskDir, "gui-audit.jsonl"),
        `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`,
        "utf-8",
      );
    } catch {
      /* 审计失败不阻塞动作；证据 PNG 仍会落盘 */
    }
  }

  private readGrant(): GuiGrant {
    try {
      const raw = JSON.parse(fs.readFileSync(this.grantPath(), "utf-8")) as GuiGrant;
      if (!raw || !Number.isFinite(Number(raw.hwnd))) throw new Error("bad grant");
      return raw;
    } catch {
      throw new Error("这个任务还没有绑定目标窗口：先调用 gui_windows 带 hwnd（或 pid/title）绑定，再截图/点击");
    }
  }

  private requireWindow(): { grant: GuiGrant; win: NativeWindow } {
    const grant = this.readGrant();
    const win = this.windows().find((w) => w.id() === grant.hwnd);
    if (!win) throw new Error(`绑定的窗口已关闭或不可见（hwnd=${grant.hwnd}）：重新 gui_windows 绑定`);
    return { grant, win };
  }

  private async className(hwnd: number): Promise<string> {
    try {
      const out = await this.ps(`${PS_HEAD}
$sb = New-Object System.Text.StringBuilder 256
[void][LynnGuiNative]::GetClassName([IntPtr]${hwnd}, $sb, 256)
$sb.ToString()
`);
      return out.trim();
    } catch {
      return "";
    }
  }

  /** 绑定时顺手记一份 harness profile：下次同类应用一上来就知道该走哪条验收路 */
  private async probeProfile(grant: GuiGrant): Promise<Record<string, unknown>> {
    let uiaAppControls = 0;
    try {
      const tree = JSON.parse(await this.uiaDump(2, 120)) as {
        elements?: { className?: string; name?: string; controlType?: string }[];
      };
      const rows = Array.isArray(tree.elements) ? tree.elements : [];
      const shell = /Chrome_WidgetWin_1|BrowserRootView|RootView|Edge|Intermediate D3D|NonClientView|EmbeddedBrowser|TopContainerView|BrowserView/;
      // 只数“真正的应用控件”（按钮/输入框/文本），不把窗口根节点和 WebView2 外壳算进去
      uiaAppControls = rows.filter(
        (e) =>
          (e.name ?? "").trim() &&
          !shell.test(e.className ?? "") &&
          !/ControlType\.(Window|Pane)$/i.test(e.controlType ?? ""),
      ).length;
    } catch {
      uiaAppControls = 0;
    }
    const cls = grant.className ?? "";
    const framework =
      /wails/i.test(cls)
        ? "wails"
        : /Chrome_WidgetWin_1|BrowserRootView/.test(cls)
          ? "webview2/chromium"
          : /TApplication|TForm/.test(cls)
            ? "vcl"
            : "win32";
    return {
      app: grant.app,
      pid: grant.pid,
      title: grant.title,
      className: cls,
      framework,
      uia: { appControls: uiaAppControls, usable: uiaAppControls > 0 },
      note:
        uiaAppControls > 0
          ? "UIA 能看到应用控件：优先 L1 按控件名做"
          : "UIA 只有外壳控件：走 L2 截图+窗口相对坐标；原生对话框（#32770）仍可用 UIA",
      capturedAt: new Date().toISOString(),
    };
  }

  private writeHarness(profile: Record<string, unknown>): void {
    const key = String(profile.app ?? "app").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 60) || "app";
    const dir = path.join(this.opts.dataRoot, "harness");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${key}.json`);
    let previous: Record<string, unknown> = {};
    try {
      previous = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
    } catch {
      /* first */
    }
    fs.writeFileSync(
      file,
      JSON.stringify({ ...previous, ...profile, firstSeen: previous.firstSeen ?? profile.capturedAt, lastSeen: new Date().toISOString() }, null, 2),
      "utf-8",
    );
  }

  // ---------- 截图 / 证据 ----------

  private resolveOut(out: unknown, prefix: string): { abs: string; rel: string; ref: string } {
    const raw = String(out ?? "").trim();
    const abs = raw
      ? path.resolve(this.root, raw.endsWith(".png") ? raw : `${raw}.png`)
      : path.join(this.evidenceDir, `${prefix}-${stamp()}.png`);
    if (raw && !inside(this.root, abs)) throw new Error(`证据必须落在任务工作区内：${abs}`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    return {
      abs,
      rel: inside(this.root, abs) ? path.relative(this.root, abs).split(path.sep).join("/") : abs,
      ref: inside(this.taskDir, abs) ? path.relative(this.taskDir, abs).split(path.sep).join("/") : abs,
    };
  }

  private async capture(out: unknown, region?: Record<string, unknown>): Promise<GuiShot> {
    const { grant, win } = this.requireWindow();
    let image: NativeImage;
    try {
      image = win.captureImageSync();
    } catch (err) {
      throw new Error(`窗口截图失败（窗口可能被最小化/受保护）：${err instanceof Error ? err.message : String(err)}`);
    }
    if (region) {
      const rx = Math.max(0, Math.round(Number(region.x ?? 0)));
      const ry = Math.max(0, Math.round(Number(region.y ?? 0)));
      const rw = Math.max(1, Math.round(Number(region.w ?? image.width)));
      const rh = Math.max(1, Math.round(Number(region.h ?? image.height)));
      if (rx + rw > image.width || ry + rh > image.height) {
        throw new Error(`截图区域超出窗口：窗口 ${image.width}x${image.height}，区域 ${rx},${ry},${rw}x${rh}`);
      }
      image = image.cropSync(rx, ry, rw, rh);
    }
    const png = image.toPngSync(true);
    const target = this.resolveOut(out, "shot");
    fs.writeFileSync(target.abs, png);
    const window = this.view(win, grant.className);
    const meta = {
      tool: "gui_screenshot",
      at: new Date().toISOString(),
      window,
      path: target.rel,
      ref: target.ref,
      width: image.width,
      height: image.height,
      sha256: sha256(png),
      ...(region ? { region } : {}),
    };
    fs.writeFileSync(`${target.abs}.json`, JSON.stringify(meta, null, 2), "utf-8");
    return {
      path: target.rel,
      ref: target.ref,
      absPath: target.abs,
      width: image.width,
      height: image.height,
      sha256: meta.sha256,
      window,
    };
  }

  async screenshotTool(args: Record<string, unknown>): Promise<string> {
    const shot = await this.capture(args.out, args.region as Record<string, unknown> | undefined);
    this.audit("screenshot", { hwnd: shot.window.hwnd, ref: shot.ref });
    return JSON.stringify({
      ok: true,
      path: shot.path,
      ref: shot.ref,
      width: shot.width,
      height: shot.height,
      sha256: shot.sha256,
      window: shot.window,
      note: "截图已落任务卷宗；报告/证据里引用 ref（preview.read 可打开）",
    });
  }

  // ---------- 输入 ----------

  private async focus(hwnd: number): Promise<boolean> {
    try {
      const out = await this.ps(`${PS_HEAD}
[void][LynnGuiNative]::ShowWindow([IntPtr]${hwnd}, 9)
Start-Sleep -Milliseconds 120
[void][LynnGuiNative]::BringWindowToTop([IntPtr]${hwnd})
[void][LynnGuiNative]::SetForegroundWindow([IntPtr]${hwnd})
Start-Sleep -Milliseconds 120
if ([LynnGuiNative]::GetForegroundWindow() -eq [IntPtr]${hwnd}) { 'true' } else { 'false' }
`);
      return out.trim() === "true";
    } catch {
      return false;
    }
  }

  async clickTool(args: Record<string, unknown>): Promise<string> {
    const { grant, win } = this.requireWindow();
    const before = await this.capture(undefined);
    const x = Math.round(Number(args.x ?? -1));
    const y = Math.round(Number(args.y ?? -1));
    if (!(x >= 0 && y >= 0 && x < win.width() && y < win.height())) {
      throw new Error(`点击坐标超出窗口：窗口 ${win.width()}x${win.height()}，收到 ${x},${y}（坐标是窗口相对坐标，不是屏幕坐标）`);
    }
    const focused = await this.focus(grant.hwnd);
    const live = this.windows().find((w) => w.id() === grant.hwnd) ?? win;
    const sx = live.x() + x;
    const sy = live.y() + y;
    const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
    const clicks = Math.max(1, Math.min(3, Math.round(Number(args.clicks ?? 1))));
    const flags =
      button === "right" ? { down: "0x0008", up: "0x0010" } : button === "middle" ? { down: "0x0020", up: "0x0040" } : { down: "0x0002", up: "0x0004" };
    const clickScript = Array.from({ length: clicks }, () => `
[void][LynnGuiNative]::SetCursorPos(${sx}, ${sy})
Start-Sleep -Milliseconds 80
[LynnGuiNative]::mouse_event(${flags.down}, 0, 0, 0, 0)
Start-Sleep -Milliseconds 60
[LynnGuiNative]::mouse_event(${flags.up}, 0, 0, 0, 0)
Start-Sleep -Milliseconds 140
`).join("");
    await this.ps(`${PS_HEAD}${clickScript}`);
    this.audit("click", { hwnd: grant.hwnd, x, y, screenX: sx, screenY: sy, button, clicks });
    await sleep(120);
    const after = await this.capture(undefined);
    return JSON.stringify({
      ok: true,
      focused,
      changed: before.sha256 !== after.sha256,
      before: { path: before.path, sha256: before.sha256 },
      after: { path: after.path, sha256: after.sha256 },
      action: { x, y, screenX: sx, screenY: sy, button, clicks },
      note:
        before.sha256 === after.sha256
          ? "点击后画面没有变化：可能点偏/控件未启用/窗口被遮挡。先用截图核对坐标，不要直接判定产品失败"
          : "画面已变化",
    });
  }

  async typeTool(args: Record<string, unknown>): Promise<string> {
    const { grant } = this.requireWindow();
    const text = String(args.text ?? "");
    if (!text) throw new Error("gui_type 需要 text");
    const focused = await this.focus(grant.hwnd);
    const submit = args.submit === true;
    const before = await this.capture(undefined);
    this.audit("type", { hwnd: grant.hwnd, chars: text.length, submit });
    await this.ps(`${PS_HEAD}
Add-Type -AssemblyName System.Windows.Forms
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(text)}'))
[Windows.Forms.Clipboard]::SetText($t)
Start-Sleep -Milliseconds 120
[Windows.Forms.SendKeys]::SendWait('^v')
${submit ? "Start-Sleep -Milliseconds 150\n[Windows.Forms.SendKeys]::SendWait('{ENTER}')" : ""}
`);
    await sleep(180);
    const after = await this.capture(undefined);
    return JSON.stringify({
      ok: true,
      focused,
      chars: text.length,
      submitted: submit,
      before: { path: before.path, sha256: before.sha256 },
      after: { path: after.path, sha256: after.sha256 },
      changed: before.sha256 !== after.sha256,
    });
  }

  async keysTool(args: Record<string, unknown>): Promise<string> {
    const { grant } = this.requireWindow();
    const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
    if (!keys.length) throw new Error("gui_keys 需要 keys 数组，例如 [\"Tab\", \"Enter\"]");
    const seq = keys.map((k) => this.sendKeysFor(k)).join("");
    const focused = await this.focus(grant.hwnd);
    this.audit("keys", { hwnd: grant.hwnd, keys });
    const before = await this.capture(undefined);
    await this.ps(`${PS_HEAD}
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.SendKeys]::SendWait('${seq.replace(/'/g, "''")}')
`);
    await sleep(180);
    const after = await this.capture(undefined);
    return JSON.stringify({
      ok: true,
      focused,
      keys,
      before: { path: before.path, sha256: before.sha256 },
      after: { path: after.path, sha256: after.sha256 },
      changed: before.sha256 !== after.sha256,
    });
  }

  private sendKeysFor(key: string): string {
    const parts = key.split("+").map((p) => p.trim()).filter(Boolean);
    const mods = parts.slice(0, -1).map((m) => {
      const l = m.toLowerCase();
      if (l === "ctrl" || l === "control") return "^";
      if (l === "alt") return "%";
      if (l === "shift") return "+";
      throw new Error(`gui_keys 不支持修饰键 ${m}（只支持 Ctrl/Alt/Shift）`);
    }).join("");
    const main = parts.at(-1)?.toLowerCase() ?? "";
    const named: Record<string, string> = {
      enter: "{ENTER}", return: "{ENTER}", tab: "{TAB}", esc: "{ESC}", escape: "{ESC}",
      space: " ", backspace: "{BACKSPACE}", delete: "{DELETE}", insert: "{INSERT}",
      up: "{UP}", down: "{DOWN}", left: "{LEFT}", right: "{RIGHT}",
      home: "{HOME}", end: "{END}", pageup: "{PGUP}", pagedown: "{PGDN}",
    };
    if (named[main]) return `${mods}${named[main]}`;
    if (/^f([1-9]|1[0-2])$/.test(main)) return `${mods}{F${main.slice(1)}}`;
    if (main.length === 1) return `${mods}${main}`;
    throw new Error(`gui_keys 不认识按键：${key}（可用：Enter/Tab/Esc/方向键/F1-F12/单字符，修饰键 Ctrl/Alt/Shift）`);
  }

  // ---------- 等待 ----------

  async waitTool(args: Record<string, unknown>): Promise<string> {
    const until = String(args.until ?? "stable");
    const timeoutMs = Math.max(500, Math.min(120_000, Number(args.timeoutMs ?? 10_000)));
    const intervalMs = Math.max(100, Math.min(5_000, Number(args.intervalMs ?? 250)));
    const started = Date.now();
    let last = "";
    if (until === "window") {
      const title = String(args.titleIncludes ?? "").toLowerCase();
      const pid = Number(args.pid ?? 0);
      while (Date.now() - started <= timeoutMs) {
        const hit = this.windows().map((w) => this.view(w)).find(
          (w) => (!pid || w.pid === pid) && (!title || w.title.toLowerCase().includes(title)),
        );
        if (hit) return JSON.stringify({ ok: true, waitedMs: Date.now() - started, window: hit });
        await sleep(intervalMs);
      }
      return JSON.stringify({ ok: false, waitedMs: Date.now() - started, error: "等待窗口超时；用 gui_windows 看当前可见窗口" });
    }
    if (until === "file") {
      const p = String(args.path ?? "").trim();
      if (!p) throw new Error("gui_wait until=file 需要 path");
      const abs = path.resolve(this.root, p);
      while (Date.now() - started <= timeoutMs) {
        if (fs.existsSync(abs)) return JSON.stringify({ ok: true, waitedMs: Date.now() - started, path: p, bytes: fs.statSync(abs).size });
        await sleep(intervalMs);
      }
      return JSON.stringify({ ok: false, waitedMs: Date.now() - started, error: `等待文件出现超时：${p}` });
    }
    if (until === "text") {
      const expect = String(args.text ?? "").toLowerCase();
      if (!expect) throw new Error("gui_wait until=text 需要 text");
      while (Date.now() - started <= timeoutMs) {
        const ocr = JSON.parse(await this.ocrText(undefined)) as { ok?: boolean; text?: string; error?: string };
        if (ocr.ok && String(ocr.text ?? "").toLowerCase().includes(expect)) {
          return JSON.stringify({ ok: true, waitedMs: Date.now() - started, text: ocr.text });
        }
        await sleep(intervalMs);
      }
      return JSON.stringify({ ok: false, waitedMs: Date.now() - started, error: "等待文本出现超时（OCR 结果里没有目标文本）" });
    }
    // stable / change：都基于窗口截图的 SHA-256
    const first = await this.capture(undefined);
    if (until === "change") last = first.sha256;
    let prev = first.sha256;
    let stableHits = 0;
    while (Date.now() - started <= timeoutMs) {
      await sleep(intervalMs);
      const shot = await this.capture(undefined);
      if (until === "change") {
        if (shot.sha256 !== last) {
          return JSON.stringify({ ok: true, waitedMs: Date.now() - started, before: last, after: shot.sha256, path: shot.path });
        }
      } else {
        if (shot.sha256 === prev) stableHits += 1;
        else stableHits = 0;
        prev = shot.sha256;
        if (stableHits >= 2) {
          return JSON.stringify({ ok: true, waitedMs: Date.now() - started, sha256: shot.sha256, path: shot.path, stableFrames: stableHits + 1 });
        }
      }
    }
    return JSON.stringify({ ok: false, waitedMs: Date.now() - started, error: `等待 ${until} 超时` });
  }

  // ---------- UIA ----------

  private async uiaDump(maxDepth: number, maxNodes: number): Promise<string> {
    const { grant } = this.requireWindow();
    return this.ps(`${PS_HEAD}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${grant.hwnd})
if ($null -eq $root) { throw 'UIA 取不到窗口根元素' }
$script:count = 0
$script:rows = New-Object System.Collections.ArrayList
function Walk($el, $depth) {
  if ($null -eq $el -or $depth -gt ${maxDepth} -or $script:count -ge ${maxNodes}) { return }
  $script:count++
  try {
    $c = $el.Current
    $r = $c.BoundingRectangle
    $row = [ordered]@{
      name = $c.Name; automationId = $c.AutomationId; className = $c.ClassName;
      controlType = $c.ControlType.ProgrammaticName; enabled = $c.IsEnabled; offscreen = $c.IsOffscreen;
      x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height
    }
    [void]$script:rows.Add($row)
  } catch {}
  $child = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetFirstChild($el)
  while ($null -ne $child) {
    Walk $child ($depth + 1)
    $child = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetNextSibling($child)
  }
}
Walk $root 0
@{ elements = @($script:rows); truncated = ($script:count -ge ${maxNodes}) } | ConvertTo-Json -Depth 6 -Compress
`);
  }

  async uiaTool(args: Record<string, unknown>): Promise<string> {
    const action = String(args.action ?? "dump");
    if (action === "dump") {
      const maxDepth = Math.max(1, Math.min(8, Number(args.maxDepth ?? 4)));
      const maxNodes = Math.max(20, Math.min(800, Number(args.maxNodes ?? 300)));
      const json = await this.uiaDump(maxDepth, maxNodes);
      return JSON.stringify({ ok: true, action: "dump", ...(JSON.parse(json) as object) });
    }
    if (action !== "invoke") throw new Error("gui_uia action 只支持 dump / invoke");
    const { grant } = this.requireWindow();
    const name = String(args.name ?? "");
    const aid = String(args.automationId ?? "");
    const value = args.value === undefined ? "" : String(args.value);
    if (!name && !aid) throw new Error("gui_uia invoke 需要 name 或 automationId");
    this.audit("uia_invoke", { hwnd: grant.hwnd, name, automationId: aid, hasValue: Boolean(value) });
    return this.ps(`${PS_HEAD}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]${grant.hwnd})
$cond = if ('${aid.replace(/'/g, "''")}' -ne '') {
  New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, '${aid.replace(/'/g, "''")}')
} else {
  New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '${name.replace(/'/g, "''")}')
}
$el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
if ($null -eq $el) { @{ ok = $false; error = 'UIA 里找不到这个控件' } | ConvertTo-Json -Compress; exit 0 }
$c = $el.Current
$matched = @{ name = $c.Name; automationId = $c.AutomationId; className = $c.ClassName; controlType = $c.ControlType.ProgrammaticName }
$method = ''
if ('${value.replace(/'/g, "''")}' -ne '') {
  $vp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    $vp.SetValue('${value.replace(/'/g, "''")}'); $method = 'ValuePattern.SetValue'
  }
}
if (-not $method) {
  $ip = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) { $ip.Invoke(); $method = 'InvokePattern.Invoke' }
}
if (-not $method) {
  $sp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) { $sp.Select(); $method = 'SelectionItemPattern.Select' }
}
if (-not $method) {
  $tp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) { $tp.Toggle(); $method = 'TogglePattern.Toggle' }
}
if (-not $method) { @{ ok = $false; error = '控件不支持 Invoke/Select/Toggle/Value'; matched = $matched } | ConvertTo-Json -Compress; exit 0 }
@{ ok = $true; action = 'invoke'; method = $method; matched = $matched } | ConvertTo-Json -Compress
`);
  }

  // ---------- OCR ----------

  async ocrTool(args: Record<string, unknown>): Promise<string> {
    const out = await this.ocrText(args.region as Record<string, unknown> | undefined);
    try {
      const parsed = JSON.parse(out) as { path?: string; ok?: boolean };
      this.audit("ocr", { path: parsed.path, ok: parsed.ok === true });
    } catch {
      /* 审计只是旁证 */
    }
    return out;
  }

  private async ocrText(region?: Record<string, unknown>): Promise<string> {
    const shot = await this.capture(undefined, region);
    try {
      const out = await this.ps(`${PS_HEAD}
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await($task, $type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($task))
  $t.Wait(-1) | Out-Null
  $t.Result
}
$path = '${shot.absPath.replace(/'/g, "''")}'
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw 'Windows OCR 没有可用语言包' }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @($result.Lines | ForEach-Object { $_.Text })
@{ ok = $true; text = ($lines -join [string][char]10); lines = $lines; language = $engine.RecognizerLanguage.LanguageTag } | ConvertTo-Json -Depth 4 -Compress
`);
      const parsed = JSON.parse(out) as Record<string, unknown>;
      return JSON.stringify({ ...parsed, path: shot.path, sha256: shot.sha256 });
    } catch (err) {
      return JSON.stringify({
        ok: false,
        path: shot.path,
        sha256: shot.sha256,
        error: `OCR 不可用：${err instanceof Error ? err.message : String(err)}。截图已保留，可人工看图或让视觉模型读。`,
      });
    }
  }

  // ---------- PowerShell ----------

  private async ps(script: string): Promise<string> {
    if (process.platform !== "win32") throw new Error("GUI 工具目前只支持 Windows");
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    try {
      const { stdout } = await execFileAsync(
        psPath(),
        ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
        { timeout: 45_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      );
      return String(stdout ?? "").trim();
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string; message?: string };
      const detail = String(e.stderr || e.stdout || e.message || err).trim().slice(0, 2_000);
      throw new Error(`PowerShell 动作失败：${detail || "未知错误"}`);
    }
  }
}
