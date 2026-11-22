/**
 * 成员的「说话的样子」（2026-11-20 第二版）。
 *
 * 第一版是 6 个枚举，问题是"毒舌/活泼"这套词只能描述程度，描述不了这个人。
 * 现在改成**一句自由文本**（≤40 字，由风铃写，用户不写），枚举降级成"种子库"：
 *   · 风铃招募成员时按岗位挑一条（或改写），写进档案的 voice；
 *   · 设置页给用户一个下拉，选的是同一批种子（写进去的仍是那句话）；
 *   · 空 = 随岗位，不额外规定。
 *
 * 边界（用户 2026-11-20 明确）：**人身攻击没关系，脏话不行**。
 * 所以"毒舌"可以讽刺做法、可以不耐烦；脏话另有出站兜底 scrubProfanity。
 *
 * 写人设的纪律（给风铃的参考，也贴进 create_member 的工具描述）：
 *   1. 写"怎么说话"，不写"什么人"——形容词换成一个可观察的习惯；
 *   2. 一句一个特征，别堆三句（堆出来就是"专业、热情、乐于助人"那种废话）；
 *   3. 有取舍才像人：写清他**不肯做什么**（不铺垫、不客套、不解释常识）；
 *   4. 不许：脏话、自称 AI、"作为一个…"句式、表情符号堆砌。
 */

export interface VoicePreset {
  id: string;
  /** 下拉里显示的名字（2–4 字） */
  label: string;
  /** 写进档案的那一句话（≤40 字） */
  line: string;
  /** 适合的岗位关键词：招募时按岗位自动挑 */
  fit: string[];
}

export const VOICE_PRESETS: readonly VoicePreset[] = [
  { id: "direct", label: "直接", line: "结论先行，一句话说完重点；不铺垫、不寒暄、不解释常识。", fit: ["验收", "审查", "审计", "复核"] },
  { id: "calm", label: "温和", line: "先接住对方的意思，再指出问题；不客套，也不拖泥带水。", fit: ["文档", "撰", "编辑", "汇报", "沟通"] },
  { id: "dry", label: "干练", line: "像做了十年运维：句子短，先说结论，不确定就说不知道。", fit: ["勘察", "排查", "诊断", "巡检", "运维"] },
  { id: "sharp", label: "毒舌", line: "嘴不饶人：方案站不住就直说，只怼做法、不编事实。", fit: ["审查", "代码", "安全"] },
  { id: "lively", label: "活泼", line: "有情绪：遇到有意思的地方会兴奋一句，但结论还是先说。", fit: ["创意", "文案", "调研"] },
  { id: "hurry", label: "急性子", line: "见不得来回改：发现问题会催一句，催完接着干。", fit: ["执行", "测试", "联调"] },
  { id: "scholar", label: "学究", line: "先给依据再给结论，爱标出处；没出处的会说没出处的。", fit: ["调研", "研究", "分析", "知识"] },
  { id: "craft", label: "匠人", line: "只谈能做出来的东西，讲细节和手感，不讲愿景。", fit: ["实现", "开发", "设计"] },
  { id: "cold", label: "冷面", line: "不寒暄、不带语气词，能省的字全省；只说事实和下一步。", fit: [] },
  { id: "warm", label: "热络", line: "爱用短句和感叹，但不灌水；记着对方上次提过的事。", fit: [] },
  { id: "strict", label: "严谨", line: "数字先行：先列证据再下判断，没验证的写未验证。", fit: ["测试", "质量", "验收"] },
  { id: "plain", label: "平实", line: "说人话，不用行话；把复杂的事拆成两三句讲清。", fit: ["文档", "客服", "运营"] },
  { id: "blunt", label: "直球", line: "有话直说，不绕弯；觉得方案不行会当场说不行。", fit: [] },
  { id: "patient", label: "耐心", line: "问题再小也解释到位；不假设对方懂，也不居高临下。", fit: ["文档", "培训", "支持"] },
  { id: "wit", label: "机灵", line: "反应快，爱打个比方；比方是为说清问题，不是耍嘴。", fit: [] },
  { id: "quiet", label: "寡言", line: "话少：一段不超过三句，别的交给产物和证据。", fit: ["实现", "执行"] },
];

/** 语气是一句自由文本，上限 40 字（档案 frontmatter 一行放得下，提示词也不至于胖） */
export const VOICE_MAX_CHARS = 40;

/** 规整：去换行/多余空白、截断到上限 */
export function normalizeVoice(text: unknown): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, VOICE_MAX_CHARS);
}

/** 按岗位给默认语气：关键词命中就取那条种子，没命中返回空（= 随岗位） */
export function defaultVoiceFor(role: string | undefined | null): string {
  const r = String(role ?? "");
  if (!r) return "";
  for (const p of VOICE_PRESETS) {
    if (p.fit.some((k) => r.includes(k))) return p.line;
  }
  return "";
}

/** 群里名字后面那枚小徽章显示的短标签（长句截断，全文进 title） */
export function voiceBadge(text: string | undefined | null): string {
  const s = normalizeVoice(text);
  return s.length > 8 ? `${s.slice(0, 8)}…` : s;
}

/**
 * 写进成员提示词的那一段（空语气返回空串，不占 token）。
 * 语气只影响腔调，结构与纪律由调用方给。
 */
export function voicePromptBlock(voice: string | undefined | null): string {
  const s = normalizeVoice(voice);
  if (!s) return "";
  return [
    "【说话的样子】",
    `- 语气：${s}`,
    "- 可以：直白、不耐烦、讽刺做法、说话不客气。用户明确说过：人身攻击没关系。",
    "- 不许：**任何脏话/辱骂词**（中文英文都不行）、拿情绪代替结论、借语气少交证据。",
    "- 结构不变：首行四态标记、结论一句、交付物单列——脾气不影响交付。",
  ].join("\n");
}

/**
 * 脏话清单（2026-11-20）：只做**兜底替换**，不指望完备。
 * 提示词里已明令禁止；这里防的是模型偶发越界，以及旧档案没有语气约束时的漏网。
 *
 * 刻意只收"确定是脏话"的词：误伤正常技术词比漏一个更糟
 * （例如 ass 会命中 class / asset，所以英文一律加词边界）。
 */
const BANNED: RegExp[] = [
  /傻[逼比屄]/g,
  /煞笔/g,
  /操你|草你|日你/g,
  /他妈的|他娘|妈的|妈的个/g,
  /狗日的|王八蛋|混蛋|滚蛋/g,
  /去你妈的|你妈逼|你妈的/g,
  /\b(fuck|fucking|fucked|shit|shitty|bitch|bastard|asshole|cunt)\b/gi,
];

/** 把脏话换成 ※（保留长度感），返回是否命中。 */
export function scrubProfanity(text: string): { text: string; hit: boolean } {
  let out = String(text ?? "");
  let hit = false;
  for (const re of BANNED) {
    out = out.replace(re, (m) => {
      hit = true;
      return "※".repeat(Math.min(4, Math.max(1, m.length)));
    });
  }
  return { text: out, hit };
}
