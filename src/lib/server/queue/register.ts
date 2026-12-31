// Imports every feature's task definitions so the worker consumes them. One line per module that defines tasks.
/* Load the ESM parser before any task imports sanitize-html. Bun 1.4.2 otherwise encounters
   its synchronous require("htmlparser2") while the parser is still loading. */
import "htmlparser2";

import "../features/accounts/mails.ts";
import "../features/accounts/reset-tokens.ts";
import "../features/accounts/tasks.ts";
import "../features/accounts/verification.ts";
import "../features/analysis/company.ts";
import "../features/analysis/digest.ts";
import "../features/analysis/tasks.ts";
import "../features/feedback/feedback.ts";
import "../features/finder/tasks.ts";
import "../features/housekeeping/tasks.ts";
import "../features/interview/tasks.ts";
import "../features/jobs/availability.ts";
import "../features/jobs/geo.ts";
import "../features/jobs/tasks.ts";
import "../features/notifications/tasks.ts";
import "../features/profile/cv-read.ts";
import "../features/profile/tasks.ts";
