export type Project = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  approach: string | null;
  fromEmail: string | null;
  fromName: string | null;
  // One of SEND_VIA. Free text server-side; anything unrecognized behaves as "gmail".
  sendVia: string;
  _count?: { accounts: number };
};

// How a business's mail leaves (docs/ROADMAP.md D23). `gmail` is the original path: the
// app creates a draft in the signed-in mailbox and a human sends it from Gmail. `resend`
// sends from the CRM through Resend and polls replies back into `Interaction`, which
// then IS the record — there is no Gmail copy of that conversation.
export const SEND_VIA = ["gmail", "resend"] as const;
export const SEND_VIA_LABEL: Record<string, string> = {
  gmail: "Gmail drafts",
  resend: "Resend (send from the CRM)",
};

export type Account = {
  id: string;
  projectId: string;
  name: string;
  email: string | null;
  kind: string;
  status: string;
  labels: string | null;
  lastContact: string | null;
  nextAction: string | null;
  nextActionDue: string | null;
  notes: string | null;
  draftLink: string | null;
  notesLink: string | null;
  sourceType: string | null;
  sourceDetail: string | null;
  consentedAt: string | null;
  jurisdiction: string | null;
  // Derived, NOT a column. Computed by GET /api/accounts from the Suppression table,
  // which is keyed on the address and spans projects. Never send this in a PATCH —
  // POST /api/suppressions is the only writer.
  optedOutAt: string | null;
};

// Hand-mirrored from prisma/schema.prisma like StatusEvent and Interaction below. Keyed
// on the normalized email rather than on an account id, because suppression attaches to
// a person and outlives any one campaign row — see docs/requirements/02-TRD §2.0.
export type Suppression = {
  email: string;
  optedOutAt: string;
  source: string | null;
  note: string | null;
};

// A queue row is an Account plus the project it belongs to. /api/queue reads across
// every project, so unlike the account list it cannot infer the project from context.
export type QueueRow = Account & {
  // createdAt is absent from Account (nothing rendered it before) but the queue needs
  // it: a contact with no lastContact has still been waiting since they arrived.
  createdAt: string;
  project: { id: string; name: string };
};

// Append-only status history — see docs/ROADMAP-v2-archive.md §2.4.
// Hand-mirrored from prisma/schema.prisma; dates are strings because they cross JSON.
export type StatusEvent = {
  id: string;
  accountId: string;
  fromStatus: string | null;
  toStatus: string;
  changedAt: string;
};

// Interaction log vocabulary. The `Interaction` table is migrated and the API is not
// built yet — the log UI is deliberately deferred until after the first real sends
// (docs/ROADMAP.md §7), because a timeline is worth more built against real replies
// than against an empty table. This constant exists now because prisma/schema.prisma's
// comment on `Interaction.channel` names it as the source of truth for the allowed
// values, and a schema comment pointing at nothing is how vocabularies drift.
//
// Free text server-side like every other status here, so treat this as the picker's
// list rather than a guarantee about what is in the column.
export const INTERACTION_CHANNELS = ["email", "call", "meeting", "note"] as const;

// Notes have no direction; everything else does.
export const INTERACTION_DIRECTIONS = ["outbound", "inbound"] as const;

// Hand-mirrored from prisma/schema.prisma, like StatusEvent above. Dates are strings
// because they cross JSON. `threadId` is null for everything written by hand and is
// the hook the deferred Gmail thread index attaches to. The fields after it are set only
// for email that went through Resend (D23) — see the schema comment for why bodies are
// stored here when they never were for Gmail.
export type Interaction = {
  id: string;
  accountId: string;
  channel: string;
  direction: string | null;
  occurredAt: string;
  summary: string;
  threadId: string | null;
  externalId: string | null;
  messageId: string | null;
  subject: string | null;
  body: string | null;
  fromAddress: string | null;
  toAddress: string | null;
  deliveryStatus: string | null;
};

// --- The agent's proposals (docs/ROADMAP.md D24) -----------------------------------
// Hand-mirrored from prisma/schema.prisma's Action. `payload` and `result` are JSON strings
// in the column; GET /api/actions parses payload before it crosses to the client.
export const ACTION_TYPES = ["send_email", "follow_up", "set_status"] as const;
export const ACTION_STATUSES = [
  "proposed",
  "approved",
  "rejected",
  "executed",
  "failed",
  "superseded",
] as const;
// The states that still hold a contact's single open slot.
export const OPEN_ACTION_STATUSES = ["proposed", "approved"] as const;

export type ActionPayload = {
  subject?: string;
  body?: string;
  inReplyTo?: string;
  status?: string;
};

export type Action = {
  id: string;
  accountId: string;
  type: string;
  payload: ActionPayload;
  rationale: string;
  rule: string;
  status: string;
  proposedBy: string;
  result: string | null;
  createdAt: string;
  decidedAt: string | null;
  executedAt: string | null;
};

// An action as /actions renders it: what the proposal is about, and through which
// transport it would be executed.
export type ActionRow = Action & {
  account: {
    id: string;
    name: string;
    email: string | null;
    kind: string;
    status: string;
    projectId: string;
  };
  project: { id: string; name: string; sendVia: string };
};

// Resend `last_event` values that mean the message did not reach a person, or reached one
// who objected. Rendered loud in the timeline; everything else is rendered quiet.
export const DELIVERY_PROBLEMS = [
  "bounced",
  "complained",
  "failed",
  "suppressed",
  "canceled",
] as const;

export const KINDS = ["customer", "collaborator"] as const;
export const DEFAULT_KIND = "customer";

// Two pipelines, two vocabularies (docs/ROADMAP.md D15). A single list was sales
// vocabulary applied to both: "Closed Won" is meaningless for a waitlist signup and
// "Rejected" is actively wrong. Display strings are what get stored — no slugs.
export const STATUS_OPTIONS_BY_KIND: Record<string, readonly string[]> = {
  customer: ["Signed Up", "Emailed", "Replied", "Onboarded", "Dormant"],
  collaborator: [
    "Prospect",
    "Contacted",
    "Engaged",
    "Closed Won",
    "Closed Lost",
    "Rejected",
    "Parked",
  ],
};

// Statuses meaning "no action is owed here". /api/queue excludes them, which is the
// only thing keeping the queue short enough to be worked through: roughly a third of
// the collaborator list is blocked on a precondition rather than on outreach.
export const QUEUE_EXCLUDED_STATUSES = [
  "Parked",
  "Dormant",
  "Onboarded",
  "Closed Won",
  "Closed Lost",
  "Rejected",
] as const;

// --- RS-01 compliance vocabularies -------------------------------------------------
// Picker lists, not server-side guarantees — every one of these is a plain String column
// on SQLite and nothing in the database validates it, exactly like STATUS_OPTIONS_BY_KIND
// above. The difference is that these four DO get checked in the route, because a bad
// value has a legal consequence rather than a cosmetic one: see validateComplianceFields
// in lib/contacts.ts and docs/requirements/02-TRD §11.

// How a contact entered the system. Drives the source-disclosure sentence the composer is
// required to write for anything that is not a direct signup (REQ-17).
export const SOURCE_TYPES = [
  "waitlist_form",
  "partner_sheet",
  "referral",
  "manual",
  "research",
] as const;

// Sources that are a direct, affirmative action by the contact themselves. Anything NOT
// in this list triggers the GDPR Art. 14 source-disclosure requirement in the compose
// system prompt.
export const DIRECT_SOURCE_TYPES = ["waitlist_form"] as const;

// How an opt-out reached us. `reply` is the expected case — the footer asks people to
// reply with the word "stop", so keep the two aligned if either changes.
export const OPT_OUT_SOURCES = ["reply", "verbal", "form", "manual"] as const;

// Coarse, hand-set. We record the flag and a human handles the exceptions; we deliberately
// do not encode the statutes (docs/requirements/01-PRD N1).
export const JURISDICTIONS = [
  "US",
  "EU",
  "UK",
  "CA",
  "JP",
  "OTHER",
  "UNKNOWN",
] as const;

// The subset where a first unsolicited contact needs consent rather than an opt-out. This
// constant is the whole of REQ-10's gate — app/api/gmail/draft/route.ts reads it and
// nothing else. Widening it is a product decision, not a code cleanup.
//
// UNKNOWN is in here on purpose: an unreviewed contact fails safe as consent-first rather
// than falling through the gate.
export const CONSENT_FIRST_JURISDICTIONS = [
  "EU",
  "UK",
  "CA",
  "JP",
  "UNKNOWN",
] as const;

// Keyed loosely rather than to the option lists because status is unvalidated free
// text server-side; the `?? "bg-slate-400"` fallback at the call site is load-bearing.
// Values must stay literal Tailwind classes so the scanner can find them.
export const STATUS_COLOR: Record<string, string> = {
  // customer
  "Signed Up": "bg-slate-400",
  Emailed: "bg-amber-500",
  Replied: "bg-blue-500",
  Onboarded: "bg-green-500",
  Dormant: "bg-stone-400",
  // collaborator
  Prospect: "bg-slate-400",
  Contacted: "bg-amber-500",
  Engaged: "bg-blue-500",
  "Closed Won": "bg-green-500",
  "Closed Lost": "bg-red-500",
  Rejected: "bg-purple-500",
  Parked: "bg-zinc-500",
};
