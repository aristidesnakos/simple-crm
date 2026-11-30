import { NextRequest, NextResponse } from "next/server";
import { POST as syncReplies } from "@/app/api/resend/sync/route";
import { runAgent, type SyncOutcome } from "@/lib/agent-run";

// POST /api/agent/run — the daily agent run: sync replies, plan, digest (docs/ROADMAP.md D24).
// `?dryRun=1` plans without writing and sends nothing.
//
// This exists for the launchd job. launchd can't read ~/Documents (macOS privacy protection),
// so the job is a `curl` to this route and the server, which can, does the work. Like every
// /api route it answers only on localhost (proxy.ts).
//
// Replies are pulled through the sync route's own handler rather than over HTTP, so the gates
// and opt-out detection there apply unchanged.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const dryRun = ["1", "true"].includes(request.nextUrl.searchParams.get("dryRun") ?? "");
  try {
    let sync: SyncOutcome = { ok: false, reason: "dry run" };
    if (!dryRun) {
      const res = await syncReplies();
      const data = await res.json().catch(() => ({}));
      sync = res.ok
        ? {
            ok: true,
            imported: data.imported ?? 0,
            optedOut: data.optedOut?.length ?? 0,
            unmatched: data.unmatched?.length ?? 0,
            problems: data.deliveryProblems?.length ?? 0,
          }
        : { ok: false, reason: data.error ?? `HTTP ${res.status}` };
    }
    return NextResponse.json(await runAgent({ sync, dryRun }));
  } catch (err) {
    console.error("Agent run failed", err);
    return NextResponse.json({ error: "The agent run failed. Check the server log." }, { status: 500 });
  }
}
