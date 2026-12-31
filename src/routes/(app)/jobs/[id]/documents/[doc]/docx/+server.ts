// "Als Word herunterladen".
import { documentDocx } from "#lib/server/features/documents/files.ts";
import { download } from "#lib/server/features/documents/http.ts";

export const GET = download((ctx, job, doc) => documentDocx(ctx, job, doc!));
