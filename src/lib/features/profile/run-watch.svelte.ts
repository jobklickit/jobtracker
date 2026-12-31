// A task the user started from the profile page (Bereiche vorschlagen, Daraus lernen, Neu auslesen): busy from the
// click until the run the load shows has ended, then its notice as a toast or its reason as `error`. Create during
// component init (it registers an effect).
import { untrack } from "svelte";
import { toast } from "../../ui/toast.svelte.ts";
import type { ProfileForm } from "./profile-form.svelte.ts";

export interface RunState {
  status: "idle" | "pending" | "done" | "failed";
  message: string;
  /** Tells one run from the next. */
  at: string;
}

export class RunWatch {
  /** The run's `at` when the user clicked; null when not waiting. */
  #before = $state<string | null>(null);
  error = $state("");
  #run: () => RunState;

  constructor(run: () => RunState) {
    this.#run = run;
    $effect(() => {
      const current = this.#run();
      const before = untrack(() => this.#before);
      if (before === null || current.at === before || current.status === "pending" || current.status === "idle") return;
      this.#before = null;
      if (current.status === "done") {
        if (current.message) toast(current.message);
      } else this.error = current.message;
    });
  }

  get busy(): boolean {
    return this.#before !== null || this.#run().status === "pending";
  }

  /** Posts `action`, which starts the task; waits for its end unless the action was refused. */
  async start(form: ProfileForm, action: string): Promise<void> {
    this.error = "";
    this.#before = this.#run().at;
    if (!(await form.send(action))) this.#before = null;
  }
}
