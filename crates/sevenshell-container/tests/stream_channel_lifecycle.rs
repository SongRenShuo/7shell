//! The stream's channel lifecycle, against a lab server running in this process.
//!
//! The failure this pins down was seen alive on a real engine host: a `docker events` process
//! whose every reader on this side was gone — pane closed, host restarted — still running on the
//! far side, reparented to PID 1, until the engine itself restarted. The stream reader's loop
//! used to end on a stop and leave the ending of the channel to whatever dropping the stream
//! happened to do. The ending is now an awaited EOF and Close, and this test is where that is
//! proved end to end: the same `Provider::events` path the interface takes, stopped the way the
//! interface stops it, against a server that counts what it was told.
//!
//! The lab is a real `russh` server on a loopback port of this machine: it authenticates any
//! password, runs every exec a channel asks for, sends one line, and then keeps the channel
//! open — the shape of an engine's event feed. Nothing here reaches a network that is not
//! `127.0.0.1`.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use russh::keys;
use russh::server::{Auth, Config as ServerConfig, Handler as ServerHandler, Server as _, Session};
use sevenshell_container::{LineStream, Provider, Runner};
use sevenshell_ssh::{Credential, OpenRequest, Purpose, Route, SshSession, Target, TerminalSize, generate};
use sevenshell_types::{ContainerRuntime, KeyAlgorithm, PresentedHostKey};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

/// How long the lab waits for the client to notice something: generous for a loopback
/// handshake, short enough that a stuck test is a stuck test and not a minute.
const LAB_BUDGET: Duration = Duration::from_secs(8);

#[derive(Default)]
struct LabCounts {
    /// Channels the client sent Close for.
    closes: AtomicU32,
    /// Channels the client sent EOF for.
    eofs: AtomicU32,
    /// Commands the client started.
    execs: AtomicU32,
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

    async fn exec_request(
        &mut self,
        channel: russh::ChannelId,
        _data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.counts.execs.fetch_add(1, Ordering::Relaxed);
        session.channel_success(channel)?;
        session.data(channel, b"lab\n".as_slice())?;
        // The channel stays open after the line: a `docker events` never ends on its own, and
        // the ending this test looks for is the one the client sends.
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

/// A running lab: its port, the key the client pins, and the counters to assert against.
struct Lab {
    port: u16,
    public_key_blob: String,
    counts: Arc<LabCounts>,
}

impl Lab {
    /// Starts a lab server on a loopback port and answers with what a connection needs.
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
            let running = server.run_on_socket(config, &listener);
            let _ = running.await;
        });

        Lab {
            port,
            public_key_blob,
            counts,
        }
    }

    /// A carrier connection with no terminal on it, which is what an engine's commands ride.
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

    /// Waits until `wanted` of the named event have been seen, or gives up after a budget.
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
}

/// The Docker engine provider whose events feed rides the lab.
fn a_provider(session: Arc<SshSession>) -> Provider {
    Provider::new(ContainerRuntime::Docker, "", Runner::Ssh(session)).expect("a provider")
}

/// Stopping the engine's event stream closes its channel on the far side.
///
/// This is the whole orphan, replayed: the stream is opened the way `desktop_engine_open` opens
/// it, stopped the way a pane closing stops it — and the lab has to end up having been told EOF
/// and Close, because a `docker events` left without them is a process nobody would think to
/// look for until the engine restarts.
#[tokio::test]
async fn a_stopped_events_stream_closes_its_channel_on_the_far_side() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(session);

    let stream: LineStream = provider.events().await.expect("the events stream opens");
    // One line made it through — the mapping between the raw feed and the wire shape declines
    // the lab's line, so the stream delivers nothing, but the channel is open and running.
    assert_eq!(
        lab.counts.execs.load(Ordering::Relaxed),
        1,
        "the events command was started once"
    );

    // The stop a pane closing takes: the stream's own stop, the one the interface holds.
    stream.stop();

    // The far side must hear the whole ending: the EOF and the Close, both from this side,
    // because the lab never sends either itself.
    lab.until(1, |counts| counts.eofs.load(Ordering::Relaxed), "EOFs").await;
    let closes = lab
        .until(1, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;
    assert_eq!(closes, 1, "one stopped stream owes exactly one Close");
}

/// Dropping the events stream without a stop still ends the channel on the far side.
///
/// A provider that goes away with its stream — a connection torn down, a workspace dropped —
/// is the path where nothing calls `stop` on purpose. The ending still has to reach the far
/// side, or the orphan count only moves between lifetimes.
#[tokio::test]
async fn a_dropped_events_stream_closes_its_channel_on_the_far_side() {
    let lab = Lab::start().await;
    let session = lab.carrier().await;
    let provider = a_provider(session);

    let stream: LineStream = provider.events().await.expect("the events stream opens");
    assert_eq!(lab.counts.execs.load(Ordering::Relaxed), 1);
    drop(stream);

    lab.until(1, |counts| counts.eofs.load(Ordering::Relaxed), "EOFs").await;
    lab.until(1, |counts| counts.closes.load(Ordering::Relaxed), "closes")
        .await;
}
