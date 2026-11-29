//! The connection: verify the key, authenticate, carry the terminal.
//!
//! The two rules this module exists to keep are both about order. The key from the exchange is
//! held against the accepted one inside the same connection that will authenticate, so there
//! is no version of "ask about a key, then connect anyway" that a caller could reach by
//! accident. And nothing is authenticated before that comparison has passed: the credential is
//! only touched after the connection is already known to be talking to the right machine.

use std::borrow::Cow;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use russh::client::{self, Config, DisconnectReason, Handle, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::{PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{Channel, ChannelMsg, ChannelReadHalf, ChannelWriteHalf, Disconnect, Preferred, SshId, kex};
use sevenshell_error::{ErrorCode, ShellError};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};

use crate::Purpose;
use crate::budget::{ChannelHolder, ChannelLedger, HeldChannel, HeldChannels, HeldPair, YieldHook};
use crate::pool::PoolInner;
use crate::route::{BoxedStream, Route, TunnelStream};
use sevenshell_types::PRODUCT_NAME;
use tokio::sync::Mutex as AsyncMutex;
use tokio::sync::mpsc;
use tokio::sync::mpsc::Sender;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::credential::load_private_key;
use crate::hostkey::{ExpectedKey, plain_key};
use crate::{ChannelEvent, Credential, OpenRequest, Target, TerminalSize};

/// How long `close` waits for the reader to publish its last event before it stops waiting.
///
/// The socket is already gone by then; the grace period is about letting the caller see the
/// terminal's final bytes, not about the connection.
const CLOSE_GRACE: Duration = Duration::from_secs(2);

/// How long stream opening waits for A's marker line before it gives up and closes both channels.
/// The marker is printed as soon as the child starts, so this only fires on a server that did not
/// run the command as asked.
const MARKER_WAIT: Duration = Duration::from_secs(10);

/// The longest a server's own words are kept in a `Closed` reason. An error is not a place for
/// a data dump.
const MAX_REASON_CHARS: usize = 200;

/// The handshake's error channel.
///
/// russh needs one error type of its own choosing, and this is it: either an envelope that is
/// already the right answer, or the protocol library's own error, which is classified once the
/// phase it came from is known.
#[derive(Debug)]
pub(crate) enum Failure {
    Envelope(ShellError),
    Transport(russh::Error),
}

impl From<russh::Error> for Failure {
    fn from(error: russh::Error) -> Self {
        Self::Transport(error)
    }
}

/// An open connection with a terminal on it.
///
/// Holding this holds the connection: the session task ends when the last handle to it is
/// dropped, so a caller that loses interest in a session should still call [`SshSession::close`]
/// — the server is told, the terminal ends, and the reader task stops.
pub struct SshSession {
    /// Keeps the connection's task running, and is the only way to send a disconnect.
    handle: Handle<KeyCheck>,
    /// Everything the terminal sends. Writing does not need the read half or a lock.
    ///
    /// Absent on a carrier: a connection opened only to carry another one has no terminal, and
    /// pretending otherwise would mean a `write` that goes nowhere.
    channel: Option<ChannelWriteHalf<Msg>>,
    /// The task forwarding the terminal's output. `close` waits for it to finish.
    reader: AsyncMutex<Option<JoinHandle<()>>>,
    /// Set by `close`, so the reader can tell a deliberate end from a lost connection.
    closing: Arc<AtomicBool>,
    pub(crate) host: String,
    pub(crate) port: u16,
    /// The sessions this one runs over, kept alive for exactly as long as it lives.
    ///
    /// A connection opened over a channel dies with the connection carrying it, so dropping these
    /// would quietly kill this session. They are held rather than read.
    pub(crate) upstream: Vec<Arc<SshSession>>,
    /// The remote forwards waiting for their connections, keyed by the port the far side bound.
    ///
    /// A connection to a port the server is remote-forwarding arrives as a channel the *server*
    /// opens here, and the handler is where channels arrive. This map is the handoff between the
    /// two: [`forward_remote`](crate::route) puts a sender under its bound port, the handler looks
    /// the arriving channel's port up and passes the channel through, and a port with no entry is
    /// refused — nothing on this connection asked for it.
    pub(crate) remote_accepts: Arc<Mutex<HashMap<u16, mpsc::Sender<Channel<Msg>>>>>,
    /// The channel budget this connection keeps: who holds how many, and whether one more may
    /// open. Every session channel this side opens is counted here, and an open that would cross
    /// the ceiling is refused before the server ever sees it.
    ledger: Arc<ChannelLedger>,
    /// The carrier pool this connection belongs to, when it was born into one.
    ///
    /// Held as a weak link: the pool owns its carriers, and a session outliving its pool — a
    /// consumer's last handle, a carrier the pool closed — must not hold the pool open behind
    /// it. Every channel open consults the link; when it answers, the open is placed on the
    /// carrier of that pool with the most room rather than on this connection by default.
    pool: Mutex<Weak<PoolInner>>,
    /// The slot the terminal's own channel holds, when this connection opened as a terminal. The
    /// ledger counts it like any other, and it is released when the connection ends.
    _terminal_held: Option<HeldChannel>,
}

impl SshSession {
    /// The host and port this connection is on, for messages that name where the problem is.
    pub fn peer(&self) -> (&str, u16) {
        (&self.host, self.port)
    }

    /// How full this connection's channel budget is, and who is holding the rest.
    ///
    /// A caller about to open several streams — a merged log view is the one that does — reads
    /// this first and opens as many as there is room for, instead of walking into refusals.
    pub fn channel_budget(&self) -> HeldChannels {
        self.ledger.snapshot()
    }

    /// Joins the connection to a carrier pool: from here on, its channel opens are placed on
    /// whichever carrier of that pool has the most room — including another connection entirely.
    ///
    /// Called by the pool itself, once, on the connection it just opened. The events stream
    /// stays out of the arrangement by the routing's own rule: it is placed on the connection it
    /// was asked on, whatever the pool says, and the pool never grows for one.
    pub(crate) fn join_pool(&self, pool: &Arc<PoolInner>) {
        if let Ok(mut slot) = self.pool.lock() {
            *slot = Arc::downgrade(pool);
        }
    }

    /// The pool this connection belongs to, when it was born into one and it is still alive.
    pub(crate) fn joined_pool(&self) -> Option<Arc<PoolInner>> {
        self.pool.lock().ok().and_then(|pool| pool.upgrade())
    }

    /// Registers the connection's events stream yield hook, or clears it.
    ///
    /// The hook is the events stream's own stop, provided by whoever owns the stream: when a
    /// later open would cross the budget and the events stream is the cheapest holder, the
    /// budget closes the stream through this hook and gives its slot to the new ask. One
    /// connection follows at most one events stream, so one slot holds the hook.
    pub fn set_events_yield_hook(&self, hook: Option<YieldHook>) {
        self.ledger.set_yield_hook(hook);
    }

    /// Takes a budget slot for `holder`, or refuses with the budget envelope.
    ///
    /// Every session channel open goes through here before it goes through the wire, so the
    /// count and the server's view stay one decision apart.
    pub(crate) async fn acquire_channel(&self, holder: ChannelHolder, what: &str) -> Result<HeldChannel, ShellError> {
        self.ledger.acquire(holder, &self.host, self.port, what).await
    }

    /// Takes both budget slots a watchdogged stream needs, or refuses with the budget envelope.
    pub(crate) async fn acquire_channel_pair(&self, holder: ChannelHolder, what: &str) -> Result<HeldPair, ShellError> {
        self.ledger.acquire_pair(holder, &self.host, self.port, what).await
    }

    /// Verifies the host key, authenticates, and opens a shell channel with a pty.
    ///
    /// Output arrives on `events`; the channel closes when the sender is dropped or the server
    /// closes it. Exactly one [`ChannelEvent::Closed`] is sent, last, so a caller that waits on
    /// the receiver always learns that the session ended.
    pub async fn open(request: OpenRequest, events: Sender<ChannelEvent>) -> Result<Self, ShellError> {
        let host = request.target.host.clone();
        let port = request.target.port;
        let timeout = request.timeout;

        // One budget for the whole open, not one per step: a server that accepts the socket and
        // then stalls in the key exchange has to hit the same limit as one that never answers.
        match tokio::time::timeout(timeout, open_connection(request, events)).await {
            Ok(result) => result,
            Err(_) => Err(ShellError::ssh_timeout(&host, port, whole_seconds(timeout))),
        }
    }

    /// Bytes for the terminal.
    ///
    /// What one call is given is sent in order; arranging the order *between* calls is the
    /// caller's, because a keystroke and a paste are one call each in the order the person
    /// made them and nothing here can know that order better.
    pub async fn write(&self, data: &[u8]) -> Result<(), ShellError> {
        if data.is_empty() {
            return Ok(());
        }
        self.terminal()?
            .data_bytes(data.to_vec())
            .await
            .map_err(|error| self.channel_failure("the terminal could not be written to", &error))
    }

    /// The terminal channel, or an explanation that this connection is carrying something else.
    fn terminal(&self) -> Result<&ChannelWriteHalf<Msg>, ShellError> {
        self.channel.as_ref().ok_or_else(|| {
            ShellError::app_internal(format!(
                "{}:{} was opened as a carrier, not a terminal",
                self.host, self.port
            ))
        })
    }

    /// Tells the server the terminal changed size, so the programs inside it redraw.
    pub async fn resize(&self, columns: u32, rows: u32) -> Result<(), ShellError> {
        // The pixel fields stay zero: they are for graphics terminals, and a character
        // terminal has no pixels to report.
        self.terminal()?
            .window_change(columns, rows, 0, 0)
            .await
            .map_err(|error| self.channel_failure("the terminal could not be resized", &error))
    }

    /// Ends the terminal and the connection.
    ///
    /// Every step runs even when an earlier one failed: the point is that nothing is left open,
    /// and the first failure is reported because a failure here means the connection was
    /// already unusable, not that something is still running.
    pub async fn close(&self) -> Result<(), ShellError> {
        self.closing.store(true, Ordering::Relaxed);

        let mut outcome = Ok(());
        if let Some(channel) = &self.channel {
            keep_first(
                &mut outcome,
                channel
                    .eof()
                    .await
                    .map_err(|error| self.channel_failure("the terminal could not be ended", &error)),
            );
            keep_first(
                &mut outcome,
                channel
                    .close()
                    .await
                    .map_err(|error| self.channel_failure("the channel could not be closed", &error)),
            );
        }
        keep_first(
            &mut outcome,
            self.handle
                .disconnect(Disconnect::ByApplication, "", "en")
                .await
                .map_err(|error| self.channel_failure("the connection could not be closed", &error)),
        );

        if let Some(reader) = self.reader.lock().await.take() {
            let abort = reader.abort_handle();
            if tokio::time::timeout(CLOSE_GRACE, reader).await.is_err() {
                // The connection is already down, so a reader still waiting on it is waiting
                // for something that will not come.
                abort.abort();
            }
        }
        outcome
    }

    /// Opens a session channel with nothing requested on it, under the budget.
    ///
    /// The thing that is asked for next is what makes a channel a terminal, an sftp subsystem or a
    /// command; the channel itself is the same, so it is opened in one place. The budget slot is
    /// taken before the open is sent — a refusal here never reaches the server — and handed back
    /// beside the channel, because the slot is held exactly as long as the channel is.
    ///
    /// Where the channel goes is the routing's decision, not this connection's by default. A
    /// connection that joined a pool has its asks placed on the carrier of that pool with the
    /// most room, which is how one connection's channel ceiling stops being the ceiling of the
    /// features behind it. An events ask never moves, whatever the pool says.
    pub(crate) async fn open_session_channel_for(
        &self,
        what: &str,
        holder: ChannelHolder,
    ) -> Result<OpenedChannel, ShellError> {
        let what = &format!("a channel for {what}");
        let (carrier, held) = match self.choose_carrier(holder, what).await? {
            CarrierChoice::Here(held) => (None, held),
            CarrierChoice::Routed(session, held) => (Some(session), held),
        };
        let target = carrier.as_deref().unwrap_or(self);
        match open_session_channel_on(target, what).await {
            Ok(channel) => Ok(OpenedChannel { channel, held }),
            Err(error) => {
                // The slot goes with the failed open — the drop releases it — and the ask is
                // placed again where the routing now says.
                drop(held);
                // The server's own refusal is about slots, and sending the open again meets the
                // same answer. Anything else means the connection itself is gone: a carrier of
                // the pool is marked down so routing stops choosing it, and the ask is placed
                // once more — on a live sibling, or on the connection the pool refills the dead
                // slot with. A connection outside a pool has nowhere else to go.
                if error.code() == ErrorCode::SshChannelRefused {
                    return Err(error);
                }
                let Some(pool) = target.joined_pool() else {
                    return Err(error);
                };
                pool.mark_down(target);
                match self.choose_carrier(holder, what).await? {
                    CarrierChoice::Routed(session, held) => {
                        let channel = open_session_channel_on(&session, what).await?;
                        Ok(OpenedChannel { channel, held })
                    }
                    // The retry landed back here — the pool had no other carrier and no refill
                    // came off within the ask. The first failure is the honest answer.
                    CarrierChoice::Here(_) => Err(error),
                }
            }
        }
    }

    /// Where a channel this connection is asked for goes: on this connection, or on a sibling
    /// carrier the pool picks.
    async fn choose_carrier(&self, holder: ChannelHolder, what: &str) -> Result<CarrierChoice, ShellError> {
        // The events stream never leaves the connection it was asked on, and the pool neither
        // routes it nor grows for it: at most one events stream rides each carrier, its yield
        // hook and its slot live on the same ledger, and a pool does not multiply events
        // streams by spreading them. Every other channel a pooled connection takes is placed by
        // the pool — on this connection when it has the room, on the sibling with more room
        // when it does not, on a fresh connection when none of them does.
        let Some(pool) = (holder != ChannelHolder::Events).then(|| self.joined_pool()).flatten() else {
            let held = self.ledger.acquire(holder, &self.host, self.port, what).await?;
            return Ok(CarrierChoice::Here(held));
        };
        let (session, held) = PoolInner::acquire(&pool, holder, what).await?;
        Ok(CarrierChoice::Routed(session, held))
    }

    /// Opens a subsystem channel — `sftp`, in practice — and hands it over as a byte stream.
    ///
    /// A subsystem is a program the server runs for the life of the channel, so it goes on a
    /// channel of its own: a file browser and a terminal can share one connection without either
    /// seeing the other's traffic. A request that is refused closes the channel before the error
    /// travels, because the stream the caller would have held is the thing that closes it.
    pub async fn open_subsystem_stream(&self, name: &str) -> Result<BoxedStream, ShellError> {
        let OpenedChannel { mut channel, held } = self.open_session_channel_for(name, ChannelHolder::Exec).await?;

        // A reply is asked for so a server without the subsystem says so, instead of the caller
        // waiting for output that will never come.
        if let Err(error) = channel.request_subsystem(true, name.to_owned()).await {
            let error = self.channel_failure(&format!("the server refused the {name} subsystem"), &error);
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }

        Ok(Box::new(GuardedStream::new(channel, held, Early::default())))
    }

    /// Opens a command as a stream that can be written to as well as read from.
    ///
    /// [`exec`](Self::exec) is the same channel with both ends collected into a value; a protocol
    /// that answers a record with a record needs the conversation instead. Nothing about the
    /// channel differs — it is a session channel with one command on it — so it is opened here,
    /// beside the other channel shapes, and handed over as bytes. A start that is refused closes
    /// the channel, for the same reason a refused subsystem does.
    ///
    /// The `holder` names the feature that will hold the channel for its life — a log follow, the
    /// engine's events, a tar listing — because the budget's diagnostics speak in those words.
    ///
    /// The stream keeps the channel's write half, which is what makes its [`close`](TunnelStream::close)
    /// real: a long-lived command — `docker events` is the one that was seen alive on the far
    /// side after every reader of it was gone — ends when this side sends EOF and Close, and that
    /// send is an awaited call, not whatever a drop happens to do.
    pub async fn open_exec_stream(&self, command: &str, holder: ChannelHolder) -> Result<BoxedStream, ShellError> {
        let OpenedChannel { mut channel, held } = self.open_session_channel_for("a command", holder).await?;
        if let Err(error) = channel.exec(true, command.to_owned()).await {
            let error = self.channel_failure(&format!("`{command}` could not be started"), &error);
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }

        let mut early = Early::default();
        if let Err(error) = await_command_reply(&mut channel, self, "the command", &mut early).await {
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }
        Ok(Box::new(GuardedStream::new(channel, held, early)))
    }

    /// Opens a long-lived follow stream with a dual-channel watchdog.
    ///
    /// Two exec channels on this connection: A runs the inner command under
    /// [`watchdog::data_command`] and prints a random-token marker carrying the child PID; B runs
    /// [`watchdog::sentinel_command`] and lives for the stream's whole life. This method parses
    /// A's marker (forwarding every other byte) and writes the PID to B *synchronously before*
    /// handing the stream to the caller — the handoff window in which the client could die before
    /// B learns the PID is kept as small as the wire allows. From then on B is never written to
    /// again; its end — a graceful EOF+Close, a client SIGKILL, a TCP RST, or sshd's own death — is
    /// what kills the child by PID.
    ///
    /// Both channels share one atomic pair of budget slots and both get the same EOF+Close
    /// discipline on every stop path, via [`WatchdoggedStream::close`].
    pub async fn open_watchdogged_stream(&self, inner: &str, holder: ChannelHolder) -> Result<BoxedStream, ShellError> {
        use crate::watchdog;

        let token = watchdog::random_token();
        let data_command = watchdog::data_command(inner, &token);
        let sentinel_command = watchdog::sentinel_command();

        let WatchdoggedChannels {
            data: mut data_channel,
            sentinel: mut sentinel_channel,
            pair,
        } = self
            .open_watchdogged_channel_pair("a watchdogged stream", holder)
            .await?;
        // The pair's two slots are moved (never cloned) into the two halves that own them: the
        // budget releases a slot on first drop, so a clone dropped early would release it while
        // the stream still held the channel.
        let HeldPair {
            data: data_held,
            sentinel: sentinel_held,
        } = pair;

        // Open B first and get its acknowledgement: the sentinel must be alive and listening
        // before A's child could possibly need killing.
        if let Err(error) = sentinel_channel.exec(true, sentinel_command.clone()).await {
            let error = self.channel_failure("`the sentinel` could not be started", &error);
            close_channel_quietly(&mut data_channel).await;
            close_channel_quietly(&mut sentinel_channel).await;
            drop(data_held);
            drop(sentinel_held);
            return Err(error);
        }
        let mut sentinel_early = Early::default();
        if let Err(error) = await_command_reply(&mut sentinel_channel, self, "the sentinel", &mut sentinel_early).await
        {
            close_channel_quietly(&mut data_channel).await;
            close_channel_quietly(&mut sentinel_channel).await;
            drop(data_held);
            drop(sentinel_held);
            return Err(error);
        }

        // Open A with the marker command. Its early output may already contain the marker.
        if let Err(error) = data_channel.exec(true, data_command.clone()).await {
            let error = self.channel_failure("`the stream command` could not be started", &error);
            close_channel_quietly(&mut data_channel).await;
            close_channel_quietly(&mut sentinel_channel).await;
            drop(data_held);
            drop(sentinel_held);
            return Err(error);
        }
        let mut data_early = Early::default();
        if let Err(error) = await_command_reply(&mut data_channel, self, "the stream command", &mut data_early).await {
            close_channel_quietly(&mut data_channel).await;
            close_channel_quietly(&mut sentinel_channel).await;
            drop(data_held);
            drop(sentinel_held);
            return Err(error);
        }

        // The PID A printed travels to the waiter through a oneshot, so this method can write it
        // to B before returning. The reader consumes exactly the marker line and forwards all
        // other bytes in order.
        let (pid_sender, pid_receiver) = oneshot::channel::<u32>();
        let (mut data_stream, reader) =
            GuardedStream::new_with_marker(data_channel, data_held, data_early, token.clone(), pid_sender);

        // The window: wait for the marker, then write the PID to B as B's first and only data
        // message. If A's child died before printing a marker, the marker task still reports an
        // error below and both channels are closed. The wait is bounded so a command that never
        // prints (a server that mis-exec'd) cannot hang stream opening forever.
        let pid = match tokio::time::timeout(MARKER_WAIT, pid_receiver).await {
            Ok(Ok(pid)) => pid,
            Ok(Err(_)) => {
                data_stream.close().await;
                close_channel_quietly(&mut sentinel_channel).await;
                drop(sentinel_held);
                return Err(ShellError::ssh_channel_failed(
                    &self.host,
                    self.port,
                    "the stream command ended before it reported its process id",
                ));
            }
            Err(_) => {
                data_stream.close().await;
                close_channel_quietly(&mut sentinel_channel).await;
                drop(sentinel_held);
                return Err(ShellError::ssh_channel_failed(
                    &self.host,
                    self.port,
                    "timed out waiting for the stream command's process id",
                ));
            }
        };

        // TEST-ONLY delay at the residual-window seam. Compiled only when the `test-window-hook`
        // Cargo feature is enabled (never in a shipped build), and a no-op unless a test armed it.
        #[cfg(feature = "test-window-hook")]
        crate::test_hooks::delay_before_pid_write().await;

        // B's one data message, written now and never again.
        if let Err(error) = sentinel_channel
            .data_bytes(watchdog::sentinel_handoff(pid).into_bytes())
            .await
        {
            let error = self.channel_failure("the sentinel could not be given the process id", &error);
            data_stream.close().await;
            close_channel_quietly(&mut sentinel_channel).await;
            drop(sentinel_held);
            return Err(error);
        }

        // TEST-ONLY delay at the gate-write seam: off by default, behind a feature never enabled
        // in a shipped build. Lets the window lab kill the client after the PID write but before
        // A's gate is released.
        #[cfg(feature = "test-window-hook")]
        crate::test_hooks::delay_before_gate_write().await;

        // Release A's gate now that B holds the PID. This is A's first and only data message: the
        // exec channel's write side is never used for stream data, so the byte cannot eat output.
        // If it fails the connection is already gone; end A and B so neither outlives the client.
        if let Err(error) = data_stream
            .writer
            .write_all(watchdog::GATE_BYTE)
            .await
            .map_err(russh::Error::from)
        {
            let error = self.channel_failure("the stream command's gate could not be released", &error);
            data_stream.close().await;
            close_channel_quietly(&mut sentinel_channel).await;
            drop(sentinel_held);
            return Err(error);
        }

        let stream = WatchdoggedStream::new(data_stream, sentinel_channel, reader, sentinel_held);
        Ok(Box::new(stream))
    }

    /// Opens a channel to a host as it is seen from the far side of this connection.
    ///
    /// This is the primitive a jump host and a forward are both built from, so it lives here
    /// rather than in the module that uses it, next to the handle it needs.
    pub(crate) async fn open_direct_tcpip_channel(&self, host: &str, port: u16) -> Result<Channel<Msg>, ShellError> {
        self.handle
            .channel_open_direct_tcpip(host.to_owned(), u32::from(port), "127.0.0.1".to_owned(), 0)
            .await
            .map_err(|error| self.channel_failure(&format!("a channel to {host}:{port} could not be opened"), &error))
    }

    /// Asks the far side to listen on `host:port` for a remote forward, and answers the port it
    /// actually bound — which is not the one asked for when the caller said zero.
    pub(crate) async fn request_remote_listen(&self, host: &str, port: u16) -> Result<u16, ShellError> {
        let bound = self
            .handle
            .tcpip_forward(host, u32::from(port))
            .await
            .map_err(|error| {
                self.channel_failure(&format!("the far side would not listen on {host}:{port}"), &error)
            })?;
        u16::try_from(bound)
            .map_err(|_| ShellError::app_internal(format!("the far side named a port outside the range: {bound}")))
    }

    /// Takes the far side's listener back down.
    ///
    /// The request has a reply waited on: stopping a forward without this would leave the port
    /// open on the server long after the interface has said it stopped, which is the one state a
    /// person reading the forwards list would be misled by.
    pub(crate) async fn retract_remote_listen(&self, host: &str, port: u16) {
        let _ = self.handle.cancel_tcpip_forward(host, u32::from(port)).await;
    }

    /// The failure shape for everything that happens on an established session.
    pub(crate) fn channel_failure(&self, what: &str, error: &russh::Error) -> ShellError {
        channel_failure(&self.host, self.port, what, error)
    }
}

/// Where a channel ask was placed: on the connection that took it, or on a sibling carrier.
enum CarrierChoice {
    /// This connection holds the slot. The ask either arrived on a connection outside a pool,
    /// or was an events ask — which never leaves the connection it was asked on.
    Here(HeldChannel),
    /// A carrier of the pool holds the slot, and the channel opens there. The `Arc` is the
    /// pool's own handle to the carrier, which may be this connection.
    Routed(Arc<SshSession>, HeldChannel),
}

/// Where a watchdogged stream's channel *pair* was placed. Both channels always go to the same
/// carrier, so the sentinel shares the data channel's connection and sshd session.
enum CarrierChoicePair {
    /// This connection holds both slots.
    Here(HeldPair),
    /// A pool carrier holds both slots and opens both channels there.
    Routed(Arc<SshSession>, HeldPair),
}

/// A session channel that is open, with the budget slot riding on it.
///
/// The carrier the channel was placed on is part of the answer only as the slot is: everything
/// else about the channel behaves the same whichever connection opened it, and the peer in its
/// errors is the pool's shared host and port — a pool is one `host:port:auth` by definition.
pub(crate) struct OpenedChannel {
    pub channel: Channel<Msg>,
    pub held: HeldChannel,
}

/// Opens the session channel itself, on whichever carrier the routing chose.
async fn open_session_channel_on(carrier: &SshSession, what: &str) -> Result<Channel<Msg>, ShellError> {
    carrier
        .handle
        .channel_open_session()
        .await
        .map_err(|error| carrier.channel_failure(&format!("a channel for {what} could not be opened"), &error))
}

/// Where a watchdogged stream's pair goes. The events stream never leaves its connection; every
/// other holder is placed by the pool, exactly as a single channel is — but the pair is taken
/// atomically from one carrier's ledger, never one slot here and one there.
impl SshSession {
    async fn choose_carrier_pair(&self, holder: ChannelHolder, what: &str) -> Result<CarrierChoicePair, ShellError> {
        let Some(pool) = (holder != ChannelHolder::Events).then(|| self.joined_pool()).flatten() else {
            let pair = self.acquire_channel_pair(holder, what).await?;
            return Ok(CarrierChoicePair::Here(pair));
        };
        let (session, pair) = PoolInner::acquire_pair(&pool, holder, what).await?;
        Ok(CarrierChoicePair::Routed(session, pair))
    }

    /// Opens the two session channels of a watchdogged stream on one carrier, under one atomic
    /// pair of budget slots. If either open fails, both slots are released, so a half-open stream
    /// is never left holding a session on the server.
    pub(crate) async fn open_watchdogged_channel_pair(
        &self,
        what: &str,
        holder: ChannelHolder,
    ) -> Result<WatchdoggedChannels, ShellError> {
        let what = &format!("a channel for {what}");
        let (carrier, pair) = match self.choose_carrier_pair(holder, what).await? {
            CarrierChoicePair::Here(pair) => (None, pair),
            CarrierChoicePair::Routed(session, pair) => (Some(session), pair),
        };
        let target = carrier.as_deref().unwrap_or(self);
        let data = match open_session_channel_on(target, what).await {
            Ok(channel) => channel,
            Err(error) => {
                drop(pair);
                return Err(error);
            }
        };
        let sentinel = match open_session_channel_on(target, what).await {
            Ok(channel) => channel,
            Err(error) => {
                drop(data);
                drop(pair);
                return Err(error);
            }
        };
        Ok(WatchdoggedChannels { data, sentinel, pair })
    }
}

/// The two raw channels of a watchdogged stream, with their atomic pair of budget slots.
pub(crate) struct WatchdoggedChannels {
    pub data: Channel<Msg>,
    pub sentinel: Channel<Msg>,
    pub pair: HeldPair,
}

/// Opens the connection and its terminal, in the order the security model requires.
async fn open_connection(request: OpenRequest, events: Sender<ChannelEvent>) -> Result<SshSession, ShellError> {
    let OpenRequest {
        target,
        credential,
        terminal_type,
        keepalive_seconds,
        forward_agent,
        timeout,
        expected_host_key,
        size,
        route,
        purpose,
    } = request;

    // The hops have to be held by the session this opens: it dies when they do.
    let upstream = route.upstream();

    // The one credential this build has no path for, refused before a socket is opened: a caller
    // that asked for Pageant gets an answer naming it rather than a connection that fails for
    // reasons of its own. The agent itself is *not* refused here — it is a credential this build
    // can use, and whether the machine has one is answered during authentication, where the
    // message can say so.
    let credential = match credential {
        Credential::Pageant => return Err(ShellError::app_unsupported("Pageant authentication")),
        other => other,
    };

    let ending: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    // Shared with the handler, which decides whether a channel the server opens for the agent is
    // bridged to this machine's agent. Set below, once the session channel exists.
    let agent_forwarding = Arc::new(AtomicBool::new(false));
    // Shared with the handler, which hands the server's forward connections to whichever tunnel
    // asked for that port. Empty until a remote forward opens, and refused while it stays empty.
    let remote_accepts: Arc<Mutex<HashMap<u16, mpsc::Sender<Channel<Msg>>>>> = Arc::new(Mutex::new(HashMap::new()));
    let check = KeyCheck {
        expected: ExpectedKey::new(&expected_host_key.key_type, &expected_host_key.public_key),
        host: target.host.clone(),
        port: target.port,
        ending: Arc::clone(&ending),
        agent_forwarding: Arc::clone(&agent_forwarding),
        remote_accepts: Arc::clone(&remote_accepts),
    };

    // A route through a hop is the same handshake on a different stream: the channel behaves like
    // a socket, so nothing below this point knows the difference.
    let config = client_config(keepalive_seconds);
    let attempt = match &route {
        Route::Direct => client::connect(config, (target.host.as_str(), target.port), check).await,
        Route::Through { hop, host, port } => match hop.open_tunnel_stream(host, *port).await {
            Ok(stream) => client::connect_stream(config, stream, check).await,
            Err(error) => return Err(error),
        },
    };

    let mut handle = match attempt {
        Ok(handle) => handle,
        Err(failure) => return Err(failure_envelope(&target.host, target.port, timeout, failure)),
    };

    authenticate(&mut handle, &target, &credential).await?;
    // The secret has done its work. Nothing past this point is worth a copy of it.
    drop(credential);

    let closing = Arc::new(AtomicBool::new(false));
    // The budget is a fact about this connection alone, created before any channel of its own is
    // opened so the terminal's channel is counted like every later one.
    let ledger = Arc::new(ChannelLedger::default());
    let terminal_held =
        match purpose {
            Purpose::Carrier => None,
            Purpose::Terminal => Some(ledger.try_acquire(ChannelHolder::Pty).ok_or_else(|| {
                ledger.refusal(&target.host, target.port, "a session channel for the terminal", None)
            })?),
        };
    let (channel, reader) = match purpose {
        Purpose::Carrier => (None, None),
        Purpose::Terminal => {
            let mut channel = handle
                .channel_open_session()
                .await
                .map_err(|error| target_channel_failure(&target, "a session channel could not be opened", &error))?;
            if let Err(error) = request_terminal(&mut channel, &target, &terminal_type, size, &events).await {
                // The pty or the shell was refused: the channel is open but produces nothing, so
                // it is closed here rather than left to hold a session slot on the server.
                close_channel_quietly(&mut channel).await;
                return Err(error);
            }

            if forward_agent {
                // Asked with `want_reply: false`, the way the ssh command line asks: a server that
                // does not forward the agent simply does not, and there is nothing useful to say to
                // whoever is opening a terminal about it.
                if let Err(error) = channel.agent_forward(false).await {
                    let error = target_channel_failure(&target, "the agent could not be offered", &error);
                    close_channel_quietly(&mut channel).await;
                    return Err(error);
                }
                agent_forwarding.store(true, Ordering::Relaxed);
            }

            let (reading, writing) = channel.split();
            let reader = spawn_reader(reading, events, Arc::clone(&ending), Arc::clone(&closing));
            (Some(writing), Some(reader))
        }
    };

    Ok(SshSession {
        handle,
        channel,
        reader: AsyncMutex::new(reader),
        closing,
        host: target.host,
        port: target.port,
        upstream,
        remote_accepts,
        ledger,
        pool: Mutex::new(Weak::new()),
        _terminal_held: terminal_held,
    })
}

/// Carries one agent connection between the far side and the agent on this machine.
///
/// One task per channel, and a channel per connection the far side wants to make: an agent is
/// asked for one signature at a time over a fresh connection, which is why the bytes can simply be
/// copied in both directions and nothing here has to understand the protocol.
fn bridge_to_agent(channel: Channel<Msg>) {
    tokio::spawn(async move {
        // The socket rather than a client: what crosses is the agent protocol itself, and copying
        // the bytes means this build never has to understand a message of it — which is also how it
        // stays true that no key material passes through here.
        let Ok(mut agent) = crate::agent::environment_agent_stream().await else {
            // No agent on this machine, or none this build can reach: the far side is left with a
            // channel that closes, which is what an agent that is not there does anyway.
            return;
        };

        let mut remote = channel.into_stream();
        let _ = tokio::io::copy_bidirectional(&mut remote, &mut agent).await;
    });
}

/// The algorithm preferences one connection runs under.
///
/// russh's default is the modern set. It implements the NIST ECDH exchanges but leaves them out of
/// that set, which leaves a switch whose only key exchange is `ecdh-sha2-nistp*` with no common
/// algorithm. Appending the three curves after the modern ones gives that hardware a fallback
/// without moving a modern server off Curve25519 or the ML-KEM hybrid. The `ext-info` and strict-KEX
/// names are not algorithms: they stay after every real one, as russh's default has them.
pub(crate) fn preferred_algorithms() -> Preferred {
    let mut algorithms = Preferred::DEFAULT.kex.to_vec();
    let extensions = algorithms
        .iter()
        .position(|name| *name == kex::EXTENSION_SUPPORT_AS_CLIENT)
        .unwrap_or(algorithms.len());
    algorithms.splice(
        extensions..extensions,
        [
            kex::ECDH_SHA2_NISTP256,
            kex::ECDH_SHA2_NISTP384,
            kex::ECDH_SHA2_NISTP521,
        ],
    );
    Preferred {
        kex: Cow::Owned(algorithms),
        ..Preferred::DEFAULT
    }
}

/// The configuration one connection runs under.
///
/// Keep-alives are what stop a firewall in the path from quietly dropping an idle session, so
/// they go out on the interval the caller named; zero means the caller does not want the
/// connection held open and none are sent. The inactivity timeout stays off: a terminal that
/// has shown nothing for an hour is exactly what this is for.
pub(crate) fn client_config(keepalive_seconds: u16) -> Arc<Config> {
    Arc::new(Config {
        // The banner names the product, so an administrator reading `sshd` logs can see which
        // client connected.
        client_id: SshId::Standard(Cow::Owned(format!(
            "SSH-2.0-{PRODUCT_NAME}_{}",
            env!("CARGO_PKG_VERSION")
        ))),
        nodelay: true,
        inactivity_timeout: None,
        keepalive_interval: (keepalive_seconds > 0).then(|| Duration::from_secs(u64::from(keepalive_seconds))),
        preferred: preferred_algorithms(),
        ..Config::default()
    })
}

/// The budget in whole seconds, for the one message that reports it.
///
/// Rounded up and never zero: a caller who allowed a fraction of a second did not allow none,
/// and a message that says "after 0 seconds" reads like a bug.
pub(crate) fn whole_seconds(timeout: Duration) -> u64 {
    let seconds = timeout.as_secs();
    if timeout.subsec_nanos() > 0 {
        seconds.saturating_add(1)
    } else {
        seconds
    }
    .max(1)
}

/// Names why a connection could not be opened, in the vocabulary the caller reads.
pub(crate) fn failure_envelope(host: &str, port: u16, timeout: Duration, failure: Failure) -> ShellError {
    match failure {
        // Already an answer: the key did not match, or the server offered something this
        // build does not carry.
        Failure::Envelope(envelope) => envelope,
        Failure::Transport(error) => match error {
            // A name that does not resolve, a port nobody listens on, a network with no route:
            // the same sentence to the person reading it.
            russh::Error::IO(source) => ShellError::ssh_unreachable(host, port, source.to_string()),
            // The library has its own clocks for steps this crate does not time itself.
            russh::Error::ConnectionTimeout | russh::Error::KeepaliveTimeout | russh::Error::InactivityTimeout => {
                ShellError::ssh_timeout(host, port, whole_seconds(timeout))
            }
            // Only reachable if a key was refused without saying which one; the connection was
            // still refused over the key it presented, and nothing was sent.
            russh::Error::UnknownKey => ShellError::ssh_host_key_mismatch(host, port, "unknown"),
            // The host was reached but no session came of it — a closed door, a server that
            // does not speak SSH, or no algorithm both ends know. "Unreachable" is the code for
            // that, and it keeps the honest statement that no credential was offered.
            other => ShellError::ssh_unreachable(host, port, other.to_string()),
        },
    }
}

/// The failure shape for everything that happens on an established session, when the caller
/// holds the target rather than the session.
fn target_channel_failure(target: &Target, what: &str, error: &russh::Error) -> ShellError {
    channel_failure(&target.host, target.port, what, error)
}

/// The failure shape for a request on a connection that is up, classified once.
///
/// A server refusing the channel *open* is a different answer from every other channel failure:
/// it means the connection's session slots are occupied — OpenSSH answers an exhausted
/// `MaxSessions` with "administratively prohibited", often reading "no more sessions" — and the
/// same request sent again immediately meets the same refusal. That answer travels under its own
/// code so callers back off instead of retrying into the wall.
fn channel_failure(host: &str, port: u16, what: &str, error: &russh::Error) -> ShellError {
    match error {
        russh::Error::ChannelOpenFailure(reason) => ShellError::ssh_channel_refused(
            host,
            port,
            format!(
                "{what}: the server refused to open the channel ({}); its session slots for this \
                 connection are in use, and channels not closed by this side keep the slots occupied",
                reason.description()
            ),
        ),
        other => ShellError::ssh_channel_failed(host, port, format!("{what}: {other}")),
    }
}

/// Closes a channel this side opened, without waiting for anything.
///
/// russh's `Channel` sends nothing when dropped, so a channel that is abandoned on a timeout or
/// an error path would leave the server holding a session slot until the connection dies — which
/// is how a sampling loop eats a server's `MaxSessions`. Every path that stops reading a channel
/// it opened closes it here, and the errors are deliberately dropped: a close that cannot be sent
/// means the connection is already gone, and there is nothing left on it to leak.
pub(crate) async fn close_channel_quietly(channel: &mut Channel<Msg>) {
    let _ = channel.eof().await;
    let _ = channel.close().await;
}

/// Keeps the first failure of a teardown and carries on with the rest of it.
fn keep_first(outcome: &mut Result<(), ShellError>, step: Result<(), ShellError>) {
    if let (true, Err(error)) = (outcome.is_ok(), step) {
        *outcome = Err(error);
    }
}

/// A channel handed over as a byte stream, with the budget slot riding on it and the close this
/// side owes kept within reach.
///
/// The shape is the terminal's ([`PtyExecChannel`]): the write half stays in the handle, so
/// ending the channel from this side — EOF, then Close — is an awaited call instead of whatever
/// dropping a stream happens to do. The read half lives in the reader task, which forwards bytes
/// to the queue the caller polls. The delegation of the byte plumbing is one-to-one; the verb
/// that ends the channel is the part a bare `into_stream` could not carry at all, because
/// consuming a channel into a stream erases exactly the half that would send the Close.
struct GuardedStream {
    /// Everything the far side sends, forwarded by the reader task.
    output: mpsc::Receiver<Vec<u8>>,
    /// Bytes a read has not taken yet: one queue item, kept between polls so a chunk longer
    /// than the caller's buffer is served across reads in order.
    pending: Vec<u8>,
    /// The task forwarding the output. `close` ends it, because the library stops delivering
    /// messages for a channel this side closed and a pump left waiting would wait forever.
    reader: Option<JoinHandle<()>>,
    /// The writing half — the close this side owes lives here.
    writing: Arc<ChannelWriteHalf<Msg>>,
    /// Writes through the same window-tracked path the stream shape has always used.
    writer: Box<dyn AsyncWrite + Unpin + Send>,
    /// Set once the channel has been told to end, so the close travels once.
    closed: Arc<AtomicBool>,
    _held: HeldChannel,
}

impl GuardedStream {
    /// Splits a started channel into its stream shape and hands the read half to its forwarder.
    ///
    /// Output that arrived while the start was still being answered goes first, in its order —
    /// a command that spoke before its acknowledgement was answered says what it said, and the
    /// stream carries it.
    fn new(channel: Channel<Msg>, held: HeldChannel, early: Early) -> Self {
        let (reading, writing) = channel.split();
        let writing = Arc::new(writing);
        let (sender, output) = mpsc::channel(STREAM_LINE_BACKLOG);
        let reader = spawn_stream_reader(reading, sender, Arc::clone(&writing), early);
        let writer = Box::new(writing.make_writer());
        Self {
            output,
            pending: Vec::new(),
            reader: Some(reader),
            writing,
            writer,
            closed: Arc::new(AtomicBool::new(false)),
            _held: held,
        }
    }

    /// The data channel of a watchdogged stream: its reader consumes the one marker line and
    /// reports the child PID through `pid_sender` before forwarding every other byte in order.
    /// The reader task is returned separately so the combined stream can end A and B together.
    fn new_with_marker(
        channel: Channel<Msg>,
        held: HeldChannel,
        early: Early,
        token: String,
        pid_sender: oneshot::Sender<u32>,
    ) -> (Self, JoinHandle<()>) {
        let (reading, writing) = channel.split();
        let writing = Arc::new(writing);
        let (sender, output) = mpsc::channel(STREAM_LINE_BACKLOG);
        let writer = Box::new(writing.make_writer());
        let reader = spawn_watchdog_reader(reading, sender, Arc::clone(&writing), early, token, pid_sender);
        let stream = Self {
            output,
            pending: Vec::new(),
            reader: None, // owned by WatchdoggedStream so A and B end together
            writing,
            writer,
            closed: Arc::new(AtomicBool::new(false)),
            _held: held,
        };
        (stream, reader)
    }
}

/// Tells the far side this channel is over: EOF first, then Close, both awaited.
///
/// The order matters to the process on the far side — EOF ends anything reading the command's
/// output, and the Close is what makes the server take the channel, and the command with it,
/// down. Errors are deliberately dropped: a close that cannot be sent means the connection is
/// already gone, and there is nothing left on it to leak.
async fn close_stream_channel(writing: &ChannelWriteHalf<Msg>) {
    let _ = writing.eof().await;
    let _ = writing.close().await;
}

/// Forwards everything the far side sends on a stream's channel until the channel ends.
///
/// Standard error is not merged in: a tar listing and a runtime's warning cannot share bytes,
/// and the byte-stream shape has never carried the error stream. An `Eof` alone does not end
/// it — the close follows the last byte, and until then nothing this side does may drop output
/// that was still coming.
fn spawn_stream_reader(
    mut reading: ChannelReadHalf,
    sender: mpsc::Sender<Vec<u8>>,
    writing: Arc<ChannelWriteHalf<Msg>>,
    early: Early,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        for (error, data) in early.chunks {
            if !error && sender.send(data).await.is_err() {
                close_stream_channel(&writing).await;
                return;
            }
        }
        loop {
            match reading.wait().await {
                Some(ChannelMsg::Data { data }) => {
                    if sender.send(data.to_vec()).await.is_err() {
                        // Nobody is reading any more. The channel is closed rather than
                        // abandoned: a stream whose reader went away still owes the far side
                        // its end, and a command left running on a channel nobody holds is
                        // exactly the orphan this shape exists to prevent.
                        close_stream_channel(&writing).await;
                        return;
                    }
                }
                Some(ChannelMsg::Close) | None => break,
                // An end of file is not the end of the channel: the close follows it. Window
                // adjustments, exit statuses and the error stream are not this forwarder's
                // business.
                _ => {}
            }
        }
    })
}

/// Forwards A's output, consuming exactly the marker line and reporting its PID, then forwarding
/// every other byte in order. The marker may already be in `early` (a fast command spoke before
/// its acknowledgement) or arrive later in chunks, possibly split across writes.
fn spawn_watchdog_reader(
    mut reading: ChannelReadHalf,
    sender: mpsc::Sender<Vec<u8>>,
    writing: Arc<ChannelWriteHalf<Msg>>,
    early: Early,
    token: String,
    pid_sender: oneshot::Sender<u32>,
) -> JoinHandle<()> {
    use crate::watchdog::{MarkerParser, MarkerScan};

    tokio::spawn(async move {
        let mut pid_sender = Some(pid_sender);
        let mut parser = MarkerParser::new(token);
        let mut found = false;

        async fn forward(sender: &mpsc::Sender<Vec<u8>>, bytes: Vec<u8>, writing: &ChannelWriteHalf<Msg>) -> bool {
            if bytes.is_empty() {
                return true;
            }
            if sender.send(bytes).await.is_err() {
                close_stream_channel(writing).await;
                return false;
            }
            true
        }

        for (error, chunk) in early.chunks {
            if error {
                continue; // the marker is on stdout only
            }
            let scan = if found {
                MarkerScan::Pending(chunk)
            } else {
                parser.scan(&chunk)
            };
            match scan {
                MarkerScan::Pending(bytes) => {
                    if !forward(&sender, bytes, &writing).await {
                        return;
                    }
                }
                MarkerScan::Found { bytes, pid } => {
                    if !forward(&sender, bytes, &writing).await {
                        return;
                    }
                    if let Some(sender) = pid_sender.take() {
                        let _ = sender.send(pid);
                    }
                    found = true;
                }
            }
        }

        loop {
            match reading.wait().await {
                Some(ChannelMsg::Data { data }) => {
                    let scan = if found {
                        MarkerScan::Pending(data.to_vec())
                    } else {
                        parser.scan(&data)
                    };
                    match scan {
                        MarkerScan::Pending(bytes) => {
                            if !forward(&sender, bytes, &writing).await {
                                return;
                            }
                        }
                        MarkerScan::Found { bytes, pid } => {
                            if !forward(&sender, bytes, &writing).await {
                                return;
                            }
                            if let Some(sender) = pid_sender.take() {
                                let _ = sender.send(pid);
                            }
                            found = true;
                        }
                    }
                }
                Some(ChannelMsg::Close) | None => break,
                _ => {}
            }
        }

        // A stream that ends before the marker was seen: drop the oneshot so the opener's wait
        // fails and it closes both channels rather than hanging.
        drop(pid_sender);
        // A last line without a newline is never the marker (the marker needs its newline), so it
        // is ordinary data and must not be lost.
        let tail = parser.finish();
        let _ = forward(&sender, tail, &writing).await;
    })
}

impl AsyncRead for GuardedStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        loop {
            // A chunk longer than the caller's buffer waits here between reads, and is served
            // before a new one is taken.
            if !self.pending.is_empty() {
                let count = self.pending.len().min(buf.remaining());
                #[allow(clippy::indexing_slicing)] // clamped to both lengths just above
                buf.put_slice(&self.pending[..count]);
                self.pending.drain(..count);
                return std::task::Poll::Ready(Ok(()));
            }
            match self.output.poll_recv(cx) {
                std::task::Poll::Ready(Some(chunk)) => self.pending = chunk,
                // The reader task ended, however it ended: the stream's end is the caller's
                // end of file.
                std::task::Poll::Ready(None) => return std::task::Poll::Ready(Ok(())),
                std::task::Poll::Pending => return std::task::Poll::Pending,
            }
        }
    }
}

impl AsyncWrite for GuardedStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        Pin::new(&mut self.writer).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        Pin::new(&mut self.writer).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        Pin::new(&mut self.writer).poll_shutdown(cx)
    }
}

impl TunnelStream for GuardedStream {
    /// Ends the channel from this side: the reader is stopped, then EOF and Close are sent and
    /// waited for. A second call, or a drop after this, is nothing.
    fn close(&mut self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        let writing = Arc::clone(&self.writing);
        let closed = Arc::clone(&self.closed);
        let reader = self.reader.take();
        Box::pin(async move {
            if closed.swap(true, Ordering::SeqCst) {
                return;
            }
            if let Some(reader) = reader {
                reader.abort();
            }
            close_stream_channel(&writing).await;
        })
    }
}

impl Drop for GuardedStream {
    fn drop(&mut self) {
        // Whatever ends this stream — a close that was awaited, or a caller that simply went
        // away — the channel it opened owes the far side its end. The awaited path sent it; a
        // drop can only hand the send to the runtime, and only while a runtime is still around
        // to run it. That is the same best effort the stream shape has always had on the way
        // out, with the EOF first where the old one sent nothing until this moment.
        if let Some(reader) = self.reader.take() {
            reader.abort();
        }
        if !self.closed.swap(true, Ordering::SeqCst) {
            let writing = Arc::clone(&self.writing);
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(async move { close_stream_channel(&writing).await });
            }
        }
    }
}

/// A follow stream with its two channels held together for their whole life.
///
/// A is the data channel, wrapped in a [`GuardedStream`] whose reader consumes exactly one marker
/// line. B is the sentinel channel: this side holds its write half for the stream's whole life and
/// never writes again after handing off the PID; ending it — EOF then Close — is what tells the
/// far side to kill the child. Both channels' budget slots ride this value (A's in the
/// `GuardedStream`, B's in `_sentinel_held`), so they are released together when the stream goes.
struct WatchdoggedStream {
    data: GuardedStream,
    /// The reader task for A, kept so `close` can stop it before ending the channel. (It is not in
    /// `data.reader` because the marker handoff had to happen before this value was built.)
    data_reader: Option<JoinHandle<()>>,
    /// B's channel, ended with EOF+Close on every stop path.
    sentinel: Option<Channel<Msg>>,
    /// B's budget slot, released with the stream.
    _sentinel_held: HeldChannel,
    closed: Arc<AtomicBool>,
}

impl WatchdoggedStream {
    fn new(data: GuardedStream, sentinel: Channel<Msg>, reader: JoinHandle<()>, sentinel_held: HeldChannel) -> Self {
        Self {
            data,
            data_reader: Some(reader),
            sentinel: Some(sentinel),
            _sentinel_held: sentinel_held,
            closed: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Ends both channels from this side: A's reader is stopped, then A and B each get EOF and
    /// Close, all awaited. A second call, or a drop after this, is nothing.
    async fn end(&mut self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(reader) = self.data_reader.take() {
            reader.abort();
        }
        // A's own close path is idempotent and waits for its write half; use it so the data
        // channel's discipline stays in one place.
        self.data.close().await;
        if let Some(sentinel) = self.sentinel.take() {
            close_channel_quietly_channel(sentinel).await;
        }
    }
}

/// EOF then Close for an owned channel, dropping errors (a close that cannot be sent means the
/// connection is already gone).
async fn close_channel_quietly_channel(channel: Channel<Msg>) {
    let _ = channel.eof().await;
    let _ = channel.close().await;
}

impl AsyncRead for WatchdoggedStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        Pin::new(&mut self.data).poll_read(cx, buf)
    }
}

impl AsyncWrite for WatchdoggedStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        Pin::new(&mut self.data).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        Pin::new(&mut self.data).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        Pin::new(&mut self.data).poll_shutdown(cx)
    }
}

impl TunnelStream for WatchdoggedStream {
    fn close(&mut self) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        Box::pin(async move { self.end().await })
    }
}

impl Drop for WatchdoggedStream {
    fn drop(&mut self) {
        if let Some(reader) = self.data_reader.take() {
            reader.abort();
        }
        if !self.closed.swap(true, Ordering::SeqCst) {
            // No `await` here: hand both endings to the runtime, the same best effort the other
            // stream shapes make on the way out.
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                let writing = Arc::clone(&self.data.writing);
                // Mark A closed here so its own Drop does not send a second ending.
                self.data.closed.store(true, Ordering::SeqCst);
                let sentinel = self.sentinel.take();
                runtime.spawn(async move {
                    close_stream_channel(&writing).await;
                    if let Some(sentinel) = sentinel {
                        close_channel_quietly_channel(sentinel).await;
                    }
                });
            }
        }
    }
}

/// Authenticates with the credential the caller supplied.
async fn authenticate(
    handle: &mut Handle<KeyCheck>,
    target: &Target,
    credential: &Credential,
) -> Result<(), ShellError> {
    if let Some(password) = credential.password() {
        return password_authentication(handle, target, password).await;
    }
    if let Some((contents, passphrase)) = credential.key() {
        return key_authentication(handle, target, contents, passphrase).await;
    }
    if credential.agent() {
        return agent_authentication(handle, target).await;
    }
    if credential.pageant() {
        return Err(ShellError::app_unsupported("Pageant authentication"));
    }
    Err(ShellError::app_unsupported("that credential"))
}

/// Authenticates with a key the machine's agent holds.
///
/// Every identity the agent has is offered in turn, because the agent does not know which one this
/// server accepts and the server is the only thing that does. Not one byte of key material passes
/// through this crate: the agent signs with what it holds, and what comes back is a signature.
async fn agent_authentication(handle: &mut Handle<KeyCheck>, target: &Target) -> Result<(), ShellError> {
    let mut agent = crate::agent::connect().await?;
    let identities = agent.identities().await?;

    if identities.is_empty() {
        // A thing to act on rather than a mystery: the agent is there and holds nothing.
        return Err(ShellError::ssh_auth_failed(&target.host, target.port, "agent")
            .with_detail("the key agent is running but holds no keys"));
    }

    let mut last_refusal = None;
    for identity in identities {
        // A certificate in the agent is offered as the key it certifies: this build does not ask
        // for certificate authentication, and the server decides what it accepts.
        let key = identity.public_key().into_owned();
        let hash = if key.algorithm().is_rsa() {
            handle
                .best_supported_rsa_hash()
                .await
                .map_err(|error| auth_failed(target, "agent", Some(error.to_string())))?
                .flatten()
        } else {
            None
        };

        let result = handle
            .authenticate_publickey_with(target.user.clone(), key, hash, agent.client())
            .await
            .map_err(|error| auth_failed(target, "agent", Some(error.to_string())))?;
        if result.success() {
            return Ok(());
        }
        last_refusal = rejection(&result);
    }

    Err(auth_failed(target, "agent", last_refusal).with_detail("none of the keys the agent holds were accepted"))
}

/// Authenticates with a password, and answers a keyboard-interactive challenge with it.
///
/// Many servers do not accept a password method at all: they reject it and immediately ask a
/// question instead, which is the same password being requested by another name. OpenSSH's own
/// client follows the same path.
async fn password_authentication(
    handle: &mut Handle<KeyCheck>,
    target: &Target,
    password: &str,
) -> Result<(), ShellError> {
    // The library keeps its own copy for the exchange; the copy this crate owns — the
    // caller's credential — is the one it can promise to wipe.
    let result = handle
        .authenticate_password(target.user.clone(), password.to_owned())
        .await
        .map_err(|error| auth_failed(target, "password", Some(error.to_string())))?;
    if result.success() {
        return Ok(());
    }

    match keyboard_interactive(handle, target, password).await? {
        Challenge::Answered => Ok(()),
        // The server never asked anything, so the refusal to report is the password's.
        Challenge::NotOffered => Err(auth_failed(target, "password", rejection(&result))),
    }
}

/// Authenticates with a private key, choosing the signature hash the server will take.
async fn key_authentication(
    handle: &mut Handle<KeyCheck>,
    target: &Target,
    contents: &str,
    passphrase: Option<&str>,
) -> Result<(), ShellError> {
    // Reading the key can fail before anything is sent, and that failure belongs to the
    // caller: a wrong passphrase is not a rejected authentication, and saying so would claim
    // something left the machine that never did.
    let key = Arc::new(load_private_key(contents, passphrase)?);

    // Only RSA keys carry a choice of signature hash, and only the server knows which of the
    // choices it accepts. A key of any other kind ignores it.
    let hash = if key.algorithm().is_rsa() {
        handle
            .best_supported_rsa_hash()
            .await
            .map_err(|error| auth_failed(target, "publickey", Some(error.to_string())))?
            .flatten()
    } else {
        None
    };

    let result = handle
        .authenticate_publickey(target.user.clone(), PrivateKeyWithHashAlg::new(key, hash))
        .await
        .map_err(|error| auth_failed(target, "publickey", Some(error.to_string())))?;
    if result.success() {
        return Ok(());
    }
    Err(auth_failed(target, "publickey", rejection(&result)))
}

/// What came of asking for a keyboard-interactive challenge.
enum Challenge {
    /// The server accepted the answers.
    Answered,
    /// The server refused the method without asking anything, so there is nothing to report
    /// against it.
    NotOffered,
}

/// Answers a keyboard-interactive challenge with the password.
async fn keyboard_interactive(
    handle: &mut Handle<KeyCheck>,
    target: &Target,
    password: &str,
) -> Result<Challenge, ShellError> {
    let mut response = handle
        .authenticate_keyboard_interactive_start(target.user.clone(), None::<String>)
        .await
        .map_err(|error| auth_failed(target, "keyboard-interactive", Some(error.to_string())))?;

    let mut asked = false;
    loop {
        match response {
            KeyboardInteractiveAuthResponse::Success => return Ok(Challenge::Answered),
            KeyboardInteractiveAuthResponse::Failure { .. } if !asked => return Ok(Challenge::NotOffered),
            KeyboardInteractiveAuthResponse::Failure { .. } => {
                return Err(auth_failed(
                    target,
                    "keyboard-interactive",
                    Some("the server rejected the answers".to_owned()),
                ));
            }
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                let answers: Vec<String> = prompts
                    .iter()
                    .map(|prompt| {
                        // A prompt the server wants echoed back is usually a second factor or a
                        // one-time code. The account password is not an answer to those, and
                        // handing it over because the server asked would be the attack working.
                        if prompt.echo {
                            String::new()
                        } else {
                            password.to_owned()
                        }
                    })
                    .collect();
                asked = true;
                response = handle
                    .authenticate_keyboard_interactive_respond(answers)
                    .await
                    .map_err(|error| auth_failed(target, "keyboard-interactive", Some(error.to_string())))?;
            }
        }
    }
}

/// Authentication did not complete.
///
/// The outcome is `sent`, and that is the truthful one: a credential that reached the
/// authentication exchange has left this machine whether or not the server answered. "Did my
/// password leave?" is the first question after a failure, and the answer must not depend on
/// reading this code.
fn auth_failed(target: &Target, method: &str, reason: Option<String>) -> ShellError {
    let error = ShellError::ssh_auth_failed(&target.host, target.port, method);
    match reason {
        Some(reason) => error.with_diagnostic("reason", reason),
        None => error,
    }
}

/// What a rejected authentication says about the methods the server would still take.
///
/// It is the difference between "the server did not like these credentials" and "the server
/// wanted a key instead", and the second is something a person can act on.
fn rejection(result: &russh::client::AuthResult) -> Option<String> {
    match result {
        russh::client::AuthResult::Failure {
            remaining_methods,
            partial_success,
        } => {
            // A server that took the credential and asked for another one wants a second
            // factor, and the one secret the caller had has already been spent.
            if *partial_success {
                return Some("the server accepted the credential and asked for another".to_owned());
            }
            let methods: Vec<&str> = remaining_methods.iter().map(Into::into).collect();
            if methods.is_empty() {
                Some("the server rejected these credentials".to_owned())
            } else {
                Some(format!(
                    "the server rejected these credentials and would accept {}",
                    methods.join(", ")
                ))
            }
        }
        russh::client::AuthResult::Success => None,
    }
}

/// Opens the shell: a pty of the caller's size first, then the shell itself.
///
/// Both requests want a reply. Without one, a server that refuses a pty or has no shell for
/// this account leaves the caller with a channel that produces nothing and never says why; with
/// one, the refusal arrives as a channel failure while there is still a caller to tell.
async fn request_terminal(
    channel: &mut Channel<Msg>,
    target: &Target,
    terminal_type: &str,
    size: TerminalSize,
    events: &Sender<ChannelEvent>,
) -> Result<(), ShellError> {
    channel
        .request_pty(true, terminal_type, size.columns, size.rows, 0, 0, &[])
        .await
        .map_err(|error| target_channel_failure(target, "the pseudo-terminal could not be requested", &error))?;
    await_reply(channel, target, events, "the pseudo-terminal").await?;

    channel
        .request_shell(true)
        .await
        .map_err(|error| target_channel_failure(target, "the shell could not be started", &error))?;
    await_reply(channel, target, events, "the shell").await
}

/// Waits for the server's answer to a request that asked for one.
///
/// Anything the terminal produces while waiting is forwarded rather than dropped, so a server
/// that speaks before it answers does not lose its words.
async fn await_reply(
    channel: &mut Channel<Msg>,
    target: &Target,
    events: &Sender<ChannelEvent>,
    what: &str,
) -> Result<(), ShellError> {
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Success) => return Ok(()),
            Some(ChannelMsg::Failure) => {
                return Err(ShellError::ssh_channel_failed(
                    &target.host,
                    target.port,
                    format!("the server refused {what}"),
                ));
            }
            Some(ChannelMsg::Eof | ChannelMsg::Close) | None => {
                return Err(ShellError::ssh_channel_failed(
                    &target.host,
                    target.port,
                    format!("the channel ended before the server answered for {what}"),
                ));
            }
            Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                if events.send(ChannelEvent::Data(data.to_vec())).await.is_err() {
                    return Err(ShellError::ssh_channel_failed(
                        &target.host,
                        target.port,
                        format!("nobody is listening for {what}"),
                    ));
                }
            }
            // A window adjustment, an exit status, another request's answer: not this answer.
            Some(_) => {}
        }
    }
}

/// Forwards everything the terminal produces until the channel ends.
///
/// The sender is the caller's signal that the session is over: it is dropped after the one
/// `Closed` event, so waiting on the receiver always terminates.
fn spawn_reader(
    mut reading: ChannelReadHalf,
    events: Sender<ChannelEvent>,
    ending: Arc<Mutex<Option<String>>>,
    closing: Arc<AtomicBool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            match reading.wait().await {
                // A terminal is one screen: output the server sends as extended data — a
                // stderr the pty did not merge — belongs in the same stream.
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    if events.send(ChannelEvent::Data(data.to_vec())).await.is_err() {
                        // Nobody is listening any more. Stop reading rather than buffer a
                        // terminal nobody asked to see.
                        return;
                    }
                }
                Some(ChannelMsg::Close) => {
                    // The channel ended the way a channel ends. A deliberate close is not a
                    // reason to explain, and neither is one the server did not describe.
                    let asked_for = closing.load(Ordering::Relaxed);
                    let reason = recorded(&ending).filter(|_| !asked_for);
                    let _ = events.send(ChannelEvent::Closed { reason }).await;
                    return;
                }
                None => {
                    let reason = if closing.load(Ordering::Relaxed) {
                        // `close` was called: the caller already knows this end was coming.
                        None
                    } else {
                        // A connection that went away without closing its channel. Silence
                        // here would be the one outcome a caller cannot act on.
                        Some(
                            recorded(&ending)
                                .unwrap_or_else(|| "the connection ended without closing the channel".to_owned()),
                        )
                    };
                    let _ = events.send(ChannelEvent::Closed { reason }).await;
                    return;
                }
                Some(_) => {}
            }
        }
    })
}

/// The reason the handler recorded for the end of the connection, if it learned one.
fn recorded(ending: &Arc<Mutex<Option<String>>>) -> Option<String> {
    ending.lock().ok().and_then(|slot| slot.clone())
}

/// A server's own words, made safe to show.
///
/// A disconnect message is text from the far end. It must not be able to carry control
/// characters into a terminal that is drawing, and it is not a place for a data dump.
fn readable_reason(text: &str) -> Option<String> {
    let cleaned: String = text
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_REASON_CHARS)
        .collect();
    let trimmed = cleaned.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Decides whether the connection may continue, and remembers why it ended.
struct KeyCheck {
    expected: ExpectedKey,
    host: String,
    port: u16,
    ending: Arc<Mutex<Option<String>>>,
    /// Whether this connection offered the far side the use of the local agent. The default
    /// implementation of the channel handler accepts whatever the server asks for, so the *bridge*
    /// is where the answer has to be checked: without this flag a server that never had forwarding
    /// offered could still open the channel and ask this machine's agent to sign.
    agent_forwarding: Arc<AtomicBool>,
    /// The remote forwards this connection carries, by the port the far side bound. A forwarded
    /// connection is answered only when its port is one this side asked for — the same rule the
    /// agent channel keeps, applied to the ports a server could otherwise open on its own say-so.
    remote_accepts: Arc<Mutex<HashMap<u16, mpsc::Sender<Channel<Msg>>>>>,
}

impl client::Handler for KeyCheck {
    type Error = Failure;

    /// The decision that has to be right, taken before a single credential is offered.
    ///
    /// A key that is not the accepted one ends the connection here: the handshake is abandoned
    /// at the key exchange, nothing is authenticated, and the caller is told which key the
    /// server presented rather than what it presented earlier.
    async fn check_server_key(&mut self, server_key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let Some(key) = plain_key(server_key) else {
            return Err(Failure::Envelope(ShellError::app_unsupported("host certificates")));
        };
        if self.expected.accepts(key) {
            return Ok(true);
        }
        Err(Failure::Envelope(ShellError::ssh_host_key_mismatch(
            &self.host,
            self.port,
            key.algorithm().as_str(),
        )))
    }

    /// The far side wants to use the agent on this machine.
    ///
    /// Answered only when this connection offered it. The channel is then bridged, byte for byte,
    /// to the agent's own socket: the agent protocol is what crosses, and this build never sees a
    /// key — it sees an agent's request for a signature and passes it along, which is the whole
    /// point of forwarding rather than handing anything over.
    async fn server_channel_open_agent_forward(
        &mut self,
        channel: Channel<Msg>,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        if !self.agent_forwarding.load(Ordering::Relaxed) {
            // Silence and a refused channel: nothing was offered to this server, and a channel
            // opened anyway is not a conversation this connection has.
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }

        reply.accept().await;
        bridge_to_agent(channel);
        Ok(())
    }

    /// The far side is answering a remote forward: somebody connected to a port the server is
    /// listening on because this side asked it to, and the connection arrives as a channel here.
    ///
    /// Answered only when the port is one a forward on this connection asked for, in which case
    /// the channel is handed to that forward's task — which dials the real target on this machine
    /// and copies the bytes across. A port nobody asked for is refused with silence, the way an
    /// unoffered agent channel is: a server that can open a channel at all is a server that could
    /// otherwise reach this machine whenever it pleased.
    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<Msg>,
        _connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: russh::client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let port = u16::try_from(connected_port).unwrap_or(0);
        let accepted = self
            .remote_accepts
            .lock()
            .ok()
            .and_then(|slots| slots.get(&port).cloned());
        match accepted {
            Some(sender) => {
                reply.accept().await;
                // The forward's task owns the connection from here. A sender that is already gone
                // means its forward stopped between the accept and the handoff, and a dropped
                // channel closes it — the same end a stopped forward's port would have given.
                let _ = sender.send(channel).await;
            }
            None => {
                reply
                    .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                    .await;
            }
        }
        Ok(())
    }

    /// The session is over. Keeping the reason is what lets the reader task end the caller's
    /// stream with an explanation instead of a silence.
    async fn disconnected(&mut self, reason: DisconnectReason<Self::Error>) -> Result<(), Self::Error> {
        let text = match reason {
            DisconnectReason::ReceivedDisconnect(info) => info.message,
            DisconnectReason::Error(Failure::Envelope(envelope)) => envelope.to_string(),
            DisconnectReason::Error(Failure::Transport(error)) => error.to_string(),
        };
        if let Ok(mut slot) = self.ending.lock() {
            *slot = readable_reason(&text);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sevenshell_error::{ErrorCode, OperationOutcome};
    use sevenshell_types::PresentedHostKey;

    /// A request for a server that is not there, which is what the tests below need: they are
    /// about what happens before any server says anything.
    fn a_request(host: &str, port: u16, credential: Credential) -> OpenRequest {
        OpenRequest {
            // Nothing in these tests offers the far side the agent: what they are about is the
            // order of key checking and authentication, and none of it forwards anything.
            forward_agent: false,
            target: Target {
                host: host.to_owned(),
                port,
                user: "person".to_owned(),
            },
            credential,
            terminal_type: "xterm-256color".to_owned(),
            keepalive_seconds: 0,
            timeout: Duration::from_secs(5),
            expected_host_key: PresentedHostKey {
                host: host.to_owned(),
                port,
                key_type: "ssh-ed25519".to_owned(),
                public_key: "AAAA".to_owned(),
                fingerprint: "SHA256:AAAA".to_owned(),
            },
            size: TerminalSize::default(),
            route: Route::Direct,
            purpose: Purpose::Terminal,
        }
    }

    #[test]
    fn a_budget_in_whole_seconds_is_rounded_up_and_never_zero() {
        assert_eq!(whole_seconds(Duration::from_secs(30)), 30);
        assert_eq!(whole_seconds(Duration::from_millis(1500)), 2);
        assert_eq!(whole_seconds(Duration::from_millis(700)), 1);
        assert_eq!(whole_seconds(Duration::ZERO), 1);
    }

    #[test]
    fn a_session_can_be_shared_between_tasks() {
        // The registry that owns sessions holds them behind an `Arc` and hands them to
        // whichever task is carrying a keystroke or a resize. This does not compile if that
        // stops being true, which is the point: the failure should be here, not in the crate
        // above.
        fn assert_send_and_sync<T: Send + Sync>() {}
        assert_send_and_sync::<SshSession>();
    }

    #[test]
    fn a_command_terminal_can_be_moved_into_the_task_that_owns_it() {
        // A container terminal is carried by a task of its own, so the handle has to cross a
        // spawn boundary. The output queue is deliberately not shared, which is why this asks
        // for `Send` and not `Sync`.
        fn assert_send<T: Send>() {}
        assert_send::<PtyExecChannel>();
    }

    #[test]
    fn output_that_arrived_before_the_answer_keeps_its_own_stream() {
        let early = Early {
            chunks: vec![
                (false, b"out-first\n".to_vec()),
                (true, b"err\n".to_vec()),
                (false, b"out-last\n".to_vec()),
            ],
        };
        let (mut stdout, mut stderr) = (Vec::new(), Vec::new());
        early.split_into(&mut stdout, &mut stderr);
        assert_eq!(stdout, b"out-first\nout-last\n");
        assert_eq!(stderr, b"err\n");
    }

    #[test]
    fn an_output_stream_nobody_will_read_ends_at_once() {
        let mut output = ended_output();
        assert!(matches!(
            output.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
    }

    #[test]
    fn a_named_host_key_is_a_host_key_failure_and_nothing_was_sent() {
        let failure = Failure::Envelope(ShellError::ssh_host_key_mismatch("host.example", 22, "ssh-ed25519"));
        let error = failure_envelope("host.example", 22, Duration::from_secs(10), failure);
        assert_eq!(error.code(), ErrorCode::SshHostKeyMismatch);
        assert_eq!(error.outcome(), OperationOutcome::NotSent);
    }

    #[test]
    fn a_refused_socket_is_unreachable() {
        let failure = Failure::Transport(russh::Error::IO(std::io::Error::new(
            std::io::ErrorKind::ConnectionRefused,
            "connection refused",
        )));
        let error = failure_envelope("host.example", 22, Duration::from_secs(10), failure);
        assert_eq!(error.code(), ErrorCode::SshUnreachable);
        assert_eq!(error.outcome(), OperationOutcome::NotSent);
        assert!(error.detail().unwrap_or_default().contains("connection refused"));
    }

    #[test]
    fn a_server_refusing_the_channel_open_is_reported_as_refused_with_the_slot_semantics() {
        // What OpenSSH answers on an exhausted `MaxSessions`: reason 1, usually reading
        // "no more sessions". The envelope has to say what that means, because the library
        // drops the server's own words.
        let error = channel_failure(
            "host.example",
            22,
            "a channel for a command",
            &russh::Error::ChannelOpenFailure(russh::ChannelOpenFailure::AdministrativelyProhibited),
        );
        assert_eq!(error.code(), ErrorCode::SshChannelRefused);
        let detail = error.detail().unwrap_or_default();
        assert!(detail.contains("session slots"), "detail was: {detail}");
        assert!(detail.contains("Administratively prohibited"), "detail was: {detail}");
    }

    #[test]
    fn a_resource_shortage_refusal_is_reported_as_refused_too() {
        let error = channel_failure(
            "host.example",
            22,
            "a channel for a command",
            &russh::Error::ChannelOpenFailure(russh::ChannelOpenFailure::ResourceShortage),
        );
        assert_eq!(error.code(), ErrorCode::SshChannelRefused);
        assert!(error.detail().unwrap_or_default().contains("Resource shortage"));
    }

    #[test]
    fn a_channel_failure_that_is_not_a_refusal_keeps_its_old_shape() {
        let error = channel_failure(
            "host.example",
            22,
            "a command",
            &russh::Error::IO(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "broken pipe")),
        );
        assert_eq!(error.code(), ErrorCode::SshChannelFailed);
        assert!(error.detail().unwrap_or_default().contains("broken pipe"));
    }

    #[test]
    fn a_library_timeout_is_reported_with_the_budget_in_it() {
        let failure = Failure::Transport(russh::Error::ConnectionTimeout);
        let error = failure_envelope("host.example", 22, Duration::from_secs(7), failure);
        assert_eq!(error.code(), ErrorCode::SshTimeout);
        assert_eq!(error.message_params().get("seconds").map(String::as_str), Some("7"));
    }

    #[test]
    fn an_auth_failure_says_that_something_was_sent() {
        let error = auth_failed(
            &Target {
                host: "host.example".to_owned(),
                port: 22,
                user: "person".to_owned(),
            },
            "password",
            Some("the server rejected these credentials".to_owned()),
        );
        assert_eq!(error.code(), ErrorCode::SshAuthFailed);
        assert_eq!(error.outcome(), OperationOutcome::Sent);
        assert_eq!(error.diagnostics().get("method").map(String::as_str), Some("password"));
    }

    #[test]
    fn a_keepalive_interval_of_zero_turns_keepalives_off() {
        assert!(client_config(0).keepalive_interval.is_none());
        assert_eq!(client_config(45).keepalive_interval, Some(Duration::from_secs(45)));
    }

    #[test]
    fn the_client_offers_nist_ecdh_after_its_modern_key_exchanges() {
        let config = client_config(0);
        let algorithms = config.preferred.kex.as_ref();
        let index = |wanted: russh::kex::Name| {
            algorithms
                .iter()
                .position(|name| *name == wanted)
                .unwrap_or_else(|| panic!("the preferred KEX list is missing {}", wanted.as_ref()))
        };

        let curve25519 = index(russh::kex::CURVE25519);
        let group14 = index(russh::kex::DH_G14_SHA256);
        for ecdh in [
            russh::kex::ECDH_SHA2_NISTP256,
            russh::kex::ECDH_SHA2_NISTP384,
            russh::kex::ECDH_SHA2_NISTP521,
        ] {
            let at = index(ecdh);
            assert!(
                at > curve25519,
                "{} is preferred over Curve25519, so a modern server could be moved onto it",
                ecdh.as_ref()
            );
            assert!(
                at > group14,
                "{} is preferred over group14-sha256, so a modern server could be moved onto it",
                ecdh.as_ref()
            );
        }

        // The pseudo-algorithms that carry extensions are not key exchanges and have to stay after
        // every real one; a client that puts them first is not offering them last.
        let extensions = [
            russh::kex::EXTENSION_SUPPORT_AS_CLIENT,
            russh::kex::EXTENSION_SUPPORT_AS_SERVER,
            russh::kex::EXTENSION_OPENSSH_STRICT_KEX_AS_CLIENT,
            russh::kex::EXTENSION_OPENSSH_STRICT_KEX_AS_SERVER,
        ];
        assert_eq!(
            &algorithms[algorithms.len() - extensions.len()..],
            &extensions[..],
            "the extension names must stay at the end of the KEX list"
        );
    }

    #[test]
    fn the_client_banner_names_the_product() {
        let config = client_config(0);
        let SshId::Standard(banner) = &config.client_id else {
            panic!("the client id should be a standard banner");
        };
        assert!(banner.starts_with("SSH-2.0-7Shell_"));
        assert!(!banner.contains(' '));
    }

    #[test]
    fn a_server_message_is_made_safe_to_show() {
        assert_eq!(readable_reason("bye"), Some("bye".to_owned()));
        assert_eq!(readable_reason("\u{1b}[2J\u{1b}[Hbye"), Some("[2J[Hbye".to_owned()));
        assert_eq!(readable_reason("   "), None);
        assert_eq!(readable_reason(""), None);
        let long = "x".repeat(MAX_REASON_CHARS + 50);
        assert_eq!(readable_reason(&long).map(|text| text.len()), Some(MAX_REASON_CHARS));
    }

    #[tokio::test]
    async fn pageant_is_refused_before_anything_is_sent() {
        let (events, _output) = tokio::sync::mpsc::channel(4);
        match SshSession::open(a_request("127.0.0.1", 9, Credential::Pageant), events).await {
            Ok(_) => panic!("no Pageant path exists in this build"),
            Err(error) => {
                assert_eq!(error.code(), ErrorCode::AppUnsupported);
                assert_eq!(error.outcome(), OperationOutcome::NotSent);
            }
        }
    }

    #[tokio::test]
    async fn an_agent_credential_is_a_credential_this_build_uses() {
        // The difference from Pageant, and the reason both are pinned: an agent is a real path, so
        // an unreachable host is answered as unreachable — the agent is only consulted once there
        // is a connection to authenticate on.
        let (events, _output) = tokio::sync::mpsc::channel(4);
        match SshSession::open(a_request("127.0.0.1", 9, Credential::Agent), events).await {
            Ok(_) => panic!("nothing is listening on port 9"),
            Err(error) => assert_eq!(error.code(), ErrorCode::SshUnreachable),
        }
    }

    #[tokio::test]
    async fn a_port_with_nothing_listening_never_sees_the_password() {
        // Bind a port, learn its number, then let it go: nothing is listening by the time the
        // connection arrives.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let port = listener.local_addr().expect("the bound address").port();
        drop(listener);

        let (events, _output) = tokio::sync::mpsc::channel(4);
        let request = a_request("127.0.0.1", port, Credential::Password("hunter2".to_owned()));
        match SshSession::open(request, events).await {
            Ok(_) => panic!("nothing is listening"),
            Err(error) => {
                assert_eq!(error.code(), ErrorCode::SshUnreachable);
                assert_eq!(error.outcome(), OperationOutcome::NotSent);
                // A failure that quotes the credential would put it in a bug report.
                assert!(!error.to_string().contains("hunter2"));
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// A command on a channel of its own.
//
// A terminal is drawn and a command is read, but both are one session channel, with a pty or
// without one. What this adds to the shell path is what a container terminal needs and a terminal
// tab never did: a reply checked for each request, an exit status that outlives the last byte, and a
// close that can be called twice — by the person, and by the window going away.
// ---------------------------------------------------------------------------------------------

/// How many chunks of output wait for their reader before the far side waits for it.
///
/// Bounded on purpose: output nobody is reading must not become memory, and a full queue is how
/// the reader learns that its consumer stopped.
const OUTPUT_BACKLOG: usize = 64;

/// How many chunks of a stream's output wait for their reader before the far side waits for it.
///
/// The stream shape's mirror of [`OUTPUT_BACKLOG`]: a log follow and an engine's events produce
/// in bursts, and a bounded queue is both the memory ceiling and the backpressure that keeps a
/// far side from outrunning the pane that reads it.
const STREAM_LINE_BACKLOG: usize = 64;

/// A command running on a pseudo terminal.
///
/// The pty is what makes an interactive command behave: the program on the far side sees a
/// terminal, so it prompts, colours and redraws, and its standard error arrives on the same stream
/// as its standard output — which is why nothing here separates them.
///
/// The control methods take `&self`, so the handle can be kept anywhere the keystrokes come from.
/// Output is taken out of the channel once, before that: a terminal has exactly one reader, and
/// [`take_output`](Self::take_output) is how the caller moves the bytes into its own loop.
pub struct PtyExecChannel {
    /// Everything the terminal is sent. Writing does not need the read half or a lock.
    writing: ChannelWriteHalf<Msg>,
    /// The reader's half, taken by whoever draws the terminal.
    output: Option<mpsc::Receiver<Vec<u8>>>,
    /// Where the reader records the status the server reported.
    exit_code: Arc<Mutex<Option<u32>>>,
    /// The task forwarding the output. `close` ends it, because nothing else would.
    reader: AsyncMutex<Option<JoinHandle<()>>>,
    /// Set by `close`, so a second close is a no-op rather than a second teardown.
    closed: AtomicBool,
    host: String,
    port: u16,
    /// The budget slot this terminal holds, given back when the terminal ends — by `close` or by
    /// the drop, whichever comes first, exactly once.
    held: HeldChannel,
}

impl PtyExecChannel {
    /// Bytes for the command's terminal.
    pub async fn write(&self, data: &[u8]) -> Result<(), ShellError> {
        if data.is_empty() {
            return Ok(());
        }
        if self.closed.load(Ordering::SeqCst) {
            return Err(ShellError::ssh_channel_failed(
                &self.host,
                self.port,
                "the terminal was closed before this write",
            ));
        }
        self.writing
            .data_bytes(data.to_vec())
            .await
            .map_err(|error| self.failure("the terminal could not be written to", &error))
    }

    /// Tells the far side the terminal changed size, so the program inside redraws.
    pub async fn resize(&self, columns: u32, rows: u32) -> Result<(), ShellError> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(ShellError::ssh_channel_failed(
                &self.host,
                self.port,
                "the terminal was closed before this resize",
            ));
        }
        // The pixel fields stay zero: this is a character terminal, and there are no pixels to
        // report.
        self.writing
            .window_change(columns, rows, 0, 0)
            .await
            .map_err(|error| self.failure("the terminal could not be resized", &error))
    }

    /// The next chunk of output, or nothing when the command has ended.
    pub async fn next_output(&mut self) -> Option<Vec<u8>> {
        match self.output.as_mut() {
            Some(output) => output.recv().await,
            // The stream was handed to another reader; there is nothing left to read here.
            None => None,
        }
    }

    /// Takes the output stream out of the channel, leaving the control side behind.
    ///
    /// Called after the output has been taken, `next_output` ends at once rather than waiting for
    /// bytes nobody kept.
    pub fn take_output(&mut self) -> mpsc::Receiver<Vec<u8>> {
        self.output.take().unwrap_or_else(ended_output)
    }

    /// The status the command reported, once its channel has ended.
    pub fn exit_code(&self) -> Option<u32> {
        self.exit_code.lock().ok().and_then(|status| *status)
    }

    /// Ends the command and its channel; calling it twice is allowed.
    ///
    /// Only the channel is closed. The connection is shared with everything else on it, so a
    /// container terminal closing must not end the session it lives on.
    ///
    /// The reader is ended here rather than left to notice the close by itself. The library stops
    /// delivering messages for a channel this side closed — the server's confirmation is dropped on
    /// the way in — so a reader waiting for the end would wait until the connection died. Closing is
    /// a decision, and the output stream ends with it.
    pub async fn close(&self) -> Result<(), ShellError> {
        if self.closed.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        let mut outcome = Ok(());
        keep_first(
            &mut outcome,
            self.writing
                .eof()
                .await
                .map_err(|error| self.failure("the command's terminal could not be ended", &error)),
        );
        keep_first(
            &mut outcome,
            self.writing
                .close()
                .await
                .map_err(|error| self.failure("the command's channel could not be closed", &error)),
        );
        if let Some(reader) = self.reader.lock().await.take() {
            // Aborting drops the sender of the output queue, which is what the caller sees as the
            // end of the terminal.
            reader.abort();
        }
        // The channel is gone from the server; the budget slot goes with it, and the drop finds
        // the slot already released.
        self.held.release();
        outcome
    }

    /// The failure shape for this channel.
    fn failure(&self, what: &str, error: &russh::Error) -> ShellError {
        ShellError::ssh_channel_failed(&self.host, self.port, format!("{what}: {error}"))
    }
}

impl SshSession {
    /// Starts a command on a pseudo terminal of the given size.
    ///
    /// A pty is what makes an interactive command behave: without one the program on the far side
    /// is writing into a pipe, so it neither prompts nor colours. Both requests ask for a reply, so
    /// a server that refuses the pty or the command says so here instead of leaving behind a
    /// channel that produces nothing and never explains itself.
    ///
    /// The session must already be verified and authenticated; nothing here touches either.
    pub async fn open_pty_exec(
        &self,
        command: &str,
        terminal_type: &str,
        columns: u32,
        rows: u32,
    ) -> Result<PtyExecChannel, ShellError> {
        let OpenedChannel { mut channel, held } =
            self.open_session_channel_for("a command", ChannelHolder::Pty).await?;

        let early = match self
            .start_pty_command(&mut channel, command, terminal_type, columns, rows)
            .await
        {
            Ok(early) => early,
            // The channel is open but produces nothing: whatever was refused stays refused, so it
            // is closed here instead of holding a session slot on the server until the
            // connection dies.
            Err(error) => {
                close_channel_quietly(&mut channel).await;
                return Err(error);
            }
        };

        let (reading, writing) = channel.split();
        let exit_code = Arc::new(Mutex::new(None));
        let (sender, output) = mpsc::channel(OUTPUT_BACKLOG);
        let reader = spawn_output_reader(reading, sender, Arc::clone(&exit_code), early);

        Ok(PtyExecChannel {
            writing,
            output: Some(output),
            exit_code,
            reader: AsyncMutex::new(Some(reader)),
            closed: AtomicBool::new(false),
            host: self.host.clone(),
            port: self.port,
            held,
        })
    }

    /// Asks for the pty and starts the command on it, collecting output that arrived early.
    ///
    /// One function so [`open_pty_exec`](Self::open_pty_exec) can close the channel it opened
    /// when any step of this is refused — every step here leaves the channel alive on the
    /// server, and a refusal means the caller never gets the value that would close it.
    async fn start_pty_command(
        &self,
        channel: &mut Channel<Msg>,
        command: &str,
        terminal_type: &str,
        columns: u32,
        rows: u32,
    ) -> Result<Early, ShellError> {
        channel
            .request_pty(true, terminal_type, columns, rows, 0, 0, &[])
            .await
            .map_err(|error| self.channel_failure("the pseudo-terminal could not be requested", &error))?;
        let mut early = Early::default();
        await_command_reply(channel, self, "the pseudo-terminal", &mut early).await?;

        channel
            .exec(true, command.to_owned())
            .await
            .map_err(|error| self.channel_failure(&format!("`{command}` could not be started"), &error))?;
        await_command_reply(channel, self, "the command", &mut early).await?;
        Ok(early)
    }

    /// Runs one command with bytes fed to its standard input, and waits for it to finish.
    ///
    /// A container image archive and a registry password both reach the far side this way: they are
    /// data on a stream, not words in a command line, and the password must never be the latter.
    ///
    /// The input is written while the output is read. One after the other would deadlock the first
    /// time a command copies its input to its output and fills the channel's window — `tar`, `cat`
    /// and `docker load` all do it.
    pub async fn exec_with_input(
        &self,
        command: &str,
        input: &[u8],
        timeout: Duration,
        max_output_bytes: usize,
    ) -> Result<crate::ExecCapture, ShellError> {
        let started = Instant::now();
        let OpenedChannel {
            mut channel,
            held: _held,
        } = self.open_session_channel_for("a command", ChannelHolder::Exec).await?;
        if let Err(error) = channel.exec(true, command.to_owned()).await {
            let error = self.channel_failure(&format!("`{command}` could not be started"), &error);
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }

        let mut early = Early::default();
        if let Err(error) = await_command_reply(&mut channel, self, "the command", &mut early).await {
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }

        let (mut reading, writing) = channel.split();
        // Behind an `Arc` because the writer task owns a copy of it: the same half is what
        // closes the channel when this read ends without the server having closed it.
        let writing = Arc::new(writing);
        let bytes = input.to_vec();
        let writer = tokio::spawn({
            let writing = Arc::clone(&writing);
            async move {
                writing.data_bytes(bytes).await?;
                writing.eof().await
            }
        });

        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        early.split_into(&mut stdout, &mut stderr);

        let mut exit_code = None;
        let mut truncated = false;
        // Set when the server said Close itself: the one way this read ends with nothing left to
        // release. A timeout, a full output ceiling or a vanished connection all end with a
        // channel the server is still holding, and those are closed below.
        let mut server_closed = false;

        let collect = async {
            // Read until the channel closes, not until it ends: the exit status is sent after the
            // last byte, and the status is half of what the caller asked for.
            while let Some(message) = reading.wait().await {
                match message {
                    ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
                    // Stream 1 is standard error; there is no other stream this talks to.
                    ChannelMsg::ExtendedData { data, ext: 1 } => stderr.extend_from_slice(&data),
                    ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                    ChannelMsg::Close => {
                        server_closed = true;
                        break;
                    }
                    _ => {}
                }
                if stdout.len() + stderr.len() > max_output_bytes {
                    truncated = true;
                    break;
                }
            }
        };

        let timed_out = tokio::time::timeout(timeout, collect).await.is_err();
        // Either way the writer is finished with, and its outcome is deliberately ignored: a
        // command that exited without reading all of its input answers with its exit status, and a
        // write error would only restate that.
        writer.abort();

        if !server_closed {
            // A timeout leaves the command running on the far side; a full ceiling leaves it
            // mid-write. Either way the channel still holds a session slot, and the server frees
            // the slot only when it is told Close — which the reader this ends with will not send.
            let _ = writing.eof().await;
            let _ = writing.close().await;
        }

        if timed_out {
            return Err(ShellError::ssh_timeout(&self.host, self.port, whole_seconds(timeout)));
        }

        Ok(crate::ExecCapture {
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            stderr: String::from_utf8_lossy(&stderr).into_owned(),
            exit_code,
            duration: started.elapsed(),
            truncated,
        })
    }

    /// Starts one command and hands back both of its directions while it runs.
    ///
    /// [`exec_with_input`](Self::exec_with_input) is the same channel with the input already known:
    /// an archive, a password, a document. A transfer has no such moment — the bytes are still being
    /// read from a disk or a container when the command starts — so the caller needs the channel
    /// itself. The two halves are independent values, which is what lets one task write while
    /// another reads: a command that copies its input to its output (`tar`, `cat`, `docker load`)
    /// deadlocks the moment nobody drains the other direction.
    ///
    /// The exit status and the command's own complaints are kept by the reader task, because they
    /// arrive after the last byte and are the only account of why a stream ended early.
    pub async fn open_exec_command(&self, command: &str) -> Result<ExecCommand, ShellError> {
        let OpenedChannel { mut channel, held } =
            self.open_session_channel_for("a command", ChannelHolder::Exec).await?;
        if let Err(error) = channel.exec(true, command.to_owned()).await {
            let error = self.channel_failure(&format!("`{command}` could not be started"), &error);
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }

        let mut early = Early::default();
        if let Err(error) = await_command_reply(&mut channel, self, "the command", &mut early).await {
            close_channel_quietly(&mut channel).await;
            return Err(error);
        }

        let (reading, writing) = channel.split();
        let writing = Arc::new(writing);
        let (sender, output) = mpsc::channel(OUTPUT_BACKLOG);
        let tail = Arc::new(Mutex::new(CommandTail::default()));
        // The slot is shared: the reader holds one, the input half holds the other, and the slot
        // frees when the last of them ends — a channel whose halves live in two tasks is one
        // held channel, not two.
        spawn_command_reader(
            reading,
            sender,
            Arc::clone(&tail),
            early,
            Arc::clone(&writing),
            held.clone(),
        );

        Ok(ExecCommand {
            input: ExecInput {
                writing,
                ended: AtomicBool::new(false),
                host: self.host.clone(),
                port: self.port,
                _held: held,
            },
            output: ExecOutput { output, tail },
        })
    }
}

/// How much of a command's standard error is kept for the message that explains a failure.
///
/// An error is not a data dump: the reason is in the first line or two, and the rest would only
/// grow a value that is copied into an envelope.
const MAX_STDERR_BYTES: usize = 16 * 1024;

/// One command's two directions, while it runs.
pub struct ExecCommand {
    input: ExecInput,
    output: ExecOutput,
}

impl ExecCommand {
    /// The two halves as separate values, so each can be moved into the task that owns it.
    pub fn split(self) -> (ExecInput, ExecOutput) {
        (self.input, self.output)
    }
}

/// The writing half of a running command: its standard input.
///
/// Dropping it ends the command's input. That is what makes an abandoned transfer stop: a `tar` or
/// a `load` waiting for bytes nobody will send sees end-of-file and exits instead of holding a
/// channel open for the life of the connection.
pub struct ExecInput {
    writing: Arc<ChannelWriteHalf<Msg>>,
    /// Whether `end` already sent the end of input, so dropping does not send it twice.
    ended: AtomicBool,
    host: String,
    port: u16,
    /// One of the two holds on the channel's budget slot; the other is with the reader task. The
    /// slot frees when the last hold ends — the field exists to be held, not to be read.
    _held: HeldChannel,
}

impl ExecInput {
    /// Bytes for the command's standard input.
    pub async fn write(&self, data: &[u8]) -> Result<(), ShellError> {
        if data.is_empty() {
            return Ok(());
        }
        self.writing
            .data_bytes(data.to_vec())
            .await
            .map_err(|error| self.failure("the command's input could not be written", &error))
    }

    /// Ends the command's standard input without closing the channel, the half-close a `tar xf -`
    /// waits for. Calling it twice is allowed.
    pub async fn end(&self) -> Result<(), ShellError> {
        self.ended.store(true, Ordering::SeqCst);
        self.writing
            .eof()
            .await
            .map_err(|error| self.failure("the command's input could not be ended", &error))
    }

    fn failure(&self, what: &str, error: &russh::Error) -> ShellError {
        ShellError::ssh_channel_failed(&self.host, self.port, format!("{what}: {error}"))
    }
}

impl Drop for ExecInput {
    fn drop(&mut self) {
        if self.ended.load(Ordering::SeqCst) {
            return;
        }
        // A half-close, not a close: the command may still be writing its answer, and this is the
        // ordinary end of every upload. The close that follows an abandoned transfer comes from the
        // reader task, which knows whether anybody is still reading.
        let writing = Arc::clone(&self.writing);
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let _ = writing.eof().await;
            });
        }
    }
}

/// The reading half of a running command: its standard output, and the ending it reported.
pub struct ExecOutput {
    output: mpsc::Receiver<Vec<u8>>,
    tail: Arc<Mutex<CommandTail>>,
}

impl ExecOutput {
    /// The next chunk of standard output, or nothing when the command's channel ended.
    pub async fn next(&mut self) -> Option<Vec<u8>> {
        self.output.recv().await
    }

    /// The status the server reported, once the output has ended. A command still running has none.
    pub fn exit_code(&self) -> Option<u32> {
        self.tail.lock().ok().and_then(|tail| tail.exit_code)
    }

    /// What the command wrote to standard error, up to the amount kept for an error message.
    pub fn stderr(&self) -> String {
        self.tail.lock().map(|tail| tail.stderr.clone()).unwrap_or_default()
    }
}

/// What the reader keeps from a command besides its output.
#[derive(Default)]
struct CommandTail {
    exit_code: Option<u32>,
    stderr: String,
}

/// Forwards a command's output until its channel ends, keeping the status and the error stream.
///
/// Standard output goes to the caller and standard error stays here: a tar stream and a runtime's
/// warning cannot share bytes, and a warning mixed into an archive corrupts it.
///
/// The write half is held only so an abandoned read can close the channel. Closing matters: a
/// command whose output nobody reads blocks on a full window, and a `docker exec` left running
/// because a download was refused is a process nobody would think to look for.
fn spawn_command_reader(
    mut reading: ChannelReadHalf,
    sender: mpsc::Sender<Vec<u8>>,
    tail: Arc<Mutex<CommandTail>>,
    early: Early,
    writing: Arc<ChannelWriteHalf<Msg>>,
    held: HeldChannel,
) {
    tokio::spawn(async move {
        // The slot rides with the reader: it is released when this task ends, however it ends —
        // the channel's own close, or a caller that stopped reading.
        let _kept_alive = &held;
        for (error, data) in early.chunks {
            if error {
                record_stderr(&tail, &data);
            } else if sender.send(data).await.is_err() {
                close_channel(&writing).await;
                return;
            }
        }
        loop {
            match reading.wait().await {
                Some(ChannelMsg::Data { data }) => {
                    if sender.send(data.to_vec()).await.is_err() {
                        close_channel(&writing).await;
                        return;
                    }
                }
                Some(ChannelMsg::ExtendedData { data, ext: 1 }) => record_stderr(&tail, &data),
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    if let Ok(mut tail) = tail.lock() {
                        tail.exit_code = Some(exit_status);
                    }
                }
                Some(ChannelMsg::Close) | None => break,
                // An end of file is not the end of the channel: the status is sent after the last
                // byte and before the close. Window adjustments and other requests are not this
                // reader's business either.
                _ => {}
            }
        }
    });
}

fn record_stderr(tail: &Arc<Mutex<CommandTail>>, data: &[u8]) {
    let Ok(mut tail) = tail.lock() else {
        return;
    };
    let room = MAX_STDERR_BYTES.saturating_sub(tail.stderr.len());
    if room == 0 {
        return;
    }
    let take = room.min(data.len());
    match std::str::from_utf8(&data[..take]) {
        Ok(text) => tail.stderr.push_str(text),
        // A cut in the middle of a character is the one case worth repairing: the rest of the
        // buffer is not valid on its own, and lossy conversion is what the old capture did too.
        Err(_) => tail.stderr.push_str(&String::from_utf8_lossy(&data[..take])),
    }
}

async fn close_channel(writing: &ChannelWriteHalf<Msg>) {
    let _ = writing.eof().await;
    let _ = writing.close().await;
}

/// Output that arrived while a request was still waiting for its answer.
///
/// A server may speak before it acknowledges: a command that starts writing while the
/// acknowledgement is still in flight produces real output, and discarding it because the reply
/// had not arrived would lose the beginning of every fast command.
#[derive(Default)]
struct Early {
    /// Chunks in the order the server sent them, with whether each came on the error stream.
    chunks: Vec<(bool, Vec<u8>)>,
}

impl Early {
    /// Adds the chunks to the stream each one belongs to.
    fn split_into(self, stdout: &mut Vec<u8>, stderr: &mut Vec<u8>) {
        for (error, data) in self.chunks {
            if error {
                stderr.extend_from_slice(&data);
            } else {
                stdout.extend_from_slice(&data);
            }
        }
    }
}

/// Waits for the server's answer to a request that asked for one.
async fn await_command_reply(
    channel: &mut Channel<Msg>,
    session: &SshSession,
    what: &str,
    early: &mut Early,
) -> Result<(), ShellError> {
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Success) => return Ok(()),
            Some(ChannelMsg::Failure) => {
                return Err(ShellError::ssh_channel_failed(
                    &session.host,
                    session.port,
                    format!("the server refused {what}"),
                ));
            }
            Some(ChannelMsg::Eof | ChannelMsg::Close) | None => {
                return Err(ShellError::ssh_channel_failed(
                    &session.host,
                    session.port,
                    format!("the channel ended before the server answered for {what}"),
                ));
            }
            Some(ChannelMsg::Data { data }) => early.chunks.push((false, data.to_vec())),
            Some(ChannelMsg::ExtendedData { data, ext }) => early.chunks.push((ext == 1, data.to_vec())),
            // A window adjustment, an exit status, another request's answer: not this answer.
            Some(_) => {}
        }
    }
}

/// Forwards everything a command's channel produces until the channel ends.
///
/// Standard error is forwarded on the same stream as standard output, because a pty merges them
/// anyway: a reader showing a container's terminal has one place to put its words, and dropping
/// the error stream would leave a command that failed with nothing to show for it.
///
/// Dropping the sender is what ends the caller's stream, and it happens when the channel ends.
/// `Eof` alone does not end it: the exit status is sent after the last byte and before the close.
fn spawn_output_reader(
    mut reading: ChannelReadHalf,
    sender: mpsc::Sender<Vec<u8>>,
    exit_code: Arc<Mutex<Option<u32>>>,
    early: Early,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        for (_, data) in early.chunks {
            if sender.send(data).await.is_err() {
                return;
            }
        }
        loop {
            match reading.wait().await {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    if sender.send(data.to_vec()).await.is_err() {
                        // Nobody is reading any more. Stop reading rather than buffer a terminal
                        // nobody asked to see.
                        return;
                    }
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    if let Ok(mut slot) = exit_code.lock() {
                        *slot = Some(exit_status);
                    }
                }
                Some(ChannelMsg::Close) | None => return,
                Some(_) => {}
            }
        }
    })
}

/// A receiver whose sender is already gone: reading it ends at once.
fn ended_output() -> mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = mpsc::channel(1);
    drop(sender);
    receiver
}

/// The tests that need a real server. They are ignored by default, so a normal `cargo test`
/// run needs nothing but a machine, and they take everything they touch from the environment:
///
/// ```text
/// SEVENSHELL_TEST_HOST  SEVENSHELL_TEST_PORT  SEVENSHELL_TEST_USER  SEVENSHELL_TEST_PASSWORD
/// ```
///
/// They are written for a password account. Run them against a server you are willing to open
/// a shell on with `cargo test -p sevenshell-ssh -- --ignored`; without the variables they say
/// so and do nothing, rather than failing on a missing name.
#[cfg(test)]
mod live_tests {
    use super::*;
    use crate::probe_host_key;
    use sevenshell_error::{ErrorCode, OperationOutcome};
    use sevenshell_types::PresentedHostKey;
    use tokio::sync::mpsc;

    /// The server the environment points at.
    struct Lab {
        host: String,
        port: u16,
        user: String,
        password: String,
    }

    fn lab() -> Option<Lab> {
        let host = std::env::var("SEVENSHELL_TEST_HOST").ok()?;
        let port = std::env::var("SEVENSHELL_TEST_PORT").ok()?.parse().ok()?;
        let user = std::env::var("SEVENSHELL_TEST_USER").ok()?;
        let password = std::env::var("SEVENSHELL_TEST_PASSWORD").ok()?;
        Some(Lab {
            host,
            port,
            user,
            password,
        })
    }

    /// Announced once, so a run that does nothing says why.
    fn no_lab() {
        eprintln!(
            "no lab: set SEVENSHELL_TEST_HOST, SEVENSHELL_TEST_PORT, SEVENSHELL_TEST_USER and \
             SEVENSHELL_TEST_PASSWORD to run this test"
        );
    }

    fn request(lab: &Lab, expected_host_key: PresentedHostKey, credential: Credential) -> OpenRequest {
        OpenRequest {
            forward_agent: false,
            target: Target {
                host: lab.host.clone(),
                port: lab.port,
                user: lab.user.clone(),
            },
            credential,
            terminal_type: "xterm-256color".to_owned(),
            keepalive_seconds: 15,
            timeout: Duration::from_secs(20),
            expected_host_key,
            size: TerminalSize::default(),
            route: Route::Direct,
            purpose: Purpose::Terminal,
        }
    }

    /// Everything the terminal says until it says the needle, or the wait runs out.
    async fn output_until(events: &mut mpsc::Receiver<ChannelEvent>, needle: &str) -> String {
        let mut seen = String::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            match tokio::time::timeout(left, events.recv()).await {
                Ok(Some(ChannelEvent::Data(data))) => {
                    seen.push_str(&String::from_utf8_lossy(&data));
                    if seen.contains(needle) {
                        return seen;
                    }
                }
                Ok(Some(ChannelEvent::Closed { reason })) => panic!("the session closed early: {reason:?}"),
                Ok(None) => panic!("the session ended without producing {needle}: {seen}"),
                Err(_) => panic!("the terminal never produced {needle}: {seen}"),
            }
        }
    }

    #[tokio::test]
    #[ignore = "needs a live server; see this module's comment"]
    async fn a_live_server_is_verified_and_then_hands_over_a_shell() {
        let Some(lab) = lab() else {
            no_lab();
            return;
        };

        let key = probe_host_key(&lab.host, lab.port, Duration::from_secs(10))
            .await
            .expect("the server's key");
        assert!(key.fingerprint.starts_with("SHA256:"));
        assert!(!key.key_type.is_empty());
        assert!(!key.public_key.is_empty());

        let (events, mut output) = mpsc::channel(64);
        let session = SshSession::open(request(&lab, key, Credential::Password(lab.password.clone())), events)
            .await
            .expect("an authenticated session");

        let marker = "sevenshell-live-test";
        session
            .write(format!("echo {marker}\n").as_bytes())
            .await
            .expect("a write to the terminal");
        assert!(output_until(&mut output, marker).await.contains(marker));

        session.resize(100, 40).await.expect("a resize");
        session.close().await.expect("a clean close");

        // A closed session always ends with the one event a caller can wait for.
        let mut closed = false;
        while let Some(event) = output.recv().await {
            if let ChannelEvent::Closed { .. } = event {
                closed = true;
            }
        }
        assert!(closed, "the caller was never told the channel closed");
    }

    #[tokio::test]
    #[ignore = "needs a live server; see this module's comment"]
    async fn a_live_server_with_a_key_that_changed_is_refused_before_authentication() {
        let Some(lab) = lab() else {
            no_lab();
            return;
        };

        let key = probe_host_key(&lab.host, lab.port, Duration::from_secs(10))
            .await
            .expect("the server's key");

        // The same key type with different material: what a machine that swapped its key
        // looks like to the connection that remembers the old one.
        let mut changed = key.clone();
        changed.public_key = match key.public_key.strip_prefix('A') {
            Some(rest) => format!("B{rest}"),
            None => format!("A{}", key.public_key),
        };

        let (events, _output) = mpsc::channel(4);
        match SshSession::open(
            request(&lab, changed, Credential::Password(lab.password.clone())),
            events,
        )
        .await
        {
            Ok(_) => panic!("a changed key must never be authenticated against"),
            Err(error) => {
                assert_eq!(error.code(), ErrorCode::SshHostKeyMismatch);
                // The password was never offered, and the envelope has to say so.
                assert_eq!(error.outcome(), OperationOutcome::NotSent);
            }
        }
    }
}
