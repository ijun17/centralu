use crate::host_proc::{HostStatus, StatusSink};
use content_verify::version::Version;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServeLine {
    pub protocol_version: u32,
    pub takes_window: bool,
    pub version: Option<String>,
}

pub fn parse_connection_line(stdout: &str) -> Option<ServeLine> {
    stdout.lines().rev().find_map(|l| {
        let v: serde_json::Value = serde_json::from_str(l.trim()).ok()?;
        if v.get("v").and_then(|v| v.as_u64()) != Some(1) {
            return None;
        }
        let protocol_version = v.get("protocolVersion").and_then(|p| p.as_u64())? as u32;
        let takes_window = v
            .get("takes")
            .and_then(|t| t.as_array())
            .is_some_and(|t| t.iter().any(|x| x.as_str() == Some("window")));
        let version = v.get("version").and_then(|v| v.as_str()).map(str::to_string);
        Some(ServeLine { protocol_version, takes_window, version })
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServeChoice {
    Use,
    NoAnswer,
    NoWindow,
    ProtocolDiffers { serve: u32, window: u32 },
    TooOld { serve: String, min: String },
    WindowUnknown,
}

impl ServeChoice {
    pub fn text(&self) -> String {
        match self {
            ServeChoice::Use => "the window uses the data folder's centralu serve host".into(),
            ServeChoice::NoAnswer => "centralu serve in the data folder gave no connection line; the window runs its own host".into(),
            ServeChoice::NoWindow => "the data folder's centralu serve predates --window; the window runs its own host".into(),
            ServeChoice::ProtocolDiffers { serve, window } => {
                format!("the data folder's centralu serve speaks protocol {serve} and this window {window}; the window runs its own host")
            }
            ServeChoice::TooOld { serve, min } => {
                format!("the data folder's centralu serve is Centralu {serve}, older than {min}, the oldest this window works with; the window runs its own host, which a serve host still running holds the data folder from until Centralu is updated there or that host is stopped (centralu serve --stop)")
            }
            ServeChoice::WindowUnknown => "this window's protocol could not be read; it runs its own host".into(),
        }
    }
}

pub fn choose(line: Option<&ServeLine>, window: Option<&WindowBundle>) -> ServeChoice {
    let Some(line) = line else { return ServeChoice::NoAnswer };
    if !line.takes_window {
        return ServeChoice::NoWindow;
    }
    let Some(window) = window else { return ServeChoice::WindowUnknown };
    if line.protocol_version != window.protocol {
        return ServeChoice::ProtocolDiffers { serve: line.protocol_version, window: window.protocol };
    }
    if let (Some(serve), Some(min)) = (line.version.as_deref(), window.min_peer.as_deref()) {
        if older_release(serve, min) {
            return ServeChoice::TooOld { serve: serve.into(), min: min.into() };
        }
    }
    ServeChoice::Use
}

fn older_release(version: &str, min: &str) -> bool {
    let version = version.split_once('+').map_or(version, |(v, _)| v);
    let base = version.split_once(".local.").map_or(version, |(b, _)| b);
    if base.starts_with("0.0.0") {
        return false;
    }
    matches!((Version::parse(base), Version::parse(min)), (Ok(v), Ok(m)) if v < m)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowBundle {
    pub protocol: u32,
    pub min_peer: Option<String>,
}

pub fn bundle_info(host_dir: &Path) -> Option<WindowBundle> {
    let text = std::fs::read_to_string(host_dir.join("bundle-info.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let protocol = v.get("protocolVersion").and_then(|p| p.as_u64())? as u32;
    let min_peer = v.get("minPeerVersion").and_then(|p| p.as_str()).map(str::to_string);
    Some(WindowBundle { protocol, min_peer })
}

pub const ASK_TIMEOUT: Duration = Duration::from_secs(15);

pub fn ask_connection(launcher: &Path, timeout: Duration) -> Option<String> {
    run_launcher(launcher, "--connection", &[], timeout).ok()
}

pub const STOP_TIMEOUT: Duration = Duration::from_secs(60);

pub const START_WAIT: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopAnswer {
    Stopped,
    NotRunning,
}

pub fn stop_serve(launcher: &Path, timeout: Duration) -> Result<StopAnswer, String> {
    let out = run_launcher(launcher, "--stop", &[("CENTRALU_STOP_BY", "quit")], timeout).map_err(|e| format!("centralu serve --stop {e}"))?;
    parse_stop_line(&out)
}

pub fn parse_stop_line(stdout: &str) -> Result<StopAnswer, String> {
    let stop = stdout
        .lines()
        .rev()
        .find_map(|l| {
            let v: serde_json::Value = serde_json::from_str(l.trim()).ok()?;
            if v.get("v").and_then(|v| v.as_u64()) != Some(1) {
                return None;
            }
            v.get("stop").cloned()
        })
        .ok_or("centralu serve --stop gave no answer")?;
    let held_by_other = stop.get("heldByOther").and_then(|h| h.as_bool()) == Some(true);
    if stop.get("ok").and_then(|o| o.as_bool()) == Some(true) && !held_by_other {
        let was_running = stop.get("wasRunning").and_then(|w| w.as_bool()) == Some(true);
        return Ok(if was_running { StopAnswer::Stopped } else { StopAnswer::NotRunning });
    }
    Err(stop.get("message").and_then(|m| m.as_str()).unwrap_or("centralu serve --stop did not stop the host").to_string())
}

fn run_launcher(launcher: &Path, flag: &str, env: &[(&str, &str)], timeout: Duration) -> Result<String, String> {
    let mut cmd = Command::new(launcher);
    cmd.args(["serve", flag]).envs(env.iter().copied()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    crate::os::hide_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("could not be started: {e}"))?;
    let end = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                crate::os::kill_group(child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Err("gave no answer in time".into());
            }
        }
    }
    let mut out = String::new();
    child.stdout.take().ok_or("gave no answer")?.read_to_string(&mut out).map_err(|e| format!("answer could not be read: {e}"))?;
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pick {
    Serve,
    Bundle,
}

#[derive(Debug, Default)]
pub struct ServeFallback {
    fell_back: AtomicBool,
    trying_serve: AtomicBool,
    ready: AtomicBool,
}

impl ServeFallback {
    pub fn next(&self) -> Pick {
        if self.trying_serve.load(Ordering::SeqCst) && !self.ready.load(Ordering::SeqCst) {
            self.fell_back.store(true, Ordering::SeqCst);
        }
        self.ready.store(false, Ordering::SeqCst);
        let pick = if self.fell_back.load(Ordering::SeqCst) { Pick::Bundle } else { Pick::Serve };
        self.trying_serve.store(pick == Pick::Serve, Ordering::SeqCst);
        pick
    }

    pub fn ready(&self) {
        self.ready.store(true, Ordering::SeqCst);
    }

    pub fn fell_back(&self) -> bool {
        self.fell_back.load(Ordering::SeqCst)
    }

    pub fn starting(&self) -> bool {
        self.trying_serve.load(Ordering::SeqCst) && !self.ready.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone)]
pub struct ServeHost {
    launcher: std::path::PathBuf,
    fallback: Arc<ServeFallback>,
}

impl ServeHost {
    pub fn new(launcher: std::path::PathBuf, fallback: Arc<ServeFallback>) -> Self {
        Self { launcher, fallback }
    }

    pub fn active(&self) -> bool {
        !self.fallback.fell_back()
    }

    pub fn stop(&self) -> Result<(), String> {
        self.stop_with(|| stop_serve(&self.launcher, STOP_TIMEOUT), START_WAIT)
    }

    fn stop_with(&self, ask: impl Fn() -> Result<StopAnswer, String>, start_wait: Duration) -> Result<(), String> {
        let end = Instant::now() + start_wait;
        loop {
            while self.fallback.starting() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            if !self.active() {
                return Ok(());
            }
            match ask()? {
                StopAnswer::Stopped => return Ok(()),
                StopAnswer::NotRunning if !self.fallback.starting() => return Ok(()),
                StopAnswer::NotRunning if Instant::now() >= end => return Err("the host is still starting; try again in a moment".into()),
                StopAnswer::NotRunning => {}
            }
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ServeSlot(Arc<std::sync::Mutex<Option<ServeHost>>>);

impl ServeSlot {
    pub fn remember(&self, host: Option<ServeHost>) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = host;
        }
    }

    fn current(&self) -> Option<ServeHost> {
        self.0.lock().ok()?.clone().filter(ServeHost::active)
    }

    pub fn serving(&self) -> bool {
        self.current().is_some()
    }

    pub fn stop(&self) -> Result<(), String> {
        self.current().map_or(Ok(()), |host| host.stop())
    }
}

pub struct FallbackSink<S: StatusSink> {
    pub inner: S,
    pub fallback: Arc<ServeFallback>,
}

impl<S: StatusSink> StatusSink for FallbackSink<S> {
    fn status(&self, status: &HostStatus) {
        if matches!(status, HostStatus::Ready(_)) {
            self.fallback.ready();
        }
        self.inner.status(status);
    }

    fn json_line(&self, line: &serde_json::Value) -> bool {
        self.inner.json_line(line)
    }
}

#[cfg(test)]
mod tests;
