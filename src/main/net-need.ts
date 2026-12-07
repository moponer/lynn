/**
 * 这张单是否**按简报就该联网**（2026-12-07 用户口径）。
 *
 * 实机：让风铃把桌面客户端做成可交付成品（要打 exe），她卡在"装 electron-builder 要联网，
 * 我不能自己开，你同意我才派"——把系统能力问题变成了用户的决策负担。
 *
 * 判据只认"手段上必然要下载/安装"的信号：打包、构建、装依赖、克隆仓库。
 * 不做泛化的"运行/测试"匹配——那会把不该给网的单也放开，出站闸就形同虚设。
 *
 * 命中即按单授予 network（记审计），风铃无需再问用户。
 */
const NEED_NET =
  /打包|构建|编译成|出安装包|打\s*exe|electron-builder|electron-forge|electron-packager|安装依赖|装依赖|下载依赖|拉取依赖|依赖安装|npm\s+(i|install|ci)\b|yarn\s+(add|install)|pnpm\s+(add|install|i)\b|pip\s+install|git\s+clone|克隆仓库|下载.{0,6}(资源|包|依赖)/i;

export function briefNeedsNetwork(brief: string, acceptance: readonly string[] = []): boolean {
  const text = `${brief ?? ""}\n${(acceptance ?? []).join("\n")}`;
  return NEED_NET.test(text);
}
