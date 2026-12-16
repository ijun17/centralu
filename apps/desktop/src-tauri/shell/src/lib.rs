#![cfg(unix)]

pub mod args;
pub mod keys;
pub mod run;
pub mod status;

use std::time::Duration;

pub const SHELL_VERSION: u64 = 1;

pub const BUNDLE_ID: &str = "app.centralu.agent";

pub const READY_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Usage,
    Content,
    ShellTooOld,
    Downgrade,
    Copy,
    KeeperStart,
    KeeperExited,
    KeeperTimeout,
}

impl Reason {
    pub fn id(self) -> &'static str {
        match self {
            Reason::Usage => "usage",
            Reason::Content => "content",
            Reason::ShellTooOld => "shell-too-old",
            Reason::Downgrade => "downgrade",
            Reason::Copy => "copy",
            Reason::KeeperStart => "keeper-start",
            Reason::KeeperExited => "keeper-exited",
            Reason::KeeperTimeout => "keeper-timeout",
        }
    }

    pub fn exit_code(self) -> i32 {
        match self {
            Reason::Usage => 2,
            Reason::Content => 10,
            Reason::ShellTooOld => 11,
            Reason::Downgrade => 12,
            Reason::Copy => 13,
            Reason::KeeperStart => 14,
            Reason::KeeperExited => 15,
            Reason::KeeperTimeout => 16,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub reason: Reason,
    pub message: String,
}

impl Refusal {
    pub fn new(reason: Reason, message: impl Into<String>) -> Refusal {
        Refusal { reason, message: message.into() }
    }
}

pub fn main_with(argv: &[String]) -> i32 {
    let parsed = args::parse(argv);
    let (data, nonce) = match &parsed {
        Ok(a) => (Some(a.data_dir.clone()), a.nonce.clone()),
        Err(_) => (args::data_dir_hint(argv), args::nonce_hint(argv)),
    };
    let outcome = parsed.and_then(|a| {
        let keys = keys::trusted_keys().map_err(|e| Refusal::new(Reason::Content, format!("the built-in keys are unreadable: {e}")))?;
        run::run(&a, &run::Env::real(keys))
    });
    if let Some(data) = &data {
        status::write(data, nonce.as_deref(), &outcome);
    }
    match outcome {
        Ok(started) => {
            let line = started.describe();
            eprintln!("centralu-shell: {line}");
            if let Some(d) = &data {
                run::log(d, &line);
            }
            0
        }
        Err(r) => {
            let line = format!("refused ({}): {}", r.reason.id(), r.message);
            eprintln!("centralu-shell: {line}");
            if r.reason == Reason::Usage {
                eprintln!("{}", args::USAGE);
            }
            if let Some(d) = &data {
                run::log(d, &line);
            }
            r.reason.exit_code()
        }
    }
}
