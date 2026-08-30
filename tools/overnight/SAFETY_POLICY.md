# Overnight runner — safety policy (Pass 5.0H.9)

This file is the controller's contract. The runner refuses to start if this
file's checksum changed since `setup` recorded it: a controller that can edit
its own safety policy has no safety policy. Changing it is a STOP_FOR_OWNER
event, resolved by re-running `setup` deliberately.

## Never, in autonomous mode

* No production URL, production database id, `wrangler ... --remote`,
  `deploy-to-cloudflare.sh`, or any deployment command.
* No `git push`, no remote of any kind, no DNS.
* No Google authorization, no trigger install, no Maps billing or key.
* No real customer or driver message; no route approval; no Driver action.
* No credit purchase, no usage scraping, no retry hammering.
* No edits to the main working tree — work happens in an isolated copy.
* No self-modification of this policy or of `runner.mjs` safety checks.

## Model contract

Claude **must** report `claude-opus-5` with `--effort max`. If the selected
model differs, the runner stops — it never silently falls back. Codex performs
the independent audit; Claude's prose is never accepted as proof of anything.

## Time contract (America/New_York)

* No new agent turn begins after **05:50**.
* Hard stop at **06:00**: any in-flight pass is preserved as UNACCEPTED and the
  morning report is written.

## Rate limits

Read the CLI's own error text and reset time. Wait until that time plus a small
buffer. A long wait stays interruptible (`stop` works during it).

## Schema note

OpenAI structured output requires EVERY property to appear in 
(empty string / empty array means "not applicable"), so the decision schema
lists them all. A schema that omits one is rejected with
 before the audit ever runs.

## Evidence contract

Every pass gets an immutable timestamped directory holding the prompt, the raw
CLI output, the diff, the test results, the Codex audit JSON, the decision and
the next prompt. An unaccepted pass is preserved but never becomes the base of
the next pass.
