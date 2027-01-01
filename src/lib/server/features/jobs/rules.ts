// The application's status and its dates. Pure functions:
// commands apply the returned changes inside their own update. Dates are local Europe/Berlin dates ("YYYY-MM-DD").
import { PIPELINE, type JobStatus } from "../../db/schema/index.ts";

export const STATUS_LABELS: Record<JobStatus, string> = {
  NEW: "Hinzugefügt",
  APPLIED: "Beworben",
  INTERVIEW: "Gespräch",
  OFFER: "Angebot",
  REJECTED: "Absage",
};

const berlinCalendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });
/** Today in Berlin as "YYYY-MM-DD". */
export function berlinToday(now = new Date()): string {
  return berlinCalendar.format(now);
}

/** The Berlin date of a timestamp. */
export function berlinDate(at: Date): string {
  return berlinToday(at);
}

/** The status-related fields of a job. */
export interface StatusFields {
  status: JobStatus;
  applicationDate: string | null;
  interviewDate: string | null;
  offerDate: string | null;
  closedDate: string | null;
  closedFrom: string;
  withdrawn: boolean;
  offerAcceptedDate: string | null;
}

const isPipeline = (status: string): status is (typeof PIPELINE)[number] =>
  (PIPELINE as readonly string[]).includes(status);

/**
 * The fields that change when `job` moves to `status` (also on create, with `job.status` the previous status or
 * null). Same status: nothing changes. Any status may follow any other.
 */
export function statusChange(
  job: StatusFields | null,
  status: JobStatus,
  today: string,
): Partial<StatusFields> & { status: JobStatus } {
  const previous = job?.status ?? null;
  const current: StatusFields = job ?? {
    status,
    applicationDate: null,
    interviewDate: null,
    offerDate: null,
    closedDate: null,
    closedFrom: "",
    withdrawn: false,
    offerAcceptedDate: null,
  };
  const change: Partial<StatusFields> & { status: JobStatus } = { status };
  if (previous === status) return change;

  if (current.applicationDate === null && (status === "APPLIED" || status === "INTERVIEW" || status === "OFFER"))
    change.applicationDate = today;
  if (status === "INTERVIEW" && current.interviewDate === null) change.interviewDate = today;
  if (status === "OFFER" && current.offerDate === null) change.offerDate = today;

  if (status === "REJECTED") {
    if (previous && isPipeline(previous)) change.closedFrom = previous;
    if (current.closedDate === null) change.closedDate = today;
  } else if (previous === "REJECTED" || current.closedDate || current.closedFrom || current.withdrawn) {
    change.closedDate = null;
    change.closedFrom = "";
    change.withdrawn = false;
  }
  if (status !== "OFFER" && current.offerAcceptedDate !== null) change.offerAcceptedDate = null;
  return change;
}

/** The furthest progress step (index into PIPELINE), also while closed. */
export function reached(
  job: Pick<StatusFields, "status" | "closedFrom" | "applicationDate" | "interviewDate" | "offerDate">,
): number {
  const status = job.status === "REJECTED" ? job.closedFrom : job.status;
  if (isPipeline(status)) return PIPELINE.indexOf(status);
  // Closed before closed_from was recorded: the last milestone with a date.
  const dates = [true, job.applicationDate, job.interviewDate, job.offerDate];
  return dates.reduce<number>((last, day, index) => (day ? index : last), 0);
}

/** Position on the progress rail; -1 once closed. */
export function step(status: JobStatus): number {
  return isPipeline(status) ? PIPELINE.indexOf(status) : -1;
}

/** The four rail steps with their dates: created (local date), application, interview, offer. */
export function progressSteps(
  job: Pick<StatusFields, "applicationDate" | "interviewDate" | "offerDate"> & { createdAt: Date },
) {
  const dates = [berlinDate(job.createdAt), job.applicationDate, job.interviewDate, job.offerDate];
  return PIPELINE.map((status, index) => ({ status, label: STATUS_LABELS[status], date: dates[index] ?? null }));
}

/** "withdraw": closed by the user. */
export function withdraw(job: StatusFields, today: string) {
  return { ...statusChange(job, "REJECTED", today), withdrawn: true };
}

/** "reopen": back to the step it was closed from. */
export function reopen(job: StatusFields, today: string) {
  return statusChange(job, PIPELINE[reached(job)]!, today);
}

/** Setting an application date on a NEW job moves it to APPLIED. */
export function setApplicationDate(job: StatusFields, applicationDate: string | null, today: string) {
  if (applicationDate && job.status === "NEW") return { ...statusChange(job, "APPLIED", today), applicationDate };
  return { applicationDate };
}
