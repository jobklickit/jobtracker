/**
 * The uploaded CV: stored privately on the
 * uploads volume under `cv/<user id>/<file name>` (the path in `profiles.cv_path`, the convention the data export and
 * account deletion read), never served statically, downloaded only by its owner.
 *
 * For the profile page and onboarding: `uploadCv`, `deleteCv`, `cvDownload` and `cvInfo`. Reading the CV with AI is
 * cv-read.ts.
 */
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { eq, sql } from "drizzle-orm";
import { CV_ACCEPT, CV_HELP, cvFileProblem } from "../../../schemas/cv.ts";
import type { Ctx } from "../../context.ts";
import type { Db } from "../../db/client.ts";
import { profiles, type CvRead, type OnboardingCvData } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { NotFoundError, ValidationError } from "../../errors.ts";
import { removeUpload } from "../accounts/inactivity.ts";

/** Where the download is served (routes/(app)/profile/cv). */
export const CV_URL = "/profile/cv";

/** A pending read older than this is taken as failed (a worker died with it). */
const PENDING_FOR_MS = 15 * 60 * 1000;
export const IMPORT_FAILED = "Die KI-Anfrage ist fehlgeschlagen. Bitte versuche es erneut.";
export const READ_FAILED =
  "Lebenslauf gespeichert. Das Einlesen hat gerade nicht geklappt. Du kannst trotzdem fortfahren.";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The user's profile row, created on first use (a profile made here counts as onboarded, like the old `for_user`). */
export async function ensureProfile(db: Db | Tx, userId: number) {
  await db.insert(profiles).values({ userId }).onConflictDoNothing();
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  if (!profile) throw new Error("profile missing");
  return profile;
}

/** The file name shown and downloaded: the last part of the stored path. */
export function cvName(cvPath: string): string {
  return cvPath ? basename(cvPath) : "";
}

/**
 * A safe file name: spaces become underscores, everything but letters, digits, `-`, `_` and `.` goes. The
 * whole relative path stays within the column's 100 characters by shortening the name before its extension.
 */
export function storedName(original: string, userId: number): string {
  let name = basename(original.replaceAll("\\", "/")).trim().replaceAll(" ", "_");
  name = name.replace(/[^-\p{L}\p{N}_.]/gu, "");
  if (!name || name === "." || name === "..") name = "lebenslauf";
  const room = 100 - `cv/${userId}/`.length;
  if (name.length > room) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 ? name.slice(dot) : "";
    name = name.slice(0, Math.max(1, room - extension.length)) + extension;
  }
  return name;
}

/** The absolute file of a stored path, or null when the path would leave the uploads volume. */
export function uploadFile(cvPath: string): string | null {
  const root = env.uploadsDir;
  const file = join(root, cvPath);
  const inside = relative(root, file);
  if (!cvPath || !inside || inside.startsWith("..") || isAbsolute(inside)) return null;
  return file;
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/** A free path for `name` in the user's folder: `_<7 random characters>` is appended when taken. */
async function freePath(userId: number, name: string): Promise<string> {
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let candidate = name; ;) {
    const path = `cv/${userId}/${candidate}`;
    if (!(await exists(join(env.uploadsDir, path)))) return path;
    const suffix = randomBytes(8).toString("base64url").replace(/[-_]/g, "").slice(0, 7).padEnd(7, "x");
    candidate = `${stem}_${suffix}${extension}`;
  }
}

/**
 * Stores a new CV in place of the old one: the previous file is deleted and the CV draft cleared.
 * A refused file throws ValidationError on field `cv`. Returns the stored path.
 */
export async function uploadCv(ctx: Ctx, file: File | null | undefined): Promise<{ path: string; name: string }> {
  const problem = cvFileProblem(file);
  if (problem || !file) throw ValidationError.of("cv", problem ?? "");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const path = await freePath(ctx.user.id, storedName(file.name, ctx.user.id));
  const target = join(env.uploadsDir, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: "wx" });
  let previous = "";
  try {
    await ctx.db.transaction(async (tx) => {
      const profile = await ensureProfile(tx, ctx.user.id);
      const [locked] = await tx
        .select({ cvPath: profiles.cvPath })
        .from(profiles)
        .where(eq(profiles.id, profile.id))
        .for("update");
      previous = locked?.cvPath ?? "";
      await tx.update(profiles).set({ cvPath: path, onboardingCvData: {} }).where(eq(profiles.id, profile.id));
    });
  } catch (error) {
    await removeUpload(path);
    throw error;
  }
  if (previous && previous !== path) await removeUpload(previous);
  return { path, name: cvName(path) };
}

/** Deletes the CV file and the CV draft. Nothing to delete is fine. */
export async function deleteCv(ctx: Ctx): Promise<void> {
  const previous = await ctx.db.transaction(async (tx) => {
    const [profile] = await tx
      .select({ id: profiles.id, cvPath: profiles.cvPath })
      .from(profiles)
      .where(eq(profiles.userId, ctx.user.id))
      .for("update");
    if (!profile) return "";
    await tx.update(profiles).set({ cvPath: "", onboardingCvData: {} }).where(eq(profiles.id, profile.id));
    return profile.cvPath;
  });
  if (previous) await removeUpload(previous);
}

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  odt: "application/vnd.oasis.opendocument.text",
};

/** The signed-in user's CV for `GET /profile/cv`; NotFoundError without one (or when the file is gone). */
export async function cvDownload(ctx: Ctx): Promise<{ name: string; type: string; bytes: Uint8Array }> {
  const [profile] = await ctx.db
    .select({ cvPath: profiles.cvPath })
    .from(profiles)
    .where(eq(profiles.userId, ctx.user.id));
  const file = uploadFile(profile?.cvPath ?? "");
  if (!file) throw new NotFoundError();
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(file));
  } catch {
    throw new NotFoundError();
  }
  const name = basename(file);
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return { name, type: TYPES[extension] ?? "application/octet-stream", bytes };
}

/** `Content-Disposition`: inline, ASCII names plain, others RFC 5987 encoded. */
export function contentDisposition(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) return `inline; filename="${name.replace(/["\\]/g, "\\$&")}"`;
  return `inline; filename*=utf-8''${encodeURIComponent(name)}`;
}

/** The reading task's state for a page: a pending read that never finished counts as failed. */
export function readState(data: OnboardingCvData, cvPath: string, now = new Date()): CvRead | null {
  const read = data._read;
  if (!read || read.file !== cvPath) return null;
  if (read.state === "pending" && now.getTime() - Date.parse(read.at) > PENDING_FOR_MS)
    return { ...read, state: "failed", message: read.mode === "draft" ? READ_FAILED : IMPORT_FAILED };
  return read;
}

/** The CV as the profile page and onboarding show it. `ready`: a draft was read from this very file. */
export interface CvInfo {
  name: string;
  /** The file's modification time; null without a file. */
  updated: Date | null;
  url: string;
  help: string;
  accept: string;
  ready: boolean;
  /** The last reading task for this file, if any. */
  read: CvRead | null;
}

/** The CV part of a page, from the user's profile row (no query beyond a stat of the file). */
export async function cvInfo(profile: { cvPath: string; onboardingCvData: OnboardingCvData }): Promise<CvInfo> {
  const file = uploadFile(profile.cvPath);
  const updated = file
    ? await stat(file).then(
        (info) => info.mtime,
        () => null,
      )
    : null;
  const data = profile.onboardingCvData;
  return {
    name: cvName(profile.cvPath),
    updated,
    url: profile.cvPath ? CV_URL : "",
    help: CV_HELP,
    accept: CV_ACCEPT,
    ready: cvReady(profile),
    read: readState(data, profile.cvPath),
  };
}

/** A draft was read from the CV that is stored now. */
export function cvReady(profile: { cvPath: string; onboardingCvData: OnboardingCvData }): boolean {
  const data = profile.onboardingCvData;
  return Boolean(profile.cvPath && data._revision && (data._source_file ?? profile.cvPath) === profile.cvPath);
}

/** Merges `_read` into the CV data while the CV is still `file` (a newer upload wins). */
export async function setRead(db: Db | Tx, userId: number, read: CvRead): Promise<boolean> {
  const rows = await db
    .update(profiles)
    .set({
      onboardingCvData: sql`${profiles.onboardingCvData} || jsonb_build_object('_read', ${JSON.stringify(read)}::jsonb)`,
    })
    .where(sql`${profiles.userId} = ${userId} and ${profiles.cvPath} = ${read.file}`)
    .returning({ id: profiles.id });
  return rows.length > 0;
}
