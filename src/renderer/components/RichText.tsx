import { isValidElement, memo, useMemo, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import json from "highlight.js/lib/languages/json";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import bash from "highlight.js/lib/languages/bash";
import yaml from "highlight.js/lib/languages/yaml";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import go from "highlight.js/lib/languages/go";
import { linkifyMentions } from "../../shared/mention-link";

/**
 * 富文本底座（参考 tether-ai 的 FileDrawer）：
 *  - Markdown 用 react-markdown + remark-gfm（表格 / 任务列表 / 删除线 / 自动链接）；
 *  - 代码用 highlight.js/core + 按需注册语言（不联网、不拉 CDN、不启外部进程）；
 *  - 不开 rehype-raw：模型/文件里的 HTML 一律当文本，渲染层没有注入面。
 */

const LANGS: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  javascript: javascript,
  typescript: typescript,
  json: json,
  xml: xml,
  css: css,
  python: python,
  rust: rust,
  bash: bash,
  yaml: yaml,
  markdown: markdown,
  sql: sql,
  go: go,
};
for (const [name, grammar] of Object.entries(LANGS)) hljs.registerLanguage(name, grammar);

/** 后缀 / 语言别名 → 已注册的语言名；认不出的按纯文本（绝不猜错语言乱上色） */
const ALIAS: Record<string, string> = {
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript",
  json: "json", jsonc: "json", json5: "json",
  html: "xml", htm: "xml", svg: "xml", vue: "xml", xhtml: "xml",
  css: "css", scss: "css", less: "css",
  py: "python", ipynb: "json",
  rs: "rust", sh: "bash", bash: "bash", zsh: "bash", shell: "bash", ps1: "bash",
  yml: "yaml", yaml: "yaml", toml: "yaml", conf: "yaml",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  sql: "sql", go: "go",
  java: "javascript", c: "javascript", cpp: "javascript", h: "javascript", cs: "typescript",
};

export function langOf(extOrLang: string): string | undefined {
  const key = String(extOrLang || "").replace(/^\./, "").toLowerCase();
  if (!key) return undefined;
  if (LANGS[key]) return key;
  return ALIAS[key];
}

/** 路径/文件名 → 扩展名（取 basename 最后一个点之后，小写；没有点就不猜） */
export function extOf(path?: string): string {
  if (!path) return "";
  const base = String(path).split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 生成已转义的高亮 HTML（highlight.js 自己转义，未注册语言走纯文本转义） */
export function highlightHtml(code: string, extOrLang?: string): string {
  const lang = langOf(extOrLang ?? "");
  if (!lang) return escapeHtml(code);
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(code);
  }
}

/** 源码视图：语言标签 + 行号 + 高亮；预览抽屉与 Markdown 代码块共用 */
export function HighlightedCode({
  code,
  lang,
  path,
  lineNumbers = true,
}: {
  code: string;
  lang?: string;
  path?: string;
  lineNumbers?: boolean;
}) {
  // path 是完整相对路径（插件详情的 "plugin.json"、预览抽屉的 "artifacts/x.md"），
  // 必须拆出扩展名再选语言——整串喂给 langOf 永远认不出，详情页就会一直"没有代码高亮"（2026-11-21）。
  const ext = extOf(path);
  const html = useMemo(() => highlightHtml(code, lang || ext), [code, lang, ext]);
  // 高亮 HTML 可能由跨行 span 组成，只能完整注入；行号另从原始源码计算，绝不拆高亮结果。
  const numbers = useMemo(() => code.split("\n").map((_, index) => index + 1), [code]);
  const label = langOf(lang || ext) ?? (ext || undefined);
  return (
    <div className={`hl-code${lineNumbers ? " hl-numbered" : ""}`} data-lang={label || undefined}>
      {label && <span className="hl-lang mono">{label}</span>}
      <div className="hl-code-body">
        {lineNumbers && (
          <pre className="hl-gutter mono" aria-hidden="true">
            {numbers.join("\n")}
          </pre>
        )}
        <pre className="hl-source">
          <code dangerouslySetInnerHTML={{ __html: html }} />
        </pre>
      </div>
    </div>
  );
}

function nodeText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (typeof node === "object" && "props" in node) {
    return nodeText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

const COMPONENTS: Components = {
  /**
   * 模型常用「单独一行 **粗体**」当小节标题（不是 Markdown 的 ###）。
   * 如果原样当 <p>，它和正文同字号、同字重，长回复就会糊成一堵墙。
   * 这里只认「整段只有一个 strong」的段落，抬成 .md-section；带正文的加粗不受影响。
   */
  p({ children }) {
    const list = Array.isArray(children) ? children : [children];
    const meaningful = list.filter((ch) => !(typeof ch === "string" && ch.trim() === ""));
    if (meaningful.length === 1 && isValidElement(meaningful[0]) && meaningful[0].type === "strong") {
      return <p className="md-section">{meaningful[0]}</p>;
    }
    return <p>{children}</p>;
  },
  a({ href, children, ...props }) {
    /**
     * @提及：mention:<名字> —— 用主色标出来，和正文分层（2026-11-27 用户要求）。
     * 不是链接，不跳转，只是着色；点它没有副作用。
     */
    if (href && href.startsWith("mention:")) {
      const name = decodeURIComponent(href.slice("mention:".length));
      return (
        <span className="at-name" title={name}>
          @{name}
        </span>
      );
    }
    return (
      <a
        {...props}
        href={href}
        onClick={(e) => {
          e.preventDefault();
          if (href && /^https?:\/\//i.test(href)) void window.lynn.rpc("app.openExternal", { url: href });
        }}
      >
        {children}
      </a>
    );
  },
  pre({ children }) {
    return <>{children}</>;
  },
  /**
   * 表格外面套一层横向滚动壳（2026-11-15）：
   * 窄卡片里的表格不该靠"把列压到一列一个字"来适配宽度——
   * 宁可整张表横向滚动，也不让表头变成竖排、单词被切成两半。
   */
  table({ children }) {
    return (
      <div className="md-table-wrap">
        <table>{children}</table>
      </div>
    );
  },
  code({ className, children, ...props }) {
    const text = nodeText(children).replace(/\n$/, "");
    const lang = /language-([\w+-]+)/.exec(className ?? "")?.[1];
    if (lang || text.includes("\n")) {
      return (
        <div className="md-code-wrap">
          <HighlightedCode code={text} lang={lang} lineNumbers={false} />
        </div>
      );
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
};

/** 流式输出的半截围栏先补齐，不然整段后半截会被当成代码 */
function closeFences(text: string): string {
  const fences = text.match(/^```/gm)?.length ?? 0;
  return fences % 2 ? `${text}\n\`\`\`` : text;
}

export const RichText = memo(function RichText({ text, streaming }: { text: string; streaming?: boolean }) {
  /**
   * @提及着色（2026-11-27）：把 @某人 改写成 mention: 链接，由上面的 a 渲染器上色。
   * 不开 rehype-raw，所以走的还是 markdown 语法，没有 HTML 注入面。
   */
  const base = linkifyMentions(String(text ?? ""));
  const source = streaming ? closeFences(base) : base;
  if (!source.trim()) return null;
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {source}
      </ReactMarkdown>
    </div>
  );
});
