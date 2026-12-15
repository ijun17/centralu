//! The app's side of the control socket: find or launch the keeper, ask it things, and stay
//! attached to it.

use std::fs::OpenOptions;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::os;

/// The longest line either side accepts. A view is a few hundred bytes; this only bounds a peer
/// that never sends a newline.
pub const MAX_LINE: u64 = 256 * 1024;

/// Reads one line, refusing one longer than `MAX_LINE`.
pub fn read_line<R: BufRead>(reader: &mut R) -> io::Result<Option<String>> {
    let mut buf = String::new();
    let n = io::Read::take(&mut *reader, MAX_LINE).read_line(&mut buf)?;
    if n == 0 {
        return Ok(None);
    }
    if !buf.ends_with('\n') && n as u64 >= MAX_LINE {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "line too long"));
    }
    Ok(Some(buf))
}

/// One newline-delimited JSON line, as both sides of both sockets write them.
pub fn json_line(v: &impl serde::Serialize) -> Vec<u8> {
    let mut line = serde_json::to_vec(v).unwrap_or_default();
    line.push(b'\n');
    line
}

/// One request, one answer, then the connection closes.
pub fn request(sock: &Path, req: &Value, timeout: Duration) -> Result<Value, String> {
    let mut stream = UnixStream::connect(sock).map_err(|e| format!("cannot reach the keeper at {}: {e}", sock.display()))?;
    stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.write_all(&json_line(req)).map_err(|e| format!("the keeper did not take the request: {e}"))?;
    let mut reader = BufReader::new(stream);
    let answer = read_line(&mut reader)
        .map_err(|e| format!("the keeper did not answer: {e}"))?
        .ok_or("the keeper closed the connection without answering")?;
    let v: Value = serde_json::from_str(&answer).map_err(|e| format!("the keeper's answer is not JSON: {e}"))?;
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(v)
    } else {
        Err(v.get("error").and_then(Value::as_str).unwrap_or("the keeper refused").to_string())
    }
}

/// Whether a keeper answers on this socket.
pub fn alive(sock: &Path) -> bool {
    request(sock, &json!({ "op": "status" }), Duration::from_secs(2)).is_ok()
}

// The window's requests, one function per op it sends (`server::handle` answers them), each with its
// own bound.

/// `system_ending` (#1970): tells the host, through the keeper, that the system is ending (`cancelled`: that it is not after all)
pub fn system_ending(sock: &Path, cancelled: bool) -> Result<(), String> {
    request(sock, &json!({ "op": "system_ending", "cancelled": cancelled }), Duration::from_secs(3)).map(|_| ())
}

/// `restart`: starts the host again (the failure screen's Retry). Whether the keeper started one.
pub fn restart_host(sock: &Path) -> Result<bool, String> {
    let v = request(sock, &json!({ "op": "restart" }), Duration::from_secs(5))?;
    Ok(v.get("started").and_then(Value::as_bool).unwrap_or(false))
}

/// `settings`: whether background mode is on.
pub fn background(sock: &Path) -> Result<bool, String> {
    let v = request(sock, &json!({ "op": "settings" }), Duration::from_secs(5))?;
    Ok(v.get("background").and_then(Value::as_bool).unwrap_or(false))
}

/// `set_background`: turns background mode on or off. What it is now.
pub fn set_background(sock: &Path, on: bool) -> Result<bool, String> {
    let v = request(sock, &json!({ "op": "set_background", "on": on }), Duration::from_secs(5))?;
    Ok(v.get("background").and_then(Value::as_bool).unwrap_or(on))
}

/// `stop`: the keeper stops the host, everything it holds and itself, whatever background mode says.
pub fn stop(sock: &Path) -> Result<(), String> {
    request(sock, &json!({ "op": "stop" }), Duration::from_secs(5)).map(|_| ())
}

/// `stop` with `forUpdate` (#1895 step 3): the keeper stops the host for an update and exits. It answers once the host is gone,
/// which takes up to `host_proc::STOP_FOR_UPDATE_WAIT`; this waits that and a margin.
pub fn stop_for_update(sock: &Path) -> Result<(), String> {
    request(sock, &json!({ "op": "stop", "forUpdate": true }), crate::host_proc::STOP_FOR_UPDATE_WAIT + Duration::from_secs(10)).map(|_| ())
}

/// What `stop_and_wait` found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stopped {
    /// No keeper answered: nothing to stop.
    NoneAnswered,
    /// It took the stop and no longer answers.
    Stopped,
    /// It did not take the stop (the error it gave, or why it could not be asked).
    Refused(String),
    /// It took the stop and was still running after the wait.
    StillAnswering,
}

/// Asks a keeper answering on `sock` to stop (`stop`, which any process of this user may ask for: its host ends what it
/// runs as a quit does), and waits up to `limit` for the keeper to be gone: its `lock` (`keeper.lock`) free. Not its
/// socket, which it removes first, before its host has stopped (`Keeper::shutdown`); the lock goes with
/// the keeper's process, which exits only once its host has.
pub fn stop_and_wait(sock: &Path, lock: &Path, limit: Duration) -> Stopped {
    if !alive(sock) {
        return Stopped::NoneAnswered;
    }
    if let Err(e) = stop(sock) {
        return Stopped::Refused(e);
    }
    // Free when the file is gone or its flock can be taken; taken only to look, and let go at once (the File drops)
    let free = || match std::fs::File::open(lock) {
        Err(_) => true,
        Ok(f) => os::try_lock(&f).unwrap_or(false),
    };
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        if free() {
            return Stopped::Stopped;
        }
        thread::sleep(Duration::from_millis(250));
    }
    Stopped::StillAnswering
}

/// A live attach connection. Its being open is what tells the keeper a window is attached;
/// closing it (or this process ending, however it ends) is the detach.
pub struct Attached {
    stream: UnixStream,
}

impl Attached {
    pub fn close(&self) {
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

/**
 * Attaches: sends `attach` with this app's build, returns the keeper's first answer, and then
 * hands every pushed line to `on_event` on a reader thread until the connection ends, when
 * `on_close` runs.
 */
pub fn attach(
    sock: &Path,
    build: Option<&super::source::BuildSource>,
    on_event: impl Fn(Value) + Send + 'static,
    on_close: impl FnOnce() + Send + 'static,
) -> Result<(Value, Attached), String> {
    let mut stream = UnixStream::connect(sock).map_err(|e| format!("cannot reach the keeper at {}: {e}", sock.display()))?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
    let line = json_line(&json!({
        "op": "attach",
        "protocol": super::KEEPER_PROTOCOL,
        "build": build,
    }));
    stream.write_all(&line).map_err(|e| format!("the keeper did not take the attach: {e}"))?;
    let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let first = read_line(&mut reader)
        .map_err(|e| format!("the keeper did not answer the attach: {e}"))?
        .ok_or("the keeper closed the connection without answering")?;
    let first: Value = serde_json::from_str(&first).map_err(|e| format!("the keeper's answer is not JSON: {e}"))?;
    if first.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(first.get("error").and_then(Value::as_str).unwrap_or("the keeper refused the attach").to_string());
    }
    // From here on the connection only carries pushed events, and may be quiet for days.
    pushes_may_be_quiet_for_days_so_reads_wait_unbounded(&stream).map_err(|e| e.to_string())?;
    thread::spawn(move || {
        while let Ok(Some(line)) = read_line(&mut reader) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                on_event(v);
            }
        }
        on_close();
    });
    Ok((first, Attached { stream }))
}

pub(super) fn pushes_may_be_quiet_for_days_so_reads_wait_unbounded(stream: &UnixStream) -> io::Result<()> {
    stream.set_read_timeout(None)
}

/**
 * Launches a keeper detached from this process: its own session, stdin from `/dev/null`, stdout
 * and stderr appended to `log`. The child is reaped on a thread so a keeper that exits at once
 * (another one already holds the folder) does not linger as a zombie while the app runs.
 */
pub fn launch_detached(exe: &Path, args: &[String], env: &[(String, String)], log: &Path) -> io::Result<()> {
    let mut child = spawn_detached(exe, args, env, log)?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// `launch_detached` without the reaping thread: the caller waits on the child itself. The shell
/// does, to tell a keeper that exited at once from one that is still starting.
pub fn spawn_detached(exe: &Path, args: &[String], env: &[(String, String)], log: &Path) -> io::Result<std::process::Child> {
    // User-only, like everything else the keeper writes: the host's stderr lands here too.
    let out = OpenOptions::new().create(true).append(true).mode(0o600).open(log)?;
    let err = out.try_clone()?;
    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null()).stdout(out).stderr(err);
    for (k, v) in env {
        cmd.env(k, v);
    }
    os::new_session(&mut cmd);
    cmd.spawn()
}

/// Waits up to `timeout` for a keeper just launched to answer on `sock`. A keeper that is still
/// stopping holds its lock until it exits; the new one waits for that lock, so this waits too.
pub fn wait_alive(sock: &Path, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if alive(sock) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err(format!("the keeper did not answer within {}s (see keeper.log in the data folder)", timeout.as_secs()))
}

/// The `.app` the given executable lives in, or the executable itself off macOS.
pub fn bundle_of(exe: &Path) -> PathBuf {
    exe.ancestors()
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .map(Path::to_path_buf)
        .unwrap_or_else(|| exe.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_app_bundle_around_the_executable() {
        assert_eq!(
            bundle_of(Path::new("/Applications/Centralu.app/Contents/MacOS/centralu")),
            PathBuf::from("/Applications/Centralu.app")
        );
        assert_eq!(bundle_of(Path::new("/usr/bin/centralu")), PathBuf::from("/usr/bin/centralu"));
    }

    /// A keeper that takes one request, answers `answer`, and hands back what it was asked.
    fn one_answer(name: &str, answer: &'static str) -> (PathBuf, thread::JoinHandle<Value>) {
        use std::os::unix::net::UnixListener;
        let sock = std::env::temp_dir().join(format!("cc-client-{}-{name}.sock", std::process::id()));
        let _ = std::fs::remove_file(&sock);
        let listener = UnixListener::bind(&sock).unwrap();
        let asked = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let line = read_line(&mut BufReader::new(stream.try_clone().unwrap())).unwrap().unwrap();
            stream.write_all(format!("{answer}\n").as_bytes()).unwrap();
            serde_json::from_str(&line).unwrap()
        });
        (sock, asked)
    }

    /// The keeper matches the op by name (`server::handle`), and keepers of every build read these
    /// requests, so each function must send exactly the request below.
    #[test]
    fn each_request_sends_its_op_and_reads_its_answer() {
        let check = |name: &str, answer: &'static str, call: &dyn Fn(&Path) -> String, sent: Value, got: &str| {
            let (sock, asked) = one_answer(name, answer);
            assert_eq!(call(&sock), got, "{name}");
            assert_eq!(asked.join().unwrap(), sent, "{name}");
            let _ = std::fs::remove_file(&sock);
        };
        check("restart", r#"{"ok":true,"started":true}"#, &|s| format!("{:?}", restart_host(s)), json!({ "op": "restart" }), "Ok(true)");
        check("settings", r#"{"ok":true}"#, &|s| format!("{:?}", background(s)), json!({ "op": "settings" }), "Ok(false)");
        check(
            "set-background",
            r#"{"ok":true,"background":true}"#,
            &|s| format!("{:?}", set_background(s, true)),
            json!({ "op": "set_background", "on": true }),
            "Ok(true)",
        );
        check("stop", r#"{"ok":true}"#, &|s| format!("{:?}", stop(s)), json!({ "op": "stop" }), "Ok(())");
        check("stop-for-update", r#"{"ok":true}"#, &|s| format!("{:?}", stop_for_update(s)), json!({ "op": "stop", "forUpdate": true }), "Ok(())");
        check("system-ending", r#"{"ok":true}"#, &|s| format!("{:?}", system_ending(s, false)), json!({ "op": "system_ending", "cancelled": false }), "Ok(())");
        check("refused", r#"{"ok":false,"error":"no"}"#, &|s| format!("{:?}", stop(s)), json!({ "op": "stop" }), r#"Err("no")"#);
    }

    #[test]
    fn a_line_without_an_end_is_refused_past_the_cap() {
        let long = "x".repeat(MAX_LINE as usize + 10);
        let mut r = BufReader::new(long.as_bytes());
        assert!(read_line(&mut r).is_err());
        let mut ok = BufReader::new(&b"{\"ok\":true}\n"[..]);
        assert_eq!(read_line(&mut ok).unwrap().as_deref(), Some("{\"ok\":true}\n"));
    }

    use std::os::unix::net::UnixListener;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    /// #1895 step 4 PR 7: what a Linux window does to a keeper an earlier build left on its data folder. Like a real
    /// keeper (`Keeper::shutdown`), this one removes its socket first and holds its lock while its host still stops.
    #[test]
    fn a_keeper_answering_is_asked_to_stop_and_waited_for_until_it_is_gone() {
        let dir = std::env::temp_dir().join(format!("cc-stop-and-wait-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (sock, lock) = (dir.join("keeper.sock"), dir.join("keeper.lock"));
        assert_eq!(stop_and_wait(&sock, &lock, Duration::from_secs(5)), Stopped::NoneAnswered);

        let held = std::fs::File::create(&lock).unwrap();
        assert!(os::try_lock(&held).unwrap());
        let listener = UnixListener::bind(&sock).unwrap();
        let gone = Arc::new(AtomicBool::new(false));
        let keeper = {
            let (sock, gone) = (sock.clone(), gone.clone());
            thread::spawn(move || {
                for conn in listener.incoming() {
                    let mut conn = conn.unwrap();
                    let mut line = String::new();
                    BufReader::new(conn.try_clone().unwrap()).read_line(&mut line).unwrap();
                    conn.write_all(b"{\"ok\":true}\n").unwrap();
                    if line.contains("\"stop\"") {
                        let _ = std::fs::remove_file(&sock);
                        // Its host takes a while to end its turns; the keeper exits, and its lock goes, after that
                        thread::sleep(Duration::from_millis(1500));
                        gone.store(true, Ordering::SeqCst);
                        drop(held);
                        return;
                    }
                }
            })
        };
        assert_eq!(stop_and_wait(&sock, &lock, Duration::from_secs(10)), Stopped::Stopped);
        assert!(gone.load(Ordering::SeqCst), "it waited for the keeper's lock, not its socket");
        keeper.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_log_a_detached_keeper_writes_with_its_hosts_stderr_is_readable_by_this_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::keeper::test_support::temp_dir("launch-log");
        let log = dir.0.join("keeper.log");
        let mut child = spawn_detached(Path::new("/bin/sh"), &["-c".into(), "exit 0".into()], &[], &log).unwrap();
        child.wait().unwrap();
        assert_eq!(std::fs::metadata(&log).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
