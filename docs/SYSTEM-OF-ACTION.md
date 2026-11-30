# simple-crm as a system of action — proposal

**2026-11-24.** Accepted as **D24** in `docs/ROADMAP.md`. Steps 2–4 of §4 are built; see "As built"
at the end for where v1 differs from this draft.

Prompted by Dreamteam AI's "Startup Program Executive" posting (hosted on kula.ai). Its thesis: as
people and AI work together, the CRM has to move "from a system of record to a system of action".
Its practical rule for the role is that work a machine can do (researching a batch, enriching
lists, first drafts, follow-ups, reporting) gets set up once, so the person spends their time
with founders and partners.

---

## 1. What the data says (read from `prisma/dev.db` today)

| | |
| --- | --- |
| Contacts | 34: Mangood 26 (9 waitlist, 17 partners), MichiKanji 8 |
| Emails sent | **8**, all waitlist invites, all delivered, all on 2026-10-05 |
| Replies recorded | **0**. Either nobody replied or "Check replies" hasn't been run since then. |
| Follow-ups due | All 8 were due **2026-10-12** and are now 6 weeks overdue |
| Partners never contacted | **25 of 25** (`lastContact` null). Their due dates were 2026-08-19 to 08-26, so about 3 months overdue |
| Open loops (D12 north star) | **27 of 27** actionable contacts, i.e. every contact that isn't Parked |
| Last commit | 2026-10-05, seven weeks ago |

The roadmap's north star is open loops. Every one of them is open, and none is younger than six
weeks.

## 2. The posting's thesis, applied to this repo

**simple-crm is already further toward "action" than most CRMs.** `/queue` answers "who am I
overdue to talk to", the composer drafts, Resend sends, sync pulls replies back in, and the
compliance gates sit in front of every send. A system of record stores what happened. This one can
also make things happen.

**It only acts when you open it, though, and you haven't for seven weeks.** Every step needs you to
start it: open `/queue`, pick a contact, compose, send, press "Check replies". It's a very good
cockpit with no autopilot. The numbers above aren't a feature gap. Nothing happens unless you sit
down and start it, and that is the record-vs-action distinction the posting makes. A system of
action takes the next step itself and asks you only for the decision.

**What makes it a system of action isn't the AI.** At n=34 the missing piece is cadence: "8 people
got an invite 7 weeks ago and nobody followed up" is a rule, not a reasoning problem. An LLM adds
value at exactly one point, writing the follow-up text. The posting's own list (research, enrich,
draft, follow up, report) is mostly scheduling and bookkeeping.

**Taken literally, the posting's version is the wrong one for you.** "AI teammates that do real
sales work" suggests autonomous sending. Here that runs into three things the repo already decided:
suppression is a hard no (no override), the jurisdiction gate is an "are you sure", and received
mail is attacker-controlled and must never reach the drafting prompt (D20). An agent that sends on
its own would need all of that rebuilt as policy. An agent that **proposes** needs none of it,
because every proposal still goes through the existing routes and gates.

## 3. The design: the agent proposes, you approve, the CRM executes

```
 schedule (daily, 08:00)
   │
   ├─ 1. sync          POST /api/resend/sync           (existing, deterministic)
   ├─ 2. plan          rules over Account + Interaction  → Action rows, status = proposed
   ├─ 3. draft         /api/compose for actions that need text (OpenRouter, optional)
   └─ 4. notify        one digest email to you: "6 actions waiting"
                                │
                        you, at /actions:  approve · edit · reject   (batch approve allowed)
                                │
                        execute through the EXISTING routes
                        (resend/send, gmail/draft, accounts PATCH): every gate still applies
```

### 3.1 One new table: `Action`

The proposal queue, and the audit log of what the agent suggested and what you decided.

| column | notes |
| --- | --- |
| `id`, `accountId` (cascade) | |
| `type` | `send_email` · `follow_up` · `set_due` · `set_status` · `research` |
| `payload` | JSON string: `{subject, body}` / `{nextActionDue}` / `{status}` |
| `rationale` | one line, deterministic text from the rule: "Invited 2026-10-05, no reply in 50 days, follow-up 1 of 2" |
| `rule` | which rule produced it (`waitlist.followup.1`), so rules can be judged by acceptance rate |
| `status` | `proposed` · `approved` · `rejected` · `executed` · `failed` · `superseded` |
| `proposedBy` | `rules` · `llm` · `claude-session` |
| `createdAt`, `decidedAt`, `executedAt`, `result` | `result` holds the route's response or refusal |

Idempotency: at most one open (`proposed`) action per account. A new plan run supersedes the old
proposal, it doesn't stack a second one. An account with an inbound reply newer than the proposal
gets its proposal superseded, because the situation changed.

### 3.2 The rules, i.e. the actual "intelligence" in v1

Pure code in `lib/agent-rules.ts`, no LLM, unit-checkable by hand. Per kind:

| Kind / status | Condition | Proposed action |
| --- | --- | --- |
| customer · Emailed | last outbound ≥ 7d, no inbound since | `follow_up` #1 (short bump) |
| customer · Emailed | follow-up #1 ≥ 14d, no inbound | `follow_up` #2, the last one |
| customer · Emailed | follow-up #2 ≥ 21d, no inbound | `set_status` Dormant (closes the loop honestly) |
| customer · Replied | inbound newer than last outbound | nothing; it's already at the top of `/queue` for you |
| collaborator · Prospect | never contacted | `send_email` first touch, drafted from the brief and the contact's notes |
| collaborator · Contacted | same 7/14/21 ladder as customers | `follow_up` → Parked |
| any | `nextActionDue` null | `set_due` today + 3d (no contact should be invisible to the queue) |
| any | suppressed | **nothing, ever**. Filtered before rules run, same as the queue |

These thresholds are the ones you'd use by hand. Writing them down is the point: today they live
in your head, and your head hasn't looked in seven weeks.

### 3.3 Autonomy levels: what runs without you

| Level | Actions | Why |
| --- | --- | --- |
| **auto** | reply sync, `set_due` on a null due date | Reversible, no outbound effect |
| **approve** | every email, every status change | Outbound mail can't be unsent, and status drives the queue |
| **never** | delete, un-suppress, contact a suppressed address, act on text from a received body | Already decided: suppression has no override, and D20 |

Start everything except sync at **approve**. Move a rule to auto only after its acceptance rate in
`Action` has earned it (e.g. "you approved 20 of 20 Dormant transitions unedited").

### 3.4 Where the drafts come from

Two options, and you can use both:

- **In-app**: `/api/compose` already exists (OpenRouter, zod-validated). The planner calls it for
  actions that need text. Blocked on **E9** today: the contact's name and notes go to a third-party
  model with no disclosure. Fix E9 first (a disclosure line in the privacy notice plus a
  per-project "LLM drafting allowed" flag). Then set `OPENROUTER_API_KEY`. Cost is cents per run
  at this volume.
- **Claude session as the teammate**: expose the CRM to Claude Code as a small set of tools
  (`list_open_loops`, `get_account`, `propose_action`) over a local MCP server or plain `tsx`
  scripts. A scheduled Claude task does the drafting and writes proposals. It can **only propose**:
  no tool executes, so the approval gate holds however the session behaves. This also lets a
  session do the posting's "research each batch" step (look up a partner's site and fill notes),
  which the in-app path can't.

Either way, **received bodies never enter a prompt** (D20). The planner may see that a reply
exists and when it arrived. It never sees what the reply says.

### 3.5 Where it runs

The app only answers on localhost (`proxy.ts`), so the schedule has to run on this Mac:

- `scripts/agent-run.ts` (`npx tsx`, like the other `prisma/` scripts) does sync → plan → draft →
  digest. It calls the app's own routes over `http://localhost:3000` rather than Prisma directly, so
  every gate and `StatusEvent` write applies (and E8 isn't made worse).
- Triggered by a launchd job or a desktop scheduled task at 08:00. If the Mac is asleep it runs
  late, and that's fine.
- The digest is one email to you through Resend (from `inbox@mail.mangood.app`, not the outreach
  identity) containing **counts and names only**, no reply text, plus "open /actions on your Mac".
  Approving from the phone is out of scope because the app can't be reached from there.
  The `mangood-site` inbound-forward prompt in `docs/prompts/` covers seeing replies on the phone.

## 4. Build order

Each step is usable on its own. Stop after any of them if it's enough.

| # | Step | Size | Done when |
| --- | --- | --- | --- |
| 1 | **Send the 8 follow-ups and the 25 first touches by hand, now.** | an evening | `Interaction` outbound > 8. The rules in §3.2 are what you'd follow anyway. Doing this first also tells you whether the rules are right. |
| 2 | `Action` model + migration, `lib/agent-rules.ts`, `POST /api/agent/plan` | ½ day | Plan run on today's DB proposes ~27 actions with sensible rationales; second run proposes 0 new ones |
| 3 | `/actions` page: list, edit body, approve/reject, batch approve; execution through existing routes | 1 day | Approving a follow-up sends it via `resend/send`, writes the `Interaction`, updates the `Action` to `executed`; a suppressed contact's action fails with the route's 409 shown |
| 4 | `scripts/agent-run.ts` + launchd + digest email | ½ day | Digest arrives at 08:00 with the right count |
| 5 | Drafting: fix E9, then wire `/api/compose`, **or** the read-only Claude tool surface | ½–1 day | Proposals arrive with a body you'd send after light edits |
| 6 | Promote rules to auto by acceptance rate | ongoing | Only after ≥ 20 unedited approvals for that rule |

Steps 2–4 are about two days and contain no AI. They close the gap the data shows. Step 5 is where
"AI-native" comes in, and it's the smallest piece.

## 5. What this deliberately doesn't do

- **No autonomous sending.** Revisit only if approval itself becomes the bottleneck, i.e. you're
  approving 50+ unedited proposals a week. That's far from n=34.
- **No reply classification by LLM** ("interested / not now / OOO"). It would feed attacker-written
  text to a model. A reply already moves the contact to the top of the queue, and you read it there.
- **No enrichment pipeline or scoring.** Not worth it at 34 contacts. Research stays an on-demand
  Claude-session step (§3.4).
- **No Gmail-side automation for MichiKanji yet.** Its transport is Gmail drafts, so `send_email`
  for a Gmail project executes as "create draft" and you still press send in Gmail. That's
  consistent with D21.

## 6. Open questions for you

1. **Follow-up ladder**: are 7 / 14 / 21 days and two follow-ups right, or different per business?
2. **Partners first touch**: do the 17 Mangood and 8 MichiKanji partners still make sense to
   contact, or should some go straight to Parked before any rule runs?
3. **Drafting path**: in-app via OpenRouter (needs E9 fixed), the Claude-session route, or both?
4. **Digest address**: which personal address receives the 08:00 digest? (Not inferred from git
   config.)

---

## As built (2026-11-24, steps 2–4)

- **Types are `send_email`, `follow_up` and `set_status`.** `research` has no executor, so it was
  left out. `set_due` was dropped because `/queue` already treats a null due date as due, so the
  rule added nothing you could see. Nothing runs at the **auto** level yet. Reply sync is the only
  thing the daily run does on its own, and the "Check replies" button already did that.
- **Snooze** was added next to Reject. It sets the contact's due date 7 days out, which the plan
  respects, and retires the proposal with that reason. Reject is permanent for that step of the
  ladder.
- **First emails arrive blank.** Approval stays disabled until you've written a subject and body.
  Follow-ups arrive pre-filled with a short note, "Re: <last subject>", and the business's
  `fromName` as signature. For Resend they're threaded under the last email.
- **The first plan run on real data** proposed 20 actions: 8 first follow-ups to the waitlist,
  1 first invite to the waitlist signup who was never emailed, and 11 first emails to partners.
  7 contacts were skipped for having no email address. The live reply sync that day found **no
  replies** to the 2026-10-05 invites.
- **The launchd job is installed (2026-11-30)**, but not as §3.5 drafted it. macOS privacy
  protection stops anything launchd starts from reading `~/Documents`, so the job is a `curl` to
  `POST /api/agent/run` and **needs the dev server running at 08:00**. Otherwise the log says
  nothing ran. The digest addresses (`CRM_DIGEST_TO` / `CRM_DIGEST_FROM`) are still unset.
- **Not exercised end to end:** approving a Resend send or a Gmail draft from `/actions`.
  Both call the same routes as the composer, and testing them would have emailed a real person.

