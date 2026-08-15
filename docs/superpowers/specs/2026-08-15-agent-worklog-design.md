# A shared work-log for parallel agents — design

Written 2026-08-15. The problem it solves is narrow and was observed, not
imagined: **an agent acts on a stale picture of what the other agents have
already done.**

## Why

The owner runs several agents at once, each in its own chat, deliberately —
parallel work, and each context stays clean. On 2026-08-15 that produced three
sessions working on the mobile transition with no idea of each other:

- One agent proved Spike 1 and **deleted** the throwaway app afterwards. The
  agent that picked up Spike 2 planned around extending that app, because
  nothing told it the app was gone.
- A third agent researched mobile auth start to finish. The Spike 2 agent found
  out it existed only by listing a directory at the very end, by accident.
- All five documents from that day's work sat uncommitted in one checkout, so
  no other agent — and no isolated worktree — could see any of them.

None of this was a merge conflict or a clobbered file. It was blindness.

## What it is

One append-only text file per project, read automatically by every new agent
and written by hand at three moments. That is the whole system.

## The two layers, and why they stay apart

This is the distinction the 2026-08-15 sessions collapsed, and getting neither
right as a result.

| | Live status | Durable knowledge |
|---|---|---|
| **What** | who is doing what, right now | findings, decisions, plans |
| **Where** | `~/.claude/worklog/<project>.md` | `docs/superpowers/{specs,plans,reports}/` |
| **In git?** | **No** | Yes, committed |
| **Lifetime** | days; disposable | permanent |
| **If lost** | you lose status | you lose the work |

The live layer is **deliberately outside git**. Several agents appending to a
tracked file from separate worktrees would generate merge conflicts
continuously, and a worktree cannot see another worktree's untracked files
anyway — which is precisely how the Spike 2 agent started blind. Keeping the
log out of git is what lets every agent, in every worktree, read and write one
shared file with no coordination at all.

The link between the layers is the `DONE` line, which carries the path of the
durable document the work produced. That is the only place the two layers
touch, and it is what stops them drifting apart.

## The file

```
~/.claude/worklog/<project>.md
```

`<project>` is the basename of the **main repository**, for this repo
`~/.claude/worklog/text-to-speech.md`. One file per project, shared by every
worktree of it. Created on first write; absent until then, which the hook
treats as "nothing to say".

**Resolve it from the common git directory, never from the working tree root:**

```bash
basename "$(dirname "$(git rev-parse --git-common-dir)")"
```

In a linked worktree `git rev-parse --show-toplevel` returns the *worktree's*
path, so the obvious rule would have written
`~/.claude/worklog/spike-2-async-storage.md` — a private log per worktree,
which is the exact blindness this design exists to remove.
`--git-common-dir` always points at the main repository's `.git`, so every
worktree resolves to the same file.

Note it is **not** under `~/.claude/projects/`. That directory is the harness's
own per-project state; the work-log is the owner's, and keeping it separate
means it is not entangled with anything the harness manages.

## The format

One event per line, four fields, separated by **two or more** spaces — extra
padding to keep columns aligned is fine, and readers must tolerate it:

```
<timestamp>  <VERB>  <slug>  <text>
```

```
2026-08-15 21:30  START  spike-2-async-storage  AsyncStorage for position + speed  (wt: spike-2-async-storage)
2026-08-15 21:52  NOTE   spike-1-background-audio  deleted spikes/audio-spike/ — spike passed, app thrown away
2026-08-15 22:10  DONE   spike-2-async-storage  → docs/superpowers/plans/2026-08-15-spike-2-async-storage.md
```

- **`<timestamp>`** — `YYYY-MM-DD HH:MM`, local time. Every entry carries one;
  the staleness rule below depends on it.
- **`<slug>`** — kebab-case name for the piece of work. **This is the join
  key**: a `DONE` matches its `START` by slug, never by session identity, so
  the pairing survives an agent being restarted, resumed, or continued in a
  different chat. Reuse the branch or worktree name when there is one.
- **`<text>`** — one line, for a human skimming. For `START`, what the work is,
  plus `(wt: <name>)` when it happens in a worktree, since *where* is the fact
  that prevents collisions.

**Nothing is ever edited or deleted.** Append-only is what makes concurrent
writes from four agents safe without locking: each write is a single short
`>>` append, which the OS handles atomically.

### The three verbs

- **`START`** — beginning substantive work. Not for answering a question or
  reading code; for work another agent would be wrong to duplicate.
- **`NOTE`** — something happened mid-flight that another agent would be wrong
  to assume *hadn't*. Deleting a shared directory, changing shared state,
  abandoning an approach. This verb exists because of a specific failure: the
  deletion of the spike app was neither a start nor a finish, and it was the
  single most load-bearing fact nobody had.
- **`DONE`** — finished. **Always ends in `→ <path>`**, the durable document
  the work produced. If it produced none, `→ (none)` — deliberately a little
  embarrassing to write, so that work which vanished without a trace is
  visible as such rather than silent.

## The read side: a `SessionStart` hook

Every new agent is handed the recent log automatically. This half must never
be skipped, because a blind agent *is* the failure being fixed — relying on an
agent to remember to look would fail exactly when it matters, in a hurry, at
the start of a task.

The hook:

1. Resolves the project file from the session's repository root.
2. Prints nothing at all if that file does not exist — silent on projects that
   do not use this.
3. Otherwise prints entries from the **last 72 hours**, oldest first, capped at
   **40 lines** (keeping the most recent) so it can never flood a context.
4. Marks any `START` with no matching `DONE`, whose timestamp is **more than 12
   hours old**, as `STALE`.

### The staleness rule

A `START` older than 12 hours with no matching `DONE` is presumed abandoned and
rendered `STALE`, not as work in flight.

This replaces a `Stop` hook, which was considered and rejected: a `Stop` hook
can record that a session *ended* but not what it *accomplished*, so it would
emit `→ (none)` noise on every closed chat while adding a second piece of
machinery.

The cost is honest and accepted: for up to 12 hours, an abandoned `START` reads
as live work, and another agent may hold off on something it could have taken.
Twelve hours is chosen to sit above a long working session and below a
disrupted one.

## The write side: convention, in `CLAUDE.md`

`CLAUDE.md` gains a short section stating when to write and the exact command
to append, so the format does not drift between agents:

```bash
printf '%s  START  %s  %s\n' "$(date '+%Y-%m-%d %H:%M')" "<slug>" "<text>" \
  >> ~/.claude/worklog/text-to-speech.md
```

No helper script. The exact line is copyable, and one fewer moving part is
worth more than the small robustness a wrapper would add. If drift shows up in
practice, add the wrapper then.

## What this deliberately does not do

- **No agent-to-agent messaging.** The harness offers it, and it was rejected
  on purpose: a message written into a peer's session costs that agent tokens
  and derails whatever it was mid-thought on. The owner runs parallel chats
  specifically to keep contexts clean, and broadcasting queries would spend
  exactly what that buys.
- **No locking or file claiming.** No agent is ever blocked. The log informs;
  it never gates.
- **No enforcement that anyone writes.** A silent agent leaves the log
  incomplete but never *wrong* — and a silent agent is what exists today, so
  the floor is no lower than the status quo.
- **No handoff protocol, and no commit enforcement.** Both were live options
  and both were cut: only "redoing or undoing each other's work" was a real
  observed pain.

## How this would have changed 2026-08-15

The Spike 2 agent's session would have opened with:

```
2026-08-15 09:12  START  mobile-auth  research: how does the Expo app sign in to Cloud Run?
2026-08-15 14:30  START  spike-1-background-audio  expo-audio background + lock screen, real device
2026-08-15 21:52  NOTE   spike-1-background-audio  deleted spikes/audio-spike/ — spike passed, app thrown away
2026-08-15 21:55  DONE   spike-1-background-audio  → docs/superpowers/plans/2026-08-15-spike-1-background-audio.md
```

It would have known the app was gone before planning around it, and known the
auth research existed before finishing without it.

## Success criteria

1. A new agent in this project starts with the recent log already in context,
   without asking.
2. A `START` older than 12 hours without a `DONE` shows as `STALE`.
3. Four agents appending at once produce four intact lines — no interleaving,
   no loss.
4. An agent in an isolated worktree reads and writes the same file as one in
   the main checkout.
5. A project with no work-log file sees no injected output whatsoever.
