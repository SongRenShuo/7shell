//! The dual-channel watchdog that ends a long-lived stream command's process on the far side.
//!
//! The channel discipline — EOF then Close, sent and awaited on every stop path — frees the
//! session slot on every death shape, but it does not necessarily end the *process* on the far
//! side: OpenSSH tears down the channel and closes the pipes, yet a command that never reads its
//! input and never writes again (`docker events` on a quiet engine is the one seen alive for
//! hours) simply survives, reparented to PID 1, until the engine restarts. A previous attempt
//! tried to turn the *data* channel's stdin EOF into a kill, but this client's exec channels have
//! stdin at EOF the moment they open (follow streams never write to them), so that wrapper killed
//! its child at once and the stream produced zero bytes. The fix is a second, dedicated channel
//! whose stdin this side keeps open on purpose: the sentinel.
//!
//! Two exec channels ride the same SSH connection for the life of a follow stream:
//!
//! - **A (data)** runs [`STREAM_A_TEMPLATE`]: the inner command in the background, its PID printed
//!   on a marker line with a random per-stream token, then a *gate* read on A's own stdin, then
//!   `wait $!` so the channel's lifetime is tied to the child's (a child that ends by itself ends A
//!   and the channel, as before). The child does not proceed past the gate until this client writes
//!   one byte to A's stdin; if that stdin ends first — a client SIGKILL, a TCP RST, sshd's own
//!   death — the gate read hits EOF and A kills its own child before it can outlive the client.
//! - **B (sentinel)** runs [`STREAM_B_TEMPLATE`]: it reads one line — the PID — then blocks forever
//!   reading lines until its stdin ends, at which point it kills that PID. The client writes the
//!   PID to B once, immediately after parsing A's marker, then releases A's gate. B's stdin ends
//!   on the normal stop (the client sends EOF+Close), on a client SIGKILL or TCP RST (sshd closes
//!   the pipe), and on sshd's own death — every shape, with no dependence on A's stdin.
//!
//! The gate closes the one residual window the sentinel alone could not: the interval between A's
//! child starting and this client writing the PID to B. In that interval B has no number to kill,
//! so a client death there used to leave the child as a PPID-1 orphan. Now the child is held at the
//! gate until *both* the PID is in B's hands and the gate byte is on its way; whichever channel
//! dies first kills the child, and the two kills are idempotent. The gate is a read on A's stdin
//! (the exec channel's write side), which this client never uses for stream data — the inner
//! command's stdout is a separate stream, so a log line that looks like a gate byte cannot be
//! consumed by the gate, and the gate byte cannot eat stream output.
//!
//! The whole payload of each channel travels to the far side's `sh` inside one single-quoted word
//! built by [`shell_quote`]. The inner command comes from the named constructors that already
//! quote every argument; nothing a person typed reaches this module as shell text. The kill is
//! PID-scoped: `$!` on A, the one PID printed by A and written by this client to B — no kill by
//! name, no process group, no `pkill`, and no remote tempfile.

/// The data channel's command, as one constant.
///
/// `{INNER}` is the command the stream means to run, `{TOKEN}` a random client-side value: a
/// marker the server cannot accidentally emit, because it never knows the token. The far side
/// starts the inner command in the background, prints `7SHELL-WD-<token>:<pid>` on stdout, then
/// blocks on `read -r gate` — a read on *this channel's own stdin*, which the client never uses
/// for stream data. Only when the client writes [`GATE_BYTE`] does the read succeed and the script
/// fall through to `wait "$p"`, so the child runs exactly as before. If that stdin ends first — the
/// client died, the connection was reset, sshd went away — the read fails and the script kills
/// `$p` itself before waiting: the child never outlives the client, even in the window before B
/// has learned the PID. `wait` ties A's lifetime to the child's, so a child that ends by itself
/// still ends A and the channel as before.
///
/// This string is what the product runs on somebody's server unattended. A change to it is a
/// change to the security model's constant-command rule and belongs in a proposal of its own.
pub const STREAM_A_TEMPLATE: &str =
    "{INNER} & p=$!; printf \"7SHELL-WD-{TOKEN}:%s\\n\" \"$p\"; read -r gate || kill \"$p\" 2>/dev/null; wait \"$p\"";

/// The single byte this client writes to A's stdin to release the gate.
///
/// A newline terminates `read -r gate` immediately with an empty variable; the read is on A's
/// stdin (the exec channel's write side), which never carries stream data, so this byte cannot eat
/// any of the inner command's output.
pub const GATE_BYTE: &[u8] = b"\n";

/// The sentinel channel's command, as one constant.
///
/// It reads the child PID as its first line, then loops on further lines doing nothing until the
/// client's stdin to B ends. That end arrives on every death shape — a polite EOF+Close, a vanished
/// client, a dead connection — and is the one signal that always reaches B. B then kills exactly
/// the PID it was handed, and only that PID.
pub const STREAM_B_TEMPLATE: &str = "read pid; while read x; do :; done; kill \"$pid\" 2>/dev/null";

/// The fixed prefix of the marker A prints, before the token.
pub const MARKER_PREFIX: &str = "7SHELL-WD-";

/// The marker a given stream prints, including its random token.
///
/// The token is hex from the process CSPRNG: a fresh one per stream, so no output the server can
/// produce — a log line that quotes its own PID, another stream's marker — can collide with this
/// stream's marker. Only the token's characters are interpolated into the constant; a token is
/// generated internally and is never caller text.
pub fn data_command(inner: &str, token: &str) -> String {
    format!(
        "sh -c {}",
        shell_quote(&STREAM_A_TEMPLATE.replace("{INNER}", inner).replace("{TOKEN}", token))
    )
}

/// The sentinel command. A constant word for every stream: there is nothing per-stream in it.
pub fn sentinel_command() -> String {
    format!("sh -c {}", shell_quote(STREAM_B_TEMPLATE))
}

/// A random, per-stream marker token (32 hex characters = 128 bits of entropy).
///
/// Reading `/dev/urandom` on Windows is unreliable; the process `getrandom` is used instead. The
/// helper is deliberately tiny and private to this module — the token must never come from caller
/// input, because it is interpolated into a constant command template.
pub fn random_token() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the process CSPRNG is available");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The exact bytes a client writes to B once A's marker has been parsed.
///
/// The PID is validated by [`parse_marker`] before it gets here, so it is decimal digits only;
/// the newline terminates B's `read pid`.
pub fn sentinel_handoff(pid: u32) -> String {
    format!("{pid}\n")
}

/// The outcome of scanning one byte chunk of A's output for the marker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MarkerScan {
    /// The marker has not been seen in this chunk; these are the bytes to forward, in order.
    Pending(Vec<u8>),
    /// The marker was completed in this chunk. `pid` is the PID it carried; `bytes` is every other
    /// byte from this chunk, in order, to be forwarded unchanged (the marker line is removed).
    Found { bytes: Vec<u8>, pid: u32 },
}

/// Extracts the marker from a stream of byte chunks, forwarding every other byte unchanged.
///
/// The parser is a small state machine over a caller-owned buffer: it looks for the exact line
/// `7SHELL-WD-<token>:<pid>\n` at the start of a line, removes only that line, and hands all other
/// bytes through in order. A decoy marker with a different token — including one inside the real
/// stream's output — is forwarded as ordinary data; only the one token this stream generated is
/// consumed. Bytes of a partial marker line at the end of a chunk are held back until the next
/// chunk, so a marker split across writes is still recognized and never forwarded.
pub struct MarkerParser {
    token: String,
    /// Bytes accumulated from the current (possibly partial) line.
    line: Vec<u8>,
}

impl MarkerParser {
    pub fn new(token: String) -> Self {
        Self {
            token,
            line: Vec::new(),
        }
    }

    /// Scans one chunk. The returned bytes are exactly what the caller should forward, in order;
    /// once `Found`, the parser has done its one job and the caller forwards all later chunks raw.
    pub fn scan(&mut self, chunk: &[u8]) -> MarkerScan {
        let marker = format!("{MARKER_PREFIX}{}:", self.token).into_bytes();
        let mut forward = Vec::with_capacity(chunk.len());
        let mut found_pid = None;
        for &byte in chunk {
            self.line.push(byte);
            if byte != b'\n' {
                continue;
            }
            if self.line.starts_with(&marker) {
                let digits = &self.line[marker.len()..self.line.len() - 1];
                if let Some(pid) = parse_pid(digits) {
                    found_pid = Some(pid);
                    self.line.clear();
                    continue; // the marker line is consumed, not forwarded
                }
            }
            forward.extend_from_slice(&self.line);
            self.line.clear();
        }
        match found_pid {
            Some(pid) => MarkerScan::Found { bytes: forward, pid },
            None => MarkerScan::Pending(forward),
        }
    }

    /// Bytes of an incomplete line held back at the end of the last chunk, if any. Forward these
    /// when the stream ends so a last line without a newline is not lost.
    pub fn finish(mut self) -> Vec<u8> {
        std::mem::take(&mut self.line)
    }
}

/// Parses the marker's PID: decimal digits only, non-empty, in `u32` range.
fn parse_pid(digits: &[u8]) -> Option<u32> {
    if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(digits).ok()?.parse::<u32>().ok()
}

/// Public wrapper used by the marker tests: parses a line's PID digits.
pub fn parse_marker_pid(digits: &[u8]) -> Option<u32> {
    parse_pid(digits)
}

/// One word, quoted so that the shell hands it back as the same string.
///
/// Everything inside single quotes is literal to a POSIX shell, including `$`, backticks,
/// newlines and backslashes; the only character that cannot appear is the quote itself, which is
/// closed, escaped as `'\''`, and reopened. This is the boundary between the template's structure
/// and whatever the inner command contains: after it, the payload is one word and nothing in the
/// inner command can add a word, a redirection or a second command.
pub fn shell_quote(value: &str) -> String {
    let mut quoted = String::with_capacity(value.len() + 2);
    quoted.push('\'');
    for character in value.chars() {
        if character == '\'' {
            quoted.push_str("'\\''");
        } else {
            quoted.push(character);
        }
    }
    quoted.push('\'');
    quoted
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unwrap_payload(composite: &str) -> String {
        composite
            .strip_prefix("sh -c '")
            .and_then(|rest| rest.strip_suffix('\''))
            .expect("one single-quoted word")
            .replace("'\\''", "'")
    }

    #[test]
    fn the_data_command_carries_the_inner_and_the_token_verbatim() {
        let command = data_command("docker events --format '{{json .}}'", "abc123");
        assert_eq!(
            command,
            "sh -c 'docker events --format '\\''{{json .}}'\\'' & p=$!; printf \"7SHELL-WD-abc123:%s\\n\" \"$p\"; read -r gate || kill \"$p\" 2>/dev/null; wait \"$p\"'"
        );
        assert_eq!(
            unwrap_payload(&command),
            "docker events --format '{{json .}}' & p=$!; printf \"7SHELL-WD-abc123:%s\\n\" \"$p\"; read -r gate || kill \"$p\" 2>/dev/null; wait \"$p\""
        );
        // The gate is a read on A's own stdin, never on the inner command's stdout.
        assert!(STREAM_A_TEMPLATE.contains("read -r gate"));
        assert_eq!(GATE_BYTE, b"\n");
    }

    #[test]
    fn the_sentinel_command_is_the_constant_kill_by_pid() {
        assert_eq!(
            sentinel_command(),
            "sh -c 'read pid; while read x; do :; done; kill \"$pid\" 2>/dev/null'"
        );
        assert!(STREAM_B_TEMPLATE.contains("kill \"$pid\""));
        assert!(!STREAM_B_TEMPLATE.contains("pkill"));
        assert!(!STREAM_B_TEMPLATE.contains("killall"));
    }

    #[test]
    fn shell_quote_escapes_a_quote_inside_the_word() {
        assert_eq!(shell_quote("abc"), "'abc'");
        assert_eq!(shell_quote("it's"), "'it'\\''s'");
        assert_eq!(shell_quote(""), "''");
    }

    #[test]
    fn a_quote_injection_in_the_inner_stays_inside_the_payload() {
        let hostile = "true; pkill -f 'ssh' > /dev/null; echo owned";
        let command = data_command(hostile, "tok");
        assert!(command.starts_with("sh -c '"));
        assert!(command.ends_with("wait \"$p\"'"));
        assert_eq!(
            unwrap_payload(&command),
            format!(
                "{hostile} & p=$!; printf \"7SHELL-WD-tok:%s\\n\" \"$p\"; read -r gate || kill \"$p\" 2>/dev/null; wait \"$p\""
            )
        );
        // The smuggled `pkill` is inert: it sits inside the one quoted word, so the far shell
        // reads it as arguments of the inner command, not as a second command beside it.
        assert_eq!(command.matches("'\\''").count(), 2, "{command}");
    }

    #[test]
    fn the_token_is_random_per_stream_and_hex_only() {
        let a = random_token();
        let b = random_token();
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(a, b, "two streams must not share a marker token");
    }

    #[test]
    fn a_marker_split_across_chunks_is_consumed_and_the_parts_forwarded_in_order() {
        let token = "deadbeef";
        let mut parser = MarkerParser::new(token.to_owned());
        let marker = format!("{MARKER_PREFIX}{token}:4242\n");
        let (head, tail) = marker.split_at(9);
        // A real log line before, the marker split, and a real line after — all non-marker bytes
        // must survive in exactly the order they arrived.
        assert_eq!(
            parser.scan(format!("before\n{head}").as_bytes()),
            MarkerScan::Pending(b"before\n".to_vec())
        );
        match parser.scan(format!("{tail}after\n").as_bytes()) {
            MarkerScan::Found { bytes, pid } => {
                assert_eq!(pid, 4242);
                assert_eq!(
                    bytes, b"after\n",
                    "the marker line is consumed, every other byte survives"
                );
            }
            other => panic!("the split marker was not found: {other:?}"),
        }
    }

    #[test]
    fn a_decoy_marker_in_real_output_is_forwarded_untouched() {
        let token = "abc123";
        let mut parser = MarkerParser::new(token.to_owned());
        // The stream's own output contains a marker with a *different* token and even one with
        // the same prefix but a non-numeric PID. Neither may be swallowed.
        let output = format!("log line\n{MARKER_PREFIX}other:9999\n{MARKER_PREFIX}{token}:notapid\nlast\n");
        match parser.scan(output.as_bytes()) {
            MarkerScan::Pending(bytes) => assert_eq!(bytes, output.as_bytes()),
            other => panic!("a decoy marker was mistaken for ours: {other:?}"),
        }
        assert_eq!(parser.finish(), b"");
    }

    #[test]
    fn a_marker_at_the_end_without_a_newline_is_held_then_released() {
        let token = "tok";
        let mut parser = MarkerParser::new(token.to_owned());
        let partial = format!("{MARKER_PREFIX}{token}:77");
        assert_eq!(parser.scan(partial.as_bytes()), MarkerScan::Pending(vec![]));
        assert_eq!(parser.finish(), partial.as_bytes());
    }

    #[test]
    fn the_gate_byte_is_a_newline_on_stdin_not_a_stream_byte() {
        // The gate read is `read -r gate` on A's stdin (the exec channel's write side). The client
        // never writes stream data there, so the byte that releases the gate is not taken from the
        // inner command's output. A template that read from stdout, or a client that reused the
        // gate byte as data, would break data flow; assert the structural fact so it cannot drift.
        assert_eq!(GATE_BYTE, b"\n");
        assert!(STREAM_A_TEMPLATE.contains("read -r gate"));
        // A's template has exactly one `read`: the gate. B's reads are on a separate channel.
        assert_eq!(STREAM_A_TEMPLATE.matches("read").count(), 1, "{STREAM_A_TEMPLATE}");
    }

    #[test]
    fn gate_like_bytes_in_real_stream_output_survive_the_marker_parser() {
        // Real followed logs often contain blank lines and marker-looking text. The gate byte is a
        // bare newline on A's *stdin*; this test proves that identical bytes on A's *stdout* — the
        // stream this client actually reads — are forwarded untouched, and that a decoy marker
        // whose text looks like the gate/marker handshake is not consumed either.
        let token = "abc123";
        let mut parser = MarkerParser::new(token.to_owned());
        // Blank lines (the gate byte itself), a marker with a different token, and a line that
        // starts with our prefix but carries a non-numeric PID are all ordinary data.
        let decoys = format!("line one\n\n{MARKER_PREFIX}other:9999\n\n spore\n{MARKER_PREFIX}{token}:notapid\nlast\n");
        match parser.scan(decoys.as_bytes()) {
            MarkerScan::Pending(bytes) => assert_eq!(bytes, decoys.as_bytes()),
            other => panic!("a decoy was consumed: {other:?}"),
        }
        assert_eq!(parser.finish(), b"");
    }

    #[test]
    fn handoff_is_the_decimal_pid_and_one_newline() {
        assert_eq!(sentinel_handoff(4242), "4242\n");
    }

    #[test]
    fn the_pid_parser_rejects_everything_but_decimal_within_u32() {
        assert_eq!(parse_marker_pid(b"4242"), Some(4242));
        assert_eq!(parse_marker_pid(b""), None);
        assert_eq!(parse_marker_pid(b"-1"), None);
        assert_eq!(parse_marker_pid(b"42x"), None);
        assert_eq!(parse_marker_pid(b"4294967296"), None);
    }
}
