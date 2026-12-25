use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use centralu_keeper_core::serve_window::{self, FallbackSink, ServeChoice, ServeFallback, ServeHost, ServeSlot};
use centralu_keeper_core::start_plan::{self, Env, Facts, Host, Plan};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub use crate::host_proc::HostInfo;
use crate::host_proc::{self, HostLaunch, HostStatus, LaunchError, Launcher, StatusSink};

mod launch;
pub(crate) mod ending;
#[cfg(unix)]
mod link;
#[cfg(unix)]
mod relaunch;

use launch::direct_launcher;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostBuild {
    pub mode: &'static str,
    #[cfg(unix)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<crate::keeper::source::BuildSource>,
    #[cfg(unix)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<crate::keeper::source::BuildSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same_build: Option<bool>,
    #[cfg(unix)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keeper: Option<crate::keeper::source::BuildSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keeper_same_build: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stops_for_update: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    #[cfg(unix)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell: Option<crate::shell::Report>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelaunchInfo {
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bundle_path: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub restarts_host: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub idle_reported: bool,
}

#[derive(Clone, Default)]
pub struct Supervisor {
    inner: Arc<Mutex<Choice>>,
    direct: host_proc::Supervisor,
    serve: ServeSlot,
    data: Arc<Mutex<Option<PathBuf>>>,
    #[cfg(unix)]
    keeper: Arc<Mutex<Option<Arc<link::KeeperLink>>>>,
}

#[derive(Default, Clone, Copy, PartialEq)]
enum Choice {
    #[default]
    Undecided,
    Direct,
    #[cfg(unix)]
    Keeper,
}

struct TauriSink(AppHandle);

fn direct_sink(start: &Start, app: AppHandle) -> Arc<dyn StatusSink> {
    Arc::new(FallbackSink { inner: TauriSink(app), fallback: start.fallback.clone() })
}

impl StatusSink for TauriSink {
    fn status(&self, status: &HostStatus) {
        emit(&self.0, status);
    }
}

fn emit(app: &AppHandle, status: &HostStatus) {
    let _ = app.emit("host-status", status);
}

struct Start {
    plan: Plan,
    #[cfg_attr(not(unix), allow(dead_code))]
    facts: Facts,
    bundled: Option<PathBuf>,
    serve: Option<PathBuf>,
    fallback: Arc<ServeFallback>,
    #[cfg_attr(not(unix), allow(dead_code))]
    resources: Option<PathBuf>,
    refused_serve: Option<String>,
    host_cmd: Option<(String, Vec<String>)>,
}

struct Seen {
    facts: Facts,
    found: Option<PathBuf>,
    serve: Option<PathBuf>,
    resources: Option<PathBuf>,
}

fn look(app: &AppHandle) -> Seen {
    let resources = app.path().resource_dir().ok();
    let found = resources.as_ref().map(|d| d.join("resources/host")).filter(|p| p.join("main.mjs").exists());
    let serve = centralu_keeper_core::os::serve_launcher();
    Seen { facts: Facts::window(Env::current(), found.is_some(), serve.is_some()), found, serve, resources }
}

impl Seen {
    fn asks_the_launcher(&self) -> bool {
        start_plan::plan(&self.facts).host == Some(Host::Serve)
    }
}

fn start_plan(seen: Seen) -> Start {
    let asks_the_launcher = seen.asks_the_launcher();
    let Seen { mut facts, found, serve, resources } = seen;
    let mut refused_serve = None;
    if asks_the_launcher {
        let choice = match (&serve, &found) {
            (Some(launcher), Some(host_dir)) => {
                let line = serve_window::ask_connection(launcher, serve_window::ASK_TIMEOUT).and_then(|o| serve_window::parse_connection_line(&o));
                serve_window::choose(line.as_ref(), serve_window::bundle_info(host_dir).as_ref())
            }
            _ => ServeChoice::NoAnswer,
        };
        eprintln!("[window] {}", choice.text());
        facts.serve_usable = choice == ServeChoice::Use;
        if let ServeChoice::TooOld { serve, .. } = choice {
            refused_serve = Some(serve);
        }
    }
    let plan = start_plan::plan(&facts);
    Start {
        bundled: found.filter(|_| !plan.dev),
        serve: serve.filter(|_| plan.host == Some(Host::Serve)),
        fallback: Arc::new(ServeFallback::default()),
        plan,
        facts,
        resources,
        refused_serve,
        host_cmd: host_proc::host_cmd_override(),
    }
}

fn off_this_thread_if(slow: bool, work: impl FnOnce() + Send + 'static) {
    if slow {
        std::thread::spawn(work);
    } else {
        work();
    }
}

pub const PAGE_STEPS: [&str; 6] = ["page opened", "its code ran", "host's address", "fonts read", "connected", "lists read"];

static HOST_AT: std::sync::OnceLock<std::time::Duration> = std::sync::OnceLock::new();
static SETUP_AT: std::sync::OnceLock<std::time::Duration> = std::sync::OnceLock::new();

fn set_to_now(at: &std::sync::OnceLock<std::time::Duration>) {
    if let Ok(ran) = centralu_keeper_core::os::running_for() {
        let _ = at.set(ran);
    }
}

pub fn window_is_set_up() {
    set_to_now(&SETUP_AT);
}

fn first_screen_line(ran: u128, [host, setup]: [Option<u128>; 2], ago: [u32; PAGE_STEPS.len()]) -> String {
    let shell = [("host asked for", host), ("window set up", setup)].into_iter().filter_map(|(step, at)| Some((step, at?)));
    let page = PAGE_STEPS.iter().zip(ago).map(|(step, ago)| (*step, ran.saturating_sub(ago.into())));
    let steps: Vec<String> = shell.chain(page).map(|(step, at)| format!("{step} {at}")).collect();
    format!("first screen {ran} ms after the window's process started: {}", steps.join(", "))
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    fn choice(&self) -> Choice {
        self.inner.lock().map(|c| *c).unwrap_or(Choice::Undecided)
    }

    fn remember_serve(&self, start: &Start) {
        self.serve.remember(start.serve.clone().map(|launcher| ServeHost::new(launcher, start.fallback.clone())));
    }

    pub fn info(&self) -> Option<HostInfo> {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link().ok().and_then(|l| l.info()),
            _ => self.direct.info(),
        }
    }

    pub fn last_error(&self) -> Option<String> {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link().ok().and_then(|l| l.last_error()),
            _ => self.direct.last_error(),
        }
    }

    pub fn store_work(&self) -> Option<host_proc::store_work::StoreWork> {
        let data = self.data.lock().ok()?.clone()?;
        host_proc::store_work::read(&data)
    }

    pub fn log_first_screen(&self, ago: [u32; PAGE_STEPS.len()]) {
        use centralu_keeper_core::os;
        static ONCE_PER_WINDOW: std::sync::Once = std::sync::Once::new();
        ONCE_PER_WINDOW.call_once(|| {
            let data = self.data.lock().ok().and_then(|d| d.clone());
            if let (Some(data), Ok(ran)) = (data, os::running_for()) {
                os::log_window(&data, &first_screen_line(ran.as_millis(), [&HOST_AT, &SETUP_AT].map(|at| at.get().map(|d| d.as_millis())), ago));
            }
        });
    }

    pub fn start(&self, app: AppHandle) {
        set_to_now(&HOST_AT);
        let seen = look(&app);
        let me = self.clone();
        off_this_thread_if(seen.asks_the_launcher(), move || me.start_as_planned(start_plan(seen), app));
    }

    fn start_as_planned(&self, start: Start, app: AppHandle) {
        self.remember_serve(&start);
        if let Ok(mut d) = self.data.lock() {
            *d = Some(centralu_keeper_core::data_folder::data_dir_with(start.plan.dev || std::env::var("CC_DEV").as_deref() == Ok("1")));
        }
        #[cfg(unix)]
        {
            relaunch::remember(start.bundled.clone().filter(|_| start.plan.host == Some(Host::Bundle)), &app.package_info().version.to_string());
            if start.plan.mode.keeper() {
                if let Ok(mut c) = self.inner.lock() {
                    *c = Choice::Keeper;
                }
                let link = Arc::new(link::KeeperLink::new(start.facts, start.bundled, start.resources, app.package_info().version.to_string()));
                if let Ok(mut k) = self.keeper.lock() {
                    *k = Some(link.clone());
                }
                link.start(app);
                return;
            }
        }
        if let Ok(mut c) = self.inner.lock() {
            *c = Choice::Direct;
        }
        self.direct.start(direct_sink(&start, app), direct_launcher(&start));
    }

    pub fn restart(&self, app: AppHandle) -> bool {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link().ok().map(|l| l.restart(app)).unwrap_or(false),
            _ => {
                let start = start_plan(look(&app));
                self.remember_serve(&start);
                self.direct.restart(direct_sink(&start, app), direct_launcher(&start))
            }
        }
    }

    pub fn shutdown(&self) {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => {
                if let Ok(l) = self.link() {
                    l.detach();
                }
            }
            _ => self.direct.shutdown(),
        }
    }

    pub fn build(&self) -> HostBuild {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link().ok().map(|l| l.build()).unwrap_or_default(),
            _ => HostBuild { mode: if self.serve.serving() { "serve" } else { "direct" }, ..Default::default() },
        }
    }

    pub fn background(&self) -> Result<bool, String> {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link()?.background(),
            _ => Err("background mode needs the keeper, which this build does not use".into()),
        }
    }

    #[cfg_attr(not(unix), allow(unused_variables))]
    pub fn set_background(&self, on: bool) -> Result<bool, String> {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link()?.set_background(on),
            _ => Err("background mode needs the keeper, which this build does not use".into()),
        }
    }

    pub fn relaunch_info(&self) -> RelaunchInfo {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link().ok().map(|l| l.relaunch_info()).unwrap_or_else(|| RelaunchInfo {
                reason: Some("not attached to the background keeper".into()),
                ..Default::default()
            }),
            #[cfg(unix)]
            Choice::Direct if centralu_keeper_core::os::RELAUNCH_WITHOUT_KEEPER => relaunch::direct_info(),
            _ => RelaunchInfo::default(),
        }
    }

    pub fn stop_host_for_update(&self) -> bool {
        if self.choice() != Choice::Direct {
            return false;
        }
        self.direct.stop_for_update(host_proc::STOP_FOR_UPDATE_WAIT);
        true
    }

    pub fn before_relaunch(&self) -> Result<(), String> {
        if self.stop_host_for_update() {
            return Ok(());
        }
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => {
                let link = self.link().map_err(|e| format!("Not relaunched: {e}."))?;
                if let Some(why) = link.update_stop().refusal() {
                    return Err(format!("Not relaunched: {why}"));
                }
                link.stop_for_update().map_err(|e| format!("Not relaunched: {e}."))
            }
            _ => Err("Not relaunched: the host is not held by a keeper in this build.".into()),
        }
    }

    pub fn stop_agents(&self) -> Result<(), String> {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link()?.stop(),
            _ => self.serve.stop(),
        }
    }

    pub fn restart_keeper(&self) -> Result<(), String> {
        match self.choice() {
            #[cfg(unix)]
            Choice::Keeper => self.link()?.restart_keeper(),
            _ => Err("the host is not held by a keeper in this build".into()),
        }
    }

    #[cfg(unix)]
    fn link(&self) -> Result<Arc<link::KeeperLink>, String> {
        self.keeper.lock().ok().and_then(|k| k.clone()).ok_or_else(|| "not attached to a keeper".to_string())
    }
}




#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_direct_path_stays_the_default_for_debug_builds() {
        if cfg!(debug_assertions) && std::env::var("CC_USE_KEEPER").is_err() && std::env::var("CC_HOST_CMD").is_err() {
            assert!(!start_plan::plan(&Facts::window(Env::current(), true, false)).mode.keeper());
        }
    }

    #[test]
    fn the_first_screen_says_when_each_step_before_it_was() {
        assert_eq!(
            first_screen_line(4681, [Some(90), Some(640)], [4000, 3700, 1800, 3400, 780, 300]),
            "first screen 4681 ms after the window's process started: host asked for 90, window set up 640, page opened 681, its code ran 981, host's address 2881, fonts read 1281, connected 3901, lists read 4381"
        );
        assert!(first_screen_line(100, [None, None], [200, 90, 60, 50, 40, 10]).ends_with("started: page opened 0, its code ran 10, host's address 40, fonts read 50, connected 60, lists read 90"));
    }

    #[test]
    fn only_a_window_with_an_installed_serve_asks_its_launcher() {
        use centralu_keeper_core::start_plan::{Build, Os};
        let asks = |os, serve_usable| {
            let facts = Facts { os, build: Build::Release, ..Facts::window(Env::default(), true, serve_usable) };
            Seen { facts, found: None, serve: None, resources: None }.asks_the_launcher()
        };
        assert!(asks(Os::Windows, true));
        assert!(!asks(Os::Windows, false) && !asks(Os::MacOs, true) && !asks(Os::Linux, true));
    }

    #[test]
    fn a_slow_question_does_not_hold_the_thread_that_asks_it() {
        use std::{sync::mpsc, thread::current, time::Duration};
        let asker = current().id();
        for slow in [true, false] {
            let (goes_on, held) = mpsc::channel::<()>();
            let (tell, told) = mpsc::channel();
            let limit = Duration::from_secs(if slow { 30 } else { 0 });
            off_this_thread_if(slow, move || tell.send((current().id() != asker, held.recv_timeout(limit).is_ok())).unwrap());
            let _ = goes_on.send(());
            assert_eq!(told.recv_timeout(Duration::from_secs(60)), Ok((slow, slow)));
        }
    }

    #[test]
    fn a_host_asked_for_after_the_window_was_shut_down_is_not_started() {
        struct Quiet;
        impl StatusSink for Quiet {
            fn status(&self, _: &HostStatus) {}
        }
        let sup = Supervisor::new();
        sup.shutdown();
        assert!(!sup.direct.start(Arc::new(Quiet), Arc::new(|| Err(LaunchError::Fatal("not asked for".into())))));
    }

    fn stopping_launcher() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("cc-supervisor-stop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("args.txt");
        let _ = std::fs::remove_file(&marker);
        let answer = r#"{"v":1,"stop":{"ok":true,"wasRunning":true}}"#;
        let launcher = if cfg!(windows) {
            let p = dir.join("centralu.cmd");
            std::fs::write(&p, format!("@echo off\r\necho %* > \"{}\"\r\necho {answer}\r\n", marker.display())).unwrap();
            p
        } else {
            let p = dir.join("centralu");
            std::fs::write(&p, format!("#!/bin/sh\necho \"$@\" > '{}'\necho '{answer}'\n", marker.display())).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            p
        };
        (launcher, marker)
    }

    #[test]
    fn a_window_on_the_serve_host_reports_it_and_quit_completely_stops_it() {
        let (launcher, marker) = stopping_launcher();
        let fallback = Arc::new(ServeFallback::default());
        fallback.next();
        fallback.ready();
        let sup = Supervisor::new();
        assert_eq!(sup.build().mode, "direct");
        assert!(sup.stop_agents().is_ok());
        assert!(!marker.exists(), "a window with a host of its own runs nothing through serve");

        sup.serve.remember(Some(ServeHost::new(launcher, fallback)));
        assert_eq!(sup.build().mode, "serve");
        assert!(sup.stop_agents().is_ok());
        assert!(marker.exists(), "Quit completely ran the launcher's serve --stop");
    }

    #[test]
    fn a_supervisor_that_never_started_reports_direct_mode() {
        let sup = Supervisor::new();
        assert_eq!(sup.build().mode, "direct");
        assert!(sup.background().is_err(), "background mode is only offered with a keeper");
        assert!(sup.stop_agents().is_ok(), "quitting in direct mode already stops the agents");
    }
}
