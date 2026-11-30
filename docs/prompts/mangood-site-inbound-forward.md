# Prompt: forward Resend inbound mail to my personal inbox (run in `~/Documents/mangood-site`)

Paste everything below the line into a Claude Code session opened in `~/Documents/mangood-site`.

---

I want a webhook in this repo that tells me when someone emails Mangood. When Resend receives a
message for `mail.mangood.app`, forward it to my personal inbox so it shows up on my phone.
This site already runs on Vercel at mangood.app, so the webhook should live here.

## Why it goes in this repo

My CRM (`~/Documents/simple-crm`, a separate repo) sends Mangood outreach through the Resend API
as `Ari <ari@mail.mangood.app>`. It reads replies by **polling**: when I press "Check replies",
it pages through `GET /emails/receiving` and imports the replies into a timeline. That app only
runs on localhost (its `proxy.ts` returns 403 to any other host), so it can't take a webhook,
and when I'm away from my Mac I can't see replies at all. Resend Receiving is set up on the
subdomain `mail.mangood.app` (MX → `inbound-smtp.eu-west-1.amazonaws.com`) and accepts mail for
any address there. The apex `mangood.app` has no MX record.

**The webhook must not change anything the CRM depends on.** Resend keeps received mail
listable whether or not a webhook exists, so the CRM's polling keeps working as long as this
code only reads and forwards. Don't delete, archive or modify received emails through the API.

## What to build

1. **`pnpm add resend`.** The CRM uses `resend@^6.32.0`, which has
   `resend.webhooks.verify()` and `resend.emails.receiving.forward()`. Use the same major version.
   This machine is low on disk (about 4–5 GB free), so don't do anything that writes large files
   beyond the install.

2. **`src/app/api/webhooks/resend/route.ts`**, a `POST` route handler on the default Node.js
   runtime (not edge). Before writing it, read `AGENTS.md` and the route-handler guide in
   `node_modules/next/dist/docs/`, because this is Next 16. Notes:
   - Don't put it at `/api/events`. `next.config.ts` rewrites that path to DataFast.
   - `src/proxy.ts` already skips `/api` (matcher `/((?!api|…).*)`). Leave it that way.
   - **Verify the signature against the raw body.** Read the body with `await request.text()`,
     never `request.json()`. Then call `resend.webhooks.verify({ payload, headers: { id,
     timestamp, signature }, webhookSecret })` using Resend's `svix-id`, `svix-timestamp` and
     `svix-signature` headers. It throws on a bad signature: return 400 and don't log the body.
   - Return 200 and do nothing unless `type === "email.received"`.
   - **Domain filter:** forward only when `data.to` or `data.received_for` contains an address
     whose domain is in `FORWARD_DOMAINS` (comma-separated, default `mail.mangood.app`).
     Webhooks are account-wide, and this Resend team may receive mail for other businesses.
   - **Loop guard:** skip, with a 200, when the sender is the `FORWARD_TO` address or has a
     domain in `FORWARD_DOMAINS`. Otherwise a vacation auto-reply to a forward would get
     forwarded again, forever.
   - **Forward** with `resend.emails.receiving.forward({ emailId: data.email_id, to: FORWARD_TO,
     from: FORWARD_FROM })` in the default passthrough mode. It fetches the full message and
     re-sends it with its text, HTML and attachments, so the email reads normally on my phone.
     The webhook payload itself has metadata only, never the body.
   - **Idempotency:** Resend retries webhooks (at least once), so pass
     ``{ idempotencyKey: `forward/${data.email_id}` }`` as request options. A retry within
     24h then can't send me two copies.
   - **Status codes:** if Resend returns a transient error (rate limit or 5xx), respond 500 so
     the webhook is retried; the idempotency key keeps that safe. If it returns an
     auth/permission error, log it clearly and respond 500. Everything that was filtered out
     on purpose gets a 200.
   - The SDK returns `{ data, error }` and doesn't throw on HTTP errors. Branch on `error`.
     Resend reports a bad key as `validation_error` with status **401**, not
     `invalid_api_key`, so treat any 401/403 as an auth failure whatever its name.
   - Create `new Resend(key)` inside the handler, not at module scope. The constructor throws
     when the key is missing, and that would break the build.

3. **Environment variables.** Add these with `vercel env add <NAME> production`; the project is
   already linked through `.vercel/project.json`. Never write the values into the repo.
   `.env.local` is gitignored, but keep secrets out of it unless I say otherwise.
   - `RESEND_API_KEY`: needs **Full access**. Reading received mail (which `forward()` does
     first) is refused for Sending-access keys with `restricted_api_key`. **Ask me** whether to
     reuse the CRM's key or create a separate one named for this site. I'd lean toward a
     separate one so I can revoke either without breaking the other.
   - `RESEND_WEBHOOK_SECRET`: the `whsec_…` signing secret from step 4.
   - `FORWARD_TO`: my personal address. **Ask me for it.** Don't guess it from git config or
     anywhere else.
   - `FORWARD_FROM`: e.g. `Mangood inbox <inbox@mail.mangood.app>`. It has to be on the
     verified sending domain `mail.mangood.app`. Don't use `ari@`; that's the outreach
     identity.
   - `FORWARD_DOMAINS`: `mail.mangood.app`.

4. **Register the webhook with Resend.** Ask me before you do this, because it changes live
   account configuration. Use either the dashboard (Webhooks → Add endpoint, event
   `email.received` only) or `resend.webhooks.create(...)`. The endpoint must be the
   **production canonical host**. First run `curl -sI https://mangood.app/` and
   `curl -sI https://www.mangood.app/`: if one redirects to the other, use the target, because
   webhook senders don't follow redirects on POST. Don't use a preview deployment URL either.
   Vercel Deployment Protection returns 401 to Resend.

## Decided already, don't re-open

- **Passthrough forward, not a summary.** I want to read the message on my phone, because I
  can't reach the CRM from it.
- **No `reply_to` set to the original sender.** If I hit Reply in my personal inbox, the
  message would come from my personal address, the contact would see that address, and the
  reply would never reach the CRM's timeline. Replies go from the CRM so they're sent as
  `ari@mail.mangood.app` and stay on record. If I reply to a forward by mistake, the mail
  lands on `inbox@mail.mangood.app`, the loop guard skips it, and the CRM reports it as an
  unmatched sender. That's acceptable.
- **Nothing is stored here.** No database and no log of message bodies. The CRM is the record.
- Received mail is written by strangers. Don't feed it into an LLM, a template or anything
  else that executes or renders it server-side. Passing it to `forward()` is the only use.

## Known costs, so they aren't mistaken for bugs

- **Quota:** Resend's free plan counts received mail toward its 100 emails/day, so every
  forwarded message costs 2 (one received, one sent).
- **Reputation:** `mail.mangood.app` is a catch-all, so any spam it receives gets re-sent from
  the domain I use for outreach. At current volume that's fine. If spam starts arriving, the
  fix is a stricter filter, such as forwarding only mail sent to `ari@` or mail with an
  `In-Reply-To` header. Don't add that now.

## Verify before calling it done

1. `pnpm lint` and `pnpm build` pass.
2. Locally, a `POST` with a junk body and fake `svix-*` headers returns 400.
3. After deploying to production, the Resend dashboard's webhook log shows a 2xx for a real
   delivery. I'll send a test email from another account to `test@mail.mangood.app` and
   confirm it arrives in my personal inbox. Check `vercel logs` for errors while I do.
4. Replay the same event from the Resend dashboard. A second copy must **not** arrive
   (idempotency).
5. Tell me what you couldn't verify. Don't report it as passing.

Commit on a branch, not `main`, and don't push or deploy to production until I've seen the
diff.
