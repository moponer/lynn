/**
 * 对话流（群聊式渲染）。
 *
 * P1-#17② 渲染热修（2026-11-22）关键决策：
 *  1. 进度卡终态判定从"每张卡扫尾"改"每帧建一次表"（buildFinalIndexMap，./feed-window.ts）；
 *  2. 卡片行 JSX 抽成 memo(FeedRow)：props = card 引用 + 父层算好的原始布尔，
 *     delta 帧只重渲染变化的卡（upsertCard 不可变替换，未变卡引用稳定）；
 *  3. 调用方回调（尤其 Desk 的行内 onRefMenu）经 latest-ref 稳定化，不击穿行级 memo；
 *  4. 屏外卡由 CSS content-visibility 跳过布局/绘制（dispatch.css 的 .feed-item），零依赖。
 * 已知剩余耦合（如实记录）：Sheet.tsx 的 jobCards 行内派生仍每帧击穿 FeedView 级 memo
 * （不在本次授权范围）；QuietGroup 的 cards 数组每帧重建，memo 命不中，留原样。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import type { FeedCard, FeedMention, TurnState } from "../../shared/contract";
import { ChannelIcon } from "../components/ChannelIcon";
import { channelIconOf } from "../components/channel-icons";
import { Icon, type IconName } from "../components/Icon";
import { RichText } from "../components/RichText";
import { MemberAvatar } from "./MemberAvatar";
import { LYNN_LOGO_DATA_URI } from "./lynn-logo.generated";
import { FEED_MAX_VISIBLE, FEED_PAGE_SIZE, feedWindow, feedAwaitingLynn, nextVisibleCount, mergeSystemCards, buildFinalIndexMap } from "./feed-window";
import type { I18nKey } from "../../shared/i18n-strings";
import { voiceBadge } from "../../shared/member-voice";

/**
 * 滚动容器（参考 tether-ai 的 stick-to-bottom）：
 *  - 新卡 / 流式补字时自动贴底；
 *  - 用户主动上翻后不再抢滚动，回到底部附近才恢复跟随；
 *  - 换会话 / 换工单时强制回到底部。
 */
export function FeedScroller({ resetKey, children }: { resetKey?: string; children: React.ReactNode }) {
  const t = useT();
  const box = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  /** 只有用户自己滚过才算"上翻"；内容长高造成的离底不该被误判成主动上翻 */
  const userScroll = useRef(false);
  /** 是否离开了底部（只在跨过阈值时 setState，滚动过程不触发重渲染） */
  const awayRef = useRef(false);
  const [away, setAway] = useState(false);
  const markAway = useCallback((next: boolean) => {
    if (awayRef.current === next) return;
    awayRef.current = next;
    setAway(next);
  }, []);
  const toEnd = () => {
    const node = box.current;
    if (node) node.scrollTop = node.scrollHeight;
  };
  /** 回到底部：恢复跟随，并尊重系统"减少动态效果" */
  const jumpLatest = () => {
    stick.current = true;
    userScroll.current = false;
    markAway(false);
    const node = box.current;
    if (!node) return;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollTo({ top: node.scrollHeight, behavior: reduce ? "auto" : "smooth" });
  };
  // 换线程/换单：回到最新一条
  useLayoutEffect(() => {
    stick.current = true;
    userScroll.current = false;
    markAway(false);
    toEnd();
  }, [resetKey, markAway]);
  /**
   * 「暂停贴底跟随」（2026-11-17 P6-2 / 18 章 C4）。
   *
   * 原来的毛病：点「更早的往来」把 scrollTop 归零，但贴底跟随还开着——
   * 下一次内容变化又把你拽回底部，**展开历史等于没展开**。
   * 这里给滚动容器一个明确的"我主动去读历史了"的入口：关掉跟随，
   * 用户自己滚回底部时 onScroll 会重新打开（离底 <96px 就算回到底部）。
   *
   * 用 window 事件而不是 ref 传递：FeedScroller 与 FeedView 不是父子，
   * 为了一个开关去穿透几层 props 不划算，事件语义也更清楚。
   */
  useEffect(() => {
    const pause = () => {
      stick.current = false;
      userScroll.current = true;
      markAway(true);
    };
    window.addEventListener("lynn:feed-pause-follow", pause);
    return () => window.removeEventListener("lynn:feed-pause-follow", pause);
  }, [markAway]);
  // 每次渲染（含流式补字）都贴底；用户主动上翻过就不抢
  useLayoutEffect(() => {
    if (stick.current) toEnd();
  });
  // 内容异步长高（思考块流式补字/展开、字体落位、图片加载）时继续贴底
  useEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (!stick.current) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(toEnd);
    });
    // 容器高度固定，变的是里面那一列；换过子元素就重新挂观察
    const watchContent = () => {
      ro.disconnect();
      ro.observe(node.firstElementChild ?? node);
    };
    watchContent();
    const mo = new MutationObserver(watchContent);
    mo.observe(node, { childList: true });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  return (
    <div className="feed-frame">
      <div
        className="work feed-work"
        ref={box}
        data-feed-scroll=""
        onWheel={() => { userScroll.current = true; }}
        onTouchStart={() => { userScroll.current = true; }}
        onPointerDown={() => { userScroll.current = true; }}
        onKeyDown={() => { userScroll.current = true; }}
        onScroll={(e) => {
          const node = e.currentTarget;
          // 离底 96px 内算"还在看最新"：阈值太小会被长文高度变化误判成上翻
          if (node.scrollHeight - node.scrollTop - node.clientHeight < 96) {
            stick.current = true;
            userScroll.current = false;
            markAway(false);
          } else if (userScroll.current) {
            stick.current = false;
            markAway(true);
          }
        }}
      >
        {children}
        {/* 常驻 DOM、只切可见性（2026-11-22）：翻历史时淡入，回到底部淡出；
            隐藏态不可聚焦，键盘用户不会 Tab 到一个"回到底部"的空动作上。 */}
        <button
          type="button"
          className={`feed-jump${away ? " on" : ""}`}
          onClick={jumpLatest}
          title={t("feed.jumpLatest")}
          tabIndex={away ? 0 : -1}
          aria-hidden={!away}
        >
          <Icon name="chev-down" size="sm" />
          {t("feed.jumpLatest")}
        </button>
      </div>
    </div>
  );
}

/**
 * 思考块：与正文分开的一段。
 * 还没产出正文时默认展开（能看见她在想什么），正文一开始就自动收起；
 * 用户自己点过之后不再自动收（不跟用户抢控制权）。
 */
function ThinkingBlock({ text, live }: { text: string; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(live);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setOpen(live);
  }, [live]);
  if (!text.trim()) return null;
  return (
    <div className={`feed-think${open ? " open" : ""}`}>
      <button
        type="button"
        className="feed-think-h"
        aria-expanded={open}
        onClick={() => {
          touched.current = true;
          setOpen((v) => !v);
        }}
      >
        <Icon name="chev" size="sm" />
        <span className="k">{t("feed.thinking")}</span>
        <span className="hint">{live ? t("feed.inProgress") : t("feed.thinkChars", { n: text.trim().length })}</span>
      </button>
      {open && <p className="feed-think-body">{text}</p>}
    </div>
  );
}

/**
 * 长正文折叠（2026-11-15 重做）：
 *  - 收起 = 按块裁切（CSS 限高 + 底部渐隐），不再按 420 字硬切——
 *    硬切会把 Markdown 表格从半行切开，渲染出一张残表，那才是"展开后也不完整"的根源；
 *  - 展开 = 彻底解除限高：此前展开态被 `.feed-item.tool .feed-body` 的 320px 限高盖住
 *    （那条选择器更具体），点了「展开全文」还是半截、还看不到滚动条；
 *  - 双击正文即可展开 / 收起，按钮旁写明这条捷径（按钮本身也留着，键盘可达）。
 */
function FoldBody({ text }: { text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const long = text.length > 420;
  const toggle = () => setOpen((v) => !v);
  return (
    <div
      className={`feed-fold${long ? " long" : ""}${open ? " open" : ""}`}
      onDoubleClick={(e) => {
        if (!long) return;
        // 正文里的链接/开关有自己的双击语义（选中、打开），不跟它们抢
        if ((e.target as HTMLElement).closest("a, button, input, textarea")) return;
        toggle();
      }}
    >
      <div className="feed-body md-wrap">
        <RichText text={text} />
      </div>
      {long && (
        <div className="feed-fold-bar">
          <button type="button" className="feed-more" aria-expanded={open} onClick={toggle}>
            {open ? t("feed.foldLess") : t("feed.foldMore", { n: text.length })}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 派单卡的人话摘要（原型 B，2026-11-26）。
 *
 * 派单 body 是四段内部契约（【目标】【完成标准】【材料与位置】【限制】），
 * 展开后整篇铺在群里，像交接文档不像对话。这里只取【目标】第一句，
 * 拼成"让 X 去 Y"——和 speak 同口径。完整简报仍在 task.brief 与卷宗里。
 */
function DispatchBrief({ body, title }: { body: string; title: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const raw = String(body ?? "").trim();
  // 从【目标】段取第一句
  const m = /【目标】\s*([\s\S]*?)(?=【|$)/.exec(raw);
  const goal = (m?.[1] ?? "")
    .split(/(?<=[。！？\n])/)[0]
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const who = String(title ?? "")
    .replace(/^\s*@?([^\s·]+)/, "$1")
    .split("·")[0]
    .trim();
  const line = goal ? `让 ${who || "成员"} ${goal}` : `交给 ${who || "成员"} 处理`;
  return (
    <div className="dispatch-brief">
      <div className="feed-text">↳ {line}</div>
      <button type="button" className="feed-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? t("feed.foldLess") : t("feed.dispatchFull")}
      </button>
      {open && (
        <div className="feed-body md-wrap">
          <RichText text={raw} />
        </div>
      )}
    </div>
  );
}

/**
 * 技术细节折叠（原型 B，2026-11-26）：
 * 正文只显示人话（c.text），原始数据（c.detail）挂在这里，默认收起。
 * 用户看到干净的对话，需要核对时点"查看依据"展开。
 */
function DetailFold({ text }: { text?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  return (
    <details className="detail-fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("feed.detailToggle")}</summary>
      <div className="detail-fold-body md-wrap">
        <RichText text={raw} />
      </div>
    </details>
  );
}

/**
 * 风铃说话的精简呈现（原型 B，2026-11-26）。
 *
 * 用户："群是对话，不是交接文档。" 风铃的话此前走 FoldBody，只有 >420 字才折叠，
 * 于是 200 字的一段分析铺满屏，还常常复述成员刚说过的内容。
 * 这里只露**结论前两句**（到句号/分号为止，≤140 字），其余收进"展开"。
 * 完整正文仍在 card.text 里（复制、卷宗、回放都不受影响），只是不占对话的主视觉。
 */
function LynnBrief({ text }: { text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const raw = String(text ?? "").trim();
  if (!raw || raw.length <= 120) return <FoldBody text={raw} />;

  // 取前两句（中文句号/分号/换行），不切断词
  const parts = raw.split(/(?<=[。！？；\n])/).filter((s) => s.trim());
  const head = (parts.length > 1 ? parts.slice(0, 2).join("") : raw).trim().slice(0, 140);
  const trimmed = head.length < raw.length;
  return (
    <div className={`lynn-brief${open ? " open" : ""}`}>
      <div className="feed-body md-wrap">
        <RichText text={open ? raw : head} />
      </div>
      {trimmed && (
        <button type="button" className="feed-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("feed.foldLess") : t("feed.foldMore", { n: raw.length })}
        </button>
      )}
    </div>
  );
}

/**
 * 谁在说话：**一行**说完（2026-11-13）。
 *
 * 用户的对照是对的：飞书群、微信群一条消息只有「名字 + 时间」一行头，然后是正文。
 * 我们此前一条成员消息要占三行头——头像/名字/岗位/时间、徽标/标题/轮次、@提及，
 * 正文还没开始半屏就没了。现在合成一行：头像 · 名字 · 动作标签 · 做什么/多久 · 时间，
 * 岗位降级进 tooltip（它本来就和名字经常重复）。
 */
/**
 * 头像（2026-11-22）：群聊里每条消息左边（自己的在右边）挂一张脸。
 *  - 风铃 = 品牌 logo（不是铃铛图标——铃铛只是"通知"的通用符号，认不出是她）；
 *  - 成员 = 各自的人像；
 *  - 你 = 单人字形。
 */
function Face({
  kind,
  name,
  avatarId,
  size = 32,
}: {
  kind: "user" | "lynn" | "member";
  name?: string;
  avatarId?: string;
  size?: number;
}) {
  if (kind === "lynn") {
    return (
      <span className="lynn-avatar" style={{ width: size, height: size }} aria-hidden="true">
        <img src={LYNN_LOGO_DATA_URI} alt="" draggable={false} />
      </span>
    );
  }
  if (kind === "user") {
    return (
      <span className="fv-me" style={{ width: size, height: size }} aria-hidden="true">
        <Icon name="me" size="sm" />
      </span>
    );
  }
  return <MemberAvatar name={name ?? "成员"} avatarId={avatarId} size={size} />;
}

/**
 * 一行头：名字 · 语气 · 渠道 · 对谁（@/→）· 动作 · 时间。
 * 头像已挪到左侧头像槽（Face），这里只负责"谁、对谁、什么时候"。
 */
function Who({
  name,
  tone,
  meta,
  role,
  channel,
  voice,
  hint,
}: {
  name: string;
  tone: "user" | "lynn" | "system" | "tool" | "progress" | "member";
  /** 成员的语气（2026-11-20）：名字后面那枚小徽章，缺省/随岗位不画 */
  voice?: string;
  meta?: string;
  /** 外部渠道（飞书 / 钉钉 / 企微 / 微信 / QQ）：独立徽标，不塞进名字里 */
  channel?: string;
  /** 岗位（能力域）：一行头里跟在名字后面 */
  role?: string;
  /** 悬停时才给的完整说明（任务号 / 轮次 / 耗时）：不占群聊的一行头 */
  hint?: string;
}) {
  const title = hint || (role && role !== name ? `${name} · ${role}` : name);
  return (
    <div className={`fv-who ${tone}`}>
      <span className="fv-name" title={title}>
        {name}
      </span>
      {role && role !== name && <span className="fv-role">{role}</span>}
      {voice && <span className="fv-voice" title={voice}>{voiceBadge(voice)}</span>}
      {channel && <ChannelBadge source={channel} />}
      {meta && <span className="fv-time mono">{meta}</span>}
    </div>
  );
}

/**
 * 渠道徽标：外部 IM 来的消息挂在谁身上。
 *
 * 为什么是"品牌色胶囊 + 图标 + 名字"：
 *  · 名字行只有 42% 宽，但渠道只出现在用户消息上，右侧还有空间；
 *  · 图标负责"这是什么"，名字负责"哪个渠道"，比单字方块更好认；
 *  · 桌面端也统一显示，避免"你 你"这种重复。
 *
 * 六个渠道的品牌色是各自的官方色，不用语义色——用户认的是品牌。
 */
const CHANNEL_META: Record<string, { name: string; i18n?: I18nKey; color: string; icon: IconName }> = {
  // 内核写进 author.source 的是**给人看的中文名**（im-dsh-shapes.ts 的 channelLabel），
  // 不是渠道 id；这里按中文名建表。英文 id 只是兼容旧数据/未来调用。
  "桌面端": { name: "桌面端", i18n: "feed.channelDesktop", color: "#6F6D66", icon: "monitor" },
  "飞书": { name: "飞书", i18n: "im.feishuTitle", color: "#3370FF", icon: "msg" },
  "企业微信": { name: "企业微信", i18n: "im.wecom", color: "#2D7BFF", icon: "msg" },
  "钉钉": { name: "钉钉", i18n: "im.dingtalk", color: "#0089FF", icon: "msg" },
  "微信": { name: "微信", i18n: "im.weixin", color: "#07C160", icon: "msg" },
  "QQ": { name: "QQ", i18n: "im.qq", color: "#12B7F5", icon: "msg" },
};

const CHANNEL_ALIAS: Record<string, string> = {
  desktop: "桌面端",
  feishu: "飞书",
  wecom: "企业微信",
  "wecom-app": "企业微信",
  dingtalk: "钉钉",
  weixin: "微信",
  qq: "QQ",
};

/** 沙箱执行徽章（2026-11-19）：显示这条命令在哪个沙箱档跑、工作目录在哪 */
const SANDBOX_LABEL: Record<string, I18nKey> = {
  appcontainer: "feed.sandbox.appcontainer",
  restricted: "feed.sandbox.restricted",
  jobonly: "feed.sandbox.jobonly",
  off: "feed.sandbox",
};

function SandboxBadge({ sandbox }: { sandbox: NonNullable<FeedCard["sandbox"]> }) {
  const t = useT();
  const labelKey = SANDBOX_LABEL[sandbox.mode] ?? "feed.sandbox";
  const titleParts = [t("feed.sandbox.title").replace("{mode}", t(labelKey))];
  if (sandbox.cwd) titleParts.push(t("feed.sandbox.cwd").replace("{cwd}", sandbox.cwd));
  return (
    <span className={`feed-sandbox sandbox-${sandbox.mode}`} title={titleParts.join("\n")}>
      <Icon name="shield" size="sm" />
      {t(labelKey)}
    </span>
  );
}

function ChannelBadge({ source }: { source: string }) {
  const t = useT();
  const key = CHANNEL_ALIAS[source] ?? source;
  const meta: { name: string; i18n?: I18nKey; color: string; icon: IconName } =
    CHANNEL_META[key] ?? { name: key, color: "#7A808A", icon: "msg" };
  const label = meta.i18n ? t(meta.i18n) : meta.name;
  /**
   * 有真实品牌图标就用它（2026-11-22）：五个渠道原来全是同一枚方气泡，
   * 只靠颜色区分，认起来太慢。`ChannelIcon` 找不到时返回 null，
   * 这里退回通用字形——桌面端就是这种情况，它没有品牌。
   */
  const brand = channelIconOf(key);
  return (
    <span
      className="fv-chan"
      title={key === "桌面端" ? label : `${label} · ${t("feed.viaChannel")}`}
    >
      <span className="fv-chan-ic" style={{ color: meta.color }}>
        {brand ? <ChannelIcon channel={key} size={14} /> : <Icon name={meta.icon} size="sm" />}
      </span>
      <span className="fv-chan-name">{label}</span>
    </span>
  );
}

/**
 * 群里点名：这条消息 @ 了谁。
 * 定向诉求不能只藏在正文里——用户要一眼看见"这话是对谁说的"。
 * pending = 这条 @ 还没人接（等风铃）：标出来，别让人干等。
 */
function Mentions({
  mentions,
  pending,
  text,
}: {
  mentions?: FeedMention[];
  pending?: boolean;
  /** 正文里已经写了 @某人 的，不再在气泡上方重复一枚同名 chip */
  text?: string;
}) {
  const t = useT();
  const body = String(text ?? "");
  const shown = (mentions ?? []).filter((m) => !body.includes(`@${m.name}`));
  if (!shown.length && !pending) return null;
  return (
    <div className="feed-at">
      {shown.map((m) => (
        <span className="at-chip" key={`${m.kind}:${m.name}`}>
          <Icon name="users" size="sm" />
          {m.kind === "lynn" ? t("feed.toLynn") : m.name}
        </span>
      ))}
      {pending && <span className="at-pending">{t("feed.awaitLynn")}</span>}
    </div>
  );
}

/**
 * 跟踪进度按步骤逐行排，最新一行落在最下面。
 *
 * 2026-11-13：跑到后期一张进度卡能铺七八行，把整段对话顶下去。
 * 默认只留**最新一步**，要复盘再展开——进度是"她现在在哪"，不是工作日志。
 */
function TrackLines({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const lines = String(text ?? "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return null;
  const many = lines.length > 2;
  const last = lines.length - 1;
  const shown = open || !many ? lines.map((line, i) => ({ line, now: i === last })) : [{ line: lines[last], now: true }];
  return (
    <>
      <ol className="track-lines">
        {shown.map((s, i) => (
          <li className={`track-line${s.now ? " now" : ""}`} key={i}>
            <span className="track-dot" />
            <span className="track-text">{s.line}</span>
          </li>
        ))}
      </ol>
      {many && (
        <button type="button" className="feed-more" onClick={() => setOpen((v) => !v)}>
          {open ? "只看最新一步" : `展开全部 ${lines.length} 步`}
        </button>
      )}
    </>
  );
}

function fmtBytes(n?: number): string {
  if (!n) return "";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`;
}

const BADGE_ICON: Record<string, IconName> = {
  进度: "target", 回报: "pkg", 派单: "send", 组队: "users", 审查: "check",
  顾问: "eye", 汇报: "clip", "需要你拍板": "warn", 工具: "term", 已拦截: "shield",
  出站: "globe", 提醒: "clock", 心跳: "clock", 记忆: "brain",
  已停止: "x", 未完成: "warn", 崩溃: "warn", 放行: "check",
  // 成员的中途发言（2026-11-16）：进展=在推、结论=想清了、疑问=要人答、风险=前提有问题
  进展: "target", 结论: "check", 疑问: "info", 风险: "warn",
};

/**
 * 五种声音：你 / 风铃 / 系统 / 工具 / 成员进度。
 * 正文一律走 Markdown（标题、列表、表格、代码块），纯文本直出只会出现在思考块里。
 * 群聊式渲染（2026-11-22 定稿）：人话与有作者的动作卡都走"头像 + 一行头 + 气泡"，
 * 系统提示是居中胶囊，纯机器事件收进「过程」折叠行——三者不互相抢位置。
 */
/**
 * 群聊式分组（2026-11-22）：相邻、同一说话人的**消息**合并成一组——
 * 头像 / 名字 / 时间只在这组第一条上出现，后续消息只画正文。
 * 飞书、微信群都是这样：一屏看到的是一段段对话，而不是每条都重抄一遍名字与时间。
 * 工具卡与系统提示各自是独立事件，不参与合并（合并会把不同事件糊成一条）。
 */
function isMessageCard(c: FeedCard): boolean {
  return c.kind === "user" || c.kind === "lynn" || Boolean(c.author);
}
/** 只合并"同一渲染族"：动作卡有引用/回报结构，不跟纯文本消息糊成一条 */
function familyOf(c: FeedCard): "text" | "talk" {
  return c.kind === "tool" ? "talk" : "text";
}
/**
 * 说话人按"人"分组，不按语义徽标分组（2026-11-22 修订）。
 * 此前把 badge 也编进 key：同一个顾明连着说「进展 / 结论 / 疑问」时，
 * 三条各画一次头像、名字、时间，读起来像三份日志而不是一个人连续说话。
 * jobId 仍然参与：同一个人在不同工单之间切换时不该并成一组。
 */
function speakerKey(c: FeedCard): string {
  if (c.author?.kind === "member") return `member:${c.author.name ?? ""}:${c.jobId ?? ""}`;
  if (c.kind === "user") return `user:${c.author?.source ?? "desktop"}`;
  if (c.kind === "lynn") return `lynn:${c.author?.name ?? "lynn"}`;
  if (c.kind === "tool" && c.author?.kind === "lynn") return `lynn:${c.author.name ?? "lynn"}:${c.jobId ?? ""}`;
  return "";
}
function isContinuation(prev: FeedCard | undefined, cur: FeedCard): boolean {
  if (!prev || !isMessageCard(prev) || !isMessageCard(cur)) return false;
  if (familyOf(prev) !== familyOf(cur)) return false;
  // 时间分隔线（>=10 分钟）同时是分组的断点：跨过一条时间线还沿用上一条的头像/名字，
  // 读起来会像"刚说完又立刻接上"，但实际已经过了一刻钟。
  if (gapMinutes(prev.createdAt, cur.createdAt) >= 10) return false;
  const a = speakerKey(prev);
  return Boolean(a) && a === speakerKey(cur);
}

type Grp = "single" | "top" | "middle" | "bottom";
/** 组内位置的类名（字面量，便于设计 lint 的死类名检查识别） */
const GRP_CLASS: Record<Grp, string> = {
  single: "grp-single",
  top: "grp-top",
  middle: "grp-middle",
  bottom: "grp-bottom",
};
/** 四态分组（2026-11-22）：一组连续同人消息里，第一条 top、中间 middle、最后 bottom、独条 single。
 *  头部/头像只画在 top/single 上；气泡本身仍各自完整（靠近头像的那只角收小），
 *  组内靠 6px 间距成段，不把三条糊成一整块灰板。 */
function groupOf(prev: FeedCard | undefined, cur: FeedCard, next: FeedCard | undefined): Grp {
  const samePrev = isContinuation(prev, cur);
  const sameNext = Boolean(next) && isContinuation(cur, next as FeedCard);
  if (samePrev && sameNext) return "middle";
  if (samePrev) return "bottom";
  if (sameNext) return "top";
  return "single";
}

/**
 * 低信号"过程卡"（2026-11-22）：进度 / 出站审计 / 工具调用 / 放行 / 已拦截 / 记忆 / 提醒
 * 这类机器事件，在群聊里不该占一整张卡，收进一条「过程 · N 条」可展开行。
 * 系统消息不在这里——它们改成"居中系统提示行"（见下方 .feed-sys-*），
 * 错误（code）与需要用户点按钮的（action）永远单独可见，绝不折叠。
 */
const QUIET_BADGES = new Set(["进度", "出站", "工具", "放行", "已拦截", "记忆", "提醒", "心跳", "组队"]);
function isQuietCard(c: FeedCard): boolean {
  if (c.code || (c.action && c.action !== "none")) return false;
  if (c.report || c.artifacts?.length) return false;
  if (c.author) return false;
  if (c.kind === "tool") {
    return c.badge === undefined ? !c.jobId || QUIET_BADGES.has(c.badge ?? "") : QUIET_BADGES.has(c.badge);
  }
  return false;
}

type FeedRowSpec =
  | { t: "card"; card: FeedCard; i: number }
  | { t: "quiet"; cards: FeedCard[]; i: number }
  | { t: "job"; jobId: string; label: string; i: number }
  | { t: "time"; label: string; i: number };

/** "HH:MM" → 分钟数（解析不了给 NaN） */
function minutesOf(at: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(at ?? ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}
/** 两条消息相隔多少分钟（跨午夜按 24h 回绕） */
function gapMinutes(prev: string, cur: string): number {
  const a = minutesOf(prev);
  const b = minutesOf(cur);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return (b - a + 1440) % 1440;
}

/**
 * 历史卡现场清洗（原型 B，2026-11-26）：
 * 老卡落盘时 body 是四段简报/长分析原文、没有 detail 字段，界面直接铺全文。
 * 这里在渲染前把"任务契约"类卡转成一句人话 + detail，旧卡也立刻变干净。
 * 只处理命中契约特征且无 detail 的卡，其它卡零开销（同一引用返回）。
 */
function humanizeCardForRender(c: FeedCard): FeedCard {
  // 流式卡不动（正在补字，清洗会打断）
  if (c.streaming) return c;
  const raw = String(c.text ?? c.body ?? "").trim();
  if (c.detail || raw.length <= 200) return c;

  // 任务契约：抽【目标】一句
  if (/任务契约|【目标】[\s\S]*【完成标准】/.test(raw)) {
    const goal = /【目标】\s*([\s\S]*?)(?=【|$)/.exec(raw)?.[1]?.trim().slice(0, 60) ?? "";
    const who = String(c.title ?? "").split("·")[0].replace(/^@/, "").trim() || "成员";
    return { ...c, text: goal ? `让 ${who} ${goal}` : `交给 ${who} 处理`, detail: raw };
  }

  // 其它长文（验收分析/还差什么/大段回报）：只留第一句人话，全文进 detail
  const first = raw.split(/(?<=[。！？；\n])/).find((s) => s.trim())?.trim() ?? raw;
  return { ...c, text: first.slice(0, 80), detail: raw };
}

function buildRows(cards: readonly FeedCard[], jobTitles?: Record<string, string>): FeedRowSpec[] {
  const rows: FeedRowSpec[] = [];
  let run: FeedCard[] = [];
  let runStart = -1;
  let lastAt = "";
  /** 任务线分割（Stage 3）：同一 jobId 的卡算一条线，切换时插一条细分隔。
      只在"这条线至少 2 张卡"时才插，避免每张零散卡都头顶一条分割线。 */
  const jobCount = new Map<string, number>();
  for (const c of cards) if (c.jobId) jobCount.set(c.jobId, (jobCount.get(c.jobId) ?? 0) + 1);
  let prevJobId: string | undefined;
  const flush = () => {
    if (run.length) rows.push({ t: "quiet", cards: run, i: runStart });
    run = [];
    runStart = -1;
  };
  cards.forEach((rawCard, i) => {
    const c = humanizeCardForRender(rawCard);
    // 时间分隔（2026-11-22）：距上一条超过 10 分钟，插一条居中时间线（飞书同款）
    if (lastAt && gapMinutes(lastAt, c.createdAt) >= 10) {
      flush();
      rows.push({ t: "time", label: c.createdAt, i });
    }
    lastAt = c.createdAt;
    // 任务线分割：进入一条新线（且该线 ≥2 张卡）时先画线头
    if (c.jobId && c.jobId !== prevJobId && (jobCount.get(c.jobId) ?? 0) >= 2) {
      flush();
      rows.push({ t: "job", jobId: c.jobId, label: jobTitles?.[c.jobId] ?? c.jobId, i });
    }
    prevJobId = c.jobId;
    if (isQuietCard(c)) {
      if (!run.length) runStart = i;
      run.push(c);
    } else {
      flush();
      rows.push({ t: "card", card: c, i });
    }
  });
  flush();
  return rows;
}

/**
 * hover 操作条（2026-11-22，对齐飞书）：鼠标移到消息上才浮出，不占布局。
 * 只放真能用的动作：复制原文 / 复制为引用（> 前缀），不摆装饰按钮。
 */
function MsgActions({ text }: { text?: string }) {
  const t = useT();
  const body = String(text ?? "").trim();
  if (!body) return null;
  const copy = (value: string) => {
    try {
      void navigator.clipboard?.writeText(value);
    } catch {
      /* 剪贴板不可用就算了 */
    }
  };
  return (
    <div className="msg-acts">
      <button type="button" className="msg-act" title={t("feed.copy")} onClick={() => copy(body)}>
        {t("feed.copy")}
      </button>
      <button
        type="button"
        className="msg-act"
        title={t("feed.quoteCopy")}
        onClick={() => copy(body.split(/\r?\n/).map((l) => `> ${l}`).join("\n"))}
      >
        {t("feed.quoteCopy")}
      </button>
    </div>
  );
}

/** 过程卡折叠块：默认收起，只有里面有"正在跑"的进度卡时才展开。 */
function QuietGroup({ cards, runningIds }: { cards: FeedCard[]; runningIds?: string[] }) {
  const t = useT();
  const last = cards[cards.length - 1];
  const live = cards.some((c) => c.badge === "进度" && c.jobId != null && runningIds?.includes(c.jobId) === true);
  const latest = String(last.text ?? last.title ?? last.body ?? "").replace(/\s+/g, " ").trim().slice(0, 64);
  return (
    <details className={`feed-quiet${live ? " live" : ""}`} open={live}>
      <summary>
        <Icon name="term" size="sm" />
        <span className="feed-quiet-k">{t("feed.activity")}</span>
        <span className="feed-quiet-n">{t("feed.activityCount", { n: cards.length })}</span>
        {latest && <span className="feed-quiet-latest">{latest}</span>}
        <span className="fv-time mono">{last.createdAt}</span>
      </summary>
      <div className="feed-quiet-list">
        {cards.map((c) => {
          const label = c.kind === "system" ? c.title ?? "" : c.badge ?? "";
          // 工具卡的标题里常带内部任务号（"林工 · task-x-1"）：折叠行里也不摆给用户看
          const title =
            c.kind === "tool"
              ? String(c.title ?? "")
                  .replace(/\s*[·-]\s*task-[a-z0-9]+-\d+\s*$/i, "")
                  .trim()
              : "";
          const detail = c.text ?? c.body ?? c.title ?? "";
          const line = c.kind === "tool" ? [title, detail].filter(Boolean).join(" · ") : detail;
          return (
            <div className="feed-quiet-line" key={c.id}>
              {label && <span className="feed-quiet-badge">{label}</span>}
              <span className="feed-quiet-text">{line}</span>
              <span className="fv-time mono">{c.createdAt}</span>
            </div>
          );
        })}
      </div>
    </details>
  );
}

// 窗口相关的常量与纯函数都在 ./feed-window.ts（P6-2 抽出去的：C1/C2/C3/C5 都在那里）

/**
 * 「正在输入」行（2026-11-22）：群里有人接话时，底部先冒一行呼吸的三点。
 * 它只在风铃还没开口时出现——气泡一旦进入流式，光标与思考块已经在说同一件事。
 */
function TypingRow() {
  const t = useT();
  return (
    <div className="feed-item msg lynn typing" role="status" aria-live="polite">
      <div className="msg-av">
        <Face kind="lynn" />
      </div>
      <div className="msg-body">
        <div className="msg-typing">
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="typing-text">
            <b>{t("feed.toLynn")}</b> {t("feed.typing")}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * 单卡行（P1-#17② 渲染热修，2026-11-22）：从 FeedViewInner 的 rows.map 内联 JSX 抽出。
 *
 * 为什么抽：流式期每 80ms 全量 reconcile，此前每张卡的 JSX 每帧都重跑一遍
 * （最贵的是 RichText 的 Markdown 重解析）。抽出后 memo + props 收敛：
 *  · card 是引用——upsertCard 只把变化的卡换成新对象，其余卡引用不变；
 *  · grp/cont/pending/live/sameJob 全是父层算好的原始布尔/枚举，
 *    不传 mergedVisible/runningIds/finalIndexMap 这类每帧新引用的东西；
 *  · 三个回调是稳定化包装（见 FeedViewInner 里的 latest-ref 注）。
 * 于是 delta 帧只重渲染流式卡本身与邻接关系变化的行。
 *
 * 时间分隔线与过程折叠段不走这里：前者是单个 div（廉价到不值得 memo），
 * 后者的 cards 数组每帧被 buildRows 重建、memo 命不中——如实留原样，不假装优化了。
 */
const FeedRow = memo(function FeedRow({
  card: c,
  grp,
  cont,
  pending,
  live,
  sameJob,
  onAction,
  onPreview,
  onRefMenu,
}: {
  card: FeedCard;
  /** 组内位置（父层按邻接卡算好） */
  grp: Grp;
  /** 同一说话人的延续：不画一行头/头像 */
  cont: boolean;
  /** 这条 @ 还没人接（user 卡） */
  pending: boolean;
  /** 进度卡仍在跑（外部 running ∧ 后面没有终态卡） */
  live: boolean;
  /** 与上一张同工单工具卡视觉成组 */
  sameJob: boolean;
  onAction: (card: FeedCard) => void;
  onPreview: (taskId: string, ref: string) => void;
  onRefMenu: (taskId: string, ref: string, label: string, x: number, y: number) => void;
}) {
  const t = useT();
    if (c.kind === "user") {
      // 桌面端不标渠道（"你 桌面端"是废话）；只有外部渠道才标，本机/手机才分得清
      const src = c.author?.source;
      const extChannel = src && src !== "desktop" && src !== "桌面端" ? src : undefined;
      return (
        <div className={`feed-item msg me ${GRP_CLASS[grp]}${cont ? " cont" : ""}`}>
          <MsgActions text={c.text} />
          <div className="msg-av">
            <Face kind="user" />
          </div>
          <div className="msg-body">
            {/* 外部渠道来的消息要标出来（P20-1）：否则手机问的和本地敲的分不清。 */}
            {!cont && (
              <Who
                name={t("feed.you")}
                tone="user"
                channel={extChannel}
                meta={c.meta || c.createdAt}
              />
            )}
            <Mentions mentions={c.mentions} pending={pending} text={c.text} />
            <div className={`chat-bubble me feed-text ${GRP_CLASS[grp]}`}>
              <RichText text={c.text ?? ""} />
              {c.meta && <span className="feed-meta mono">{c.meta}</span>}
            </div>
          </div>
        </div>
      );
    }
    if (c.kind === "lynn") {
      return (
        <div className={`feed-item msg lynn ${GRP_CLASS[grp]}${cont ? " cont" : ""}`}>
          <MsgActions text={c.text} />
          <div className="msg-av">
            <Face kind="lynn" />
          </div>
          <div className="msg-body">
            {!cont && (
              <Who name={c.author?.name ?? t("feed.toLynn")} tone="lynn" meta={c.createdAt} />
            )}
            <Mentions mentions={c.mentions} text={c.text} />
            {c.thinking && <ThinkingBlock text={c.thinking} live={Boolean(c.streaming) && !(c.text ?? "").trim()} />}
            <div className={`chat-bubble feed-text ${GRP_CLASS[grp]}`}>
              {/* 流式时用 RichText + 光标；说完若还很长，折叠成"展开全文"——
                  群是对话不是文档（2026-11-25）：长回复默认只露前面一段。 */}
              {c.streaming ? (
                <>
                  <RichText text={c.text ?? ""} streaming />
                  <span className="caret" />
                </>
              ) : (
                <LynnBrief text={c.text ?? ""} />
              )}
              <DetailFold text={c.detail} />
            </div>
          </div>
        </div>
      );
    }
    if (c.kind === "system") {
      /**
       * 系统消息 → 居中的"系统提示行"（2026-11-22，对齐飞书/微信群）：
       * 不再占一张带头像/名字/时间的卡，而是像微信群那句"某某拍了拍你"——
       * 居中的浅底小胶囊：图标 + 类别 + 正文。工整、克制，不跟人话抢位置。
       * 授权 / 错误用朱砂色，提示用户这里要动手；其余用中性灰。
       */
      const tone = c.systemTone ?? (c.code ? "error" : "notice");
      const meta = SYSTEM_META[tone];
      const label = c.title ?? t(meta.key);
      const body = (c.text ?? "").trim();
      return (
        <div className={`feed-item system tone-${tone}${c.code ? " bad" : ""}`}>
          <div className="feed-sys-line" title={`${label} · ${c.createdAt}`}>
            <span className="feed-sys-pill">
              <Icon name={meta.icon} size="sm" />
              <span className="feed-sys-k">{label}</span>
              {body && body !== label && (
                <span className="feed-sys-text md-wrap">
                  <RichText text={body} />
                </span>
              )}
            </span>
            {c.action && c.action !== "none" && (
              <button type="button" className="feed-action" onClick={() => onAction(c)}>
                {t(ACTION_KEY[c.action as Exclude<NonNullable<FeedCard["action"]>, "none">])}
              </button>
            )}
          </div>
        </div>
      );
    }
    // tool：进度 / 回报 / 拦截 / 派单…都用同一张卡，但记号与正文形态不同
    const badge = c.badge ?? "工具";
    const progress = badge === "进度";
    // 群里有作者的动作卡 = 群里的一次发言（成员的交付、风铃的调度）：一条聊天消息 + 头像
    if (c.author) {
      const a = c.author;
      const speaker = a.name ?? (a.kind === "member" ? "成员" : a.kind === "lynn" ? "风铃" : "系统");
      /**
       * 标题里常把「谁 + 动作」又写一遍（"代码审计员 回报 · task-x"），
       * 而这两件事一行头已经说了 → 剥掉前缀，只留真正的新信息（任务号/多久）。
       */
      let what = (c.title ?? "").trim();
      if (what.startsWith(speaker)) what = what.slice(speaker.length).trim();
      if (badge && what.startsWith(badge)) what = what.slice(badge.length).trim();
      what = what.replace(/^[·\-—:：\s]+/, "");
      // 2026-11-22：剥完前缀若只剩内部任务号（task-xxxx-N），不摆给用户看——那是技术噪音。
      if (/^task-[a-z0-9]+-\d+$/i.test(what)) what = "";
      // 任务号 / 轮次 / 耗时只进悬停提示，不当正文摆出来（2026-11-24 用户："去掉噪音"）。
      const hint = [speaker, what, c.jobId, c.meta].filter(Boolean).join(" · ");
      // 正文只有 @某人（或空）＝没有信息量：退回动作标题（what），别再铺一张几乎空白的大卡。
      const bodyRaw = String(c.body ?? "").trim();
      const bodyIsTrivial = bodyRaw === "" || /^(@[^\s@]+\s*)+$/.test(bodyRaw);
      return (
        <div
          className={`feed-item msg talk author-${a.kind} ${GRP_CLASS[grp]}${cont ? " cont" : ""}`}
          data-badge={badge}
        >
          <MsgActions text={c.body ?? c.title} />
          <div className="msg-av">
            <Face
              kind={a.kind === "member" ? "member" : "lynn"}
              name={speaker}
              avatarId={a.avatarId}
            />
          </div>
          <div className="msg-body">
            {!cont && (
              <Who
                name={speaker}
                tone={a.kind === "member" ? "member" : a.kind === "lynn" ? "lynn" : "system"}
                meta={c.createdAt}
                hint={hint}
              />
            )}
            <div className={`chat-bubble talk feed-text ${GRP_CLASS[grp]}`}>
              {c.progress ? (
                <ProgressBlock progress={c.progress} />
              ) : c.report ? (
                <ReportBlock card={c} onPreview={onPreview} onRefMenu={onRefMenu} />
              ) : a.kind === "member" && badge === "回报" && c.body && !bodyIsTrivial ? (
                <MemberReportBrief card={c} onPreview={onPreview} onRefMenu={onRefMenu} />
              ) : c.artifacts?.length ? (
                <>
                  <ReportBlock card={c} onPreview={onPreview} onRefMenu={onRefMenu} />
                  {!bodyIsTrivial ? <FoldBody text={c.body ?? ""} /> : null}
                </>
              ) : !bodyIsTrivial ? (
                <FoldBody text={c.body ?? ""} />
              ) : what ? (
                <span className="feed-text">{what}</span>
              ) : null}
              <DetailFold text={c.detail} />
            </div>
          </div>
        </div>
      );
    }
    return (
      <details
        className={`feed-item tool${progress ? " progress" : ""}${live ? " live" : ""}${sameJob ? " same-job" : ""}`}
        data-badge={badge}
        /* 2026-11-24：机器日志默认收起（未完成/崩溃等一大段报错不再糊在对话里），
           进度/汇报仍默认展开；点摘要即可展开。 */
        open={live || progress || badge === "汇报"}
      >
        <summary>
          <span className="feed-badge">
            {live && <span className="live-dot" aria-hidden />}
            <Icon name={BADGE_ICON[badge] ?? "term"} size="sm" />
            {badge}
            {c.count && c.count > 1 ? ` ×${c.count}` : ""}
          </span>
          {/* 2026-11-22：标题里的内部任务号（"林工 · task-xxx-1"）不摆给用户，只留成员名 */}
          <span className="feed-title">{String(c.title ?? "").replace(/\s*[·-]\s*task-[a-z0-9]+-\d+\s*$/i, "").trim()}</span>
          {c.sandbox && <SandboxBadge sandbox={c.sandbox} />}
          {c.meta && <span className="feed-meta mono">{c.meta}</span>}
          {live && <span className="feed-live-text">{t("feed.live")}</span>}
        </summary>
        {c.members && c.members.length > 0 && (
          <div className="feed-members">
            {c.members.map((m) => (
              <span className="feed-member" key={m.name} title={`${m.name} · ${m.role}`}>
                <MemberAvatar name={m.name} avatarId={m.avatarId} size={24} />
                <span>{m.name}</span>
              </span>
            ))}
          </div>
        )}
        {c.report ? (
          <ReportBlock card={c} onPreview={onPreview} onRefMenu={onRefMenu} />
        ) : progress ? (
          <TrackLines text={c.body ?? ""} />
        ) : badge === "派单" && c.body ? (
          // 派单卡（原型 B）：四段简报是内部契约，不该铺在群里。
          // 展开只给一句人话："让 谁 去 做什么"，全文仍在卷宗/task.brief 里。
          <DispatchBrief body={c.body ?? ""} title={String(c.title ?? "")} />
        ) : (c.text || c.body) ? (
          // 人话/详情分流（原型 B）：c.text 是清洗后的主文本，c.body 是原文兜底。
          <FoldBody text={c.text || c.body || ""} />
        ) : null}
        <DetailFold text={c.detail} />
      </details>
    );
});

function FeedViewInner({
  cards,
  empty,
  onAction,
  collapseHistory,
  runningIds,
  onPreview,
  onRefMenu,
  turn,
  jobTitles,
}: {
  cards: FeedCard[];
  empty?: React.ReactNode;
  onAction?: (card: FeedCard) => void;
  /** 回合聚焦：默认只展开"你最近一次说话"之后的往来，更早的收进一条折叠行 */
  collapseHistory?: boolean;
  /** 真正在跑的任务 id（desk.running）：进度卡据此亮起"执行中"脉冲 */
  runningIds?: string[];
  /** 汇报卡上的产物：点一下进内置预览（taskId 取自卡片的 jobId） */
  onPreview?: (taskId: string, ref: string) => void;
  /** 右键产物：打开所在目录 / 复制路径（2026-11-13） */
  onRefMenu?: (taskId: string, ref: string, label: string, x: number, y: number) => void;
  /** 本轮回合：还没开口时在群底显示「正在输入」，别让人对着静屏等 */
  turn?: TurnState;
  /** 任务线分割（Stage 3）：jobId → 工单标题，用于画"任务线"线头 */
  jobTitles?: Record<string, string>;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [visibleCount, setVisibleCount] = useState(FEED_PAGE_SIZE);
  const t = useT();
  /**
   * 回调稳定化（P1-#17②）：调用方的 onRefMenu 是行内箭头函数（Desk.tsx），每帧新引用——
   * 直接传给 memo(FeedRow) 会让行级缓存每帧失效。用 latest-ref 持最新回调，
   * 对外暴露引用永久稳定的包装：调到的永远是最新回调（行为不变），引用不再随帧变（memo 能命中）。
   * onAction/onPreview 在调用方已是 useCallback，一并稳定化是不怕调用方将来退化。
   * 渲染期写 ref 存的是 prop 回调：即使某次渲染被丢弃，下一次提交也会再覆盖，无副作用。
   */
  const actionRef = useRef(onAction);
  const previewRef = useRef(onPreview);
  const refMenuRef = useRef(onRefMenu);
  actionRef.current = onAction;
  previewRef.current = onPreview;
  refMenuRef.current = onRefMenu;
  const handleAction = useCallback((card: FeedCard) => actionRef.current?.(card), []);
  const handlePreview = useCallback((taskId: string, ref: string) => previewRef.current?.(taskId, ref), []);
  const handleRefMenu = useCallback(
    (taskId: string, ref: string, label: string, x: number, y: number) => refMenuRef.current?.(taskId, ref, label, x, y),
    [],
  );
  /**
   * 窗口计算全部交给纯函数 `feedWindow`（P6-2）。
   *
   * 组件只留一行 useMemo：依赖是 (cards, collapseHistory, showHistory, visibleCount)，
   * 别的一概不参与——这样 C3（每帧从尾扫）与 C5（渲染内现算）都不再随渲染跑，
   * 而且那份逻辑现在可以被单测钉住（项目还没有 RTL）。
   */
  const win = useMemo(
    () => feedWindow(cards, { collapseHistory, showHistory, visibleCount }),
    [cards, collapseHistory, showHistory, visibleCount],
  );
  /**
   * 渲染前先合并连续系统消息（2026-11-20）：心跳/公告/清理连着来两三条时，
   * 每条各占一行会把真正的对话挤没。合并只改"怎么显示"，不动 cards 本身
   * （分页/折叠/awaitingLynn 仍按原始卡片算）。
   */
  const mergedVisible = useMemo(() => mergeSystemCards(win.visible), [win.visible]);
  /** 把"过程卡"连续段折成一条可展开行，其余卡片逐条渲染（2026-11-22 群聊化）。 */
  const rows = useMemo(() => buildRows(mergedVisible, jobTitles), [mergedVisible, jobTitles]);
  /**
   * F1 终态索引表（P1-#17②）：jobId → 该 job 最后一张非"进度"卡的下标。
   * 此前每张进度卡 mergedVisible.slice(i+1).some(...)——每帧每卡扫尾，O(n²)；
   * 现在每帧建一次表 O(n)，行内查表 O(1)。语义与原扫描逐条等价（见 feed-window.ts 头注）。
   */
  const finalIndex = useMemo(() => buildFinalIndexMap(mergedVisible), [mergedVisible]);
  const { historyCount, base, capped, moreAvailable } = win;
  /**
   * "这条 @ 还没人接"必须基于**全量 cards**判定（2026-11-19 修 F4）。
   *
   * 之前传 `visible`：若"风铃已回应"的那张卡因为折叠/分页/400 上限被切出窗口，
   * answered 永远为 false → 那条 @ 一直挂着"等风铃"红标，用户以为消息丢了。
   * 全量扫描还与内核 pendingMentions（同样扫全量 feed）口径一致。
   */
  const awaitingLynn = useMemo(() => feedAwaitingLynn(cards), [cards]);
  /**
   * 「正在输入」只在两件事同时成立时出现：
   *  · 本轮 busy（她真的在接话）；
   *  · 群里最后一条还是你说的，且没有任何流式中的风铃消息——
   *    一旦她的气泡出现，思考块/光标已经能表达"在写"，再加一行就是重复。
   */
  const lastCard = cards[cards.length - 1];
  const streamingNow = cards.some((c) => Boolean(c.streaming));
  const typing = Boolean(turn?.busy) && !streamingNow && lastCard?.kind === "user";
  if (cards.length === 0) return <div className="feed-empty">{empty ?? "还没有往来。"}</div>;
  return (
    <div className="feed">
      {historyCount > 0 && !showHistory && (
        <button
          type="button"
          className="feed-history"
          onClick={() => {
            setShowHistory(true);
            // 展开是要**读历史**：先明确暂停贴底跟随，否则下一次内容变化就把刚翻出来的内容拽回底部
            window.dispatchEvent(new Event("lynn:feed-pause-follow"));
            requestAnimationFrame(() => {
              const node = document.querySelector<HTMLElement>("[data-feed-scroll]");
              if (node) node.scrollTop = 0;
            });
          }}
        >
          {t("feed.earlier", { n: historyCount })}
        </button>
      )}
      {moreAvailable > 0 && (
        <button
          type="button"
          className="feed-history"
          onClick={() => {
            // C2：步进有上限，否则翻几次历史就把整段历史挂进 DOM，流式期每帧重排整棵树
            setVisibleCount((count) => nextVisibleCount(count));
            // 同上：补回更早的内容也是"读历史"，先暂停贴底跟随
            window.dispatchEvent(new Event("lynn:feed-pause-follow"));
            requestAnimationFrame(() => {
              const node = document.querySelector<HTMLElement>("[data-feed-scroll]");
              if (node) node.scrollTop = 0;
            });
          }}
        >
          {t("feed.earlier", { n: Math.min(FEED_PAGE_SIZE, moreAvailable) })}
        </button>
      )}
      {capped && base.length > visibleCount && (
        // 到上限了要**说出来**：不给按钮却也不解释，用户只会以为界面坏了
        <div className="feed-history feed-history-cap">
          {t("feed.capped", { n: FEED_MAX_VISIBLE })}
        </div>
      )}
      {rows.map((row) => {
        // 时间分隔线
        if (row.t === "time") {
          return (
            <div className="feed-time" key={`time-${row.i}`}>
              {row.label}
            </div>
          );
        }
        // 过程卡折叠段：一条「过程 · N 条」，人话消息之间不再被机器事件切碎。
        if (row.t === "quiet") {
          return <QuietGroup cards={row.cards} runningIds={runningIds} key={`quiet-${row.cards[0].id}`} />;
        }
        // 任务线线头（Stage 3）：清晰标出"从这里开始是另一张单的事"
        if (row.t === "job") {
          return (
            <div className="feed-jobline" key={`job-${row.jobId}-${row.i}`}>
              <span className="feed-jobline-k">{t("feed.jobLine")}</span>
              <span className="feed-jobline-v" title={row.label}>
                {row.label}
              </span>
            </div>
          );
        }
        const c = row.card;
        const i = row.i;
        /**
         * 群聊分组：同一个人连着说的几条，只在第一条上画头像/名字/时间，
         * 气泡按"组内位置"收圆角（top/middle/bottom/single）——读起来是一段话。
         * P1-#17②：邻接派生留在父层，结果以原始值传给 memo(FeedRow)。
         */
        const prevCard = mergedVisible[i - 1];
        const nextCard = mergedVisible[i + 1];
        const grp = groupOf(prevCard, c, nextCard);
        const cont = grp === "middle" || grp === "bottom";
        /**
         * F1 终态判定（2026-11-19；P1-#17② 改查表）：进度卡的"执行中"不能只看外部 desk.running——
         * 任务结束时 running 移除有滞后。两者取与：外部 running 里有它 且 本卡之后还没出现该 job 的终态卡。
         * 原实现每张卡 slice(i+1).some 扫尾（O(n²)）；现在查 finalIndex（每帧建一次 O(n)），O(1)。
         */
        const badge = c.badge ?? "工具";
        const progress = badge === "进度";
        const hasLaterFinal = progress && c.jobId != null ? (finalIndex.get(c.jobId) ?? -1) > i : false;
        const live = progress && c.jobId != null && runningIds?.includes(c.jobId) === true && !hasLaterFinal;
        // 同一工单的连续工具卡视觉成组：读起来是一条工单时间线，不是一堆散卡
        const sameJob = Boolean(c.jobId && prevCard?.kind === "tool" && prevCard.jobId === c.jobId);
        return (
          <FeedRow
            key={c.id}
            card={c}
            grp={grp}
            cont={cont}
            pending={awaitingLynn.has(c.id)}
            live={live}
            sameJob={sameJob}
            onAction={handleAction}
            onPreview={handlePreview}
            onRefMenu={handleRefMenu}
          />
        );
      })}
      {typing && <TypingRow />}
    </div>
  );
}

/**
 * 加 memo（P6-2 / 18 章 F2）：同一个 feed 引用不变时别整块重渲。
 *
 * 效果取决于调用方：`Sheet` 里的 `channel` 是 `useMemo([feed])`（稳定，命中 memo），
 * 而 `jobCards` 是行内派生（每帧新数组，memo 会被击穿）。这一点**如实记在 PROGRESS 里**，
 * 不假装一处 memo 就把所有入口都优化了。
 *
 * P1-#17②（2026-11-22）补记：jobCards 的行内派生在 Sheet.tsx（feed.filter 后直接传），
 * 不在本次热修的授权文件范围内，未提为 useMemo——剩余耦合点，留待 Sheet 侧跟进。
 * 但行级 memo(FeedRow) + 回调稳定化之后，即使 FeedView 每帧被击穿重渲，
 * 真正重渲染的也只有变化的卡：放大链在行级被截断。
 */
export const FeedView = memo(FeedViewInner);

// 用户只看结果：结论 / 未完成 / 待拍板。证据是内部核对记录，不在回报卡上占位置。
const REPORT_ROWS: [string, "conclusion" | "unfinished" | "decision"][] = [
  ["结论", "conclusion"],
  ["未完成", "unfinished"],
  ["等你拍板", "decision"],
];

/**
 * 产物清单：点一下进内置预览，右键定位文件（2026-11-20 抽出来，汇报卡与成员回报共用）。
 * 只给绝对路径等于让用户自己去翻文件夹——实机她真的这么干过。
 */
function ArtifactChips({
  card,
  onPreview,
  onRefMenu,
}: {
  card: FeedCard;
  onPreview?: (taskId: string, ref: string) => void;
  onRefMenu?: (taskId: string, ref: string, label: string, x: number, y: number) => void;
}) {
  if (!card.artifacts?.length) return null;
  return (
    <div className="rp-files">
      {card.artifacts.map((a) => (
        <button
          type="button"
          key={a.ref}
          className="rp-file"
          title={`${a.ref}${a.bytes ? `\n${fmtBytes(a.bytes)}` : ""}\n点击内置预览 · 右键可定位文件`}
          onClick={() => {
            if (card.jobId) onPreview?.(card.jobId, a.ref);
          }}
          onContextMenu={(ev) => {
            if (!card.jobId || !onRefMenu) return;
            ev.preventDefault();
            onRefMenu(card.jobId, a.ref, a.label, ev.clientX, ev.clientY);
          }}
        >
          <Icon name="eye" size="sm" />
          <span>{a.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * 推进式进度卡（P1-D，2026-11-22）：成员 update 回报的结构化四格。
 * 用户要的就是「已完成 / 下一步 / 预计 / 困难」——一行一眼看清，不是整段正文。
 */
const PROGRESS_KEYS = {
  done: "feed.progress.done",
  next: "feed.progress.next",
  eta: "feed.progress.eta",
  blockedBy: "feed.progress.blockedBy",
} as const satisfies Record<string, I18nKey>;

function ProgressBlock({ progress }: { progress: NonNullable<FeedCard["progress"]> }) {
  const t = useT();
  const rows: [keyof typeof PROGRESS_KEYS, string | undefined, boolean][] = [
    ["done", progress.done, false],
    ["next", progress.next, false],
    ["eta", progress.eta, false],
    ["blockedBy", progress.blockedBy, true],
  ];
  const shown = rows.filter((r) => Boolean(r[1]));
  if (!shown.length) return null;
  return (
    <div className="feed-progress">
      {shown.map(([k, val, warn]) => (
        <div className={`feed-progress-row${warn ? " warn" : ""}`} key={k}>
          <span className="feed-progress-k">{t(PROGRESS_KEYS[k])}</span>
          <span className="feed-progress-v">{val}</span>
        </div>
      ))}
    </div>
  );
}
function MemberReportBrief({
  card,
  onPreview,
  onRefMenu,
}: {
  card: FeedCard;
  onPreview?: (taskId: string, ref: string) => void;
  onRefMenu?: (taskId: string, ref: string, label: string, x: number, y: number) => void;
}) {
  const t = useT();
  const body = card.body ?? "";
  const hasFiles = Boolean(card.artifacts?.length);
  /**
   * 群里只给重点（2026-11-25 用户："群里不是交接文档，是对话，详情从别处看"）：
   * 回报卡只展示结论那一句（≤160 字）+ 产物入口；
   * 完整回报写进 deliverables / 卷宗，不把整篇贴进对话。
   */
  const summary = (() => {
    const line =
      body
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => Boolean(s) && !s.startsWith("|") && !s.startsWith("#")) ?? "";
    const text = line.replace(/[*_`>#]/g, "").replace(/\s+/g, " ").trim();
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
  })();
  return (
    <div className="feed-brief">
      <span className="feed-text">{summary || t("feed.reportDone")}</span>
      {hasFiles ? (
        <div className="fb-attach">
          <span className="fb-attach-k">{t("feed.artifactHere")}</span>
          <ArtifactChips card={card} onPreview={onPreview} onRefMenu={onRefMenu} />
        </div>
      ) : (
        <span className="fb-note">{t("feed.reportNoDoc")}</span>
      )}
    </div>
  );
}

/**
 * 汇报四段 + 产物清单：结论在前，产物点一下进内置预览。
 * 只给绝对路径字符串等于让用户自己去翻文件夹——实机她就这么干过。
 */
function ReportBlock({
  card,
  onPreview,
  onRefMenu,
}: {
  card: FeedCard;
  onPreview?: (taskId: string, ref: string) => void;
  /** 右键产物：打开所在目录 / 复制路径（2026-11-13） */
  onRefMenu?: (taskId: string, ref: string, label: string, x: number, y: number) => void;
}) {
  const t = useT();
  const hasReport = Boolean(card.report);
  const hasFiles = Boolean(card.artifacts?.length);
  if (!hasReport && !hasFiles) return null;
  return (
    <div className="feed-report">
      {hasReport &&
        REPORT_ROWS.map(([k, key]) => (
          <div className="rp-row" key={key}>
            <div className="rp-k">{k}</div>
            <div className={`rp-v${key === "decision" ? " seal-text" : ""}`}>
              <RichText text={card.report?.[key] || "—"} />
            </div>
          </div>
        ))}
      {hasFiles && (
        <div className="rp-row">
          <div className="rp-k">{t("feed.artifact")}</div>
          <div className="rp-v">
            <ArtifactChips card={card} onPreview={onPreview} onRefMenu={onRefMenu} />
          </div>
        </div>
      )}
    </div>
  );
}

/** 系统消息的类别元数据：标签 + 图标；底色与字色在 CSS 的 .tone-* 里 */
/* 系统消息的分类元数据：**只存 key**，不存文案。
   2026-11-18：此前这里直接写中文标签，等于绕过了 i18n ——
   英文环境下系统消息永远显示中文。现在渲染时用 t(meta.key)。 */
const SYSTEM_META: Record<
  "cleanup" | "budget" | "recover" | "patrol" | "auth" | "notice" | "error",
  { key: I18nKey; icon: IconName }
> = {
  cleanup: { key: "sys.cleanup", icon: "archive" },
  budget: { key: "sys.budget", icon: "target" },
  recover: { key: "sys.recover", icon: "undo" },
  patrol: { key: "sys.patrol", icon: "bell" },
  auth: { key: "sys.auth", icon: "lock" },
  error: { key: "sys.error", icon: "warn" },
  notice: { key: "sys.notice", icon: "term" },
};

/** 系统卡上的动作按钮：同样只存 key（理由见 SYSTEM_META） */
const ACTION_KEY: Record<Exclude<NonNullable<FeedCard["action"]>, "none">, I18nKey> = {
  settings: "act.settings",
  retry: "act.retry",
  logs: "act.logs",
  reload: "act.reload",
  stopRunning: "act.stopRunning",
};
