use super::*;
use serde_json::json;
use std::cell::{Cell, OnceCell, RefCell};

#[derive(Default)]
struct Fake {
    alive_from: Option<usize>,
    checks: Cell<usize>,
    open_error: Option<String>,
    status: Option<(usize, Value)>,
    reads: Cell<usize>,
    opened: RefCell<Vec<(PathBuf, Vec<String>)>>,
    began: OnceCell<Instant>,
    passed: Cell<Duration>,
    an_answer_takes: Duration,
    slept: Cell<u32>,
}

impl World for Fake {
    fn keeper_alive(&self) -> bool {
        let n = self.checks.get();
        self.checks.set(n + 1);
        self.passed.set(self.passed.get() + self.an_answer_takes);
        self.alive_from.is_some_and(|from| n >= from)
    }
    fn open_shell(&self, shell_app: &Path, args: &[String]) -> Result<(), String> {
        self.opened.borrow_mut().push((shell_app.to_path_buf(), args.to_vec()));
        self.open_error.clone().map_or(Ok(()), Err)
    }
    fn read_status(&self) -> Option<Value> {
        let n = self.reads.get();
        self.reads.set(n + 1);
        let (after, v) = self.status.as_ref()?;
        if n < *after {
            return None;
        }
        let mut v = v.clone();
        if v.get("nonce").is_none() {
            let nonce = self.opened.borrow().last().and_then(|(_, a)| a.last().cloned());
            v["nonce"] = json!(nonce);
        }
        Some(v)
    }
    fn now(&self) -> Instant {
        *self.began.get_or_init(Instant::now) + self.passed.get()
    }
    fn sleep(&self, d: Duration) {
        self.passed.set(self.passed.get() + d);
        self.slept.set(self.slept.get() + 1);
    }
}

fn request() -> Request {
    Request {
        shell_app: PathBuf::from("/Users/a/.centralu/shell/Centralu.app"),
        content: PathBuf::from("/Applications/Centralu.app/Contents/Resources/content"),
        data_dir: PathBuf::from("/Users/a/.centralu"),
        bundle_path: Some("/Applications/Centralu.app".into()),
        nonce: "0123456789abcdef0123456789abcdef".into(),
    }
}

fn refused(reason: &str, message: &str) -> Value {
    json!({ "format": 1, "result": "refused", "reason": reason, "exitCode": 10, "message": message })
}

#[test]
fn a_keeper_answering_opens_no_shell() {
    let w = Fake { alive_from: Some(0), ..Default::default() };
    assert_eq!(start(&request(), &w), Outcome::KeeperAnswering);
    assert!(w.opened.borrow().is_empty());
}

#[test]
fn the_shell_starting_a_keeper_means_no_direct_start() {
    let w = Fake { status: Some((3, json!({ "format": 1, "result": "started", "keeperPid": 42 }))), ..Default::default() };
    assert_eq!(start(&request(), &w), Outcome::Started);
    let opened = w.opened.borrow();
    assert_eq!(opened.len(), 1, "opened once");
    assert_eq!(opened[0].0, PathBuf::from("/Users/a/.centralu/shell/Centralu.app"));
    assert_eq!(
        opened[0].1,
        [
            "--content",
            "/Applications/Centralu.app/Contents/Resources/content",
            "--data-dir",
            "/Users/a/.centralu",
            "--bundle-path",
            "/Applications/Centralu.app",
            "--nonce",
            "0123456789abcdef0123456789abcdef"
        ]
    );
}

#[test]
fn every_refusal_falls_back_with_the_shells_reason() {
    for reason in ["usage", "content", "shell-too-old", "downgrade", "copy", "keeper-start", "keeper-exited", "keeper-timeout"] {
        let message = format!("because of {reason}");
        let w = Fake { status: Some((0, refused(reason, &message))), ..Default::default() };
        assert_eq!(start(&request(), &w), Outcome::Fallback(Fallback::new(reason, message)), "{reason}");
    }
}

#[test]
fn a_report_from_another_start_is_not_this_ones() {
    let mut old = refused("content", "an earlier start");
    old["nonce"] = json!("ffff");
    let w = Fake { status: Some((0, old)), ..Default::default() };
    match start(&request(), &w) {
        Outcome::Fallback(f) => assert_eq!(f.reason, "no-report"),
        other => panic!("{other:?}"),
    }
    assert_eq!(w.passed.get(), REPORT_TIMEOUT, "waited the whole timeout");
}

#[test]
fn launch_services_failing_falls_back_at_once() {
    let w = Fake { open_error: Some("LSOpenURLsWithRole() failed with error -10810".into()), ..Default::default() };
    match start(&request(), &w) {
        Outcome::Fallback(f) => {
            assert_eq!(f.reason, "open");
            assert!(f.message.contains("-10810"), "{}", f.message);
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(w.slept.get(), 0);
}

#[test]
fn a_keeper_that_answers_ends_the_wait_before_the_shell_has_reported() {
    let w = Fake { alive_from: Some(5), ..Default::default() };
    assert_eq!(start(&request(), &w), Outcome::Started);
    assert_eq!(w.slept.get(), 4, "one look for each pause, and none after the answer");
}

#[test]
fn a_keeper_that_comes_up_in_the_last_pause_is_still_seen() {
    let looks = (REPORT_TIMEOUT.as_millis() / POLL.as_millis()) as usize;
    let w = Fake { alive_from: Some(looks + 1), ..Default::default() };
    assert_eq!(start(&request(), &w), Outcome::Started);
}

#[test]
fn a_refusal_already_written_counts_though_a_keeper_answers() {
    let w = Fake { alive_from: Some(1), status: Some((0, refused("downgrade", "older"))), ..Default::default() };
    assert_eq!(start(&request(), &w), Outcome::Fallback(Fallback::new("downgrade", "older")));
}

#[test]
fn a_keeper_that_takes_the_question_and_never_answers_does_not_stretch_the_wait() {
    let w = Fake { an_answer_takes: Duration::from_secs(2), ..Default::default() };
    assert!(matches!(start(&request(), &w), Outcome::Fallback(f) if f.reason == "no-report"));
    assert!(w.passed.get() <= REPORT_TIMEOUT + Duration::from_secs(5), "{:?}", w.passed.get());
}

#[test]
fn a_report_that_cannot_be_read_falls_back() {
    let w = Fake { status: Some((0, json!({ "format": 1, "result": "maybe" }))), ..Default::default() };
    assert_eq!(start(&request(), &w), Outcome::Fallback(Fallback::new("status", "the shell's report is not one this window can read")));
}

#[test]
fn opens_through_launch_services_without_activating() {
    let (program, args) = open_command(Path::new("/d/shell/Centralu.app"), &["--content".into(), "/c d".into()]);
    assert_eq!(program, PathBuf::from("/usr/bin/open"));
    assert_eq!(args, ["-n", "-g", "-a", "/d/shell/Centralu.app", "--args", "--content", "/c d"]);
}

#[test]
fn a_nonce_is_what_the_shell_accepts() {
    let a = nonce();
    assert_eq!(a.len(), 32);
    assert!(a.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(a, nonce());
    let mut r = request();
    r.bundle_path = None;
    assert!(!shell_args(&r).contains(&"--bundle-path".to_string()));
}
