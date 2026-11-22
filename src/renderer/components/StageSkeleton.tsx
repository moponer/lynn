import { useT } from "../i18n";
import { Skeleton } from "./Skeleton";

/**
 * 舞台骨架屏（2026-11-21）。
 *
 * 为什么需要：切到全景台是**一整棵新树 + 一张全尺寸 Canvas**（球面离屏层要画
 * 星点 / 大气 / 球面明暗），第一帧的同步代价能到几十毫秒。点击后如果什么都不变，
 * 用户只会觉得"卡住了"。
 *
 * 用法：只给**冷启动**的舞台用（第一次挂载那一帧）。已经挂载过的舞台再切回来
 * 是同步显示，加骨架屏反而闪一下 —— 这是本仓库对骨架屏的一贯纪律
 * （见 Skeleton.tsx 头注：只在真的会跳的地方加）。
 *
 * 版式照三栏骨架画，不画假数据、不写假标题：只有灰块，读屏器读一句"正在切换视图"。
 */
export function StageSkeleton({ kind }: { kind: "desk" | "console" | "plugin" }) {
  const t = useT();
  return (
    <div className="sk-stage" role="status" aria-live="polite">
      <span className="sr-only">{t("app.stageLoading")}</span>
      <div className="sk-stage-top" aria-hidden="true">
        <span className="sk-block sk-stage-brand" />
        <span className="sk-block sk-stage-chip" />
        <span className="sk-block sk-stage-chip" />
      </div>
      <div className={`sk-stage-cols${kind === "desk" ? " desk" : ""}`} aria-hidden="true">
        {kind === "plugin" ? (
          <div className="sk-stage-card grow sk-stage-full">
            <Skeleton lines={8} />
          </div>
        ) : (
          <>
            <div className="sk-stage-col">
              <div className="sk-stage-card grow">
                <Skeleton rows={5} />
              </div>
              <div className="sk-stage-card">
                <Skeleton lines={3} />
              </div>
            </div>
            <div className="sk-stage-col">
              <div className="sk-stage-card grow">
                <Skeleton lines={7} />
              </div>
              <div className="sk-stage-card">
                <Skeleton lines={3} />
              </div>
            </div>
            <div className="sk-stage-col">
              <div className="sk-stage-card">
                <Skeleton rows={3} />
              </div>
              <div className="sk-stage-card grow">
                <Skeleton lines={5} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
