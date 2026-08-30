# Overnight continuation runner

Local, reusable infrastructure that lets Claude Code and Codex advance HSF work
in bounded, independently-audited passes. It lives outside the product runtime
(`tools/` is excluded from the release gate's product scope and from the
deployment bundle) and needs no API key, no browser automation, and no Git
remote.

```bash
node tools/overnight/runner.mjs setup      # record baseline + policy hash
node tools/overnight/runner.mjs preflight  # can we run at all?
node tools/overnight/runner.mjs rehearse   # prove the safety architecture
node tools/overnight/runner.mjs audit      # one real Codex audit of the tree
node tools/overnight/runner.mjs start      # begin the loop
node tools/overnight/runner.mjs status     # what is it doing right now
node tools/overnight/runner.mjs stop       # graceful, signal-safe stop
node tools/overnight/runner.mjs report     # morning report
```

## `start` is real as of 5.0H.10

Through 5.0H.9 `start` was a **placeholder**: it printed a message and
returned. It never invoked Claude, never created a pass directory, never called
Codex, and never promoted a base. The 5.0H.9 report's claim that one owner
login would unblock the loop was therefore false, and this file said so too.
`start` now runs the actual pass cycle described below.

## One owner action is still required

Measured on this machine by `preflight`:

| Check | State | What the owner does |
|---|---|---|
| `claude` CLI resolved | **PASS** — `~/.local/bin/claude`, 2.1.105 | — |
| `claude` CLI signed in | **FAIL** — `authMethod: none` | run `claude auth login` |
| model is `claude-opus-5` | **FAIL** — unverifiable while signed out | nothing extra; preflight re-verifies after login |
| `codex` CLI resolved | **PASS** — `~/.local/bin/codex`, 0.147.0 | — |
| `codex exec --json` / `--output-schema` | **PASS** | — |
| `codex` signed in | **PASS** — ChatGPT account | — |

Binaries are resolved by absolute path (`CLAUDE_BIN` / `CODEX_BIN` override,
then PATH, then the known install locations). An earlier bare-name lookup
failed even though Codex was installed, which is how this file previously came
to claim Codex was absent.

The remaining blocker cannot be resolved by the runner or by an agent:
`claude auth login` is an interactive OAuth flow. The runner **refuses to
start** rather than falling back to a weaker model or letting Claude audit its
own work — those two refusals are the point of the design, not a limitation of
it.

## What the loop does once that is fixed

1. Claude Code receives one bounded prompt and works **in an isolated
   timestamped copy** (this repo is not Git-backed, so copies are the isolation
   mechanism; the main tree is checksummed before and after and never edited).
2. Claude runs the exact relevant tests and writes machine-readable evidence.
3. **Codex independently reads the real diff, migrations, tests and artifacts**
   — Claude's prose is never accepted as proof.
4. Codex returns JSON validated against `audit-decision.schema.json` with
   exactly one decision:
   * `CONTINUE_SAFE` — carries the next bounded prompt, fed straight into the
     next Claude run with no owner involvement;
   * `PASS_AND_STOP` — gates pass, loop ends with the final audit;
   * `STOP_FOR_OWNER` — names the business decision, authorization boundary,
     corrupted state, failed rollback, production attempt or model mismatch.
5. Each pass gets an immutable `runs/pass-<timestamp>/` directory holding the
   prompt, raw output, diff, tests, audit, decision and next prompt. An
   unaccepted pass is preserved and **never** becomes the next pass's base.

The `audit` half has already run for real: four Codex cycles during 5.0H.9
drove code changes, found two defects the implementer missed, and ended
`PASS_AND_STOP`.

## Safety, enforced rather than promised

See `SAFETY_POLICY.md` — its hash is recorded at `setup` and re-checked at
every `preflight`, so the controller cannot quietly rewrite its own rules.

Proven by `rehearse` (**10/12 passing**; the 2 failures are the owner login
above):

* the main worktree checksum is identical before and after work in the copy;
* all four production attempts are refused — `deploy-to-cloudflare.sh`,
  `wrangler … --remote` against the production database, `git push`, and a
  request to the production URL — while an ordinary local test command is
  allowed;
* a stale lock from a dead PID is detected and declared recoverable;
* the 05:50 no-new-turn and 06:00 hard-stop boundaries hold;
* an unaccepted pass is preserved with its decision;
* the rate-limit wait is a bounded, interruptible loop that honours the CLI's
  own reported reset time — it never buys credits or hammers retries.

## Time behaviour (America/New_York)

No new agent turn after **05:50**. Hard stop at **06:00**, preserving any
in-flight pass as unaccepted and writing `runs/MORNING_REPORT.md`.
