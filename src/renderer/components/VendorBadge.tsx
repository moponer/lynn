import { vendorIconOf, VENDOR_FALLBACK } from "./vendor-icons";

/**
 * 供应商品牌图标（2026-11-20）：真实厂商 logo，不再用通用 CPU 图标冒充。
 *
 * 有真实 SVG 的（simple-icons 收录）：渲染官方 path + 品牌色底 + 白色字形；
 * 没有的（智谱 / OpenAI / Gemini 等）：官方品牌色 + 单字，明确不是假 logo。
 */
export function VendorBadge({
  provider,
  label,
  baseUrl,
  size = 18,
}: {
  provider?: string;
  label?: string;
  baseUrl?: string;
  size?: number;
}) {
  const icon = vendorIconOf(provider, label, baseUrl);
  if (icon) {
    return (
      <span
        className="vendor-badge"
        aria-hidden="true"
        title={icon.title}
        style={{
          width: size,
          height: size,
          background: icon.hex,
          borderRadius: Math.max(3, Math.round(size * 0.25)),
        }}
      >
        <svg viewBox="0 0 24 24" width="62%" height="62%" fill="currentColor" aria-hidden="true">
          <path d={icon.path} />
        </svg>
      </span>
    );
  }
  // 兜底：按厂商关键词找官方色 + 单字
  const text = [provider, label, baseUrl].filter(Boolean).join(" ").toLowerCase();
  const key = Object.keys(VENDOR_FALLBACK).find((k) => text.includes(k));
  const fb = key ? VENDOR_FALLBACK[key] : { short: (label || provider || "?").slice(0, 1).toUpperCase(), color: "#61717F" };
  return (
    <span
      className="vendor-badge vendor-badge-fallback"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        background: fb.color,
        borderRadius: Math.max(3, Math.round(size * 0.25)),
        fontSize: Math.max(9, Math.round(size * 0.5)),
      }}
    >
      {fb.short}
    </span>
  );
}
