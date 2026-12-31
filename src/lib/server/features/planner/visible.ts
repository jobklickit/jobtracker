// Which tasks show. A pure rule: the overview, the job page's
// task list and the calendar feed all ask it.
import type { JobStatus } from "../../db/schema/index.ts";

export interface TaskVisibility {
  dismissed: boolean;
  completed: boolean;
  /** "" for the user's own tasks. */
  suggestionKey: string;
  /** The user touched a suggested step. */
  modified: boolean;
}

/**
 * Own tasks always; suggested steps while they fit the job's status (APPLIED, or INTERVIEW except "followup"), or
 * once the user touched or completed them. A dismissed step never shows. `jobStatus` is null for a general task.
 */
export function visible(task: TaskVisibility, jobStatus: JobStatus | null): boolean {
  if (task.dismissed) return false;
  return (
    !task.suggestionKey ||
    task.modified ||
    task.completed ||
    jobStatus === "APPLIED" ||
    (jobStatus === "INTERVIEW" && task.suggestionKey !== "followup")
  );
}
