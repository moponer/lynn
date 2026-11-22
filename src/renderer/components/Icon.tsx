/**
 * 图标：**lucide-react**（ISC 许可，5232 个图标，本地随包）。
 *
 * 2026-11-19 重做：之前那套是照设计稿手抄的 path，线条粗细、圆角、端点风格
 * 全靠肉眼对齐 —— 16px 下笔画发毛、圆角和直线接不齐。
 * 现在改用业界事实标准 lucide：统一 24 网格 / stroke 2 / round 端点，
 * 图标之间笔画密度一致，混排不会一个粗一个细；名字即语义，不用再维护路径表。
 *
 * 对外接口不变：<Icon name="users" size="sm" />。
 * 旧名字通过 NAMES 映射到 lucide 组件，TSX 一行不用改。
 */
import {
  Activity, Archive, ArrowLeft, AtSign, Bell, Book, BookOpen, Bot,
  Box, Boxes, Brain, Camera, Check, ChevronDown, ChevronLeft, ChevronRight,
  ChevronUp, CircleAlert, CircleCheck, Clock, Cloud, Copy, Cpu, Database, Download, Eye, File,
  FileText, Folder, Gauge, GitBranch, Globe, HardDrive, House, Info, Key, Layers, Link,
  List, Lock, Mail, Megaphone, MessageSquare, Minus, Monitor, Network, Package,
  Palette, Pencil, Pin, Play, Plug, Plus, RefreshCw, Search, Send, Settings,
  Shield, Sparkles, Square, Table2, Tag, Target, Terminal, Timer, Trash2,
  TriangleAlert, Undo2, Upload, User, Users, Volume2, Wifi, Workflow, X,
} from "lucide-react";

/**
 * 旧名 -> lucide 组件。
 * 保留这张表是刻意的：TSX 里有 200+ 处 name="users" 这类既有写法，
 * 一次性改完既没必要也不安全（改错名字不会编译报错，只会画错图标）。
 */
const NAMES = {
  home: House, overview: House, user: Users, me: User, monitor: Monitor, users: Users, team: Users,
  persona: Users, brain: Brain, memory: Brain, cpu: Cpu, model: Cpu,
  layers: Layers, capabilities: Layers, clock: Clock, timer: Timer, auto: Clock,
  shield: Shield, safety: Shield, plug: Plug, im: Plug, pen: Pencil,
  palette: Palette, look: Palette, folder: Folder, data: Folder, book: Book,
  bookopen: BookOpen, info: Info, about: Info, settings: Settings, gear: Settings,
  search: Search, close: X, x: X, plus: Plus, check: Check, trash: Trash2,
  copy: Copy, send: Send, play: Play, stop: Square, archive: Archive,
  undo: Undo2, pin: Pin, lock: Lock, at: AtSign, refresh: RefreshCw,
  download: Download, upload: Upload, eye: Eye, external: Link, filter: List,
  sort: List, more: List,
  chev: ChevronDown, "chev-down": ChevronDown, "chev-left": ChevronLeft,
  "chev-right": ChevronRight, "chev-up": ChevronUp, back: ArrowLeft,
  file: File, filetext: FileText, text: FileText, list: List, bell: Bell,
  warn: TriangleAlert, alert: CircleAlert, "check-circle": CircleCheck,
  target: Target, tag: Tag, cube: Box, boxes: Boxes, globe: Globe,
  megaphone: Megaphone, msg: MessageSquare, message: MessageSquare,
  network: Network, bot: Bot, activity: Activity, gauge: Gauge,
  "hard-drive": HardDrive, server: HardDrive, camera: Camera, volume: Volume2,
  key: Key, wifi: Wifi, sparkles: Sparkles,
  /* 窗口控制：Windows 惯例字形（横线 / 方框 / 叠框 / ×）。
     2026-11-19：原来错用了 Minimize2/Maximize2（对角双箭头），那是"全屏"语义，
     放到标题栏里等于把 Windows 用户最熟的三颗按钮画成了别的东西。 */
  minimize: Minus, maximize: Square, winmin: Minus, winmax: Square, winrestore: Copy,
  restore: Copy,
  pkg: Package, clip: Link, term: Terminal, table: Table2,
  diff: FileText,
  /* 能力中心卡片官方图标：预置 / 外部应用声明的 icon 名（无商标，用通用字形） */
  mail: Mail, cloud: Cloud, webhook: Workflow,
  doc: FileText, db: Database, git: GitBranch,
} as const;

export type IconName = keyof typeof NAMES;
export type IconSize = "xs" | "sm" | "md" | "lg" | "xl";

/** 插件图标覆盖（L0 声明式）：只替换字形，不改尺寸与描边 */
let overrideIcons: Record<string, string> = {};
export function applyPluginIcons(icons?: Record<string, string> | null): void {
  overrideIcons = icons && typeof icons === "object" ? icons : {};
}

/**
 * 图标。lucide 默认 stroke 2；尺寸由 CSS 类（.ic.xs/sm/md/lg/xl）控制，
 * 所以图标与文字基线在同一套节奏上。aria-hidden：图标永远是装饰。
 */
export function Icon({
  name, size, className, strokeWidth = 2,
}: {
  name: IconName;
  size?: IconSize;
  className?: string;
  /** 极小尺寸可传 1.75 让笔画不那么"糊" */
  strokeWidth?: number;
}) {
  const Comp = NAMES[name];
  if (!Comp) return null;
  const cls = ["ic", size && size !== "md" ? size : "", className ?? ""].filter(Boolean).join(" ");
  // "还原"要用叠框（两个错开的方框），lucide 没有完全对应的，自绘一个最准。
  // copy 是"两张纸"，比例不对；这里画 24 网格里的标准还原符号。
  if (name === "restore") {
    return (
      <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth={strokeWidth} strokeLinecap="square" strokeLinejoin="miter"
        aria-hidden="true" focusable="false">
        <rect x="8" y="8" width="12" height="12" rx="1" />
        <path d="M16 5H5v11" />
      </svg>
    );
  }
  const markup = overrideIcons[name];
  if (markup) {
    return (
      <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
        aria-hidden="true" focusable="false">
        <g dangerouslySetInnerHTML={{ __html: markup }} />
      </svg>
    );
  }
  return <Comp className={cls} strokeWidth={strokeWidth} aria-hidden="true" focusable="false" />;
}


/**
 * 彩色实底图标块（2026-11-19 按用户要求加）：
 * **实心色块 + 白色字形**，像文件图标那样一眼分类。
 *
 * 为什么单独一个组件而不是给 Icon 加参数：
 *  · 它有自己的盒模型（方块 + 圆角 + 内边距），Icon 只负责字形；
 *  · 色调按"语义域"给（人=青、模型=蓝、权限=朱砂…），不是随意上色。
 *
 * 用法：<IconTile name="users" tone="teal" /> 或显式 size={28}。
 */
export type IconTone = "teal" | "blue" | "violet" | "amber" | "rose" | "green" | "slate" | "orange";

/** 8 个色调：饱和度统一压低一档，深色界面上也不会发光。 */
const TONES: Record<IconTone, string> = {
  teal:   "#2F8A78",
  blue:   "#3B76C9",
  violet: "#7669CF",
  amber:  "#B98425",
  rose:   "#C2544C",
  green:  "#3E9B5F",
  slate:  "#61717F",
  orange: "#C67A33",
};

export function IconTile({
  name,
  tone = "slate",
  size = 24,
  radius,
}: {
  name: IconName;
  tone?: IconTone;
  /** 方块边长；内部字形自动取 58% */
  size?: number;
  /** 圆角；默认取边长的 26%（与文件图标一致） */
  radius?: number;
}) {
  const Comp = NAMES[name];
  if (!Comp) return null;
  const glyph = Math.max(10, Math.round(size * 0.58));
  return (
    <span
      className="icon-tile"
      style={{
        width: size,
        height: size,
        borderRadius: radius ?? Math.round(size * 0.26),
        background: TONES[tone],
        color: "#fff",
        display: "inline-grid",
        placeItems: "center",
        flex: "none",
      }}
      aria-hidden="true"
    >
      <Comp size={glyph} strokeWidth={2.2} />
    </span>
  );
}

/** 语义域 → 色调。设置页/任务台/全景台共用这一张表，保证同一概念的图标同色。 */
export const TONE_OF: Record<IconName, IconTone> = {
  /* 她本人 */
  home: "slate", overview: "slate",
  user: "teal", me: "rose", monitor: "slate", users: "teal", team: "teal", persona: "teal",
  brain: "violet", memory: "violet",
  /* 干活能力 */
  cpu: "blue", model: "blue",
  layers: "blue", capabilities: "blue",
  clock: "amber", timer: "amber", auto: "amber",
  /* 权限与扩展 */
  shield: "rose", safety: "rose",
  plug: "green", im: "green",
  pen: "violet", palette: "violet", look: "violet",
  folder: "amber", data: "amber",
  book: "slate", bookopen: "slate", info: "slate", about: "slate",
  settings: "slate", gear: "slate",
  /* 动作类：中性 */
  search: "slate", close: "slate", x: "slate", plus: "green", check: "green",
  trash: "rose", copy: "slate", send: "blue", play: "green", stop: "rose",
  archive: "slate", undo: "amber", pin: "amber", lock: "rose", at: "blue",
  refresh: "slate", download: "slate", upload: "slate", eye: "slate",
  external: "blue", filter: "slate", sort: "slate", more: "slate",
  chev: "slate", "chev-down": "slate", "chev-left": "slate", "chev-right": "slate",
  "chev-up": "slate", back: "slate",
  file: "slate", filetext: "slate", text: "slate", list: "slate",
  bell: "amber", warn: "amber", alert: "amber", "check-circle": "green",
  target: "blue", tag: "slate", cube: "blue", boxes: "blue", globe: "blue",
  megaphone: "orange", msg: "green", message: "green", network: "blue",
  bot: "violet", activity: "amber", gauge: "amber", "hard-drive": "slate",
  server: "slate", camera: "slate", volume: "slate", key: "rose",
  wifi: "green", sparkles: "violet", minimize: "slate", maximize: "slate",
  restore: "slate", winmin: "slate", winmax: "slate", winrestore: "slate",
  pkg: "blue", clip: "slate", term: "slate", table: "slate",
  diff: "slate",
  mail: "amber", cloud: "blue", webhook: "violet",
  doc: "slate", db: "blue", git: "slate",
};
