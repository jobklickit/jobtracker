// Rate-limited providers: OpenStreetMap Nominatim allows one request per second, openrouteservice
// 40 routes a minute.
// Each provider's calls run one at a time in this process, the next starting 1.1 s after the previous
// one finished; their tasks have their own queues, so AI tasks never wait behind them.

/** Tests set `delayMs` to 0. */
export const pacing = { delayMs: 1100 };

const chains = new Map<string, Promise<unknown>>();

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, pacing.delayMs));

/** Runs `call` once every earlier call to `provider` finished and the pause after it passed. */
export function paced<T>(provider: string, call: () => Promise<T>): Promise<T> {
  const previous = chains.get(provider) ?? Promise.resolve();
  const run = previous.then(call);
  const settled = run.then(pause, pause);
  chains.set(provider, settled);
  // The last caller clears the entry, so an idle provider holds nothing.
  void settled.then(() => {
    if (chains.get(provider) === settled) chains.delete(provider);
  });
  return run;
}
