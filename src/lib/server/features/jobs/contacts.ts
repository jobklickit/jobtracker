// Ansprechpersonen of a job: add, edit, remove. Scoped through the owner's
// job, so another user's job or contact is a 404. At most CONTACTS_PER_JOB per job; adding a person identical in all
// five fields to an existing one creates nothing (a retried save), even at the limit.
import { and, asc, count, eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { contacts, jobs } from "../../db/schema/index.ts";
import { NotFoundError, parse } from "../../errors.ts";
import { checkCount } from "../../limits.ts";
import { contactInput } from "../../../schemas/job.ts";

export const CONTACT_SAVED = "Ansprechperson gespeichert";
export const CONTACT_REMOVED = "Ansprechperson entfernt";

type Tx = Parameters<Parameters<Ctx["db"]["transaction"]>[0]>[0];

/** Locks the owner's job (serialising creates); NotFoundError for a missing or foreign one. */
async function lockJob(tx: Tx, ctx: Ctx, jobId: number): Promise<void> {
  const [job] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)))
    .for("update");
  if (!job) throw new NotFoundError();
}

/** The job's people in the order they were added. */
export async function listContacts(ctx: Ctx, jobId: number) {
  const [job] = await ctx.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.ownerId, ctx.user.id)));
  if (!job) throw new NotFoundError();
  return ctx.db.select().from(contacts).where(eq(contacts.jobId, jobId)).orderBy(asc(contacts.id));
}

/** "Person hinzufügen". Returns whether a person was created (false for an exact repeat). */
export async function addContact(ctx: Ctx, jobId: number, input: unknown): Promise<{ created: boolean }> {
  const fields = parse(contactInput, input);
  return ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const [existing] = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.jobId, jobId),
          eq(contacts.salutation, fields.salutation),
          eq(contacts.name, fields.name),
          eq(contacts.role, fields.role),
          eq(contacts.email, fields.email),
          eq(contacts.phone, fields.phone),
        ),
      )
      .limit(1);
    if (existing) return { created: false };
    const [{ total } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(contacts)
      .where(eq(contacts.jobId, jobId));
    checkCount(total, "CONTACTS_PER_JOB", "Ansprechpersonen");
    await tx.insert(contacts).values({ jobId, ...fields });
    return { created: true };
  });
}

/** "Ansprechperson bearbeiten": all five fields are replaced. */
export async function updateContact(ctx: Ctx, jobId: number, contactId: number, input: unknown): Promise<void> {
  const fields = parse(contactInput, input);
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const updated = await tx
      .update(contacts)
      .set(fields)
      .where(and(eq(contacts.id, contactId), eq(contacts.jobId, jobId)))
      .returning({ id: contacts.id });
    if (!updated.length) throw new NotFoundError();
  });
}

/** "Löschen" in the sheet. Interview rounds and documents that named the person lose it (foreign keys). */
export async function deleteContact(ctx: Ctx, jobId: number, contactId: number): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    await lockJob(tx, ctx, jobId);
    const deleted = await tx
      .delete(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.jobId, jobId)))
      .returning({ id: contacts.id });
    if (!deleted.length) throw new NotFoundError();
  });
}
