# Spike: dual-channel stream watchdog — feasibility decision

Branch `spike/dual-channel-watchdog`, worktree `../7shell-wt-spike`, from `desktop-iteration` `59b24627`.
Evidence gathered 2026-11-29 23:48–23:55 CST against real host `103.36.220.245` (root, OpenSSH on Ubuntu 22.04, kernel 5.15.0-203-generic), raw paramiko SSH clients, read-only on the host except `/tmp/7shell-spike-*`.

## Decision: FEASIBLE — spend an implementation lane

Both headline gates killed A's child **3/3 each**, with a control child (no sentinel) surviving on every run, which isolates causation to channel B. The deliberate-close path also kills. Session budget has headroom. The old premise was not salvaged — we replaced data-channel stdin with a dedicated always-open sentinel channel, and that signal arrives on every death shape tested.

## Method

One SSH connection per run, three exec channels:
- **A (data)**: `sh -c 'echo t A-START >>log; sleep 300 & echo $! >pidfile; echo t A-PID=$! >>log; wait; echo t A-WAIT-DONE >>log'`
- **B (sentinel)**: `sh -c 'echo t B-START >>log; while read x; do :; done; echo t B-EOF >>log; kill $(cat pidfile) 2>/dev/null; echo t B-KILL-SENT >>log'`
- **Control (no sentinel)**: identical to A but PID in a separate file, no B attached.

Worker process = the SSH client, killed externally with `TerminateProcess` (≈ SIGKILL) for Gate 1, or `SO_LINGER=0` socket close (TCP RST) for Gate 2. Verification from a separate SSH session via `ps -p <pid>`. A's stdout/stderr were not written by the worker (matching the app's real exec path, where follow streams' stdin is never written).

## Gate 1 — client SIGKILL (3 runs)

| run | A child PID/PPID before | A child after | Control child after | B trace (timestamps, epoch s) |
|---|---|---|---|---|
| 1 | 285589 / 285587 (S) | **absent / dead** | 285597 alive | B-START 421.0898 → B-EOF **424.3021** → B-KILL-SENT 424.3072 → A-WAIT-DONE 424.3083 |
| 2 | 286435 / 286433 (S) | **absent / dead** | 286439 alive | B-START 446.6509 → B-EOF **449.5238** → B-KILL-SENT 449.5308 → A-WAIT-DONE 449.5310 |
| 3 | 287310 / 287306 (S) | **absent / dead** | 287314 alive | B-START 462.9075 → B-EOF **465.5678** → B-KILL-SENT 465.5747 → A-WAIT-DONE 465.5751 |

Client killed at +0.005–0.007 s after READY; B saw EOF ~2.9–3.4 s later (sshd noticing the dead socket), kill followed within 5–7 ms, A's `wait` returned 0.4–1.0 ms after the kill. **3/3.** New PPID-1 orphans appeared only for the control children (285595/286437/287312 wrappers + their sleep children) — exactly the no-sentinel counterfactual.

## Gate 2 — TCP RST with SO_LINGER=0 (3 runs)

| run | A child PID/PPID before | A child after | Control child after | B trace |
|---|---|---|---|---|
| 1 | 288458 / 288456 (S) | **absent / dead** | 288462 alive | B-START 507.0027 → B-EOF **509.8822** → B-KILL-SENT 509.8888 → A-WAIT-DONE 509.8893 |
| 2 | 289378 / 289376 (S) | **absent / dead** | 289382 alive | B-START 523.1473 → B-EOF **528.2706** → A-WAIT-DONE 528.2758 → B-KILL-SENT 528.2848 |
| 3 | 290156 / 290154 (S) | **absent / dead** | 290160 alive | B-START 541.8302 → B-EOF **544.9598** → B-KILL-SENT 544.9665 → A-WAIT-DONE 544.9674 |

RST fired +0.005–0.006 s after READY; B EOF 2.9–5.1 s later; kill always followed, albeit in run 2 A's wait returned before B-KILL-SENT was logged (shell log-write ordering, both within 15 ms — child dead either way). **3/3.** This is the gate that the old stdin-based design failed: with an RST, a plain `sleep` child survived; with B, it does not.

## Additional check — deliberate close of B (client sends EOF+Close, normal stop path)

A child 291410 / 291408 alive; worker closed only channel B at +1.002 s. Trace: B-START 591.9447 → B-EOF **595.3882** → B-KILL-SENT 595.3950 → A-WAIT-DONE 595.3958. A child absent after; control child 291414 still alive. **1/1** — graceful stops get the same guarantee without relying on EOF of the data channel.

## No-tempfile PID handoff (validated once, on the same host)

To avoid a fragile remote tempfile, A can print `CHILD=$!` on its stdout; the client reads that line and writes the PID to B as B's **first data message**; B starts with `read pid` and then blocks on `while read x; do :; done`. Probe: A child 293720 alive → client read PID → wrote to B → RST → trace `B-GOT-PID=293720` → `B-EOF kill=293720` → `B-KILLED` → `ps -p 293720` empty. Works; preferred for the implementation (details/risks in sketch).

## Gate 3 — session budget

Host: `maxsessions 10`. Baseline sshd tree before probe: 1 listener (830) with `4 of 10-100 startups`, 1 interactive `sshd: root@pts/0` (131677), 2 `[accepted]`, 1 `root [priv]`+`[net]`, 1 `root@notty`.

With worker live (A + B + control on one connection, i.e. three exec sessions on top of the desk's pty): listener showed `3 of 10-100 startups`; `ps` showed `root@pts/0`, two `[accepted]`, the `[priv]/[net]` pair, and **three** `root@notty` (A, B, control). After worker closed: `2 of 10-100 startups`, two `notty` dropped. Slots are released promptly on close. **Verdict: fits, with a caveat** — the desk's base lease is 2 pty + 1 events/resident stream; doubling per-stream channels costs +1 slot per follow stream. With 2 ptys + 2 follow streams (4 exec) you use 6 of 10, leaving 4 for transient execs; with 4 simultaneous follows you reach 10 and starve. Comfortable for today's single-events baseline, at risk if the app can hold many follows — pair-slot accounting (below) is mandatory, not optional.

## Cleanup / orphan delta

- Removed all `/tmp/7shell-spike-pid`, `-pid-control`, `-trace.log`, `-handoff.log`; final `ls -d /tmp/7shell-spike-*` → `CLEAN`.
- Docker orphan baseline **unchanged**: still PPID-1 165176 + 271021 (`docker events`) and 1062298/1832157/3086879 (`docker logs`). Zero new docker orphans from any gate — the sentinel killed every A child.
- Deliberately left: 8 PPID-1 `sh -c '... CTL-START ... sleep 300 ...'` wrappers + their `sleep 300` children from the no-sentinel controls (PIDs 285595, 286437, 287312, 288460, 289380, 290158, 291412, 292325 wrappers). They are self-limiting (exit after 300 s) and were left per the read-only-host rule, not killed.

## Implementation sketch (NOT implemented)

**Wire format.** Two exec channels per follow stream on the same SSH connection:
1. **A (data)** runs `sh -c '<INNER> & printf "7SHELL-WD-<token>:%s\\n" $!; wait $!'`. `<token>` is a random client-side value embedded in the wrapper so no server output can accidentally match. The client's stream reader consumes exactly that one marker line (and forwards all other bytes unchanged), extracting the child PID. `wait $!` keeps A's channel lifetime tied to the child: a child that ends on its own ends A and the channel, as before.
2. **B (sentinel)** runs `sh -c 'read pid; while read x; do :; done; kill "$pid" 2>/dev/null'`. Immediately after parsing A's marker, the client sends `<pid>\n` to B (one data message), then **never writes to B again**. B is held open for the stream's whole life. On the normal stop path, the client calls `close()` on B (EOF+Close) → `read` returns EOF → kill. On client death/RST/sshd death, sshd closes B's pipe → same kill. PID-scoped only: no kill by name, no process group.
3. Both channels get deterministic EOF+Close on every stop path; the existing `TunnelStream::close()` discipline stays, now applied to both handles.

**Residual race (call it out).** If the client dies before it writes the PID to B, B's `read pid` hits EOF with no PID and kills nothing. Mitigation: write the PID synchronously before the stream is handed to the caller (tiny window), and have A self-terminate if B never acknowledges — but there is no cross-channel acknowledgement without another message on B; accept the narrow window and document it. Do not add a remote tempfile.

**Files / layers.**
- `crates/sevenshell-ssh/src/watchdog.rs` (new; replaces the old single-channel template from `feat/stream-watchdog`): A/B templates, shell_quote, marker-token helper, pure tests including quote-injection cases. `crates/sevenshell-ssh/src/lib.rs`: export it. Update `docs/security-model.md` constant-command rule and `docs/architecture.md`.
- `crates/sevenshell-ssh/src/session.rs`: add `open_watchdogged_stream(command, holder)` beside `open_exec_stream` (line ~364): opens A and B on this connection, acquires two budget slots, parses A's marker (before handing A to the caller), sends the PID to B, returns a combined stream whose `close()` awaits both channels' EOF+Close. `GuardedStream` (line ~736) stays the primitive for A; B needs only a write half kept alive plus an EOF+Close on stop.
- `crates/sevenshell-ssh/src/budget.rs`: paired slot accounting — acquire/release both slots atomically, or add a `Sentinel` holder variant; the `ChannelHolder::Events` yield path (lines ~285–300) must yield/reacquire the *pair*, never leave a half-open stream. Gate 3 makes this a correctness requirement.
- `crates/sevenshell-ssh/src/route.rs`: `TunnelStream::close` contract unchanged; the combined stream implements it for both channels.
- `crates/sevenshell-container/src/remote.rs`: `stream()` (line ~152) uses the watchdogged helper — covers engine events and log follows (including compose dialect through `manager.rs:497/508/740`).
- `crates/sevenshell-core/src/tail.rs`: tail follow (open_exec_stream at line ~91) uses the same helper.
- Tests: extend `crates/sevenshell-container/tests/stream_watchdog_process.rs` (death shapes for A child) and `stream_channel_lifecycle.rs` (both slots released on every stop path, graceful close kills, self-ending child closes both channels); add a host live probe mirroring these gates. Red→green, reverse-verify, no PROBE leftovers, per AGENTS.md discipline.
- Do NOT wrap transfers (`stream_bytes`), one-shot execs, PTY execs, or tunnels — same explosion-radius rule as the earlier branch.

**Risks, honestly:** (a) the narrow pre-PID-write death window above; (b) +1 session slot per stream (Gate 3 caveat); (c) marker-line parsing must not swallow real stream output (token mitigates; test with a follow that logs the marker text itself); (d) two channels mean two reader tasks and two close paths to keep in lockstep on self-ending children. None are feasibility blockers.

## Raw evidence files

Probe scripts kept in the worktree: `probe_dual_channel.py` (gates + cleanup) and `probe_handoff.py` (no-tempfile handoff). Raw gate outputs from the runs are reproduced in the tables above with epoch timestamps and PIDs. No host files outside `/tmp/7shell-spike-*` were touched; no containers/images/volumes/sshd/dockerd were modified; nothing was pushed, merged, or tagged.
