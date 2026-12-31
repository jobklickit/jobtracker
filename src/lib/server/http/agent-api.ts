// Sends an answer of the job agent's callbacks as the contract has it: compact JSON, non-ASCII as is, and
// `Vary: Accept`.
import type { ApiAnswer } from "../features/finder/agent-api.ts";

export function send(answer: ApiAnswer, { head = false } = {}): Response {
  return new Response(head ? null : JSON.stringify(answer.body), {
    status: answer.status,
    headers: { "Content-Type": "application/json", Vary: "Accept", ...answer.headers },
  });
}
