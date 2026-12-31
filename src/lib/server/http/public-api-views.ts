// The public API's views: each view's DRF serializers, field
// for field, and the call into features/api. Mounted at /api/v1/ and, unversioned, at /api/ (src/routes/api/…).
import { JOB_STATUSES, LISTING_FILTER_MODES, type JobStatus } from "../db/schema/index.ts";
import { NoAiError } from "../ai/client.ts";
import { MESSAGES } from "../../schemas/fields.ts";
import { ValidationError } from "../errors.ts";
import { apiJob, captureJob, deleteApiJob, listApiJobs, updateApiJob } from "../features/api/jobs.ts";
import {
  exclusionSuggestions,
  fillApplicationForm,
  listingPreferences,
  previewListings,
  rankListings,
  replaceListingPreferences,
  setListingVote,
  type FilterMode,
} from "../features/api/listings.ts";
import { normalizeUrl } from "../features/jobs/urls.ts";
import { STATUS_LABELS } from "../features/jobs/rules.ts";
import { apiProfile } from "../features/profile/queries.ts";
import type { FormField } from "../ai/tasks/extension.ts";
import {
  ApiError,
  char,
  choice,
  date,
  datetime,
  DRF,
  FieldError,
  integer,
  json,
  list,
  many,
  pyStrip,
  url,
  validate,
} from "./drf.ts";
import type { ApiRequest, View } from "./public-api.ts";

const NO_JOB = "No Job matches the given query.";

/** Python's truthiness of a JSON value. */
const truthy = (value: unknown) =>
  Array.isArray(value)
    ? value.length > 0
    : typeof value === "object" && value !== null
      ? Object.keys(value).length > 0
      : Boolean(value);

// ---- Jobs ----

const CAPTURE = {
  mode: choice(["capture", "link", "manual"] as const, { optional: true }),
  url: url({ max: 2000, blank: true, default: "" }),
  page_title: char({ max: 500, blank: true, default: "" }),
  captured_at: datetime({ optional: true }),
  text: char({ blank: true, default: "", trim: false }),
  structured_data: json({ allowNull: true, default: null }),
  title: char({ max: 500, blank: true, default: "" }),
  company: char({ max: 300, blank: true, default: "" }),
  location: char({ max: 300, blank: true, default: "" }),
  status: choice(JOB_STATUSES, { default: "NEW" }),
};

/** The old CaptureSerializer: fields, then the mode (inferred for old extensions) and what it needs. */
async function capture(request: ApiRequest) {
  const { values, present } = validate(CAPTURE, await request.data());
  const v = values as {
    mode?: "capture" | "link" | "manual";
    url: string;
    page_title: string;
    captured_at?: Date;
    text: string;
    structured_data: unknown;
    title: string;
    company: string;
    location: string;
    status: JobStatus;
  };
  // Existing extension payloads remain captures, even if a particular page has no text.
  const mode =
    v.mode ??
    (["text", "structured_data", "page_title", "captured_at"].some((key) => present.has(key))
      ? "capture"
      : v.url
        ? "link"
        : "manual");
  if (mode === "manual") {
    const errors = Object.fromEntries(
      (["title", "company"] as const).filter((key) => !v[key]).map((key) => [key, ["Dieses Feld ist erforderlich."]]),
    );
    if (Object.keys(errors).length) throw new FieldError(errors);
  }
  if (mode === "link" && !v.url) throw new FieldError({ url: ["Bitte einen Link eingeben."] });
  if (mode === "capture" && !(v.url || pyStrip(v.text) || truthy(v.structured_data)))
    throw new FieldError({ non_field_errors: ["Bitte einen Link oder Anzeigentext übergeben."] });
  try {
    const { job, created } = await captureJob(request.ctx, {
      mode,
      url: v.url,
      pageTitle: v.page_title,
      capturedAt: v.captured_at ?? new Date(),
      text: v.text,
      structuredData: v.structured_data,
      title: v.title,
      company: v.company,
      location: v.location,
      status: v.status,
    });
    return { status: created ? 201 : 200, body: job };
  } catch (error) {
    // These errors come as a list, with the API's own words for a bad URL.
    if (error instanceof ValidationError)
      throw new FieldError(
        Object.values(error.fields)
          .flat()
          .map((m) => (m === MESSAGES.url ? DRF.url : m)),
      );
    throw error;
  }
}

const EDIT = {
  title: char({ max: 500, blank: true, optional: true }),
  company: char({ max: 300, blank: true, optional: true }),
  location: char({ max: 300, blank: true, optional: true }),
  status: choice(JOB_STATUSES, { optional: true }),
  application_date: date({ allowNull: true, optional: true }),
};

/** The route's id as the old router saw it: digits, else "Nicht gefunden." (a dot never reaches a view). */
function jobId(request: ApiRequest): number {
  const id = request.params.id ?? "";
  if (!/^[+-]?\d+$/.test(id)) throw ApiError.detail(404, DRF.notFound);
  const number = Number(id);
  // Beyond the id column: no such job.
  if (!Number.isSafeInteger(number) || number < 1 || number > 2 ** 31 - 1) throw ApiError.detail(404, NO_JOB);
  return number;
}

async function update(request: ApiRequest) {
  const id = jobId(request);
  // DRF looks the object up before it reads the body.
  await apiJob(request.ctx, id);
  const { values } = validate(EDIT, await request.data(), { partial: true });
  return { body: await updateApiJob(request.ctx, id, values) };
}

// DRF's metadata of the JobSerializer (OPTIONS `actions`).
const field = (type: string, label: string, readOnly: boolean, extra: Record<string, unknown> = {}) => ({
  type,
  required: false,
  read_only: readOnly,
  label,
  ...extra,
});
const JOB_FIELDS = {
  id: field("integer", "ID", true),
  owner: field("field", "Owner", true),
  url: field("url", "Url", true),
  canonical_url: field("url", "Canonical url", true),
  title: field("string", "Title", false, { max_length: 500 }),
  company: field("string", "Company", false, { max_length: 300 }),
  location: field("string", "Location", false, { max_length: 300 }),
  status: field("choice", "Status", false, {
    choices: JOB_STATUSES.map((value) => ({ value, display_name: STATUS_LABELS[value] })),
  }),
  application_date: field("date", "Application date", false),
  lat: field("float", "Lat", true),
  lon: field("float", "Lon", true),
  geocoded_for: field("string", "Geocoded for", true),
  created_at: field("datetime", "Created at", true),
  updated_at: field("datetime", "Updated at", true),
  latest_analysis: field("field", "Latest analysis", true),
  import_task: field("nested object", "Import task", true, {
    children: {
      state: field("choice", "State", false, {
        choices: [
          { value: "pending", display_name: "Wartet" },
          { value: "fetching", display_name: "Wird geladen" },
          { value: "complete", display_name: "Erfasst" },
          { value: "failed", display_name: "Abruf fehlgeschlagen" },
        ],
      }),
      attempts: field("integer", "Attempts", false, { min_value: 0, max_value: 9223372036854775807n }),
      error: field("string", "Error", false),
    },
  }),
  page_url: field("field", "Page url", true),
};

export const jobsView: View = {
  name: "Job List",
  notFound: NO_JOB,
  methods: {
    GET: async ({ ctx }) => ({ body: await listApiJobs(ctx) }),
    POST: capture,
  },
  actions: async () => ({ POST: JOB_FIELDS }),
};

export const jobView: View = {
  name: "Job Instance",
  notFound: NO_JOB,
  methods: {
    GET: async (request) => ({ body: await apiJob(request.ctx, jobId(request)) }),
    PUT: update,
    PATCH: update,
    DELETE: async (request) => {
      await deleteApiJob(request.ctx, jobId(request));
      return { status: 204 };
    },
  },
  actions: async (request) => {
    await apiJob(request.ctx, jobId(request));
    return { PUT: JOB_FIELDS };
  },
};

// ---- Profile ----

export const profileView: View = {
  name: "Profile",
  description: "GET /api/profile: what the extension fills into application forms. Read-only; edit it on /profile.",
  methods: { GET: async ({ ctx }) => ({ body: await apiProfile(ctx) }) },
};

// ---- Listings ----

/** An AI call: no AI for the user is a 400 with the reason, any other failure a 502 with `failure`. */
async function withAi<T>(what: string, failure: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof NoAiError) throw ApiError.detail(400, error.message);
    if (error instanceof ApiError || error instanceof FieldError) throw error;
    console.error(`${what} failed`, error);
    throw ApiError.detail(502, failure);
  }
}

/** The old ListingSerializer; the URL is normalised (tracking parameters gone) like a saved job's. */
const LISTING = {
  url: {
    ...url({ max: 2000 }),
    run: (value: unknown) => normalizeUrl(url({ max: 2000 }).run(value)),
  },
  title: char({ max: 500, blank: true, default: "" }),
  text: char({ max: 20000, blank: true, default: "" }),
};

export const previewView: View = {
  name: "Listing Preview",
  methods: {
    POST: async ({ ctx, data }) => {
      const { values } = validate({ listings: many(LISTING, { max: 20, allowEmpty: false }) }, await data());
      return { body: await previewListings(ctx, values.listings as { url: string; title: string; text: string }[]) };
    },
  },
};

export const rankView: View = {
  name: "Listing Rank",
  description:
    "The page scan's AI pass: judges every listing title on a page in one request (passt / vielleicht / nein, with\n" +
    "the reason). Optional: without AI the scan keeps the plain word matching. Reads only; saves nothing.",
  methods: {
    POST: async ({ ctx, data }) => {
      const item = {
        id: char({ max: 20 }),
        title: char({ max: 500 }),
        text: char({ max: 2000, blank: true, default: "" }),
      };
      const { values } = validate({ listings: many(item, { max: 150, allowEmpty: false }) }, await data());
      const listings = values.listings as { id: string; title: string; text: string }[];
      return {
        body: await withAi("Listing ranking", "KI-Einschätzung gerade nicht verfügbar.", () =>
          rankListings(ctx, listings),
        ),
      };
    },
  },
};

export const feedbackView: View = {
  name: "Listing Feedback",
  methods: {
    POST: async ({ ctx, data }) => {
      const { values } = validate({ ...LISTING, vote: choice([0, 1, -1] as const) }, await data());
      const { url: listing, title, vote } = values as { url: string; title: string; vote: -1 | 0 | 1 };
      return { body: await setListingVote(ctx, { url: listing, title, vote }) };
    },
  },
};

const PREFERENCES = {
  excluded_keywords: list(char({ max: 80 }), { max: 100 }),
  filter_mode: choice(LISTING_FILTER_MODES),
};

export const preferencesView: View = {
  name: "Listing Preferences",
  methods: {
    GET: async ({ ctx }) => ({ body: await listingPreferences(ctx) }),
    PUT: async ({ ctx, data }) => {
      const { values } = validate(PREFERENCES, await data());
      const input = {
        excludedKeywords: values.excluded_keywords as string[],
        filterMode: values.filter_mode as FilterMode,
      };
      return { body: await replaceListingPreferences(ctx, input) };
    },
  },
};

export const exclusionsView: View = {
  name: "Exclusion Suggestions",
  methods: {
    POST: async ({ ctx, data }) => {
      const body = await data();
      // The old view validated the preferences with a default mode: a sent mode is checked too.
      const input =
        typeof body === "object" && body !== null && !Array.isArray(body) ? { filter_mode: "mute", ...body } : body;
      const { values } = validate(PREFERENCES, input);
      const keywords = values.excluded_keywords as string[];
      return {
        body: await withAi(
          "Exclusion suggestions",
          "KI-Vorschläge gerade nicht verfügbar. Manuelle Filter funktionieren weiterhin.",
          () => exclusionSuggestions(ctx, keywords),
        ),
      };
    },
  },
};

const FORM_FIELD = {
  id: integer({ min: 0 }),
  label: char({ max: 1000 }),
  type: choice(["text", "textarea", "select", "email", "tel", "url", "search"] as const),
  options: list(char({ max: 300, blank: true }), { max: 300, optional: true }),
  maxlength: integer({ min: 1, optional: true }),
};

export const fillView: View = {
  name: "Fill",
  description:
    "POST /api/fill: AI answers for form fields the extension's own rules could not fill. Nothing is stored.",
  methods: {
    POST: async ({ ctx, data }) => {
      const { values } = validate(
        {
          url: char({ max: 2000, blank: true, default: "" }),
          page_title: char({ max: 500, blank: true, default: "" }),
          text: char({ max: 100000, blank: true, default: "", trim: false }),
          fields: many(FORM_FIELD, { max: 80, allowEmpty: false }),
        },
        await data(),
      );
      const input = {
        url: values.url as string,
        pageTitle: values.page_title as string,
        text: values.text as string,
        fields: values.fields as unknown as FormField[],
      };
      const answers = await withAi("Form fill", "KI-Ausfüllen gerade nicht verfügbar.", () =>
        fillApplicationForm(ctx, input),
      );
      return { body: { answers } };
    },
  },
};
