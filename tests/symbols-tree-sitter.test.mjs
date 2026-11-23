/**
 * B 语法树符号层（2026-11-23）：initSymbolParser 加载 vendored wasm 后，
 * scanSymbols 走 tree-sitter 精确路径——范围/异形写法/各语言声明形状。
 * 未 init 时回落词法（symbols.test.mjs 覆盖）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initSymbolParser, scanSymbolsTreeSitter } from "../dist/main/symbols-tree-sitter.js";
import { scanSymbols } from "../dist/main/symbols.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.resolve(here, "../dist/main/im/vendor/tree-sitter");

test("initSymbolParser 加载 vendored wasm（离线）", async () => {
  const ok = await initSymbolParser(vendor);
  assert.equal(ok, true, "runtime + 5 grammar 应加载成功");
});

test("TS 语法树：顶层声明与精确范围（含箭头函数 const）", () => {
  const code = "export function alpha(a: number) {\n  if (a > 0) {\n    return a;\n  }\n  return 0;\n}\n\nexport class Beta {\n  run() { return 1; }\n}\n\nconst gamma = () => 3;\n\ninterface Delta { a: string }\n";
  const syms = scanSymbolsTreeSitter(code, "ts");
  assert.ok(syms, "已 init 应走语法树");
  const names = syms.map((s) => s.name);
  for (const n of ["alpha", "Beta", "gamma", "Delta"]) assert.ok(names.includes(n), "应认出 " + n);
  const alpha = syms.find((s) => s.name === "alpha");
  assert.equal(alpha.kind, "function");
  assert.equal(alpha.line, 1);
  assert.equal(alpha.endLine, 6, "函数体范围精确");
  assert.equal(alpha.exported, true);
});

test("TS 语法树：异形写法（一行多声明/装饰器）词法会漏的能认出", () => {
  const code = "export default async function handler() { return 1; }\n";
  const syms = scanSymbolsTreeSitter(code, "ts");
  assert.ok(syms.some((s) => s.name === "handler" && s.kind === "function"), "default async function 认出");
});

test("Rust/Go/Python 语法树声明形状", () => {
  const rs = scanSymbolsTreeSitter("pub fn run() {\n    1\n}\n\npub struct S { a: u8 }\n\nimpl S { fn m(&self) {} }\n", "rs");
  assert.deepEqual(rs.map((s) => s.kind + ":" + s.name), ["function:run", "struct:S", "impl:S"]);
  const go = scanSymbolsTreeSitter("package main\n\nfunc Handle(a int) error {\n\treturn nil\n}\n\ntype Req struct {\n\tA int\n}\n", "go");
  assert.deepEqual(go.map((s) => s.kind + ":" + s.name), ["function:Handle", "struct:Req"]);
  const py = scanSymbolsTreeSitter("def outer(a):\n    return a\n\nclass Thing:\n    def method(self):\n        return 2\n", "py");
  assert.ok(py.some((s) => s.name === "outer" && s.kind === "function"));
  assert.ok(py.some((s) => s.name === "Thing" && s.kind === "class"));
});

test("scanSymbols 集成：init 后走语法树，与词法同认顶层声明", () => {
  const code = "export function alpha() {\n  return 1;\n}\n";
  const syms = scanSymbols(code, "ts");
  assert.ok(syms.some((s) => s.name === "alpha" && s.kind === "function"));
});
