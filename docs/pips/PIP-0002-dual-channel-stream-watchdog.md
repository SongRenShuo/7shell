# PIP-0002: Dual-channel stream watchdog

- **Status:** Accepted
- **Date:** 2026-12-01
- **Affects:** `sevenshell-ssh` (new `watchdog` module, `session.rs`, `budget.rs`), `sevenshell-container` (`remote.rs`), `sevenshell-core` (`tail.rs`), `docs/security-model.md`, `docs/architecture.md`

## Summary

A long-lived follow (engine events, `logs --follow`, `tail -F`) runs a command on somebody's server
for hours. EOF+Close channel discipline frees the session slot on every stop path but does not end
the far-side *process* when the client vanishes; OpenSSH tears down the channel and closes the
pipes, yet a command that never reads its input and never writes again (`docker events` on a quiet
engine) survives, reparented to PID 1, until the engine restarts. This accepted design gives every
such follow **two exec channels on the same SSH connection**: A (data) runs the inner command under
a gated, random-token-marked constant and a sentinel B holds open purely to deliver a death signal.
When B's stdin ends — polite close, client SIGKILL, TCP RST, or sshd's own death — it kills exactly
the PID A reported. A's starting-line gate closes the last window before B learns the PID. Two budget
slots are acquired atomically per follow. The kill is PID-scoped; no remote tempfile, no kill by
name, no process group, no caller text interpolated into shell text.

**History note (not written before the fact).** The reasoning was captured in the feasibility spike
dated 2026-11-29 (`docs/开发计划/assets/watchdog-spike/SPIKE-REPORT.md`), when the design was
approved and implemented; this PIP was written when the change reached the main line at merge
`fd1ec1a0` (2026-12-01). The status is `Accepted` because the decision is settled and the code is
merged — not because this document preceded the work. `PIP-0001` was written before its change as
the README prescribes; this one records a decision already made and is deliberately honest about
it.

## Background

- **The observed defect (D-4).** On the real host (root, OpenSSH 8.9p1 on Ubuntu 22.04), terminal
  lane operators found two `docker events` processes with PPID 1 (PID `4073534` started 12:02,
  `4112493` started 13:16); a main-control recheck found a third (`4123435`, 13:40) — **one orphan
  per host lifecycle, 2 → 3 in two hours** (`docs/开发计划/20261128-2310-linux桌面收口与优化-开发计划.md`
  §6.4.6). Root cause is the `3dce0a69` shape: `Channel::into_stream` consumes the `Channel` and
  drops the write half, so `TunnelStream` cannot send Close; a long-lived stream relied on russh's
  best-effort drop, and the remote side does not perform it for a still-running counterpart.
- **The EOF+Close discipline was necessary but not sufficient.** A process-lab probe matrix on the
  real host showed: explicit EOF+Close → slot released immediately, connection usable, **but remote
  command survives**; TCP FIN/RST → survives; clean DISCONNECT → kills a plain `sleep`, **not** the
  docker CLI (it only SIGPIPEs on its next write, or waits for an engine restart). "No new orphan
  on a hard host death" is physically impossible — no code runs after SIGKILL. The D-4 lane
  delivered deterministic EOF+Close on every stop path (slot release) plus a mapped-relay zombie
  fix; the process guarantee stayed open as a decision point.
- **The falsified predecessor.** The user approved a PID watchdog on branch `feat/stream-watchdog`
  (HEAD `804f642c`, eight commits, never merged or pushed). Its single-channel wrapper turned the
  data channel's stdin EOF into a kill. On the real host it looked correct (child alive,
  `shutdown_write()` → exit 143, zero orphans), but through the application's real path
  (`open_exec_stream`, russh) it failed: **the exec channel's stdin is at EOF the moment it opens**,
  because follow streams never write to it. The sentinel reported `start`→`catdone` in milliseconds;
  20 Hz server-side sampling confirmed **no wrapper process was ever created** and the log stream
  yielded zero bytes. `cat > /tmp/...` on that path received 0 bytes; an unwrapped `docker events`
  worked. The branch was rejected; the redesign premise became: the death signal must be
  independent of the data channel's stdin, and must be validated on the same host first.
- **Feasibility evidence (2026-11-29 spike, `3f8c1642`).** Raw paramiko SSH clients, one connection
  per run, three exec channels (A data, B sentinel, plus a no-sentinel control), read-only on the
  host except `/tmp/7shell-spike-*`. The worker was killed with `TerminateProcess` (≈ SIGKILL) or an
  `SO_LINGER=0` socket close (TCP RST); a separate SSH session verified with `ps -p <pid>`. Results:

  | Gate | Result | Detail |
  |---|---|---|
  | Client SIGKILL | **3/3 child dead** | B saw EOF 2.9–3.4 s later, kill within 5–7 ms, A's `wait` returned 0.4–1.0 ms after; all three no-sentinel controls became PPID-1 orphans (causal isolation) |
  | TCP RST (`SO_LINGER=0`) | **3/3 child dead** | B EOF 2.9–5.1 s later; kill always followed (one run logged A's `wait` before B's kill line — shell log-write ordering, both within 15 ms) |
  | Deliberate close of B | **1/1 child dead** | graceful stop path gets the same guarantee |
  | No-tempfile PID handoff | validated once | A printed `CHILD=$!`, client wrote the PID to B as its first data message; RST → `B-GOT-PID` → `B-EOF kill` → `B-KILLED` → `ps -p` empty |
  | Session budget | fits, with caveat | `maxsessions 10`; three channels occupied `3 of 10` startups and released promptly on close |
  | Orphan delta | 0 | `/tmp/7shell-spike-*` cleaned; Docker orphan baseline unchanged |

  The spike's report and both probe scripts are preserved in
  `docs/开发计划/assets/watchdog-spike/` and can be re-run by a reader.

## Proposal

Two exec channels per follow, on the same SSH connection, wrapped in one stream object whose
`close()` sends EOF+Close to both.

1. **A (data) — `STREAM_A_TEMPLATE`** in `crates/sevenshell-ssh/src/watchdog.rs`:
   `{INNER} & p=$!; printf "7SHELL-WD-{TOKEN}:%s\n" "$p"; read -r gate || kill "$p" 2>/dev/null; wait "$p"`.
   The inner command runs in the background; A prints its PID on a line marked with a fresh random
   per-stream token; then `read -r gate` blocks on **A's own stdin**. The client releases the gate
   with one byte (`GATE_BYTE = b"\n"`) only after B holds the PID. If that stdin ends first — client
   SIGKILL, RST, sshd death — the read fails and A kills its own child before it can outlive the
   client. `wait "$p"` still ties A's lifetime to the child's, so a self-ending command ends A and
   the channel as before.
2. **B (sentinel) — `STREAM_B_TEMPLATE`**:
   `read pid; while read x; do :; done; kill "$pid" 2>/dev/null`.
   A constant word for every stream: nothing per-stream in it. The client writes the PID once as
   B's first and only data message and never writes to B again. B's stdin ends on a polite EOF+Close,
   on a vanished client, on an RST, or on sshd's death; the kill follows in every shape,
   independent of A's stdin.
3. **Opening order and handoff** (`session.rs::open_watchdogged_stream`): acquire the slot pair;
   open and await B's exec acknowledgement **first** (the sentinel must be listening before A's
   child could need killing); open A; a `MarkerParser` consumes exactly one marker line from A's
   output and forwards every other byte in order, reporting the PID through a oneshot; the client
   writes `<pid>\n` to B (one data message), then writes `GATE_BYTE` to A, then hands the combined
   stream to the caller. The marker wait is bounded by `MARKER_WAIT` (10 s) so a mis-exec'd command
   cannot hang stream opening. Every failure between the two opens closes both channels and drops
   both slots.
4. **Paired atomic slots** (`budget.rs::HeldPair`, `ChannelHolder::Sentinel`, `try_acquire_pair`):
   one slot for the data channel under the feature (`Events`, `Logs`, or `Exec` for a tail), one
   under `Sentinel`, acquired under one lock or not at all. The `Events` yield path yields the whole
   pair; a refusal never leaves one slot held with a half-open stream on the server. `WatchdoggedStream::close()`
   ends both channels with awaited EOF+Close.
5. **Three wrapped kinds, three call sites:** engine events and log follows (including the compose
   dialect) via `sevenshell-container/src/remote.rs::stream()` when the holder is `Events` or
   `Logs`; file tail via `sevenshell-core/src/tail.rs` with holder `Exec`.
6. **Deliberately not wrapped:** transfers (`stream_bytes`, including attached compose up),
   one-shot captures (`exec_capture`, an inspect), PTY execs (terminal, container exec — the
   sentinel would eat keystrokes), and tunnels (close is a no-op). They end when their work ends,
   so they keep the bare channel by the explosion-radius rule.

`docs/security-model.md` gained the invariant paragraph covering these constants and the gate;
`docs/architecture.md` gained the two-slot budget and the per-stream ending table.

## Alternatives considered

- **Single-channel stdin wrapper (`feat/stream-watchdog`, `804f642c`) — falsified.** Mechanism: turn
  the data channel's stdin EOF into a kill. On the real application path the exec channel's stdin is
  at EOF on open (follow streams never write to it), so the wrapper killed its child instantly;
  20 Hz sampling saw no wrapper process and the log stream was zero bytes. The branch was not
  merged. The whole point of channel B is that its stdin is held open *on purpose*.
- **Kill by name / process group (`pkill`, `killall`, `kill -- -PGID`) — rejected.** A name is not an
  identity: it could match another user's process, another container's `docker events`, or an
  unrelated `sleep`, turning a cleanup into a remote denial of service. A process group would need
  group leadership the app does not control and could sweep children that outlive the exec. The
  design kills only the PID A printed and the client handed to B; tests assert neither template
  contains `pkill`/`killall`.
- **Remote tempfile for the PID handoff — rejected.** The spike validated a no-tempfile handoff
  once: A prints the PID on stdout, the client writes it to B as B's first data message. This keeps
  the remote side stateless (no file to collide, need permission, clean up, or leave behind on a hard
  death) and matches the read-only-host rule. The spike explicitly says: do not add a remote
  tempfile.
- **A named pipe / sentinel FD on the remote host — not chosen.** The spike's redesign direction
  listed it as one option; a dedicated SSH exec channel achieves the same "signal independent of
  A's stdin" without any remote filesystem object at all, and is what the host probe validated.
- **Do nothing beyond EOF+Close discipline (`3dce0a69`) — rejected, real cost stated.** It delivers
  slot release and a usable connection, but the honest probe result is that a quiet `docker events`
  survives as a PPID-1 orphan until the engine restarts — one per host lifecycle, 2 → 3 in two
  hours on the real host. Accepting that means a slow leak of remote processes on every desktop
  restart; the watchdog removes it for every death shape the spike could produce.

## Impact

| Area | Effect |
|---|---|
| Security invariants | Touches the constant-command rule in `docs/security-model.md`: two new constants run as `sh -c` on somebody's server unattended. Both are literal strings in `watchdog.rs` with the invariant recorded in the model; nothing caller-typed reaches them as shell text. `shell_quote` wraps the whole payload in one single-quoted word (closing/escaping/reopening on `'`), so a payload containing `$`, backticks, newlines, backslashes or `pkill -f 'ssh'` cannot add a word, a redirection or a second command — a quote-injection unit test proves the smuggled text stays inside the word. The token is 32 hex chars (128 bits) from the process CSPRNG (`getrandom`), fresh per stream and never caller text; `MarkerParser` consumes only the exact `7SHELL-WD-<token>:<digits>` line, forwarding decoy markers and split markers correctly, and `parse_pid` accepts only non-empty decimal digits in `u32` range. The gate is on A's stdin (the exec channel's write side), which the client never uses for stream data: a log line that looks like a gate byte or a marker cannot be consumed, and the gate byte cannot eat stream output. A double kill (B by PID + A's gate EOF) is harmless — both target the same PID and `2>/dev/null` hides the race. The remote kill is PID-scoped by construction: `$!` on A, the parsed decimal PID sent to B; no path from caller input to a name-based kill. |
| Wire format / contracts | No change to the app's public endpoints or JSON contracts. A follow's A stdout gains one marker line that the client strips before forwarding; every other byte is delivered in order and the marker never leaks to the UI (real-host check: 120-byte log arrived intact). New internal API: `open_watchdogged_stream(inner, holder) -> BoxedStream` beside `open_exec_stream`; `WatchdoggedStream` implements the existing `TunnelStream::close()` for both channels. A new `ChannelHolder::Sentinel` and `HeldPair` are exported from `sevenshell-ssh`. |
| Tests | Process labs in `crates/sevenshell-container/tests/stream_watchdog_process.rs` cover graceful stop, whole-client disappearance, the pre-PID-write window, the after-PID/before-gate window, and a self-ending child; `stream_channel_lifecycle.rs` covers both EOFs, both slots released, and both channels closed on self-ending children. `watchdog.rs` unit tests cover quoting/injection, token randomness, marker parsing (split, decoy, no-newline), PID validation and handoff shape. Full gates on the watchdog branch: `cargo test --workspace` 1942/1942 (118 suite), clippy/fmt/build/build-release green; `stream_channel_lifecycle` 6/6 and `sevenshell-ssh` 175/175 (19 ignored) after the lab fix. |
| Migration | None. No data, settings or saved state: the remote side is stateless (no tempfile), and a marker line is consumed at open time, so an upgrade changes no on-disk shape. |
| Dependencies | None new to the product. The marker token uses `getrandom` (already a workspace dependency); no remote helper, package or daemon is installed on the host. |

## Open questions / honest limits

- **Session capacity — `maxsessions 10` on the real host.** Each wrapped follow costs **two** slots
  (data + sentinel); the local ledger ceiling is 8 (`DEFAULT_CHANNEL_LIMIT`), reserving two for
  unscheduled asks. Gate 3 measured three exec channels as `3 of 10` startups with prompt release;
  the spike's arithmetic is that 2 ptys + 2 follows (4 exec) use 6/10 with room for transient execs,
  but **four simultaneous follows reach 10** and starve. `HeldPair` prevents a partial acquisition
  — a refusal returns zero held slots — and the `Events` yield path yields the pair, but **it cannot
  make room**: no mechanism in this design closes an existing follow to free a slot for a new one
  (the events stream yields to the container list by budget hook, and the reconnect is left to the
  person once other streams are closed). Known: the pair accounting is a correctness requirement and
  is enforced; the current single-events baseline has headroom. Not known / not measured: the
  behaviour at four simultaneous real follows on a production host beyond the spike's slot-count
  arithmetic, and whether a future product change will let users hold many follows.
- **Windows lab signal timing (test-side, not product).** On the MSYS lab, a just-`exec`'d native
  image silently drops a signal for the first ~0–20 ms (age 0: 20/20 dropped; age ≥ 50 ms: 0/15).
  This made two clock-driven negative tests pass by waiting for the stub's `sleep 300` to expire
  rather than by observing the kill: after replacing `sleep 30` with `exec sleep 300`, two of three
  serial runs lasted 302 s. **The product invariant itself was never broken** — 10 serial rounds
  reported `orphans_before=0 after=0`, and the parallel suite left zero residue. A red probe that
  disabled B's `kill` made exactly those two tests fail (602.86 s), proving detection; the fix
  (`43a5505c`) wired `client_gone` as a real guard (`close_pipe` sets it; `data` writes that find it
  discard the handle instead of putting it back) and added a `sleep 0.3` settle before `exec` in the
  stub — same PID, no grandchild, just old enough to receive a signal. The guard alone did not fix
  it (first run still 300 s); the settle was decisive. After the fix: 8 runs 2.18–3.00 s, main
  control's independent 5 runs 2.42–2.75 s. Window-lab determinism came in `7268d28f`.
- **Ambiguity in the sources, stated rather than invented.** The plan's D-4 prose for the merged
  result was written while the fix was still only on the watchdog branch, and it names branch HEADs
  (`5c45cd3a`, `0e59bd93`, `43a5505c`) as "not merged"; the merge tree at `fd1ec1a0` proves the
  design and the fix did land. This PIP treats the merged tree as the source of truth for what
  shipped, and the plan's branch status as the historical state at writing time. Exact test-suite
  totals after the final merge on `desktop-iteration` were not re-run in this documentation lane
  (no builds were run); the totals quoted above are the ones recorded on the watchdog branch in
  the plan.

## Consequences

- **Changing either template is a security-model change.** `STREAM_A_TEMPLATE` or
  `STREAM_B_TEMPLATE` (and `GATE_BYTE`, the marker protocol, the `shell_quote` boundary, or the
  paired-slot budget rule) may not be edited in passing. Such a change requires **its own PR**, an
  update to `docs/security-model.md`'s invariant paragraph, and a **new PIP or an explicit
  supersession of this one** (with the new number recorded in the status). The same applies to the
  rule that the kill is PID-scoped and that no remote tempfile is introduced.
- **Reviewers must check**, for any change in this area: both constants still match the model text
  verbatim; the inner command still arrives only through named constructors with arguments quoted
  and the payload still passes through `shell_quote` as one word; the token is still 128-bit CSPRNG,
  per-stream and never caller input; `MarkerParser` still forwards all non-marker bytes in order and
  still accepts only decimal PIDs; the gate remains a read on A's stdin and the gate byte is still a
  newline; B is still opened and acknowledged before A; the PID still reaches B before the gate is
  released; both slots are acquired atomically and both are released on every early-return path;
  both channels still get awaited EOF+Close on every stop path; and transfers, one-shot captures,
  PTY execs and tunnels remain unwrapped (the guard tests enforce this).
- **Capacity watch:** a future change that lets users hold many simultaneous follows must revisit
  the `maxsessions 10` arithmetic here before shipping, since pair accounting prevents partial
  acquisition but not starvation.
