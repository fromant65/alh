import type { ArtifactStat, ArtifactStore } from "../artifacts/store";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function persistSpec(
  store: ArtifactStore,
  text: string,
  meta: { runId: string; taskId?: string },
): ArtifactStat {
  return store.putBytes(encoder.encode(text), {
    kind: "report",
    media_type: "text/markdown",
    producer: "driver",
    run_id: meta.runId,
    ...(meta.taskId !== undefined ? { task_id: meta.taskId } : {}),
  });
}

export function readSpec(store: ArtifactStore, ref: string): string {
  return decoder.decode(store.get(ref));
}
