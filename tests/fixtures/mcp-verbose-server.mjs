// 测试用 MCP server：故意带超长描述，验证工具面压缩（2026-11-20）
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

const LONG = "这段说明非常长，用来模拟第三方 server 把整篇文档塞进 description。".repeat(40);

const TOOLS = [
  {
    name: "verbose",
    description: LONG,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: LONG },
        mode: { type: "string", enum: ["fast", "slow"] },
      },
      required: ["path"],
    },
  },
  {
    name: "tiny",
    description: "短说明",
    inputSchema: { type: "object", properties: { n: { type: "number" } } },
  },
];

rl.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "verbose-fixture", version: "1.0.0" } });
      break;
    case "tools/list":
      reply({ tools: TOOLS });
      break;
    default:
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
  }
});
