// The job page's Passung: one schema per write.
import { z } from "zod";

export const PICK_REQUIREMENT = "Bitte eine Anforderung auswählen.";

/** "Erfülle ich": the requirement's exact name, as the ad lists it (not trimmed, it must match). */
export const confirmRequirement = z.object({
  name: z.string({ error: PICK_REQUIREMENT }).refine((name) => name.trim() !== "", PICK_REQUIREMENT),
});
