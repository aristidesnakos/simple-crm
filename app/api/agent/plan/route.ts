import { NextResponse } from "next/server";
import { runPlan } from "@/lib/agent-plan";

// POST /api/agent/plan — run the agent's planning pass now (docs/ROADMAP.md D24).
//
// Writes proposals to the Action table and nothing else; see lib/agent-plan.ts. The daily
// run (scripts/agent-run.ts) calls the same function directly, so the button and the
// schedule cannot disagree. Pulling replies in first is the caller's job — the /actions
// page runs "Check replies" before this, because a reply changes what should be proposed.
export async function POST() {
  try {
    return NextResponse.json(await runPlan());
  } catch (err) {
    console.error("Agent plan failed", err);
    return NextResponse.json({ error: "The plan run failed. Check the server log." }, { status: 500 });
  }
}
