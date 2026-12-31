// Runs before every component test file (vite.config.ts, project "client"): a clean page between tests.
import { afterEach } from "vitest";
import { toasts } from "../toast.svelte.ts";
import { cleanup } from "./render.ts";

afterEach(() => {
  cleanup();
  toasts.reset();
  document.body.innerHTML = "";
  for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
  window.localStorage.clear();
});
