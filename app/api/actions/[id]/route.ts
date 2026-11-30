import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// PATCH /api/actions/[id] — record a decision about a proposal, or the outcome of executing
// it. Body: { status, payload?, result? }.
//
// This route never executes anything. Approving is a two-step record kept by the browser:
// PATCH approved (with the operator's edits) → call the real route (resend/send,
// gmail/draft, accounts PATCH) → PATCH executed or failed with what that route answered.
// So the approval is on record before the email leaves, and the email leaves through the
// gates a human click goes through.
//
// Transitions are checked against the row's CURRENT status in the same conditional update,
// so two tabs, or a plan run racing a click, cannot both move the same action.
const TRANSITIONS: Record<string, readonly string[]> = {
  proposed: ["approved", "rejected", "superseded"],
  approved: ["executed", "failed"],
};

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let body: { status?: unknown; payload?: unknown; result?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Malformed JSON body." }, { status: 400 });
  }

  const to = body.status;
  if (typeof to !== "string") {
    return NextResponse.json({ error: "status is required." }, { status: 400 });
  }
  const from = Object.keys(TRANSITIONS).filter((s) => TRANSITIONS[s].includes(to));
  if (from.length === 0) {
    return NextResponse.json({ error: `Can't move an action to "${to}".` }, { status: 400 });
  }
  // Edits are accepted only at approval: what is stored is then exactly what was sent.
  if (body.payload !== undefined && to !== "approved") {
    return NextResponse.json({ error: "payload can only change on approval." }, { status: 400 });
  }
  if (body.payload !== undefined && (typeof body.payload !== "object" || body.payload === null)) {
    return NextResponse.json({ error: "payload must be an object." }, { status: 400 });
  }

  const now = new Date();
  const data: Record<string, unknown> = { status: to };
  if (to === "approved" || to === "rejected" || to === "superseded") data.decidedAt = now;
  if (to === "executed" || to === "failed") data.executedAt = now;
  if (body.payload !== undefined) data.payload = JSON.stringify(body.payload);
  if (body.result !== undefined) {
    data.result = typeof body.result === "string" ? body.result : JSON.stringify(body.result);
  }

  const { count } = await prisma.action.updateMany({
    where: { id, status: { in: from } },
    data,
  });
  if (count === 0) {
    const current = await prisma.action.findUnique({ where: { id }, select: { status: true } });
    return NextResponse.json(
      {
        error: current
          ? `This action is already ${current.status}. Reload to see its current state.`
          : "No such action.",
      },
      { status: current ? 409 : 404 }
    );
  }
  return NextResponse.json({ ok: true, status: to });
}
