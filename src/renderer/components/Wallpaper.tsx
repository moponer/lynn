import { useEffect, useRef, useState } from "react";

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
  /** 壁纸内容：静态图或视频（2026-11-20 起支持 mp4 / webm）。 */
  const [src, setSrc] = useState<{ url: string; kind: "image" | "video" } | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [strength, setStrength] = useState(0);
  // paper：纸面明暗（100 = 原纸白，越低越往墨色压）。只影响开壁纸时的中栏。
  const [layers, setLayers] = useState({ rail: 78, paper: 80, blur: 12 });
  /**
   * 壁纸只在**暗色**下生效（2026-11-20 用户拍板）。
   *
   * 浅色 + 照片壁纸这条路试了三轮都不成立：亮图要么把字压死（面板调透），
   * 要么纸面白得刺眼（面板调实），没有中间值。所以浅色一律回到原样：
   * 不渲染壁纸层、不写 data-wallpaper —— 所有壁纸样式都挂在这个属性上，
   * 属性的消失即"完全恢复原设计"，不需要第二套覆盖。
   *
   * 监听 data-mode 而不是接 props：主题切换由 App 直接写根属性，
   * 组件自己盯着这个属性，切换即时生效（不用重开应用）。
   */
  const [mode, setMode] = useState<"light" | "dark">(() =>
    typeof document !== "undefined" && document.documentElement.dataset.mode === "dark" ? "dark" : "light",
  );
  useEffect(() => {
    const mo = new MutationObserver(() => {
      setMode(document.documentElement.dataset.mode === "dark" ? "dark" : "light");
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
    return () => mo.disconnect();
  }, []);
  const active = Boolean(src) && mode === "dark";

  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const snap = await window.lynn.rpc("session.snapshot");
        const p = (snap as { prefs?: { wallpaper?: string; wallpaperStrength?: number; wallpaperLayers?: { rail?: number; paper?: number; blur?: number } } })?.prefs;
        if (!alive) return;
        const path = p?.wallpaper ?? "";
        // 下限 50（不是 30）：中间栏纸面现在也半透（85%），两个数是一对算出来的。
        // scrim 低于 50% 时，纯黑壁纸 + 85% 纸面会让占位符文字跌破 3.0。
        const s = Math.max(50, Math.min(100, Number(p?.wallpaperStrength ?? 60)));
        const bound = (v: number | undefined, d: number, min: number, max: number) => v !== undefined && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : d;
        setLayers({ rail: bound(p?.wallpaperLayers?.rail, 65, 50, 100), paper: bound(p?.wallpaperLayers?.paper, 80, 1, 100), blur: bound(p?.wallpaperLayers?.blur, 12, 0, 18) });
        if (!path) {
          setSrc(null);
          setStrength(0);
          return;
        }
        // 只存了路径：图片内容每次重开时读一次，不把 base64 存进 prefs
        const r = await window.lynn.rpc("app.readWallpaper", { path });
        if (!alive) return;
        if (r?.ok && r.dataUrl) {
          setSrc({ url: r.dataUrl, kind: r.kind === "video" ? "video" : "image" });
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
    if (active) {
      root.setAttribute("data-wallpaper", "on");
      root.style.setProperty("--wall-strength", String(strength));
      root.style.setProperty("--wall-rail", `${layers.rail}%`);
      root.style.setProperty("--wall-paper", `${layers.paper}%`);
      root.style.setProperty("--wall-blur", `${layers.blur}px`);
    } else {
      root.removeAttribute("data-wallpaper");
      root.style.setProperty("--wall-strength", "0");
    }
    return () => {
      root.removeAttribute("data-wallpaper");
    };
  }, [active, strength, layers]);

  /**
   * 视频壁纸的省电纪律（2026-11-20）：
   *   · 窗口隐藏 / 失焦 → pause()，切回来再 play()；
   *   · prefers-reduced-motion → 停在首帧不播；
   *   · 只在这一层播，绝不给面板加每帧合成的东西。
   */
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !active || src?.kind !== "video") return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const sync = () => {
      if (reduced || document.hidden || !document.hasFocus()) v.pause();
      else void v.play().catch(() => {});
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("focus", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("focus", sync);
    };
  }, [active, src]);

  if (!active || !src) return null;
  return (
    <>
      {src.kind === "video" ? (
        <video
          ref={videoRef}
          className="wall-video"
          src={src.url}
          autoPlay
          muted
          loop
          playsInline
          aria-hidden="true"
        />
      ) : (
        <div className="wall" style={{ backgroundImage: `url("${src.url}")` }} aria-hidden="true" />
      )}
      <div className="wall-scrim" aria-hidden="true" />
    </>
  );
}
