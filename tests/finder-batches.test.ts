import { expect, it } from "vitest";
import type { Db } from "../src/lib/server/db/client.ts";
import { storeRanked } from "../src/lib/server/features/finder/search.ts";

function hit(n: number) {
  return {
    id: n.toString(16).padStart(32, "0"),
    title: "Job " + n,
    company_name: "Firma",
    canonical_url: "https://example.org/jobs/" + n,
    location_text: "Berlin",
    snippet: "Info",
  };
}

// Stand in for the unique owner/job constraint, including duplicates in a single insert.
function store(saved: string[] = []) {
  const batches: string[][] = [];
  const ids = new Set<string>();
  const db = {
    select: () => ({ from: () => ({ where: () => saved.map((url) => ({ url })) }) }),
    insert: () => ({
      values(rows: { jobdataId: string; title: string }[]) {
        batches.push(rows.map((r) => r.title));
        const inserted = rows.filter(({ jobdataId }) => {
          if (ids.has(jobdataId)) return false;
          ids.add(jobdataId);
          return true;
        });
        return { onConflictDoNothing: () => ({ returning: () => inserted }) };
      },
    }),
  } as unknown as Db;
  return { db, batches };
}

it("stores a page in one insert, in order, without reading beyond the limit", async () => {
  const { db, batches } = store();
  const hits = Array.from({ length: 25 }, (_, i) => hit(i + 1));
  expect(await storeRanked(db, 1, [...hits, {}])).toEqual({ created: 25, known: 0, read: 25 });
  expect(batches).toEqual([hits.map((h) => h.title)]);
});

it("only fills remaining slots after a conflict and preserves the next offset", async () => {
  const { db, batches } = store();
  expect(await storeRanked(db, 1, [hit(1), hit(1), hit(2), hit(3), {}], { limit: 3 })).toEqual({
    created: 3,
    known: 1,
    read: 4,
  });
  expect(batches).toEqual([["Job 1", "Job 1", "Job 2"], ["Job 3"]]);
});

it("flushes the last partial batch after skipping saved and unusable URLs", async () => {
  const { db, batches } = store([hit(1).canonical_url]);
  expect(await storeRanked(db, 1, [hit(1), { canonical_url: "" }, hit(2)])).toEqual({
    created: 1,
    known: 1,
    read: 3,
  });
  expect(batches).toEqual([["Job 2"]]);
});
