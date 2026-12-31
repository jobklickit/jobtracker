import type { RequestEvent } from "@sveltejs/kit";

/** For reads after auth and redirects. A slow document GET can send the signed-in layout
 * first. Kit already keeps that layout interactive on client navigation. Await refreshes
 * there so form actions and invalidations finish with fresh data and keep editors mounted. */
export async function pageContent<T>(event: Pick<RequestEvent, "isDataRequest" | "request" | "url">, read: Promise<T>) {
  if (event.isDataRequest === false && event.request.method === "GET" && !event.url.searchParams.has("vollstaendig")) {
    const slow = Symbol();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        read,
        new Promise<typeof slow>((resolve) => {
          timer = setTimeout(() => resolve(slow), 120);
        }),
      ]);
      if (result === slow) {
        const params = new URLSearchParams(event.url.search);
        params.set("vollstaendig", "1");
        return { content: read, fallback: "?" + params.toString() };
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { content: await read, fallback: null };
}
