// "PDF herunterladen" of a letter or formal letter.
import { documentPdf } from "#lib/server/features/documents/files.ts";
import { download } from "#lib/server/features/documents/http.ts";

export const GET = download((ctx, job, doc) => documentPdf(ctx, job, doc!));
