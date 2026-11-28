/// <reference types="vite/client" />

/** 以字符串形式内联任意文件（2026-11-28：pptx 渲染库的 Worker 源码） */
declare module "*?raw" {
  const src: string;
  export default src;
}

declare module "@file-viewer/pptx/worker/pptx.worker.js?raw" {
  const src: string;
  export default src;
}
