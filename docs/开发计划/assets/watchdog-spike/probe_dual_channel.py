#!/usr/bin/env python3
"""Throwaway feasibility probe for the dual-channel stream watchdog spike.

Modes:
  python probe_dual_channel.py --worker        # long-lived client: opens A, B, control
  python probe_dual_channel.py controller      # drives workers, kills/RSTs them, checks state
  python probe_dual_channel.py gate3           # session-budget observation
  python probe_dual_channel.py cleanup         # remove /tmp/7shell-spike-*

Credentials are read from the main repo's gitignored .local/test-server.json.
"""
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import time

MAIN_REPO = r"E:\code\Java\Github\SongRenShuo\7shell"
CRED = os.path.join(MAIN_REPO, ".local", "test-server.json")

with open(CRED, encoding="utf-8") as f:
    C = json.load(f)
HOST, USER, PASS = C["host"], C["user"], C["password"]

PIDF = "/tmp/7shell-spike-pid"
CTL_PIDF = "/tmp/7shell-spike-pid-control"
LOG = "/tmp/7shell-spike-trace.log"

CMD_A = (
    "sh -c 'echo \"$(date +%s.%N) A-START\" >> " + LOG + "; "
    "sleep 300 & echo $! > " + PIDF + "; "
    "echo \"$(date +%s.%N) A-PID=$!\" >> " + LOG + "; "
    "wait; echo \"$(date +%s.%N) A-WAIT-DONE\" >> " + LOG + "'"
)
CMD_CTL = (
    "sh -c 'echo \"$(date +%s.%N) CTL-START\" >> " + LOG + "; "
    "sleep 300 & echo $! > " + CTL_PIDF + "; "
    "echo \"$(date +%s.%N) CTL-PID=$!\" >> " + LOG + "; "
    "wait; echo \"$(date +%s.%N) CTL-WAIT-DONE\" >> " + LOG + "'"
)
CMD_B = (
    "sh -c 'echo \"$(date +%s.%N) B-START\" >> " + LOG + "; "
    "while read x; do :; done; "
    "echo \"$(date +%s.%N) B-EOF\" >> " + LOG + "; "
    "kill $(cat " + PIDF + ") 2>/dev/null; "
    "echo \"$(date +%s.%N) B-KILL-SENT\" >> " + LOG + "'"
)


def ssh_client():
    import paramiko
    cl = paramiko.SSHClient()
    cl.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cl.connect(HOST, 22, USER, PASS, timeout=25, look_for_keys=False, allow_agent=False)
    return cl


def exec_one(cmd, timeout=20):
    cl = ssh_client()
    try:
        i, o, e = cl.exec_command(cmd, timeout=timeout)
        out = o.read().decode("utf-8", "replace")
        err = e.read().decode("utf-8", "replace")
        return out, err
    finally:
        cl.close()


def reset_remote(run_id):
    """Clear spike files and write a run marker. Never touches user files."""
    exec_one(
        "rm -f " + PIDF + " " + CTL_PIDF + " " + LOG + "; "
        "echo \"RUN=" + run_id + " $(date)\" >> " + LOG
    )


def read_trace():
    out, err = exec_one("cat " + LOG + " 2>/dev/null || echo NO-TRACE")
    return out.strip()


def read_pid(pidfile):
    out, err = exec_one("cat " + pidfile + " 2>/dev/null || echo NOPID")
    s = out.strip()
    return s if re.fullmatch(r"\d+", s) else None


def check_pid(pid, ctlpid):
    """Return raw ps lines for A child and control child, plus orphan check."""
    if not pid:
        return "A-PID-MISSING"
    cmd = (
        "echo ===A===; ps -o pid,ppid,stat,args -p " + pid + " 2>/dev/null | tail -n +2 || true; "
        "echo ===CTL===; ps -o pid,ppid,stat,args -p " + ctlpid + " 2>/dev/null | tail -n +2 || true; "
        "echo ===SLEEP300===; ps -eo pid,ppid,stat,args | grep '[s]leep 300' || true; "
        "echo ===TS===; date +%s.%N"
    )
    out, err = exec_one(cmd)
    return out.strip()


def worker():
    """Opens A (with pidfile), B (sentinel), and a control A (no sentinel).
    Prints READY <apid> <ctlpid>. Waits on stdin:
      RST      -> abort TCP with SO_LINGER=0 and os._exit
      CLOSE_B  -> gracefully close B (EOF+Close) only, stay alive
      DONE     -> clean shutdown
    """
    import paramiko
    t0 = time.time()
    tr = paramiko.Transport((HOST, 22))
    tr.connect(username=USER, password=PASS)
    chA = tr.open_session()
    chA.exec_command(CMD_A)
    chCtl = tr.open_session()
    chCtl.exec_command(CMD_CTL)
    chB = tr.open_session()
    chB.exec_command(CMD_B)

    apid = ctlpid = None
    for _ in range(100):
        if apid is None:
            apid = read_pid(PIDF)
        if ctlpid is None:
            ctlpid = read_pid(CTL_PIDF)
        if apid and ctlpid:
            break
        time.sleep(0.1)
    if not (apid and ctlpid):
        print("WORKER-FAIL no pidfiles apid=%s ctlpid=%s" % (apid, ctlpid), flush=True)
        os._exit(2)
    print("READY %s %s %.3f" % (apid, ctlpid, time.time() - t0), flush=True)

    while True:
        line = sys.stdin.readline()
        if not line:
            break
        cmd = line.strip()
        if cmd == "RST":
            sock = tr.sock
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            sock.close()
            with open(os.devnull, "w") as dn:
                pass
            os._exit(0)
        elif cmd == "CLOSE_B":
            chB.close()       # sends EOF + SSH_MSG_CLOSE
            print("B-CLOSED", flush=True)
        elif cmd == "DONE":
            break
        elif cmd == "PING":
            print("PONG", flush=True)
    try:
        chB.close(); chA.close(); chCtl.close()
    except Exception:
        pass
    try:
        tr.close()
    except Exception:
        pass
    os._exit(0)


def spawn_worker():
    p = subprocess.Popen(
        [sys.executable, "-I", os.path.abspath(__file__), "--worker"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, bufsize=1,
    )
    line = p.stdout.readline().strip()
    return p, line


def check_alive(pid):
    """Return ps line for pid, or empty string if gone."""
    if not pid:
        return ""
    out, _ = exec_one("ps -o pid,ppid,stat,args -p " + pid + " 2>/dev/null | tail -n +2")
    return out.strip()


def run_gate(gate, runs=3):
    print("################ GATE %s ################" % gate, flush=True)
    results = []
    for n in range(1, runs + 1):
        rid = "g%s-%d" % (gate, n)
        reset_remote(rid)
        p, ready = spawn_worker()
        print("[run %d] %s ready=%s" % (n, rid, ready), flush=True)
        m = re.search(r"READY (\d+) (\d+) ([0-9.]+)", ready)
        if not m:
            print("[run %d] WORKER DID NOT BECOME READY; stderr=%s" %
                  (n, p.stderr.read()), flush=True)
            results.append((n, "NO-READY"))
            continue
        apid, ctlpid, rdy_t = m.group(1), m.group(2), float(m.group(3))
        before = check_pid(apid, ctlpid)
        print("[run %d] BEFORE:\n%s" % (n, before), flush=True)

        t_kill = time.time()
        if gate == 1:
            p.kill()  # Windows TerminateProcess ~= SIGKILL (uncatchable)
            p.wait()
            print("[run %d] client SIGKILL at +%.3fs" % (n, time.time() - t_kill), flush=True)
        elif gate == 2:
            p.stdin.write("RST\n"); p.stdin.flush()
            p.wait(timeout=20)
            print("[run %d] client TCP RST (SO_LINGER=0) at +%.3fs" %
                  (n, time.time() - t_kill), flush=True)
        elif gate == "CLOSE":
            p.stdin.write("CLOSE_B\n"); p.stdin.flush()
            time.sleep(1.0)
            print("[run %d] deliberate close(B) at +%.3fs" %
                  (n, time.time() - t_kill), flush=True)

        # Poll remote state for up to 8 seconds
        after = ""
        for poll in range(16):
            time.sleep(0.5)
            after = check_pid(apid, ctlpid)
            a_lines = [l for l in after.splitlines() if l.strip().startswith(apid) or "===A===" in l]
            # decisive: parse A section
            secA = after.split("===A===")[1].split("===CTL===")[0].strip() if "===A===" in after else ""
            secCtl = after.split("===CTL===")[1].split("===SLEEP300===")[0].strip() if "===CTL===" in after else ""
            if not secA and poll >= 3:
                break
        trace = read_trace()
        print("[run %d] AFTER (poll %.1fs):\n%s" % (n, (poll + 1) * 0.5, after), flush=True)
        print("[run %d] TRACE:\n%s" % (n, trace), flush=True)
        results.append((n, apid, ctlpid, secA, secCtl, trace))
        # Clean shutdown of our worker if still alive
        if p.poll() is None:
            try:
                p.stdin.write("DONE\n"); p.stdin.flush()
                p.wait(timeout=5)
            except Exception:
                p.kill()
        time.sleep(3 if gate != "CLOSE" else 1)
    print("################ GATE %s RAW RESULTS ################" % gate, flush=True)
    for r in results:
        print(repr(r), flush=True)
    return results


def gate3():
    print("################ GATE 3: SESSION BUDGET ################", flush=True)
    out, err = exec_one("sshd -T 2>/dev/null | grep -i maxsessions; echo ---; "
                        "ps -eo pid,ppid,stat,args | grep -E 'sshd:|accepted' | grep -v grep")
    print("BEFORE (no probe):\n" + out, flush=True)
    reset_remote("g3")
    p, ready = spawn_worker()
    print("worker ready=%s" % ready, flush=True)
    time.sleep(2)
    out, err = exec_one("sshd -T 2>/dev/null | grep -i maxsessions; echo ---SESSIONS---; "
                        "ps -eo pid,ppid,stat,args | grep -E 'sshd:|accepted' | grep -v grep; "
                        "echo ---COUNT---; ps -eo args | grep -c 'sshd: root@' ")
    print("WITH A+B+control live:\n" + out, flush=True)
    if p.poll() is None:
        p.stdin.write("DONE\n"); p.stdin.flush(); p.wait(timeout=5)
    time.sleep(2)
    out, err = exec_one("ps -eo pid,ppid,stat,args | grep -E 'sshd:|accepted' | grep -v grep")
    print("AFTER worker closed:\n" + out, flush=True)


def cleanup():
    out, err = exec_one("ls -d /tmp/7shell-spike-* 2>/dev/null || echo NOTHING; "
                        "rm -rf /tmp/7shell-spike-*; echo AFTER_RM:; "
                        "ls -d /tmp/7shell-spike-* 2>/dev/null || echo CLEAN")
    print(out, flush=True)


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "--worker":
        worker()
    elif mode == "controller":
        run_gate(1)
        time.sleep(40)
        run_gate(2)
        time.sleep(5)
        run_gate("CLOSE", runs=1)
        gate3()
    elif mode == "gate1":
        run_gate(1)
    elif mode == "gate2":
        run_gate(2)
    elif mode == "close":
        run_gate("CLOSE", runs=1)
    elif mode == "gate3":
        gate3()
    elif mode == "cleanup":
        cleanup()
    else:
        print("usage: probe_dual_channel.py [--worker|controller|gate1|gate2|close|gate3|cleanup]")
