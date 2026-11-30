/**
 * Run the agent by hand (docs/ROADMAP.md D24, docs/SYSTEM-OF-ACTION.md §3.5).
 *
 *   npm run agent              # sync replies → plan → digest
 *   npm run agent -- --dry-run # show what would be proposed; write nothing, send nothing
 *
 * The daily 08:00 run does NOT use this file. launchd can't read ~/Documents (macOS privacy
 * protection), so the scheduled job is a curl to POST /api/agent/run on the dev server
 * (scripts/launchd/). Both call runAgent in lib/agent-run.ts, so they can't differ.
 *
 * Replies are pulled through POST /api/resend/sync on the running dev server. If it isn't
 * running, that step is skipped and said so, and the plan runs on what the CRM already knows.
 *
 * It sends nothing to a contact, ever. Every email the agent proposes is sent from the
 * /actions page, after you approve it, through the normal send routes.
 */
import { config } from "dotenv";
config({ quiet: true });

import { runAgent, type SyncOutcome } from "../lib/agent-run";
import { prisma } from "../lib/prisma";

const APP = process.env.CRM_APP_URL?.trim() || "http://localhost:3000";
const dryRun = process.argv.includes("--dry-run");

async function syncReplies(): Promise<SyncOutcome> {
  let res: Response;
  try {
    res = await fetch(`${APP}/api/resend/sync`, {
      method: "POST",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return { ok: false, reason: `dev server not reachable at ${APP}` };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, reason: data.error ?? `HTTP ${res.status}` };
  return {
    ok: true,
    imported: data.imported ?? 0,
    optedOut: data.optedOut?.length ?? 0,
    unmatched: data.unmatched?.length ?? 0,
    problems: data.deliveryProblems?.length ?? 0,
  };
}

async function main() {
  console.log(`agent run ${dryRun ? "(dry run) " : ""}${new Date().toISOString()}`);
  const sync = dryRun ? ({ ok: false, reason: "dry run" } as const) : await syncReplies();
  const result = await runAgent({ sync, dryRun });
  for (const line of result.log) console.log(line);
}

main()
  .catch((err) => {
    console.error("agent run failed", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
