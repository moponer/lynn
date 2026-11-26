// 多会话线程（M1-14）：一个线程 = 一段独立对话（feed + history + Pi 会话目录）。
// 落盘：`threads/index.json` 存索引，`threads/<id>.json` 存对话内容，Pi 会话在 `<id>/pi/`。
//
// ## 数据完整性修复（架构审查 P0-#1，2026-11-22）
// 事故场景：旧版 saveState/writeIndex 直接 fs.writeFileSync 覆盖目标文件——非原子。
// 断电/崩溃恰好落在写一半时，盘上是半截 JSON；loadState 的 catch 又静默返回
// {feed:[],history:[]}，结果整群对话无声清零，用户毫无感知。
// 修复策略（对齐 task-store.ts 的 tmp+rename 纪律）：
//  - 写：先写 <file>.tmp，再 renameSync 覆盖。Windows 上 Node 的 rename 是
//    MoveFileEx 语义，可直接覆盖已存在文件，不必先 unlink。rename 原子：盘上
//    要么是旧完整版、要么是新完整版，不会再出现半截。
//  - 备份：rename 前把旧文件复制为 <file>.bak，保留上一份完好副本；bak 写失败
//    try/catch 降级，绝不阻塞主写入（主写入才是数据本体）。
//  - 读：主文件 parse 失败 → 试 .bak；bak 救回则回调 onRecover({id,recovered:true})，
//    两者都坏才归零并回调 recovered:false——让内核有机会提示用户，不再静默。
// 踩坑预案：
//  1. bak 只收「完好副本」：旧主文件 parse 失败就不覆盖 bak——否则外部损坏发生后，
//     下一次 saveState 会把坏内容拷进 bak，把唯一救命副本也冲掉。
//  2. 主、bak 都不存在 = 新线程从未落盘，是正常空态，不触发恢复通知（不是事故）。
//  3. onRecover 回调自身抛错要吞掉：通知失败不能反过来弄坏读盘。
//  4. remove(id) 连带清 .bak/.tmp，不留孤儿文件。
//  5. index.json 同样 tmp+rename（索引损坏影响面小，不做 bak，但原子性必须有）。
// 兼容：constructor 第二参 opts 可选，不传时行为与旧版一致（kernel 接线由主审做）。
import * as fs from "node:fs";
import { renameWithRetry } from "./fs-atomic";
import * as path from "node:path";
import type { FeedCard } from "../shared/contract";
import { normalizeFeedCards } from "../shared/feed-clean";
import { normalizeRoots, primaryOf, type RootSet } from "./roots";

export interface ThreadMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /**
   * 会话的根集合（工作区模型，2026-11-10）：主根 + 附加只读/可写根。
   * 不同会话各带一套根，"审查 A 项目"和"整理 B 资料"不会互相串目录。
   */
  roots?: RootSet;
  /**
   * 主根的镜像（兼容旧代码/旧数据）：只读派生，改根时与 roots 一起同步。
   * 新代码请用 roots。
   */
  projectRoot?: string;
  /**
   * 项目身份（2026-11-12）：这个群在做哪个项目。
   * 项目是跨群的一等实体（同一个目录 = 同一个项目），改名跟着项目走。
   */
  projectId?: string;
  /** 这个对话单独指定的模型；不设 = 跟随全局默认模型 */
  modelId?: string;
  /**
   * 群里最近一条消息的摘要（2026-11-12 群聊模式，左栏微信式群列表用）。
   * 内核落盘——跨会话也能看见"这个群在聊什么"，不用逐个切进去读。
   */
  lastPreview?: string;
  /** 最近一次有消息的时刻（ISO） */
  lastAt?: string;
  /** 置顶：群列表里排在最前 */
  pinned?: boolean;
  /**
   * 未读计数（微信式群列表）：这个群在你没看的时候又发生了多少事。
   * 切进该群即清零。
   */
  unread?: number;
  /**
   * 群公告 = 这个群的「全局段」（2026-11-12 借 leader 的多 agent 并行段）：
   * 整体干什么、谁管哪段、接缝在哪、共享写入点归谁。
   * leader 那句「接缝没人接是头号事故」——接缝得有人认领，所以它得是群级可见的事实，
   * 而不是藏在某一张单的简报里。
   */
  announcement?: string;
  /**
   * 被用户「终止任务」的时刻（2026-11-15）：本群的后台动作（成员执行、心跳、巡检、
   * 验收叫醒、定时任务注入）全部停手，直到用户在这个群发出新消息才清掉。
   */
  haltedAt?: string;
}

export interface ThreadState {
  feed: FeedCard[];
  history: { role: "user" | "assistant"; content: string }[];
  /** 会话累计用量（C4）：切回来时顶栏读数跟着会话走，不是一刀清零 */
  usage?: { sessionIn: number; sessionOut: number; cacheRead?: number; cacheWrite?: number; cost?: number; tokensUsed: number };
}

/** ThreadStore 可选钩子：不传 = 完全兼容旧行为（测试/壳层无需感知） */
export interface ThreadStoreOpts {
  /**
   * 恢复通知：loadState 发现主文件损坏时回调。
   * recovered=true = 从 .bak 救回上一份完好副本；false = 主+bak 都坏，彻底归零。
   */
  onRecover?: (info: { id: string; recovered: boolean }) => void;
}

export class ThreadStore {
  private readonly dir: string;
  private readonly onRecover?: ThreadStoreOpts["onRecover"];

  constructor(dataRoot: string, opts?: ThreadStoreOpts) {
    this.dir = path.join(dataRoot, "threads");
    this.onRecover = opts?.onRecover;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private get indexFile(): string {
    return path.join(this.dir, "index.json");
  }

  list(): ThreadMeta[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexFile, "utf-8")) as { threads?: ThreadMeta[] };
      return Array.isArray(raw.threads) ? raw.threads : [];
    } catch {
      return [];
    }
  }

  private writeIndex(threads: ThreadMeta[]): void {
    // 原子写（P0-#1）：半截 index 会让群列表整个消失；tmp+rename 保证要么旧要么新。
    const tmp = `${this.indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ threads }, null, 2), "utf-8");
    renameWithRetry(tmp, this.indexFile);
  }

  get(id: string): ThreadMeta | null {
    return this.list().find((t) => t.id === id) ?? null;
  }

  /**
   * 建会话。roots 支持 RootSet（推荐）或旧的项目根字符串。
   * 不传 = 无根（由内核按默认工作区兜底，不在存储层猜）。
   */
  create(title?: string, roots?: RootSet | string): ThreadMeta {
    const at = new Date().toISOString();
    const normalized = typeof roots === "string" ? normalizeRoots({ primary: roots }) : normalizeRoots(roots);
    const meta: ThreadMeta = {
      id: `th-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: (title?.trim() || "新群").slice(0, 40),
      createdAt: at,
      updatedAt: at,
      ...(normalized ? { roots: normalized } : {}),
      ...(primaryOf(normalized) ? { projectRoot: primaryOf(normalized) } : {}),
    };
    const threads = this.list();
    threads.unshift(meta);
    this.writeIndex(threads);
    this.saveState(meta.id, { feed: [], history: [] });
    fs.mkdirSync(this.piDir(meta.id), { recursive: true });
    return meta;
  }

  /** 改这个会话的根集合（主根镜像同步落盘，旧代码照常可读） */
  setRoots(id: string, roots: RootSet): ThreadMeta {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`会话不存在：${id}`);
    const normalized = normalizeRoots(roots) ?? { extras: [] };
    t.roots = normalized;
    const primary = primaryOf(normalized);
    if (primary) t.projectRoot = primary;
    else delete t.projectRoot;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
    return t;
  }

  /**
   * 旧入口：改主根（**不是**项目身份——项目身份走 setProjectId）。
   * 附加根保留；改了主根的群要自己重新绑定项目（内核在切根时做）。
   */
  setProject(id: string, projectRoot: string): ThreadMeta {
    const t = this.get(id);
    if (!t) throw new Error(`会话不存在：${id}`);
    const base = normalizeRoots(t.roots) ?? { extras: [] };
    return this.setRoots(id, { ...base, primary: path.resolve(projectRoot) });
  }

  /** 绑定项目身份（传 null = 解绑：这次不用项目） */
  setProjectId(id: string, projectId: string | null): ThreadMeta {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`会话不存在：${id}`);
    if (projectId) t.projectId = projectId;
    else delete t.projectId;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
    return t;
  }

  /** 给这个对话单独指定模型；传 null = 跟随全局默认 */
  setModel(id: string, modelId: string | null): ThreadMeta {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`会话不存在：${id}`);
    if (modelId) t.modelId = modelId;
    else delete t.modelId;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
    return t;
  }

  rename(id: string, title: string): ThreadMeta {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`会话不存在：${id}`);
    t.title = title.trim().slice(0, 40) || t.title;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
    return t;
  }

  touch(id: string): void {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) return;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
  }

  /** 记群里最近一条消息摘要 + 时刻（微信式群列表用） */
  setPreview(id: string, preview: string, at?: string): void {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) return;
    t.lastPreview = preview.slice(0, 120);
    t.lastAt = at ?? new Date().toISOString();
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
  }

  /** 置顶 / 取消置顶（群列表） */
  setPinned(id: string, pinned: boolean): ThreadMeta {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`会话不存在：${id}`);
    t.pinned = pinned;
    this.writeIndex(threads);
    return t;
  }

  /**
   * 未读 +1（这个群在你没看的时候又有动静了）。
   * 只给"落在别群"的卡用——用户自己发的消息不算"自己没看"。
   */
  bumpUnread(id: string, n = 1): void {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) return;
    t.unread = (t.unread ?? 0) + n;
    this.writeIndex(threads);
  }

  /** 切进这个群 = 都看过了（未读清零） */
  markRead(id: string): void {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t || !t.unread) return;
    t.unread = 0;
    this.writeIndex(threads);
  }

  /** 群公告（全局段）：写空串 = 清空 */
  setAnnouncement(id: string, text: string): void {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) throw new Error(`会话不存在：${id}`);
    const value = text.trim().slice(0, 2000);
    if (value) t.announcement = value;
    else delete t.announcement;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
  }

  /** 终止 / 恢复这个群的后台动作（2026-11-15）：恢复 = 用户发了新消息 */
  setHalted(id: string, halted: boolean): void {
    const threads = this.list();
    const t = threads.find((x) => x.id === id);
    if (!t) return;
    if (halted) t.haltedAt = new Date().toISOString();
    else delete t.haltedAt;
    t.updatedAt = new Date().toISOString();
    this.writeIndex(threads);
  }

  /** 这个群现在是不是被终止了（读盘口径，内核另有内存副本） */
  isHalted(id: string): boolean {
    return Boolean(this.get(id)?.haltedAt);
  }

  remove(id: string): void {
    this.writeIndex(this.list().filter((t) => t.id !== id));
    fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
    // 连带清备份/临时残留（P0-#1）：删群不清 bak 会留孤儿文件，还会被误当恢复源
    fs.rmSync(path.join(this.dir, `${id}.json.bak`), { force: true });
    fs.rmSync(path.join(this.dir, `${id}.json.tmp`), { force: true });
    fs.rmSync(this.piDir(id), { recursive: true, force: true });
  }

  stateFile(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  piDir(id: string): string {
    return path.join(this.dir, id, "pi");
  }

  /** 运行台账（P0，2026-11-25）：目标 + 决策，按群一份 */
  ledgerFile(id: string): string {
    return path.join(this.dir, id, "ledger.json");
  }

  saveState(id: string, state: ThreadState): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.stateFile(id);
    const tmp = `${file}.tmp`;
    // 原子写（P0-#1）：先写 tmp 再 rename 覆盖，断电也不会留下半截主文件
    fs.writeFileSync(tmp, JSON.stringify(state), "utf-8");
    // 备份上一份完好副本。只收「能 parse 的旧文件」：旧文件已损坏时不覆盖 bak，
    // 否则会把唯一救命副本也冲掉（见头注踩坑 1）。bak 失败降级，不阻塞主写入。
    try {
      if (fs.existsSync(file)) {
        const old = fs.readFileSync(file, "utf-8");
        JSON.parse(old); // 校验完好性；坏了就跳过备份，保留现有 bak
        fs.writeFileSync(`${file}.bak`, old, "utf-8");
      }
    } catch {
      /* 备份失败降级：主写入照常进行 */
    }
    renameWithRetry(tmp, file);
    this.touch(id);
  }

  /** 读单个状态文件并归一化；不存在/读失败/parse 失败一律返回 null（由调用方决定降级） */
  private parseStateFile(file: string): ThreadState | null {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as ThreadState;
      return {
        // 归一化（2026-11-22）：老盘里可能有重复 id / 撞车 seq 的卡，读的时候先修一遍，
        // 保证所有读取方（渲染快照、跨群写卡、检索）看到的 key 都唯一、顺序都稳定。
        feed: Array.isArray(raw.feed) ? normalizeFeedCards(raw.feed) : [],
        history: Array.isArray(raw.history) ? raw.history : [],
        usage: raw.usage,
      };
    } catch {
      return null;
    }
  }

  loadState(id: string): ThreadState {
    const file = this.stateFile(id);
    const bak = `${file}.bak`;
    // 主、bak 都不存在 = 从未落盘的新线程：正常空态，不是事故，不通知（头注踩坑 2）
    if (!fs.existsSync(file) && !fs.existsSync(bak)) return { feed: [], history: [] };
    const main = this.parseStateFile(file);
    if (main) return main;
    // 主文件坏了 → 试 bak（P0-#1）：救回 = recovered:true；都坏才归零 = recovered:false
    const backup = this.parseStateFile(bak);
    this.notifyRecover(id, backup !== null);
    return backup ?? { feed: [], history: [] };
  }

  /** 恢复通知：回调自身抛错要吞掉——通知失败不能反过来弄坏读盘（头注踩坑 3） */
  private notifyRecover(id: string, recovered: boolean): void {
    try {
      this.onRecover?.({ id, recovered });
    } catch {
      /* 忽略回调异常 */
    }
  }

  /** 历史可搜：按关键词找会话，给上下文片段（每条 ≤60 字） */
  search(q: string, limit = 20): { id: string; title: string; hits: string[] }[] {
    const key = q.trim().toLowerCase();
    if (!key) return [];
    const out: { id: string; title: string; hits: string[] }[] = [];
    for (const t of this.list()) {
      const st = this.loadState(t.id);
      const hits: string[] = [];
      for (const c of st.feed) {
        const text = `${c.text ?? ""} ${c.title ?? ""} ${c.body ?? ""}`;
        if (text.toLowerCase().includes(key)) {
          const i = text.toLowerCase().indexOf(key);
          hits.push(text.slice(Math.max(0, i - 20), i + 40).trim());
          if (hits.length >= 3) break;
        }
      }
      if (!hits.length) {
        for (const h of st.history) {
          if (h.content.toLowerCase().includes(key)) {
            hits.push(h.content.slice(0, 60));
            if (hits.length >= 3) break;
          }
        }
      }
      if (hits.length) out.push({ id: t.id, title: t.title, hits });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 自动命名：首条用户消息前 20 字 */
  autoTitle(threadId: string, text: string): void {
    const t = this.get(threadId);
    if (!t || t.title !== "新群") return;
    this.rename(threadId, text.trim().slice(0, 20) || "新群");
  }
}
