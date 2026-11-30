#!/usr/bin/env python3
"""Validate the no-tempfile PID handoff: A prints PID on stdout, client writes it into B."""
import json, os, re, socket, struct, subprocess, sys, time
import paramiko

C = json.load(open(r"E:\code\Java\Github\SongRenShuo\7shell\.local\test-server.json"))
LOG = "/tmp/7shell-spike-handoff.log"
MODE = sys.argv[1] if len(sys.argv) > 1 else "worker"

CMD_A = "sh -c 'sleep 300 & echo CHILD=$!; wait'"
CMD_B = ("sh -c 'read pid; echo \"$(date +%s.%N) B-GOT-PID=$pid\" >> " + LOG + "; "
         "while read x; do :; done; "
         "echo \"$(date +%s.%N) B-EOF kill=$pid\" >> " + LOG + "; "
         "kill $pid 2>/dev/null; "
         "echo \"$(date +%s.%N) B-KILLED\" >> " + LOG + "'")


def ex(cmd):
    cl = paramiko.SSHClient()
    cl.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cl.connect(C["host"], 22, C["user"], C["password"], timeout=20)
    i, o, e = cl.exec_command(cmd)
    r = o.read().decode()
    cl.close()
    return r


if MODE == "worker":
    tr = paramiko.Transport((C["host"], 22))
    tr.connect(username=C["user"], password=C["password"])
    a = tr.open_session(); a.exec_command(CMD_A)
    b = tr.open_session(); b.exec_command(CMD_B)
    buf = b""; pid = None
    for _ in range(100):
        buf += a.recv(4096)
        m = re.search(rb"CHILD=(\d+)", buf)
        if m:
            pid = m.group(1).decode(); break
        time.sleep(0.1)
    print("PID=" + str(pid), flush=True)
    if pid:
        b.send((pid + "\n").encode())
    time.sleep(2)
    print("STILL-OPEN", flush=True)
    sys.stdin.readline()
    sock = tr.sock
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    sock.close()
    os._exit(0)
else:
    ex("rm -f " + LOG)
    p = subprocess.Popen([sys.executable, "-I", os.path.abspath(__file__), "worker"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         text=True, bufsize=1)
    line1 = p.stdout.readline().strip(); print("WORKER:", line1)
    line2 = p.stdout.readline().strip(); print("WORKER:", line2)
    m = re.search(r"PID=(\d+)", line1)
    pid = m.group(1) if m else None
    print("BEFORE:", ex("ps -o pid,ppid,stat,args -p " + pid + " 2>/dev/null | tail -n +2").strip() if pid else "NOPID")
    p.stdin.write("RST\n"); p.stdin.flush(); p.wait(timeout=20)
    time.sleep(2)
    print("AFTER:", repr(ex("ps -o pid,ppid,stat,args -p " + pid + " 2>/dev/null | tail -n +2").strip()) if pid else "")
    print("TRACE:", ex("cat " + LOG).strip())
    print("STDERR:", p.stderr.read()[:300])
