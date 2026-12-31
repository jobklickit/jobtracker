// App feedback: stored with the user and the page it came from, and
// mailed to the operator when FEEDBACK_EMAIL is set. The mail is a queue task, so a mail failure never loses the
// feedback and never reaches the user.
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context.ts";
import { getDb } from "../../db/client.ts";
import { feedback as feedbackTable, users } from "../../db/schema/index.ts";
import { env } from "../../env.ts";
import { parse } from "../../errors.ts";
import { localPath } from "../../http/paths.ts";
import { enqueue, defineTask } from "../../queue/boss.ts";

export { localPath };
import { feedback as feedbackSchema } from "../../../schemas/feedback.ts";
import { esc, layout, sendMail } from "../notifications/mail.ts";

/** "Absenden": stores the feedback and queues the operator mail. Returns where to go next (the page, else "/"). */
export async function sendFeedback(ctx: Ctx, input: unknown): Promise<{ redirect: string }> {
  const { text, page } = parse(feedbackSchema, input);
  const [row] = await ctx.db
    .insert(feedbackTable)
    .values({ userId: ctx.user.id, text, page: localPath(page) })
    .returning({ id: feedbackTable.id, page: feedbackTable.page });
  if (!row) throw new Error("feedback not stored");
  if (env.feedbackEmail) await enqueue(mailFeedback, { feedbackId: row.id }, { key: `feedback:${row.id}` });
  return { redirect: row.page || "/" };
}

/** The operator mail; subject and text as the old `send_mail` call. */
export const mailFeedback = defineTask<{ feedbackId: number }>({
  name: "mail-feedback",
  async handler({ feedbackId }) {
    const to = env.feedbackEmail;
    if (!to) return;
    const [row] = await getDb()
      .select({ text: feedbackTable.text, page: feedbackTable.page, email: users.email })
      .from(feedbackTable)
      .innerJoin(users, eq(users.id, feedbackTable.userId))
      .where(eq(feedbackTable.id, feedbackId));
    if (!row) return;
    const page = row.page || "-";
    await sendMail({
      to,
      subject: `Feedback von ${row.email}`,
      text: `Seite: ${page}\n\n${row.text}`,
      html: layout("Feedback", `<p>Seite: ${esc(page)}</p><p style="white-space:pre-wrap;">${esc(row.text)}</p>`),
    });
  },
});
