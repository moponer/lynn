# ripgrep（随包分发）

- 版本：**14.1.0**（rev e50df40a19，x86_64-pc-windows-msvc）
- 来源：https://github.com/BurntSushi/ripgrep/releases/tag/14.1.0
- 许可：MIT / Unlicense（双许可，可再分发；见上游 LICENSE-MIT 与 UNLICENSE）
- 用途：`grep` 工具的执行体（`src/main/toolkit.ts`），替代原来的同步 JS 递归遍历。

## 为什么随包带二进制

用户要求：递归找内容要走 ripgrep，而不是 `Get-ChildItem -Recurse` 或 JS 同步扫盘。
本项目**零网络依赖**（断网必须可用），所以不能运行时下载，只能随安装包分发。

## 替换/升级

换新版本时：把新平台的 `rg.exe` 覆盖本文件，并同步改上面三行（版本 / 来源 / 许可）。
若目标机器有其他架构（arm64 / linux / mac），需要按平台各带一份——目前只发 Windows x64。
