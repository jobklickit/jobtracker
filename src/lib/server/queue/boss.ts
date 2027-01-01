import { PgBoss, type Job } from "pg-boss";
import { env } from "../env.ts";
import { withTaskSignal } from "./signal.ts";

/**
 * Background work. Every slow operation is a task: idempotent, keyed (e.g. `digest:<jobId>`), retried with backoff.
 * Queues use the `stately` policy, so per key at most one job waits and one runs: a double click or a retry while a
 * job is queued cannot enqueue it twice.
 */
export interface TaskDefinition<T extends object> {
  name: string;
  handler: (data: T, job: Job<T>) => Promise<void>;
  retryLimit?: number;
  /** Seconds before the first retry; doubled on each further attempt. */
  retryDelay?: number;
  /** Delete finished jobs after this many seconds (default 7 days); short for payloads that hold a secret. */
  deleteAfterSeconds?: number;
  /** Run on a schedule in the worker: a cron expression in Europe/Berlin time. */
  cron?: string;
}

const tasks = new Map<string, TaskDefinition<object>>();
const redefined = new Set<string>();

/**
 * Registers a task. A second definition under the same name replaces the first: the dev server's hot reload runs a
 * changed module again. Two modules sharing a name is still a mistake; `tests/task-registry.test.ts` loads every
 * task module once and fails on any name in `redefinedTasks()`.
 */
export function defineTask<T extends object>(definition: TaskDefinition<T>): TaskDefinition<T> {
  if (tasks.has(definition.name)) redefined.add(definition.name);
  tasks.set(definition.name, definition as unknown as TaskDefinition<object>);
  return definition;
}

/** Task names defined more than once in this process. */
export function redefinedTasks(): string[] {
  return [...redefined].sort();
}

let boss: Promise<PgBoss> | undefined;
const created = new Set<string>();

export function getBoss(): Promise<PgBoss> {
  boss ??= (async () => {
    // Web and worker each have an application pool of ten. Keep both queue
    // pools within the 40 connections alongside LISTEN, health checks and backups.
    const instance = new PgBoss({ ...env.postgres, schema: "pgboss", max: 4 });
    instance.on("error", (error) => console.error("queue error", error));
    await instance.start();
    return instance;
  })();
  return boss;
}

/** The task's queue, created on first use (route modules may define tasks after the queue started). */
async function queueFor(task: TaskDefinition<object>): Promise<PgBoss> {
  const instance = await getBoss();
  if (!created.has(task.name)) {
    await instance.createQueue(task.name, {
      policy: "stately",
      retryLimit: task.retryLimit ?? 3,
      retryDelay: task.retryDelay ?? 10,
      retryBackoff: true,
      ...(task.deleteAfterSeconds === undefined ? {} : { deleteAfterSeconds: task.deleteAfterSeconds }),
    });
    created.add(task.name);
  }
  return instance;
}

/**
 * A task about one saved job (payload `{ jobId }`) keeps a heartbeat, so its cancellation reaches a running handler:
 * the worker confirms its claim every HEARTBEAT_REFRESH seconds, finds it gone and aborts the job's signal
 * (queue/signal.ts). A worker that dies without heartbeats has its job retried after JOB_HEARTBEAT seconds.
 */
const JOB_HEARTBEAT = 30;
const HEARTBEAT_REFRESH = 2;

const aboutJob = (data: object) => typeof (data as { jobId?: unknown }).jobId === "number";

/** Enqueues a task. Returns the job id, or null when a job with the same key is already waiting. */
export async function enqueue<T extends object>(
  task: TaskDefinition<T>,
  data: T,
  { key }: { key: string },
): Promise<string | null> {
  const instance = await queueFor(task as unknown as TaskDefinition<object>);
  return instance.send(task.name, data, {
    singletonKey: key,
    ...(aboutJob(data) ? { heartbeatSeconds: JOB_HEARTBEAT } : {}),
  });
}

const OPEN_STATES = new Set(["created", "retry", "active"]);

/**
 * Cancels every task about the saved jobs `jobIds` (payload `{ jobId }`), in every queue, also those of tasks this
 * process never defined: waiting and retrying ones never run, a running one's signal aborts within HEARTBEAT_REFRESH
 * seconds and its AI call stops. For an archived or deleted job. Returns how many were cancelled.
 */
export async function cancelJobTasks(jobIds: number[]): Promise<number> {
  if (!jobIds.length) return 0;
  const instance = await getBoss();
  let cancelled = 0;
  for (const queue of await instance.getQueues()) {
    for (const jobId of jobIds) {
      const found = await instance.findJobs(queue.name, { data: { jobId } });
      const open = found.filter((job) => OPEN_STATES.has(job.state)).map((job) => job.id);
      if (!open.length) continue;
      await instance.cancel(queue.name, open);
      cancelled += open.length;
    }
  }
  return cancelled;
}

/** Starts consuming every defined task and registers the schedules (the worker process). */
export async function work(): Promise<void> {
  for (const task of tasks.values()) {
    const instance = await queueFor(task);
    await instance.work<object>(task.name, { heartbeatRefreshSeconds: HEARTBEAT_REFRESH }, async ([job]) => {
      if (job) await withTaskSignal(job.signal, () => task.handler(job.data, job));
    });
    if (task.cron) await instance.schedule(task.name, task.cron, {}, { tz: "Europe/Berlin" });
  }
}

/**
 * Test mode: runs every waiting job of the given tasks in this process until the queues are empty, so tests see a
 * task's effect without a worker. Failures are recorded on the job (and retried later) exactly as in the worker.
 */
export async function drain(...only: TaskDefinition<never>[]): Promise<number> {
  const names = only.length ? only.map((task) => task.name) : [...tasks.keys()];
  let ran = 0;
  for (let progress = true; progress;) {
    progress = false;
    for (const name of names) {
      const task = tasks.get(name);
      if (!task) continue;
      const instance = await queueFor(task);
      for (const job of await instance.fetch<object>(name, { batchSize: 10 })) {
        ran += 1;
        progress = true;
        try {
          await withTaskSignal(job.signal, () => task.handler(job.data, job));
          await instance.complete(name, job.id);
        } catch (error) {
          await instance.fail(name, job.id, { message: String(error) });
        }
      }
    }
  }
  return ran;
}

export async function stopBoss(options: { graceful?: boolean } = {}): Promise<void> {
  const instance = await boss;
  boss = undefined;
  created.clear();
  // `stop` resolves once running handlers finished (graceful) or the timeout passed.
  await instance?.stop({ graceful: options.graceful ?? true, timeout: 60_000 });
}
