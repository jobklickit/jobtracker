// The timed mails, as
// schedules in Europe/Berlin time. Each run sends only what is due and not sent yet, so a run that comes twice, late
// or concurrently sends nothing twice; a mail that failed is sent by the next run. The windows repeat the run so a
// late or failed send still goes out the same day:
// - weekly review: Sundays from 18:00, every 10 minutes until midnight;
// - daily digest: from 8:00, every 10 minutes until midnight;
// - task reminders: every minute (a reminder's moment is 9:00, but a task can be given a reminder later that day).
// The search-agent mails (step 14) are the finder's (finder/tasks.ts); inactive accounts (step 16) are in accounts.
import { getDb } from "../../db/client.ts";
import { defineTask } from "../../queue/boss.ts";
import { sendTaskReminders } from "../planner/reminders.ts";
import { sendDailyDigests, sendWeeklyReviews } from "./digests.ts";

export const weeklyReviews = defineTask<object>({
  name: "mail-weekly-reviews",
  // Runs often; a finished run is of no interest after a day.
  deleteAfterSeconds: 86_400,
  cron: "*/10 18-23 * * 0",
  async handler() {
    const sent = await sendWeeklyReviews(getDb());
    if (sent) console.info(`weekly reviews sent: ${sent}`);
  },
});

export const dailyDigests = defineTask<object>({
  name: "mail-daily-digests",
  // Runs often; a finished run is of no interest after a day.
  deleteAfterSeconds: 86_400,
  cron: "*/10 8-23 * * *",
  async handler() {
    const sent = await sendDailyDigests(getDb());
    if (sent) console.info(`daily digests sent: ${sent}`);
  },
});

export const taskReminders = defineTask<object>({
  name: "mail-task-reminders",
  // Runs often; a finished run is of no interest after a day.
  deleteAfterSeconds: 86_400,
  cron: "* * * * *",
  async handler() {
    const sent = await sendTaskReminders(getDb());
    if (sent) console.info(`task reminders sent: ${sent}`);
  },
});
