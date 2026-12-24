use std::io;
use std::thread;
use std::time::{Duration, Instant};

pub(super) const PAUSE: Duration = Duration::from_millis(100);

const LOG_EVERY: Duration = Duration::from_secs(10);

pub(super) struct AcceptErrors {
    log: fn(&str),
    failures: u64,
    logged: u64,
    last_log: Option<Instant>,
}

impl AcceptErrors {
    pub(super) fn new(log: fn(&str)) -> Self {
        AcceptErrors { log, failures: 0, logged: 0, last_log: None }
    }

    pub(super) fn failed(&mut self, e: &io::Error) -> Duration {
        if e.kind() == io::ErrorKind::Interrupted {
            return Duration::ZERO;
        }
        self.failures += 1;
        let now = Instant::now();
        if self.last_log.is_none_or(|t| now.duration_since(t) >= LOG_EVERY) {
            let earlier = self.failures - 1 - self.logged;
            let more = if earlier > 0 { format!(" ({earlier} more since the last line)") } else { String::new() };
            (self.log)(&format!("accept failed: {e}{more}"));
            self.logged = self.failures;
            self.last_log = Some(now);
        }
        if e.kind() == io::ErrorKind::ConnectionAborted {
            Duration::ZERO
        } else {
            PAUSE
        }
    }

    pub(super) fn accepted(&mut self) {
        if self.failures > 0 {
            (self.log)(&format!("accepting again after {} failed accepts", self.failures));
            *self = AcceptErrors::new(self.log);
        }
    }
}

pub(super) fn from_this_user(stream: &std::os::unix::net::UnixStream, log: fn(&str)) -> bool {
    match crate::os::peer_is_this_user(stream) {
        Ok(()) => true,
        Err(who) => {
            log(&format!("refused a connection from another user ({who})"));
            false
        }
    }
}

pub(super) fn spawn_without_panicking<F: FnOnce() + Send + 'static>(name: &str, f: F) -> io::Result<()> {
    thread::Builder::new().name(name.to_string()).spawn(f).map(|_| ())
}

#[cfg(test)]
pub(crate) mod own_process {
    use std::process::Command;

    const ENV: &str = "CC_KEEPER_OWN_PROCESS_TEST";

    pub(crate) fn rerun(name: &str) -> Option<String> {
        if std::env::var(ENV).as_deref() == Ok(name) {
            return None;
        }
        let out = Command::new(std::env::current_exe().unwrap())
            .args([name, "--exact", "--nocapture", "--test-threads=1"])
            .env(ENV, name)
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        let stdout = String::from_utf8_lossy(&out.stdout);
        let ran_to_its_end_not_merely_exited_with_zero = out.status.success() && stdout.contains("1 passed");
        assert!(ran_to_its_end_not_merely_exited_with_zero, "the child run failed:\n{stdout}\n{stderr}");
        Some(stderr)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());
    fn record(l: &str) {
        LINES.lock().unwrap().push(l.to_string());
    }

    #[test]
    fn a_run_of_failures_pauses_the_listener_and_is_logged_once() {
        let mut e = AcceptErrors::new(record);
        let emfile = io::Error::from_raw_os_error(libc::EMFILE);
        assert_eq!(e.failed(&emfile), PAUSE, "out of descriptors: leave the listener alone");
        for _ in 0..1000 {
            e.failed(&emfile);
        }
        assert_eq!(e.failed(&io::Error::from(io::ErrorKind::ConnectionAborted)), Duration::ZERO, "one connection's own failure");
        assert_eq!(e.failed(&io::Error::from(io::ErrorKind::Interrupted)), Duration::ZERO);
        e.accepted();
        let lines = LINES.lock().unwrap().clone();
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines[0].starts_with("accept failed: "), "{lines:?}");
        assert_eq!(lines[1], "accepting again after 1002 failed accepts");
    }
}
