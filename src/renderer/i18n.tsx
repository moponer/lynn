// M3-08 渲染层 i18n：字典由 App 从主进程拉取（内置 ⊕ 语言包插件），经 context 下发。
//  渲染层**内置中文源语言**做兜底：主进程字典可能比界面旧（只重建了 renderer、或应用没重启），
//  缺 key 时绝不能把 `menu.open` 这种内部键名露给用户；英文缺词条也按设计回退中文。
import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { mergeStrings, translate } from "../shared/i18n";
import { ZH_STRINGS, type I18nKey } from "../shared/i18n-strings";

const I18nContext = createContext<Record<string, string>>({});

export function I18nProvider({ strings, children }: { strings: Record<string, string>; children: ReactNode }) {
  // 顺序：内置中文 → 主进程字典（en 时是英文覆盖；zh 时同源）。绝不把 undefined 传下去
  // 引用稳定（2026-11-22 架构审查 P0-#7）：字典 2697 行，此前每次渲染都 mergeStrings 出新对象——
  // App 流式期每 80ms 重渲染一次，context 值每帧换新 → 全体 useT 消费者强制重渲染，击穿全树 memo。
  // strings 引用不变时字典必须同引用，这是流式渲染放大链上最便宜的一刀。
  const dict = useMemo(() => mergeStrings(ZH_STRINGS, strings ?? {}), [strings]);
  return <I18nContext.Provider value={dict}>{children}</I18nContext.Provider>;
}

/**
 * key 是编译期校验的：拼错、或写了中文没有的键（英文包不能凭空造键），`tsc` 直接报错。
 * 需要拼动态 key 时别绕成 string —— 把候选 key 列成常量表并给它标 I18nKey。
 */
export type TFn = (key: I18nKey, params?: Record<string, string | number>) => string;

export function useT(): TFn {
  const strings = useContext(I18nContext);
  // 闭包引用稳定：进 effect/deps 数组的 t 不再每次渲染换新（与 dict 的 useMemo 同一条纪律）
  return useCallback((key, params) => translate(strings ?? {}, key, params) ?? key, [strings]);
}
