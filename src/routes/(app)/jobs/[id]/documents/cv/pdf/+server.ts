// The Lebenslauf tab's "PDF herunterladen".
import { cvPdf } from "#lib/server/features/documents/files.ts";
import { download } from "#lib/server/features/documents/http.ts";

export const GET = download((ctx, job) => cvPdf(ctx, job));
