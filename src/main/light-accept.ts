/**
 * 轻验收（P0-B，2026-11-22）：把"验收"从"必起一整轮风铃模型"降级为"能代码判的就代码判"。
 *
 * 实机问题（task-mwqheotm-5 复盘）：成员交了可用结论（【完成有保留】+ 判定 a + 依据），
 * 风铃仍被 wakeLynnForReview 叫醒起一整轮"先 read_artifact 读正文，再逐条对标准"——
 * 对结论型任务（诊断/问答/勘察，交付就是回报正文），这一步纯属重复劳动：
 *   · 有产物的硬闸（accept_or_reject 里 hasArtifacts → 必须 read_artifact）会逼她读一个不存在的"产物"；
 *   · 逐条对 5 条完成标准又变成"怎么交都不合格"（用户原话：交付什么就验收什么，别额外加目标）。
 *
 * 本模块只做**纯判定**，不碰状态、不读盘：
 *   1) classifyAcceptanceMode：这张单是「结论型」还是「产物型」；
 *   2) lightAcceptVerdict：结论型 → 代码校验（有没有结论 + 有没有 ≥1 条可信证据），给 accept/reject/needsLynn；
 *   3) splitAcceptanceMust：把完成标准分 must（核心）/ nice（附加），只验 must。
 *
 * 原则对应用户三条原话：小任务最快回报；验收只看最终目标；一个可信证据即可。
 */

export type AcceptanceMode = "conclusion" | "artifact";

/**
 * 判定验收模式。
 *
 * - 有任何**交付物文件**（deliverables 非空）→ 产物型（必须看正文）；
 * - 只有"命令输出/路径引用"类证据（evidence 无 deliverables）→ 结论型；
 * - explore 模式（勘察/诊断）一律结论型；
 * - 由调用方显式传 mode 时以其为准。
 */
export function classifyAcceptanceMode(input: {
  mode?: "execute" | "explore";
  deliverables?: readonly unknown[];
  evidence?: readonly unknown[];
}): AcceptanceMode {
  /**
   * 产物优先（2026-11-23 修）：以前先判 explore，导致"勘察型任务 + 交了文件"仍走结论型轻验收，
   * 产物正文一眼不看。实机 task-mwt8pdq5-3 就是这样把"三节只做成一节半"的残稿自动归档的。
   * 只要本次交了交付物，就必须按产物型走 read_artifact；explore 只影响"要不要硬凑产物"。
   */
  if ((input.deliverables?.length ?? 0) > 0) return "artifact";
  if (input.mode === "explore") return "conclusion";
  // 无产物文件：即使有证据（一般是命令输出），也是"结论型"——结论在回报正文里
  return "conclusion";
}

export interface LightAcceptInput {
  /** 成员回报正文（可能带【完成】/【完成有保留】等首行标记） */
  report: string;
  /** 证据引用（路径/命令输出摘要），只需 >0 且能落到"可信" */
  evidence: readonly string[];
  /** 完成标准里的核心项（must）；为空则不做逐条卡 */
  mustChecks?: readonly string[];
  /** 代码已核验过的证据数（registerReport 里 verifyRef 通过的） */
  verifiedCount?: number;
}

export interface LightAcceptResult {
  /** accept：代码判定合格，直接归档；reject：确有硬伤，给可执行打回；needsLynn：需要人/模型看一眼 */
  verdict: "accept" | "reject" | "needsLynn";
  /** 一句话理由（落卡用） */
  reason: string;
  /** verdict=reject 时的可执行打回要素 */
  reject?: { what: string; expect: string; deadline: string };
}

/** 回报首行标记（与 runtime / implementer.md 同一套） */
const STATE_MARKERS = ["【完成】", "【完成有保留】", "【受阻】", "【缺上下文】"];

function firstStateMarker(report: string): string | null {
  const head = String(report ?? "").trimStart();
  for (const m of STATE_MARKERS) if (head.startsWith(m)) return m;
  // 容许首行有其他前缀，扫前 40 字
  const slice = head.slice(0, 40);
  for (const m of STATE_MARKERS) if (slice.includes(m)) return m;
  return null;
}

/** 去掉首行标记与多余空白，用于判断"是否真有结论正文" */
function bodyOf(report: string): string {
  return String(report ?? "")
    .replace(/^\s*【[^】]*】\s*/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 结论型轻验收。
 *
 * 判 accept 的条件（全部满足，且**只看最终目标，不额外加目标**）：
 *   ① 首行是【完成】（不是【完成有保留】/【受阻】/【缺上下文】）；
 *   ② 正文非空，且没有"未完成/待补/未取到"这类自述保留；
 *   ③ 有 ≥1 条可信证据（verifiedCount>0 或 evidence 非空）。
 *
 * 判 needsLynn 的条件（不自动归档，交风铃/验收员看）：
 *   · 【完成有保留】——成员自己声明有保留项；
 *   · 【完成】但正文含未完成/待补/未取到等表述；
 *   · 【受阻】/【缺上下文】——这不是验收，是"要不要补料/重派/关单"的决策。
 *
 * 判 reject 的条件（确有硬伤，且给可执行修正）：
 *   · 首行标了【完成】但正文为空 / 只有标记没有内容 → 这是"假交付"，必须打回；
 *   · 标了【完成】但 0 证据且 mustChecks 里明确要求"可核验" → 打回补证据。
 */
export function lightAcceptVerdict(input: LightAcceptInput): LightAcceptResult {
  const marker = firstStateMarker(input.report);
  const body = bodyOf(input.report);
  const evidenceCount = Math.max(input.verifiedCount ?? 0, input.evidence.length);
  const doneish = marker === "【完成】";

  if (marker === "【受阻】" || marker === "【缺上下文】") {
    return {
      verdict: "needsLynn",
      reason: marker === "【受阻】" ? "成员报受阻：这是补料/重派/关单的决策，不是验收" : "成员报缺上下文：需补材料或裁决",
    };
  }
  /**
   * 有保留 = 成员自己声明"没全做完/有疑虑"，不能代码自动归档（2026-11-23）。
   * 实机 task-mwt8pdq5-3 的正文写着"三节只做成一节半"，却因为首行是【完成有保留】
   * 被轻验收当完成放行。保留项必须由风铃/验收员看，不能靠"≥1 条证据"抹平。
   */
  if (marker === "【完成有保留】") {
    if (!body) {
      return {
        verdict: "reject",
        reason: "有保留标记但没有结论正文：按假交付打回",
        reject: { what: "正文为空", expect: "写清交回了什么、保留项是什么", deadline: "本轮内重交" },
      };
    }
    return {
      verdict: "needsLynn",
      reason: "成员自报【完成有保留】：保留项需要人/验收员判断，不自动归档",
    };
  }
  /**
   * 标了【完成】但正文自己写了"只做了/未完成/待补/尚未"：同样不能自动放行。
   * 这比"看首行标记"更贴近真实语义——首行可以写完成，正文却在承认没做完。
   */
  const CAVEAT = /(未完成|没做完|只做了|只完成|部分完成|待补|待补充|尚未|没有取到|未取到|中间稿|骨架)/;
  if (marker === "【完成】" && CAVEAT.test(body)) {
    return {
      verdict: "needsLynn",
      reason: "回报标【完成】但正文含未完成/待补/未取到等保留表述：交人判断",
    };
  }
  // 没有首行标记也容忍：只要正文有实质内容，按"完成"处理（老格式/模型漏标不该卡）
  if (!doneish && !marker && !body) {
    return {
      verdict: "reject",
      reason: "空回报（无正文）：按假交付打回",
      reject: { what: "回报正文为空", expect: "写清交回了什么结论、依据是什么", deadline: "本轮内重交" },
    };
  }
  if (doneish && !body) {
    return {
      verdict: "reject",
      reason: "假交付：有完成标记但无结论正文",
      reject: { what: "标了完成但没有结论正文", expect: "把结论一句话写清，并在证据里给出可核对来源", deadline: "本轮内重交" },
    };
  }
  if (evidenceCount === 0 && (input.mustChecks?.length ?? 0) > 0) {
    return {
      verdict: "reject",
      reason: "核心任务要求可核验，但 0 证据",
      reject: { what: "完成但未附任何可信证据", expect: "至少给 1 条可核验证据（文件路径 / 命令输出 / 截图）", deadline: "本轮内补交" },
    };
  }
  // 通过：只看"结论 + 至少一条可信证据"，不追究 nice 项、不追加任何目标
  return {
    verdict: "accept",
    reason: evidenceCount > 0 ? "结论已交且有可信证据（≥1 条）：按最终目标验收通过" : "结论已交（本单不强制证据）：按最终目标验收通过",
  };
}

/**
 * 完成标准拆 must / nice（只验核心）。
 *
 * 约定：条目里显式含"核心/必须/must"→ core；含"可选/加分/nice/建议"→ nice；
 * 其余**默认 core**（宁可多验一条核心，也不把真实目标降级成 nice），
 * 但 reject 只对**core 未过**生效，nice 未过只记备注、不打回、不加目标。
 */
export function splitAcceptanceMust(items: readonly string[]): { core: string[]; nice: string[] } {
  const core: string[] = [];
  const nice: string[] = [];
  for (const it of items) {
    const s = String(it ?? "").trim();
    if (!s) continue;
    if (/可选|加分|nice|建议|锦上添花/i.test(s)) nice.push(s);
    else core.push(s);
  }
  return { core, nice };
}
