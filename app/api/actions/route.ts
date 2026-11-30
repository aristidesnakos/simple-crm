import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { OPEN_ACTION_STATUSES, type ActionRow } from "@/lib/types";

// Proposals depend on what the plan wrote a moment ago; never serve a snapshot.
export const dynamic = "force-dynamic";

const RECENT_DAYS = 14;

// GET /api/actions — what the agent is waiting on you for, plus what was decided lately.
//
// `open` is every proposed or approved action (approved ones are mid-execution, or were
// interrupted — the page shows them so an interrupted send is never invisible). `recent`
// is the last two weeks of decisions, so a failed execution stays on screen with its reason.
export async function GET() {
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000);
  const rows = await prisma.action.findMany({
    where: {
      OR: [
        { status: { in: [...OPEN_ACTION_STATUSES] } },
        // Superseded by a plan run is noise; superseded by a snooze carries a result and is
        // a decision the operator made, so it stays in the history.
        {
          decidedAt: { gte: since },
          OR: [{ status: { not: "superseded" } }, { result: { not: null } }],
        },
      ],
    },
    include: {
      account: {
        select: {
          id: true,
          name: true,
          email: true,
          kind: true,
          status: true,
          projectId: true,
          project: { select: { id: true, name: true, sendVia: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const shaped: ActionRow[] = rows.map(({ account: { project, ...account }, ...a }) => ({
    ...JSON.parse(JSON.stringify(a)),
    payload: safeParse(a.payload),
    account,
    project,
  }));

  return NextResponse.json({
    open: shaped.filter((a) => (OPEN_ACTION_STATUSES as readonly string[]).includes(a.status)),
    recent: shaped
      .filter((a) => !(OPEN_ACTION_STATUSES as readonly string[]).includes(a.status))
      .reverse(),
  });
}

function safeParse(payload: string) {
  try {
    return JSON.parse(payload);
  } catch {
    return {};
  }
}
