import { channelIconOf } from "./channel-icons";

/**
 * 渠道品牌图标（2026-11-22）。
 *
 * 与 `VendorBadge` 同一套思路，但**不是同一个组件**，因为两者的使用场景不同：
 *  - `VendorBadge` 是"品牌色方块 + 白色字形"的徽章，用在模型选择器里；
 *  - 这里要的是**纯字形**，要能塞进 tab、分组头、消息徽标，跟着文字色走。
 *
 * ## viewBox 必须逐条取
 *
 * 飞书来自 IconPark（48 网格）、钉钉来自 Ant Design（1024 网格）、
 * 其余 24。写死 `0 0 24 24` 会把飞书和钉钉裁掉大半——这是最容易犯的错，
 * 所以 `viewBox` 记在数据里，组件只负责读。
 *
 * 找不到图标时返回 `null`（调用方退回通用字形），不拿别的渠道冒充。
 */
export function ChannelIcon({
  channel,
  size = 16,
  className,
}: {
  /** 渠道 id 或中文名（feishu / 飞书 / wecom / 企业微信…） */
  channel?: string | null;
  /** 边长（px）。tab 用 16，分组头用 20 */
  size?: number;
  className?: string;
}) {
  const icon = channelIconOf(channel);
  if (!icon) return null;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={`0 0 ${icon.viewBox} ${icon.viewBox}`}
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block", flex: "none" }}
      dangerouslySetInnerHTML={{ __html: icon.body }}
    />
  );
}
