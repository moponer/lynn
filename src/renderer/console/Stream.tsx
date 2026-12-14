import { memo, useState } from "react";
import type { ConsoleLine, ConsoleLineKind } from "./useConsoleFeed";

/**
 * 球面两侧的数据流（终端语汇：等宽 + `>` 提示符 + 单色 + 行尾光标）。
 *
 * 降噪纪律：默认单行摘要、无容器、无渐变，主焦点留给球心。
 * 左侧读「参谋」（阿黎自己的思考与工具），右侧读「席位」（成员在干活）。
 *
 * 2026-12-14 可读性重做（用户：全景台两侧看不出输出了什么，太长又盖地球）：
 *  - 默认行**只显示单行摘要**（时间·类别·谁 + 正文第一行），紧凑、不铺满、不盖球；
 *  - **悬停该行→原地展开**完整正文（最多 ~6 行可滚动）+ 工单号；移开即收回单行。
 *    原地展开不浮出、不裁剪、只临时占这一点高度，正合「悬停看详情、移开关闭」。
 */

const KIND_LABEL: Record<ConsoleLineKind, string> = {
  think: "思考",
  tool: "工具",
  say: "回报",
  cmd: "派单",
  alert: "卡点",
  done: "结束",
};

function hhmmss(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const Line = memo(function Line({ line, alert }: { line: ConsoleLine; alert: boolean }) {
  const [hover, setHover] = useState(false);
  return (
    <div
      className={`cs-fl-item${alert ? " hot" : ""}${hover ? " open" : ""}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="cs-fl-meta">
        <span className="cs-fl-ts">{hhmmss(line.at)}</span>
        <span className="cs-fl-kind">{KIND_LABEL[line.kind]}</span>
        <span className="cs-fl-who">{line.who}</span>
      </div>
      <div className={`cs-fl-text${line.live ? " typing" : ""}`}>{line.text || "…"}</div>
      {hover && line.jobId && <div className="cs-fl-job mono">{line.jobId}</div>}
    </div>
  );
});

export function Stream({
  side,
  lines,
  max,
}: {
  side: "left" | "right";
  lines: ConsoleLine[];
  max: number;
}) {
  // 只留最近 max 行：新的在下面，旧的从顶部顶出
  const view = lines.slice(Math.max(0, lines.length - max));
  // 没有事件就不占位：空态不该在球面两侧留两行"无输出"的噪音
  if (!view.length) return null;
  // 两个类名写成字面量（不是模板拼出来的）：死类名检查按文本匹配，
  // 拼出来的 `cs-flow-${side}` 会让 lint:design 把这两条规则判成没人用。
  const sideCls = side === "left" ? "cs-flow-left" : "cs-flow-right";

  return (
    /**
     * 侧别类名必须带 cs-flow- 前缀（2026-11-20）。
     * 原来容器的类名是「cs-flow 加一个裸的 side 单词」，于是类名里多出裸的 right：
     * 任务台壁纸规则 `html[data-wallpaper="on"] .right`（+ 任务台的 .right 本身）
     * 就把它当成右栏命中，给数据流铺了 78% 的 --desk-2 + 12px 模糊 ——
     * 表现是"右侧一条半透明底板盖住态势球"。类名一撞，选择器就跨组件连坐。
     */
    <div className={`cs-flow ${sideCls}`}>
      <div className={`cs-flow-cap ${sideCls}`}>
        <i />
        {side === "left" ? "参谋" : "席位"}
        <span className="mono">{String(view.length).padStart(2, "0")}</span>
      </div>
      <div className="cs-flow-body">
        {view.map((l) => (
          <Line key={l.id} line={l} alert={l.kind === "alert"} />
        ))}
      </div>
    </div>
  );
}
