mod host;
mod push;
mod start;
mod windows;

use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Seek, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::accept::{self, AcceptErrors};
use super::{content, limited, window_peer};
use super::client::{self, json_line, read_line};
use super::front_door::{self, FrontDoor};
use super::source::{self, BuildSource, Settings};
use super::{
    idle_decision, idle_limit, socket_path, stop_on_detach, IdleInput, KeeperInfo, KeeperView, EXIT_ALREADY_RUNNING,
    KEEPER_PROTOCOL, REATTACH_GRACE,
};

use crate::host_proc::{self, HostInfo, HostLaunch, HostStatus, LaunchError, Launcher, StatusSink, Supervisor};
use crate::os;

pub use self::start::{parse_args, run, Options};
pub(super) use self::host::{launcher, sink};
#[cfg(test)]
use self::start::{a_socket_path_this_system_can_bind, bind_for_this_user_only_with_no_moment_open_to_others, missing_option, own_build, EXIT_NO_SOCKET, EXIT_NO_TAKE_OVER, EXIT_USAGE};
pub(super) use self::windows::WINDOW_WRITE_TIMEOUT;
#[cfg(test)]
use self::windows::add_test_window;
use super::{data_dir, prepare_default_dir};
#[cfg(test)]
use self::host::*;
use self::windows::*;

pub(super) struct State {
    pub(super) status: HostStatus,
    pub(super) source: Option<BuildSource>,
    pub(super) desired: BuildSource,
    pub(super) subscribers: Vec<Window>,
    pub(super) next_id: u64,
    pub(super) attached: usize,
    pub(super) ever_attached: bool,
    pub(super) last_detach: Instant,
    pub(super) busy: bool,
    pub(super) last_busy: Instant,
    pub(super) settings: Settings,
    pub(super) stopping: bool,
    pub(super) host_stops_for_update: bool,
    pub(super) reattach_until: Option<Instant>,
    pub(super) known_windows: Vec<window_peer::Attached>,
}

impl State {
    pub(super) fn new(desired: BuildSource, settings: Settings) -> State {
        let now = Instant::now();
        State {
            status: HostStatus::Starting,
            source: None,
            desired,
            subscribers: Vec::new(),
            next_id: 1,
            attached: 0,
            ever_attached: false,
            last_detach: now,
            busy: false,
            last_busy: now,
            settings,
            stopping: false,
            host_stops_for_update: false,
            reattach_until: None,
            known_windows: Vec::new(),
        }
    }

    fn count_window(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.attached += 1;
        self.ever_attached = true;
        id
    }

    fn remove_window(&mut self, id: u64) {
        self.subscribers.retain(|w| {
            if w.id == id {
                w.push.close();
            }
            w.id != id
        });
    }

    pub(super) fn reattaching(&self, now: Instant) -> bool {
        self.reattach_until.is_some_and(|u| now < u)
    }
}

pub(super) struct Window {
    pub(super) id: u64,
    pub(super) full: bool,
    pub(super) peer: Option<window_peer::Attached>,
    pub(super) push: Arc<push::Pusher>,
}

impl Window {
    fn start(k: &Arc<Keeper>, id: u64, stream: UnixStream, full: bool, peer: Option<window_peer::Attached>) -> Option<Window> {
        let k2 = k.clone();
        let on_fail = move |e: &std::io::Error| {
            log(&format!("window {id} stopped taking its status ({e}); closing its connection"));
            if let Ok(mut st) = k2.state.lock() {
                if st.subscribers.iter().any(|w| w.id == id) {
                    st.subscribers.retain(|w| w.id != id);
                    st.reattach_until = Some(Instant::now() + REATTACH_GRACE);
                }
            }
        };
        let stream = Arc::new(stream);
        match push::Pusher::start(stream.clone(), on_fail) {
            Ok(push) => {
                let peer = if full { peer } else { None };
                Some(Window { id, full, peer, push })
            }
            Err(e) => {
                log(&format!("could not start a writer for window {id} ({e}); closing its connection"));
                let _ = stream.shutdown(std::net::Shutdown::Both);
                None
            }
        }
    }
}

pub(super) struct Keeper {
    pub(super) data: PathBuf,
    pub(super) sock: PathBuf,
    pub(super) info: KeeperInfo,
    pub(super) sup: Supervisor,
    pub(super) door: FrontDoor,
    pub(super) copies: source::Copies,
    pub(super) origin: content::Origin,
    pub(super) state: Mutex<State>,
    pub(super) idle: Duration,
    pub(super) started: Instant,
    pub(super) _lock: File,
    pub(super) listener: UnixListener,
}

pub(super) fn serve(k: Arc<Keeper>) -> i32 {
    let host = k.clone();
    os::on_system_stop(move || {
        log("stopped by the system: telling the host");
        let _ = host.sup.send_line(host_proc::SYSTEM_ENDING_LINE);
    });
    spawn_idle_watch(k.clone());
    accept_loop(&k);
    0
}

fn accept_loop(k: &Arc<Keeper>) {
    let mut errors = AcceptErrors::new(log);
    loop {
        match k.listener.accept() {
            Ok((stream, _)) => {
                errors.accepted();
                let k2 = k.clone();
                if let Err(e) = accept::spawn_without_panicking("keeper-request", move || handle(k2, stream)) {
                    log(&format!("could not start a thread for a request: {e}"));
                }
            }
            Err(e) => thread::sleep(errors.failed(&e)),
        }
    }
}

pub(super) fn log(msg: &str) {
    eprintln!("[keeper] {msg}");
}

impl Keeper {
    pub(super) fn window_exes(&self) -> Vec<PathBuf> {
        let mut bundles: Vec<String> = self.info.build.iter().filter_map(|b| b.bundle_path.clone()).collect();
        if let Ok(st) = self.state.lock() {
            bundles.extend(st.source.iter().chain(std::iter::once(&st.desired)).filter_map(|b| b.bundle_path.clone()));
        }
        let own = std::env::current_exe().ok();
        let beside = if self.origin.dir().is_some() { None } else { own.as_deref() };
        window_peer::accepted_windows(beside, &bundles)
    }

    pub(super) fn is_window(&self, stream: &UnixStream) -> bool {
        window_peer::is_window(stream, &self.window_exes())
    }

    pub(super) fn judge_window(&self, stream: &UnixStream) -> Result<(), String> {
        window_peer::judge(stream, &self.window_exes())
    }

    pub(super) fn judge_attaching(&self, stream: &UnixStream) -> Result<(window_peer::Taken, Option<window_peer::Attached>), String> {
        let (by_path, peer) = window_peer::judge_path_of(|| window_peer::attached(stream), || self.judge_window(stream));
        let running = |w: &window_peer::Attached| crate::os::process_started(w.pid).ok() == Some(w.started);
        match self.state.lock() {
            Ok(mut st) => window_peer::judge_attaching(by_path, peer, &mut st.known_windows, running).map(|t| (t, peer)),
            Err(_) => by_path.map(|()| (window_peer::Taken::ByPath, peer)),
        }
    }

    pub(super) fn may_tell_system_ending(&self, stream: &UnixStream) -> bool {
        self.judge_window_for_update(stream).is_ok() || self.is_window(stream)
    }

    pub(super) fn judge_window_for_update(&self, stream: &UnixStream) -> Result<(), String> {
        window_peer::judge_for_update(stream, &self.attached_windows())
    }

    pub(super) fn attached_windows(&self) -> Vec<window_peer::Attached> {
        self.state.lock().map(|st| st.subscribers.iter().filter_map(|w| w.peer).collect()).unwrap_or_default()
    }

    pub(super) fn view(&self, st: &State, full: bool) -> KeeperView {
        let status = match &st.status {
            HostStatus::Ready(info) if !full => HostStatus::Ready(HostInfo { port: info.port, token: limited::limited_token(&info.token) }),
            other => other.clone(),
        };
        KeeperView {
            keeper: self.info.clone(),
            status,
            host_pid: self.sup.pid(),
            source: st.source.clone(),
            background: st.settings.background,
            attached: st.attached,
            busy: st.busy,
            rights: Some(if full { "full" } else { "limited" }.to_string()),
            stops_for_update: st.host_stops_for_update,
        }
    }

    pub(super) fn broadcast(&self, st: &mut State) {
        let full = json_line(&json!({ "event": "status", "view": self.view(st, true) }));
        let limited = json_line(&json!({ "event": "status", "view": self.view(st, false) }));
        for w in &st.subscribers {
            w.push.status(if w.full { full.clone() } else { limited.clone() });
        }
    }

    pub(super) fn write_state_file(&self) {
        let Ok(st) = self.state.lock() else { return };
        let body = json!({
            "pid": self.info.pid,
            "protocol": self.info.protocol,
            "version": self.info.version,
            "build": self.info.build,
            "startedAt": self.info.started_at,
            "socket": self.sock,
            "background": st.settings.background,
            "host": {
                "state": match &st.status {
                    HostStatus::Starting => "starting",
                    HostStatus::Ready(_) => "ready",
                    HostStatus::Restarting { .. } => "restarting",
                    HostStatus::Failed { .. } => "failed",
                },
                "pid": self.sup.pid(),
                "source": st.source,
            },
            "frontDoor": self.door.url(),
        });
        drop(st);
        let _ = source::write_private(&self.data.join("keeper.json"), &serde_json::to_vec_pretty(&body).unwrap_or_default());
    }

    fn shutdown(self: &Arc<Self>, reason: &str) {
        {
            let Ok(mut st) = self.state.lock() else { return };
            if st.stopping {
                return;
            }
            st.stopping = true;
        }
        log(&format!("stopping: {reason}"));
        let _ = fs::remove_file(&self.sock);
        self.sup.stop_by_line(host_proc::STOP_LINE, host_proc::STOP_WAIT);
        let _ = fs::remove_file(self.data.join("keeper.json"));
        log(&format!("stopped (pid {})", self.info.pid));
        std::process::exit(0);
    }

    pub(super) fn stop_for_update(self: &Arc<Self>, stream: &mut UnixStream, window: Result<(), String>, wait: Duration) -> bool {
        {
            let Ok(mut st) = self.state.lock() else { return false };
            if let Some(why) = stop_for_update_refusal(&st, window.is_ok()) {
                drop(st);
                if let Err(not) = &window {
                    log(&format!("refused a stop for an update to a process that is not a Centralu window: {not}"));
                }
                reply(stream, &json!({ "ok": false, "error": why }));
                return false;
            }
            st.stopping = true;
        }
        log("stopping for an update: the host lists what it ends for the next one");
        let _ = fs::remove_file(&self.sock);
        self.sup.stop_for_update(wait);
        let _ = fs::remove_file(self.data.join("keeper.json"));
        reply(stream, &json!({ "ok": true }));
        log(&format!("stopped for an update (pid {})", self.info.pid));
        true
    }
}

pub(super) const NOT_A_WINDOW: &str = "window_only: only a Centralu window attached to this keeper can stop it for an update; if this is Centralu's window and an update was installed while it ran, quit Centralu and open it again to finish the update";

pub(super) fn stop_for_update_refusal(st: &State, window: bool) -> Option<&'static str> {
    if !window {
        Some(NOT_A_WINDOW)
    } else if st.stopping {
        Some("Centralu is already stopping (a quit, or another update); open it again once it has")
    } else if !st.host_stops_for_update {
        Some("the agent host is not up to be stopped for the update (it is starting or restarting); try again in a moment")
    } else {
        None
    }
}

pub(super) fn spawn_idle_watch(k: Arc<Keeper>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(1));
        let reason = {
            let Ok(st) = k.state.lock() else { return };
            let now = Instant::now();
            idle_decision(
                IdleInput {
                    background: st.settings.background,
                    attached: st.attached,
                    ever_attached: st.ever_attached,
                    busy: st.busy,
                    stopping: st.stopping,
                    since_start: now.duration_since(k.started),
                    since_detach: now.duration_since(st.last_detach),
                    since_busy: now.duration_since(st.last_busy),
                    window_expected: st.reattaching(now),
                },
                k.idle,
            )
        };
        if let Some(reason) = reason {
            k.shutdown(reason);
        }
    });
}

pub(in crate::keeper) fn exit_after_stop() -> ! {
    #[cfg(test)]
    panic!("the keeper would exit here");
    #[cfg(not(test))]
    std::process::exit(0)
}

pub(super) const KEEPER_STOPPING: &str = "the keeper is stopping";
pub(super) const GONE: &str = "gone: this keeper runs one build for its whole life and no longer switches builds; quit Centralu completely and open it again to run another build";

const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(5);

fn reply(stream: &mut UnixStream, v: &Value) {
    let _ = stream.write_all(&json_line(v));
}

#[cfg(test)]
pub(super) const OPS: &[&str] = &["status", "attach", "children", "stop", "system_ending", "switch", "upgrade", "restart", "settings", "set_background"];

fn handle(k: Arc<Keeper>, mut stream: UnixStream) {
    if !accept::from_this_user(&stream, log) {
        return;
    }
    let _ = stream.set_read_timeout(Some(REQUEST_READ_TIMEOUT));
    let _ = stream.set_write_timeout(Some(WINDOW_WRITE_TIMEOUT));
    let Ok(read_half) = stream.try_clone() else { return };
    let mut reader = BufReader::new(read_half);
    let req: Value = match read_line(&mut reader) {
        Ok(Some(l)) => match serde_json::from_str(&l) {
            Ok(v) => v,
            Err(e) => return reply(&mut stream, &json!({ "ok": false, "error": format!("not JSON: {e}") })),
        },
        _ => return,
    };
    let op = req.get("op").and_then(Value::as_str).unwrap_or("");
    match op {
        "status" => {
            let full = k.is_window(&stream);
            let view = k.state.lock().map(|st| k.view(&st, full)).ok();
            reply(&mut stream, &json!({ "ok": true, "view": view }));
        }
        "attach" => attach(k, stream, reader, &req),
        "children" => reply(&mut stream, &json!({ "ok": true, "children": [] })),
        "stop" if req.get("forUpdate").and_then(Value::as_bool) == Some(true) => {
            let window = k.judge_window_for_update(&stream);
            if k.stop_for_update(&mut stream, window, host_proc::STOP_FOR_UPDATE_WAIT) {
                drop(stream);
                exit_after_stop();
            }
        }
        "stop" => {
            reply(&mut stream, &json!({ "ok": true }));
            drop(stream);
            k.shutdown("asked to stop (Quit completely, or Restart completely)");
        }
        "system_ending" if !k.may_tell_system_ending(&stream) => {
            log("refused system_ending to a process that is not a Centralu window");
            reply(&mut stream, &json!({ "ok": false, "error": "window_only: only a Centralu window can tell the host the system is ending" }))
        }
        "system_ending" => {
            let cancelled = req.get("cancelled").and_then(Value::as_bool) == Some(true);
            let line = if cancelled { host_proc::SYSTEM_ENDING_CANCELLED_LINE } else { host_proc::SYSTEM_ENDING_LINE };
            match k.sup.send_line(line) {
                Ok(()) => reply(&mut stream, &json!({ "ok": true })),
                Err(e) => reply(&mut stream, &json!({ "ok": false, "error": format!("the host was not told: {e}") })),
            }
        }
        "switch" | "upgrade" => reply(&mut stream, &json!({ "ok": false, "error": GONE })),
        "restart" => {
            if k.state.lock().map(|st| st.stopping).unwrap_or(true) {
                return reply(&mut stream, &json!({ "ok": false, "error": KEEPER_STOPPING }));
            }
            let started = k.sup.restart(sink(&k), launcher(&k));
            reply(&mut stream, &json!({ "ok": true, "started": started }));
        }
        "settings" => {
            let background = k.state.lock().map(|st| st.settings.background).unwrap_or(false);
            reply(&mut stream, &json!({ "ok": true, "background": background }));
        }
        "set_background" => {
            let Some(on) = req.get("on").and_then(Value::as_bool) else {
                return reply(&mut stream, &json!({ "ok": false, "error": "set_background needs on: true|false" }));
            };
            if let Err(e) = source::save_background(&k.data, on) {
                return reply(&mut stream, &json!({ "ok": false, "error": format!("could not save the setting: {e}") }));
            }
            if let Ok(mut st) = k.state.lock() {
                st.settings.background = on;
                k.broadcast(&mut st);
            }
            k.write_state_file();
            log(&format!("background mode {}", if on { "on" } else { "off" }));
            reply(&mut stream, &json!({ "ok": true, "background": on }));
        }
        _ => reply(&mut stream, &json!({ "ok": false, "error": format!("unknown op {op:?}") })),
    }
}

#[cfg(test)]
mod tests;
