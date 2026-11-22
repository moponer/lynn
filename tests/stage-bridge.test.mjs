import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STAGE_ACTION_DEFS,
  STAGE_ACTION_IDS,
  STAGE_SNAPSHOT_DEBOUNCE_MS,
  isStageActionMsg,
  isStageExitMsg,
  isStageReadyMsg,
  stageActionResultMsg,
  stageEventMsg,
  stageInitMsg,
  stageSnapshotMsg,
} from "../dist/shared/stage-bridge.js";

/**
 * stage.view 数据桥协议（2026-11-21 契约升级）。
 * 这些消息形状就是契约的一部分——第三方插件照它写，冻结在测试里，改形状 = 破约。
 */

test("宿主→iframe 三条消息：形状与 plugin id 固定", () => {
  const init = stageInitMsg("lynn.demo.stage", { desk: "#111" });
  assert.deepEqual(init, {
    lynn: true,
    type: "stage-init",
    plugin: "lynn.demo.stage",
    theme: { desk: "#111" },
  });

  const snap = stageSnapshotMsg("lynn.demo.stage", { jobs: [] });
  assert.equal(snap.type, "stage-snapshot");
  assert.equal(snap.lynn, true);
  assert.equal(snap.plugin, "lynn.demo.stage");
  assert.deepEqual(snap.desk, { jobs: [] }, "desk 原样直传（结构化克隆，不走转换）");

  const ev = stageEventMsg("lynn.demo.stage", { type: "delta" });
  assert.equal(ev.type, "stage-event");
  assert.deepEqual(ev.ev, { type: "delta" }, "内核事件原样转发，不加工");
});

test("快照合并窗口有界：流式补字不能一字一帧，也不能慢到肉眼可见", () => {
  assert.ok(STAGE_SNAPSHOT_DEBOUNCE_MS >= 100, "至少 100ms：流式补字不能一字一帧");
  assert.ok(STAGE_SNAPSHOT_DEBOUNCE_MS <= 400, "至多 400ms：快照滞后不能肉眼可见");
});

test("宿主只认 stage-ready，且 plugin id 必须对上", () => {
  const me = "lynn.demo.stage";
  assert.equal(isStageReadyMsg({ lynn: true, type: "stage-ready", plugin: me }, me), true);
  assert.equal(
    isStageReadyMsg({ lynn: true, type: "stage-ready", plugin: "lynn.other" }, me),
    false,
    "id 不对 = 别的插件的消息，不能替它握手",
  );
  assert.equal(isStageReadyMsg({ lynn: false, type: "stage-ready", plugin: me }, me), false);
  assert.equal(
    isStageReadyMsg({ lynn: true, type: "action", plugin: me }, me),
    false,
    "桥只有读没有写——宿主侧根本不存在 action 通道",
  );
  assert.equal(isStageReadyMsg("junk", me), false);
  assert.equal(isStageReadyMsg(null, me), false);
  assert.equal(isStageReadyMsg(undefined, me), false);
});

test("stage-exit 是唯一第二条出口通道：目标固定 desk，id 必须对上", () => {
  const me = "lynn.demo.stage";
  assert.equal(isStageExitMsg({ lynn: true, type: "stage-exit", plugin: me }, me), true);
  assert.equal(isStageExitMsg({ lynn: true, type: "stage-exit", plugin: "lynn.other" }, me), false);
  assert.equal(isStageExitMsg({ lynn: true, type: "stage-ready", plugin: me }, me), false);
  assert.equal(isStageExitMsg({ lynn: true, type: "exit", plugin: me }, me), false);
  assert.equal(isStageExitMsg(null, me), false);
});

test("stage-action 守卫：action/requestId 必须合法，params 必须是对象", () => {
  const me = "lynn.demo.stage";
  const ok = { lynn: true, type: "stage-action", plugin: me, action: "send", requestId: "c-1", params: { text: "hi" } };
  assert.equal(isStageActionMsg(ok, me), true);
  assert.equal(isStageActionMsg({ ...ok, requestId: 3 }, me), false, "requestId 必须是字符串");
  assert.equal(isStageActionMsg({ ...ok, params: [1, 2] }, me), false, "params 不能是数组");
  assert.equal(isStageActionMsg({ ...ok, action: "任意注入" }, me), true, "动作名先放行，申报与注册表在宿主侧拦");
});

test("动作注册表：整形收紧参数，未开放的动作不存在", () => {
  // send：空文本拒绝，超长截断，mode 只认 queue|steer
  assert.equal(STAGE_ACTION_DEFS.send.shape({ text: "   " }), null);
  const shaped = STAGE_ACTION_DEFS.send.shape({ text: "  下令  ", mode: "steer" });
  assert.deepEqual(shaped, { text: "下令", mode: "steer" });
  assert.equal(STAGE_ACTION_DEFS.send.shape({ text: "x".repeat(5000) }).text.length, 4000, "超长截断");

  // decision.resolve：action 枚举校验
  assert.equal(STAGE_ACTION_DEFS["decision.resolve"].shape({ id: "d1", action: "approve" }), null, "approve 不是裁决动作");
  assert.deepEqual(
    STAGE_ACTION_DEFS["decision.resolve"].shape({ id: "d1", action: "answer", text: "选 A" }),
    { id: "d1", action: "answer", text: "选 A" },
  );

  // task.decide：approve/reject + reason 三要素整形（多余字段剥掉）
  const dec = STAGE_ACTION_DEFS["task.decide"].shape({ taskId: "WO-1", action: "reject", reason: { what: "错", expect: "对", deadline: "明天", extra: "剥掉" } });
  assert.deepEqual(dec, { taskId: "WO-1", action: "reject", reason: { what: "错", expect: "对", deadline: "明天" } });

  // 注册表就是全部：没有"任意 RPC 透传"的口子
  assert.deepEqual(STAGE_ACTION_IDS, ["send", "decision.resolve", "task.decide", "task.cancel", "abort"]);
});

test("stage-action-result 回执：requestId 对应，ok/err 载荷干净", () => {
  const okMsg = stageActionResultMsg("lynn.demo.stage", "c-1", true, { queued: false });
  assert.equal(okMsg.ok, true);
  assert.deepEqual(okMsg.value, { queued: false });
  assert.equal("error" in okMsg, false, "成功回执不带 error");
  const errMsg = stageActionResultMsg("lynn.demo.stage", "c-2", false, undefined, "动作未申报");
  assert.equal(errMsg.ok, false);
  assert.equal(errMsg.error, "动作未申报");
});
