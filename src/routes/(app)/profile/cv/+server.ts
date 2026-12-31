// The uploaded CV, for its owner only: uploads are never served statically. 404 without a CV.
import type { RequestEvent } from "./$types";
import { error } from "@sveltejs/kit";
import { NotFoundError } from "#lib/server/errors.ts";
import { contentDisposition, cvDownload } from "#lib/server/features/profile/cv.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

export async function GET(event: RequestEvent) {
  const ctx = signedIn(event);
  try {
    const cv = await cvDownload(ctx);
    return new Response(cv.bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": cv.type,
        "content-length": String(cv.bytes.length),
        "content-disposition": contentDisposition(cv.name),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof NotFoundError) error(404, "Nicht gefunden");
    throw err;
  }
}
