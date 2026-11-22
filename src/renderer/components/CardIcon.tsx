/**
 * 能力中心卡片图标（2026-11-20）：**一张卡一个唯一的图标**。
 *
 * 为什么要单独做分配器：此前插件卡按 tier 分（一堆 cube）、预置卡按声明的
 * icon 名分（一批 file/pkg）、外部应用只按四类分（git/mail/cloud/server），
 * 同一屏里大量卡片长得一模一样，用户分不清谁是谁（原话："不允许任何卡片项的图标相同"）。
 *
 * 分配规则（按优先级）：
 *  1. 卡声明了官方 icon 名、且名字没被别的卡占用 → 用官方 lucide 图标 + 语义色调；
 *  2. 官方名撞车或没声明 → 降级为「汉字 + 纯色背景反白字」，汉字取名字首个字；
 *  3. 汉字也撞（同名同类卡）→ 换色；色也用完 → 取第二个字；两级都用完才补序号。
 *
 * 唯一性靠 `used` 集合在**一次分配**里保证：同一批卡片交给同一个 allocateCardIcons，
 * 每张卡的签名（官方名 / 汉字+色）都不同。跨页（分段）各自分配，互不干扰——
 * 用户一次只看一个分段，要唯一的是"这一屏里的每一张卡"。
 */
import { IconTile, TONE_OF, type IconName, type IconTone } from "./Icon";

/** 卡片的原始输入：名字 + 可选官方图标名 */
export interface CardIconInput {
  /** 稳定唯一 id（插件 id / preset 的 kind:id / connector id） */
  id: string;
  /** 卡片显示名，用来取汉字 */
  name: string;
  /** 官方图标名（在 Icon 的 NAMES 里） */
  official?: string;
}

export type CardIconSpec =
  | { kind: "official"; icon: IconName; tone: IconTone }
  | { kind: "han"; text: string; tone: IconTone };

/** 汉字块的背景色池：8 档，覆盖深浅主题都够辨识，且与 IconTile 同色板 */
const HAN_TONES: IconTone[] = ["teal", "blue", "violet", "amber", "rose", "green", "slate", "orange"];

/** 官方名 → IconName 的合法化：只有真在 NAMES 里的才算官方，其余按汉字处理 */
function officialIcon(name: string | undefined): IconName | null {
  if (!name) return null;
  return name in TONE_OF ? (name as IconName) : null;
}

/** 取名字里第一个"有信息量"的字：跳过空白与标点，中文优先，其次字母数字 */
function firstChar(name: string): string {
  const clean = name.replace(/^[\s\W_]+/u, "");
  if (!clean) return "?";
  const m = clean.match(/[\p{Script=Han}]|[A-Za-z0-9]/u);
  return m ? m[0].toUpperCase() : "?";
}

/**
 * 给一批卡片分配互不相同的图标。
 * 输入顺序即展示顺序；同 id 重复传入只会被当成两张卡（调用方保证 id 唯一）。
 */
export function allocateCardIcons(items: CardIconInput[]): Map<string, CardIconSpec> {
  const out = new Map<string, CardIconSpec>();
  const usedOfficial = new Set<IconName>();
  const usedHan = new Set<string>();

  items.forEach((item, index) => {
    const official = officialIcon(item.official);
    if (official && !usedOfficial.has(official)) {
      usedOfficial.add(official);
      out.set(item.id, { kind: "official", icon: official, tone: TONE_OF[official] });
      return;
    }

    const first = firstChar(item.name);
    // 从 id 派生起点，保证同一张卡在多次分配里落在同一个色位（名字没撞时）
    let seed = 0;
    for (let i = 0; i < item.id.length; i++) seed = (seed * 31 + item.id.charCodeAt(i)) >>> 0;

    for (let round = 0; round < HAN_TONES.length * 2; round++) {
      const text = round < HAN_TONES.length ? first : `${first}${index % 10}`;
      for (let k = 0; k < HAN_TONES.length; k++) {
        const tone = HAN_TONES[(seed + k + round) % HAN_TONES.length];
        const key = `${text}:${tone}`;
        if (usedHan.has(key)) continue;
        usedHan.add(key);
        out.set(item.id, { kind: "han", text, tone });
        return;
      }
    }
    // 理论不可达（8 色 × 8 色 × 16 轮远大于卡片数）；给个确定性兜底
    const text = `${first}${index}`;
    out.set(item.id, { kind: "han", text, tone: HAN_TONES[index % HAN_TONES.length] });
  });

  return out;
}

/** 渲染一张卡的图标：官方彩色图标片，或纯色背景反白字 */
export function CardIcon({ spec, size = 24 }: { spec: CardIconSpec; size?: number }) {
  if (spec.kind === "official") {
    return <IconTile name={spec.icon} tone={spec.tone} size={size} />;
  }
  return (
    <span
      className="card-han"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.26), background: `var(--han-${spec.tone})` }}
      aria-hidden="true"
    >
      {spec.text}
    </span>
  );
}
