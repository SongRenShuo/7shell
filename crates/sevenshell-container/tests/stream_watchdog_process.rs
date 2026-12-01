//! The dual-channel watchdog's effect on the far side, against a lab that really runs both shells.
//!
//! The channel-lifecycle lab counts what the client sends; it cannot say whether the *process*
//! died. This lab runs the command lines the client sent — through `sh -c`, the way a server's
//! session layer does — and models what that layer does to a channel's pipes on every death shape:
//! a channel EOF or Close drops the pipe feeding that channel's process, and a vanished connection
//! drops every pipe it held. The lab never kills anything itself. Whether the child dies is decided
//! by what the exec'd command lines do when B's stdin ends: A waits on its child, B kills exactly
//! the PID A printed and the client handed it.
//!
//! The engine is a stub: a `docker` script on the shell's PATH prints two lines then sleeps — the
//! shape of a log follow on a quiet container. Nothing here reaches a network that is not
//! `127.0.0.1`, and nothing writes outside a temporary directory.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use russh::keys;
use russh::server::{Auth, Config as ServerConfig, Handler as ServerHandler, Server as _, Session};
use sevenshell_container::{LineStream, Provider, Runner};
use sevenshell_ssh::{Credential, OpenRequest, Purpose, Route, SshSession, Target, TerminalSize, generate};
use sevenshell_types::{ContainerRuntime, KeyAlgorithm, PresentedHostKey};
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::process::{Child, ChildStdin};
use tokio::sync::mpsc;

const LAB_BUDGET: Duration = Duration::from_secs(10);

#[derive(Default)]
struct LabCounts {
    closes: AtomicU32,
    eofs: AtomicU32,
    execs: AtomicU32,
    /// Data the client wrote to B (the PID handoff), by channel, joined.
    sentinel_writes: StdMutex<Vec<String>>,
}

type LabChild = Arc<StdMutex<Child>>;

struct LabProcess {
    child: LabChild,
    /// The pipe feeding the process's stdin, kept so a death shape can close it.
    stdin: Option<ChildStdin>,
    /// Whether this is the sentinel channel's process (B).
    is_sentinel: bool,
    /// Set when the modelled client dies: any in-flight `data` write must drop its stdin handle
    /// rather than re-insert it, so a death cannot be undone by a late re-insert.
    client_gone: bool,
}

type Processes = Arc<StdMutex<HashMap<russh::ChannelId, LabProcess>>>;

struct LabServer {
    counts: Arc<LabCounts>,
    processes: Processes,
    stub_path: Option<String>,
}

impl russh::server::Server for LabServer {
    type Handler = LabHandler;

    fn new_client(&mut self, _peer: Option<std::net::SocketAddr>) -> Self::Handler {
        LabHandler {
            counts: Arc::clone(&self.counts),
            processes: Arc::clone(&self.processes),
            stub_path: self.stub_path.clone(),
        }
    }
}

struct LabHandler {
    counts: Arc<LabCounts>,
    processes: Processes,
    stub_path: Option<String>,
}

impl LabHandler {
    /// Closes the pipe feeding one channel's process — the only thing the lab does on a death
    /// shape, and only because the server it models does the same. Killing is nobody's job here.
    ///
    /// A handle that is out on loan to an in-flight `data` write is not in the map, so taking it
    /// here finds nothing — and the write would then put it back, undoing the death this close
    /// models. The flag is set first for that reason: the write reads it before re-inserting and
    /// drops the handle instead of resurrecting a pipe the server has already ended.
    fn close_pipe(&self, channel: &russh::ChannelId) {
        let mut processes = self.processes.lock().expect("not poisoned");
        if let Some(process) = processes.get_mut(channel) {
            process.client_gone = true;
            if let Some(stdin) = process.stdin.take() {
                drop(stdin);
            }
        }
    }
}

impl ServerHandler for LabHandler {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, _password: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
    }

    async fn channel_open_session(
        &mut self,
        _channel: russh::Channel<russh::server::Msg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: russh::ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let command = String::from_utf8_lossy(data).into_owned();
        let is_sentinel = command.contains("read pid; while read x");
        self.counts.execs.fetch_add(1, Ordering::Relaxed);

        let mut shell = tokio::process::Command::new("sh");
        shell
            .arg("-c")
            .arg(&command)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(false);
        if let Some(stub) = &self.stub_path {
            // `join_paths` uses the platform's separator: the MSYS lab this was written on accepts
            // `;`, while the Linux and macOS runners need `:` and would otherwise never find the
            // stub at all.
            let path = std::env::var("PATH").unwrap_or_default();
            let joined = std::env::join_paths(
                std::iter::once(std::path::PathBuf::from(stub)).chain(std::env::split_paths(&path)),
            )
            .expect("the lab's PATH is joinable");
            shell.env("PATH", joined);
        }
        let mut child = shell
            .spawn()
            .unwrap_or_else(|error| panic!("the lab could not start a shell for {command:?}: {error}"));
        let stdin = child.stdin.take().expect("the lab asked to feed the process");
        let mut stdout = child.stdout.take().expect("the lab asked for the process's output");
        let child: LabChild = Arc::new(StdMutex::new(child));

        session.channel_success(channel).expect("the exec is accepted");

        // Forward the process's output as the channel's output, and tell the client when it ends.
        // The channel itself is taken down only when the process has actually exited.
        let forward = session.handle();
        let watched: LabChild = Arc::clone(&child);
        tokio::spawn(async move {
            let mut buffer = vec![0u8; 8 * 1024];
            loop {
                match stdout.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(count) => {
                        if forward.data(channel, buffer[..count].to_vec()).await.is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = forward.eof(channel).await;
            loop {
                let status = watched.lock().expect("not poisoned").try_wait();
                match status {
                    Ok(Some(_)) => break,
                    Ok(None) => tokio::time::sleep(Duration::from_millis(25)).await,
                    Err(_) => break,
                }
            }
            let _ = forward.exit_status_request(channel, 0).await;
            let _ = forward.close(channel).await;
        });

        self.processes.lock().expect("not poisoned").insert(
            channel,
            LabProcess {
                child,
                stdin: Some(stdin),
                is_sentinel,
                client_gone: false,
            },
        );
        Ok(())
    }

    async fn data(
        &mut self,
        channel: russh::ChannelId,
        data: &[u8],
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        let text = String::from_utf8_lossy(data).into_owned();
        // Take the stdin out of the map so the guard is dropped before the await — a guard held
        // across an await would make this future non-Send.
        let stdin = {
            let mut processes = self.processes.lock().expect("not poisoned");
            match processes.get_mut(&channel) {
                Some(process) => {
                    if process.is_sentinel {
                        self.counts
                            .sentinel_writes
                            .lock()
                            .expect("not poisoned")
                            .push(text.clone());
                    }
                    process.stdin.take()
                }
                None => None,
            }
        };
        if let Some(mut stdin) = stdin {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(data).await;
            // The client writes B only once; keeping the handle alive keeps B's stdin open. Put
            // it back so a later EOF/Close can drop it — unless the client died while this write
            // was in flight. Then the close that ended the channel had no handle to take (this one
            // was out on loan), and re-inserting it would quietly reopen the pipe the server has
            // already ended: B would never see its stdin end, never kill, and the far-side process
            // would outlive the client. Drop the handle instead, delivering the EOF the death asked
            // for. The same applies to a channel whose process is no longer in the map at all.
            let mut processes = self.processes.lock().expect("not poisoned");
            match processes.get_mut(&channel) {
                Some(process) if process.client_gone => {
                    drop(process.stdin.take());
                }
                Some(process) => {
                    process.stdin = Some(stdin);
                }
                None => {}
            }
        }
        Ok(())
    }

    async fn channel_eof(&mut self, channel: russh::ChannelId, _session: &mut Session) -> Result<(), Self::Error> {
        self.counts.eofs.fetch_add(1, Ordering::Relaxed);
        self.close_pipe(&channel);
        Ok(())
    }

    async fn channel_close(&mut self, channel: russh::ChannelId, _session: &mut Session) -> Result<(), Self::Error> {
        self.counts.closes.fetch_add(1, Ordering::Relaxed);
        self.close_pipe(&channel);
        Ok(())
    }
}

impl Drop for LabHandler {
    fn drop(&mut self) {
        for (_, mut process) in self.processes.lock().expect("not poisoned").drain() {
            if let Some(stdin) = process.stdin.take() {
                drop(stdin);
            }
        }
    }
}

struct Lab {
    port: u16,
    public_key_blob: String,
    counts: Arc<LabCounts>,
    processes: Processes,
}

impl Lab {
    async fn start(stub_path: Option<&Path>) -> Lab {
        let generated = generate(KeyAlgorithm::Ed25519, "the lab", None).expect("the lab key generates");
        let private = keys::decode_secret_key(generated.private_text(), None).expect("the lab key decodes");
        let public_key_blob = keys::PublicKeyBase64::public_key_base64(private.public_key());

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a loopback port");
        let port = listener.local_addr().expect("the bound port").port();

        let config = Arc::new(ServerConfig {
            keys: vec![private],
            inactivity_timeout: None,
            ..ServerConfig::default()
        });
        let counts = Arc::new(LabCounts::default());
        let processes: Processes = Arc::new(StdMutex::new(HashMap::new()));
        let server_counts = Arc::clone(&counts);
        let server_processes = Arc::clone(&processes);
        let stub = stub_path.map(|path| path.to_string_lossy().into_owned());
        tokio::spawn(async move {
            let mut server = LabServer {
                counts: server_counts,
                processes: server_processes,
                stub_path: stub,
            };
            let _ = server.run_on_socket(config, &listener).await;
        });

        Lab {
            port,
            public_key_blob,
            counts,
            processes,
        }
    }

    async fn carrier(&self) -> Arc<SshSession> {
        let presented = PresentedHostKey {
            host: "127.0.0.1".to_owned(),
            port: self.port,
            key_type: "ssh-ed25519".to_owned(),
            public_key: self.public_key_blob.clone(),
            fingerprint: "SHA256:lab".to_owned(),
        };
        let request = OpenRequest {
            target: Target {
                host: "127.0.0.1".to_owned(),
                port: self.port,
                user: "person".to_owned(),
            },
            credential: Credential::Password("not checked".to_owned()),
            terminal_type: String::new(),
            keepalive_seconds: 0,
            forward_agent: false,
            timeout: LAB_BUDGET,
            expected_host_key: presented,
            size: TerminalSize::default(),
            route: Route::Direct,
            purpose: Purpose::Carrier,
        };
        let (events, _output) = mpsc::channel(16);
        Arc::new(SshSession::open(request, events).await.expect("the lab carrier opens"))
    }

    /// The A (data) process and the B (sentinel) process, taken out of the registry so the test can
    /// judge them.
    fn processes_by_role(&self) -> (Option<LabProcess>, Option<LabProcess>) {
        let mut processes = self.processes.lock().expect("not poisoned");
        let mut data = None;
        let mut sentinel = None;
        for (_, process) in processes.drain() {
            if process.is_sentinel {
                sentinel = Some(process);
            } else {
                data = Some(process);
            }
        }
        (data, sentinel)
    }

    async fn until(&self, wanted: u32, read: impl Fn(&LabCounts) -> u32, what: &str) -> u32 {
        let deadline = tokio::time::Instant::now() + LAB_BUDGET;
        loop {
            let seen = read(&self.counts);
            if seen >= wanted {
                return seen;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the lab never saw {wanted} {what}; it saw {seen}"
            );
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    /// Waits until a process ends, and answers whether it ever did.
    async fn process_ends(&self, process: LabProcess) -> bool {
        let deadline = tokio::time::Instant::now() + LAB_BUDGET;
        loop {
            let status = process.child.lock().expect("not poisoned").try_wait();
            match status {
                Ok(Some(_)) => return true,
                Ok(None) => {
                    if tokio::time::Instant::now() >= deadline {
                        return false;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                Err(_) => return false,
            }
        }
    }

    /// Models the client vanishing without the SSH-level disconnect side effects: drop just the
    /// stdin pipes the far-side shells read. On a real server this is what happens when the client
    /// socket dies; in this lab it is the one signal the gate (and the sentinel) rely on.
    fn drop_stdin_pipes(&self) {
        for process in self.processes.lock().expect("not poisoned").values_mut() {
            process.client_gone = true;
            if let Some(stdin) = process.stdin.take() {
                drop(stdin);
            }
        }
    }

    /// Whether a `sleep 30` stub process from this lab is still alive. The stub sleeps as a child
    /// of its `docker` script, so the process A prints (and B kills) is the script; if the kill does
    /// not land, the script's `sleep` is reparented to PID 1 — exactly the orphan this guards. A
    /// count taken before the window is the baseline; the window test asserts it does not grow.
    fn stub_sleep_count(seconds: &str) -> usize {
        let needle = format!("sleep {seconds}");
        let out = std::process::Command::new("ps")
            .arg("-ef")
            .output()
            .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
            .unwrap_or_default();
        out.lines().filter(|line| line.contains(&needle)).count()
    }

    /// Whether the sentinel has been handed a PID at all.
    fn sentinel_got_pid(&self) -> bool {
        !self.counts.sentinel_writes.lock().expect("not poisoned").is_empty()
    }
}

fn a_provider(session: Arc<SshSession>) -> Provider {
    Provider::new(ContainerRuntime::Docker, "", Runner::Ssh(session)).expect("a provider")
}

/// Writes a stub engine and marks it executable where the platform has an execute bit.
///
/// The lab was first written on MSYS, which runs a readable script found on `PATH` without the
/// bit; Linux and macOS runners refuse it, and the follow then never starts.
fn write_stub_engine(script: &Path, body: impl AsRef<[u8]>) {
    std::fs::write(script, body).expect("the stub engine is written");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(script, std::fs::Permissions::from_mode(0o755))
            .expect("the stub engine is executable");
    }
}

/// A `docker` script that answers a log follow the way a quiet container does — two lines, then a
/// sleep.
fn a_stub_engine(follows: &Path) {
    let script = follows.join("docker");
    // The two lines are the readiness gate: as soon as the client reads them it writes the printed
    // PID to B, so B's kill lands within milliseconds. On this MSYS host a signal sent that early
    // to a just-`exec`'d native image is silently lost, and the `sleep 300` then runs out its whole
    // three minutes — the test passes only on the clock, never on the kill. Give the printed PID a
    // short settle before the exec: it is still the same PID all along (a shell execs into the
    // sleep, so no grandchild can be reparented to PID 1), but by the time it becomes a native
    // image it has been alive long enough to service a signal. This is not a test-side sleep — it
    // is the fixture waiting to become killable before it announces itself as ready.
    write_stub_engine(
        &script,
        "#!/bin/sh\nprintf 'one-log-line\\ntwo-log-line\\n'\nsleep 0.3\nexec sleep 300\n",
    );
}

/// Same stub with a distinct sleep duration, so a test can count *its own* orphan processes in the
/// shared process table without seeing a sibling test's.
fn a_stub_engine_sleeping(follows: &Path, seconds: &str) {
    let script = follows.join("docker");
    // `exec` so the PID A prints and B kills *is* the long-lived process: a real log follow runs a
    // binary (`docker logs -f`), not a shell script with a sleep grandchild that would survive the
    // kill and reparent to PID 1 on this MSYS lab.
    write_stub_engine(
        &script,
        format!("#!/bin/sh\nprintf 'one-log-line\\ntwo-log-line\\n'\nexec sleep {seconds}\n"),
    );
}

/// The ordinary stop: both channels get EOF+Close, B's stdin ends, the child dies.
#[tokio::test]
async fn a_stopped_log_follow_delivers_its_lines_and_leaves_no_process_behind() {
    let follows = tempfile::tempdir().expect("a home for the stub");
    a_stub_engine(follows.path());
    let lab = Lab::start(Some(follows.path())).await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let mut stream: LineStream = provider.logs("web", 50, false).await.expect("the log follow opens");
    let first = tokio::time::timeout(LAB_BUDGET, stream.next())
        .await
        .expect("the first line arrives")
        .expect("the stream is open");
    let second = tokio::time::timeout(LAB_BUDGET, stream.next())
        .await
        .expect("the second line arrives")
        .expect("the stream is open");
    assert_eq!(
        first, "one-log-line",
        "the marker line was consumed; real bytes survive"
    );
    assert_eq!(second, "two-log-line");

    // The PID the client wrote to B is the one A printed — the no-tempfile handoff.
    lab.until(
        1,
        |counts| counts.sentinel_writes.lock().expect("not poisoned").len() as u32,
        "PID handoff",
    )
    .await;
    let writes = lab.counts.sentinel_writes.lock().expect("not poisoned").clone();
    assert_eq!(writes.len(), 1, "B is written exactly once");
    assert!(
        writes[0].trim().parse::<u32>().is_ok(),
        "B's first message is the decimal PID: {:?}",
        writes
    );

    stream.stop();
    lab.until(2, |counts| counts.eofs.load(Ordering::Relaxed), "EOFs").await;
    lab.until(2, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;

    let (data, sentinel) = lab.processes_by_role();
    let data = data.expect("the lab is running A");
    assert!(
        lab.process_ends(data).await,
        "the data child survived B's end — the sentinel kill did not land"
    );
    let _ = sentinel;
}

/// A client that vanishes whole: no stop, no Close. The lab models a server noticing the dead
/// connection by dropping every pipe it held; B's stdin ends and the child must still die.
#[tokio::test]
async fn a_client_that_vanishes_whole_still_leaves_no_process_behind() {
    let follows = tempfile::tempdir().expect("a home for the stub");
    a_stub_engine(follows.path());
    let lab = Lab::start(Some(follows.path())).await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let mut stream: LineStream = provider.logs("web", 50, false).await.expect("the log follow opens");
    let first = tokio::time::timeout(LAB_BUDGET, stream.next())
        .await
        .expect("the first line arrives")
        .expect("the stream is open");
    assert_eq!(first, "one-log-line");
    lab.until(
        1,
        |counts| counts.sentinel_writes.lock().expect("not poisoned").len() as u32,
        "PID handoff",
    )
    .await;

    // The hard kill: everything the client held, dropped at once.
    drop(stream);
    drop(provider);
    drop(session);

    let (data, _) = lab.processes_by_role();
    let data = data.expect("the lab is running A");
    assert!(
        lab.process_ends(data).await,
        "the client is gone and B's pipe is closed: the far-side process must not outlive it"
    );
}

/// The residual pre-PID-write window. The opener is parked by the test-only hook after A printed
/// its marker (so the child has started) but *before* the PID was handed to B. The client dies
/// there. B has no number to kill, so only A's gate can end the child: its stdin EOF must fire the
/// `kill "$p"` in A's template. The child must not survive, and both budget slots must be freed.
#[tokio::test]
async fn a_client_that_dies_before_the_pid_write_leaves_no_orphan_or_slot() {
    let follows = tempfile::tempdir().expect("a home for the stub");
    a_stub_engine_sleeping(follows.path(), "31");
    let lab = Lab::start(Some(follows.path())).await;
    let session = lab.carrier().await;
    assert_eq!(
        Lab::stub_sleep_count("31"),
        0,
        "no orphan from this test before it opens anything"
    );

    // Park the opener at the seam just before it writes the PID to B. The guard clears the hook
    // even if the open panics, so a later test in the same binary never inherits the pause.
    struct HookGuard;
    impl Drop for HookGuard {
        fn drop(&mut self) {
            sevenshell_ssh::test_hooks::arm_delay_before_pid_write(0);
            sevenshell_ssh::test_hooks::arm_delay_before_gate_write(0);
        }
    }
    let _guard = HookGuard;
    sevenshell_ssh::test_hooks::arm_delay_before_pid_write(1500);
    sevenshell_ssh::test_hooks::arm_delay_before_gate_write(0);

    // Start the open in a task: it will park at the hook with A's child already gated and B
    // listening but still holding no PID.
    let opener_session = Arc::clone(&session);
    let opener = tokio::spawn(async move {
        let provider = a_provider(opener_session);
        provider.logs("web", 50, false).await
    });

    // Both execs have started, A printed its marker, and the opener is parked. The child is alive
    // but held at the gate; no PID has reached B.
    lab.until(2, |counts| counts.execs.load(Ordering::Relaxed), "execs")
        .await;
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    while Lab::stub_sleep_count("31") == 0 {
        assert!(tokio::time::Instant::now() < deadline, "A's gated child never started");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        !lab.sentinel_got_pid(),
        "the client is parked before the PID write; B must not have a PID yet"
    );

    // The client dies inside the window: its opener is killed and the server drops every channel's
    // stdin pipe at once. The lab itself kills nothing; A's gate EOF and B's empty read are the only
    // signals. We drop the pipes directly, rather than disconnecting the SSH session, so the only
    // death signal is the one the far-side shells actually read.
    opener.abort();
    lab.drop_stdin_pipes();

    // The child must die from A's gate EOF even though B never learned the PID: no `sleep 31` from
    // this test may survive as a PPID-1 orphan.
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    loop {
        if Lab::stub_sleep_count("31") == 0 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the child outlived the client in the pre-PID-write window — a PPID-1 orphan"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    // The open fails (the marker reader saw the connection end), and both slots come back.
    let _ = tokio::time::timeout(LAB_BUDGET, opener).await;
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    loop {
        if session.channel_budget().held == 0 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "both slots must be released after the window death; still {}",
            session.channel_budget().held
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// The second half of the window: the PID is now in B's hands, but the client dies before it
/// releases A's gate. Both channels can kill the child (B by PID, A by gate EOF); a double kill is
/// harmless. The invariant — no orphan, no leaked slot — must hold here too.
#[tokio::test]
async fn a_client_that_dies_after_the_pid_write_before_the_gate_leaves_no_orphan_or_slot() {
    let follows = tempfile::tempdir().expect("a home for the stub");
    a_stub_engine_sleeping(follows.path(), "32");
    let lab = Lab::start(Some(follows.path())).await;
    let session = lab.carrier().await;
    assert_eq!(
        Lab::stub_sleep_count("32"),
        0,
        "no orphan from this test before it opens anything"
    );

    struct HookGuard;
    impl Drop for HookGuard {
        fn drop(&mut self) {
            sevenshell_ssh::test_hooks::arm_delay_before_pid_write(0);
            sevenshell_ssh::test_hooks::arm_delay_before_gate_write(0);
        }
    }
    let _guard = HookGuard;
    // No pause at the PID write, but a long pause just before the gate byte: the open hands the PID
    // to B, then parks. The test kills the client in exactly the after-PID/before-gate window.
    sevenshell_ssh::test_hooks::arm_delay_before_pid_write(0);
    sevenshell_ssh::test_hooks::arm_delay_before_gate_write(1500);

    let opener_session = Arc::clone(&session);
    let opener = tokio::spawn(async move {
        let provider = a_provider(opener_session);
        provider.logs("web", 50, false).await
    });

    lab.until(2, |counts| counts.execs.load(Ordering::Relaxed), "execs")
        .await;
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    while Lab::stub_sleep_count("32") == 0 {
        assert!(tokio::time::Instant::now() < deadline, "A's child never started");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    // Wait until B has the PID — this open has passed the PID-write seam and is on its way to the
    // gate write. The lab's `data` callback records the handoff synchronously with the client.
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    while !lab.sentinel_got_pid() {
        assert!(tokio::time::Instant::now() < deadline, "B was never handed the PID");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    // Client dies right after the PID write. A's gate has not been released (the opener is parked
    // at the gate hook); aborting it is the client death, and dropping the pipes is the server
    // noticing. The child must not survive: B holds the PID and A's gate EOF both fire.
    opener.abort();
    lab.drop_stdin_pipes();

    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    loop {
        if Lab::stub_sleep_count("32") == 0 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the child outlived the client after the PID write — a PPID-1 orphan"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let _ = tokio::time::timeout(LAB_BUDGET, opener).await;
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    loop {
        if session.channel_budget().held == 0 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "both slots must be released; still {}",
            session.channel_budget().held
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// A data channel that ends on its own (a self-ending child) must close both channels and release
/// both slots — no half-open sentinel standing behind an exited command.
#[tokio::test]
async fn a_self_ending_child_closes_both_channels_and_releases_both_slots() {
    let follows = tempfile::tempdir().expect("a home for the stub");
    write_stub_engine(
        &follows.path().join("docker"),
        "#!/bin/sh\nprintf 'one-log-line\\ntwo-log-line\\n'\n",
    );
    let lab = Lab::start(Some(follows.path())).await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let mut stream: LineStream = provider.logs("web", 50, false).await.expect("the log follow opens");
    let first = tokio::time::timeout(LAB_BUDGET, stream.next())
        .await
        .expect("the first line arrives")
        .expect("the stream is open");
    let second = tokio::time::timeout(LAB_BUDGET, stream.next())
        .await
        .expect("the second line arrives")
        .expect("the stream is open");
    assert_eq!(first, "one-log-line");
    assert_eq!(second, "two-log-line");

    // The child has nothing left to say and exits; the stream ends with it.
    let ended = tokio::time::timeout(LAB_BUDGET, stream.next()).await;
    assert!(
        matches!(ended, Ok(None)),
        "the stream must end when its child does: {ended:?}"
    );
    drop(stream);

    // A ended on its own, so the server closed A; the client only has to close the still-open
    // sentinel B. One client Close plus A's self-end is both channels closed.
    lab.until(1, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;
    let (data, _) = lab.processes_by_role();
    assert!(
        lab.process_ends(data.expect("the lab ran A")).await,
        "A's own child must have exited"
    );
    let deadline = tokio::time::Instant::now() + LAB_BUDGET;
    loop {
        if session.channel_budget().held == 0 {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "both slots must be released after a self-ending child; still {}",
            session.channel_budget().held
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}
