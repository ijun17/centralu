use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::os;

pub const MAX_LINE: u64 = 256 * 1024;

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

pub fn json_line(v: &impl serde::Serialize) -> Vec<u8> {
    let mut line = serde_json::to_vec(v).unwrap_or_default();
    line.push(b'\n');
    line
}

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

pub fn alive(sock: &Path) -> bool {
    request(sock, &json!({ "op": "status" }), Duration::from_secs(2)).is_ok()
}

pub fn system_ending(sock: &Path, cancelled: bool) -> Result<(), String> {
    request(sock, &json!({ "op": "system_ending", "cancelled": cancelled }), Duration::from_secs(3)).map(|_| ())
}

pub fn restart_host(sock: &Path) -> Result<bool, String> {
    let v = request(sock, &json!({ "op": "restart" }), Duration::from_secs(5))?;
    Ok(v.get("started").and_then(Value::as_bool).unwrap_or(false))
}

pub fn background(sock: &Path) -> Result<bool, String> {
    let v = request(sock, &json!({ "op": "settings" }), Duration::from_secs(5))?;
    Ok(v.get("background").and_then(Value::as_bool).unwrap_or(false))
}

pub fn set_background(sock: &Path, on: bool) -> Result<bool, String> {
    let v = request(sock, &json!({ "op": "set_background", "on": on }), Duration::from_secs(5))?;
    Ok(v.get("background").and_then(Value::as_bool).unwrap_or(on))
}

pub fn stop(sock: &Path) -> Result<(), String> {
    request(sock, &json!({ "op": "stop" }), Duration::from_secs(5)).map(|_| ())
}

pub fn stop_for_update(sock: &Path) -> Result<(), String> {
    request(sock, &json!({ "op": "stop", "forUpdate": true }), crate::host_proc::STOP_FOR_UPDATE_WAIT + Duration::from_secs(10)).map(|_| ())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stopped {
    NoneAnswered,
    Stopped,
    Refused(String),
    StillAnswering,
}

pub fn stop_and_wait(sock: &Path, lock: &Path, limit: Duration) -> Stopped {
    if !alive(sock) {
        return Stopped::NoneAnswered;
    }
    if let Err(e) = stop(sock) {
        return Stopped::Refused(e);
    }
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

pub struct Attached {
    stream: UnixStream,
}

impl Attached {
    pub fn close(&self) {
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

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

pub fn launch_detached(exe: &Path, args: &[String], env: &[(String, String)], log: &Path) -> io::Result<()> {
    let mut child = spawn_detached(exe, args, env, log)?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn spawn_detached(exe: &Path, args: &[String], env: &[(String, String)], log: &Path) -> io::Result<std::process::Child> {
    let out = super::open_log(log)?;
    let err = out.try_clone()?;
    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null()).stdout(out).stderr(err);
    for (k, v) in env {
        cmd.env(k, v);
    }
    os::new_session(&mut cmd);
    cmd.spawn()
}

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

pub fn bundle_of(exe: &Path) -> PathBuf {
    exe.ancestors()
        .find(|p| p.extension().map(|e| e == "app").unwrap_or(false))
        .map(Path::to_path_buf)
        .unwrap_or_else(|| exe.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::os::test_support::temp_dir;

    #[test]
    fn finds_the_app_bundle_around_the_executable() {
        assert_eq!(
            bundle_of(Path::new("/Applications/Centralu.app/Contents/MacOS/centralu")),
            PathBuf::from("/Applications/Centralu.app")
        );
        assert_eq!(bundle_of(Path::new("/usr/bin/centralu")), PathBuf::from("/usr/bin/centralu"));
    }

    fn one_answer(dir: &Path, name: &str, answer: &'static str) -> (PathBuf, thread::JoinHandle<Value>) {
        use std::os::unix::net::UnixListener;
        let sock = dir.join(format!("{name}.sock"));
        let listener = UnixListener::bind(&sock).unwrap();
        let asked = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let line = read_line(&mut BufReader::new(stream.try_clone().unwrap())).unwrap().unwrap();
            stream.write_all(format!("{answer}\n").as_bytes()).unwrap();
            serde_json::from_str(&line).unwrap()
        });
        (sock, asked)
    }

    #[test]
    fn each_request_sends_its_op_and_reads_its_answer() {
        let dir = temp_dir("client");
        let check = |name: &str, answer: &'static str, call: &dyn Fn(&Path) -> String, sent: Value, got: &str| {
            let (sock, asked) = one_answer(&dir, name, answer);
            assert_eq!(call(&sock), got, "{name}");
            assert_eq!(asked.join().unwrap(), sent, "{name}");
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

    #[test]
    fn a_keeper_answering_is_asked_to_stop_and_waited_for_until_it_is_gone() {
        let dir = temp_dir("stop-and-wait");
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
    }

    #[test]
    fn the_log_a_detached_keeper_writes_with_its_hosts_stderr_is_readable_by_this_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("launch-log");
        let log = dir.join("keeper.log");
        let mut child = spawn_detached(Path::new("/bin/sh"), &["-c".into(), "exit 0".into()], &[], &log).unwrap();
        child.wait().unwrap();
        assert_eq!(std::fs::metadata(&log).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn a_log_at_its_limit_is_set_aside_by_the_next_that_opens_it_and_a_smaller_one_is_added_to() {
        use crate::keeper::{log_line, log_path, MAX_LOG_BYTES};
        let dir = temp_dir("log-limit");
        let (log, aside) = (log_path(&dir), dir.join("keeper.log.1"));
        let size = |path: &Path| std::fs::metadata(path).map(|m| m.len()).ok();
        let grown_to = |bytes: u64| std::fs::File::create(&log).unwrap().set_len(bytes).unwrap();

        grown_to(MAX_LOG_BYTES - 1);
        log_line(&dir, "window", "added");
        assert!(size(&log) > Some(MAX_LOG_BYTES) && size(&aside).is_none(), "{:?}", size(&log));
        let full = size(&log);
        log_line(&dir, "window", "first in the new file");
        assert_eq!(size(&aside), full);
        assert!(std::fs::read_to_string(&log).unwrap().ends_with(" [window] first in the new file\n"));

        grown_to(MAX_LOG_BYTES);
        let mut child = spawn_detached(Path::new("/bin/sh"), &["-c".into(), "echo started".into()], &[], &log).unwrap();
        child.wait().unwrap();
        assert_eq!(size(&aside), Some(MAX_LOG_BYTES), "one older file is kept, not two");
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "started\n");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
    }
}
