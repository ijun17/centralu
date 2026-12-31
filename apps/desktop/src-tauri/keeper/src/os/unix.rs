use std::fs::File;
use std::io;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::Command;

use super::ShellAnswer;
use crate::host_proc::appimage;

pub use super::this_unix::{code_signature_display, exe_of_pid, on_system_stop, peer_pid, peer_uid, process_started, RELAUNCH_WITHOUT_KEEPER, SHEDS_APPIMAGE_ENV};

pub fn set_cloexec(fd: std::os::fd::RawFd) -> io::Result<()> {
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags == -1 || libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

pub fn try_lock(file: &File) -> io::Result<bool> {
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

pub fn new_session(cmd: &mut Command) {
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

static ONE_UMASK_CHANGE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn with_umask<T>(mask: libc::mode_t, f: impl FnOnce() -> T) -> T {
    let _one_at_a_time = ONE_UMASK_CHANGE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let old = unsafe { libc::umask(mask) };
    let out = f();
    unsafe { libc::umask(old) };
    out
}

pub fn my_uid() -> u32 {
    unsafe { libc::getuid() as u32 }
}

pub fn peer_is_this_user(stream: &UnixStream) -> Result<(), String> {
    same_user(peer_uid(stream), my_uid())
}

fn same_user(peer: io::Result<u32>, me: u32) -> Result<(), String> {
    match peer {
        Ok(uid) if uid == me => Ok(()),
        other => Err(format!("{other:?}")),
    }
}

pub const STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

pub const GROUP_KILL_GRACE: std::time::Duration = std::time::Duration::from_secs(1);

pub const CLOSE_STDIN_TO_STOP: bool = false;

pub const RUNS_SH_SCRIPTS: bool = true;

pub const SOCKET_PATH_MAX_BYTES: usize = std::mem::size_of::<libc::sockaddr_un>() - std::mem::offset_of!(libc::sockaddr_un, sun_path) - 1;

pub fn stop_earlier_keeper(dev: bool) -> Option<String> {
    use crate::keeper::client::{stop_and_wait, Stopped};
    let data = crate::keeper::data_dir_with(dev);
    let sock = crate::keeper::socket_path(&data);
    let wait = crate::host_proc::STOP_WAIT + crate::host_proc::HOST_STOP_AFTER_ASKING + std::time::Duration::from_secs(5);
    let at = sock.display();
    match stop_and_wait(&sock, &data.join("keeper.lock"), wait) {
        Stopped::NoneAnswered => None,
        Stopped::Stopped => Some(format!("a keeper an earlier build started on {at} was asked to stop, and has")),
        Stopped::Refused(e) => Some(format!("a keeper an earlier build started on {at} did not take the stop: {e}")),
        Stopped::StillAnswering => Some(format!("a keeper an earlier build started on {at} is still running after {}s; starting the host anyway", wait.as_secs())),
    }
}

pub fn log_window(data: &std::path::Path, msg: &str) {
    eprintln!("[window] {msg}");
    crate::keeper::log_line(data, "window", msg);
}

pub fn serve_launcher() -> Option<std::path::PathBuf> {
    None
}

pub fn own_group(cmd: &mut Command) {
    cmd.process_group(0);
}

pub fn hide_console(cmd: &mut Command) {
    let _ = cmd;
}

pub fn home() -> Option<std::ffi::OsString> {
    std::env::var_os("HOME")
}

pub fn shell_shortens(_name: &std::ffi::OsStr) -> bool {
    false
}

pub fn pid_alive(pid: u32) -> bool {
    let Some(target) = i32::try_from(pid).ok().filter(|&p| p > 0) else { return false };
    if super::this_unix::is_zombie(pid) {
        return false;
    }
    let rc = unsafe { libc::kill(target, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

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

pub fn process_created_ms(_pid: u32) -> Option<u64> {
    None
}

pub fn group_signal_after_exit_is_safe(pid: u32) -> bool {
    !pid_alive(pid)
}

pub fn kill_pid(pid: u32) {
    let _ = signal_pid(pid, libc::SIGTERM);
}

pub fn signal_pid(pid: u32, signal: libc::c_int) -> io::Result<()> {
    let Some(target) = signal_target(pid) else { return Err(refused(pid)) };
    if unsafe { libc::kill(target, signal) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn signal_group(pgid: u32, signal: libc::c_int) -> io::Result<()> {
    let Some(target) = signal_target(pgid) else { return Err(refused(pgid)) };
    if target == unsafe { libc::getpgrp() } {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "refusing to signal the keeper's own process group"));
    }
    if unsafe { libc::kill(-target, signal) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn refused(pid: u32) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, format!("refusing to signal pid {pid}: it names more than one process"))
}

pub fn signal_target(pid: u32) -> Option<i32> {
    i32::try_from(pid).ok().filter(|&p| p > 1)
}

pub fn kill_group(pid: u32) {
    let _ = signal_group(pid, libc::SIGTERM);
}

pub fn kill_group_now(pid: u32) {
    let _ = signal_group(pid, libc::SIGKILL);
}

pub fn group_left(pgid: u32) -> bool {
    let Some(target) = signal_target(pgid) else { return false };
    target != unsafe { libc::getpgrp() } && unsafe { libc::kill(-target, 0) } == 0
}

pub fn create_private(path: &Path) -> io::Result<File> {
    let file = File::options().create_new(true).write(true).mode(0o600).open(path)?;
    file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    Ok(file)
}

pub fn inode_of(path: &Path) -> io::Result<u64> {
    path.metadata().map(|m| m.ino())
}

pub fn random_bytes<const N: usize>() -> io::Result<[u8; N]> {
    use std::io::Read;
    let mut bytes = [0u8; N];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes)
}

pub fn probe_login_shell() -> ShellAnswer {
    std::env::var("SHELL").map(|shell| probe_shell(&shell, PROBE_TIMEOUT)).unwrap_or_default()
}

pub const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

const SHELL_CONFIGURATION_PROMPTS_FOR_NOTHING: [(&str, &str); 2] = [("TERM", "dumb"), ("CI", "1")];

const NODE_THEN_PATH_SO_A_PATH_THAT_IS_NOT_TEXT_COSTS_NO_NODE: &str =
    "command -p echo; command -p echo \"__CC_NODE__:$(command -v node)\"; command -p echo \"__CC_PATH__:$PATH\"";

pub fn probe_shell(shell: &str, timeout: std::time::Duration) -> ShellAnswer {
    let mut answer = ShellAnswer::default();
    ask_shell(shell, NODE_THEN_PATH_SO_A_PATH_THAT_IS_NOT_TEXT_COSTS_NO_NODE, timeout, |line| answer.read_line(line));
    answer
}

pub fn ask_shell(shell: &str, script: &str, timeout: std::time::Duration, mut has_all: impl FnMut(&str) -> bool) {
    use std::io::BufReader;
    use std::path::Path;
    use std::process::Stdio;
    use std::thread;

    if !Path::new(shell).exists() {
        return;
    }

    let mut cmd = Command::new(shell);
    cmd.args(["-ilc", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .envs(SHELL_CONFIGURATION_PROMPTS_FOR_NOTHING);
    appimage::without_appimage_env(&mut cmd, &appimage::inherited_env());
    new_session(&mut cmd);

    let Ok(mut child) = cmd.spawn() else { return };
    let pid = child.id();
    let Some(stdout) = child.stdout.take() else { return };
    let deadline = std::time::Instant::now() + timeout;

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
    loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left) {
            Ok(line) => {
                if has_all(&line) {
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                kill_group(pid);
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
        }
    }
    while matches!(child.try_wait(), Ok(None)) && std::time::Instant::now() < deadline {
        thread::sleep(std::time::Duration::from_millis(10));
    }
    if matches!(child.try_wait(), Ok(None)) {
        kill_group(pid);
        let _ = child.kill();
    }
    let _ = child.wait();
}

pub fn utc_now() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let seconds = now.as_secs() as libc::time_t;
    let mut at: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::gmtime_r(&seconds, &mut at) };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", at.tm_year + 1900, at.tm_mon + 1, at.tm_mday, at.tm_hour, at.tm_min, at.tm_sec, now.subsec_millis())
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::os::test_support::temp_dir;
    use std::path::Path;
    use std::os::unix::io::IntoRawFd;

    fn a_process_that_locks_the_file_itself_so_no_other_child_of_this_one_holds_a_copy(path: &Path) -> std::process::Child {
        let path = path.to_path_buf();
        let mut holder = Command::new("sleep");
        holder.arg("60");
        unsafe {
            holder.pre_exec(move || {
                let own = File::options().write(true).open(&path)?;
                if !try_lock(&own)? {
                    return Err(io::ErrorKind::WouldBlock.into());
                }
                if libc::fcntl(own.into_raw_fd(), libc::F_SETFD, 0) == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        holder.spawn().expect("the first taker gets it")
    }

    #[test]
    fn a_second_lock_on_the_same_file_is_refused_until_the_process_with_the_first_is_gone() {
        let dir = temp_dir("lock");
        let path = dir.join("keeper.lock");
        let second = File::create(&path).unwrap();
        let mut holder = a_process_that_locks_the_file_itself_so_no_other_child_of_this_one_holds_a_copy(&path);
        let while_held = try_lock(&second).unwrap();
        holder.kill().unwrap();
        holder.wait().unwrap();
        assert!(!while_held, "a second open file description is refused");
        assert!(try_lock(&second).unwrap(), "released when the holder goes away");
    }

    #[test]
    fn the_peer_of_our_own_socket_is_us() {
        let (a, _b) = UnixStream::pair().unwrap();
        assert_eq!(peer_uid(&a).unwrap(), my_uid());
        assert_eq!(peer_is_this_user(&a), Ok(()));
    }

    #[test]
    fn another_user_or_an_unknown_one_is_refused() {
        assert_eq!(same_user(Ok(501), 501), Ok(()));
        assert_eq!(same_user(Ok(0), 501), Err("Ok(0)".to_string()));
        assert!(same_user(Err(io::Error::other("no credentials")), 501).is_err());
    }

    #[test]
    fn a_process_we_may_not_signal_is_alive() {
        assert!(pid_alive(1), "pid 1 is always there");
        assert!(pid_alive(std::process::id()));
        let mut gone = Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
        let pid = gone.id();
        gone.wait().unwrap();
        assert!(!pid_alive(pid), "a reaped child is gone");
    }

    fn fake_shell(dir: &Path, name: &str, body: &str) -> String {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let path = path.to_string_lossy().to_string();
        crate::host_proc::tests::write_script_through_a_child_so_no_forking_test_thread_holds_it_open(&format!("#!/bin/sh\n{body}\n"), &path);
        path
    }

    fn answer(node: Option<String>, path: Option<&str>) -> ShellAnswer {
        ShellAnswer { node, path: path.map(str::to_string) }
    }

    #[test]
    fn a_real_shell_answers_both_questions_in_one_run_with_the_path_its_configuration_made() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "bin-node/node", "exit 0");
        let bin = std::path::Path::new(&node).parent().unwrap().display().to_string();
        let shell = fake_shell(&dir, "adds-a-folder", &format!("PATH=\"$PATH:{bin}\"\nshift\neval \"$1\""));
        let got = probe_shell(&shell, PROBE_TIMEOUT);
        assert!(got.node.is_some(), "{got:?}");
        assert_eq!(got.path, Some(format!("{}:{bin}", std::env::var("PATH").unwrap())));
    }

    #[test]
    fn text_a_configuration_leaves_without_a_line_end_hides_no_answer() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "bin-after-text/node", "exit 0");
        let bin = std::path::Path::new(&node).parent().unwrap().display().to_string();
        let shell = fake_shell(&dir, "leaves-a-line-open", &format!("printf 'hi'\nPATH=\"{bin}:$PATH\"\nshift\neval \"$1\""));
        let path = format!("{bin}:{}", std::env::var("PATH").unwrap());
        assert_eq!(probe_shell(&shell, PROBE_TIMEOUT), answer(Some(node), Some(&path)));
    }

    #[test]
    fn a_path_that_is_not_text_is_left_to_the_host_and_costs_no_node() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "node-beside-bytes", "exit 0");
        let shell = fake_shell(&dir, "bytes", &format!("echo \"__CC_NODE__:{node}\"\nprintf '__CC_PATH__:/a\\377\\n'"));
        assert_eq!(probe_shell(&shell, PROBE_TIMEOUT), answer(Some(node), None));
    }

    #[test]
    fn a_line_in_the_log_says_when_it_was_written_as_the_hosts_log_does() {
        let at = utc_now();
        let shape: String = at.chars().map(|c| if c.is_ascii_digit() { '0' } else { c }).collect();
        assert_eq!(shape, "0000-00-00T00:00:00.000Z", "{at}");
        assert!(at.as_str() > "2025", "{at}");
    }

    #[test]
    fn the_node_the_login_shell_names_is_found_whatever_else_it_prints() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "node", "exit 0");
        let shell = fake_shell(&dir, "knows-node", &format!("echo 'noise from a .zshrc'\necho \"__CC_NODE__:{node}\"\necho '__CC_PATH__:/a:/b c'\necho 'more noise'"));
        assert_eq!(probe_shell(&shell, PROBE_TIMEOUT), answer(Some(node), Some("/a:/b c")));
    }

    #[test]
    fn the_answer_does_not_wait_for_a_background_process_holding_the_output() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "node-bg", "exit 0");
        let shell = fake_shell(&dir, "leaves-a-job", &format!("echo \"__CC_NODE__:{node}\"\necho '__CC_PATH__:/a'\nsleep 4 &"));
        let began = std::time::Instant::now();
        assert_eq!(probe_shell(&shell, std::time::Duration::from_secs(2)), answer(Some(node), Some("/a")));
        assert!(began.elapsed() < std::time::Duration::from_secs(1), "{:?}", began.elapsed());
    }

    #[test]
    fn a_shell_that_never_answers_is_cut_off_at_the_bound() {
        let dir = temp_dir("probe");
        let shell = fake_shell(&dir, "hangs", "exec sleep 30");
        let began = std::time::Instant::now();
        assert_eq!(probe_shell(&shell, std::time::Duration::from_millis(300)), ShellAnswer::default());
        assert!(began.elapsed() < std::time::Duration::from_secs(3), "{:?}", began.elapsed());
    }

    #[test]
    fn a_shell_configuration_is_told_it_has_a_dumb_terminal_under_ci_so_it_prompts_for_nothing() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "node-quiet", "exit 0");
        let shell = fake_shell(&dir, "prompts", &format!("[ \"$TERM\" = dumb ] && [ \"$CI\" = 1 ] || exec sleep 30\necho \"__CC_NODE__:{node}\""));
        assert_eq!(probe_shell(&shell, std::time::Duration::from_secs(3)), answer(Some(node), None));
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
        let dir = temp_dir("umask");
        let sock = dir.join("keeper.sock");
        let listener = with_umask(0o077, || std::os::unix::net::UnixListener::bind(&sock)).unwrap();
        let mode = std::fs::metadata(&sock).unwrap().permissions().mode() & 0o777;
        drop(listener);
        assert_eq!(mode & 0o077, 0, "the socket was born {mode:o}");
    }

    #[test]
    fn the_start_time_is_asked_of_ps_in_the_c_locale_the_host_records_it_in() {
        let ps = start_time_from_ps_in_the_c_locale_the_host_records(4242);
        let envs: Vec<_> = ps.get_envs().collect();
        assert!(envs.contains(&(std::ffi::OsStr::new("LC_ALL"), Some(std::ffi::OsStr::new("C")))), "{envs:?}");
    }

    #[test]
    fn a_shell_that_job_control_would_stop_still_answers() {
        let dir = temp_dir("probe");
        let node = fake_shell(&dir, "node-ttou", "exit 0");
        let shell = fake_shell(&dir, "ttou", &format!("kill -TTOU $$\necho \"__CC_NODE__:{node}\""));
        assert_eq!(probe_shell(&shell, std::time::Duration::from_secs(3)), answer(Some(node), None));
    }

    #[test]
    fn a_zombie_is_not_alive() {
        let mut child = Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
        let pid = child.id();
        let end = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let rc = unsafe { libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT) };
        assert_eq!(rc, 0, "waitid: {}", io::Error::last_os_error());
        assert!(std::time::Instant::now() < end);
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, 0, "the zombie is still there");
        let alive = pid_alive(pid);
        child.wait().unwrap();
        assert!(!alive, "a zombie counted as a running process");
    }

    #[test]
    fn a_new_session_is_led_by_the_child() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        new_session(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let pid = child.id() as libc::pid_t;
        let (sid, ours) = unsafe { (libc::getsid(pid), libc::getsid(0)) };
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(sid, pid, "the child leads its own session");
        assert_ne!(sid, ours);
    }

    #[test]
    fn a_zombie_reaped_while_it_is_checked_is_not_alive() {
        use std::sync::{Arc, Barrier};
        use std::time::{Duration, Instant};
        let rounds = 300;
        let mut alive_after_exit = 0;
        for round in 0..rounds {
            let mut child = Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
            let pid = child.id();
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            let rc = unsafe { libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOWAIT) };
            assert_eq!(rc, 0, "waitid: {}", io::Error::last_os_error());
            let start = Arc::new(Barrier::new(2));
            let reaper = {
                let start = start.clone();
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
