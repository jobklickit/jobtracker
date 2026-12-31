// The fixture server's answers. Job listings (any host, see E2E_FETCH_PORT): `/stelle/<slug>` is a schema.org
// JobPosting whose title carries the slug, so every test saves its own job. The job database (JOBDATA_URL):
// `/api/v1/attributes` and `/api/v1/search`, three hits whose title carries the search words. Anything else is a 404.

/** The link a test saves; the host is never resolved (every fetch goes to the fixture server). */
export const listingUrl = (slug: string) => `http://jobs.e2e.test/stelle/${slug}`;

/** The title the listing for `slug` announces. */
export const listingTitle = (slug: string) => `Backend-Entwickler ${slug} (m/w/d)`;

export const LISTING_COMPANY = "Neckarwerk Software GmbH";

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

export function listingPage(path: string): string | null {
  const slug = /^\/stelle\/([\w-]+)$/.exec(path)?.[1];
  if (!slug) return null;
  const title = listingTitle(slug);
  const posting = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title,
    hiringOrganization: { "@type": "Organization", name: LISTING_COMPANY },
    jobLocation: { "@type": "Place", address: { addressLocality: "Tübingen", addressCountry: "DE" } },
    description:
      "<p>Wir suchen dich für unser Plattform-Team.</p><ul><li>TypeScript und PostgreSQL</li><li>Erfahrung mit Linux</li></ul>",
    datePosted: "2026-12-01",
  };
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${escape(title)}</title>
<script type="application/ld+json">${JSON.stringify(posting)}</script></head>
<body><main><h1>${escape(title)}</h1><p>${LISTING_COMPANY}, Tübingen</p>
<p>Wir suchen dich für unser Plattform-Team.</p>
<h2>Deine Aufgaben</h2><ul><li>Du entwickelst unsere Dienste in TypeScript.</li><li>Du betreibst PostgreSQL.</li></ul>
<h2>Dein Profil</h2><ul><li>Erfahrung mit Linux</li><li>Freude an sauberem Code</li></ul></main></body></html>`;
}

/** A job database hit (see tests/finder.test.ts); its link is a listing of this server. */
export const finderHitTitle = (words: string, n: number) => `${words} ${n} (m/w/d)`;

export function jobdataAnswer(url: URL): unknown {
  if (url.pathname === "/api/v1/attributes")
    return [{ code: "flex.homeoffice", group: "flexibility", label: "Mit Homeoffice" }];
  if (url.pathname !== "/api/v1/search") return null;
  const words = url.searchParams.get("q") || "Stelle";
  const results = [1, 2, 3].map((n) => ({
    id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
    title: finderHitTitle(words, n),
    company_name: LISTING_COMPANY,
    location_text: "Tübingen",
    canonical_url: listingUrl(`fund-${n}`),
    snippet: "Wir suchen dich für unser Plattform-Team.",
  }));
  return { results, page: 1, has_more: false, candidate_count: results.length };
}
