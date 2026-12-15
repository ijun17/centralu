//! What macOS and Linux share: the system calls the keeper and the host supervisor need that `std`
//! does not offer. A lock the OS releases when its holder dies, a new session, the creation mask and
//! who is on the other end of a socket (here); the host process's group, signals and the login
//! shell probe (below). What differs between the two is in `macos.rs` and `linux.rs`.


use std::fs::File;
use std::io;
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::Command;

pub use super::this_unix::{code_signature_display, exe_of_pid, on_system_stop, peer_pid, peer_uid, process_started, RELAUNCH_WITHOUT_KEEPER};

/// Sets close-on-exec on a descriptor this process made.
pub fn set_cloexec(fd: std::os::fd::RawFd) -> io::Result<()> {
    // SAFETY: fcntl on a descriptor we own.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags == -1 || libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

/// Takes an exclusive `flock` without waiting. `Ok(false)` means someone else holds it.
///
/// `flock` and not a pid file: the kernel drops the lock however the holder ends (SIGKILL, a
/// crash, a power cut leaves no process to hold it), so a dead keeper never leaves a lock that
/// has to be judged stale — the same reasoning as the host's SQLite ownership lock (#278).
pub fn try_lock(file: &File) -> io::Result<bool> {
    // SAFETY: a plain syscall on a descriptor this File owns.
    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if rc == 0 {
        return Ok(true);
    }
    let err = io::Error::last_os_error();
    if err.raw_os_error() == Some(libc::EWOULDBLOCK) {
        Ok(false)
    } else {
        Err(err)
    }
}

/// Starts the child in a session of its own (`setsid`), outside the launching app's session and
/// process group. Quitting the app, or a terminal's Ctrl-C reaching the app's group, then sends
/// the keeper nothing.
pub fn new_session(cmd: &mut Command) {
    // SAFETY: setsid is async-signal-safe, which is all pre_exec requires.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

/// The soft descriptor limit the keeper asks for: macOS's `OPEN_MAX`, which `setrlimit` there
/// refuses to go past even when the hard limit is unlimited.
pub const DESCRIPTOR_LIMIT: u64 = 10_240;

/**
 * Raises this process's soft descriptor limit to `DESCRIPTOR_LIMIT`, or to the hard limit when that
 * is lower; never lowers it. Returns the limit before and after when it changed.
 *
 * A keeper started from Finder or launchd gets a soft limit of 256, and every relay through the
 * front door holds two descriptors: about a hundred relays use it up, and with it every accept and
 * spawn fails (#840 item 3). What the keeper starts gets the limit it had before back
 * (`original_descriptor_limit`): a program that still uses `select` cannot take a descriptor at or
 * past `FD_SETSIZE` (1,024), which a limit of 10,240 would let it be given.
 */
pub fn raise_descriptor_limit() -> Option<(u64, u64)> {
    let mut lim = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: a valid out-pointer.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) } != 0 {
        return None;
    }
    let before = lim.rlim_cur;
    let want = DESCRIPTOR_LIMIT.min(lim.rlim_max);
    if want <= before {
        return None;
    }
    let raised = libc::rlimit { rlim_cur: want as libc::rlim_t, rlim_max: lim.rlim_max };
    // SAFETY: a valid pointer to an rlimit.
    if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &raised) } != 0 {
        return None;
    }
    ORIGINAL_DESCRIPTOR_LIMIT.store(before, std::sync::atomic::Ordering::SeqCst);
    Some((before, want))
}

/// The soft descriptor limit this process had before `raise_descriptor_limit`; 0 while it has not
/// raised it.
static ORIGINAL_DESCRIPTOR_LIMIT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/**
 * Has `cmd` start with the soft descriptor limit this process had before it raised its own: the
 * keeper's children (hosts, agents, terminals and commands) see the limit they would have had
 * without it. Nothing changes when the limit was never raised. The hard limit is left as it is.
 */
pub fn original_descriptor_limit(cmd: &mut Command) {
    let original = ORIGINAL_DESCRIPTOR_LIMIT.load(std::sync::atomic::Ordering::SeqCst);
    if original == 0 {
        return;
    }
    // SAFETY: getrlimit and setrlimit are plain syscalls, async-signal-safe, which is all
    // pre_exec requires; the closure allocates nothing.
    unsafe {
        cmd.pre_exec(move || {
            lower_soft_descriptor_limit_async_signal_safely(original);
            Ok(())
        });
    }
}

fn lower_soft_descriptor_limit_async_signal_safely(original: u64) {
    let mut lim = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) } == 0 && lim.rlim_cur > original {
        lim.rlim_cur = original;
        unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &lim) };
    }
}

/// Runs `f` with the creation mask set to `mask`, so a socket is born with its final permissions
/// instead of passing through a window where another user could connect before a chmod.
/// Only called while the keeper is still single-threaded.
pub fn with_umask<T>(mask: libc::mode_t, f: impl FnOnce() -> T) -> T {
    // SAFETY: umask cannot fail.
    let old = unsafe { libc::umask(mask) };
    let out = f();
    unsafe { libc::umask(old) };
    out
}

pub fn my_uid() -> u32 {
    // SAFETY: getuid cannot fail.
    unsafe { libc::getuid() as u32 }
}

/// Whether the process on the other end of `stream` runs as this user. Every keeper socket refuses
/// everyone else (lessons LK8). The error describes who it was, for the log.
pub fn peer_is_this_user(stream: &UnixStream) -> Result<(), String> {
    same_user(peer_uid(stream), my_uid())
}

fn same_user(peer: io::Result<u32>, me: u32) -> Result<(), String> {
    match peer {
        Ok(uid) if uid == me => Ok(()),
        other => Err(format!("{other:?}")),
    }
}

// ---- The host process (`host_proc`): how it is started, signalled and stopped.

/// How long a host gets after the polite request (`host_proc::STOP_GRACE`): the first shot of every stop is sent before the host goes on, so 3 s is enough.
pub const STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

/// On unix stdin is kept open until the end, so EOF does not race the signal into a second
/// `shutdown()` (`host_proc::stop_pid_gracefully`).
pub const CLOSE_STDIN_TO_STOP: bool = false;

/// Whether a `.bin/` sh script can be started as a program (it can: the kernel reads its `#!`).
pub const RUNS_SH_SCRIPTS: bool = true;

/**
 * A keeper an earlier build may have left on the window's data folder (`dev`: the dev one), its host holding the folder's
 * lock: asked to stop and waited for (`keeper::client::stop_and_wait`), so the window's own host finds the folder free.
 * What happened, for the window's log; None when no keeper answered. Only a Linux window asks (#1895 step 4 PR 7): a
 * keeper an earlier build started there under `CC_USE_KEEPER=1` can still be running.
 */
pub fn stop_earlier_keeper(dev: bool) -> Option<String> {
    use crate::keeper::client::{stop_and_wait, Stopped};
    let data = crate::keeper::data_dir_with(dev);
    let sock = crate::keeper::socket_path(&data);
    let wait = crate::host_proc::STOP_WAIT + crate::host_proc::STOP_GRACE + std::time::Duration::from_secs(5);
    let at = sock.display();
    match stop_and_wait(&sock, &data.join("keeper.lock"), wait) {
        Stopped::NoneAnswered => None,
        Stopped::Stopped => Some(format!("a keeper an earlier build started on {at} was asked to stop, and has")),
        Stopped::Refused(e) => Some(format!("a keeper an earlier build started on {at} did not take the stop: {e}")),
        Stopped::StillAnswering => Some(format!("a keeper an earlier build started on {at} is still running after {}s; starting the host anyway", wait.as_secs())),
    }
}

/// Only Windows' window attaches to a `centralu serve` host (#1223, `start_plan::Host::Serve`): elsewhere a window
/// runs its own host, or attaches to a keeper.
pub fn serve_launcher() -> Option<std::path::PathBuf> {
    None
}

/// A group of its own, led by the host (`host_proc::spawn_host`).
pub fn own_group(cmd: &mut Command) {
    cmd.process_group(0);
}

/// A no-op off Windows.
pub fn hide_console(cmd: &mut Command) {
    let _ = cmd;
}

/// The folder the host takes for the person's home (Node's `os.homedir()`): `HOME`.
pub fn home() -> Option<std::ffi::OsString> {
    std::env::var_os("HOME")
}

/// Whether a process exists and is not a zombie waiting for someone else to reap it: whether it
/// *runs*. Not whether its number is taken, which a zombie still does.
///
/// `kill(pid, 0)` alone succeeds on a zombie: a process that is someone else's child and died
/// before its parent reaped it would read as running under signal 0, and never be seen as exited.
///
/// The state is read before `kill` asks whether the pid exists, never after (#546). The other
/// order takes a zombie reaped between the two calls for a running process: `kill` finds the
/// zombie, then its state cannot be read, so it is not a zombie. Once a process has
/// ended, its state reads as a zombie or not at all, and a pid whose state is gone is gone for
/// `kill` too, so the answer cannot turn from "ended" back to "alive".
pub fn pid_alive(pid: u32) -> bool {
    let Some(target) = i32::try_from(pid).ok().filter(|&p| p > 0) else { return false };
    if super::this_unix::is_zombie(pid) {
        return false;
    }
    // SAFETY: signal 0 only checks.
    let rc = unsafe { libc::kill(target, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// A process's start time as host.lock's `started` records it (agent-host `instance-lock.ts` `processStartTime`, which the
/// npm launcher reads the same way): `ps -o lstart=` in the C locale, so the writer and a reader in another locale read
/// the same text. None when `ps` cannot say.
pub fn process_start_text(pid: u32) -> Option<String> {
    let out = start_time_from_ps_in_the_c_locale_the_host_records(pid).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !text.is_empty()).then_some(text)
}

fn start_time_from_ps_in_the_c_locale_the_host_records(pid: u32) -> Command {
    let mut ps = Command::new("ps");
    ps.args(["-o", "lstart=", "-p", &pid.to_string()]).env("LC_ALL", "C");
    ps
}

/// When a process was created, in epoch milliseconds: read on Windows only, whose host records no `started` (#1723).
pub fn process_created_ms(_pid: u32) -> Option<u64> {
    None
}

/// Whether the group a host led may still be signalled once the host itself has ended.
///
/// The number is safe while it is pinned: by a member still in the group, or by the leader's own
/// zombie. Once every member is gone it may be handed out again, and the new owner of that pid,
/// leading a group of its own, would get our TERM. The original leader has ended, so a live,
/// non-zombie process under that pid is someone else: the group is then left alone. (A group of
/// members only, with no process under the leader's pid, cannot be told from a free number
/// without asking each process, and is still signalled: that is the orphan sweep this is for.)
pub fn group_signal_after_exit_is_safe(pid: u32) -> bool {
    !pid_alive(pid)
}

/// SIGTERM to the single host process only — children (codex, etc.) are cleaned up by the
/// host itself via EOF (#57).
pub fn kill_pid(pid: u32) {
    let _ = signal_pid(pid, libc::SIGTERM);
}

/**
 * Sends `signal` to the one process `pid`. Refused (`InvalidInput`) for a number `kill(2)` reads as
 * something other than one process (`signal_target`). The one way the keeper signals a single
 * process (#840 item 13).
 */
pub fn signal_pid(pid: u32, signal: libc::c_int) -> io::Result<()> {
    let Some(target) = signal_target(pid) else { return Err(refused(pid)) };
    // SAFETY: a plain syscall to one positive pid.
    if unsafe { libc::kill(target, signal) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/**
 * Sends `signal` to the process group `pgid`, under `signal_pid`'s rule and never to the caller's own
 * group. The one way the keeper signals a group: a host's, a child's, a terminal session's.
 */
pub fn signal_group(pgid: u32, signal: libc::c_int) -> io::Result<()> {
    let Some(target) = signal_target(pgid) else { return Err(refused(pgid)) };
    // SAFETY: getpgrp takes no arguments.
    if target == unsafe { libc::getpgrp() } {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "refusing to signal the keeper's own process group"));
    }
    // SAFETY: a plain syscall; a negative pid is the group, and `signal_target` ruled out 0 and 1.
    if unsafe { libc::kill(-target, signal) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn refused(pid: u32) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, format!("refusing to signal pid {pid}: it names more than one process"))
}

/**
 * The pid or process group number a signal may be sent to, or None for the numbers that mean
 * something else to `kill(2)`: 0 (the caller's own group), 1 (as a group, `-1` is every process
 * the user may signal) and anything that does not fit a positive `pid_t` (it would turn negative).
 */
pub fn signal_target(pid: u32) -> Option<i32> {
    i32::try_from(pid).ok().filter(|&p| p > 1)
}

/**
 * SIGTERM to the process group `pid` leads (`spawn_host` made the group number the host's pid),
 * never to the caller's own group.
 *
 * `kill(2)` with the number negated, not `/bin/kill -TERM -<pid>` (#350). procps-ng 4.0.4's
 * `kill` (Ubuntu 24.04) reads a `-<pid>` that follows a signal option as more options and
 * signals the group named by **its first digit**: `-12345` becomes `kill(-1, SIGTERM)`, every
 * process the user may signal, and `-40000` becomes group 4. macOS's `kill` reads it as a group,
 * so only Linux shows it (docs/spikes/2026-10-linux-keeper.md).
 */
pub fn kill_group(pid: u32) {
    let _ = signal_group(pid, libc::SIGTERM);
}

/// SIGKILL to the process group `pid` leads, under `kill_group`'s rules: for a host that ignored
/// TERM and its grace (#840 item 1). Only while the host is still held unreaped, so its number is
/// still its group's.
pub fn kill_group_now(pid: u32) {
    let _ = signal_group(pid, libc::SIGKILL);
}

/// `N` bytes from the system's random source (`/dev/urandom`).
pub fn random_bytes<const N: usize>() -> io::Result<[u8; N]> {
    use std::io::Read;
    let mut bytes = [0u8; N];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes)
}

/// Asks the login shell where node is. It has to be interactive (-i) for .zshrc's nvm/mise
/// initialization to run.
///
/// Only the line carrying the marker is picked out, so it does not matter what else the shell
/// configuration prints.
pub fn probe_login_shell() -> Option<String> {
    let shell = std::env::var("SHELL").ok()?;
    probe_shell(&shell, PROBE_TIMEOUT)
}

/// How long the login shell gets to answer before the fixed paths are used (lessons PA2).
///
/// Longer than the host's 3 s (`PROBE_TIMEOUT_MS` in `agent-host/src/env-path.ts`) on purpose. Both
/// return as soon as the marked line arrives, so the bound only costs time with a shell that never
/// answers. What a miss costs differs: the host falls back to the fixed folders and at worst misses
/// an agent tool, but the keeper without the shell's answer seldom finds an nvm or mise Node in its
/// fixed paths, and then no host starts at all. A slow configuration (a framework plus a version
/// manager, on a cold disk) gets the extra time here, where it matters.
pub const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

const SHELL_CONFIGURATION_PROMPTS_FOR_NOTHING: [(&str, &str); 2] = [("TERM", "dumb"), ("CI", "1")];

/// `probe_login_shell` with the shell and the bound given, so a test can hand it a shell that hangs
/// or stops itself.
pub fn probe_shell(shell: &str, timeout: std::time::Duration) -> Option<String> {
    ask_shell(shell, "command -p echo \"__CC_NODE__:$(command -v node)\"", timeout, super::parse_probe_output)
}

/// Asks an interactive login shell to run `script` and returns the first line of its output that `pick` takes, within
/// `timeout`. The one way the keeper (and a test that wants the shell's own answer) runs the shell: run by hand, with
/// the caller's stdin and process group, it is stopped (SIGTTOU) and never returns (#1883).
pub fn ask_shell(shell: &str, script: &str, timeout: std::time::Duration, pick: impl Fn(&str) -> Option<String>) -> Option<String> {
    use std::io::BufReader;
    use std::path::Path;
    use std::process::Stdio;
    use std::thread;

    if !Path::new(shell).exists() {
        return None;
    }

    let mut cmd = Command::new(shell);
    cmd.args(["-ilc", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .envs(SHELL_CONFIGURATION_PROMPTS_FOR_NOTHING);
    // A session of its own, not only a group: its group is still its pid, which `kill_group`
    // below needs, and it has no controlling terminal. An interactive shell in a background group
    // of a terminal's session is stopped (SIGTTOU) when it sets up job control, so an app started
    // from a terminal (the npm launcher runs the AppImage attached to one) would wait out the 5 s
    // below and fall back to the fixed paths. Measured in WSL2 Ubuntu 24.04: state `T` in a group
    // of its own, the answer in 0.04 s in a session of its own (docs/spikes/2026-10-linux-keeper.md).
    new_session(&mut cmd);

    let mut child = cmd.spawn().ok()?;
    let pid = child.id();
    let stdout = child.stdout.take()?;
    let deadline = std::time::Instant::now() + timeout;

    // **Getting stuck here would fail the whole app's launch.** Shell configurations really do
    // sometimes wait forever (waiting on prompt input, for example), so this cuts it off on a
    // timer and kills the whole group.
    //
    // The answer is the marked line, not the end of the output (#840 item 12): something the
    // configuration started in the background (an agent, a version manager's daemon) inherits
    // stdout and keeps it open after the shell has exited, and waiting for the end would sit out the
    // whole bound and fall back to the fixed paths with the answer already read. A reader still
    // blocked on such a pipe ends when that process lets go of it.
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        use std::io::BufRead;
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut found = None;
    loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left) {
            Ok(line) => {
                found = pick(&line);
                if found.is_some() {
                    break;
                }
            }
            // The output ended: the shell said all it will
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                kill_group(pid);
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    // The shell exits right after the line it was asked for; one that does not is ended at the bound
    while matches!(child.try_wait(), Ok(None)) && std::time::Instant::now() < deadline {
        thread::sleep(std::time::Duration::from_millis(10));
    }
    if matches!(child.try_wait(), Ok(None)) {
        kill_group(pid);
        let _ = child.kill();
    }
    let _ = child.wait();
    found
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_lock_on_the_same_file_is_refused_until_the_first_is_dropped() {
        let path = std::env::temp_dir().join(format!("cc-keeper-lock-test-{}", std::process::id()));
        let a = File::create(&path).unwrap();
        let b = File::options().write(true).open(&path).unwrap();
        assert!(try_lock(&a).unwrap(), "the first taker gets it");
        assert!(!try_lock(&b).unwrap(), "a second open file description is refused");
        drop(a);
        assert!(try_lock(&b).unwrap(), "released when the holder goes away");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_peer_of_our_own_socket_is_us() {
        let (a, _b) = UnixStream::pair().unwrap();
        assert_eq!(peer_uid(&a).unwrap(), my_uid());
        assert_eq!(peer_is_this_user(&a), Ok(()));
    }

    /// LK8: a connection from another uid is refused, and so is one whose uid cannot be read.
    #[test]
    fn another_user_or_an_unknown_one_is_refused() {
        assert_eq!(same_user(Ok(501), 501), Ok(()));
        assert_eq!(same_user(Ok(0), 501), Err("Ok(0)".to_string()));
        assert!(same_user(Err(io::Error::other("no credentials")), 501).is_err());
    }

    /// SU7: a host the keeper did not start is watched by pid, and EPERM from `kill(pid, 0)` means
    /// alive. Pid 1 belongs to root: for anyone else, signal 0 to it is EPERM.
    #[test]
    fn a_process_we_may_not_signal_is_alive() {
        assert!(pid_alive(1), "pid 1 is always there");
        assert!(pid_alive(std::process::id()));
        let mut gone = Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
        let pid = gone.id();
        gone.wait().unwrap();
        assert!(!pid_alive(pid), "a reaped child is gone");
    }

    /// A shell of the test's own, as the probe would run it. Written by a `sh` child, never by this
    /// process: another test thread that forks while this one holds the file open for writing hands
    /// the descriptor on, and Linux then refuses to run the script (`ETXTBSY`, #503's `fake_node`).
    fn fake_shell(name: &str, body: &str) -> String {
        let dir = std::env::temp_dir().join(format!("cc-keeper-probe-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name).to_string_lossy().to_string();
        crate::host_proc::tests::write_script_through_a_child_so_no_forking_test_thread_holds_it_open(&format!("#!/bin/sh\n{body}\n"), &path);
        path
    }

    /// PA1: the node only the login shell knows is found, on any machine, CI included: the shell
    /// here answers whatever PATH the test runs with. What else a shell's configuration prints is
    /// ignored.
    #[test]
    fn the_node_the_login_shell_names_is_found_whatever_else_it_prints() {
        let node = fake_shell("node", "exit 0");
        let shell = fake_shell("knows-node", &format!("echo 'noise from a .zshrc'\necho \"__CC_NODE__:{node}\""));
        assert_eq!(probe_shell(&shell, PROBE_TIMEOUT), Some(node));
    }

    /// #840 item 12: the answer is the marked line, not the end of the output. A process the
    /// configuration left in the background holds stdout open after the shell has exited; waiting
    /// for the end would sit out the bound and fall back to the fixed paths with the answer already read.
    #[test]
    fn the_answer_does_not_wait_for_a_background_process_holding_the_output() {
        let node = fake_shell("node-bg", "exit 0");
        let shell = fake_shell("leaves-a-job", &format!("echo \"__CC_NODE__:{node}\"\nsleep 4 &"));
        let began = std::time::Instant::now();
        assert_eq!(probe_shell(&shell, std::time::Duration::from_secs(2)), Some(node));
        assert!(began.elapsed() < std::time::Duration::from_secs(1), "{:?}", began.elapsed());
    }

    /// PA2: a shell that never answers is cut off at the bound, and its group with it.
    #[test]
    fn a_shell_that_never_answers_is_cut_off_at_the_bound() {
        let shell = fake_shell("hangs", "exec sleep 30");
        let began = std::time::Instant::now();
        assert_eq!(probe_shell(&shell, std::time::Duration::from_millis(300)), None);
        assert!(began.elapsed() < std::time::Duration::from_secs(3), "{:?}", began.elapsed());
    }

    #[test]
    fn a_shell_configuration_is_told_it_has_a_dumb_terminal_under_ci_so_it_prompts_for_nothing() {
        let node = fake_shell("node-quiet", "exit 0");
        let shell = fake_shell("prompts", &format!("[ \"$TERM\" = dumb ] && [ \"$CI\" = 1 ] || exec sleep 30\necho \"__CC_NODE__:{node}\""));
        assert_eq!(probe_shell(&shell, std::time::Duration::from_secs(3)), Some(node));
    }

    #[test]
    fn the_keepers_own_process_group_is_never_signalled() {
        let own = unsafe { libc::getpgrp() } as u32;
        let refused = signal_group(own, 0).expect_err("signal 0 to the keeper's own group went through");
        assert_eq!(refused.kind(), io::ErrorKind::InvalidInput, "{refused}");
    }

    #[test]
    fn a_socket_bound_under_the_mask_is_born_private_with_no_window_before_a_chmod() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("cc-keeper-umask-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sock = dir.join("keeper.sock");
        let _ = std::fs::remove_file(&sock);
        let listener = with_umask(0o077, || std::os::unix::net::UnixListener::bind(&sock)).unwrap();
        let mode = std::fs::metadata(&sock).unwrap().permissions().mode() & 0o777;
        drop(listener);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(mode & 0o077, 0, "the socket was born {mode:o}");
    }

    #[test]
    fn the_start_time_is_asked_of_ps_in_the_c_locale_the_host_records_it_in() {
        let ps = start_time_from_ps_in_the_c_locale_the_host_records(4242);
        let envs: Vec<_> = ps.get_envs().collect();
        assert!(envs.contains(&(std::ffi::OsStr::new("LC_ALL"), Some(std::ffi::OsStr::new("C")))), "{envs:?}");
    }

    /// PA2: an interactive shell sets up job control, and in a background group of a terminal's
    /// session it is stopped by SIGTTOU (measured under the npm launcher, #458). In a session of
    /// its own its group is orphaned and the kernel discards the stop: the shell answers at once.
    /// The shell here stops itself the way job control would.
    #[test]
    fn a_shell_that_job_control_would_stop_still_answers() {
        let node = fake_shell("node-ttou", "exit 0");
        let shell = fake_shell("ttou", &format!("kill -TTOU $$\necho \"__CC_NODE__:{node}\""));
        assert_eq!(probe_shell(&shell, std::time::Duration::from_secs(3)), Some(node));
    }

    /// A process that ended but is not reaped yet is not alive. `kill(pid, 0)` succeeds on a
    /// zombie, so a process whose parent has not reaped it yet would read as running. Here the test
    /// itself is the parent that has not reaped.
    #[test]
    fn a_zombie_is_not_alive() {
        let mut child = Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
        let pid = child.id();
        // Ended, not reaped: wait for the zombie without collecting it.
        let end = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: info is a valid out-pointer; WNOWAIT leaves the child to be reaped below.
        let rc = unsafe { libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT) };
        assert_eq!(rc, 0, "waitid: {}", io::Error::last_os_error());
        assert!(std::time::Instant::now() < end);
        // SAFETY: signal 0 only checks; the zombie is still there to answer it.
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, 0, "the zombie is still there");
        let alive = pid_alive(pid);
        child.wait().unwrap();
        assert!(!alive, "a zombie counted as a running process");
    }

    /// ST8: what `new_session` starts leads a session of its own, so quitting the window (its
    /// session, its group, its terminal) sends it nothing. The keeper's start uses it
    /// (`keeper::client::spawn_detached`).
    #[test]
    fn a_new_session_is_led_by_the_child() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        new_session(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let pid = child.id() as libc::pid_t;
        // SAFETY: plain queries about a child we hold.
        let (sid, ours) = unsafe { (libc::getsid(pid), libc::getsid(0)) };
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(sid, pid, "the child leads its own session");
        assert_ne!(sid, ours);
    }

    /// A process that has ended is never alive again, also while it is being reaped (#546). Here
    /// a zombie is reaped while `pid_alive` asks about it, at a different moment each round. When
    /// `kill(pid, 0)` comes before the state, a zombie reaped between the two reads as running: 1103
    /// of 3000 rounds on macOS, and on Linux the member of a reaped host's group reads as gone,
    /// then as running, in `host_proc`'s test.
    #[test]
    fn a_zombie_reaped_while_it_is_checked_is_not_alive() {
        use std::sync::{Arc, Barrier};
        use std::time::{Duration, Instant};
        let rounds = 300;
        let mut alive_after_exit = 0;
        for round in 0..rounds {
            let mut child = Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
            let pid = child.id();
            // SAFETY: info is a valid out-pointer; WNOWAIT leaves the zombie for the reaper below.
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            let rc = unsafe { libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT) };
            assert_eq!(rc, 0, "waitid: {}", io::Error::last_os_error());
            let start = Arc::new(Barrier::new(2));
            let reaper = {
                let start = start.clone();
                // Spread the reaping over the checks below: 0 to 49 µs after they begin.
                let delay = Duration::from_micros(round % 50);
                std::thread::spawn(move || {
                    start.wait();
                    let from = Instant::now();
                    while from.elapsed() < delay {}
                    child.wait().unwrap();
                })
            };
            start.wait();
            if (0..40).any(|_| pid_alive(pid)) {
                alive_after_exit += 1;
            }
            reaper.join().unwrap();
        }
        assert_eq!(alive_after_exit, 0, "an ended process read as alive in {alive_after_exit} of {rounds} rounds");
    }
}
