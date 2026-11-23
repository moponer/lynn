/**
 * 落地脚本入口（指针）—— 真正的实现已迁到规范路径 artifacts/apply-desk-message-visual.mjs
 * 原因：2026-11-23 修正版按行定位插入令牌（上一版非全局 replace，深色主题那段永远插不进去）。
 * 用法：node deliverables/apply-desk-message-visual.mjs   （等价于 node artifacts/apply-desk-message-visual.mjs）
 */
import { spawnSync } from "node:child_process";

const ROOT = "F:/spiker/lynn";
const r = spawnSync(process.execPath, ["artifacts/apply-desk-message-visual.mjs"], {
  cwd: ROOT,
  stdio: "inherit",
});
process.exit(r.status === null ? 1 : r.status);
