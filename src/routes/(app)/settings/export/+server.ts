// "Daten herunterladen": the ZIP of everything stored for the signed-in user.
import type { RequestEvent } from "./$types";
import { exportArchive, exportFileName } from "#lib/server/features/accounts/export.ts";
import { signedIn } from "#lib/server/http/signed-in.ts";

export async function GET(event: RequestEvent) {
  const archive = await exportArchive(signedIn(event));
  return new Response(new Blob([archive as Uint8Array<ArrayBuffer>]), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${exportFileName()}"`,
      "cache-control": "no-store",
    },
  });
}
