// Ein Rechenkern je Worker. Aufträge und Ergebnisse siehe kernel.ts.
import { createKernel, type KernelJob } from "./kernel";
import { KERNEL_WASM_BASE64 } from "./kernelWasm";

export type WorkerReply =
  | { type: "ready" }
  | { type: "unsupported"; message: string }
  | { type: "result"; value: number[][] | null };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<KernelJob>) => void) | null;
  postMessage(reply: WorkerReply): void;
};

try {
  const run = createKernel(KERNEL_WASM_BASE64);
  ctx.onmessage = (e) => {
    let value: number[][] | null = null;
    try {
      value = run(e.data);
    } catch {
      /* null = diese Rechnung ist gescheitert */
    }
    ctx.postMessage({ type: "result", value });
  };
  ctx.postMessage({ type: "ready" });
} catch (err) {
  ctx.postMessage({ type: "unsupported", message: String(err) });
}
