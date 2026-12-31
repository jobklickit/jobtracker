// The analysis' background work: the AI extraction (`requirements`),
// the Profil-Abgleich (`fit`) and the wish check (`wish_fit`) as keyed tasks, each defined by its module through
// pipeline.defineStep; they run on events (a parse, a click, a visit), not in sweeps. One schedule catches requested
// results whose run was lost.
import { defineTask } from "../../queue/boss.ts";
import "./extract.ts";
import "./fit.ts";
import { sweepPending } from "./pipeline.ts";

export const analysisSweepTask = defineTask<object>({
  name: "analysis-sweep",
  cron: "*/5 * * * *",
  retryLimit: 0,
  async handler() {
    await sweepPending();
  },
});
