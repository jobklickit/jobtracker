// The setup: /onboarding (questions, ?step=1–4), /onboarding/cv, /onboarding/review, /onboarding/finish. Each step
// is a form action; a saved step flashes its notice and redirects to the next one.
import type { Actions, PageServerLoadEvent } from "./$types";
import { error, fail, redirect, type Cookies } from "@sveltejs/kit";
import {
  answerQuestion,
  cvStep,
  finishOnboarding,
  postponeQuestions,
  saveReview,
  type Fields,
} from "#lib/server/features/onboarding/commands.ts";
import { onboardingPage } from "#lib/server/features/onboarding/page.ts";
import { STAGES, stepParam, type Stage } from "#lib/server/features/onboarding/rules.ts";
import { ValidationError } from "#lib/server/errors.ts";
import { addFlash } from "#lib/server/http/flash.ts";
import { act, failed } from "#lib/server/http/forms.ts";
import { signedIn, signedInLoad } from "#lib/server/http/signed-in.ts";

export async function load(event: PageServerLoadEvent) {
  const name = event.params.stage ?? "";
  // Old bookmarks of the paused chat onboarding.
  if (name === "chat") redirect(303, "/onboarding/cv");
  const stage = (name || "question") as Stage;
  if (!STAGES.includes(stage) || name === "question") error(404, "Nicht gefunden");
  event.depends("app:profile");
  const page = await onboardingPage(signedInLoad(event), {
    stage,
    step: stepParam(event.url.searchParams.get("step")),
  });
  if ("redirect" in page) redirect(303, page.redirect);
  return { page };
}

/** Flashes the notice (if any) and goes to the next page. */
function proceed(event: { cookies: Cookies }, result: { redirect: string; notice?: string }): never {
  if (result.notice) addFlash(event.cookies, result.notice);
  redirect(303, result.redirect);
}

export const actions = {
  question: async (event) => {
    const result = await act(event.request, (fields) => answerQuestion(signedIn(event), fields));
    if (failed(result)) return result;
    proceed(event, result);
  },
  cv: async (event) => {
    const ctx = signedIn(event);
    const data = await event.request.formData();
    const fields: Fields = {};
    let file: File | null = null;
    for (const [name, value] of data) {
      if (typeof value !== "string") {
        // An empty file input arrives under Bun as a Blob without a name.
        if (name === "cv" && (value.size > 0 || Boolean(value.name))) file = value;
      } else fields[name] = value;
    }
    let result;
    try {
      result = await cvStep(ctx, fields, file);
    } catch (err) {
      if (err instanceof ValidationError)
        return fail(400, { errors: err.fields, values: fields as Record<string, string> });
      throw err;
    }
    proceed(event, result);
  },
  review: async (event) => {
    const result = await act(event.request, (fields) => saveReview(signedIn(event), fields));
    if (failed(result) || "saved" in result) return result;
    proceed(event, result);
  },
  later: async (event) => proceed(event, await postponeQuestions(signedIn(event))),
  finish: async (event) => {
    const result = await act(event.request, (fields) => finishOnboarding(signedIn(event), fields));
    if (failed(result)) return result;
    proceed(event, result);
  },
} satisfies Actions;
