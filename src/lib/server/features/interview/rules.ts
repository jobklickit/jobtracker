// The Gespräch tab's rules that only the server needs: round names, which
// appointment a round shows, the "Dankesmail" task. Pure functions over plain rows; the phase, the labels and the
// "Als Nächstes" card are the browser's (lib/features/interview/rounds.ts), and the calendar file reuses them.

/** Erstgespräch, Fachgespräch, then Runde 3, Runde 4 … (by position, counting from 0). */
export function roundName(index: number): string {
  return index === 0 ? "Erstgespräch" : index === 1 ? "Fachgespräch" : `Runde ${index + 1}`;
}

/** "+ Dankesmail als Aufgabe": one task per round, due the day after the click (category "followup"). */
export const THANKS = { title: "Dankesmail schicken", days: 1 } as const;

/** The thanks task's suggestion key: unique per job, so a second click finds it. */
export function thanksKey(roundId: number): string {
  return `interview-thanks-${roundId}`;
}

/** A saved round as the rules read it. */
export interface RoundRow {
  id: number;
  position: number;
  appointmentId: number | null;
}

/** An interview task (`is_interview`) of the job. */
export interface AppointmentRow {
  id: number;
  dueDate: string | null;
  /** "HH:MM:SS" or null. */
  dueTime: string | null;
  dismissed: boolean;
}

/**
 * The job's rounds with the appointment each shows; a not yet saved Erstgespräch (null) when the job has none. A
 * round without an appointment shows the earliest dated interview task no round links to (one added under Aufgaben),
 * which is linked on the round's next write. Dismissed tasks never show. Rounds in position order.
 */
export function showRounds<R extends RoundRow, A extends AppointmentRow>(
  rounds: readonly R[],
  appointments: readonly A[],
): { round: R | null; shown: A | null }[] {
  const live = appointments.filter((task) => !task.dismissed);
  const linked = new Set(rounds.map((round) => round.appointmentId).filter((id) => id !== null));
  const loose = live
    .filter((task) => !linked.has(task.id) && task.dueDate)
    .sort(
      (a, b) =>
        a.dueDate!.localeCompare(b.dueDate!) ||
        (a.dueTime ?? "00:00:00").localeCompare(b.dueTime ?? "00:00:00") ||
        a.id - b.id,
    );
  const byId = new Map(live.map((task) => [task.id, task]));
  const sorted = [...rounds].sort((a, b) => a.position - b.position || a.id - b.id);
  const list: (R | null)[] = sorted.length ? sorted : [null];
  return list.map((round) => ({
    round,
    shown: round && round.appointmentId !== null ? (byId.get(round.appointmentId) ?? null) : (loose.shift() ?? null),
  }));
}

/** "HH:MM:SS" → minutes after midnight. */
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The end must be after the start: true when both are set and the end is not. */
export function endsBeforeStart(start: string | null, end: string | null): boolean {
  return Boolean(start && end && minutes(end) <= minutes(start));
}
