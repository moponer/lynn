/**
 * 骨架屏（2026-11-20）：内容加载前的结构占位，避免"加载中"一行文字导致布局跳动。
 *
 * 用法：<Skeleton lines={3} /> / <Skeleton rows={4} /> / <Skeleton wide />
 *
 * 纪律：
 *  · 纯 CSS，不用 JS 动画（prefers-reduced-motion 下静态灰块）；
 *  · 颜色只走 token，不用硬编码灰；
 *  · 只在**真的会跳**的列表上加 —— 毫秒级返回的数据加骨架屏只会闪一下，更晃眼。
 */
export function Skeleton({
  lines = 3,
  rows,
  wide = false,
  label,
}: {
  lines?: number;
  /** rows 模式：模拟"标题 + 副标"的列表行 */
  rows?: number;
  wide?: boolean;
  label?: string;
}) {
  if (rows !== undefined) {
    return (
      <div className="sk" role="status" aria-label={label ?? "加载中"}>
        {Array.from({ length: rows }, (_, i) => (
          <div className="sk-row" key={i}>
            <span className="sk-block sk-ic" />
            <span className="sk-lines">
              <span className="sk-block" style={{ width: `${60 + ((i * 13) % 30)}%` }} />
              <span className="sk-block sk-short" />
            </span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="sk" role="status" aria-label={label ?? "加载中"}>
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          className={`sk-block${i === lines - 1 ? " sk-short" : ""}`}
          style={{ width: wide ? "100%" : `${70 + ((i * 11) % 25)}%` }}
        />
      ))}
    </div>
  );
}
