use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

pub mod appimage;
mod node;
mod remembered;
pub mod store_work;

pub use crate::os::{hide_console, kill_group, kill_group_now, kill_pid};
use crate::os;
pub use node::{resolve_node, FoundNode, NodeSearch};
pub use remembered::RememberedNode;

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
    Restarting { attempt: u32 },
    Failed { message: String },
}

pub trait StatusSink: Send + Sync + 'static {
    fn status(&self, status: &HostStatus);
    fn json_line(&self, _line: &serde_json::Value) -> bool {
        false
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct HostLaunch {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub token: Option<HandedToken>,
    pub node: Option<LaunchedNode>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LaunchedNode {
    pub remembered: RememberedNode,
    pub of_the_last_start: bool,
}

impl HostLaunch {
    fn never_got_ready(&self) {
        if let Some(node) = self.node.as_ref().filter(|n| n.of_the_last_start) {
            node.remembered.forget();
        }
    }
}

#[derive(Clone, PartialEq)]
pub struct HandedToken(pub String);

impl HandedToken {
    pub const ENV: (&'static str, &'static str) = ("CC_HOST_TOKEN_ON_STDIN", "1");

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

#[derive(Debug, Clone, PartialEq)]
pub enum LaunchError {
    Fatal(String),
    Retry(String),
}

pub type Launcher = Arc<dyn Fn() -> Result<HostLaunch, LaunchError> + Send + Sync>;

pub type Lines = Box<dyn Iterator<Item = String> + Send>;

#[derive(Default)]
struct Inner {
    child: Option<HostProc>,
    info: Option<HostInfo>,
    status_text: Option<String>,
    shutting_down: bool,
    running: bool,
    last_output: Vec<String>,
    was_ready: bool,
}

#[derive(Clone, Default)]
pub struct Supervisor {
    inner: Arc<Mutex<Inner>>,
}

pub const MAX_RESTARTS: u32 = 5;

pub const STABLE_UPTIME: Duration = Duration::from_secs(30);

pub const HOST_SHUTDOWN_BOUND: Duration = Duration::from_secs(10);

pub const STOP_GRACE: Duration = os::STOP_GRACE;

pub const GROUP_KILL_GRACE: Duration = os::GROUP_KILL_GRACE;

pub const HOST_STOP_AFTER_ASKING: Duration = STOP_GRACE.saturating_add(GROUP_KILL_GRACE);

pub const STOP_FOR_UPDATE_LINE: &str = r#"{"op":"stop","forUpdate":true}"#;
pub const STOP_LINE: &str = r#"{"op":"stop"}"#;
pub const STOP_WAIT: Duration = Duration::from_secs(6);

pub const SYSTEM_ENDING_LINE: &str = r#"{"op":"system-ending"}"#;
pub const SYSTEM_ENDING_LOGOFF_LINE: &str = r#"{"op":"system-ending","logoff":true}"#;
pub const SYSTEM_ENDING_CANCELLED_LINE: &str = r#"{"op":"system-ending","cancelled":true}"#;

pub const STOP_FOR_UPDATE_WAIT: Duration = Duration::from_secs(HOST_SHUTDOWN_BOUND.as_secs() + 5);

#[derive(Debug, PartialEq)]
pub enum AfterExit {
    Retry { attempt: u32 },
    GiveUp(String),
}

pub fn after_exit(attempt: u32, uptime: Duration, reason: &str, ended: Option<String>) -> AfterExit {
    if is_final_refusal(reason) {
        return AfterExit::GiveUp(reason.to_string());
    }
    let attempt = if uptime >= STABLE_UPTIME { 1 } else { attempt + 1 };
    let msg = if reason.is_empty() {
        format!("It ended without saying why ({})", ended.as_deref().unwrap_or("no exit status"))
    } else {
        reason.to_string()
    };
    if attempt > MAX_RESTARTS {
        AfterExit::GiveUp(msg)
    } else {
        AfterExit::Retry { attempt }
    }
}

pub fn is_final_refusal(reason: &str) -> bool {
    reason.contains("already using this data") || reason.contains("written by a newer Centralu") || reason.contains("written by a Centralu too old")
}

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

    pub fn pid(&self) -> Option<u32> {
        self.inner.lock().ok()?.child.as_ref().map(|c| c.id())
    }

    pub fn start(&self, sink: Arc<dyn StatusSink>, launcher: Launcher) -> bool {
        if self.claim(false) {
            self.watch(sink, launcher);
            true
        } else {
            false
        }
    }

    pub fn restart(&self, sink: Arc<dyn StatusSink>, launcher: Launcher) -> bool {
        if !self.claim(true) {
            return false;
        }
        self.watch(sink, launcher);
        true
    }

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

    pub fn stop_for_update(&self, wait: Duration) {
        self.stop_by_line(STOP_FOR_UPDATE_LINE, wait)
    }

    pub fn stop_by_line(&self, line: &str, wait: Duration) {
        let pid = match self.inner.lock() {
            Ok(mut inner) => {
                inner.shutting_down = true;
                inner.child.as_ref().map(|c| c.id())
            }
            Err(_) => None,
        };
        if let Some(pid) = pid {
            if self.send_line(line).is_ok() {
                wait_until(wait, || self.pid() != Some(pid));
            }
        }
        self.shutdown();
    }

    #[cfg(test)]
    pub fn is_running(&self) -> bool {
        self.inner.lock().map(|i| i.running).unwrap_or(false)
    }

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
            let _running = Running(me.clone());
            let leaving = || me.inner.lock().map(|i| i.shutting_down).unwrap_or(true);
            let mut attempt = 0u32;
            loop {
                if leaving() {
                    return;
                }
                if attempt == 0 {
                    sink.status(&HostStatus::Starting);
                } else {
                    sink.status(&HostStatus::Restarting { attempt });
                    thread::sleep(backoff(attempt));
                    if leaving() {
                        return;
                    }
                }
                let started = Instant::now();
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
                        continue;
                    }
                };
                let outcome = me.spawn_once(&*sink, &launch);

                match outcome {
                    Ok(ended) => {
                        if leaving() {
                            return;
                        }
                        let reason = me.take_last_output();
                        match after_exit(attempt, started.elapsed(), &reason, ended) {
                            AfterExit::Retry { attempt: next } => {
                                if !me.was_ready() {
                                    launch.never_got_ready();
                                }
                                attempt = next;
                            }
                            AfterExit::GiveUp(message) => {
                                me.give_up(&*sink, message);
                                return;
                            }
                        }
                    }
                    Err(e) => {
                        launch.never_got_ready();
                        attempt += 1;
                        if attempt > MAX_RESTARTS {
                            me.give_up(&*sink, e);
                            return;
                        }
                    }
                }
            }
        });
    }

    fn give_up(&self, sink: &dyn StatusSink, message: String) {
        self.set_error(&message);
        sink.status(&HostStatus::Failed { message });
    }

    fn spawn_once(&self, sink: &dyn StatusSink, launch: &HostLaunch) -> Result<Option<String>, String> {
        if let Ok(mut inner) = self.inner.lock() {
            inner.last_output.clear();
            inner.was_ready = false;
        }
        let mut child = spawn_host(launch)?;
        let stdout = child.stdout.take().ok_or("could not open stdout")?;

        let lines: Lines = Box::new(BufReader::new(stdout).lines().map_while(Result::ok));
        {
            let Ok(mut inner) = self.inner.lock() else {
                stop_child(&mut child);
                return Ok(None);
            };
            if inner.shutting_down {
                drop(inner);
                stop_child(&mut child);
                return Ok(None);
            }
            inner.child = Some(HostProc(child));
        }
        Ok(self.pump(sink, lines, launch.node.as_ref().map(|n| &n.remembered)))
    }

    fn pump(&self, sink: &dyn StatusSink, lines: Lines, remembered: Option<&RememberedNode>) -> Option<String> {
        for line in lines {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                if let Some(info) = parse_ready(&v) {
                    if let Ok(mut inner) = self.inner.lock() {
                        inner.info = Some(info.clone());
                        inner.was_ready = true;
                        inner.status_text = None;
                    }
                    sink.status(&HostStatus::Ready(info));
                    continue;
                }
                if let Some(node) = v.get("node") {
                    if let Some(remembered) = remembered {
                        remembered.told(node);
                    }
                    continue;
                }
                if sink.json_line(&v) {
                    continue;
                }
            }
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

    fn was_ready(&self) -> bool {
        self.inner.lock().map(|i| i.was_ready).unwrap_or(false)
    }

    fn take_last_output(&self) -> String {
        self.inner
            .lock()
            .map(|mut i| std::mem::take(&mut i.last_output).join("\n"))
            .unwrap_or_default()
    }

    pub fn shutdown(&self) {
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

pub fn parse_ready(v: &serde_json::Value) -> Option<HostInfo> {
    if v.get("ready").and_then(|r| r.as_bool()) != Some(true) {
        return None;
    }
    Some(HostInfo {
        port: v.get("port").and_then(|p| p.as_u64()).unwrap_or(0) as u16,
        token: v.get("token").and_then(|t| t.as_str()).unwrap_or("").to_string(),
    })
}

fn host_command(launch: &HostLaunch, inherited: &[(String, String)]) -> Command {
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    appimage::without_appimage_env(&mut cmd, inherited);
    cmd.env_remove(SHELL_PATH_VARIABLE);
    cmd.env("MallocSpaceEfficient", "1");
    for (k, v) in &launch.env {
        cmd.env(k, v);
    }

    os::own_group(&mut cmd);
    hide_console(&mut cmd);
    cmd
}

pub fn spawn_host(launch: &HostLaunch) -> Result<Child, String> {
    let mut cmd = host_command(launch, &appimage::inherited_env());
    let mut child = cmd.spawn().map_err(|e| format!("failed to run {}: {e}", launch.program))?;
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

pub fn stop_child(child: &mut Child) {
    let pid = child.id();
    let stdin = child.stdin.take().map(|s| Box::new(s) as Box<dyn Send>);
    stop_pid_gracefully(pid, stdin, || matches!(child.try_wait(), Ok(Some(_))));
    let _ = child.kill();
    let _ = child.wait();
}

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

fn stop_pid_gracefully(pid: u32, stdin: Option<Box<dyn Send>>, mut gone: impl FnMut() -> bool) {
    let stdin_until_the_group = if os::CLOSE_STDIN_TO_STOP {
        drop(stdin);
        None
    } else {
        stdin
    };
    kill_pid(pid);
    let ended = wait_until(STOP_GRACE, &mut gone);
    if !ended || os::group_signal_after_exit_is_safe(pid) {
        kill_group(pid);
        drop(stdin_until_the_group);
        let emptied = || {
            gone();
            !os::group_left(pid)
        };
        if os::group_left(pid) && !wait_until(GROUP_KILL_GRACE, emptied) {
            kill_group_now(pid);
        }
    }
}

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

    fn wait(&mut self) -> Option<String> {
        let status = self.0.wait().ok()?;
        Some(status.code().map_or_else(|| status.to_string(), |code| format!("exit code {code}")))
    }
}

struct Running(Supervisor);

impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.0.inner.lock() {
            inner.running = false;
        }
    }
}

pub fn host_cmd_override() -> Option<(String, Vec<String>)> {
    let cmd = std::env::var("CC_HOST_CMD").ok()?;
    let mut parts = cmd.split_whitespace().map(String::from).collect::<Vec<_>>();
    if parts.is_empty() {
        return None;
    }
    let program = parts.remove(0);
    Some((program, parts))
}

pub fn bundled_launch(data: &Path, main_mjs: &Path, extra: &[String]) -> Result<HostLaunch, LaunchError> {
    let remembered = RememberedNode::in_folder(data);
    let node = resolve_node(Some(&remembered)).map_err(LaunchError::Fatal)?;
    Ok(bundled_launch_on(node, remembered, main_mjs, extra))
}

pub fn bundled_launch_on(node: FoundNode, remembered: RememberedNode, main_mjs: &Path, extra: &[String]) -> HostLaunch {
    let env = handed_path(&node);
    let launched = LaunchedNode { remembered, of_the_last_start: node.of_the_last_start };
    HostLaunch { program: node.program, args: bundled_args(main_mjs, extra), env, token: None, node: Some(launched) }
}

const SHELL_PATH_VARIABLE: &str = "CC_SHELL_PATH";

fn handed_path(node: &FoundNode) -> Vec<(String, String)> {
    node.path_of_the_shell_asked_just_now.iter().map(|path| (SHELL_PATH_VARIABLE.into(), path.clone())).collect()
}

pub fn bundled_args(main_mjs: &Path, extra: &[String]) -> Vec<String> {
    let mut args = main_mjs.parent().map(node_flags).unwrap_or_default();
    args.extend([main_mjs.to_string_lossy().to_string(), "--port".into(), "0".into(), "--watch-parent".into()]);
    args.extend(extra.iter().cloned());
    args
}

pub fn node_flags(host_dir: &Path) -> Vec<String> {
    let Some(info) = std::fs::read_to_string(host_dir.join("bundle-info.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
    else {
        return Vec::new();
    };
    let sized = |f: &str| {
        f.strip_prefix("--max-semi-space-size=").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    info.get("nodeFlags")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).filter(|f| sized(f)).map(str::to_string).collect())
        .unwrap_or_default()
}

pub fn source_launch(extra: &[String]) -> HostLaunch {
    let root = workspace_root();
    let mut args = vec![
        format!("{root}/packages/agent-host/src/main.ts"),
        "--port".into(),
        "0".into(),
        "--watch-parent".into(),
    ];
    args.extend(extra.iter().cloned());
    if os::RUNS_SH_SCRIPTS {
        args.splice(0..0, ["--import".to_string(), format!("{root}/node_modules/tsx/dist/loader.mjs")]);
    } else {
        args.insert(0, format!("{root}/node_modules/tsx/dist/cli.mjs"));
    }
    let node = resolve_node(None).unwrap_or_else(|_| FoundNode { program: "node".into(), path_of_the_shell_asked_just_now: None, search: None, of_the_last_start: false });
    let mut env = handed_path(&node);
    env.push(("CC_DEV".into(), "1".into()));
    HostLaunch { program: node.program, args, env, token: None, node: None }
}

pub fn workspace_root() -> String {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(4)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| ".".to_string())
}

#[cfg(test)]
pub(crate) mod tests;
