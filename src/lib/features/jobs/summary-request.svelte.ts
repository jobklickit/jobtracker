// Starting "Das Wichtigste" or "Über <Firma>" from the job page (old JobDigest/CompanyBrief generate()): one post to
// the job's summary action (routes/(app)/jobs/[id]/digest), at most one at a time. The worker builds the summary; the
// live update re-runs the page's load, which brings it as props. A refusal (no AI, nothing to summarise) shows here.
import { postAction, problem } from "../notes/submit.ts";

export const NOT_LOADED = "Die Zusammenfassung konnte nicht geladen werden. Bitte versuche es erneut.";

export class SummaryRequest {
  pending = $state(false);
  error = $state("");
  notice = $state("");
  #started = false;

  /** `action`: "digest" or "company"; `jobId` read when it posts. */
  constructor(
    private readonly action: "digest" | "company",
    private readonly jobId: () => number,
  ) {}

  /** Posts the request; a second call while one runs does nothing. */
  async start(): Promise<void> {
    if (this.pending) return;
    this.pending = true;
    this.error = "";
    this.notice = "";
    try {
      const result = await postAction(`/jobs/${this.jobId()}/digest?/${this.action}`, {});
      if (result.type === "success") {
        const notice = result.data?.notice;
        this.notice = typeof notice === "string" ? notice : "";
      } else if (result.type !== "redirect") this.error = problem(result, NOT_LOADED);
    } finally {
      this.pending = false;
    }
  }

  /** The page starts it on its own (automatic AI on): once per visit, never again after a failure. */
  auto(allowed: boolean): void {
    if (!allowed || this.#started) return;
    this.#started = true;
    void this.start();
  }
}
