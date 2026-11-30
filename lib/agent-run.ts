import { prisma } from "@/lib/prisma";
import { runPlan, type PlanSummary } from "@/lib/agent-plan";
import { resendClient } from "@/lib/resend";

// One agent run: (replies already synced by the caller) → plan → digest. Server-only.
//
// Shared by POST /api/agent/run, which is what the daily launchd job calls, and by
// scripts/agent-run.ts (`npm run agent`), so the scheduled run and a hand run cannot differ.
//
// Why the daily job goes through the dev server rather than running a script: macOS privacy
// protection (TCC) denies anything launchd starts any access to ~/Documents, where this repo
// and its database live. The dev server, started from a terminal or the desktop app, has that
// access. So launchd only runs `curl` (scripts/launchd/agent-run.sh, installed outside
// ~/Documents) and this code does the work inside the server.

export type SyncOutcome =
  | { ok: true; imported: number; optedOut: number; unmatched: number; problems: number }
  | { ok: false; reason: string };

export type AgentRunResult = {
  dryRun: boolean;
  sync: SyncOutcome;
  plan: PlanSummary;
  waiting: number;
  digest: string;
  log: string[];
};

export async function runAgent(options: {
  sync: SyncOutcome;
  dryRun?: boolean;
}): Promise<AgentRunResult> {
  const dryRun = !!options.dryRun;
  const { sync } = options;
  const log: string[] = [];

  log.push(
    sync.ok
      ? `sync: ${sync.imported} imported (${sync.optedOut} opt-outs), ${sync.unmatched} unmatched senders, ${sync.problems} delivery problems`
      : `sync: skipped (${sync.reason})`
  );

  const plan = await runPlan({ dryRun });
  log.push(
    `plan: ${plan.created} new, ${plan.kept} kept, ${plan.superseded} superseded; ` +
      `skipped ${JSON.stringify(plan.skipped)}`
  );
  for (const p of plan.proposals) {
    log.push(`  + ${p.projectName} · ${p.accountName} · ${p.type} · ${p.rationale}`);
  }

  const waiting = await prisma.action.count({ where: { status: "proposed" } });
  log.push(
    `waiting for approval: ${dryRun ? `${waiting} now, +${plan.created} after a real run` : waiting}`
  );

  const digest = dryRun ? "digest: not sent (dry run)" : await sendDigest(waiting, plan, sync);
  log.push(digest);

  return { dryRun, sync, plan, waiting, digest, log };
}

async function sendDigest(waiting: number, plan: PlanSummary, sync: SyncOutcome): Promise<string> {
  if (waiting === 0 && !(sync.ok && sync.imported > 0)) {
    return "digest: nothing waiting, not sent";
  }
  const to = process.env.CRM_DIGEST_TO?.trim();
  const from = process.env.CRM_DIGEST_FROM?.trim();
  if (!to || !from) {
    return "digest: skipped (set CRM_DIGEST_TO and CRM_DIGEST_FROM in .env to receive it)";
  }
  const resend = resendClient();
  if (!resend) return "digest: skipped (RESEND_API_KEY isn't set)";

  const app = process.env.CRM_APP_URL?.trim() || "http://localhost:3000";
  const open = await prisma.action.findMany({
    where: { status: "proposed" },
    include: { account: { select: { name: true, project: { select: { name: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  const byProject = new Map<string, string[]>();
  for (const a of open) {
    const lines = byProject.get(a.account.project.name) ?? [];
    lines.push(`  - ${a.account.name}: ${label(a.type)}. ${a.rationale}`);
    byProject.set(a.account.project.name, lines);
  }

  // Names and the rule's own sentence only. Never a reply's text (D20): the digest leaves the
  // CRM, and a received body is written by a stranger.
  const parts = [
    `${waiting} action${waiting === 1 ? "" : "s"} waiting for your approval.`,
    sync.ok && sync.imported > 0
      ? `${sync.imported} new repl${sync.imported === 1 ? "y" : "ies"} came in. Read ${
          sync.imported === 1 ? "it" : "them"
        } in the CRM.`
      : null,
    ...[...byProject].map(([project, lines]) => `${project}\n${lines.join("\n")}`),
    plan.noEmail.length
      ? `No email address on file, so the agent can't act on: ${plan.noEmail.join(", ")}.`
      : null,
    `Open ${app}/actions on your Mac to approve, edit or reject.`,
  ].filter(Boolean);

  const day = new Date().toISOString().slice(0, 10);
  const { error } = await resend.emails.send(
    {
      from,
      to,
      subject: `CRM: ${waiting} action${waiting === 1 ? "" : "s"} waiting`,
      text: parts.join("\n\n"),
    },
    // Once a day, however many times the job runs. A second run with different content gets
    // invalid_idempotent_request, which is the "already sent today" answer we want.
    { idempotencyKey: `crm-digest-${day}` }
  );
  if (error?.name === "invalid_idempotent_request") return "digest: already sent today";
  if (error) return `digest: failed (${error.name}: ${error.message})`;
  return `digest: sent (${waiting} waiting)`;
}

function label(type: string): string {
  return type === "follow_up" ? "follow-up" : type === "send_email" ? "first email" : "status change";
}
