#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    MacOs,
    Linux,
    Windows,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(target_os = "macos") {
            Os::MacOs
        } else if cfg!(unix) {
            Os::Linux
        } else {
            Os::Windows
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Build {
    Debug,
    Release,
}

impl Build {
    pub fn current() -> Build {
        if cfg!(debug_assertions) {
            Build::Debug
        } else {
            Build::Release
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Var {
    #[default]
    Unset,
    Blank,
    Set,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Env {
    pub host_cmd: Var,
    pub use_keeper: bool,
    pub keeper_host_source: Var,
    pub shell_unpinned: bool,
}

pub const HOST_CMD_ENV: &str = "CC_HOST_CMD";
pub const USE_KEEPER_ENV: &str = "CC_USE_KEEPER";
pub const KEEPER_HOST_SOURCE_ENV: &str = "CC_KEEPER_HOST_SOURCE";
pub const SHELL_UNPINNED_ENV: &str = "CC_SHELL_UNPINNED";
pub const KEEPER_IN_PROCESS_ENV: &str = "CC_KEEPER_IN_PROCESS";

impl Env {
    pub fn current() -> Env {
        Env {
            host_cmd: text_var(HOST_CMD_ENV),
            use_keeper: std::env::var(USE_KEEPER_ENV).as_deref() == Ok("1"),
            keeper_host_source: os_var(KEEPER_HOST_SOURCE_ENV),
            shell_unpinned: std::env::var(SHELL_UNPINNED_ENV).as_deref() == Ok("1"),
        }
    }
}

fn text_var(name: &str) -> Var {
    match std::env::var(name) {
        Ok(v) if v.trim().is_empty() => Var::Blank,
        Ok(_) => Var::Set,
        Err(_) => Var::Unset,
    }
}

fn os_var(name: &str) -> Var {
    match (std::env::var_os(name), std::env::var(name)) {
        (None, _) => Var::Unset,
        (Some(_), Ok(v)) if !v.trim().is_empty() => Var::Set,
        (Some(_), _) => Var::Blank,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Shell {
    #[default]
    Untried,
    FellBack,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Facts {
    pub os: Os,
    pub build: Build,
    pub env: Env,
    pub bundled_host: bool,
    pub keeper_answering: bool,
    pub shell: Shell,
    pub serve_usable: bool,
}

impl Facts {
    pub fn window(env: Env, bundled_host: bool, serve_usable: bool) -> Facts {
        Facts {
            os: Os::current(),
            build: Build::current(),
            env,
            bundled_host,
            keeper_answering: false,
            shell: Shell::Untried,
            serve_usable,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMode {
    Direct,
    Attach,
    ThroughShell {
        allow_unpinned: bool,
    },
    KeeperBeside,
    KeeperInProcess,
}

impl StartMode {
    pub fn keeper(self) -> bool {
        self != StartMode::Direct
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Host {
    Command,
    Bundle,
    Named,
    Source,
    Serve,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    HostCommand,
    NoKeeperHere,
    LinuxDirect,
    DebugDirect,
    KeeperAnswers,
    MacRelease,
    ShellFellBack,
    HostSourceNamed,
    NoBundledHost,
    DebugKeeper,
    ServeInstalled,
}

impl Reason {
    pub fn text(self) -> &'static str {
        match self {
            Reason::HostCommand => "CC_HOST_CMD is set: the window runs that host itself",
            Reason::NoKeeperHere => "the keeper is built on unix sockets, descriptor passing and flock; Windows has no keeper yet",
            Reason::LinuxDirect => "a Linux window is the host's parent: there is no permission model for a keeper to hold",
            Reason::DebugDirect => "a debug build is the host's parent unless CC_USE_KEEPER=1",
            Reason::KeeperAnswers => "a keeper already answers on keeper.sock",
            Reason::MacRelease => "a macOS release starts its keeper through the shell, which holds macOS permissions across updates",
            Reason::ShellFellBack => "the shell did not start a keeper earlier in this window's life",
            Reason::HostSourceNamed => "CC_KEEPER_HOST_SOURCE is set (the keeper scripts name a host with it), and the shell would not run that host",
            Reason::NoBundledHost => "this release build carries no bundled host, so it runs the source host like a debug build",
            Reason::DebugKeeper => "tauri dev builds only the window, so a centralu-keeper beside it may be older code",
            Reason::ServeInstalled => {
                "centralu serve is installed in this data folder (a hub linked this machine): the window uses that host, started in this sign-in, instead of one the folder's lock would refuse"
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Plan {
    pub mode: StartMode,
    pub host: Option<Host>,
    pub dev: bool,
    pub reason: Reason,
}

pub fn plan(f: &Facts) -> Plan {
    let release = f.build == Build::Release;
    let dev = !(release && f.bundled_host);

    let direct = |reason| {
        let host = if f.env.host_cmd == Var::Set {
            Host::Command
        } else if dev {
            Host::Source
        } else {
            Host::Bundle
        };
        Plan { mode: StartMode::Direct, host: Some(host), dev, reason }
    };
    if f.env.host_cmd != Var::Unset {
        return direct(Reason::HostCommand);
    }
    match f.os {
        Os::Windows if f.serve_usable && !dev => {
            return Plan { mode: StartMode::Direct, host: Some(Host::Serve), dev, reason: Reason::ServeInstalled };
        }
        Os::Windows => return direct(Reason::NoKeeperHere),
        Os::Linux => return direct(Reason::LinuxDirect),
        Os::MacOs if !release && !f.env.use_keeper => return direct(Reason::DebugDirect),
        _ => {}
    }

    let host = Some(if f.env.keeper_host_source == Var::Set {
        Host::Named
    } else if dev {
        Host::Source
    } else {
        Host::Bundle
    });
    let keeper = |mode, reason| Plan { mode, host, dev, reason };
    if f.keeper_answering {
        return keeper(StartMode::Attach, Reason::KeeperAnswers);
    }
    let no_shell = if !release {
        Some(Reason::DebugKeeper)
    } else if f.env.keeper_host_source != Var::Unset {
        Some(Reason::HostSourceNamed)
    } else if dev {
        Some(Reason::NoBundledHost)
    } else if f.shell == Shell::FellBack {
        Some(Reason::ShellFellBack)
    } else {
        None
    };
    let Some(why) = no_shell else {
        return keeper(StartMode::ThroughShell { allow_unpinned: f.env.shell_unpinned }, Reason::MacRelease);
    };
    if !release {
        keeper(StartMode::KeeperInProcess, Reason::DebugKeeper)
    } else {
        keeper(StartMode::KeeperBeside, why)
    }
}

#[cfg(test)]
mod tests;
