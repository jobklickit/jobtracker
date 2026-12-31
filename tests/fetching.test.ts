// The listing fetch against a local server. The address rules are tested on their own; the server tests allow the
// loopback address and point every host at it.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  fetchPage,
  isPublicAddress,
  ListingUnavailable,
  publicTarget,
  type FetchOptions,
} from "../src/lib/server/features/jobs/fetching.ts";
import { extractPage } from "../src/lib/server/features/jobs/extract.ts";
import { parse, plainText } from "../src/lib/server/features/jobs/parser.ts";

let server: http.Server;
let options: FetchOptions;
const seen: http.IncomingHttpHeaders[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.headers);
    const route = req.url ?? "/";
    if (route === "/job")
      return res
        .writeHead(200, { "content-type": "text/html; charset=iso-8859-1" })
        .end(Buffer.from("<title>Stelle | Firma</title><main><p>Gr\xfc\xdfe aus K\xf6ln</p></main>", "latin1"));
    if (route.startsWith("/hop/")) {
      const left = Number(route.slice(5));
      return res.writeHead(302, { location: left ? `/hop/${left - 1}` : "/job" }).end();
    }
    if (route === "/internal") return res.writeHead(301, { location: "http://intranet.local/" }).end();
    if (route === "/gone") return res.writeHead(410).end();
    if (route === "/blocked") return res.writeHead(403).end();
    if (route === "/error") return res.writeHead(500).end();
    if (route === "/json") return res.writeHead(200, { "content-type": "application/json" }).end("{}");
    if (route === "/gzip")
      return res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end("x");
    if (route === "/big")
      return res.writeHead(200, { "content-type": "text/html" }).end("a".repeat(2 * 1024 * 1024 + 1));
    if (route === "/empty") return res.writeHead(200, { "content-type": "text/html" }).end("<script>1</script>");
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  options = {
    port,
    resolve: async (host) => (host === "intranet.local" ? ["10.0.0.5"] : ["127.0.0.1"]),
    isAllowed: (address) => address === "127.0.0.1" || isPublicAddress(address),
  };
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("address rules", () => {
  it("connects over IPv4 when a host has both, whatever the resolver lists first", async () => {
    const resolve = async () => ["2a00:1450:4001:80b::200e", "8.8.8.8"];
    expect((await publicTarget("https://jobs.example/", { resolve })).address).toBe("8.8.8.8");
    const mixed = async () => ["8.8.8.8", "::1"]; // every address is still checked
    await expect(publicTarget("https://jobs.example/", { resolve: mixed })).rejects.toThrow("interne Adressen");
  });

  it.each([
    ["8.8.8.8", true],
    ["2a00:1450:4001:80b::200e", true],
    ["127.0.0.1", false],
    ["10.1.2.3", false],
    ["172.16.0.1", false],
    ["192.168.1.1", false],
    ["169.254.169.254", false],
    ["100.64.0.1", false],
    ["224.0.0.1", false],
    ["0.0.0.0", false],
    ["::1", false],
    ["fe80::1", false],
    ["fc00::1", false],
    ["::ffff:127.0.0.1", false],
    ["2002:7f00:1::1", false],
    ["2001:0:4136:e378::1", false],
    ["ff02::1", false],
  ])("%s public: %s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it.each([
    ["ftp://example.com/", "Nur öffentliche HTTP- und HTTPS-Links ohne Zugangsdaten sind möglich."],
    ["https://user:pw@example.com/", "Nur öffentliche HTTP- und HTTPS-Links ohne Zugangsdaten sind möglich."],
    ["https://example.com:8443/", "Nur öffentliche HTTP- und HTTPS-Links ohne Zugangsdaten sind möglich."],
    ["https://example.com/a\\b", "Ungültiger Link."],
    ["https://example.com/\n", "Ungültiger Link."],
    ["not a url", "Ungültiger Link."],
    [`https://example.com/${"x".repeat(2000)}`, "Ungültiger Link."],
  ])("refuses %s", async (url, message) => {
    await expect(publicTarget(url, { resolve: async () => ["8.8.8.8"] })).rejects.toThrow(message);
  });

  it("refuses a host with any internal address, and one without addresses", async () => {
    await expect(
      publicTarget("https://mixed.example/", { resolve: async () => ["8.8.8.8", "10.0.0.1"] }),
    ).rejects.toThrow("Lokale oder interne Adressen können nicht importiert werden.");
    await expect(publicTarget("https://none.example/", { resolve: async () => [] })).rejects.toThrow(
      "Die Adresse konnte nicht gefunden werden.",
    );
  });

  it("refuses localhost with the system resolver", async () => {
    await expect(fetchPage("http://localhost/")).rejects.toThrow(
      "Lokale oder interne Adressen können nicht importiert werden.",
    );
  });
});

describe("fetching a page", () => {
  it("captures the page with the header charset and the request headers of the old app", async () => {
    const page = await fetchPage("http://jobs.example/job", options);
    expect(page).toEqual({
      sourceUrl: "http://jobs.example/job",
      pageTitle: "Stelle | Firma",
      text: "Grüße aus Köln",
      structuredData: null,
    });
    expect(seen.at(-1)).toMatchObject({
      host: "jobs.example",
      "user-agent": "Jobklick/1.0 (job listing import)",
      accept: "text/html,application/xhtml+xml",
      "accept-encoding": "identity",
    });
    expect(seen.at(-1)?.cookie).toBeUndefined();
  });

  it("follows up to five redirects and checks every target", async () => {
    expect((await fetchPage("http://jobs.example/hop/4", options)).sourceUrl).toBe("http://jobs.example/job");
    await expect(fetchPage("http://jobs.example/hop/5", options)).rejects.toThrow(
      "Die Seite leitet zu oft oder ohne Ziel weiter.",
    );
    await expect(fetchPage("http://jobs.example/internal", options)).rejects.toThrow(
      "Lokale oder interne Adressen können nicht importiert werden.",
    );
  });

  it.each([
    ["/gone", "Die Stellenanzeige ist nicht mehr verfügbar (HTTP 410)."],
    ["/missing", "Die Stellenanzeige ist nicht mehr verfügbar (HTTP 404)."],
    [
      "/blocked",
      "Diese Seite lässt sich nur im Browser öffnen. Speichere sie mit der Browser-Erweiterung oder füge den Anzeigentext ein.",
    ],
    ["/error", "Die Seite konnte nicht abgerufen werden (HTTP 500). Bitte den Text einfügen."],
    ["/json", "Der Link führt nicht zu einer HTML-Seite. Bitte den Anzeigentext einfügen."],
    ["/gzip", "Die Seite verwendet eine nicht unterstützte Komprimierung. Bitte den Text einfügen."],
    ["/big", "Die Seite ist zu groß. Bitte den Anzeigentext einfügen."],
    ["/empty", "Die Seite enthält keinen lesbaren Anzeigentext. Bitte den Text einfügen."],
  ])("%s fails with the old message", async (path, message) => {
    await expect(fetchPage(`http://jobs.example${path}`, options)).rejects.toThrow(message);
  });

  it("marks a removed listing as unavailable", async () => {
    await expect(fetchPage("http://jobs.example/gone", options)).rejects.toBeInstanceOf(ListingUnavailable);
  });

  it("reports an unreachable server generically", async () => {
    await expect(fetchPage("http://jobs.example/job", { ...options, port: 1 })).rejects.toThrow(
      "Die Seite konnte nicht erreicht oder gelesen werden. Bitte erneut versuchen oder den Text einfügen.",
    );
  });
});

describe("a hostile page", () => {
  it("takes no quadratic time to read (it runs in the web process)", () => {
    const start = performance.now();
    extractPage("<div>x".repeat(100_000), "https://jobs.example/"); // 17 s when every text looked up its elements
    const { description } = parse("", "", [{ "@type": "JobPosting", description: "<".repeat(500_000) }]);
    expect(plainText(description)).toHaveLength(500_000);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
