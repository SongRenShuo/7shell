//! Terminals: opening one, typing into it, resizing it, closing it.
//!
//! Keystrokes arrive and output leaves as base64 in JSON events. Bytes rather than text, on
//! purpose: a terminal stream is not UTF-8 at every boundary, and decoding it here would corrupt
//! exactly the multi-byte characters that arrive in two pieces.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::Serialize;
use sevenshell_core::Core;
use sevenshell_error::ShellError;
use sevenshell_session::OpenTerminal;
use sevenshell_term::zmodem::{Detector, DetectorEvent, Direction, EndReason, FileInfo, ReceiveEvent};
use sevenshell_types::{
    ConnectionTestOutcome, HostSystem, LocalForward, LocalShell, OpenOutcome, OpenTunnel, SecretInput, SerialPortInfo,
    Session, TerminalEncoding,
};
use sevenshell_web::should_feed;
use tauri::{AppHandle, Emitter as _, State};
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncWriteExt;

use crate::state::ShellState;
use crate::webhost::WebHost;

/// Output from a terminal, as it arrives at the interface.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalData {
    pub handle: String,
    pub base64: String,
}

/// A terminal that ended, with whatever the server said about it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalClosed {
    pub handle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Opens a terminal for a saved session.
///
/// The answer may be "a host key decision is needed first" rather than a handle: nothing is sent
/// to the server until that decision is made.
#[tauri::command]
pub async fn session_open(state: State<'_, ShellState>, session_id: String) -> Result<OpenOutcome, ShellError> {
    state.core().open_terminal(&session_id).await
}

/// What the host behind a terminal says it is: which system the session list should draw a mark for.
///
/// A question of its own rather than a field on the open, on purpose. Opening a terminal is what
/// somebody asked for, and it is answered the moment it can be — making it wait on a second round
/// trip that only decides which picture goes beside a row would put the answer to the question they
/// did not ask in front of the one they did. A host that does not answer costs that row its mark and
/// nothing else: the fields come back empty, and the one thing that does fail here — a handle whose
/// terminal has already ended — is a failure the interface drops on the floor.
#[tauri::command]
pub async fn session_system(state: State<'_, ShellState>, handle: String) -> Result<HostSystem, ShellError> {
    state.core().host_system(&handle).await
}

/// Calls off an open that is still going, and says whether there was one to call off.
///
/// A separate command rather than a handle to close: what is being stopped is an attempt, which has
/// no handle yet — that is the whole reason somebody wants to stop it.
#[tauri::command]
pub async fn session_open_cancel(state: State<'_, ShellState>, session_id: String) -> Result<bool, ShellError> {
    Ok(state.core().cancel_open(&session_id).await)
}

/// Tests a connection without opening a terminal.
///
/// The session is the editor's draft, so a password typed into the dialog can be tested before it
/// is saved. A typed secret travels only this once: nothing here stores it.
#[tauri::command]
pub async fn session_test(
    state: State<'_, ShellState>,
    session: Session,
    secret: Option<SecretInput>,
) -> Result<ConnectionTestOutcome, ShellError> {
    state.core().test_session(&session, secret).await
}

/// Sends keystrokes or pasted text, base64-encoded.
#[tauri::command]
pub async fn terminal_write(state: State<'_, ShellState>, handle: String, base64: String) -> Result<(), ShellError> {
    let data = BASE64
        .decode(base64.as_bytes())
        .map_err(|error| ShellError::app_internal(format!("the terminal input was not valid base64: {error}")))?;

    state.core().write(&handle, &data).await
}

/// Sends text in a session's encoding; the interface uses this when UTF-8 is not the session's.
#[tauri::command]
pub async fn terminal_write_text(
    state: State<'_, ShellState>,
    handle: String,
    text: String,
    encoding: TerminalEncoding,
) -> Result<(), ShellError> {
    state.core().write_text(&handle, &text, encoding).await
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, ShellState>,
    handle: String,
    columns: u32,
    rows: u32,
) -> Result<(), ShellError> {
    state.core().resize(&handle, columns, rows).await
}

#[tauri::command]
pub async fn terminal_close(state: State<'_, ShellState>, handle: String) -> Result<(), ShellError> {
    state.core().close_terminal(&handle).await
}

/// The terminals that are open, so the interface can rebuild its tabs after a reload.
#[tauri::command]
pub async fn terminals_open(state: State<'_, ShellState>) -> Result<Vec<OpenTerminal>, ShellError> {
    Ok(state.core().open_terminals().await)
}

/// The shells this machine can start, for the local-terminal picker.
///
/// Identifiers and labels only: a shell is named `pwsh`, never by the path it happens to live at.
#[tauri::command]
pub async fn terminal_local_shells(state: State<'_, ShellState>) -> Result<Vec<LocalShell>, ShellError> {
    Ok(state.core().local_shells())
}

/// The WSL distributions this machine has. Empty where WSL is not installed.
#[tauri::command]
pub async fn terminal_wsl_distros(state: State<'_, ShellState>) -> Result<Vec<String>, ShellError> {
    Ok(state.core().wsl_distros())
}

/// The serial ports this machine has, for the serial picker.
#[tauri::command]
pub async fn terminal_serial_ports(state: State<'_, ShellState>) -> Result<Vec<SerialPortInfo>, ShellError> {
    Ok(state.core().serial_ports())
}

/// The forwards that are up, with how much each has carried.
#[tauri::command]
pub async fn tunnels_open(state: State<'_, ShellState>) -> Result<Vec<OpenTunnel>, ShellError> {
    Ok(state.core().tunnels().await)
}

/// Stops one forward. Asking to stop something that is already stopped is not a failure.
#[tauri::command]
pub async fn tunnel_close(state: State<'_, ShellState>, id: String) -> Result<(), ShellError> {
    state.core().close_tunnel(&id).await
}

/// Opens one forward at runtime, on the connection the session already holds. The acknowledgement
/// is the person's answer the forwards window asks for where the matrix raises a question.
#[tauri::command]
pub async fn tunnel_runtime_open(
    state: State<'_, ShellState>,
    session_id: String,
    forward: LocalForward,
    acknowledged: Option<bool>,
) -> Result<OpenTunnel, ShellError> {
    state
        .core()
        .tunnel_open(&session_id, forward, acknowledged.unwrap_or(false))
        .await
}

/// Stops a runtime forward. The engine's stop is the same one `tunnel_close` drives.
#[tauri::command]
pub async fn tunnel_runtime_stop(state: State<'_, ShellState>, tunnel_id: String) -> Result<(), ShellError> {
    state.core().tunnel_runtime_stop(&tunnel_id).await
}

/// A ZMODEM session running on one terminal, and the file it is moving.
struct ZmodemSession {
    detector: Detector,
    incoming: Option<IncomingFile>,
    sending_name: Option<String>,
}

impl Default for ZmodemSession {
    fn default() -> Self {
        Self {
            detector: Detector::new(),
            incoming: None,
            sending_name: None,
        }
    }
}

struct IncomingFile {
    file: tokio::fs::File,
    name: String,
}

/// What the interface is told about a ZMODEM session.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ZmodemNotice {
    handle: String,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

fn notice(app: &AppHandle, handle: &str, kind: &'static str, name: Option<String>, detail: Option<String>) {
    let _ = app.emit(
        "zmodem:event",
        ZmodemNotice {
            handle: handle.to_owned(),
            kind,
            name,
            detail,
        },
    );
}

/// Turns the core's output stream into window events, and watches each terminal for ZMODEM.
///
/// The detector sits here rather than in the terminal stack: a received file needs a native save
/// dialog and a file to send needs a native picker, and this is the layer that owns both. The
/// protocol sees only bytes; the choice of where they land is made by a person, in this process.
///
/// The detector advances only when it is fed. A send that is waiting on a file read produces no
/// terminal output of its own, so an empty feed is given to every active session on a short tick;
/// without it a real `rz` receives the ZDATA header and then waits forever for the file.
///
/// **While a browser tab is carrying terminals, this pump stands down.** One terminal has exactly
/// one ZMODEM detector, and while the embedded host is serving, the detector is the host's: the
/// tab's page asks for the file, receives the bytes and answers the far side. Both detectors see
/// the same terminal output, so both would answer the same frame — the far side would get two
/// replies to one frame and two state machines would race one transfer. So every feed is gated on
/// [`sevenshell_web::should_feed`], the same rule the host reads, and a yielding pump neither
/// detects nor writes.
///
/// The window that gate cannot close: a tab that reloads drops its `/events` socket for the moment
/// of the reconnect, the count reads zero, and this pump carries the terminal until the socket is
/// back. A handshake telling the two hosts apart would outlive what it protects; the window is one
/// reload and the far side's own retry outlasts it.
pub fn pump_events(
    app: AppHandle,
    core: Arc<Core>,
    webhost: Arc<WebHost>,
    web_events: tokio::sync::broadcast::Sender<sevenshell_core::CoreEvent>,
    mut events: tokio::sync::mpsc::Receiver<sevenshell_core::CoreEvent>,
) {
    tauri::async_runtime::spawn(async move {
        let mut sessions: HashMap<String, ZmodemSession> = HashMap::new();
        let mut ticker = tokio::time::interval(Duration::from_millis(25));
        // Whether the pump is currently standing down, so the first turn of a yield is the one that
        // puts the detectors away.
        let mut yielding = false;
        loop {
            tokio::select! {
                event = events.recv() => {
                    let Some(event) = event else { break };
                    // The browser host's pump can only see the core's events through this one
                    // consumer, so they are fanned out here — and only while the host actually
                    // holds a subscriber: a host that is not serving costs the terminal stream
                    // nothing. Each event is copied once for the second consumer while it lasts.
                    // The fan-out comes before the gate on purpose: while standing down, the
                    // browser host is the one that consumes this copy.
                    if web_events.receiver_count() > 0 {
                        let _ = web_events.send(event.clone());
                    }
                    match event.event {
                        sevenshell_session::TerminalEvent::Data(bytes) => {
                            // Read once per chunk, before anything is fed: the answer is the whole
                            // reason this branch may do nothing at all.
                            if !should_feed(webhost.a_browser_is_served()) {
                                stand_by(&mut sessions, &mut yielding);
                                continue;
                            }
                            yielding = false;
                            let state = sessions.entry(event.handle.clone()).or_default();
                            feed_zmodem(&app, &core, &event.handle, state, bytes).await;
                        }
                        sevenshell_session::TerminalEvent::Closed { reason } => {
                            sessions.remove(&event.handle);
                            let payload = TerminalClosed {
                                handle: event.handle,
                                reason,
                            };
                            if let Err(error) = app.emit("terminal:closed", payload) {
                                log::warn!("a terminal ending could not be delivered: {error}");
                            }
                        }
                    }
                }
                _ = ticker.tick() => {
                    // The same gate on the tick: a standby pump must not reach a detector through
                    // the empty feed either, because that feed is what advances a send the host is
                    // already driving.
                    if !should_feed(webhost.a_browser_is_served()) {
                        stand_by(&mut sessions, &mut yielding);
                        continue;
                    }
                    yielding = false;
                    for (handle, session) in sessions.iter_mut() {
                        if session.detector.active().is_some() {
                            feed_zmodem(&app, &core, handle, session, Vec::new()).await;
                        }
                    }
                }
            }
        }
    });
}

/// Puts every detector away while the browser host is the one carrying the terminals.
///
/// Standing down is not the same as pausing: the host's detector is consuming the same bytes, so a
/// detector here that merely stops being fed would resume mid-stream on bytes belonging to the
/// middle of the host's session. Its first check would fail and it would answer the far side with
/// an abort — killing the transfer the browser is in the middle of. Forgetting the sessions instead
/// makes the handover one-way and clean: the desktop comes back on a plain stream with no state to
/// rejoin, which is exactly what the `/events` socket closing and reopening leaves it.
///
/// `yielding` is the pump's latch, so the map is cleared on the first turn of a stand-down rather
/// than on all 40 turns a second.
fn stand_by(sessions: &mut HashMap<String, ZmodemSession>, yielding: &mut bool) {
    if !*yielding {
        *yielding = true;
        sessions.clear();
    }
}

async fn feed_zmodem(app: &AppHandle, core: &Core, handle: &str, session: &mut ZmodemSession, bytes: Vec<u8>) {
    let events = match session.detector.feed(&bytes) {
        Ok(events) => events,
        Err(error) => {
            notice(app, handle, "failed", None, error.detail().map(str::to_owned));
            let abort = session.detector.abort();
            write_replies(core, handle, abort).await;
            session.incoming = None;
            return;
        }
    };

    let mut finish_sending = false;
    for event in events {
        match event {
            DetectorEvent::Output(bytes) => emit_data(app, handle, bytes),
            DetectorEvent::Reply(bytes) => {
                if let Err(error) = core.write(handle, &bytes).await {
                    log::warn!("a ZMODEM reply could not be written to {handle}: {error}");
                }
            }
            DetectorEvent::Started(direction) => {
                notice(app, handle, "started", None, None);
                if direction == Direction::Send {
                    let Some(path) = pick_file(app).await else {
                        let abort = session.detector.abort();
                        write_replies(core, handle, abort).await;
                        notice(app, handle, "cancelled", None, None);
                        return;
                    };
                    match send_from(app, core, handle, session, path).await {
                        Ok(()) => {}
                        Err(detail) => {
                            let abort = session.detector.abort();
                            write_replies(core, handle, abort).await;
                            notice(app, handle, "failed", None, Some(detail));
                            return;
                        }
                    }
                }
            }
            DetectorEvent::Received(ReceiveEvent::Offer(info)) => {
                let Some(path) = save_file(app, &info.name).await else {
                    let abort = session.detector.abort();
                    write_replies(core, handle, abort).await;
                    notice(app, handle, "cancelled", Some(info.name), None);
                    return;
                };
                match tokio::fs::File::create(&path).await {
                    Ok(file) => {
                        session.incoming = Some(IncomingFile {
                            file,
                            name: info.name.clone(),
                        });
                        notice(app, handle, "receiving", Some(info.name), None);
                    }
                    Err(error) => {
                        let abort = session.detector.abort();
                        write_replies(core, handle, abort).await;
                        notice(
                            app,
                            handle,
                            "failed",
                            Some(info.name),
                            Some(format!("the local file could not be created: {error}")),
                        );
                        return;
                    }
                }
            }
            DetectorEvent::Received(ReceiveEvent::Data(data)) => {
                let Some(incoming) = session.incoming.as_mut() else {
                    continue;
                };
                if let Err(error) = incoming.file.write_all(&data).await {
                    notice(
                        app,
                        handle,
                        "failed",
                        Some(incoming.name.clone()),
                        Some(format!("the local file could not be written: {error}")),
                    );
                    session.incoming = None;
                    let abort = session.detector.abort();
                    write_replies(core, handle, abort).await;
                    return;
                }
            }
            DetectorEvent::Received(ReceiveEvent::Complete(info)) => {
                if let Some(mut incoming) = session.incoming.take() {
                    let _ = incoming.file.flush().await;
                }
                notice(app, handle, "done", Some(info.name), None);
            }
            DetectorEvent::Received(ReceiveEvent::Skipped { name, reason }) => {
                notice(app, handle, "skipped", Some(name), Some(reason));
            }
            DetectorEvent::Sent { bytes } => {
                notice(
                    app,
                    handle,
                    "sent",
                    session.sending_name.clone(),
                    Some(bytes.to_string()),
                );
                finish_sending = true;
            }
            DetectorEvent::Ended(reason) => {
                session.incoming = None;
                let sent_name = session.sending_name.take();
                if reason == EndReason::Complete && sent_name.is_some() {
                    notice(app, handle, "finished", sent_name, None);
                }
            }
        }
    }

    if finish_sending && matches!(session.detector.active(), Some(Direction::Send)) {
        match session.detector.finish_sending() {
            Ok(events) => write_replies(core, handle, events).await,
            Err(error) => notice(app, handle, "failed", None, error.detail().map(str::to_owned)),
        }
    }
}

async fn send_from(
    app: &AppHandle,
    core: &Core,
    handle: &str,
    session: &mut ZmodemSession,
    path: PathBuf,
) -> Result<(), String> {
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|error| format!("the chosen file could not be read: {error}"))?;
    let size = metadata.len();
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| "the chosen path has no file name".to_owned())?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|age| age.as_secs());
    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|error| format!("the chosen file could not be opened: {error}"))?;
    let events = session
        .detector
        .start_sending(
            FileInfo {
                name: name.clone(),
                size,
                modified,
                // The protocol's mode field is for the far side; this side's file keeps its own.
                mode: Some(0o100644),
            },
            file,
        )
        .map_err(|error| error.detail().unwrap_or("the ZMODEM sender could not start").to_owned())?;
    session.sending_name = Some(name.clone());
    notice(app, handle, "sending", Some(name), None);
    write_replies(core, handle, events).await;
    Ok(())
}

async fn write_replies(core: &Core, handle: &str, events: Vec<DetectorEvent>) {
    for event in events {
        if let DetectorEvent::Reply(bytes) = event
            && let Err(error) = core.write(handle, &bytes).await
        {
            log::warn!("a ZMODEM reply could not be written to {handle}: {error}");
        }
    }
}

fn emit_data(app: &AppHandle, handle: &str, bytes: Vec<u8>) {
    let payload = TerminalData {
        handle: handle.to_owned(),
        base64: BASE64.encode(bytes),
    };
    if let Err(error) = app.emit("terminal:data", payload) {
        log::warn!("terminal output could not be delivered: {error}");
    }
}

async fn save_file(app: &AppHandle, suggested: &str) -> Option<PathBuf> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(suggested).save_file(move |path| {
        let _ = sender.send(path);
    });
    receiver.await.ok().flatten()?.into_path().ok()
}

async fn pick_file(app: &AppHandle) -> Option<PathBuf> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_file(move |path| {
        let _ = sender.send(path);
    });
    receiver.await.ok().flatten()?.into_path().ok()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sevenshell_vault::Vault;

    use super::*;
    use crate::webhost::WebHost;

    /// A host with no listener behind it: the counter is what the pump reads, and a test connects
    /// by taking a session guard rather than by opening a socket.
    fn a_host(directory: &std::path::Path) -> Arc<WebHost> {
        let vault = Arc::new(Vault::open_at(directory.join("vault.json")));
        vault
            .create("the-test-password")
            .expect("a fresh vault is unlocked by its creation");
        let (core, _events) = Core::new(Arc::clone(&vault));
        Arc::new(WebHost::new(core, vault, None))
    }

    /// The pump's own expression, spelled once so the assertion below is about the wiring rather
    /// than about a copy of the rule.
    fn the_pump_feeds(host: &WebHost) -> bool {
        should_feed(host.a_browser_is_served())
    }

    /// The gate the pump reads is wired to the host's counter, in the direction that matters: a
    /// connected tab makes the desktop stand down, and its departure hands the terminal back.
    #[tokio::test]
    async fn the_pump_stands_down_while_a_browser_tab_is_connected() {
        let directory = tempfile::tempdir().expect("a temp directory");
        let host = a_host(directory.path());

        assert!(!host.a_browser_is_served(), "nothing is connected before a tab arrives");
        assert!(the_pump_feeds(&host), "an unserved terminal is the desktop's to detect");

        let tab = host.session_counter_for_test().enter();
        assert!(host.a_browser_is_served(), "one open socket is one connected tab");
        assert!(
            !the_pump_feeds(&host),
            "while a tab carries the terminal the pump must neither feed nor answer"
        );

        let second = host.session_counter_for_test().enter();
        assert!(!the_pump_feeds(&host), "a second tab changes nothing about the rule");
        drop(second);

        drop(tab);
        assert!(
            !host.a_browser_is_served(),
            "the last socket closing leaves nobody looking"
        );
        assert!(the_pump_feeds(&host), "the terminal is the desktop's again");
    }

    /// A detector that stopped being fed and later resumed would answer the middle of the host's
    /// session with an abort. Standing down forgets the sessions instead, so the desktop comes back
    /// on a plain stream — and it does that once per stand-down, not on every turn of it.
    #[test]
    fn standing_down_forgets_the_detectors_and_does_it_once() {
        let mut sessions: HashMap<String, ZmodemSession> = HashMap::new();
        sessions.insert("terminal-1".to_owned(), ZmodemSession::default());
        let mut yielding = false;

        stand_by(&mut sessions, &mut yielding);
        assert!(yielding, "the pump has stood down");
        assert!(
            sessions.is_empty(),
            "a detector parked mid-session would resume on the host's bytes and abort its transfer"
        );

        // A session arriving during the stand-down is left alone by the latch: cleared on the first
        // turn already, and the pump is not feeding anything to put here again until it resumes.
        sessions.insert("terminal-2".to_owned(), ZmodemSession::default());
        stand_by(&mut sessions, &mut yielding);
        assert_eq!(
            sessions.len(),
            1,
            "the clear happens once per stand-down, not on every turn of it"
        );
    }
}
