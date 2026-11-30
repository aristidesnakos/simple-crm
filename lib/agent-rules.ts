import { firstNameOf, replySubject, TEMPLATE_FALLBACK_NAME } from "@/lib/outreach";
import { QUEUE_EXCLUDED_STATUSES } from "@/lib/types";

// The agent's rules (docs/SYSTEM-OF-ACTION.md §3.2, docs/ROADMAP.md D24).
//
// Pure: no Prisma, no fetch, no clock. Given one contact and its history, return the one
// next step the agent would propose, or null. lib/agent-plan.ts loads the data and writes
// the proposals; nothing here decides anything that a human doesn't then approve.
//
// No LLM on purpose. At this volume the missing piece was cadence ("8 people were invited
// seven weeks ago and nobody followed up"), which is a rule. Drafting with a model is a
// later, separate step that must not touch this file — and a received body must never
// reach either (D20): the rules see that a reply exists and when, never what it says.

const DAY = 86_400_000;

// Days of silence before each step of the ladder. Index 0: after the first email, before
// follow-up 1. Index 1: after follow-up 1, before follow-up 2. Index 2: after follow-up 2,
// before the loop is closed. Changing these is a product decision, so they live here, once.
export const FOLLOW_UP_LADDER_DAYS = [7, 14, 21] as const;

// Where a contact enters the ladder, and where a silent one leaves it, per pipeline.
const FIRST_TOUCH_STATUS: Record<string, string> = {
  customer: "Signed Up",
  collaborator: "Prospect",
};
const AWAITING_REPLY_STATUS: Record<string, string> = {
  customer: "Emailed",
  collaborator: "Contacted",
};
const CLOSED_SILENT_STATUS: Record<string, string> = {
  customer: "Dormant",
  collaborator: "Parked",
};

export type RuleTouch = {
  // When the email went (Resend) or the draft was made (Gmail).
  at: Date;
  subject: string | null;
  // The outbound Interaction to thread a follow-up under. Null for Gmail drafts, which
  // have no Interaction row, and for touches known only from Account.lastContact.
  interactionId: string | null;
};

export type RuleInput = {
  account: {
    name: string;
    email: string | null;
    kind: string;
    status: string;
    nextActionDue: Date | null;
    createdAt: Date;
    lastContact: Date | null;
  };
  project: { sendVia: string; fromName: string | null };
  suppressed: boolean;
  // Every outbound email we know of, any order.
  touches: RuleTouch[];
  // When replies arrived, any order. Times only — never bodies (D20).
  inboundAt: Date[];
  // Rules this contact's operator already rejected. A rejected step is not proposed again.
  rejectedRules: string[];
  now: Date;
};

export type EmailPayload = {
  subject: string;
  body: string;
  // An Interaction id; POST /api/resend/send looks its Message-ID up server-side.
  inReplyTo?: string;
};
export type StatusPayload = { status: string };

export type Proposal =
  | { type: "send_email" | "follow_up"; rule: string; rationale: string; payload: EmailPayload }
  | { type: "set_status"; rule: string; rationale: string; payload: StatusPayload };

// Why the agent stays quiet about a contact it could otherwise see. Reported by the plan so
// "the agent did nothing" is never confused with "the agent found nothing to do".
export type Skip = "excluded" | "suppressed" | "not_due" | "no_email" | "replied" | "waiting" | "rejected" | "unknown_status";

export function propose(input: RuleInput): Proposal | Skip {
  const { account, now } = input;

  if ((QUEUE_EXCLUDED_STATUSES as readonly string[]).includes(account.status)) {
    return "excluded";
  }
  // Same absolute rule as the queue and both send routes. Checked again at send time by the
  // route itself; this only keeps a proposal that could never be approved off the list.
  if (input.suppressed) return "suppressed";
  // The operator's own due date wins. Someone snoozed to January stays snoozed.
  if (account.nextActionDue && account.nextActionDue.getTime() > now.getTime()) {
    return "not_due";
  }

  const touches = [...input.touches];
  // A contact emailed by hand before the CRM recorded anything still counts as touched once.
  if (touches.length === 0 && account.lastContact) {
    touches.push({ at: account.lastContact, subject: null, interactionId: null });
  }
  touches.sort((a, b) => a.at.getTime() - b.at.getTime());
  const last = touches.at(-1);
  const lastInbound = Math.max(0, ...input.inboundAt.map((d) => d.getTime()));

  // A reply newer than our last email is the operator's to read and answer. The queue
  // already puts it at the top; the agent proposes nothing over it.
  if (lastInbound && (!last || lastInbound > last.at.getTime())) return "replied";

  const firstTouch = FIRST_TOUCH_STATUS[account.kind];
  const awaiting = AWAITING_REPLY_STATUS[account.kind];
  if (account.status !== firstTouch && account.status !== awaiting) {
    // Replied, Engaged, or a status outside the vocabulary (ROADMAP E7). A human's call.
    return account.status === "Replied" || account.status === "Engaged"
      ? "replied"
      : "unknown_status";
  }

  const first = firstNameOf(account.name) ?? TEMPLATE_FALLBACK_NAME;
  const signature = input.project.fromName?.trim() ?? "";

  let proposal: Proposal | null = null;

  if (!last) {
    if (!account.email) return "no_email";
    const since = isoDate(account.createdAt);
    proposal = {
      type: "send_email",
      rule: `${account.kind}.first_touch`,
      rationale: `Never contacted. On the list since ${since} (${daysAgo(account.createdAt, now)} days).`,
      // Deliberately blank. A first email needs the operator's words (or, later, a draft
      // from the brief), and the brief itself must never be pre-filled as a body — that is
      // how an internal note once nearly went to a real contact.
      payload: { subject: "", body: "" },
    };
  } else {
    if (!account.email) return "no_email";
    const step = Math.min(touches.length, FOLLOW_UP_LADDER_DAYS.length) - 1;
    const wait = FOLLOW_UP_LADDER_DAYS[step];
    const silent = daysAgo(last.at, now);
    if (silent < wait) return "waiting";

    const lastLine = `Last email ${isoDate(last.at)} (${silent} days ago), no reply.`;
    if (touches.length >= FOLLOW_UP_LADDER_DAYS.length) {
      const to = CLOSED_SILENT_STATUS[account.kind];
      proposal = {
        type: "set_status",
        rule: `${account.kind}.close_silent`,
        rationale: `${touches.length} emails, never answered. ${lastLine} Close the loop: ${to}.`,
        payload: { status: to },
      };
    } else {
      const n = touches.length; // 1 → follow-up 1, 2 → follow-up 2 (the last).
      const threadUnder =
        input.project.sendVia === "resend" ? last.interactionId ?? undefined : undefined;
      proposal = {
        type: "follow_up",
        rule: `${account.kind}.follow_up.${n}`,
        rationale: `${lastLine} Follow-up ${n} of ${FOLLOW_UP_LADDER_DAYS.length - 1}.`,
        payload: {
          subject: last.subject ? replySubject(last.subject) : "",
          body: followUpBody(n, first, signature),
          ...(threadUnder && { inReplyTo: threadUnder }),
        },
      };
    }
  }

  if (input.rejectedRules.includes(proposal.rule)) return "rejected";
  return proposal;
}

// Short and editable. The footer is appended by the send route, never here.
function followUpBody(n: number, first: string, signature: string): string {
  const text =
    n === 1
      ? `Hi ${first},\n\nBringing this back to the top of your inbox in case it got buried. ` +
        `Happy to answer any questions.`
      : `Hi ${first},\n\nOne last note from me on this. If now isn't the right time, no ` +
        `problem at all, and I won't keep following up.`;
  return signature ? `${text}\n\n${signature}` : text;
}

function daysAgo(d: Date, now: Date): number {
  return Math.floor((now.getTime() - d.getTime()) / DAY);
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
