"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Bot, Check, Clock, ExternalLink, X } from "lucide-react";
import type { ActionPayload, ActionRow } from "@/lib/types";
import { unresolvedPlaceholders } from "@/lib/outreach";
import { TopBar } from "@/components/crm/top-bar";
import { DevFeedback } from "@/components/dev/dev-feedback";
import { checkReplies } from "@/components/crm/check-replies";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// /actions — the agent's proposals, waiting for a decision (docs/ROADMAP.md D24).
//
// The agent (lib/agent-plan.ts) only ever writes proposals. Everything that leaves the CRM
// leaves from here, after a click, through the SAME routes the rest of the app uses:
// POST /api/resend/send, POST /api/gmail/draft, PATCH /api/accounts/[id]. That is the whole
// safety argument — suppression, the jurisdiction acknowledgement, the footer and the
// idempotency key all live in those routes, so an agent-proposed email gets every one of
// them without this file re-implementing any.
//
// Each approval is recorded before the email goes: PATCH approved (with your edits) → call
// the route → PATCH executed / failed with its answer. Like /queue this page owns its own
// fetch and reloads after every change rather than splicing.

const TYPE_LABEL: Record<string, string> = {
  send_email: "First email",
  follow_up: "Follow-up",
  set_status: "Status change",
};

type Outcome =
  | { ok: true; result?: string }
  | { ok: false; error: string };

type Footer = { footer: string | null; problem: string | null } | null;

const SNOOZE_DAYS = 7;

export function ActionsView() {
  const [open, setOpen] = useState<ActionRow[]>([]);
  const [recent, setRecent] = useState<ActionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  // Operator edits, keyed by action id. Unset means "the proposal as written".
  const [edits, setEdits] = useState<Record<string, ActionPayload>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [footer, setFooter] = useState<Footer>(null);

  const load = useCallback(() => {
    fetch("/api/actions")
      .then(async (r) => {
        if (!r.ok) throw new Error(`Couldn't load actions (${r.status}).`);
        return (await r.json()) as { open: ActionRow[]; recent: ActionRow[] };
      })
      .then((data) => {
        setOpen(data.open);
        setRecent(data.recent);
        setError(null);
      })
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : "Couldn't load actions.")
      )
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The footer every outbound message gets, so the preview shows what will actually arrive.
  useEffect(() => {
    fetch("/api/outreach/footer")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setFooter(d))
      .catch(() => {});
  }, []);

  const payloadOf = (a: ActionRow): ActionPayload => edits[a.id] ?? a.payload;

  function edit(a: ActionRow, patch: ActionPayload) {
    setEdits((e) => ({ ...e, [a.id]: { ...payloadOf(a), ...patch } }));
  }

  function setBusyFor(id: string, on: boolean) {
    setBusy((b) => {
      const next = new Set(b);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function planNow() {
    setPlanning(true);
    // Replies first: a reply changes what should be proposed (and supersedes a follow-up).
    await checkReplies();
    try {
      const res = await fetch("/api/agent/plan", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? `Plan failed (${res.status}).`);
      } else {
        toast.success(
          `${data.created} new proposal${data.created === 1 ? "" : "s"}` +
            (data.superseded ? `, ${data.superseded} no longer apply` : "") +
            "."
        );
        if (data.noEmail?.length) {
          toast.info(
            `No email address on file for ${data.noEmail.length} contact${
              data.noEmail.length === 1 ? "" : "s"
            }: ${data.noEmail.join(", ")}.`,
            { duration: 12000 }
          );
        }
      }
    } catch {
      toast.error("Couldn't reach the server.");
    } finally {
      setPlanning(false);
      load();
    }
  }

  async function patchAction(id: string, body: Record<string, unknown>) {
    const res = await fetch(`/api/actions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? `Couldn't update the action (${res.status}).`);
    }
  }

  // Validation that must hold before anything is recorded as approved.
  function problemWith(a: ActionRow, p: ActionPayload): string | null {
    if (a.type === "set_status") return p.status ? null : "No status to set.";
    if (!a.account.email) return `${a.account.name} has no email address.`;
    if (!p.subject?.trim()) return "Write a subject first.";
    if (!p.body?.trim()) return "Write the message first.";
    const left = unresolvedPlaceholders(`${p.subject}\n${p.body}`);
    if (left.length) return `Unfilled placeholder: ${left.join(", ")}.`;
    return null;
  }

  // Calls the real route for this action. Never records anything itself.
  async function execute(a: ActionRow, p: ActionPayload): Promise<Outcome> {
    if (a.type === "set_status") {
      const res = await fetch(`/api/accounts/${a.account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: p.status }),
      });
      return res.ok
        ? { ok: true, result: `Status set to ${p.status}.` }
        : { ok: false, error: `The contact update failed (${res.status}).` };
    }

    if (a.project.sendVia === "resend") {
      const post = async (acknowledgeJurisdiction: boolean) => {
        const res = await fetch("/api/resend/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sends: [
              {
                accountId: a.account.id,
                subject: p.subject,
                body: p.body,
                ...(p.inReplyTo && { inReplyTo: p.inReplyTo }),
                acknowledgeJurisdiction,
              },
            ],
          }),
        });
        // res.ok before res.json(): request-level failures (no key, no sender identity)
        // are non-2xx, and an unhandled one is an HTML page.
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          return { ok: false as const, error: (data.error as string) ?? `HTTP ${res.status}` };
        }
        const { results } = await res.json();
        return results[0] as
          | { ok: true; warning?: string }
          | { ok: false; error: string; requiresAcknowledgement?: true };
      };
      let r = await post(false);
      if (!r.ok && "requiresAcknowledgement" in r && r.requiresAcknowledgement) {
        if (!window.confirm(`${r.error}\n\nSend to ${a.account.name} anyway?`)) {
          return { ok: false, error: "Not sent: the jurisdiction check was declined." };
        }
        r = await post(true);
      }
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, result: r.warning ?? "Sent through Resend." };
    }

    // Gmail business: a draft in the signed-in mailbox, sent by hand from Gmail.
    const post = async (acknowledgeJurisdiction: boolean) =>
      fetch("/api/gmail/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: a.account.id,
          to: a.account.email,
          subject: p.subject,
          body: p.body,
          acknowledgeJurisdiction,
        }),
      });
    let res = await post(false);
    let data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.requiresAcknowledgement) {
      if (!window.confirm(`${data.error}\n\nCreate the draft anyway?`)) {
        return { ok: false, error: "No draft: the jurisdiction check was declined." };
      }
      res = await post(true);
      data = await res.json().catch(() => ({}));
    }
    if (!res.ok) return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    return { ok: true, result: data.draftLink ?? "Draft created." };
  }

  // Approve → execute → record. Returns whether it went through.
  async function approve(a: ActionRow): Promise<boolean> {
    const p = payloadOf(a);
    const problem = problemWith(a, p);
    if (problem) {
      toast.error(`${a.account.name}: ${problem}`);
      return false;
    }
    setBusyFor(a.id, true);
    try {
      await patchAction(a.id, { status: "approved", payload: p });
      const outcome = await execute(a, p);
      await patchAction(a.id, {
        status: outcome.ok ? "executed" : "failed",
        result: outcome.ok ? outcome.result ?? null : outcome.error,
      });
      if (outcome.ok) {
        if (a.type !== "set_status" && a.project.sendVia !== "resend" && outcome.result?.startsWith("http")) {
          toast.success(`Draft for ${a.account.name} is in Gmail.`, {
            action: { label: "Open", onClick: () => window.open(outcome.result, "_blank") },
          });
        } else {
          toast.success(`${a.account.name}: ${outcome.result}`);
        }
      } else {
        toast.error(`${a.account.name}: ${outcome.error}`, { duration: 12000 });
      }
      return outcome.ok;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong.");
      return false;
    } finally {
      setBusyFor(a.id, false);
    }
  }

  async function approveOne(a: ActionRow) {
    if (a.type !== "set_status" && a.project.sendVia === "resend") {
      const p = payloadOf(a);
      if (
        !window.confirm(
          `Send "${p.subject}" to ${a.account.name} <${a.account.email}> now?\n\nThis can't be undone.`
        )
      ) {
        return;
      }
    }
    await approve(a);
    load();
  }

  async function approveSelected() {
    const items = open.filter((a) => selected.has(a.id) && a.status === "proposed");
    if (items.length === 0) return;
    const sends = items.filter((a) => a.type !== "set_status" && a.project.sendVia === "resend").length;
    const drafts = items.filter((a) => a.type !== "set_status" && a.project.sendVia !== "resend").length;
    const statuses = items.length - sends - drafts;
    const what = [
      sends && `send ${sends} email${sends === 1 ? "" : "s"} now`,
      drafts && `create ${drafts} Gmail draft${drafts === 1 ? "" : "s"}`,
      statuses && `apply ${statuses} status change${statuses === 1 ? "" : "s"}`,
    ]
      .filter(Boolean)
      .join(", ");
    if (!window.confirm(`This will ${what}.${sends ? "\n\nSent emails can't be undone." : ""}`)) return;
    let done = 0;
    for (const a of items) if (await approve(a)) done++;
    setSelected(new Set());
    toast.info(`${done} of ${items.length} done.`);
    load();
  }

  async function reject(a: ActionRow) {
    setBusyFor(a.id, true);
    try {
      await patchAction(a.id, { status: "rejected" });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't reject it.");
    } finally {
      setBusyFor(a.id, false);
      load();
    }
  }

  // Not now, ask again later: push the contact's due date out, which is the one signal every
  // part of the app (queue, plan) already respects, and retire this proposal.
  async function snooze(a: ActionRow) {
    setBusyFor(a.id, true);
    const until = new Date(Date.now() + SNOOZE_DAYS * 86_400_000);
    try {
      const res = await fetch(`/api/accounts/${a.account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nextActionDue: until.toISOString() }),
      });
      if (!res.ok) throw new Error(`Couldn't snooze (${res.status}).`);
      await patchAction(a.id, {
        status: "superseded",
        result: `Snoozed until ${until.toISOString().slice(0, 10)}.`,
      });
      toast.success(`${a.account.name}: snoozed ${SNOOZE_DAYS} days.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't snooze it.");
    } finally {
      setBusyFor(a.id, false);
      load();
    }
  }

  // An approved action that never got an outcome: the tab closed mid-send. Whether the email
  // left is unknown from here, so the operator settles it after checking the conversation.
  async function markFailed(a: ActionRow) {
    try {
      await patchAction(a.id, {
        status: "failed",
        result: "Interrupted before an outcome was recorded; marked failed by hand.",
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't update it.");
    }
    load();
  }

  const proposed = open.filter((a) => a.status === "proposed");
  const interrupted = open.filter((a) => a.status === "approved");
  const byProject = groupBy(proposed, (a) => a.project.name);

  return (
    <div className="flex h-full flex-col">
      <DevFeedback name="Crm.TopBar">
        <TopBar />
      </DevFeedback>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <DevFeedback name="Actions.List">
          <div className="mx-auto max-w-3xl px-6 py-8">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h1 className="text-xl font-semibold">Actions</h1>
                <p className="mt-1 text-sm text-muted-foreground">
                  What the agent proposes doing next. Nothing is sent until you approve
                  it here.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={planNow} disabled={planning}>
                <Bot className={cn("h-3.5 w-3.5", planning && "animate-pulse")} />
                {planning ? "Planning…" : "Plan now"}
              </Button>
            </div>

            {loading && <p className="text-sm text-muted-foreground">Loading…</p>}

            {error && (
              <div className="space-y-3 text-sm text-muted-foreground">
                <p>{error}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setLoading(true);
                    load();
                  }}
                >
                  Try again
                </Button>
              </div>
            )}

            {!loading && !error && interrupted.length > 0 && (
              <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
                <p className="font-medium">Approved but never finished</p>
                <p className="mt-1 text-muted-foreground">
                  These were approved and then interrupted, so whether they went out is
                  unknown. Check the contact&apos;s conversation before doing anything else.
                </p>
                <ul className="mt-3 space-y-2">
                  {interrupted.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3">
                      <ContactLink a={a} />
                      <Button size="sm" variant="outline" onClick={() => markFailed(a)}>
                        Mark as not done
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!loading && !error && proposed.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Nothing waiting. Press Plan now to check every open loop, or let the daily
                run do it.
              </p>
            )}

            {!loading && !error && proposed.length > 0 && (
              <div className="mb-4 flex items-center justify-between gap-3 text-sm">
                <label className="flex items-center gap-2 text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={selected.size > 0 && selected.size === proposed.length}
                    onChange={(e) =>
                      setSelected(e.target.checked ? new Set(proposed.map((a) => a.id)) : new Set())
                    }
                  />
                  {proposed.length} waiting
                </label>
                <Button size="sm" onClick={approveSelected} disabled={selected.size === 0 || busy.size > 0}>
                  <Check className="h-3.5 w-3.5" />
                  Approve {selected.size || ""} selected
                </Button>
              </div>
            )}

            {[...byProject].map(([project, items]) => (
              <section key={project} className="mb-8">
                <h2 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {project}
                </h2>
                <div className="space-y-3">
                  {items.map((a) => {
                    const p = payloadOf(a);
                    const isEmail = a.type !== "set_status";
                    const viaResend = a.project.sendVia === "resend";
                    const isBusy = busy.has(a.id);
                    return (
                      <div key={a.id} className="rounded-lg border p-4">
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={selected.has(a.id)}
                            onChange={(e) =>
                              setSelected((s) => {
                                const next = new Set(s);
                                if (e.target.checked) next.add(a.id);
                                else next.delete(a.id);
                                return next;
                              })
                            }
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <ContactLink a={a} />
                              <Badge variant="secondary">{TYPE_LABEL[a.type] ?? a.type}</Badge>
                              <span className="text-xs text-muted-foreground">
                                {a.account.status}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">{a.rationale}</p>

                            {isEmail ? (
                              <div className="mt-3 space-y-2">
                                <p className="text-[11px] text-muted-foreground">
                                  To {a.account.email ?? "(no address)"} ·{" "}
                                  {viaResend
                                    ? "sends through Resend when approved"
                                    : "creates a Gmail draft when approved; you send it from Gmail"}
                                </p>
                                <Input
                                  value={p.subject ?? ""}
                                  placeholder="Subject"
                                  onChange={(e) => edit(a, { subject: e.target.value })}
                                />
                                <Textarea
                                  value={p.body ?? ""}
                                  placeholder={
                                    a.type === "send_email"
                                      ? "First email to this contact. Write it here; the project's brief is beside the composer on the contact page."
                                      : "Message"
                                  }
                                  rows={a.type === "send_email" ? 6 : 5}
                                  onChange={(e) => edit(a, { body: e.target.value })}
                                />
                                {footer?.footer && (
                                  <pre className="rounded-md bg-muted px-3 py-2 text-[11px] whitespace-pre-wrap text-muted-foreground">
                                    {footer.footer}
                                  </pre>
                                )}
                                {footer?.problem && (
                                  <p className="text-[11px] text-red-600">{footer.problem}</p>
                                )}
                              </div>
                            ) : (
                              <p className="mt-3 text-sm">
                                {a.account.status} → <span className="font-medium">{p.status}</span>
                              </p>
                            )}

                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <Button
                                size="sm"
                                onClick={() => approveOne(a)}
                                disabled={isBusy || !!problemWith(a, p)}
                                title={problemWith(a, p) ?? undefined}
                              >
                                <Check className="h-3.5 w-3.5" />
                                {!isEmail ? "Apply" : viaResend ? "Send" : "Create draft"}
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => snooze(a)} disabled={isBusy}>
                                <Clock className="h-3.5 w-3.5" />
                                Snooze {SNOOZE_DAYS}d
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => reject(a)} disabled={isBusy}>
                                <X className="h-3.5 w-3.5" />
                                Reject
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}

            {!loading && recent.length > 0 && (
              <section className="mt-10">
                <h2 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Decided in the last two weeks
                </h2>
                <div className="divide-y rounded-lg border text-sm">
                  {recent.map((a) => (
                    <div key={a.id} className="flex items-start justify-between gap-4 px-4 py-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate">{a.account.name}</span>
                          <span className="text-xs text-muted-foreground">
                            {TYPE_LABEL[a.type] ?? a.type}
                          </span>
                        </div>
                        {a.result && (
                          <div className="mt-0.5 truncate text-xs text-muted-foreground">
                            {a.result.startsWith("http") ? (
                              <a href={a.result} target="_blank" rel="noreferrer" className="underline">
                                Open draft
                              </a>
                            ) : (
                              a.result
                            )}
                          </div>
                        )}
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-xs",
                          a.status === "executed" && "text-green-700",
                          a.status === "failed" && "text-red-600",
                          a.status === "rejected" && "text-muted-foreground"
                        )}
                      >
                        {a.status}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </DevFeedback>
      </div>
    </div>
  );
}

function ContactLink({ a }: { a: ActionRow }) {
  return (
    <Link
      href={`/?project=${a.account.projectId}&account=${a.account.id}`}
      className="inline-flex items-center gap-1 text-sm font-medium hover:underline"
    >
      {a.account.name}
      <ExternalLink className="h-3 w-3 text-muted-foreground" />
    </Link>
  );
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    m.set(k, [...(m.get(k) ?? []), it]);
  }
  return m;
}
