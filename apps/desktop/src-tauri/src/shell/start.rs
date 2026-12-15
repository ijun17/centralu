use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

pub const REPORT_TIMEOUT: Duration = Duration::from_secs(45);
pub const REPORT_GRACE: Duration = Duration::from_secs(3);
pub const POLL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub shell_app: PathBuf,
    pub content: PathBuf,
    pub data_dir: PathBuf,
    pub bundle_path: Option<String>,
    pub nonce: String,
}

pub fn shell_args(r: &Request) -> Vec<String> {
    let mut a = vec![
        "--content".to_string(),
        r.content.to_string_lossy().to_string(),
        "--data-dir".into(),
        r.data_dir.to_string_lossy().to_string(),
    ];
    if let Some(b) = &r.bundle_path {
        a.push("--bundle-path".into());
        a.push(b.clone());
    }
    a.push("--nonce".into());
    a.push(r.nonce.clone());
    a
}

pub fn open_command(shell_app: &Path, args: &[String]) -> (PathBuf, Vec<String>) {
    let mut v = vec!["-n".to_string(), "-g".into(), "-a".into(), shell_app.to_string_lossy().to_string(), "--args".into()];
    v.extend(args.iter().cloned());
    (PathBuf::from("/usr/bin/open"), v)
}

pub trait World {
    fn keeper_alive(&self) -> bool;
    fn open_shell(&self, shell_app: &Path, args: &[String]) -> Result<(), String>;
    fn read_status(&self) -> Option<Value>;
    fn sleep(&self, d: Duration);
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fallback {
    pub reason: String,
    pub message: String,
}

impl Fallback {
    pub fn new(reason: &str, message: impl Into<String>) -> Fallback {
        Fallback { reason: reason.into(), message: message.into() }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    KeeperAnswering,
    Started { reported: bool },
    Fallback(Fallback),
}

pub fn start(r: &Request, w: &dyn World) -> Outcome {
    if w.keeper_alive() {
        return Outcome::KeeperAnswering;
    }
    if let Err(e) = w.open_shell(&r.shell_app, &shell_args(r)) {
        return Outcome::Fallback(Fallback::new("open", format!("macOS did not open the shell at {}: {e}", r.shell_app.display())));
    }
    let polls = |d: Duration| (d.as_millis() / POLL.as_millis()).max(1) as u32;
    let mut alive_for = None::<u32>;
    for _ in 0..polls(REPORT_TIMEOUT) {
        if let Some(status) = w.read_status().filter(|s| s.get("nonce").and_then(Value::as_str) == Some(r.nonce.as_str())) {
            return from_status(&status);
        }
        if alive_for.is_none() && w.keeper_alive() {
            alive_for = Some(0);
        }
        if let Some(n) = alive_for.as_mut() {
            if *n >= polls(REPORT_GRACE) {
                return Outcome::Started { reported: false };
            }
            *n += 1;
        }
        w.sleep(POLL);
    }
    if alive_for.is_some() || w.keeper_alive() {
        return Outcome::Started { reported: false };
    }
    Outcome::Fallback(Fallback::new(
        "no-report",
        format!("the shell did not report within {}s and no keeper answers", REPORT_TIMEOUT.as_secs()),
    ))
}

fn from_status(s: &Value) -> Outcome {
    let text = |k: &str| s.get(k).and_then(Value::as_str);
    match text("result") {
        Some("started") => Outcome::Started { reported: true },
        Some("refused") => Outcome::Fallback(Fallback::new(
            text("reason").filter(|r| !r.is_empty() && r.len() <= 32).unwrap_or("refused"),
            text("message").unwrap_or("the shell refused to start the keeper"),
        )),
        _ => Outcome::Fallback(Fallback::new("status", "the shell's report is not one this window can read")),
    }
}

pub fn nonce() -> String {
    let b = centralu_keeper_core::os::random_bytes::<16>().unwrap_or_else(|_| {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        (t ^ ((std::process::id() as u128) << 64)).to_le_bytes()
    });
    crate::keeper::hex(&b)
}

#[cfg(test)]
mod tests;
