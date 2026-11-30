# Daily agent run (launchd)

At 08:00 every day: pull replies in, propose next steps, and email you a digest if anything is
waiting. It never emails a contact. Approving happens at `http://localhost:3000/actions`. See
`docs/ROADMAP.md` D24.

## How it works, and its one requirement

macOS privacy protection (TCC) refuses anything launchd starts any access to `~/Documents`, where
this repo and its database live. A script run from the repo fails with `Operation not permitted`
(exit 126). So the job doesn't run a script from here:

- `agent-run.sh` is **copied** to `~/.local/bin/simple-crm-agent`, and launchd runs the copy.
- The copy only runs `curl -X POST http://localhost:3000/api/agent/run`. The dev server, which
  you start from a terminal or the desktop app and which can read `~/Documents`, does the run
  (`lib/agent-run.ts`).

**So the dev server has to be running at 08:00.** If it isn't, the log says "nothing ran today",
and you can press **Plan now** at `/actions` (or run `npm run agent`) once it's up. If the Mac is
asleep at 08:00, launchd runs the job when it wakes.

Granting Full Disk Access to `/bin/bash` or `node` would remove that requirement, but it would
let every script those binaries run read everything on the disk. Not recommended.

## Digest

Add both of these to `.env`, then restart `npm run dev`:

- `CRM_DIGEST_TO`: your own address.
- `CRM_DIGEST_FROM`: an address on a domain verified in Resend, e.g.
  `CRM inbox <inbox@your-verified-domain>`. Don't use a business's outreach address.

Without them the run still plans and logs. It just doesn't email you.

## Install (from the repo root)

```bash
mkdir -p ~/.local/bin && cp scripts/launchd/agent-run.sh ~/.local/bin/simple-crm-agent && chmod +x ~/.local/bin/simple-crm-agent
```

```bash
sed -e "s#__HOME__#$HOME#g" scripts/launchd/local.simple-crm-agent.plist > ~/Library/LaunchAgents/local.simple-crm-agent.plist
```

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.simple-crm-agent.plist
```

Re-run the `cp` line whenever `agent-run.sh` changes. launchd runs the copy, not the repo file.

## Check it

```bash
~/.local/bin/simple-crm-agent --dry-run
```

```bash
launchctl kickstart gui/$(id -u)/local.simple-crm-agent && sleep 30 && tail -20 ~/Library/Logs/simple-crm-agent.log
```

## Uninstall

Unload the job with `launchctl bootout gui/$(id -u)/local.simple-crm-agent`, then delete
`~/Library/LaunchAgents/local.simple-crm-agent.plist` and `~/.local/bin/simple-crm-agent`.
