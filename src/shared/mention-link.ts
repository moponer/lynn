/**
 * 把正文里的 @某人 变成可着色的链接（2026-11-27 用户要求）。
 *
 * 用户原话：「@办公文档工程师 这种应该用主色比如蓝色显示分层」。
 * 纯文本里没法着色，而渲染层用 react-markdown（没有开 rehype-raw，不允许注入 HTML）。
 * 所以走一条安全通道：把 @名字 改写成 `[@名字](mention:名字)`，
 * 再由 RichText 的 a 渲染器把 `mention:` 协议渲染成着色的 span —— 不开 HTML 注入面。
 *
 * 三条纪律：
 *  - 代码块（``` 围栏内）和行内代码（`...`）不动，否则会改坏命令与文件名；
 *  - 邮箱/路径里的 @ 不认（前面紧邻字母数字点时跳过）；
 *  - 名字最长 24 字符，遇到空白与标点就停。
 */

const NAME = "\\w\\u4e00-\\u9fa5·\\-";

/** 单行内的 @提及替换（跳过行内代码片段） */
function linkifyLine(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    // 行内代码：整段原样跳过
    if (line[i] === "`") {
      const end = line.indexOf("`", i + 1);
      if (end > i) {
        out += line.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if (line[i] === "@") {
      const prev = i > 0 ? line[i - 1] : "";
      const prevIsWordy = /[\w.\-@]/.test(prev);
      const m = new RegExp(`^@([${NAME}]{1,24})`).exec(line.slice(i));
      if (m && !prevIsWordy) {
        out += `[@${m[1]}](mention:${encodeURIComponent(m[1])})`;
        i += m[0].length;
        continue;
      }
    }
    out += line[i];
    i += 1;
  }
  return out;
}

export function linkifyMentions(text: string): string {
  const s = String(text ?? "");
  if (!s.includes("@")) return s;
  let inFence = false;
  return s
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      return inFence ? line : linkifyLine(line);
    })
    .join("\n");
}
