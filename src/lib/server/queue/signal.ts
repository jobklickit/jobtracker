// The running task's abort signal (pg-boss `job.signal`), reachable from deep inside its handler without passing it
// along: the AI call (ai/providers.ts) stops when it aborts. It aborts when the task is cancelled (`cancelJobTasks`
// in boss.ts, e.g. its job was archived or deleted) or the worker stops. Outside a task there is none.
import { AsyncLocalStorage } from "node:async_hooks";

const running = new AsyncLocalStorage<AbortSignal>();

/** The signal of the task this code runs in, if any. */
export function taskSignal(): AbortSignal | undefined {
  return running.getStore();
}

/** Runs `run` as a task with `signal` (none: as it is). */
export function withTaskSignal<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  return signal ? running.run(signal, run) : run();
}

/** Whether the task this code runs in was cancelled; its results must not be stored. */
export const taskCancelled = (): boolean => taskSignal()?.aborted ?? false;
