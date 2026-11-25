// 任务契约 v2 · 结构化验收表（2026-11-24）。
//
// 以前完成标准是一串散文（acceptance: string[]），成员回报的 checks 只有 name/pass/evidence，
// 风铃和确认者只能"读散文猜哪条过了"。这里给每条标准一个稳定 id（A1/A2…），
// 成员逐条交 {checkId, pass, evidence}，确认者按同一张表核对——验收变成可机器判定的表。
//
// 纯函数，不读盘；内核/成员运行时/确认者简报共用这一份口径。

export interface AcceptanceItem {
  /** 稳定 id：A1、A2…（按 acceptance 数组顺序生成，重派不变） */
  id: string;
  /** 标准原文 */
  text: string;
}

export interface AcceptanceCheck {
  checkId: string;
  pass: boolean;
  evidence?: string;
}

/** 给完成标准编号：A1、A2…（空条目跳过，id 仍按原数组位置稳定） */
export function numberAcceptance(items: readonly string[]): AcceptanceItem[] {
  const out: AcceptanceItem[] = [];
  let n = 0;
  for (const raw of items) {
    const text = String(raw ?? "").trim();
    if (!text) continue;
    n += 1;
    out.push({ id: `A${n}`, text });
  }
  return out;
}

/** 渲染成给成员/确认者看的编号清单 */
export function renderAcceptanceTable(items: readonly AcceptanceItem[]): string {
  return items.map((a) => `${a.id}. ${a.text}`).join("\n");
}

export interface CheckValidation {
  ok: boolean;
  /** 拒收原因（ok=false 时给成员看） */
  error?: string;
  /** 归一后的核对表 */
  checks: AcceptanceCheck[];
  /** 未覆盖的标准 id（【完成】时不允许有） */
  missing: string[];
  /** 未过的标准 id */
  failed: string[];
}

/**
 * 校验成员交的核对表。
 *
 * 规则：
 *  - 每条必须 {checkId, pass:boolean, evidence?}；checkId 必须落在标准表里；
 *  - 同一条标准不能交两次（避免"挑着过"）；
 *  - 标【完成】时：所有标准都要有判定，且全部 pass=true，每条 pass 必须带 evidence；
 *  - 标【完成有保留】/【受阻】时：允许缺项/未过，但已交的仍要形状合法。
 *
 * `done` 由调用方按回报首行标记传入（【完成】=true）。
 */
export function validateAcceptanceChecks(
  raw: unknown,
  items: readonly AcceptanceItem[],
  done: boolean,
): CheckValidation {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > 30) {
    return { ok: false, error: "核对清单最多 30 条，只留完成标准对应的判定。", checks: [], missing: [], failed: [] };
  }
  const byId = new Map(items.map((a) => [a.id, a]));
  const checks: AcceptanceCheck[] = [];
  const seen = new Set<string>();
  for (const [i, c] of list.entries()) {
    if (typeof c !== "object" || c === null || Array.isArray(c)) {
      return { ok: false, error: `checks[${i}] 必须是对象 {checkId, pass, evidence?}。`, checks: [], missing: [], failed: [] };
    }
    const row = c as Record<string, unknown>;
    const checkId = String(row.checkId ?? row.name ?? "").trim();
    const pass = row.pass;
    const evidence = String(row.evidence ?? "").trim();
    if (!checkId) {
      return { ok: false, error: `checks[${i}] 缺 checkId（对的是哪条标准，如 A1）。`, checks: [], missing: [], failed: [] };
    }
    // 兼容旧 name：成员可能直接抄标准原文；能唯一匹配就归一到 id
    let id = checkId;
    if (!byId.has(id)) {
      const match = items.filter((a) => a.text === checkId || a.text.includes(checkId) || checkId.includes(a.text));
      if (match.length === 1) id = match[0].id;
      else {
        return {
          ok: false,
          error: `checks[${i}] 的 checkId「${checkId}」不在完成标准表里（可用：${items.map((a) => a.id).join("、")}）。`,
          checks: [],
          missing: [],
          failed: [],
        };
      }
    }
    if (seen.has(id)) {
      return { ok: false, error: `标准 ${id} 交了两次判定：每条只交一次。`, checks: [], missing: [], failed: [] };
    }
    if (typeof pass !== "boolean") {
      return { ok: false, error: `checks[${i}].pass 必须是 true 或 false。`, checks: [], missing: [], failed: [] };
    }
    if (done && pass && !evidence) {
      return {
        ok: false,
        error: `标准 ${id} 判了过但没给 evidence：【完成】的每条过都必须有可核对证据（文件/行号/命令输出）。`,
        checks: [],
        missing: [],
        failed: [],
      };
    }
    seen.add(id);
    checks.push({ checkId: id, pass, ...(evidence ? { evidence } : {}) });
  }
  const missing = items.filter((a) => !seen.has(a.id)).map((a) => a.id);
  const failed = checks.filter((c) => !c.pass).map((c) => c.checkId);
  if (done && missing.length) {
    return {
      ok: false,
      error: `标【完成】但还有标准没判定：${missing.join("、")}。逐条交 checkId/pass/evidence；确实做不完就标【完成有保留】并写明缺哪条。`,
      checks,
      missing,
      failed,
    };
  }
  if (done && failed.length) {
    return {
      ok: false,
      error: `标【完成】但这些标准未过：${failed.join("、")}。修好再交，或标【完成有保留】写明未过项。`,
      checks,
      missing,
      failed,
    };
  }
  return { ok: true, checks, missing, failed };
}

/** 把核对表渲染进回报正文（人话 + 机器可读 id） */
export function renderChecksBlock(checks: readonly AcceptanceCheck[], items: readonly AcceptanceItem[]): string {
  const textOf = new Map(items.map((a) => [a.id, a.text]));
  return checks
    .map((c) => `- ${c.pass ? "[过]" : "[未过]"} ${c.checkId} ${textOf.get(c.checkId) ?? ""}${c.evidence ? `（${c.evidence}）` : ""}`)
    .join("\n");
}
