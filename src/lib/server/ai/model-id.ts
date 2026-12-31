/** Older settings can contain Anthropic's direct Haiku ID even when routed through OpenRouter. */
export function modelId({ provider, model, apiBase }: { provider: string; model: string; apiBase: string }): string {
  if (provider === "openrouter" && !apiBase && model === "claude-haiku-5-5") return "anthropic/claude-haiku-5.5";
  return model;
}
