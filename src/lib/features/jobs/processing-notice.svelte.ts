// While a job is processing (fetching or parsing its listing) the job page says so once.
// It no longer polls: the worker's live update re-runs the page's load when processing ends
// (src/lib/live/).
import { toast } from "../../ui/toast.svelte.ts";

export const PROCESSING = "Wird im Hintergrund verarbeitet …";

export class ProcessingNotice {
  #told = false;

  /** @param processing reads the page's current flag */
  constructor(private readonly processing: () => boolean) {}

  /** Call whenever the page data changed: tells once per processing run, again only after it ended. */
  check() {
    if (!this.processing()) {
      this.#told = false;
      return;
    }
    if (this.#told) return;
    this.#told = true;
    toast(PROCESSING, "info");
  }
}
