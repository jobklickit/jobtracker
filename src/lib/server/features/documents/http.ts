// The download routes' one handler: the signed-in owner's file, or the error the editor shows (400 `{errors}`), or
// a 404 for a missing or foreign job or document. Never cached.
import { error, json, type RequestEvent } from "@sveltejs/kit";
import type { Ctx } from "../../context.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { signedIn } from "../../http/signed-in.ts";
import type { FileDownload } from "./files.ts";

const id = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  if (!/^\d{1,18}$/.test(value)) error(404, "Nicht gefunden");
  return Number(value);
};

/** `Content-Disposition` with the UTF-8 name (umlauts in company names) and an ASCII fallback. */
export function disposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function download(make: (ctx: Ctx, jobId: number, documentId?: number) => Promise<FileDownload>) {
  return async (event: RequestEvent) => {
    const params = event.params as { id: string; doc?: string };
    const ctx = signedIn(event);
    try {
      const file = await make(ctx, id(params.id)!, id(params.doc));
      return new Response(file.bytes as Uint8Array<ArrayBuffer>, {
        headers: {
          "content-type": file.type,
          "content-disposition": disposition(file.name, file.inline),
          "cache-control": "no-store",
        },
      });
    } catch (err) {
      if (err instanceof NotFoundError) error(404, "Nicht gefunden");
      if (err instanceof ValidationError) return json({ errors: err.fields }, { status: 400 });
      throw err;
    }
  };
}
