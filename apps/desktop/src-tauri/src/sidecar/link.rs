use super::*;
use crate::host_proc::{backoff, MAX_RESTARTS, STABLE_UPTIME};
use crate::keeper::{client, exe as keeper_exe, source::BuildSource, KeeperView};
use centralu_keeper_core::start_plan::{Shell, StartMode};
use serde_json::Value;
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub(crate) fn keeper_same_build(keeper: Option<&BuildSource>, app: &BuildSource) -> bool {
    keeper.is_some_and(|b| b.same_build(app))
}

pub(crate) const KEEPER_TOO_OLD_TO_UPDATE: &str = "The background keeper cannot stop the agent host for an update (it is of an earlier build). Restart it from the bar at the top, or quit Centralu completely and open it again.";

pub(crate) const HOST_NOT_UP_FOR_UPDATE: &str = "The agent host is not running yet. Try again once it is up.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UpdateStop {
    Unknown,
    Stops,
    HostNotUp,
    Cannot,
}

impl UpdateStop {
    pub(crate) fn of(view: Option<&KeeperView>) -> UpdateStop {
        match view {
            None => UpdateStop::Unknown,
            Some(v) if v.stops_for_update => UpdateStop::Stops,
            Some(v) if !matches!(v.status, HostStatus::Ready(_)) => UpdateStop::HostNotUp,
            Some(_) => UpdateStop::Cannot,
        }
    }

    pub(crate) fn refusal(self) -> Option<&'static str> {
        match self {
            UpdateStop::Stops => None,
            UpdateStop::Unknown => Some("not attached to the background keeper yet"),
            UpdateStop::HostNotUp => Some(HOST_NOT_UP_FOR_UPDATE),
            UpdateStop::Cannot => Some(KEEPER_TOO_OLD_TO_UPDATE),
        }
    }
}

pub(crate) fn with_keeper(info: RelaunchInfo, stop: UpdateStop) -> RelaunchInfo {
    match stop.refusal() {
        None => RelaunchInfo { restarts_host: true, idle_reported: true, ..info },
        Some(why) => RelaunchInfo { ready: false, reason: Some(why.into()), ..info },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_now_is_offered_only_with_a_keeper_that_stops_for_an_update() {
        let ready = RelaunchInfo { ready: true, ..Default::default() };
        let stops = with_keeper(ready.clone(), UpdateStop::Stops);
        assert!(stops.ready && stops.restarts_host && stops.idle_reported);
        let old = with_keeper(ready.clone(), UpdateStop::Cannot);
        assert!(!old.ready && old.reason.as_deref() == Some(KEEPER_TOO_OLD_TO_UPDATE), "{old:?}");
        assert!(!with_keeper(ready, UpdateStop::Unknown).ready, "no view yet: nothing is known of the keeper");
    }

    #[test]
    fn apply_now_waits_for_a_host_that_is_not_up_rather_than_calling_the_keeper_too_old() {
        let view = |status: HostStatus, stops_for_update: bool| KeeperView {
            keeper: crate::keeper::KeeperInfo { pid: 1, protocol: 1, version: "0.0.0".into(), started_at: 0, data_dir: String::new(), build: None },
            status,
            host_pid: None,
            source: None,
            background: false,
            attached: 1,
            busy: false,
            rights: None,
            stops_for_update,
        };
        assert_eq!(UpdateStop::of(None), UpdateStop::Unknown);
        for status in [HostStatus::Starting, HostStatus::Restarting { attempt: 1 }, HostStatus::Failed { message: "x".into() }] {
            assert_eq!(UpdateStop::of(Some(&view(status, false))), UpdateStop::HostNotUp);
        }
        let ready = HostStatus::Ready(HostInfo { port: 1, token: String::new() });
        assert_eq!(UpdateStop::of(Some(&view(ready.clone(), false))), UpdateStop::Cannot);
        assert_eq!(UpdateStop::of(Some(&view(ready, true))), UpdateStop::Stops);
        assert_eq!(UpdateStop::HostNotUp.refusal(), Some(HOST_NOT_UP_FOR_UPDATE));
    }

    #[test]
    fn a_keeper_that_reports_no_build_is_of_another_build() {
        let build = |commit: &str| BuildSource { commit: commit.into(), ..Default::default() };
        let app = build("aaaaaaa");
        assert!(keeper_same_build(Some(&build("aaaaaaa")), &app));
        assert!(!keeper_same_build(Some(&build("bbbbbbb")), &app));
        assert!(!keeper_same_build(None, &app));
    }

    #[test]
    fn a_launched_keeper_is_waited_for_past_the_stop_of_the_keeper_on_its_way_out() {
        use crate::host_proc::{HOST_STOP_AFTER_ASKING, STOP_FOR_UPDATE_WAIT, STOP_WAIT};
        let outgoing_keepers_stop = STOP_FOR_UPDATE_WAIT + HOST_STOP_AFTER_ASKING + STOP_WAIT;
        assert!(KEEPER_ANSWERS_WITHIN > outgoing_keepers_stop, "{KEEPER_ANSWERS_WITHIN:?} <= {outgoing_keepers_stop:?}");
    }

    #[test]
    fn the_legacy_data_folder_moves_before_the_new_one_is_created() {
        let src = include_str!("link.rs");
        let start = src.find(&["fn launch", "_keeper("].concat()).expect("launch_keeper");
        let body = &src[start..start + src[start..].find("\n    }\n").unwrap()];
        let moved = body.find("prepare_default_dir(").expect("the legacy folder is moved");
        let created = body.find("create_dir_all(").expect("the data folder is created");
        assert!(moved < created, "{body}");
    }

    #[test]
    fn the_ui_hears_of_any_change_to_the_build_and_of_nothing_else() {
        let build = HostBuild { mode: "keeper", busy: Some(false), ..Default::default() };
        let before = (HostStatus::Starting, build.clone());
        assert!(is_news(None, &HostStatus::Starting, &build), "the first view after an attach");
        assert!(!is_news(Some(&before), &HostStatus::Starting, &build));
        assert!(is_news(Some(&before), &HostStatus::Restarting { attempt: 1 }, &build));
        for changed in [
            HostBuild { busy: Some(true), ..build.clone() },
            HostBuild { stops_for_update: Some(true), ..build.clone() },
            HostBuild { keeper_same_build: Some(false), ..build.clone() },
        ] {
            assert!(is_news(Some(&before), &HostStatus::Starting, &changed), "{changed:?}");
        }
    }

    #[test]
    fn after_one_shell_fallback_every_later_start_of_this_window_goes_direct() {
        use centralu_keeper_core::start_plan::{Build, Os};
        let dir = centralu_keeper_core::keeper::test_support::temp_dir("shell-off");
        let resources = dir.0.join("resources");
        std::fs::create_dir_all(resources.join("shell")).unwrap();
        std::fs::write(resources.join("shell").join(crate::shell::install::DESCRIPTOR), "not a shell description").unwrap();
        let facts = Facts { os: Os::MacOs, build: Build::Release, env: Env::default(), bundled_host: true, keeper_answering: false, shell: Shell::Untried, serve_usable: false };
        let mut link = KeeperLink::new(facts, Some(dir.0.join("host")), Some(resources), "0.0.0".into());
        link.data = dir.0.join("data");
        link.sock = crate::keeper::socket_path(&link.data);
        assert_eq!(link.plan(false), StartMode::ThroughShell { allow_unpinned: false });
        assert!(!link.through_shell(false), "a damaged shell started a keeper");
        assert_eq!(link.build().shell.and_then(|r| r.reason).as_deref(), Some("install"), "the build bar does not say why");
        for start in 1..=3 {
            assert_eq!(link.plan(false), StartMode::KeeperBeside, "start {start} after the fallback");
        }
    }
}

fn is_news(before: Option<&(HostStatus, HostBuild)>, status: &HostStatus, after: &HostBuild) -> bool {
    before.is_none_or(|(was, built)| was != status || built != after)
}

const KEEPER_ANSWERS_WITHIN: Duration = Duration::from_secs(40);

const QUIT_DURING_AN_UPDATE_STOP: &str = "Centralu is stopping for an update; quit again once it has relaunched";

#[derive(Default)]
struct LinkState {
    info: Option<HostInfo>,
    error: Option<String>,
    view: Option<KeeperView>,
    told: Option<(HostStatus, HostBuild)>,
    same_build: Option<bool>,
    attached: Option<client::Attached>,
    running: bool,
    shutting_down: bool,
    stopping_for_update: bool,
    shell: Option<crate::shell::Report>,
    shell_off: bool,
    announcer: crate::refusal::Announcer,
}

pub struct KeeperLink {
    facts: Facts,
    dev: bool,
    dev_data: bool,
    data: PathBuf,
    sock: PathBuf,
    host_dir: Option<PathBuf>,
    app_build: BuildSource,
    resources: Option<PathBuf>,
    app_version: String,
    state: Mutex<LinkState>,
}

impl KeeperLink {
    pub fn new(facts: Facts, bundled: Option<PathBuf>, resources: Option<PathBuf>, app_version: String) -> Self {
        let plan = start_plan::plan(&facts);
        let dev = plan.dev;
        let host_dir = match plan.host {
            Some(Host::Named) => std::env::var(start_plan::KEEPER_HOST_SOURCE_ENV).ok().map(PathBuf::from),
            Some(Host::Bundle) => bundled,
            _ => None,
        };
        let app_build = super::relaunch::app_build(host_dir.as_deref(), &app_version);
        let dev_data = dev || std::env::var("CC_DEV").as_deref() == Ok("1");
        let data = crate::keeper::data_dir_with(dev_data);
        KeeperLink {
            facts,
            dev,
            dev_data,
            sock: crate::keeper::socket_path(&data),
            data,
            host_dir,
            app_build,
            resources,
            app_version,
            state: Mutex::new(LinkState::default()),
        }
    }

    fn plan(&self, keeper_answering: bool) -> StartMode {
        let shell_off = self.state.lock().map(|s| s.shell_off).unwrap_or(true);
        let facts = Facts { keeper_answering, shell: if shell_off { Shell::FellBack } else { Shell::Untried }, ..self.facts };
        start_plan::plan(&facts).mode
    }

    pub fn info(&self) -> Option<HostInfo> {
        self.state.lock().ok()?.info.clone()
    }

    pub fn last_error(&self) -> Option<String> {
        self.state.lock().ok()?.error.clone()
    }

    pub fn build(&self) -> HostBuild {
        let Ok(st) = self.state.lock() else { return HostBuild::default() };
        self.build_of(&st)
    }

    fn build_of(&self, st: &LinkState) -> HostBuild {
        HostBuild {
            mode: "keeper",
            app: Some(self.app_build.clone()),
            host: st.view.as_ref().and_then(|v| v.source.clone()),
            same_build: st.view.as_ref().and_then(|v| v.source.as_ref()).map(|s| s.same_build(&self.app_build)).or(st.same_build),
            keeper: st.view.as_ref().and_then(|v| v.keeper.build.clone()),
            keeper_same_build: st.view.as_ref().map(|v| keeper_same_build(v.keeper.build.as_ref(), &self.app_build)),
            background: st.view.as_ref().map(|v| v.background),
            stops_for_update: st.view.as_ref().map(|v| v.stops_for_update),
            busy: st.view.as_ref().map(|v| v.busy),
            shell: st.shell.clone(),
        }
    }

    pub fn relaunch_info(&self) -> RelaunchInfo {
        let info = super::relaunch::relaunch_info(&self.app_build, self.host_dir.as_deref().filter(|_| !self.dev));
        with_keeper(info, self.update_stop())
    }

    pub(crate) fn update_stop(&self) -> UpdateStop {
        self.state.lock().map(|st| UpdateStop::of(st.view.as_ref())).unwrap_or(UpdateStop::Unknown)
    }

    pub fn stops_for_update(&self) -> Option<bool> {
        self.state.lock().ok().and_then(|st| st.view.as_ref().map(|v| v.stops_for_update))
    }

    pub fn stop_for_update(&self) -> Result<(), String> {
        let keeper_pid = self.state.lock().ok().and_then(|st| st.view.as_ref().map(|v| v.keeper.pid));
        if let Ok(mut st) = self.state.lock() {
            st.shutting_down = true;
            st.stopping_for_update = true;
        }
        let asked = client::stop_for_update(&self.sock);
        let refused = match &asked {
            Ok(_) => None,
            Err(e) if client::alive(&self.sock) => Some(e.clone()),
            Err(e) => {
                eprintln!("[window] the keeper did not answer the stop for an update ({e}); relaunching once it has exited");
                None
            }
        };
        if let (Some(pid), None) = (keeper_pid, &refused) {
            let wait = if asked.is_ok() { Duration::from_secs(5) } else { crate::host_proc::STOP_FOR_UPDATE_WAIT };
            crate::host_proc::wait_until(wait, || !centralu_keeper_core::os::pid_alive(pid));
        }
        {
            let Ok(mut st) = self.state.lock() else { return Err("the window's state is unreadable".into()) };
            st.stopping_for_update = false;
            if refused.is_some() {
                st.shutting_down = false;
            }
        };
        match refused {
            Some(e) => Err(format!("{e}; nothing was stopped")),
            None => Ok(()),
        }
    }

    pub fn system_ending(&self, cancelled: bool) -> Result<(), String> {
        client::system_ending(&self.sock, cancelled)
    }

    fn launch_keeper(&self, mode: StartMode) -> std::io::Result<()> {
        let me = std::env::current_exe()?;
        let _ = crate::keeper::prepare_default_dir(&self.data, self.dev_data);
        let _ = std::fs::create_dir_all(&self.data);
        let mode = match mode {
            StartMode::ThroughShell { allow_unpinned } => {
                if self.through_shell(allow_unpinned) {
                    return Ok(());
                }
                self.plan(false)
            }
            m => m,
        };
        let (exe, in_process) = match mode {
            StartMode::KeeperInProcess => (me.clone(), true),
            _ => (keeper_exe::beside(&me), false),
        };
        if !in_process && !exe.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("this bundle has no {} beside {}; reinstall Centralu", keeper_exe::KEEPER_EXE, me.display()),
            ));
        }
        let start = self.keeper_start(in_process);
        client::launch_detached(&exe, &start.args(), &start.env(), &start.log_path())
    }

    fn through_shell(&self, allow_unpinned: bool) -> bool {
        let Some(resources) = &self.resources else { return false };
        let world = crate::shell::Real::new(&self.data);
        let Some(report) = crate::shell::start_keeper(resources, &self.data, self.app_build.bundle_path.clone(), allow_unpinned, &world)
        else {
            return true;
        };
        let started = report.started;
        let refusal = self.shell_refusal(resources, &report);
        if let Ok(mut st) = self.state.lock() {
            st.shell_off |= !started;
            st.shell = Some(report);
            st.announcer.shell_refused(refusal);
        }
        started
    }

    fn shell_refusal(&self, resources: &std::path::Path, report: &crate::shell::Report) -> Option<crate::refusal::Refusal> {
        if report.started || !report.notify {
            return None;
        }
        let reason = report.reason.as_deref()?;
        let found = (reason == "content")
            .then(|| crate::keeper::content::diagnose(&self.data, &resources.join("content")))
            .flatten()
            .and_then(|r| Some(crate::refusal::Found { check: r.check?.to_string(), file: r.file, hashes: r.hashes, message: r.message }));
        crate::refusal::Refusal::from_shell(reason, report.message.as_deref().unwrap_or(""), found, &self.app_version)
    }

    fn announce_refusals(&self, app: &AppHandle) {
        let (refusal, open) = {
            let Ok(mut st) = self.state.lock() else { return };
            let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
            (st.announcer.next(now_ms), st.announcer.open_flag())
        };
        if let Some(r) = refusal {
            let sentence = r.sentence_as_one_log_line();
            crate::shell::log(&self.data, &format!("showing why signed content was refused ({}): {sentence}", r.reason));
            crate::refusal::show(app, crate::refusal::dialog(&r), crate::keeper::log_path(&self.data), open);
        }
    }

    fn keeper_start(&self, in_process: bool) -> keeper_exe::Start {
        keeper_exe::Start {
            data_dir: self.data.clone(),
            host_source: self.host_dir.clone(),
            bundle_path: self.app_build.bundle_path.clone(),
            app_version: self.app_version.clone(),
            dev: self.dev,
            in_process,
        }
    }

    pub fn start(self: &Arc<Self>, app: AppHandle) {
        {
            let Ok(mut st) = self.state.lock() else { return };
            if st.running || st.shutting_down {
                return;
            }
            st.running = true;
            st.error = None;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            me.run(&app);
            if let Ok(mut st) = me.state.lock() {
                st.running = false;
            }
        });
    }

    fn run(self: &Arc<Self>, app: &AppHandle) {
        let mut attempt = 0u32;
        loop {
            if self.shutting_down() {
                return;
            }
            if attempt > 0 {
                emit(app, &HostStatus::Restarting { attempt });
                std::thread::sleep(backoff(attempt));
                if self.shutting_down() {
                    return;
                }
            }
            let started = Instant::now();
            let outcome = self.attach_once(app);
            if self.shutting_down() {
                return;
            }
            if started.elapsed() >= STABLE_UPTIME {
                attempt = 0;
            }
            attempt += 1;
            if attempt > MAX_RESTARTS {
                let message = match outcome {
                    Err(e) => e,
                    Ok(()) => "lost the connection to the keeper".to_string(),
                };
                if let Ok(mut st) = self.state.lock() {
                    st.error = Some(message.clone());
                    st.info = None;
                }
                emit(app, &HostStatus::Failed { message });
                return;
            }
        }
    }

    fn attach_once(self: &Arc<Self>, app: &AppHandle) -> Result<(), String> {
        let mode = self.plan(client::alive(&self.sock));
        if mode != StartMode::Attach {
            self.launch_keeper(mode).map_err(|e| format!("could not launch the keeper: {e}"))?;
            self.announce_refusals(app);
            client::wait_alive(&self.sock, KEEPER_ANSWERS_WITHIN)?;
        }
        let (closed_tx, closed_rx) = mpsc::channel::<()>();
        let (first_shown, until_first_shown) = mpsc::channel::<()>();
        let me = self.clone();
        let app2 = app.clone();
        let (first, attached) = client::attach(
            &self.sock,
            Some(&self.app_build),
            move |event| {
                let _ = until_first_shown.recv();
                me.on_event(&app2, &event);
            },
            move || {
                let _ = closed_tx.send(());
            },
        )?;
        let same = first.get("sameBuild").and_then(Value::as_bool);
        if let Ok(mut st) = self.state.lock() {
            st.same_build = same;
            st.attached = Some(attached);
        }
        self.on_view(app, first.get("view"));
        drop(first_shown);
        let _ = closed_rx.recv();
        if let Ok(mut st) = self.state.lock() {
            st.attached = None;
            st.info = None;
            st.view = None;
            st.told = None;
        }
        Ok(())
    }

    fn on_event(&self, app: &AppHandle, event: &Value) {
        if event.get("event").and_then(Value::as_str) == Some("status") {
            self.on_view(app, event.get("view"));
        }
    }

    fn on_view(&self, app: &AppHandle, view: Option<&Value>) {
        let Some(view) = view.and_then(|v| serde_json::from_value::<KeeperView>(v.clone()).ok()) else { return };
        let status = view.status.clone();
        static SAID: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if view.rights.as_deref() == Some("limited") && matches!(status, HostStatus::Ready(_)) && !SAID.swap(true, std::sync::atomic::Ordering::Relaxed) {
            eprintln!("[window] the keeper gave this window the limited credential: it did not recognise this executable as a Centralu window");
        }
        let changed = {
            let Ok(mut st) = self.state.lock() else { return };
            match &status {
                HostStatus::Ready(info) => {
                    st.info = Some(info.clone());
                    st.error = None;
                }
                HostStatus::Failed { message } => {
                    st.info = None;
                    st.error = Some(message.clone());
                }
                _ => st.info = None,
            }
            st.view = Some(view);
            let after = self.build_of(&st);
            let news = is_news(st.told.as_ref(), &status, &after);
            if news {
                st.told = Some((status.clone(), after.clone()));
            }
            news.then_some(after)
        };
        if let Some(build) = changed {
            emit(app, &status);
            let _ = app.emit("host-build", build);
        }
        self.announce_refusals(app);
    }

    fn shutting_down(&self) -> bool {
        self.state.lock().map(|s| s.shutting_down).unwrap_or(true)
    }

    pub fn restart(self: &Arc<Self>, app: AppHandle) -> bool {
        let running = self.state.lock().map(|s| s.running).unwrap_or(false);
        if !running {
            self.start(app);
            return true;
        }
        if let Ok(mut st) = self.state.lock() {
            st.error = None;
        }
        client::restart_host(&self.sock).unwrap_or(false)
    }

    pub fn background(&self) -> Result<bool, String> {
        client::background(&self.sock)
    }

    pub fn set_background(&self, on: bool) -> Result<bool, String> {
        client::set_background(&self.sock, on)
    }

    pub fn stop(&self) -> Result<(), String> {
        {
            let Ok(mut st) = self.state.lock() else { return Err("the window's state is unreadable".into()) };
            let keeper_pid = st.view.as_ref().map(|v| v.keeper.pid);
            let leaving = !self.sock.exists() && keeper_pid.is_some_and(centralu_keeper_core::os::pid_alive);
            if st.stopping_for_update || leaving {
                return Err(QUIT_DURING_AN_UPDATE_STOP.into());
            }
            st.shutting_down = true;
        }
        let stopped = client::stop(&self.sock);
        if stopped.is_err() {
            if !client::alive(&self.sock) {
                return Ok(());
            }
            if let Ok(mut st) = self.state.lock() {
                st.shutting_down = false;
            }
        }
        stopped
    }

    pub fn restart_keeper(&self) -> Result<(), String> {
        if self.stops_for_update() == Some(true) {
            client::stop_for_update(&self.sock)
        } else {
            client::stop(&self.sock)
        }
    }

    pub fn detach(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.shutting_down = true;
            st.info = None;
            if let Some(a) = st.attached.take() {
                a.close();
            }
        }
    }
}

#[cfg(test)]
mod update_stop_tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixListener;
    use std::path::Path;

    #[derive(Clone, Copy)]
    enum Takes {
        Refuses,
        Vanishes,
        StopsIn(u64),
    }

    fn stand_in_keeper(dir: &Path, takes: Takes, ops: Arc<Mutex<Vec<String>>>) -> PathBuf {
        let sock = dir.join("keeper.sock");
        let _ = std::fs::remove_file(&sock);
        let listener = UnixListener::bind(&sock).unwrap();
        let path = sock.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut s) = stream else { return };
                let mut line = String::new();
                if BufReader::new(s.try_clone().unwrap()).read_line(&mut line).is_err() {
                    continue;
                }
                let req: Value = serde_json::from_str(&line).unwrap_or_default();
                let op = req["op"].as_str().unwrap_or("").to_string();
                let for_update = req["forUpdate"] == serde_json::json!(true);
                ops.lock().unwrap().push(if for_update { "stop forUpdate".into() } else { op.clone() });
                let answer = match (op.as_str(), for_update, takes) {
                    ("stop", true, Takes::Refuses) => serde_json::json!({ "ok": false, "error": "another stop is under way; apply the update once it has ended" }),
                    ("stop", true, Takes::Vanishes) => {
                        let _ = std::fs::remove_file(&path);
                        return;
                    }
                    ("stop", true, Takes::StopsIn(secs)) => {
                        let _ = std::fs::remove_file(&path);
                        std::thread::sleep(Duration::from_secs(secs));
                        let _ = s.write_all(b"{\"ok\":true}\n");
                        return;
                    }
                    ("stop", false, Takes::Refuses) => serde_json::json!({ "ok": false, "error": "another stop is under way" }),
                    ("settings", ..) => serde_json::json!({ "ok": true, "background": true }),
                    _ => serde_json::json!({ "ok": true }),
                };
                let _ = s.write_all(format!("{answer}\n").as_bytes());
            }
        });
        sock
    }

    fn link_to(sock: &Path) -> KeeperLink {
        let mut gone = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        let _ = gone.wait();
        let view: KeeperView = serde_json::from_value(serde_json::json!({
            "keeper": { "pid": gone.id(), "protocol": 1, "version": "0.0.0", "startedAt": 0, "dataDir": "/tmp" },
            "status": { "state": "ready", "port": 1, "token": "t" },
            "background": true, "attached": 1, "busy": false, "stopsForUpdate": true,
        }))
        .unwrap();
        let mut link = KeeperLink::new(Facts::window(Env::current(), true, false), None, None, "0.0.0".into());
        link.sock = sock.to_path_buf();
        link.state.lock().unwrap().view = Some(view);
        link
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = PathBuf::from(format!("/tmp/ccw-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_refused_stop_for_an_update_keeps_the_window_attached_and_says_why() {
        let dir = scratch("refused");
        let sock = stand_in_keeper(&dir, Takes::Refuses, Arc::default());
        let link = link_to(&sock);
        let e = link.stop_for_update().unwrap_err();
        assert!(e.contains("another stop is under way") && e.contains("nothing was stopped"), "{e}");
        assert!(!link.shutting_down(), "the window stopped attaching to a keeper that is still there");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stop_for_an_update_with_no_answer_and_no_socket_goes_on_to_the_relaunch() {
        let dir = scratch("vanished");
        let sock = stand_in_keeper(&dir, Takes::Vanishes, Arc::default());
        let link = link_to(&sock);
        assert_eq!(link.stop_for_update(), Ok(()));
        assert!(link.shutting_down(), "the window would start a keeper of its own build behind the relaunch");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_now_refused_by_the_keeper_does_not_relaunch_even_with_background_mode_on() {
        let dir = scratch("apply");
        let ops = Arc::new(Mutex::new(Vec::new()));
        let sock = stand_in_keeper(&dir, Takes::Refuses, ops.clone());
        let sup = Supervisor::default();
        *sup.inner.lock().unwrap() = Choice::Keeper;
        *sup.keeper.lock().unwrap() = Some(Arc::new(link_to(&sock)));
        let e = sup.before_relaunch().unwrap_err();
        assert!(e.starts_with("Not relaunched: another stop is under way"), "{e}");
        assert!(!e.contains("background mode"), "{e}");
        let asked: Vec<String> = ops.lock().unwrap().iter().filter(|op| *op != "status").cloned().collect();
        assert_eq!(asked, ["stop forUpdate"], "anything but the one stop for an update was asked");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_quit_while_the_keeper_is_on_its_way_out_is_refused_and_says_why() {
        let dir = scratch("leaving");
        let link = link_to(&dir.join("keeper.sock"));
        let mut leaving = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
        link.state.lock().unwrap().view.as_mut().unwrap().keeper.pid = leaving.id();
        let quit = link.stop();
        let _ = leaving.kill();
        let _ = leaving.wait();
        assert_eq!(quit, Err(QUIT_DURING_AN_UPDATE_STOP.into()));
        assert!(!link.shutting_down(), "the window stopped attaching after a quit that did not happen");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_restart_into_this_build_stops_the_keeper_for_an_update_when_it_can() {
        for (stops_for_update, sent) in [(true, "stop forUpdate"), (false, "stop")] {
            let dir = scratch(&format!("restart-{stops_for_update}"));
            let ops = Arc::new(Mutex::new(Vec::new()));
            let sock = stand_in_keeper(&dir, Takes::StopsIn(0), ops.clone());
            let link = link_to(&sock);
            link.state.lock().unwrap().view.as_mut().unwrap().stops_for_update = stops_for_update;
            assert_eq!(link.restart_keeper(), Ok(()));
            assert_eq!(*ops.lock().unwrap(), [sent]);
            assert!(!link.shutting_down(), "the window stopped attaching, so no keeper of its build would start");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn quitting_under_a_keeper_only_detaches_asking_the_keeper_nothing_and_waiting_for_nothing() {
        let dir = scratch("detach");
        let sock = dir.join("keeper.sock");
        let listener = UnixListener::bind(&sock).unwrap();
        let answering = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut window_end = BufReader::new(stream.try_clone().unwrap());
            let mut attach = String::new();
            window_end.read_line(&mut attach).unwrap();
            (&stream).write_all(b"{\"ok\":true}\n").unwrap();
            (listener, stream, window_end)
        });
        let (_, attached) = client::attach(&sock, None, |_| {}, || {}).unwrap();
        let (listener, _stream, mut window_end) = answering.join().unwrap();
        let link = Arc::new(link_to(&sock));
        link.state.lock().unwrap().attached = Some(attached);
        let sup = Supervisor::default();
        *sup.inner.lock().unwrap() = Choice::Keeper;
        *sup.keeper.lock().unwrap() = Some(link.clone());
        let asked_at = Instant::now();
        sup.shutdown();
        assert!(asked_at.elapsed() < Duration::from_millis(500), "the quit waited on the keeper");
        let mut after = String::new();
        assert!(matches!(window_end.read_line(&mut after), Ok(0)), "the window is still attached: {after:?}");
        listener.set_nonblocking(true).unwrap();
        assert!(listener.accept().is_err_and(|e| e.kind() == std::io::ErrorKind::WouldBlock), "the quit asked the keeper something");
        assert!(link.shutting_down(), "the window would attach again behind the quit");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_quit_the_keeper_refuses_leaves_the_window_attaching() {
        let dir = scratch("unreachable");
        let sock = stand_in_keeper(&dir, Takes::Refuses, Arc::default());
        let link = link_to(&sock);
        assert!(link.stop().is_err());
        assert!(!link.shutting_down(), "the window stopped attaching after a quit that did not happen");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_quit_with_the_keeper_already_gone_goes_on() {
        let dir = scratch("gone");
        let link = link_to(&dir.join("keeper.sock"));
        assert_eq!(link.stop(), Ok(()));
        assert!(link.shutting_down(), "the window would start a keeper behind the quit");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_quit_during_the_stop_for_an_update_is_refused_and_the_relaunch_goes_on() {
        let dir = scratch("quit");
        let ops = Arc::new(Mutex::new(Vec::new()));
        let sock = stand_in_keeper(&dir, Takes::StopsIn(1), ops.clone());
        let link = Arc::new(link_to(&sock));
        let applying = {
            let link = link.clone();
            std::thread::spawn(move || link.stop_for_update())
        };
        crate::host_proc::wait_until(Duration::from_secs(5), || ops.lock().unwrap().iter().any(|op| op == "stop forUpdate"));
        let asked_at = Instant::now();
        assert_eq!(link.stop(), Err(QUIT_DURING_AN_UPDATE_STOP.into()));
        assert!(asked_at.elapsed() < Duration::from_millis(500), "the quit waited for the stop");
        assert_eq!(applying.join().unwrap(), Ok(()), "the relaunch was called off");
        assert!(link.shutting_down(), "the window would start a keeper of its own build behind the relaunch");
        assert_eq!(ops.lock().unwrap().iter().filter(|op| *op == "stop").count(), 0, "a plain stop went to a keeper on its way out");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
