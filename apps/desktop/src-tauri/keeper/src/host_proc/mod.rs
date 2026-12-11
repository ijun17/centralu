//! Running and supervising one agent host, with no Tauri in sight.
//!
//! Two callers share this module (#280, option C step 1):
//!   - the app's **direct** path (`pnpm app:dev`, debug builds, non-unix targets), where the app
//!     itself is the host's parent;
//!   - the **keeper** (`centralu-keeper`, #440), a detached executable of its own that holds the
//!     host so that quitting or replacing the app does not end it.
//!
//! Both restart a crashed host by the same rules: five consecutive failures, a 30 s stable-uptime
//! reset, and an immediate stop when the host says another owner holds the data folder (#184).
//! Only where the status goes differs, and that is the `StatusSink`.
//!
//! **Where the operating system shows.** This file is the logic every OS shares, written once. The
//! mechanism that differs is the OS layer's (`crate::os`): signalling a host and its group
//! (`kill_pid`, `kill_group`), how a host is started (`own_group`, `hide_console`), how it is asked
//! to stop (`CLOSE_STDIN_TO_STOP`, `group_signal_after_exit_is_safe`), whether tsx's sh script runs as it
//! is (`RUNS_SH_SCRIPTS`) and the login-shell probe. Finding Node is `node.rs`, its per-OS candidate lists and hints
//! included, chosen by `start_plan::Os::current`, so they are tested on every OS.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

mod node;
pub mod store_work;

pub use crate::os::{hide_console, kill_group, kill_group_now, kill_pid};
use crate::os;
pub use node::resolve_node;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostInfo {
    pub port: u16,
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum HostStatus {
    Starting,
    Ready(HostInfo),
    /// A restart is in progress (which attempt number this is).
    Restarting { attempt: u32 },
    /// Gave up trying to revive it — the UI has to tell the person.
    Failed { message: String },
}

/// Where a supervisor's news goes: a Tauri event in the app, the attached windows in the keeper.
pub trait StatusSink: Send + Sync + 'static {
    fn status(&self, status: &HostStatus);
    /// A JSON line on the host's stdout that is not the ready line. Returns true when the sink
    /// used it, so it is not logged as the host's last words. The keeper reads the host's
    /// activity report here; the app's direct path has no use for one.
    fn json_line(&self, _line: &serde_json::Value) -> bool {
        false
    }
}

/// One way to run the host: a program, its arguments and the environment to add.
#[derive(Debug, Clone, PartialEq)]
pub struct HostLaunch {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// The token, handed over as the first line on the host's stdin (#538) rather than in `env`. The host
    /// is told by `CC_HOST_TOKEN_ON_STDIN=1` (`HandedToken::ENV`), which the one who sets this adds too.
    pub token: Option<HandedToken>,
}

/**
 * A token on its way to a host's stdin (#538). Not in the environment: what a process is started with
 * stays readable to every process of its user for as long as it runs (`ps eww`, measured in #502). Its
 * `Debug` says nothing of the value, so a launch can be logged.
 */
#[derive(Clone, PartialEq)]
pub struct HandedToken(pub String);

impl HandedToken {
    /// What tells the host to read the token from its stdin.
    pub const ENV: (&'static str, &'static str) = ("CC_HOST_TOKEN_ON_STDIN", "1");

    /// The line the host reads (`readHandedToken` in agent-host's lifecycle/handed-token.ts).
    pub fn line(&self) -> Vec<u8> {
        let mut line = serde_json::to_vec(&serde_json::json!({ "token": self.0 })).unwrap_or_default();
        line.push(b'\n');
        line
    }
}

impl std::fmt::Debug for HandedToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HandedToken(..)")
    }
}

/// Why a launch could not even be attempted.
#[derive(Debug, Clone, PartialEq)]
pub enum LaunchError {
    /// Retrying gets the same answer (Node is missing): say so at once instead of burning five
    /// backoff rounds on it.
    Fatal(String),
    /// Worth another attempt after the backoff (a copy that failed half way, say).
    Retry(String),
}

/// Builds the launch for the next attempt. Called once per attempt.
pub type Launcher = Arc<dyn Fn() -> Result<HostLaunch, LaunchError> + Send + Sync>;

/// A host's stdout, one line at a time.
pub type Lines = Box<dyn Iterator<Item = String> + Send>;

#[derive(Default)]
struct Inner {
    child: Option<HostProc>,
    info: Option<HostInfo>,
    status_text: Option<String>,
    shutting_down: bool,
    /// A watcher thread is running. This flag is what stops restart (#184) from launching a
    /// second thread — if two of them alternate starting a host against the same data folder,
    /// they end up blocking each other's lock.
    running: bool,
    /// The last things the host said before it died, for the screen: a host that dies before
    /// ready spells out the reason on stdout (another instance holding the data, say), and
    /// without these lines the window would sit on "Starting…" with no reason.
    last_output: Vec<String>,
}

#[derive(Clone, Default)]
pub struct Supervisor {
    inner: Arc<Mutex<Inner>>,
}

/// The cap on restart backoff. Failing **consecutively** this many times is a problem a
/// person has to look at.
pub const MAX_RESTARTS: u32 = 5;

/// Once it has stayed up this long, a death is a new incident, not part of "a run of failed
/// launches".
///
/// If the counter were never reset, keeping the app open for days would eventually accumulate
/// five rare, unrelated crashes and the supervisor would give up entirely — the cap must only
/// apply to consecutive failures.
pub const STABLE_UPTIME: Duration = Duration::from_secs(30);

/// How long the host lets its own shutdown take, whatever is left: it exits after this (agent-host `lifecycle/shutdown.ts`,
/// `SHUTDOWN_BOUND_MS`). The two are one number in two languages: `shutdown.test.ts` reads this line and fails when they differ.
pub const HOST_SHUTDOWN_BOUND: Duration = Duration::from_secs(10);

/// How long a host gets to run its own `shutdown()` after the polite request before it is ended. 300 ms ends the process
/// before its WAL checkpoint has completed.
///
/// On Windows it is the host's whole bound and a margin: the host waits for the stops of its terminals' trees (a table read
/// that takes seconds on a busy machine, `STOPS_SETTLE_MS`), and a host ended before they are done leaves a grandchild whose parent
/// it already ended, which `taskkill /T` cannot find (#2142). A host at rest exits in well under a second, so this only
/// lengthens a quit that is slow already. On unix the first shot of every stop is sent before the host goes on, and 3 s is enough.
pub const STOP_GRACE: Duration = os::STOP_GRACE;

/// The line that asks a host the window or the keeper started to stop for an update (agent-host `main.ts`, #1895)
pub const STOP_FOR_UPDATE_LINE: &str = r#"{"op":"stop","forUpdate":true}"#;
/// The line a keeper stops its host with for good: the person quit Centralu here, which the host notes for a linked hub
/// (#1143)
pub const STOP_LINE: &str = r#"{"op":"stop"}"#;
/// How long a host asked to stop for good gets to stop its agents, terminals and commands before it is stopped the usual
/// way. The host's stop closes codex's stdin and gives claude the SDK's 2 s grace
pub const STOP_WAIT: Duration = Duration::from_secs(6);

/// The lines that tell a host the system is ending, and that it is not after all (agent-host `main.ts`, `system-ending`; #1397,
/// #1970): said by whoever hears the end first, the window at Windows' end-session question or the keeper at launchd's stop
pub const SYSTEM_ENDING_LINE: &str = r#"{"op":"system-ending"}"#;
/// The same for a sign-out, which a serve host in a network logon survives (the launcher leaves it out of that one, #1970)
pub const SYSTEM_ENDING_LOGOFF_LINE: &str = r#"{"op":"system-ending","logoff":true}"#;
pub const SYSTEM_ENDING_CANCELLED_LINE: &str = r#"{"op":"system-ending","cancelled":true}"#;

/// How long a host asked to stop for an update gets before it is stopped the usual way: the host's own bound and a margin
pub const STOP_FOR_UPDATE_WAIT: Duration = Duration::from_secs(HOST_SHUTDOWN_BOUND.as_secs() + 5);

/// What the watcher does after one host run ended.
#[derive(Debug, PartialEq)]
pub enum AfterExit {
    /// Start again after this attempt's backoff.
    Retry { attempt: u32 },
    /// Give up and show this.
    GiveUp(String),
}

/// The restart rule, pulled out so it can be tested without a process.
pub fn after_exit(attempt: u32, uptime: Duration, reason: &str, code: Option<i32>) -> AfterExit {
    /*
     * If another instance is holding the data, or the data needs a newer Centralu, relaunching
     * just gets the same answer — instead of cycling through five backoff rounds (about 15
     * seconds) showing "Starting…", show the person right away exactly the reason the host gave
     * (what to close or update is spelled out in that message).
     */
    if is_final_refusal(reason) {
        return AfterExit::GiveUp(reason.to_string());
    }
    // If it stayed up long enough before dying, the earlier failures do not count: start
    // counting over from zero.
    let attempt = if uptime >= STABLE_UPTIME { 1 } else { attempt + 1 };
    let msg = if reason.is_empty() {
        format!("agent-host exited (code {code:?})")
    } else {
        format!("agent-host exited (code {code:?})\n{reason}")
    };
    if attempt > MAX_RESTARTS {
        AfterExit::GiveUp(msg)
    } else {
        AfterExit::Retry { attempt }
    }
}

/// A host that exited with one of these sentences says the same thing on every relaunch, so the
/// supervisor reports it at once instead of retrying. The phrases are the host's own:
/// `lockConflictMessage` (instance-lock.ts) and `storeTooNewMessage` (store.ts, #292).
pub fn is_final_refusal(reason: &str) -> bool {
    reason.contains("already using this data") || reason.contains("written by a newer Centralu")
}

/// Exponential backoff (capped at 5 seconds).
pub fn backoff(attempt: u32) -> Duration {
    Duration::from_millis((200 * 2u64.pow(attempt.min(5))).min(5000))
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn info(&self) -> Option<HostInfo> {
        self.inner.lock().ok()?.info.clone()
    }

    pub fn last_error(&self) -> Option<String> {
        self.inner.lock().ok()?.status_text.clone()
    }

    /// The running host's pid, if one is running.
    pub fn pid(&self) -> Option<u32> {
        self.inner.lock().ok()?.child.as_ref().map(|c| c.id())
    }

    /// Launches the host and starts the watcher thread. Returns false if one is already running.
    pub fn start(&self, sink: Arc<dyn StatusSink>, launcher: Launcher) -> bool {
        if self.claim(false) {
            self.watch(sink, launcher);
            true
        } else {
            false
        }
    }

    /**
     * Starts again after giving up (#184 — Retry on the failure screen).
     *
     * The watcher thread has ended once it emitted `Failed`, so reloading the webview alone
     * brings nothing back: even after the person fixed the cause (closed another window,
     * installed Node), the old message would show up again after a 30-second wait, with no way
     * out short of force-quitting.
     *
     * Does nothing if a watcher is still running (mid-backoff) — that thread will produce an
     * answer soon. Returns true once one has started.
     */
    pub fn restart(&self, sink: Arc<dyn StatusSink>, launcher: Launcher) -> bool {
        if !self.claim(true) {
            return false;
        }
        self.watch(sink, launcher);
        true
    }

    /// Writes one line to the running host's stdin: the keeper's control lines (#280 step 3).
    pub fn send_line(&self, line: &str) -> std::io::Result<()> {
        let mut inner = self.inner.lock().map_err(|_| std::io::Error::other("supervisor lock poisoned"))?;
        let stdin = inner
            .child
            .as_mut()
            .and_then(|c| c.stdin())
            .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotConnected, "no host is running"))?;
        stdin.write_all(format!("{line}\n").as_bytes())?;
        stdin.flush()
    }

    /**
     * Stops the host for good, after asking it to stop for an update (#1895): the window applying an update is this host's
     * parent, so it asks by a line on the host's stdin (`STOP_FOR_UPDATE_LINE`), which the host takes as it takes
     * `host.stop { forUpdate }` from a linked hub, and waits up to `wait` for it to finish. It lists what it ends for the
     * host that starts next, and exits. No restart follows. A host that did not finish in time, or that no line reached, is
     * stopped the usual way (`shutdown`), which lists nothing: its turns end as a quit's.
     */
    pub fn stop_for_update(&self, wait: Duration) {
        self.stop_by_line(STOP_FOR_UPDATE_LINE, wait)
    }

    /// The same with another stop line (`STOP_LINE`): asked by `line`, given up to `wait`, then stopped the usual way
    pub fn stop_by_line(&self, line: &str, wait: Duration) {
        let pid = match self.inner.lock() {
            Ok(mut inner) => {
                inner.shutting_down = true;
                inner.child.as_ref().map(|c| c.id())
            }
            Err(_) => None,
        };
        if let Some(pid) = pid {
            // The watcher takes the child out when its stdout closes, which is when the host has exited
            if self.send_line(line).is_ok() {
                wait_until(wait, || self.pid() != Some(pid));
            }
        }
        self.shutdown();
    }

    /// Whether a watcher thread is running: a host is up, starting, or between restarts.
    #[cfg(test)]
    pub fn is_running(&self) -> bool {
        self.inner.lock().map(|i| i.running).unwrap_or(false)
    }

    /// Claims the right to launch a watcher thread. Returns false if one is already running or
    /// the supervisor is shutting down. When `forget_error` is set, clears the old failure
    /// message so a fresh attempt does not look like it failed instantly for the old reason.
    fn claim(&self, forget_error: bool) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.running || inner.shutting_down {
            return false;
        }
        inner.running = true;
        if forget_error {
            inner.status_text = None;
        }
        true
    }

    fn watch(&self, sink: Arc<dyn StatusSink>, launcher: Launcher) {
        let me = self.clone();
        thread::spawn(move || {
            // Clear the running flag no matter which path this ends on — otherwise Retry could
            // never launch a new one.
            let _running = Running(me.clone());
            let mut attempt = 0u32;
            loop {
                if me.inner.lock().map(|i| i.shutting_down).unwrap_or(true) {
                    return;
                }
                let started = Instant::now();
                sink.status(&if attempt == 0 { HostStatus::Starting } else { HostStatus::Restarting { attempt } });
                let launch = match launcher() {
                    Ok(l) => l,
                    Err(LaunchError::Fatal(message)) => {
                        me.give_up(&*sink, message);
                        return;
                    }
                    Err(LaunchError::Retry(message)) => {
                        attempt += 1;
                        if attempt > MAX_RESTARTS {
                            me.give_up(&*sink, message);
                            return;
                        }
                        thread::sleep(backoff(attempt));
                        continue;
                    }
                };
                let outcome = me.spawn_once(&*sink, &launch);

                match outcome {
                    Ok(code) => {
                        // A clean exit (the owner itself requested it) ends the watcher.
                        if me.inner.lock().map(|i| i.shutting_down).unwrap_or(true) {
                            return;
                        }
                        // The last things the host said — if it died before ready, this is why.
                        let reason = me.take_last_output();
                        match after_exit(attempt, started.elapsed(), &reason, code) {
                            AfterExit::Retry { attempt: next } => attempt = next,
                            AfterExit::GiveUp(message) => {
                                me.give_up(&*sink, message);
                                return;
                            }
                        }
                    }
                    Err(e) => {
                        attempt += 1;
                        if attempt > MAX_RESTARTS {
                            me.give_up(&*sink, format!("failed to start agent-host: {e}"));
                            return;
                        }
                    }
                }
                thread::sleep(backoff(attempt));
            }
        });
    }

    fn give_up(&self, sink: &dyn StatusSink, message: String) {
        self.set_error(&message);
        sink.status(&HostStatus::Failed { message });
    }

    /// Runs the host once → parses its ready line → waits for it to exit. The return value is
    /// the exit code.
    fn spawn_once(&self, sink: &dyn StatusSink, launch: &HostLaunch) -> Result<Option<i32>, String> {
        // Clear this before starting so it does not mix with the previous launch's last words.
        if let Ok(mut inner) = self.inner.lock() {
            inner.last_output.clear();
        }
        let mut child = spawn_host(launch)?;
        let stdout = child.stdout.take().ok_or("could not open stdout")?;

        let lines: Lines = Box::new(BufReader::new(stdout).lines().map_while(Result::ok));
        {
            let Ok(mut inner) = self.inner.lock() else {
                stop_child(&mut child);
                return Ok(None);
            };
            // A shutdown that comes while this host is being launched finds no child to stop
            // (#840 item 10): without this the host would run on after it, unsupervised.
            if inner.shutting_down {
                drop(inner);
                stop_child(&mut child);
                return Ok(None);
            }
            inner.child = Some(HostProc(child));
        }
        Ok(self.pump(sink, lines))
    }

    /// Follows a running host's stdout to its end, then reaps it and returns its exit code.
    ///
    /// Waits for the ready line: on startup the host prints one line of
    /// {"ready":true,"port":..,"token":".."}.
    fn pump(&self, sink: &dyn StatusSink, lines: Lines) -> Option<i32> {
        for line in lines {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                if let Some(info) = parse_ready(&v) {
                    if let Ok(mut inner) = self.inner.lock() {
                        inner.info = Some(info.clone());
                        inner.status_text = None;
                    }
                    sink.status(&HostStatus::Ready(info));
                    continue;
                }
                if sink.json_line(&v) {
                    continue;
                }
            }
            // Every other line is streamed to the log, but the last several are also kept —
            // if it dies before ready, these lines are the only cause of death on record.
            eprintln!("[agent-host] {line}");
            if let Ok(mut inner) = self.inner.lock() {
                if !line.trim().is_empty() {
                    inner.last_output.push(line.clone());
                    if inner.last_output.len() > 6 {
                        inner.last_output.remove(0);
                    }
                }
            }
        }

        // stdout closing means the process has ended.
        // wait() blocks — waiting while holding the lock would stall IPC (info queries) and
        // shutdown at the same time. Take the child out, release the lock, then wait.
        let mut child = {
            let mut guard = self.inner.lock().ok()?;
            guard.info = None;
            guard.child.take()
        };
        child.as_mut().and_then(|c| c.wait())
    }

    fn set_error(&self, msg: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.status_text = Some(msg.to_string());
        }
    }

    /// Takes and clears the last things a dead host said — so they do not mix with the next
    /// launch's words.
    fn take_last_output(&self) -> String {
        self.inner
            .lock()
            .map(|mut i| std::mem::take(&mut i.last_output).join("\n"))
            .unwrap_or_default()
    }

    /// Stops the host for good. Kills it **as a whole group** — no zombies left behind.
    pub fn shutdown(&self) {
        // The lock is only held while taking the child out. Sleeping or calling wait() inside
        // the lock would leave the watcher thread and IPC waiting on the same lock, and shutdown
        // would block on them and vice versa.
        let child = match self.inner.lock() {
            Ok(mut inner) => {
                inner.shutting_down = true;
                inner.info = None;
                inner.child.take()
            }
            Err(_) => None,
        };
        if let Some(mut child) = child {
            let pid = child.id();
            let stdin = child.take_stdin();
            stop_pid_gracefully(pid, stdin, || child.has_exited());
            child.kill();
            let _ = child.wait();
        }
    }
}

/// The ready line `{"ready":true,"port":..,"token":".."}`, if this is it.
pub fn parse_ready(v: &serde_json::Value) -> Option<HostInfo> {
    if v.get("ready").and_then(|r| r.as_bool()) != Some(true) {
        return None;
    }
    Some(HostInfo {
        port: v.get("port").and_then(|p| p.as_u64()).unwrap_or(0) as u16,
        token: v.get("token").and_then(|t| t.as_str()).unwrap_or("").to_string(),
    })
}

/// Starts one host process the way every host is started: stdin and stdout piped, stderr to ours,
/// its own process group. Shared by the supervisor and the keeper's swap (#280 step 3), so a host
/// started for a swap is tied to the keeper and stopped exactly like any other.
pub fn spawn_host(launch: &HostLaunch) -> Result<Child, String> {
    let mut cmd = Command::new(&launch.program);
    // Keeping stdin open as a pipe is **the whole trick that prevents orphans.**
    // Whatever reason the parent dies for (including a crash or SIGKILL), this pipe closes,
    // and the host sees EOF and exits on its own (`--watch-parent`). Relying only on a
    // shutdown hook leaves a zombie behind when the parent is force-quit. Under a keeper the
    // parent is the keeper, so the host's life is tied to the keeper, not to the app.
    cmd.args(&launch.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    for (k, v) in &launch.env {
        cmd.env(k, v);
    }

    // Puts the child in a **process group where it is its own leader** (unix), so the whole tree
    // can be stopped: the node launcher (tsx) spawns children of its own. Windows has no groups;
    // what it needs is no console window (`hide_console`).
    os::own_group(&mut cmd);
    os::original_descriptor_limit(&mut cmd);
    hide_console(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| format!("failed to run {}: {e}", launch.program))?;
    // Before anything else on the pipe: the host reads the line first, and the control lines after it
    if let Some(token) = &launch.token {
        let written = child.stdin.as_mut().map(|s| s.write_all(&token.line()).and_then(|()| s.flush()));
        if !matches!(written, Some(Ok(()))) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("could not hand the token to {} on its stdin", launch.program));
        }
    }
    Ok(child)
}

/// Stops a host the supervisor does not hold yet (one launched while the supervisor was shutting down
/// or its lock was poisoned) the same way the supervisor stops its own, and reaps it.
pub fn stop_child(child: &mut Child) {
    let pid = child.id();
    let stdin = child.stdin.take().map(|s| Box::new(s) as Box<dyn Send>);
    stop_pid_gracefully(pid, stdin, || matches!(child.try_wait(), Ok(Some(_))));
    let _ = child.kill();
    let _ = child.wait();
}

/// Polls the condition until it holds or the wait is over; whether it held
pub fn wait_until(wait: Duration, mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + wait;
    while Instant::now() < deadline {
        if done() {
            return true;
        }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

/**
 * TERM to the host alone, a grace period, then TERM to its whole group.
 *
 * Must not start by sending TERM to the whole group — measured (#57): on SIGTERM, codex
 * app-server dies instantly and leaves behind its lock file (thread-writer-locks/<id>.lock),
 * but on stdin EOF it removes the lock and exits on its own within 18ms. A group-wide TERM takes
 * away the host's disposeAll's chance to close things via EOF and hits the codex children
 * directly instead. The group-wide TERM that follows is only a zombie-prevention backstop that
 * actually does anything when the host is stuck.
 *
 * Windows has no TERM. There the polite request is **closing the host's stdin**: the host runs
 * with `--watch-parent`, so EOF runs the same `shutdown()` a TERM does (agent-host main.ts).
 * With stdin left open there, every quit would stall the full grace period and then hard-kill
 * the host, which never gets to release `host.lock` (#14). On unix stdin is kept open until the
 * end, so EOF does not race the signal into a second `shutdown()`.
 */
fn stop_pid_gracefully(pid: u32, stdin: Option<Box<dyn Send>>, gone: impl FnMut() -> bool) {
    let _stdin_until_the_end = if os::CLOSE_STDIN_TO_STOP {
        drop(stdin);
        None
    } else {
        stdin
    };
    kill_pid(pid);
    let ended = wait_until(STOP_GRACE, gone);
    // A host still running pins its group's number, so the group is signalled. One that ended:
    // unix signals the group (its orphans) only while the number cannot be someone else's
    // (`os::group_signal_after_exit_is_safe`: no new process lives under the leader's pid);
    // Windows never, since `taskkill /T` walks the tree from a pid that may already be reused.
    if !ended || os::group_signal_after_exit_is_safe(pid) {
        kill_group(pid);
    }
}

/// The host process a supervisor holds, which it started.
pub struct HostProc(Child);

impl HostProc {
    pub fn id(&self) -> u32 {
        self.0.id()
    }

    fn stdin(&mut self) -> Option<&mut dyn Write> {
        self.0.stdin.as_mut().map(|s| s as &mut dyn Write)
    }

    fn take_stdin(&mut self) -> Option<Box<dyn Send>> {
        self.0.stdin.take().map(|s| Box::new(s) as Box<dyn Send>)
    }

    fn has_exited(&mut self) -> bool {
        matches!(self.0.try_wait(), Ok(Some(_)))
    }

    fn kill(&mut self) {
        let _ = self.0.kill();
    }

    /// Waits for it to end and returns its exit code.
    fn wait(&mut self) -> Option<i32> {
        self.0.wait().ok().and_then(|s| s.code())
    }
}

/// Clears `running` when the watcher thread ends. There are several `return` points, so this is
/// left to Drop.
struct Running(Supervisor);

impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.0.inner.lock() {
            inner.running = false;
        }
    }
}

/// `CC_HOST_CMD`, split on whitespace: the escape hatch for running some other host.
pub fn host_cmd_override() -> Option<(String, Vec<String>)> {
    let cmd = std::env::var("CC_HOST_CMD").ok()?;
    let mut parts = cmd.split_whitespace().map(String::from).collect::<Vec<_>>();
    if parts.is_empty() {
        return None;
    }
    let program = parts.remove(0);
    Some((program, parts))
}

/// The bundled host, run through the system Node (decision F-0a). Not Node SEA: native addons
/// make it too costly.
pub fn bundled_launch(main_mjs: &Path, extra: &[String]) -> Result<HostLaunch, LaunchError> {
    let node = resolve_node().map_err(LaunchError::Fatal)?;
    Ok(HostLaunch { program: node, args: bundled_args(main_mjs, extra), env: Vec::new(), token: None })
}

/// Node's arguments for a bundled host: the V8 flags its folder asks for (`node_flags`), then the script and its own.
pub fn bundled_args(main_mjs: &Path, extra: &[String]) -> Vec<String> {
    let mut args = main_mjs.parent().map(node_flags).unwrap_or_default();
    args.extend([main_mjs.to_string_lossy().to_string(), "--port".into(), "0".into(), "--watch-parent".into()]);
    args.extend(extra.iter().cloned());
    args
}

/// The V8 flags a bundled host asks to run with, `nodeFlags` in its `bundle-info.json` (#2792): they size its heap, and
/// only the command line can. Only the flags that size the heap pass, with a number: one that takes a value as the next
/// argument (`--import`) would take the host's script as its value, and others could name a module for Node to load.
/// The launcher keeps the same list (`nodeFlagsOf`, packaging/npm/centralu/bin/serve-host.mjs).
pub fn node_flags(host_dir: &Path) -> Vec<String> {
    let Some(info) = std::fs::read_to_string(host_dir.join("bundle-info.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
    else {
        return Vec::new();
    };
    let sized = |f: &str| {
        ["--max-semi-space-size=", "--max-old-space-size="].iter().any(|p| {
            f.strip_prefix(p).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        }) || f == "--optimize-for-size"
    };
    info.get("nodeFlags")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).filter(|f| sized(f)).map(str::to_string).collect())
        .unwrap_or_default()
}

/// dev: runs the source directly through the workspace's tsx.
/// Marking it with CC_DEV makes the host use a **different data folder** than the release app
/// — the two can be running at once without the session lists getting mixed up.
///
/// **Never goes through a package manager** — launching through the pnpm wrapper only kills
/// the wrapper, leaving the actual host (a grandchild) orphaned (confirmed by measurement).
///
/// On unix the host is **one process**: Node with tsx's loader (`--import`), not tsx's CLI, which
/// runs the script in a child of its own. The keeper's child socket answers a host by its exact pid
/// (#538), and that pid must be the host's.
pub fn source_launch(extra: &[String]) -> HostLaunch {
    let root = workspace_root();
    let mut args = vec![
        format!("{root}/packages/agent-host/src/main.ts"),
        "--port".into(),
        "0".into(),
        "--watch-parent".into(),
    ];
    args.extend(extra.iter().cloned());
    let program = if os::RUNS_SH_SCRIPTS {
        // An absolute path is a valid ESM specifier for `--import` on unix
        args.splice(0..0, ["--import".to_string(), format!("{root}/node_modules/tsx/dist/loader.mjs")]);
        resolve_node().unwrap_or_else(|_| "node".into())
    } else {
        // Node runs tsx's own entry, the file `.bin/tsx` points at anyway.
        args.insert(0, format!("{root}/node_modules/tsx/dist/cli.mjs"));
        resolve_node().unwrap_or_else(|_| "node".into())
    };
    HostLaunch { program, args, env: vec![("CC_DEV".into(), "1".into())], token: None }
}

pub fn workspace_root() -> String {
    // This crate is apps/desktop/src-tauri/keeper: four levels up is the workspace root.
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(4)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| ".".to_string())
}

#[cfg(test)]
pub(crate) mod tests;
