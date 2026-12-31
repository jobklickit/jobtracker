// The avatar's letters, one rule for Start, the job page, Entdecken and the intake preview. On its own so Start's
// list does not load the job page's presentation code with it.

/** Two letters for the avatar: the company's first two words (or its first two letters), else the title's. */
export function initials(job: { company?: string; title?: string }): string {
  const words = (job.company || job.title || "?")
    .replace(/\[.*?\]/g, "")
    .trim()
    .split(/\s+/);
  const [first = "", second = ""] = words;
  return (words.length > 1 ? (first[0] ?? "") + (second[0] ?? "") : first.slice(0, 2)).toUpperCase() || "?";
}
