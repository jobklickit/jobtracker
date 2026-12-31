import { describe, expect, it } from "vitest";
import { crossSiteForm } from "../src/lib/server/http/csrf.ts";

const url = (path: string) => new URL(`https://app.test${path}`);
const request = (path: string, init: RequestInit & { origin?: string; type?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.origin) headers.set("origin", init.origin);
  if (init.type) headers.set("content-type", init.type);
  return new Request(url(path), { method: init.method ?? "POST", headers });
};

describe("cross-site form check", () => {
  it("refuses a form post from another site, as SvelteKit does", async () => {
    const answer = crossSiteForm(
      request("/jobs/1?/status", { origin: "https://evil.test", type: "application/x-www-form-urlencoded" }),
      url("/jobs/1"),
    );
    expect(answer?.status).toBe(403);
    expect(await answer?.text()).toBe("Cross-site POST form submissions are forbidden");
  });

  it("refuses a bodiless write or a missing origin on app pages, and answers JSON when asked", async () => {
    expect(crossSiteForm(request("/logout", {}), url("/logout"))?.status).toBe(403);
    const json = crossSiteForm(
      request("/notizen", { method: "DELETE", headers: { accept: "application/json" } }),
      url("/notizen"),
    );
    expect(await json?.json()).toEqual({ message: "Cross-site DELETE form submissions are forbidden" });
  });

  it("lets same-origin forms, JSON bodies and reads through", () => {
    const own = { origin: "https://app.test", type: "multipart/form-data; boundary=x" };
    expect(crossSiteForm(request("/profile?/save", own), url("/profile"))).toBeNull();
    expect(
      crossSiteForm(request("/x", { origin: "https://evil.test", type: "application/json" }), url("/x")),
    ).toBeNull();
    expect(crossSiteForm(request("/x", { method: "GET" }), url("/x"))).toBeNull();
  });

  it("leaves the token-authenticated APIs to their own checks", () => {
    for (const path of ["/api/v1/jobs/1", "/api/jobs/1", "/mcp", "/mcp/abc", "/api/v1/agent/hits"])
      expect(crossSiteForm(request(path, { method: "DELETE" }), url(path))).toBeNull();
    expect(crossSiteForm(request("/mcpx", {}), url("/mcpx"))?.status).toBe(403);
  });
});
