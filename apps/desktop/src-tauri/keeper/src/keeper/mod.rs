mod accept;
pub mod client;
pub mod content;
pub mod exe;
pub mod front_door;
pub mod keys;
pub mod limited;
pub mod window_peer;
pub mod server;
pub mod source;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::host_proc::HostStatus;
use source::BuildSource;

pub const KEEPER_PROTOCOL: u32 = 1;

pub const DEV_VERSION: &str = "0.0.0-dev";

pub const KEEPER_FLAG: &str = "--keeper";

pub const EXIT_ALREADY_RUNNING: i32 = 3;

pub const DEFAULT_IDLE: Duration = Duration::from_secs(30 * 60);

pub const STARTUP_GRACE: Duration = Duration::from_secs(60);

pub const REATTACH_GRACE: Duration = Duration::from_secs(300);

pub fn is_keeper_invocation(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == KEEPER_FLAG)
}

pub use crate::data_folder::{data_dir, data_dir_with};

pub fn migrate_legacy(home: &Path, dev: bool) -> Option<(PathBuf, PathBuf)> {
    let from = home.join(if dev { crate::data_folder::LEGACY_DATA_FOLDER_DEV } else { crate::data_folder::LEGACY_DATA_FOLDER });
    let to = home.join(if dev { crate::data_folder::DATA_FOLDER_DEV } else { crate::data_folder::DATA_FOLDER });
    if !from.exists() || to.exists() {
        return None;
    }
    std::fs::rename(&from, &to).ok().map(|_| (from, to))
}

pub fn prepare_default_dir(data: &Path, dev: bool) -> Option<(PathBuf, PathBuf)> {
    if std::env::var("CC_DATA_DIR").map(|d| !d.trim().is_empty()).unwrap_or(false) {
        return None;
    }
    let home = PathBuf::from(std::env::var("HOME").ok()?);
    if data != home.join(if dev { crate::data_folder::DATA_FOLDER_DEV } else { crate::data_folder::DATA_FOLDER }) {
        return None;
    }
    migrate_legacy(&home, dev)
}

pub fn socket_path(data: &Path) -> PathBuf {
    data.join("keeper.sock")
}

pub fn log_path(data: &Path) -> PathBuf {
    data.join("keeper.log")
}

pub fn log_line(data: &Path, tag: &str, msg: &str) {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(log_path(data)) {
        let _ = writeln!(f, "[{tag}] {msg}");
    }
}

pub use content_verify::{hex, sha256_file};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeeperView {
    pub keeper: KeeperInfo,
    pub status: HostStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<BuildSource>,
    pub background: bool,
    pub attached: usize,
    pub busy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rights: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stops_for_update: bool,
}

pub(super) fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeeperInfo {
    pub pid: u32,
    pub protocol: u32,
    pub version: String,
    pub started_at: u64,
    pub data_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<BuildSource>,
}

impl KeeperInfo {
    pub(super) fn of_this_process(data: &Path, build: BuildSource) -> KeeperInfo {
        KeeperInfo {
            pid: std::process::id(),
            protocol: KEEPER_PROTOCOL,
            version: build.version.clone().unwrap_or_else(|| DEV_VERSION.to_string()),
            started_at: now_secs(),
            data_dir: data.to_string_lossy().to_string(),
            build: Some(build),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct IdleInput {
    pub background: bool,
    pub attached: usize,
    pub ever_attached: bool,
    pub busy: bool,
    pub stopping: bool,
    pub since_start: Duration,
    pub since_detach: Duration,
    pub since_busy: Duration,
    pub window_expected: bool,
}

pub fn idle_decision(i: IdleInput, idle: Duration) -> Option<&'static str> {
    if i.stopping || i.attached > 0 || i.window_expected {
        return None;
    }
    if !i.ever_attached {
        return (i.since_start >= STARTUP_GRACE).then_some("no window attached since the keeper started");
    }
    if !i.background {
        return Some("the last window closed and background mode is off");
    }
    if i.busy {
        return None;
    }
    let quiet = i.since_detach.min(i.since_busy);
    (quiet >= idle).then_some("no window and no activity for the idle limit")
}

pub fn stop_on_detach(attached: usize, background: bool, window_expected: bool) -> bool {
    attached == 0 && !background && !window_expected
}

pub fn idle_limit() -> Duration {
    std::env::var("CC_KEEPER_IDLE_SECS")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(DEFAULT_IDLE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quiet(minutes: u64) -> IdleInput {
        IdleInput {
            background: true,
            attached: 0,
            ever_attached: true,
            busy: false,
            stopping: false,
            since_start: Duration::from_secs(3600 * 5),
            since_detach: Duration::from_secs(minutes * 60),
            since_busy: Duration::from_secs(minutes * 60),
            window_expected: false,
        }
    }

    #[test]
    fn only_the_keeper_flag_selects_keeper_mode() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(is_keeper_invocation(&args(&["centralu", "--keeper", "--host-source", "/x"])));
        assert!(!is_keeper_invocation(&args(&["centralu"])));
        assert!(!is_keeper_invocation(&args(&["--keeper"])), "argv[0] is the program, not a flag");
    }

    #[test]
    fn an_attached_window_keeps_it_alive_in_any_mode() {
        let mut i = quiet(600);
        i.attached = 1;
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None);
        i.background = false;
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None);
    }

    #[test]
    fn with_background_off_the_last_window_leaving_stops_it() {
        let mut i = quiet(0);
        i.background = false;
        assert!(idle_decision(i, DEFAULT_IDLE).is_some());
    }

    #[test]
    fn with_background_on_it_waits_out_the_idle_limit() {
        assert_eq!(idle_decision(quiet(29), DEFAULT_IDLE), None);
        assert!(idle_decision(quiet(30), DEFAULT_IDLE).is_some());
    }

    #[test]
    fn a_busy_host_is_never_idle() {
        let mut i = quiet(600);
        i.busy = true;
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None);
    }

    #[test]
    fn the_clock_starts_from_the_later_of_detach_and_last_activity() {
        let mut i = quiet(600);
        i.since_busy = Duration::from_secs(60);
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None, "activity a minute ago resets the clock");
    }

    #[test]
    fn a_keeper_nobody_attached_to_ends_after_the_grace() {
        let mut i = quiet(0);
        i.ever_attached = false;
        i.since_start = STARTUP_GRACE - Duration::from_secs(1);
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None);
        i.since_start = STARTUP_GRACE;
        assert!(idle_decision(i, DEFAULT_IDLE).is_some());
    }

    #[test]
    fn a_window_expected_back_holds_a_keeper_with_background_off() {
        let mut i = quiet(0);
        i.background = false;
        i.window_expected = true;
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None);
        assert!(!stop_on_detach(0, false, true), "the detach itself does not stop it either");
        assert!(stop_on_detach(0, false, false));
        assert!(!stop_on_detach(1, false, false), "a window still attached keeps it");
        assert!(!stop_on_detach(0, true, false), "background mode keeps it");
    }

    #[test]
    fn a_stopping_keeper_is_not_stopped_twice() {
        let mut i = quiet(600);
        i.stopping = true;
        assert_eq!(idle_decision(i, DEFAULT_IDLE), None);
    }

    #[test]
    fn only_the_default_folder_takes_part_in_the_legacy_move() {
        assert_eq!(prepare_default_dir(Path::new("/tmp/cc-not-the-default"), false), None);
    }

    #[test]
    fn the_legacy_folder_is_moved_before_the_new_one_exists() {
        let home = std::env::temp_dir().join(format!("cc-keeper-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(home.join(crate::data_folder::LEGACY_DATA_FOLDER)).unwrap();
        std::fs::write(home.join(crate::data_folder::LEGACY_DATA_FOLDER).join("store.db"), "x").unwrap();
        assert!(migrate_legacy(&home, false).is_some());
        assert!(home.join(".centralu/store.db").is_file());
        assert!(migrate_legacy(&home, false).is_none(), "nothing left to move");
        let _ = std::fs::remove_dir_all(&home);
    }
}
