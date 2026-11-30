import { prisma } from "@/lib/prisma";
import { propose, type Proposal, type RuleTouch, type Skip } from "@/lib/agent-rules";
import { OPEN_ACTION_STATUSES, QUEUE_EXCLUDED_STATUSES } from "@/lib/types";

// The agent's planning pass (docs/ROADMAP.md D24). Server-only: it reads Prisma.
//
// Called from POST /api/agent/plan (the "Plan now" button) and from scripts/agent-run.ts
// (the daily run), so the two cannot propose different things. It writes ONLY Action rows.
// It never sends, drafts, or edits a contact: executing an approved action is the browser's
// job, through the same routes a human click uses — that is what keeps every compliance gate
// in front of every agent-originated email.
//
// Idempotent. Run it twice and the second run creates nothing: an unchanged proposal is kept
// (with any edits), a stale one is superseded, and an approved one is left alone because the
// browser may be executing it right now.

export type PlanSummary = {
  created: number;
  kept: number;
  superseded: number;
  // Contacts the agent can see but can't act on, by reason. Names only for the reasons an
  // operator can fix by hand; counts are enough for the rest.
  noEmail: string[];
  skipped: Partial<Record<Skip, number>>;
  // What was proposed this run, for the script's log and the digest.
  proposals: { accountName: string; projectName: string; type: string; rationale: string }[];
};

export async function runPlan(options: { now?: Date; dryRun?: boolean } = {}): Promise<PlanSummary> {
  const now = options.now ?? new Date();

  const suppressed = new Set(
    (await prisma.suppression.findMany({ select: { email: true } })).map((s) => s.email)
  );

  const accounts = await prisma.account.findMany({
    where: { status: { notIn: [...QUEUE_EXCLUDED_STATUSES] } },
    include: {
      project: { select: { name: true, sendVia: true, fromName: true } },
      interactions: {
        where: { channel: "email" },
        select: { id: true, direction: true, occurredAt: true, subject: true },
      },
      actions: {
        where: {
          OR: [
            { status: { in: [...OPEN_ACTION_STATUSES] } },
            { status: "rejected" },
            { status: "executed", type: { in: ["send_email", "follow_up"] } },
          ],
        },
        select: { id: true, status: true, rule: true, type: true, payload: true, executedAt: true },
      },
    },
  });

  const summary: PlanSummary = {
    created: 0,
    kept: 0,
    superseded: 0,
    noEmail: [],
    skipped: {},
    proposals: [],
  };

  for (const account of accounts) {
    const outbound: RuleTouch[] = account.interactions
      .filter((i) => i.direction === "outbound")
      .map((i) => ({ at: i.occurredAt, subject: i.subject, interactionId: i.id }));

    // A Gmail business has no Interaction rows: the draft is made here and sent by hand in
    // Gmail. An executed email action is the only trace of it, so it counts as the touch.
    // For a Resend business the send route already wrote an Interaction, and counting the
    // action too would double every email.
    if (account.project.sendVia !== "resend") {
      for (const a of account.actions) {
        if (a.status === "executed" && a.executedAt) {
          outbound.push({ at: a.executedAt, subject: parse(a.payload).subject ?? null, interactionId: null });
        }
      }
    }

    const result = propose({
      account,
      project: account.project,
      suppressed: !!account.email && suppressed.has(account.email),
      touches: outbound,
      inboundAt: account.interactions
        .filter((i) => i.direction === "inbound")
        .map((i) => i.occurredAt),
      rejectedRules: account.actions.filter((a) => a.status === "rejected").map((a) => a.rule),
      now,
    });

    const open = account.actions.filter((a) =>
      (OPEN_ACTION_STATUSES as readonly string[]).includes(a.status)
    );
    // Approved means the browser is (or was) executing it. Never touch it from here.
    if (open.some((a) => a.status === "approved")) {
      summary.kept++;
      continue;
    }
    const proposed = open.find((a) => a.status === "proposed");

    if (typeof result === "string") {
      if (result === "no_email") summary.noEmail.push(account.name);
      summary.skipped[result] = (summary.skipped[result] ?? 0) + 1;
      // The situation changed under an open proposal (a reply arrived, someone set a future
      // due date, a suppression landed): it no longer applies.
      if (proposed) await supersede(proposed.id, options.dryRun);
      if (proposed) summary.superseded++;
      continue;
    }

    if (proposed && proposed.rule === result.rule) {
      summary.kept++;
      continue;
    }
    if (proposed) {
      await supersede(proposed.id, options.dryRun);
      summary.superseded++;
    }
    await create(account.id, result, options.dryRun);
    summary.created++;
    summary.proposals.push({
      accountName: account.name,
      projectName: account.project.name,
      type: result.type,
      rationale: result.rationale,
    });
  }

  return summary;
}

async function create(accountId: string, p: Proposal, dryRun?: boolean) {
  if (dryRun) return;
  await prisma.action.create({
    data: {
      accountId,
      type: p.type,
      rule: p.rule,
      rationale: p.rationale,
      payload: JSON.stringify(p.payload),
      proposedBy: "rules",
    },
  });
}

async function supersede(id: string, dryRun?: boolean) {
  if (dryRun) return;
  // Conditional on still being proposed, so a decision the operator made a moment ago in
  // the browser is never overwritten by a plan run that read the row before it.
  await prisma.action.updateMany({
    where: { id, status: "proposed" },
    data: { status: "superseded", decidedAt: new Date() },
  });
}

function parse(payload: string): { subject?: string } {
  try {
    return JSON.parse(payload);
  } catch {
    return {};
  }
}
