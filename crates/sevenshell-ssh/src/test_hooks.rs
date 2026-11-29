//! Test-only seams for the residual pre-PID-write window.
//!
//! This module is compiled only when the `test-window-hook` Cargo feature is enabled. That feature
//! is off in every shipped build and is enabled only by the in-process window lab through a
//! dev-dependency, so no production code path can take a delay. The lab arms a pause with
//! [`arm_delay_before_pid_write`] or [`arm_delay_before_gate_write`], starts a watchdogged stream,
//! and kills the client while the opener is parked at the seam — deterministically, without racing
//! a microsecond-sized interval.
//!
//! The delays are **thread-local**: each `#[tokio::test]` runs on its own current-thread runtime,
//! and `tokio::spawn` executes on that same thread, so a test's armed seam is visible to its opener
//! task but cannot leak into a sibling test running in parallel.

use std::cell::Cell;
use std::time::Duration;

thread_local! {
    /// Milliseconds to pause just before the PID is written to the sentinel; zero means no pause.
    static DELAY_BEFORE_PID_WRITE_MS: Cell<u64> = const { Cell::new(0) };
    /// Milliseconds to pause just before the gate byte is written to A; zero means no pause.
    static DELAY_BEFORE_GATE_WRITE_MS: Cell<u64> = const { Cell::new(0) };
}

/// Arms (or disarms, with `0`) a delay at the PID-write seam on this thread.
pub fn arm_delay_before_pid_write(millis: u64) {
    DELAY_BEFORE_PID_WRITE_MS.set(millis);
}

/// The current delay on this thread, so a test can confirm the hook is armed.
pub fn delay_before_pid_write_ms() -> u64 {
    DELAY_BEFORE_PID_WRITE_MS.get()
}

/// Arms (or disarms, with `0`) a delay at the gate-write seam on this thread.
pub fn arm_delay_before_gate_write(millis: u64) {
    DELAY_BEFORE_GATE_WRITE_MS.set(millis);
}

/// The current gate-write delay on this thread.
pub fn delay_before_gate_write_ms() -> u64 {
    DELAY_BEFORE_GATE_WRITE_MS.get()
}

pub(super) async fn delay_before_pid_write() {
    let millis = DELAY_BEFORE_PID_WRITE_MS.get();
    if millis > 0 {
        tokio::time::sleep(Duration::from_millis(millis)).await;
    }
}

pub(super) async fn delay_before_gate_write() {
    let millis = DELAY_BEFORE_GATE_WRITE_MS.get();
    if millis > 0 {
        tokio::time::sleep(Duration::from_millis(millis)).await;
    }
}
