// German labels of the Gespräch tab's values. The server sends the values;
// the tab, the "Als Nächstes" card and the calendar file name them.
import type { InterviewMode } from "../schemas/interview.ts";

/** "Art" of an interview round. */
export const MODE_LABELS: Record<InterviewMode, string> = {
  site: "Vor Ort",
  video: "Video",
  phone: "Telefon",
};
