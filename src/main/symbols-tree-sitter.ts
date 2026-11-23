/**
 * 语法树符号层（B / 架构审查 #21，2026-11-23）：WASM tree-sitter 精确符号提取。
 *
 * 为什么现在能用 tree-sitter 了：旧头注说「它要原生依赖」——那是 node-tree-sitter。
 * **web-tree-sitter 是 WASM**，无原生编译链、无平台二进制，runtime + grammar wasm 全部
 * vendored 进 src/main/im/vendor/tree-sitter/（随包分发、完全离线），与硬约束不冲突。
 *
 * 与词法层的关系：scanSymbols 先试本模块（语法树，精确范围/异形写法不漏），未就绪或
 * 不支持的语言回落词法扫描。ABI 必须匹配：grammar 由 tree-sitter-cli 0.20.8 构建，
 * runtime 钉 web-tree-sitter@0.20.8（0.27 的 dylink 格式不兼容这些 grammar）。
 *
 * 加载：Parser.init({locateFile}) 指向 vendored runtime wasm；Language.load(bytes) 读
 * vendored grammar。init 一次（kernel lateInit），之后 scan 同步。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { CodeSymbol, Lang, SymbolKind } from "./symbols";

type TSParser = { parse: (text: string) => { rootNode: TSNode } };
type TSNode = {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  childCount: number;
  child: (i: number) => TSNode;
  childForFieldName: (name: string) => TSNode | null;
  parent: TSNode | null;
};

const GRAMMAR: Record<Exclude<Lang, "unknown">, string> = {
  ts: "tree-sitter-typescript.wasm",
  js: "tree-sitter-javascript.wasm",
  py: "tree-sitter-python.wasm",
  rs: "tree-sitter-rust.wasm",
  go: "tree-sitter-go.wasm",
};

const parsers = new Map<Lang, TSParser>();
let initPromise: Promise<boolean> | null = null;

/** 加载 runtime + grammar（幂等）。vendorDir 含 tree-sitter.wasm 与各 grammar wasm。 */
export function initSymbolParser(vendorDir: string): Promise<boolean> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const mod: any = await import("web-tree-sitter");
      // 0.20.8 是 CJS：module.exports = Parser（dynamic import 包成 { default: Parser }）
      const Parser = mod.default ?? mod;
      await Parser.init({ locateFile: (f: string) => path.join(vendorDir, f) });
      const Language = Parser.Language ?? mod.Language;
      for (const lang of Object.keys(GRAMMAR) as (keyof typeof GRAMMAR)[]) {
        const bytes = fs.readFileSync(path.join(vendorDir, GRAMMAR[lang]));
        const language = await Language.load(bytes);
        const p = new Parser();
        p.setLanguage(language);
        parsers.set(lang, p as TSParser);
      }
      return parsers.size > 0;
    } catch (e) {
      // 加载失败 → 词法兜底，不阻断；留诊断线索
      if (process.env.NODE_TEST_CONTEXT) console.error("[symbol-parser] init failed:", (e as Error)?.message);
      return false;
    }
  })();
  return initPromise;
}

/** 节点类型 → 符号种类（按语言）。未列出的节点跳过（词法层兜底）。 */
const KIND: Record<string, SymbolKind> = {
  function_declaration: "function",
  function_definition: "function",
  function_item: "function",
  class_declaration: "class",
  class_definition: "class",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  enum_declaration: "enum",
  enum_item: "enum",
  struct_item: "struct",
  trait_item: "trait",
  mod_item: "mod",
  impl_item: "impl",
  macro_definition: "macro",
  method_definition: "method",
  method_declaration: "method",
};

const trimSig = (s: string): string => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 120 ? one.slice(0, 120) + "…" : one;
};

function nameOf(node: TSNode): string | null {
  const named = node.childForFieldName("name");
  if (named) return named.text;
  // lexical_declaration / type_declaration 等：取第一个 identifier 子节点
  for (let i = 0; i < node.childCount; i += 1) {
    const c = node.child(i);
    if (c.type === "identifier" || c.type === "type_identifier" || c.type === "property_identifier") return c.text;
    if (c.type === "variable_declarator") {
      const n = c.childForFieldName("name");
      if (n) return n.text;
    }
  }
  return null;
}

function isExported(node: TSNode, lang: Lang): boolean {
  if (lang === "ts" || lang === "js") {
    let p = node.parent;
    while (p) {
      if (p.type === "export_statement") return true;
      if (p.type === "program") break;
      p = p.parent;
    }
    return false;
  }
  if (lang === "rs") {
    for (let i = 0; i < node.childCount; i += 1) {
      if (node.child(i).type === "visibility_modifier") return true;
    }
    return false;
  }
  if (lang === "go") {
    const n = nameOf(node);
    return !!n && /^[A-Z]/.test(n);
  }
  return true; // py：约定上公开（词法层同口径）
}

/**
 * 语法树扫描（同步，需先 init）。返回 null = 未就绪/不支持 → 调用方回落词法。
 * nested=false 只取顶层声明（root 的直接子节点，或 export_statement 包裹）；
 * nested=true 也取类方法等嵌套声明。
 */
export function scanSymbolsTreeSitter(text: string, lang: Lang, nested = false): CodeSymbol[] | null {
  const parser = parsers.get(lang);
  if (!parser) return null;
  let tree;
  try {
    tree = parser.parse(text);
  } catch {
    return null;
  }
  const out: CodeSymbol[] = [];
  const seen = new Set<string>();
  const root = tree.rootNode;

  const emit = (node: TSNode, kind: SymbolKind) => {
    const name = nameOf(node);
    if (!name) return;
    const line = node.startPosition.row + 1;
    const key = name + "@" + line;
    if (seen.has(key)) return;
    seen.add(key);
    const endRow = node.endPosition.column === 0 ? node.endPosition.row : node.endPosition.row + 1;
    out.push({
      name,
      kind,
      line,
      endLine: Math.max(line, endRow),
      exported: isExported(node, lang),
      signature: trimSig(node.text.split(/\r?\n/)[0]),
    });
  };

  const visit = (node: TSNode, depth: number) => {
    // export_statement / decorated_definition：透传到内部声明（标记 exported 由 isExported 判）
    if (node.type === "export_statement" || node.type === "decorated_definition") {
      for (let i = 0; i < node.childCount; i += 1) {
        const c = node.child(i);
        if (c.type !== "comment" && c.type !== "decorator") visit(c, depth);
      }
      return;
    }
    const kind = KIND[node.type];
    if (kind) {
      const isMethod = kind === "method";
      if (nested || !isMethod) emit(node, kind);
    }
    // lexical_declaration（const）只在顶层取
    if ((lang === "ts" || lang === "js") && node.type === "lexical_declaration" && depth <= 1) {
      emit(node, "const");
    }
    // go type_declaration → struct/interface/type
    if (lang === "go" && node.type === "type_declaration") {
      for (let i = 0; i < node.childCount; i += 1) {
        const spec = node.child(i);
        if (spec.type !== "type_spec") continue;
        const val = spec.childForFieldName("type");
        const k: SymbolKind = val?.type === "struct_type" ? "struct" : val?.type === "interface_type" ? "interface" : "type";
        emit(spec, k);
      }
    }
    // 递归：顶层模式只进 root 直接子层；nested 进类体
    for (let i = 0; i < node.childCount; i += 1) {
      const c = node.child(i);
      if (nested) {
        if (c.type === "class_body" || c.type === "block" || c.type === "statement_block") visit(c, depth + 1);
      }
    }
  };

  for (let i = 0; i < root.childCount; i += 1) visit(root.child(i), 1);
  return out;
}
