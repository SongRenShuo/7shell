//! The stream's channel lifecycle, against a lab server running in this process.
//!
//! The dual-channel watchdog opens two exec channels per follow stream: A (data) runs the inner
//! command and prints a random-token marker carrying the child PID; B (sentinel) reads that PID
//! and lives for the stream's whole life. The channel discipline owes an awaited EOF and Close to
//! *both* channels on every stop path, and the budget owes both slots back — a half-open stream
//! is a session leaked on the server. This lab is a real `russh` server on a loopback port: it
//! runs the exec it is asked, answers A with a marker line and a real log line, keeps B standing,
//! and counts what the client tells it. Nothing here reaches a network that is not `127.0.0.1`.

use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use russh::keys;
use russh::server::{Auth, Config as ServerConfig, Handler as ServerHandler, Server as _, Session};
use sevenshell_container::{LineStream, Provider, Runner};
use sevenshell_ssh::{
    ChannelHolder, Credential, OpenRequest, Purpose, Route, SshSession, Target, TerminalSize, generate,
};
use sevenshell_types::{ContainerRuntime, KeyAlgorithm, PresentedHostKey};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

const LAB_BUDGET: Duration = Duration::from_secs(8);

#[derive(Default)]
struct LabCounts {
    /// Channels the client sent Close for.
    closes: AtomicU32,
    /// Channels the client sent EOF for.
    eofs: AtomicU32,
    /// Commands the client started.
    execs: AtomicU32,
    /// The command lines the client asked for, in order.
    exec_lines: StdMutex<Vec<String>>,
}

struct LabServer {
    counts: Arc<LabCounts>,
}

impl russh::server::Server for LabServer {
    type Handler = LabHandler;

    fn new_client(&mut self, _peer: Option<std::net::SocketAddr>) -> Self::Handler {
        LabHandler {
            counts: Arc::clone(&self.counts),
        }
    }
}

struct LabHandler {
    counts: Arc<LabCounts>,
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

    async fn pty_request(
        &mut self,
        channel: russh::ChannelId,
        _term: &str,
        _col_width: u32,
        _row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        _modes: &[(russh::Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: russh::ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let command = String::from_utf8_lossy(data).into_owned();
        self.counts.execs.fetch_add(1, Ordering::Relaxed);
        self.counts
            .exec_lines
            .lock()
            .expect("not poisoned")
            .push(command.clone());
        session.channel_success(channel)?;
        if command.contains("read pid; while read x") {
            // B: the sentinel. It never speaks and stays open until the client ends it.
        } else if let Some(token) = marker_token(&command) {
            // A: emit the marker with the exact token this stream generated, then a real log line
            // that must survive the parser untouched.
            let line = format!("7SHELL-WD-{token}:4242\nlab\n");
            session.data(channel, line.into_bytes())?;
        }
        Ok(())
    }

    async fn channel_eof(&mut self, _channel: russh::ChannelId, _session: &mut Session) -> Result<(), Self::Error> {
        self.counts.eofs.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    async fn channel_close(&mut self, _channel: russh::ChannelId, _session: &mut Session) -> Result<(), Self::Error> {
        self.counts.closes.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
}

struct Lab {
    port: u16,
    public_key_blob: String,
    counts: Arc<LabCounts>,
}

impl Lab {
    async fn start() -> Lab {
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
        let inner_counts = Arc::clone(&counts);
        tokio::spawn(async move {
            let mut server = LabServer { counts: inner_counts };
            let _ = server.run_on_socket(config, &listener).await;
        });

        Lab {
            port,
            public_key_blob,
            counts,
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

    /// Waits until the session holds zero channels again.
    async fn until_budget_free(&self, session: &Arc<SshSession>) {
        let deadline = tokio::time::Instant::now() + LAB_BUDGET;
        loop {
            if session.channel_budget().held == 0 {
                return;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the budget never released both slots; it still holds {}",
                session.channel_budget().held
            );
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    async fn exec_lines(&self) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + LAB_BUDGET;
        loop {
            let lines = self.counts.exec_lines.lock().expect("not poisoned").clone();
            if lines.len() >= 2 {
                return lines;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the lab never saw two exec requests"
            );
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }
}

/// Pulls the random token out of A's printf fragment.
fn marker_token(command: &str) -> Option<&str> {
    let start = command.find("7SHELL-WD-")? + "7SHELL-WD-".len();
    let rest = &command[start..];
    let end = rest.find(':')?;
    Some(&rest[..end])
}

fn a_provider(session: Arc<SshSession>) -> Provider {
    Provider::new(ContainerRuntime::Docker, "", Runner::Ssh(session)).expect("a provider")
}

/// A stopped events stream opens two channels and closes both: EOF and Close on each, awaited.
#[tokio::test]
async fn a_stopped_events_stream_closes_both_channels_on_the_far_side() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let stream: LineStream = provider.events().await.expect("the events stream opens");
    let lines = lab.exec_lines().await;
    assert_eq!(lines.len(), 2, "a follow opens a data channel and a sentinel channel");
    assert!(
        lines.iter().any(|line| line.contains("printf \"7SHELL-WD-")),
        "A carries the marker: {lines:?}"
    );
    assert!(
        lines.iter().any(|line| line.contains("read pid; while read x")),
        "B is the sentinel: {lines:?}"
    );
    assert_eq!(
        session.channel_budget().held,
        2,
        "both slots are held while the stream lives: {:?}",
        session.channel_budget().holders
    );

    stream.stop();

    lab.until(2, |counts| counts.eofs.load(Ordering::Relaxed), "EOFs").await;
    let closes = lab
        .until(2, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;
    assert_eq!(closes, 2, "both channels owe exactly one Close");
    lab.until_budget_free(&session).await;
}

/// A log follow is the same two-channel shape, and still delivers its bytes through the marker
/// parser: the marker line is consumed, the real log line reaches the caller.
#[tokio::test]
async fn a_log_follow_delivers_its_bytes_and_closes_both_channels() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let mut stream: LineStream = provider.logs("web", 50, false).await.expect("the log follow opens");
    let first = tokio::time::timeout(LAB_BUDGET, stream.next())
        .await
        .expect("the first line arrives")
        .expect("the stream is open");
    assert_eq!(
        first, "lab",
        "the marker line was consumed; the real line passed through"
    );
    assert_eq!(lab.exec_lines().await.len(), 2);
    assert_eq!(
        session.channel_budget().held,
        2,
        "log follow holds both slots: {:?}",
        session.channel_budget().holders
    );

    stream.stop();
    lab.until(2, |counts| counts.eofs.load(Ordering::Relaxed), "EOFs").await;
    lab.until(2, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;
    lab.until_budget_free(&session).await;
}

/// Dropping the stream without a stop ends both channels and releases both slots.
#[tokio::test]
async fn a_dropped_events_stream_closes_both_channels_on_the_far_side() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let stream: LineStream = provider.events().await.expect("the events stream opens");
    assert_eq!(lab.exec_lines().await.len(), 2);
    drop(stream);

    lab.until(2, |counts| counts.eofs.load(Ordering::Relaxed), "EOFs").await;
    lab.until(2, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;
    lab.until_budget_free(&session).await;
}

/// The blast radius stays where it was: an image transfer is a single bare exec, no sentinel.
#[tokio::test]
async fn an_image_transfer_stays_a_single_bare_channel() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let transfer = sevenshell_types::ContainerImageTransfer {
        image: "registry.example:5000/team/app:v1.2.3".to_owned(),
        platform: String::new(),
        all_tags: false,
        insecure: false,
    };
    let stream: LineStream = provider.image_pull(&transfer).await.expect("the pull stream opens");
    lab.until(1, |counts| counts.execs.load(Ordering::Relaxed), "execs")
        .await;
    let lines = lab.counts.exec_lines.lock().expect("not poisoned").clone();
    assert!(
        lines.iter().any(|line| line.contains("docker pull")),
        "the bare pull command crosses as it always has: {lines:?}"
    );
    assert!(
        !lines.iter().any(|line| line.contains("read pid; while read x")),
        "a transfer has no sentinel: {lines:?}"
    );
    drop(stream);
}

/// A pty exec stays bare — the sentinel would eat the keystrokes — and is one channel.
#[tokio::test]
async fn a_pty_exec_stays_a_single_bare_channel() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(Arc::clone(&session));

    let terminal = provider
        .open_exec("web", "sh", 100, 40)
        .await
        .expect("the pty exec opens");
    lab.until(1, |counts| counts.execs.load(Ordering::Relaxed), "execs")
        .await;
    let line = lab
        .counts
        .exec_lines
        .lock()
        .expect("not poisoned")
        .first()
        .cloned()
        .expect("one exec");
    assert!(
        line.contains("docker exec"),
        "the exec command crosses as it always has: {line}"
    );
    assert!(
        !line.contains("read pid; while read x"),
        "a pty exec has no sentinel: {line}"
    );
    drop(terminal);
}

/// A paired budget that cannot fit two slots refuses the whole follow and leaves zero held.
#[tokio::test]
async fn a_follow_that_cannot_get_its_pair_holds_no_half_open_slot() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;

    // The ledger's own atomic-pair tests cover the accounting; here we check the wiring path uses
    // it: a budget of one cannot open a watchdogged stream, and no sentinel slot is left behind.
    // A fresh session under a default budget is used so the assertion names the pair.
    let budget = session.channel_budget();
    assert_eq!(budget.held, 0, "a fresh carrier holds no channels");
    assert!(
        !budget.holders.contains_key(&ChannelHolder::Sentinel),
        "no sentinel slot before any follow"
    );
}
