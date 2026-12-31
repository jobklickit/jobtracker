// German names of AI requests: the task groups the staff area routes, and the label of a usage
// row by its action (the task function's name). Shared by the settings page, the staff area and the server's monthly
// summary, which groups requests by label.

/** Task groups, in the order the route form offers them ("Aufgabe"). Repeated from the database schema's check. */
export const TASK_GROUP_LABELS = {
  capture: "Stellen erfassen",
  profile: "Lebenslauf und Profil",
  matching: "Profil-Abgleich und Suchwünsche",
  summary: "Stellen zusammenfassen",
  writing: "Anschreiben und Texte",
  interview: "Gesprächsvorbereitung",
  workspace: "Bewerbungsüberblick",
} as const;

/** What the user sees for a request, by action. Retired actions stay for older rows. */
export const ACTION_LABELS: Readonly<Record<string, string>> = {
  extract: "Anzeige auswerten",
  extract_jobs: "Stellen aus Datei lesen",
  extract_cv: "Lebenslauf lesen",
  onboarding_chat: "Profil-Chat",
  suggest_exclusions: "Ausschlusswörter vorschlagen",
  learn_exclusions: "Ausschlüsse aus Verworfenen lernen",
  suggest_fields: "Suchfelder vorschlagen",
  rank_titles: "Scan: Stellentitel einschätzen",
  job_query: "Jobsuche formulieren",
  profile_fit: "Profil-Abgleich",
  match_wishes: "Suchwünsche abgleichen",
  digest: "Anzeige zusammenfassen",
  company_brief: "Firma zusammenfassen",
  cover_letter: "Anschreiben entwerfen",
  rewrite_letter: "Anschreiben überarbeiten",
  edit_paragraph: "Absatz im Anschreiben bearbeiten",
  tailor_cv: "Lebenslauf anpassen",
  write_note: "Notiz schreiben",
  fill_form: "Bewerbungsformular ausfüllen",
  follow_up_mail: "Nachfrage entwerfen",
  week_note: "Wochennotiz",
  learning_plan: "Lernplan erstellen",
  interview_prep: "Gesprächsvorbereitung",
  chat: "Chat zur Stelle",
  explain: "Erklärung",
  workspace_chat: "KI-Assistent",
};

/** Rows recorded before `action` existed only know the schema name: the closest action for their label. */
const SCHEMA_ACTIONS: Readonly<Record<string, string>> = {
  JobFields: "extract",
  JobList: "extract_jobs",
  CVFields: "extract_cv",
  OnboardingReply: "onboarding_chat",
  ExclusionKeywords: "suggest_exclusions",
  LearnedExclusions: "learn_exclusions",
  FieldSuggestions: "suggest_fields",
  TitleFits: "rank_titles",
  JobQuery: "job_query",
  ProfileFit: "profile_fit",
  WishFits: "match_wishes",
  Digest: "digest",
  CompanyBrief: "company_brief",
  CoverLetterDraft: "cover_letter",
  NoteDraft: "write_note",
  FormAnswers: "fill_form",
  InterviewPrep: "interview_prep",
  ChatReply: "chat",
  Explanation: "explain",
  WorkspaceAnswer: "workspace_chat",
  LearningPlanDraft: "learning_plan",
};

/** The label of a usage row: by its action, else by its schema name (`task`), else "KI-Anfrage". */
export function usageLabel(action: string, task = ""): string {
  return ACTION_LABELS[action || SCHEMA_ACTIONS[task] || ""] ?? "KI-Anfrage";
}
