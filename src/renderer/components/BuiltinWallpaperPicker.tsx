import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "./Icon";

/**
 * 内置壁纸选择（2026-11-20）。
 *
 * 4 张图 + 3 段视频随应用发布在 `builtin-wallpapers/`，由主进程列清单
 * （app.builtinWallpapers）。选中的值写进 prefs.wallpaper 的是 `builtin:<文件名>`，
 * 由 app.readWallpaper 解析成真实路径 —— 这样打包后路径变化也不影响老配置。
 *
 * 缩略图只读图片：视频动辄十几 MB，为了一个缩略图读进内存不值当，用图标代替。
 */
type Item = { id: string; label: string; kind: "image" | "video"; bytes: number };

export function BuiltinWallpaperPicker({
  current,
  onPick,
  disabled,
}: {
  current: string;
  onPick: (id: string) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const [items, setItems] = useState<Item[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  /** 拉清单失败（最典型：主进程还是旧版本，没有 app.builtinWallpapers 这个方法） */
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await window.lynn.rpc("app.builtinWallpapers");
        if (!alive) return;
        if (!r?.items?.length) {
          setFailed(true);
          return;
        }
        setItems(r.items);
        for (const it of r.items) {
          if (it.kind !== "image") continue;
          const w = await window.lynn.rpc("app.readWallpaper", { path: it.id });
          if (!alive) return;
          if (w?.ok && w.dataUrl) setThumbs((m) => ({ ...m, [it.id]: w.dataUrl }));
        }
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!items.length) {
    // 宁可说清楚，也不要什么都不画（实机：后台没重启，用户完全看不到这一块）
    return failed ? <small className="sf-hint">{t("look.wallBuiltinEmpty")}</small> : null;
  }
  return (
    <div className="wp-gallery" role="listbox" aria-label={t("look.wallBuiltin")}>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          role="option"
          aria-selected={current === it.id}
          className={`wp-tile${current === it.id ? " on" : ""}`}
          title={`${it.label} · ${it.kind === "video" ? t("look.wallVideo") : t("look.wallImage")} · ${Math.max(1, Math.round(it.bytes / 1024 / 1024))}MB`}
          disabled={disabled}
          onClick={() => onPick(it.id)}
        >
          {it.kind === "image" && thumbs[it.id] ? (
            <img className="wp-thumb" src={thumbs[it.id]} alt="" draggable={false} />
          ) : (
            <span className="wp-thumb wp-thumb-void">
              <Icon name={it.kind === "video" ? "play" : "eye"} size="md" />
            </span>
          )}
          <span className="wp-label">{it.label}</span>
        </button>
      ))}
    </div>
  );
}
