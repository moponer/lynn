import { Component, type ErrorInfo, type ReactNode } from "react";
import { EN_STRINGS, ZH_STRINGS } from "../../shared/i18n-strings";

/**
 * 崩溃屏的文案不经过 I18nProvider。
 *
 * 为什么：这一屏出现时，整棵组件树（含 Provider）已经卸载，
 * 任何依赖 context 的翻译都会拿到空字典。所以直接引用内置字典，
 * 并按 <html lang> 选语言 —— 这条路径不能依赖任何可能已经坏掉的东西。
 */
function crashText(key: "err.crashTitle" | "err.crashBody" | "err.reload"): string {
  const lang = (typeof document !== "undefined" ? document.documentElement.getAttribute("lang") : "zh") ?? "zh";
  const dict = lang.toLowerCase().startsWith("en") ? EN_STRINGS : ZH_STRINGS;
  return dict[key] ?? ZH_STRINGS[key];
}

/**
 * 渲染层兜底（白屏可见化）。
 *
 * 没有边界时，任何 render 期异常都会让 React 卸载整棵树——用户看到的就是一块空窗口，
 * 而且没有任何现场。这里把错误变成一张能读的卡片：错误摘要 + 堆栈 + 重新载入按钮，
 * 同时通过 window.lynn.logError 落盘到 <数据根>/logs/renderer.log。
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; info?: string }> {
  state: { error: Error | null; info?: string } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const detail = `${error.message}\n${info.componentStack ?? ""}`;
    this.setState({ info: detail });
    try {
      window.lynn?.logError?.({ kind: "react", message: error.message, stack: `${error.stack ?? ""}\n${info.componentStack ?? ""}` });
    } catch {
      /* 日志通道不可用也不能二次崩 */
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ padding: "var(--sp-12, 32px)", fontFamily: "var(--f-mono, monospace)", color: "var(--ink, #e6ebee)", lineHeight: "var(--lh-relaxed, 1.7)" }}>
        <h1 style={{ fontSize: "var(--fs-brand)", marginBottom: "var(--sp-5, 8px)" }}>{crashText("err.crashTitle")}</h1>
        <p style={{ color: "var(--ink-2, #9aa7b4)", marginBottom: "var(--sp-9, 16px)" }}>{crashText("err.crashBody")}</p>
        <pre
          style={{
            padding: "var(--sp-9, 16px)",
            background: "var(--sheet, #151d22)",
            borderRadius: "var(--r-l, 8px)",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            fontSize: "var(--fs-meta)",
            maxHeight: "50vh",
            overflow: "auto",
          }}
        >
          {this.state.error.message}
          {this.state.info ? `\n${this.state.info}` : ""}
        </pre>
        <button type="button" className="ghost-btn" style={{ marginTop: "var(--sp-9, 16px)" }} onClick={() => window.location.reload()}>
          {crashText("err.reload")}
        </button>
      </div>
    );
  }
}
