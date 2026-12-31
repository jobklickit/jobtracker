// What may be said about a failed AI call. The AI SDK's errors (names starting with "AI_") carry the request body,
// i.e. the whole prompt with CVs, letters and ads, and the provider's answer, which may echo URLs or parts of the key.
// Logs and messages get their type and HTTP status only; the app's own errors keep their (German) message.

/** "AI_APICallError (HTTP 401)" for an AI SDK error; the message (else the name) for anything else. */
export function describeAiError(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  if (error.name.startsWith("AI_")) {
    const status = (error as { statusCode?: unknown }).statusCode;
    return typeof status === "number" ? `${error.name} (HTTP ${status})` : error.name;
  }
  return error.message || error.name;
}

/** Only return fixed messages here. Provider errors can contain prompts or credentials. */
export function aiFailureMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || error.name !== "AI_APICallError") return fallback;
  const status = (error as { statusCode?: unknown }).statusCode;
  if (status === 400 && /not a valid model ID/i.test(error.message))
    return "Der KI-Anbieter erkennt die Modell-ID nicht. Bitte prüfe die KI-Einstellungen.";
  if (status === 401 || status === 403) return "Der KI-Anbieter hat den Zugriff verweigert. Bitte prüfe den KI-Zugang.";
  if (status === 429) return "Das Limit des KI-Anbieters ist erreicht. Bitte versuche es später erneut.";
  return fallback;
}
