use std::fs;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::time::{Duration, Instant};

use centralu_keeper_core::keeper::{self as keeper, client, exe::Start, EXIT_ALREADY_RUNNING};
use content_verify::version::{check_not_downgrade, read_highest_seen, record_started, Rollback};
use content_verify::{read_verified_manifest, Error, Expect, Fault, Manifest, PlaceError, Placement, Placing, TrustedKey};

use crate::args::Args;
use crate::{Reason, Refusal, READY_TIMEOUT, SHELL_VERSION};

pub const CONTENT_DIR: &str = "content";
pub const FLOOR_FILE: &str = "highest-started";
pub const HOST_DIR: &str = "host";

pub fn content_root(data: &Path) -> PathBuf {
    data.join(CONTENT_DIR)
}

pub fn floor_path(data: &Path) -> PathBuf {
    content_root(data).join(FLOOR_FILE)
}

pub struct Env {
    pub keys: Vec<TrustedKey>,
    pub platform: String,
    pub shell_version: u64,
    pub ready_timeout: Duration,
    pub alive: Box<dyn Fn(&Path) -> bool>,
}

impl Env {
    pub fn real(keys: Vec<TrustedKey>) -> Env {
        Env {
            keys,
            platform: content_verify::current_platform(),
            shell_version: SHELL_VERSION,
            ready_timeout: READY_TIMEOUT,
            alive: Box::new(client::alive),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    pub app_version: Option<String>,
    pub content_dir: Option<PathBuf>,
    pub keeper_pid: Option<u32>,
    pub already_running: bool,
}

impl Started {
    pub fn describe(&self) -> String {
        match (&self.app_version, &self.content_dir, self.keeper_pid) {
            (Some(v), Some(d), Some(pid)) if !self.already_running => {
                format!("started the keeper {v} (pid {pid}) from {}", d.display())
            }
            _ => "a keeper already answers; nothing to start".into(),
        }
    }
}

pub fn log(data: &Path, msg: &str) {
    keeper::log_line(data, "shell", msg);
}

pub fn run(a: &Args, env: &Env) -> Result<Started, Refusal> {
    if !fs::metadata(&a.data_dir).map(|m| m.is_dir()).unwrap_or(false) {
        return Err(Refusal::new(Reason::Usage, format!("the data folder {} does not exist", a.data_dir.display())));
    }
    let resolved = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    if a.content.starts_with(content_root(&a.data_dir)) || resolved(&a.content).starts_with(content_root(&resolved(&a.data_dir))) {
        return Err(Refusal::new(
            Reason::Usage,
            format!("--content {} is inside the folder the shell copies into", a.content.display()),
        ));
    }
    log(
        &a.data_dir,
        &format!(
            "shell {SHELL_VERSION}{} (pid {}) asked to start {}{}",
            if crate::keys::TEST_BUILD { ", a test build" } else { "" },
            std::process::id(),
            a.content.display(),
            if a.rollback { ", rolling back on purpose" } else { "" }
        ),
    );
    let sock = keeper::socket_path(&a.data_dir);
    if (env.alive)(&sock) {
        return Ok(Started { app_version: None, content_dir: None, keeper_pid: None, already_running: true });
    }

    let expect = Expect { platform: env.platform.clone(), shell_version: Some(env.shell_version) };
    let (manifest, manifest_bytes) =
        read_verified_manifest(&a.content, &env.keys, &expect).map_err(|e| refusal(e, &a.content, Stage::Source))?;
    check_runnable(&manifest)?;

    let rollback = if a.rollback { Rollback::Allow } else { Rollback::Refuse };
    let floor = floor_path(&a.data_dir);
    let mut unreadable_floor = false;
    let highest = read_highest_seen(&floor).unwrap_or_else(|e| {
        log(&a.data_dir, &format!("ignoring an unreadable {}: {e}", floor.display()));
        unreadable_floor = true;
        None
    });
    check_not_downgrade(&manifest.app_version, highest.as_deref(), rollback).map_err(|e| {
        let message = match e {
            Error::Downgrade { candidate, highest } => format!(
                "Centralu {candidate} is older than {highest}, which has already run here; an older version starts only when rolled back on purpose"
            ),
            other => other.to_string(),
        };
        Refusal::new(Reason::Downgrade, message)
    })?;

    let dest = place(a, env, &expect, &manifest, &manifest_bytes)?;
    let exe = dest.join(keeper::exe::KEEPER_EXE);
    let start = Start {
        data_dir: a.data_dir.clone(),
        host_source: Some(dest.join(HOST_DIR)),
        bundle_path: a.bundle_path.clone(),
        app_version: manifest.app_version.clone(),
        dev: false,
        in_process: false,
    };
    log(&a.data_dir, &format!("starting the keeper from {}", exe.display()));
    let mut child = start
        .spawn(&exe)
        .map_err(|e| Refusal::new(Reason::KeeperStart, format!("could not start the keeper {}: {e}", exe.display())))?;
    let keeper_pid = child.id();
    let already_running = wait_ready(&mut child, &sock, &a.data_dir, env)?;
    let record = if unreadable_floor { Rollback::Allow } else { rollback };
    if let Err(e) = record_started(&floor, &manifest.app_version, record) {
        log(&a.data_dir, &format!("could not record {} as started: {e}", manifest.app_version));
    }
    Ok(Started {
        app_version: Some(manifest.app_version.clone()),
        content_dir: Some(dest),
        keeper_pid: Some(keeper_pid),
        already_running,
    })
}

fn check_runnable(m: &Manifest) -> Result<(), Refusal> {
    let has = |path: &str, exe: bool| m.files.iter().any(|f| f.path == path && (!exe || f.executable));
    if !has(keeper::exe::KEEPER_EXE, true) {
        return Err(Refusal::new(Reason::Content, format!("the content has no executable {}", keeper::exe::KEEPER_EXE)));
    }
    if !has(&format!("{HOST_DIR}/main.mjs"), false) {
        return Err(Refusal::new(Reason::Content, format!("the content has no {HOST_DIR}/main.mjs")));
    }
    Ok(())
}

fn place(a: &Args, env: &Env, expect: &Expect, manifest: &Manifest, manifest_bytes: &[u8]) -> Result<PathBuf, Refusal> {
    let root = content_root(&a.data_dir);
    let placement = Placement { root: &root, src: &a.content, manifest, manifest_bytes, keys: &env.keys, expect, in_use: false };
    content_verify::place(&placement, &mut |step| match step {
        Placing::Reused(dest) => log(&a.data_dir, &format!("{} verifies; starting from it", dest.display())),
        Placing::Replacing(dest, why) => log(&a.data_dir, &format!("{} {why}; copying again", dest.display())),
        Placing::Copied(dest, files) => log(&a.data_dir, &format!("verified and copied {files} files into {}", dest.display())),
    })
    .map_err(|e| match e {
        PlaceError::CreateRoot(root, e) => Refusal::new(Reason::Copy, format!("cannot create {}: {e}", root.display())),
        PlaceError::InUse(dest, why) => Refusal::new(Reason::Copy, format!("{} {why}", dest.display())),
        PlaceError::Remove(dest, e) => Refusal::new(Reason::Copy, format!("cannot remove {}: {e}", dest.display())),
        PlaceError::SourceChanged => {
            Refusal::new(Reason::Content, format!("the content at {} changed while it was being copied", a.content.display()))
        }
        PlaceError::Copy(e) => refusal(e, &a.content, Stage::Copy),
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Source,
    Copy,
}

fn refusal(e: Error, source: &Path, stage: Stage) -> Refusal {
    if let Error::ShellTooOld { needed, have } = e {
        return Refusal::new(
            Reason::ShellTooOld,
            format!("this version of Centralu needs a newer agent shell (version {needed}; the installed one is {have})"),
        );
    }
    match e.fault(stage == Stage::Copy) {
        Fault::Copy => Refusal::new(Reason::Copy, format!("could not copy the content: {e}")),
        Fault::Unreadable => Refusal::new(Reason::Content, format!("the content at {} is incomplete or unreadable: {e}", source.display())),
        Fault::Unsigned => Refusal::new(Reason::Content, format!("the content at {} is not what the project signed: {e}", source.display())),
    }
}

fn wait_ready(child: &mut Child, sock: &Path, data: &Path, env: &Env) -> Result<bool, Refusal> {
    let deadline = Instant::now() + env.ready_timeout;
    loop {
        if (env.alive)(sock) {
            return Ok(false);
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.code() == Some(EXIT_ALREADY_RUNNING) && (env.alive)(sock) {
                    return Ok(true);
                }
                return Err(Refusal::new(
                    Reason::KeeperExited,
                    format!("the keeper exited before it answered ({}); see keeper.log in {}", exit_words(status), data.display()),
                ));
            }
            Ok(None) => {}
            Err(e) => return Err(Refusal::new(Reason::KeeperExited, format!("cannot tell whether the keeper still runs: {e}"))),
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Refusal::new(
                Reason::KeeperTimeout,
                format!("the keeper did not answer within {}s and was stopped; see keeper.log in {}", env.ready_timeout.as_secs(), data.display()),
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn exit_words(status: std::process::ExitStatus) -> String {
    use std::os::unix::process::ExitStatusExt;
    match (status.code(), status.signal()) {
        (Some(c), _) => format!("exit code {c}"),
        (None, Some(s)) => format!("signal {s}"),
        _ => "no exit status".into(),
    }
}

#[cfg(test)]
mod tests;
