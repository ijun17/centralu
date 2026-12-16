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
pub(crate) mod few_descriptors {
    use std::fs::File;
    use std::net::TcpStream;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::process::Command;

    const ENV: &str = "CC_KEEPER_FEW_DESCRIPTORS_TEST";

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

    pub(crate) fn soft_limit() -> u64 {
        let mut cur = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut cur) }, 0);
        cur.rlim_cur
    }

    pub(crate) fn lower(limit: u64) {
        let mut cur = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        unsafe {
            libc::getrlimit(libc::RLIMIT_NOFILE, &mut cur);
            let lim = libc::rlimit { rlim_cur: limit as libc::rlim_t, rlim_max: cur.rlim_max };
            assert_eq!(libc::setrlimit(libc::RLIMIT_NOFILE, &lim), 0, "lower the descriptor limit");
        }
    }

    pub(crate) fn assert_accepts_paused(stderr: &str, what: &str) {
        let lines = stderr.lines().filter(|l| l.contains("accept failed")).count();
        assert!(lines >= 1, "the failure is said: {stderr}");
        assert!(lines <= 3, "{lines} lines of accept failures in a second: {what}'s log flooded");
        let tries: u64 = stderr
            .lines()
            .find_map(|l| l.split("accepting again after ").nth(1)?.split(' ').next()?.parse().ok())
            .unwrap_or_else(|| panic!("no line ends the run of failed accepts: {stderr}"));
        assert!(tries <= 30, "{tries} failed accepts in a second: {what} spun");
    }

    pub(crate) struct Spare(OwnedFd);

    impl Spare {
        pub(crate) fn new(domain: libc::c_int) -> Spare {
            let fd = unsafe { libc::socket(domain, libc::SOCK_STREAM, 0) };
            assert!(fd >= 0, "open a spare socket: {}", std::io::Error::last_os_error());
            assert_eq!(unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) }, 0, "close the spare socket on exec");
            Spare(unsafe { OwnedFd::from_raw_fd(fd) })
        }

        fn connect<A>(self, addr: A) -> OwnedFd {
            let r = unsafe { libc::connect(self.0.as_raw_fd(), (&raw const addr).cast(), std::mem::size_of::<A>() as libc::socklen_t) };
            assert_eq!(r, 0, "connect the spare socket: {}", std::io::Error::last_os_error());
            self.0
        }

        pub(crate) fn connect_tcp(self, port: u16) -> TcpStream {
            let mut a: libc::sockaddr_in = unsafe { std::mem::zeroed() };
            a.sin_family = libc::AF_INET as libc::sa_family_t;
            a.sin_port = port.to_be();
            a.sin_addr.s_addr = u32::from_ne_bytes([127, 0, 0, 1]);
            self.connect(a).into()
        }
    }

    pub(crate) fn exhaust(limit: u64) -> Vec<File> {
        lower(limit);
        let mut held = Vec::new();
        while let Ok(f) = File::open("/dev/null") {
            held.push(f);
        }
        held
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

    #[test]
    fn the_keeper_raises_a_low_descriptor_limit() {
        if few_descriptors::rerun("keeper::accept::tests::the_keeper_raises_a_low_descriptor_limit").is_some() {
            return;
        }
        few_descriptors::lower(256);
        let raised = crate::os::raise_descriptor_limit().expect("raised");
        assert_eq!(raised.0, 256);
        assert!(raised.1 > 256 && raised.1 <= crate::os::DESCRIPTOR_LIMIT, "{raised:?}");
        assert_eq!(few_descriptors::soft_limit(), raised.1);
        assert_eq!(crate::os::raise_descriptor_limit(), None, "already as high as it goes");
        let mut c = std::process::Command::new("/bin/sh");
        c.args(["-c", "ulimit -n"]);
        crate::os::original_descriptor_limit(&mut c);
        let out = c.output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "256", "a child starts with the limit from before");
    }
}
