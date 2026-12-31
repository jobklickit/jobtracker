# Backlog

Ideas that are not planned yet, in the order they seem worth doing. The current focus is finding more relevant jobs
in jobdata, so nothing here is urgent. Checked against the code on 22 December 2026.

## Keep what was actually sent

"What did I send them six weeks ago?" has no reliable answer today. Moving a job to "Beworben" stores only the status
and the date (`statusChange` in `features/jobs/rules.ts`). Letters keep their last 10 versions, the tailored CV keeps
none, and it reads profile entries that change later.

- [ ] Freeze a copy when a job becomes "Beworben": the ad, the letter text, the CV as it was and the date. It never
      changes afterwards and does not count towards `SNAPSHOTS_PER_JOB`.
- [ ] Offer, but never require, a correction: another document was sent, or it was written outside jobklick.it.
- [ ] Add the answers from the application form. The extension keeps approved answers only in the browser
      (`extension/src/answers.js`). Send them to the job on an explicit click, and update the extension's privacy text.

## Track changes to every saved ad

- [ ] Include ads saved with the extension. The daily check in `features/jobs/availability.ts` only compares ads whose
      last copy has the source `fetch`, so it skips extension saves.
- [ ] Keep tracking after the third version. At `SNAPSHOTS_PER_JOB` (3) `addSnapshot` returns null, and the daily check
      drops later changes silently. Keep the first and the newest version and drop one in between.

## Take over the whole Merkliste

Bookmarks on data.jobklick.it stay in the browser. "Übernehmen" moves one job at a time.

- [ ] Add "In jobklick.it übernehmen" to the Merkliste: choose jobs, sign in if needed, import. The selection has to
      survive sign-in and sign-up, and jobs saved before are skipped. Needs a small change in jobdata too.
- [ ] Say which jobs are closed by now instead of importing them silently.

## Paste an employer's reply

- [ ] "Rückmeldung einfügen" on the job page: paste the text of a mail, get a suggestion (invitation with date and
      place, rejection, request for documents) and confirm it. Store only what was confirmed, not the mail.
- [ ] Later, the same from selected text through the extension's context menu.

## Better letters

- [ ] Check before export, with rules and without AI: company name and job title match, no placeholder left (a draft
      for an account without a name ends in "[Ihr Name]"), salary and start date given when the ad asks for them.
      It is a hint and never blocks the export.
- [ ] Ask one or two questions before drafting when an important requirement has no evidence in the profile. Every
      question can be skipped. Offer to add the answer to the profile.

## Work with ChatGPT and Claude

- [ ] MCP tool to save a letter written elsewhere as a new version of the job's letter.
- [ ] MCP tool to read the frozen application, once it exists, for interview preparation.

## Observations about the own search

- [ ] Plain counts over the user's own applications: no reply for more than 21 days, and requirements that often came
      up without evidence. Show the number of applications behind each one. Keep "no reply" apart from "Absage" and
      never guess why an employer said no.

## Dismiss reasons that change the search

- [ ] A dismissed suggestion's reason is free text that only steers the AI's next search. For "zu weit" or "falsche
      Vertragsart", offer the matching filter change on the saved search. Apply it only after a click.

## Not planned

- Reading mailboxes or running a forwarding address: too much personal data and upkeep. Pasting covers the need.
- A/B tests of CVs or letters: one person sends too few comparable applications.
- Streaks, badges and other gamification.
- Sending applications automatically.
- Replacing a written letter without showing the changes first.
