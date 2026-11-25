// 成员权限经纪的策略层（2026-11-23 P0）。
//
// 背景：成员缺权限时只能 submit_report 停手，风铃再重派——申请等于结束本轮，上下文全丢。
// 这里把"什么算无害"做成纯函数：成员中途 request_permission，风铃按这条策略判断，
// 无害的当场授权、本单继续；不在工程边界内的才拒绝（下一阶段再接界面审批）。
//
// 边界取"任务工程边界"而不是"整台机器"：
//  - 工作区 / 过程目录：永远允许；
//  - 工作区的父目录（项目根）：只允许**名字与工作区相近的同级目录**（如 clash-party → clash-party-src），
//    以及父目录下直接放着的只读文件；
//  - 其余路径：拒绝并说明需要用户界面授权。
// 这样既覆盖"把源码克隆到项目旁边的 xxx-src"，又不会因为成员一句"我要读 F:\\"就放开整盘。

import * as fs from "node:fs";
import * as path from "node:path";
import { forbiddenRootReason, isDriveRoot, isInside } from "./roots";

export type MemberPermissionKind = "read" | "write";

export interface MemberPermissionRequest {
  kind: MemberPermissionKind;
  /** 绝对路径，或相对工作区的路径 */
  target: string;
  /** 为什么需要（进审计/卡片） */
  reason: string;
}

export interface MemberPermissionContext {
  workdir: string;
  scratchDir?: string;
  dataRoot: string;
}

export interface MemberPermissionDecision {
  allowed: boolean;
  /** 人话原因（给成员看；拒绝时要能指导下一步） */
  reason: string;
  /** 归一后的绝对路径（授权时写进根集合） */
  normalized?: string;
}

/** 凭据/版本库目录：任何权限都不授（沿用 write 侧的敏感清单） */
const SENSITIVE_DIR = /(^|[\\/])(\.git|\.hg|\.svn|\.ssh|\.aws|\.gnupg|\.kube|\.terraform)([\\/]|$)/i;
const SENSITIVE_FILE =
  /(^|[\\/])(\.env(\..+)?|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|credentials(\.json)?|\.htpasswd)$/i;

function deny(reason: string): MemberPermissionDecision {
  return { allowed: false, reason };
}

function allow(reason: string, normalized: string): MemberPermissionDecision {
  return { allowed: true, reason, normalized };
}

/**
 * 判定成员中途申请的读/写权限。
 *
 * 纯函数（只读 fs 做存在性判断），便于单测；真正的授权动作由内核做。
 */
export function decideMemberPermission(
  req: MemberPermissionRequest,
  ctx: MemberPermissionContext,
): MemberPermissionDecision {
  const kind = req.kind === "write" ? "write" : "read";
  const raw = String(req.target ?? "").trim();
  if (!raw) return deny("target 不能为空：给绝对路径");
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(ctx.workdir, raw);

  // 1) 永久禁区：数据根敏感子目录 / 系统目录 / 程序目录 / 系统盘根
  const forbidden = forbiddenRootReason(abs, ctx.dataRoot);
  if (forbidden) return deny(forbidden);
  if (isDriveRoot(abs)) return deny("不能授权整个盘符：请给具体目录");

  // 2) 凭据/版本库：读也不授（成员没有理由中途申请读 .ssh/.git 内部）
  if (SENSITIVE_DIR.test(abs)) return deny("这是版本库/凭据目录，不通过中途授权开放");
  if (SENSITIVE_FILE.test(abs)) return deny("这是凭据/配置文件，不通过中途授权开放");

  // 3) 写：目标父目录必须已经存在（避免成员用授权去凭空建盘符根下的目录）；
  //    读：目标本身必须存在。
  let st: fs.Stats | null = null;
  try {
    st = fs.statSync(abs);
  } catch {
    st = null;
  }
  if (kind === "read" && !st) return deny(`目标不存在：${abs}`);
  if (kind === "write" && !st) {
    let parent = path.dirname(abs);
    let guard = 0;
    while (parent !== path.dirname(parent) && !fs.existsSync(parent) && guard < 40) {
      parent = path.dirname(parent);
      guard += 1;
    }
    if (!fs.existsSync(parent)) return deny(`目标父目录不可用：${abs}`);
  }

  // 4) 工作区 / 过程目录：无害，直接允许
  const workdir = path.resolve(ctx.workdir);
  if (isInside(workdir, abs)) return allow(kind === "write" ? "工作区内可写" : "工作区内可读", abs);
  if (ctx.scratchDir && isInside(path.resolve(ctx.scratchDir), abs)) {
    return allow(kind === "write" ? "过程目录可写" : "过程目录可读", abs);
  }

  // 5) 工程边界：工作区的父目录。只放行"名字与工作区相近的同级目录"，
  //    以及父目录下直接放的只读文件（如 F:\proxy\README.md）。
  const boundary = path.dirname(workdir);
  if (isInside(boundary, abs)) {
    const rel = path.relative(boundary, abs);
    const first = rel.split(/[\\/]/).filter(Boolean)[0] ?? "";
    const wsName = path.basename(workdir).toLowerCase();
    const firstLower = first.toLowerCase();
    const siblingLike =
      firstLower.length > 0 &&
      (firstLower.startsWith(wsName) || wsName.startsWith(firstLower) || firstLower.includes(wsName) || wsName.includes(firstLower));
    const directFile =
      !rel.includes("\\") && !rel.includes("/") && !!st && st.isFile();
    if (kind === "read" && (siblingLike || directFile)) {
      return allow("项目边界内的只读材料", abs);
    }
    if (kind === "write" && siblingLike) {
      return allow("项目同级的相近目录可写", abs);
    }
  }

  return deny(
    `不在本任务的工程边界内（${boundary}）。这类路径需要用户在界面上右键这张单授权；` +
      "不要把工作区文件带出去，也不要换路径硬试。",
  );
}
