// What an AI request is for: the action (the task function's name) picks the task group, whose
// staff route may replace the shared model. The German labels live in lib/copy/ai.ts.
import type { TASK_GROUPS } from "../db/schema/ai.ts";

export type TaskGroup = (typeof TASK_GROUPS)[number];

/** Every AI task, by the name recorded on its usage rows, with its task group. */
export const ACTION_GROUPS = {
  extract: "capture",
  extract_jobs: "capture",
  extract_cv: "profile",
  suggest_exclusions: "matching",
  learn_exclusions: "matching",
  suggest_fields: "matching",
  rank_titles: "matching",
  job_query: "matching",
  profile_fit: "matching",
  match_wishes: "matching",
  digest: "summary",
  company_brief: "summary",
  cover_letter: "writing",
  rewrite_letter: "writing",
  edit_paragraph: "writing",
  tailor_cv: "writing",
  fill_form: "writing",
  follow_up_mail: "writing",
  interview_prep: "interview",
  workspace_chat: "workspace",
} as const satisfies Record<string, TaskGroup>;

/** The name a task passes as `action`: one per AI task function. */
export type AiAction = keyof typeof ACTION_GROUPS;
