use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use std::os::unix::net::UnixStream;

const WINDOW_EXE: &str = "centralu";

const DELETED: &str = " (deleted)";

pub fn accepted_windows(beside: Option<&Path>, bundles: &[String]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        let p = std::fs::canonicalize(&p).unwrap_or(p);
        if !out.contains(&p) {
            out.push(p);
        }
    };
    if let Some(dir) = beside.and_then(Path::parent) {
        add(dir.join(WINDOW_EXE));
    }
    for b in bundles {
        if let Some(p) = window_exe_of(b) {
            add(p);
        }
    }
    if let Some(p) = test_window_exe() {
        add(p);
    }
    out
}

pub fn window_exe_of(bundle: &str) -> Option<PathBuf> {
    let p = Path::new(bundle);
    if !p.is_absolute() {
        return None;
    }
    if p.extension().is_some_and(|e| e == "app") {
        return Some(p.join("Contents").join("MacOS").join(WINDOW_EXE));
    }
    (p.file_name().and_then(|n| n.to_str()) == Some(WINDOW_EXE)).then(|| p.to_path_buf())
}

pub fn is_window(stream: &UnixStream, accepted: &[PathBuf]) -> bool {
    judge(stream, accepted).is_ok()
}

pub fn judge(stream: &UnixStream, accepted: &[PathBuf]) -> Result<(), String> {
    let pid = crate::os::peer_pid(stream).map_err(|e| format!("the kernel named no peer process ({e})"))?;
    let exe = crate::os::exe_of_pid(pid).map_err(|e| format!("the executable of pid {pid} could not be read ({e})"))?;
    judge_exe(&exe, accepted, own_team().as_deref(), team_of)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Attached {
    pub pid: u32,
    pub started: u64,
}

pub fn attached(stream: &UnixStream) -> Option<Attached> {
    let pid = crate::os::peer_pid(stream).ok()?;
    let started = crate::os::process_started(pid).ok()?;
    Some(Attached { pid, started })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Taken {
    ByPath,
    Known,
}

pub fn judge_path_of(read: impl Fn() -> Option<Attached>, by_path: impl FnOnce() -> Result<(), String>) -> (Result<(), String>, Option<Attached>) {
    let before = read();
    let judged = by_path();
    match (before, read()) {
        (Some(b), Some(a)) if a == b => (judged, Some(b)),
        (None, None) => (judged, None),
        _ => (Err("the process changed while its executable was judged (its pid now names another process, or none)".into()), None),
    }
}

pub fn judge_attaching(by_path: Result<(), String>, peer: Option<Attached>, known: &mut Vec<Attached>, running: impl Fn(&Attached) -> bool) -> Result<Taken, String> {
    known.retain(|w| running(w));
    match (by_path, peer) {
        (Ok(()), Some(p)) => {
            if !known.contains(&p) {
                known.push(p);
            }
            Ok(Taken::ByPath)
        }
        (Ok(()), None) => Ok(Taken::ByPath),
        (Err(_), Some(p)) if known.contains(&p) => Ok(Taken::Known),
        (Err(why), _) => Err(why),
    }
}

pub fn judge_for_update(stream: &UnixStream, windows: &[Attached]) -> Result<(), String> {
    let pid = crate::os::peer_pid(stream).map_err(|e| format!("the kernel named no peer process ({e})"))?;
    judge_pid_for_update(pid, windows, crate::os::process_started).map_err(|why| match crate::os::exe_of_pid(pid) {
        Ok(exe) => format!("{why} (it runs {})", exe.display()),
        Err(e) => format!("{why} (its executable could not be read: {e})"),
    })
}

pub fn judge_pid_for_update(pid: u32, windows: &[Attached], started_of: impl Fn(u32) -> std::io::Result<u64>) -> Result<(), String> {
    match started_of(pid) {
        Ok(started) if windows.contains(&Attached { pid, started }) => Ok(()),
        _ => Err(format!("pid {pid} is no Centralu window attached to this keeper")),
    }
}

pub fn judge_exe(exe: &Path, accepted: &[PathBuf], ours: Option<&str>, read_team: impl Fn(&Path) -> Signer) -> Result<(), String> {
    if !is_accepted(exe, accepted) {
        let names: Vec<String> = accepted.iter().map(|p| p.display().to_string()).collect();
        return Err(format!("{} is not the window's executable (accepted: {})", exe.display(), names.join(", ")));
    }
    let Some(ours) = ours else { return Ok(()) };
    match read_team(exe) {
        Signer::Team(t) if t == ours => Ok(()),
        Signer::Team(t) => Err(format!("{} is signed by team {t}, not this keeper's {ours}", exe.display())),
        Signer::NoTeam => Err(format!("{} is not signed by this keeper's team {ours}", exe.display())),
        Signer::Unread => Err(format!("the signature of {} could not be read", exe.display())),
    }
}

pub fn is_accepted(exe: &Path, accepted: &[PathBuf]) -> bool {
    let raw = exe.to_string_lossy();
    let path = PathBuf::from(raw.strip_suffix(DELETED).unwrap_or(&raw));
    let resolved = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
    accepted.iter().any(|a| *a == path || *a == resolved)
}

#[derive(Debug, Clone, PartialEq)]
pub enum Signer {
    Team(String),
    NoTeam,
    Unread,
}

fn own_team() -> Option<String> {
    static OWN: OnceLock<Option<String>> = OnceLock::new();
    OWN.get_or_init(|| {
        let exe: PathBuf = std::env::current_exe().ok()?;
        match team_of(&exe) {
            Signer::Team(t) => Some(t),
            _ => None,
        }
    })
    .clone()
}

fn team_of(exe: &Path) -> Signer {
    match crate::os::code_signature_display(exe) {
        None => Signer::Unread,
        Some(display) => match team_in(&display) {
            Some(t) => Signer::Team(t),
            None => Signer::NoTeam,
        },
    }
}

pub fn team_in(display: &str) -> Option<String> {
    let team = display.lines().find_map(|l| l.strip_prefix("TeamIdentifier="))?.trim();
    (!team.is_empty() && team != "not set").then(|| team.to_string())
}

pub fn test_window_exe() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let p = PathBuf::from(std::env::var_os("CC_KEEPER_TEST_WINDOW_EXE")?);
    p.is_absolute().then_some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_for_an_update_takes_the_attached_window_whose_executable_was_replaced() {
        let attached = [Attached { pid: 40, started: 1_000 }];
        let started = |pid: u32| -> std::io::Result<u64> { Ok(if pid == 40 { 1_000 } else { 2_000 }) };
        assert_eq!(judge_pid_for_update(40, &attached, started), Ok(()));
        let unknown = judge_pid_for_update(41, &attached, started).unwrap_err();
        assert!(unknown.contains("no Centralu window attached"), "{unknown}");
        let reused = |_: u32| -> std::io::Result<u64> { Ok(1_001) };
        assert!(judge_pid_for_update(40, &attached, reused).is_err(), "a pid used again by a later process");
        let no_start = |_: u32| -> std::io::Result<u64> { Err(std::io::Error::from(std::io::ErrorKind::NotFound)) };
        assert!(judge_pid_for_update(40, &attached, no_start).is_err(), "a start that cannot be read");
        assert!(judge_pid_for_update(40, &[], started).is_err(), "no window attached");
    }

    #[test]
    fn an_attach_takes_again_a_window_taken_by_its_path_before() {
        let window = Attached { pid: 40, started: 1_000 };
        let refused = || Err::<(), String>("the executable of pid 40 could not be read (ENOENT)".into());
        let mut known = Vec::new();
        assert!(judge_attaching(refused(), Some(window), &mut known, |_| true).is_err(), "never taken by its path");
        assert_eq!(judge_attaching(Ok(()), Some(window), &mut known, |_| true), Ok(Taken::ByPath));
        assert_eq!(judge_attaching(Ok(()), Some(window), &mut known, |_| true), Ok(Taken::ByPath));
        assert_eq!(known, vec![window], "kept once");
        assert_eq!(judge_attaching(refused(), Some(window), &mut known, |_| true), Ok(Taken::Known));
        assert!(judge_attaching(refused(), Some(Attached { pid: 41, started: 1_000 }), &mut known, |_| true).is_err(), "another pid");
        assert!(judge_attaching(refused(), Some(Attached { pid: 40, started: 1_001 }), &mut known, |_| true).is_err(), "the pid used again");
        assert!(judge_attaching(refused(), None, &mut known, |_| true).is_err(), "no pid or start");
    }

    #[test]
    fn a_pid_another_process_takes_while_the_path_is_judged_is_neither_taken_nor_remembered() {
        use std::cell::Cell;
        let window = Attached { pid: 40, started: 1_000 };
        let other = Attached { pid: 40, started: 1_005 };
        let behind = Cell::new(Some(window));
        let (judged, peer) = judge_path_of(
            || behind.get(),
            || {
                behind.set(Some(other));
                Ok(())
            },
        );
        assert!(judged.is_err(), "the attach of the process that took the pid was taken: {judged:?}");
        assert_eq!(peer, None);
        let mut known = Vec::new();
        assert!(judge_attaching(judged, peer, &mut known, |_| true).is_err());
        assert!(known.is_empty(), "the later process was remembered: {known:?}");
        let behind = Cell::new(Some(window));
        let (judged, _) = judge_path_of(
            || behind.get(),
            || {
                behind.set(None);
                Ok(())
            },
        );
        assert!(judged.is_err());
        assert_eq!(judge_path_of(|| Some(window), || Ok(())), (Ok(()), Some(window)));
        assert_eq!(judge_path_of(|| None, || Ok(())), (Ok(()), None), "no start named: the path's answer, and nothing to remember");
    }

    #[test]
    fn a_remembered_window_whose_process_ended_is_dropped() {
        let window = Attached { pid: 40, started: 1_000 };
        let other = Attached { pid: 41, started: 1_002 };
        let mut known = Vec::new();
        assert_eq!(judge_attaching(Ok(()), Some(window), &mut known, |_| true), Ok(Taken::ByPath));
        assert_eq!(judge_attaching(Ok(()), Some(other), &mut known, |_| true), Ok(Taken::ByPath));
        let refused = || Err::<(), String>("ENOENT".into());
        assert_eq!(judge_attaching(refused(), Some(other), &mut known, |w| w.pid != 40), Ok(Taken::Known));
        assert_eq!(known, vec![other]);
        assert!(judge_attaching(refused(), Some(window), &mut known, |w| w.pid != 40).is_err());
    }

    fn paths(ps: &[&str]) -> Vec<PathBuf> {
        ps.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn the_window_is_an_accepted_executable_by_exact_path() {
        let accepted = paths(&["/Applications/Centralu.app/Contents/MacOS/centralu", "/usr/bin/centralu"]);
        for p in ["/Applications/Centralu.app/Contents/MacOS/centralu", "/usr/bin/centralu", "/usr/bin/centralu (deleted)"] {
            assert!(is_accepted(Path::new(p), &accepted), "{p}");
        }
        for p in [
            "/tmp/x/centralu",
            "/home/me/bin/centralu",
            "/home/me/bin/centralu (deleted)",
            "/usr/bin/node",
            "/Applications/Centralu.app/Contents/MacOS/centralu-keeper",
            "/Applications/Other.app/Contents/MacOS/centralu",
        ] {
            assert!(!is_accepted(Path::new(p), &accepted), "{p}");
        }
    }

    #[test]
    fn accepts_the_window_beside_the_keeper_and_the_window_of_each_named_bundle() {
        let accepted = accepted_windows(
            Some(Path::new("/Applications/Centralu.app/Contents/MacOS/centralu-keeper")),
            &["/Applications/Centralu.app".into(), "/tmp/.mount_CentraAb12/usr/bin/centralu".into(), "relative/centralu".into(), "/usr/bin/node".into()],
        );
        let mut expected = paths(&["/Applications/Centralu.app/Contents/MacOS/centralu", "/tmp/.mount_CentraAb12/usr/bin/centralu"]);
        expected.extend(test_window_exe());
        assert_eq!(accepted, expected);
        assert_eq!(accepted_windows(None, &[]), test_window_exe().into_iter().collect::<Vec<_>>());
    }

    #[test]
    fn reads_the_team_codesign_displays() {
        let signed = "Executable=/Applications/Centralu.app/Contents/MacOS/centralu\nIdentifier=app.centralu\nTeamIdentifier=AB12CD34EF\nSealed Resources version=2\n";
        assert_eq!(team_in(signed).as_deref(), Some("AB12CD34EF"));
        assert_eq!(team_in("Signature=adhoc\nTeamIdentifier=not set\n"), None);
        assert_eq!(team_in("code object is not signed at all\n"), None);
    }

    #[test]
    fn a_peer_that_is_not_accepted_is_refused_with_its_path() {
        let accepted = paths(&["/usr/bin/centralu"]);
        let why = judge_exe(Path::new("/tmp/x/centralu"), &accepted, None, |_| Signer::Unread).unwrap_err();
        assert!(why.contains("/tmp/x/centralu") && why.contains("/usr/bin/centralu"), "{why}");
    }

    #[test]
    fn a_keeper_with_a_team_takes_only_its_own_teams_window() {
        let exe = Path::new("/Applications/Centralu.app/Contents/MacOS/centralu");
        let accepted = vec![exe.to_path_buf()];
        assert!(judge_exe(exe, &accepted, Some("AB12"), |_| Signer::Team("AB12".into())).is_ok());
        assert!(judge_exe(exe, &accepted, Some("AB12"), |_| Signer::Team("ZZ99".into())).unwrap_err().contains("team ZZ99"));
        assert!(judge_exe(exe, &accepted, Some("AB12"), |_| Signer::NoTeam).is_err(), "an ad hoc or unsigned copy");
        assert!(judge_exe(exe, &accepted, Some("AB12"), |_| Signer::Unread).unwrap_err().contains("could not be read"));
        assert!(judge_exe(exe, &accepted, None, |_| Signer::NoTeam).is_ok());
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_keeper_ignores_the_test_window() {
        std::env::set_var("CC_KEEPER_TEST_WINDOW_EXE", "/usr/bin/node");
        assert_eq!(test_window_exe(), None);
        assert!(accepted_windows(None, &[]).is_empty());
    }

    #[test]
    fn a_process_that_is_not_the_window_is_not_one() {
        let (a, _b) = UnixStream::pair().unwrap();
        let why = judge(&a, &paths(&["/usr/bin/centralu"])).unwrap_err();
        assert!(why.contains("not the window's executable"), "{why}");
        let own = std::fs::canonicalize(std::env::current_exe().unwrap()).unwrap();
        assert!(judge(&a, &[own]).is_ok());
    }
}
