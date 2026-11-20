import { useEffect, useState } from "react";

/**
 * 桌面壁纸层（2026-11-19）。
 *
 * 三层结构（自下而上）：
 *   ① .wall        壁纸图，cover 铺满，独立合成层
 *   ② .wall-scrim  磨砂遮罩（bg-alpha 由 prefs.wallpaperStrength 决定）
 *   ③ 应用内容      完全不透明，覆盖在上面
 *
 * 为什么遮罩而不是"组件半透明"：
 *   实测白卡 50–70% 不透明叠在深色壁纸上，次级文字（ink-3）会掉到 2.9–3.7:1，
 *   低于 WCAG AA 的 4.5。遮罩把壁纸压到安全亮度区间，组件一个像素都不用改。
 *
 * 滑块语义：strength 越大 = 壁纸越清楚。所以 scrim alpha = (100 - strength) / 100，
 * 但**下限 30**（scrim 最多只能透明到 30%）——再低对比度就压不住了。
 * 侧栏/顶栏这些结构性大面再单独用 color-mix 透一点，壁纸主要从那儿透出来。
 */
export function Wallpaper() {
  const [src, setSrc] = useState<string | null>(null);
  const [strength, setStrength] = useState(0);
  const [layers, setLayers] = useState({ rail: 78, center: 85, card: 92, blur: 12 });

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const snap = await window.lynn.rpc("session.snapshot");
        const p = (snap as { prefs?: { wallpaper?: string; wallpaperStrength?: number; wallpaperLayers?: { rail?: number; center?: number; card?: number; blur?: number } } })?.prefs;
        if (!alive) return;
        const path = p?.wallpaper ?? "";
        // 下限 50（不是 30）：中间栏纸面现在也半透（85%），两个数是一对算出来的。
        // scrim 低于 50% 时，纯黑壁纸 + 85% 纸面会让占位符文字跌破 3.0。
        const s = Math.max(50, Math.min(100, Number(p?.wallpaperStrength ?? 60)));
        const bound = (v: number | undefined, d: number, min: number, max: number) => v !== undefined && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : d;
        setLayers({ rail: bound(p?.wallpaperLayers?.rail, 78, 75, 100), center: bound(p?.wallpaperLayers?.center, 85, 85, 100), card: bound(p?.wallpaperLayers?.card, 92, 92, 100), blur: bound(p?.wallpaperLayers?.blur, 12, 0, 18) });
        if (!path) {
          setSrc(null);
          setStrength(0);
          return;
        }
        // 只存了路径：图片内容每次重开时读一次，不把 base64 存进 prefs
        const r = await window.lynn.rpc("app.readWallpaper", { path });
        if (!alive) return;
        if (r?.ok && r.dataUrl) {
          setSrc(r.dataUrl);
          setStrength(s);
        } else {
          setSrc(null);
          setStrength(0);
        }
      } catch {
        if (alive) setSrc(null);
      }
    };
    void pull();
    // 设置页保存后派发这个事件，壁纸立刻跟着变（不必重开应用）
    const onChanged = () => void pull();
    window.addEventListener("lynn:wallpaper", onChanged);
    return () => {
      alive = false;
      window.removeEventListener("lynn:wallpaper", onChanged);
    };
  }, []);

  // 把"开没开壁纸"与"透出强度"写到根上：CSS 的 color-mix / 遮罩 alpha 都读这两个值。
  // 放 effect 里而不是渲染期（渲染期写 DOM 是副作用，StrictMode 会跑两次）。
  useEffect(() => {
    const root = document.documentElement;
    if (src) {
      root.setAttribute("data-wallpaper", "on");
      root.style.setProperty("--wall-strength", String(strength));
      root.style.setProperty("--wall-rail", `${layers.rail}%`);
      root.style.setProperty("--wall-center", `${layers.center}%`);
      root.style.setProperty("--wall-card", `${layers.card}%`);
      root.style.setProperty("--wall-blur", `${layers.blur}px`);
    } else {
      root.removeAttribute("data-wallpaper");
      root.style.setProperty("--wall-strength", "0");
    }
    return () => {
      root.removeAttribute("data-wallpaper");
    };
  }, [src, strength, layers]);

  if (!src) return null;
  return (
    <>
      <div className="wall" style={{ backgroundImage: `url("${src}")` }} aria-hidden="true" />
      <div className="wall-scrim" aria-hidden="true" />
    </>
  );
}
