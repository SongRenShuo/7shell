//! What a real host gives a runtime forward and a followed file, over a real connection.
//!
//! Ignored by default: it needs a running sshd with the account a person would use.
//!
//! ```text
//! SEVENSHELL_TEST_HOST=host SEVENSHELL_TEST_PORT=22 SEVENSHELL_TEST_USER=root \
//!   SEVENSHELL_TEST_PASSWORD=… cargo test -p sevenshell-core --test live_tail_tunnel -- --ignored
//! ```
//!
//! The unit tests prove the command a tail builds and the gates in front of it; what only a live
//! host can show is that `tail -F` really streams an existing file's lines back through the carrier,
//! that the stop ends the stream on both sides, and that a forward opened at runtime — loopback,
//! a port the system chooses — answers a TCP connect on this machine and reaches sshd on the far
//! side before the stop takes the listener down. Read-only and reversible, all of it: nothing is
//! written to the far side, and the only thing bound is a loopback port.

use std::sync::Arc;
use std::time::Duration;

use sevenshell_core::Core;
use sevenshell_types::{
    AuthMethod, ForwardMode, LocalForward, OpenOutcome, Protocol, Session, SessionAuth, TailStreamLine,
    TerminalSettings,
};
use sevenshell_vault::{SessionSecret, Vault};
use tempfile::{TempDir, tempdir};
use tokio::io::AsyncReadExt;
use tokio::sync::mpsc;

struct Lab {
    /// Owned so the vault file outlives the test.
    _directory: TempDir,
    core: Arc<Core>,
    session_id: String,
    /// The port sshd listens on inside the lab; a Docker mapping can make it differ from the one
    /// this process dials.
    sshd_port: u16,
    /// Kept alive so the terminal's output has somewhere to go; the tail never reads it.
    _events: mpsc::Receiver<sevenshell_core::CoreEvent>,
}

fn environment(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.trim().is_empty())
}

/// The port the lab's sshd listens on inside its own host.
///
/// The compose file maps 2222 to 2222, so the two numbers are the same there; a machine that maps
/// 2222 onto the container's 22 records that with `SEVENSHELL_TEST_REMOTE_PORT`.
fn remote_port(mapped: u16) -> u16 {
    environment("SEVENSHELL_TEST_REMOTE_PORT")
        .and_then(|value| value.parse().ok())
        .unwrap_or(mapped)
}

fn lab() -> Option<Lab> {
    let (Some(host), Some(port), Some(user), Some(password)) = (
        environment("SEVENSHELL_TEST_HOST"),
        environment("SEVENSHELL_TEST_PORT"),
        environment("SEVENSHELL_TEST_USER"),
        environment("SEVENSHELL_TEST_PASSWORD"),
    ) else {
        eprintln!("the SSH lab is not configured; skipping (set SEVENSHELL_TEST_HOST/PORT/USER/PASSWORD)");
        return None;
    };

    let Ok(port) = port.parse() else {
        eprintln!("SEVENSHELL_TEST_PORT is not a port number; skipping");
        return None;
    };

    let directory = tempdir().expect("temp dir");
    let vault = Arc::new(Vault::open_at(directory.path().join("vault.json")));
    vault
        .create("the vault password, which is not the one under test")
        .expect("create");

    let session = Session {
        id: "lab-tail-tunnel".to_owned(),
        name: "lab tail and tunnel".to_owned(),
        group_id: None,
        protocol: Protocol::LinuxDesk,
        host,
        port,
        user,
        auth: SessionAuth::with_password(AuthMethod::Password),
        terminal: TerminalSettings::default(),
        desktop: sevenshell_types::DesktopSettings::default(),
        telnet: sevenshell_types::TelnetSettings::default(),
        serial: sevenshell_types::SerialSettings::default(),
        local: sevenshell_types::LocalSettings::default(),
        wsl: sevenshell_types::WslSettings::default(),
        container: sevenshell_types::ContainerSettings::default(),
        kubernetes: sevenshell_types::KubernetesSettings::default(),
        webdav: sevenshell_types::WebDavSettings::default(),
        ftp: sevenshell_types::FtpSettings::default(),
        jump: Vec::new(),
        forwards: Vec::new(),
        order: None,
        vmware: sevenshell_types::VmwareSettings::default(),
        workbench: sevenshell_types::WorkbenchSettings::default(),
        updated_at: 0,
    };
    vault
        .save_session(session, Some(SessionSecret::Password(password)))
        .expect("save");

    let (core, events) = Core::new(vault);
    Some(Lab {
        _directory: directory,
        core,
        session_id: "lab-tail-tunnel".to_owned(),
        sshd_port: remote_port(port),
        _events: events,
    })
}

impl Lab {
    /// Opens the terminal, trusting whatever key it is asked about — what a person does once.
    ///
    /// The tail and the forward ride this session's carrier; opening the terminal first is what
    /// makes the carrier shared, the way a desktop session holds one.
    async fn open_trusting_everything(&self) -> String {
        for _ in 0..4 {
            match self.core.open_terminal(&self.session_id).await.expect("open") {
                OpenOutcome::Opened { handle, .. } => return handle,
                OpenOutcome::HostKeyUnknown { key } => self.core.trust_host_key(&key).expect("trust"),
                other => panic!("expected the terminal to open, got {other:?}"),
            }
        }
        panic!("the route never finished asking");
    }
}

/// Reads one line a tail sent, waiting at most the timeout for it.
async fn next_line(lines: &mut mpsc::UnboundedReceiver<TailStreamLine>) -> Option<TailStreamLine> {
    tokio::time::timeout(Duration::from_secs(10), lines.recv())
        .await
        .ok()
        .flatten()
}

/// Follows `path` and answers how many lines arrived inside the window.
///
/// `tail -F` prints the backlog first, so a file with content answers at once; a file that is
/// empty answers with nothing, which is the caller's cue to try another one.
async fn count_lines_followed(
    lab: &Lab,
    path: &str,
    reads: usize,
) -> (
    String,
    usize,
    mpsc::UnboundedReceiver<TailStreamLine>,
    mpsc::UnboundedReceiver<sevenshell_types::TailStreamEnd>,
) {
    let (events, mut lines) = mpsc::unbounded_channel();
    let (end, ends) = mpsc::unbounded_channel();
    let tail_id = lab
        .core
        .file_tail_open(&lab.session_id, path, 50, events, end)
        .await
        .unwrap_or_else(|error| panic!("the tail of {path} opens: {error}"));

    let mut seen = 0;
    for _ in 0..reads {
        match next_line(&mut lines).await {
            Some(line) => {
                seen += 1;
                eprintln!("{path}: {}", line.line);
            }
            None => break,
        }
    }
    (tail_id, seen, lines, ends)
}

#[tokio::test]
#[ignore = "needs the SSH lab: see deploy/lab/README.md"]
async fn a_followed_log_streams_lines_and_a_runtime_forward_answers_a_connect() {
    let Some(lab) = lab() else {
        return;
    };
    let _handle = lab.open_trusting_everything().await;

    // -- the file it follows -------------------------------------------------
    //
    // `tail -n 50 -F` prints what is already there before it follows, so the file only has to
    // exist and hold lines. The workstation's security log and the usual system logs come first;
    // the lab's sshd image is a container with no syslog daemon, so `/etc/os-release`, which every
    // Linux carries, is the floor this test can rely on there.
    const TAIL_CANDIDATES: [&str; 4] = [
        "/var/log/mofang-security.log",
        "/var/log/syslog",
        "/var/log/messages",
        "/etc/os-release",
    ];
    let mut ends = None;
    for path in TAIL_CANDIDATES {
        let (tail_id, seen, _lines, candidate_ends) = count_lines_followed(&lab, path, 3).await;
        lab.core.file_tail_close(&tail_id).await.expect("the quiet tail closes");
        if seen > 0 {
            eprintln!("followed {path}: {seen} lines");
            ends = Some(candidate_ends);
            break;
        }
    }
    let mut ends = ends.expect("some file on the lab gives a line to follow");

    // The stop reaches the far side: the command's channel closes, and the stream ends.
    let ended = tokio::time::timeout(Duration::from_secs(10), ends.recv()).await;
    assert!(ended.is_ok(), "the tail sends its end after the close");
    eprintln!("tail end: {:?}", ended.expect("the end arrived"));

    // -- the forward it opens at runtime ------------------------------------
    let before = lab.core.tunnels().await.len();
    let request = LocalForward {
        id: String::new(),
        // Loopback only, and port zero asks the system for a free one. This test never binds an
        // address another machine could reach.
        bind_host: "127.0.0.1".to_owned(),
        bind_port: 0,
        mode: ForwardMode::Local,
        target_host: "127.0.0.1".to_owned(),
        // The far side's own sshd, at the port it listens on inside the lab rather than the one
        // this process dials.
        target_port: lab.sshd_port,
    };

    let open = lab
        .core
        .tunnel_open(&lab.session_id, request, false)
        .await
        .expect("the runtime forward opens");
    assert!(open.id.starts_with("runtime-"), "the registry named it: {}", open.id);
    assert!(open.bind_port > 0, "the system chose a port: {}", open.bind_port);
    assert_eq!(open.bind_host, "127.0.0.1");
    assert_eq!(lab.core.tunnels().await.len(), before + 1, "the registry grew by one");
    eprintln!(
        "tunnel up: {} -> {}:{}",
        open.bind_port, open.target_host, open.target_port
    );

    // The bound port answers a TCP connect on this machine, and what greets us is sshd on the
    // far side — the tunnel carries, it does not merely listen.
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", open.bind_port))
        .await
        .expect("the listener answers a connect");
    let mut banner = vec![0u8; 8];
    let read = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut banner))
        .await
        .expect("the banner arrives within ten seconds")
        .expect("the banner reads");
    let banner = String::from_utf8_lossy(&banner[..read]).into_owned();
    assert!(banner.starts_with("SSH-"), "the far side is sshd: {banner}");
    eprintln!("through the tunnel: {banner}");
    drop(stream);

    lab.core
        .tunnel_runtime_stop(&open.id)
        .await
        .expect("the runtime forward stops");
    assert_eq!(lab.core.tunnels().await.len(), before, "the registry is as it was");

    // Stopping the same forward again names the id instead of pretending something was stopped.
    let error = lab
        .core
        .tunnel_runtime_stop(&open.id)
        .await
        .expect_err("the second stop says so");
    eprintln!("second stop: {error:?}");
}
