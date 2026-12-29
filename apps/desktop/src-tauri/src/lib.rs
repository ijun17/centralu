use centralu_keeper_core::host_proc;
#[cfg(unix)]
pub use centralu_keeper_core::keeper;
mod ide;
mod os_integration;
mod path_safety;
mod quit;
#[allow(dead_code)]
mod refusal;
#[cfg(unix)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod shell;
mod sidecar;

use os_integration::*;
use quit::*;
use sidecar::{HostBuild, HostInfo, RelaunchInfo, Supervisor};

pub fn is_keeper(args: &[String]) -> bool {
    #[cfg(unix)]
    {
        keeper::is_keeper_invocation(args)
    }
    #[cfg(not(unix))]
    {
        let _ = args;
        false
    }
}

pub fn run_keeper(args: &[String]) -> i32 {
    #[cfg(unix)]
    {
        keeper::exe::run_from_window(args)
    }
    #[cfg(not(unix))]
    {
        let _ = args;
        eprintln!("the keeper needs a unix socket and is not available on this platform");
        2
    }
}
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

#[tauri::command]
fn host_info(sup: State<'_, Supervisor>) -> Option<HostInfo> {
    sup.info()
}

#[tauri::command]
fn host_error(sup: State<'_, Supervisor>) -> Option<String> {
    sup.last_error()
}

#[tauri::command]
fn host_store_work(sup: State<'_, Supervisor>) -> Option<centralu_keeper_core::host_proc::store_work::StoreWork> {
    sup.store_work()
}

#[tauri::command]
fn first_screen_shown(sup: State<'_, Supervisor>, ago: [u32; sidecar::PAGE_STEPS.len()]) {
    sup.log_first_screen(ago);
}

#[tauri::command]
fn host_build(sup: State<'_, Supervisor>) -> HostBuild {
    sup.build()
}

async fn off_main_thread<T: Send + 'static>(app: AppHandle, work: impl FnOnce(AppHandle) -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(app)).await.map_err(|e| format!("the request to the keeper did not finish: {e}"))
}

#[tauri::command]
async fn background_mode(app: AppHandle) -> Result<bool, String> {
    off_main_thread(app, |app| app.state::<Supervisor>().background()).await?
}

#[tauri::command]
async fn set_background_mode(app: AppHandle, on: bool) -> Result<bool, String> {
    off_main_thread(app, move |app| app.state::<Supervisor>().set_background(on)).await?
}

#[tauri::command]
async fn quit_and_stop_agents(app: AppHandle) -> Result<(), String> {
    off_main_thread(app, |app| {
        app.state::<Supervisor>().stop_agents()?;
        app.state::<QuitApproved>().0.store(true, std::sync::atomic::Ordering::SeqCst);
        app.exit(0);
        Ok(())
    })
    .await?
}

#[tauri::command]
async fn restart_keeper(app: AppHandle) -> Result<(), String> {
    off_main_thread(app, |app| app.state::<Supervisor>().restart_keeper()).await?
}

#[tauri::command]
fn relaunch_info(sup: State<'_, Supervisor>) -> RelaunchInfo {
    sup.relaunch_info()
}

#[tauri::command]
async fn apply_update_relaunch(app: AppHandle) -> Result<(), String> {
    off_main_thread(app, |app| {
        let sup = app.state::<Supervisor>();
        let info = sup.relaunch_info();
        if !info.ready {
            return Err(info.reason.unwrap_or_else(|| "relaunching would not start the new version".into()));
        }
        sup.before_relaunch()?;
        app.state::<QuitApproved>().0.store(true, std::sync::atomic::Ordering::SeqCst);
        app.request_restart();
        Ok(())
    })
    .await?
}

#[tauri::command]
async fn restart_host(app: AppHandle) -> bool {
    off_main_thread(app, |app| app.state::<Supervisor>().restart(app.clone())).await.unwrap_or(false)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn working_dir_away_from(cwd: &std::path::Path, exe_dir: &std::path::Path, home: Option<std::path::PathBuf>) -> Option<std::path::PathBuf> {
    if cwd.starts_with(exe_dir) {
        home
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
fn leave_app_folder() {
    let (Ok(cwd), Ok(exe)) = (std::env::current_dir(), std::env::current_exe()) else { return };
    let Some(exe_dir) = exe.parent() else { return };
    let home = centralu_keeper_core::os::home().map(std::path::PathBuf::from);
    if let Some(to) = working_dir_away_from(&cwd, exe_dir, home) {
        if let Err(e) = std::env::set_current_dir(&to) {
            eprintln!("[startup] could not leave the app folder for {}: {e}", to.display());
        }
    }
}

#[cfg(test)]
mod keeper_command_tests {
    const WAITS_ON_KEEPER: [&str; 6] = [
        ".background(",
        ".set_background(",
        ".stop_agents(",
        ".restart_keeper(",
        ".before_relaunch(",
        ".restart(",
    ];

    #[test]
    fn a_command_that_waits_on_the_keeper_runs_off_the_main_thread() {
        let src = include_str!("lib.rs");
        let commands = src.split("#[cfg(test)]").next().unwrap();
        let mut checked = 0;
        for chunk in commands.split("#[tauri::command").skip(1) {
            let body = &chunk[..chunk.find("\n}\n").unwrap_or(chunk.len())];
            let name = body.split_once("fn ").and_then(|(_, r)| r.split_once('(')).map(|(n, _)| n).unwrap_or("?");
            if WAITS_ON_KEEPER.iter().any(|c| body.contains(c)) {
                checked += 1;
                assert!(body.contains("async fn ") && body.contains("off_main_thread("), "the command `{name}` waits on the keeper on the main thread");
            }
        }
        assert!(checked >= 6, "only {checked} commands that wait on the keeper were found");
    }
}

#[cfg(test)]
mod host_status_tests {
    #[test]
    fn host_status_is_only_ever_sent_a_status() {
        let mut sends = 0;
        for (file, src) in [("lib.rs", include_str!("lib.rs")), ("sidecar/mod.rs", include_str!("sidecar/mod.rs"))] {
            for (i, _) in src.match_indices(".emit(\"host-status\",") {
                let arg = src[i..].split_once(',').map(|(_, rest)| rest.trim_start()).unwrap_or("");
                assert!(!arg.starts_with('"'), "{file}: {}", src[i..].lines().next().unwrap());
                sends += 1;
            }
        }
        assert_eq!(sends, 1, "the one send is `sidecar::emit`, which takes a `HostStatus`");
    }
}

fn exit_waits_for_the_persons_confirmation(code: Option<i32>, quit_approved: bool) -> bool {
    code.is_none() && !quit_approved
}

#[cfg(test)]
mod exit_tests {
    use super::exit_waits_for_the_persons_confirmation;

    fn body_of(src: &str, name: &str) -> String {
        let start = src.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no fn {name}"));
        let rest = &src[start..];
        rest[..rest.find("\n}\n").unwrap_or(rest.len())].to_string()
    }

    #[test]
    fn an_exit_the_app_asks_for_itself_such_as_the_update_relaunch_is_never_held() {
        assert!(!exit_waits_for_the_persons_confirmation(Some(0), false));
        assert!(!exit_waits_for_the_persons_confirmation(Some(0), true));
    }

    #[test]
    fn a_persons_exit_waits_until_the_quit_is_confirmed() {
        assert!(exit_waits_for_the_persons_confirmation(None, false));
        assert!(!exit_waits_for_the_persons_confirmation(None, true));
    }

    #[test]
    fn the_update_relaunch_goes_through_the_exit_events_that_detach_the_host() {
        let body = body_of(include_str!("lib.rs"), "apply_update_relaunch");
        let goes_through_the_exit_events = [".request_", "restart()"].concat();
        let skips_the_exit_events = [".", "restart()"].concat();
        assert!(body.contains(&goes_through_the_exit_events), "{body}");
        assert!(!body.contains(&skips_the_exit_events), "{body}");
    }

    #[test]
    fn every_exit_the_app_asks_for_itself_is_approved_before_it_is_asked() {
        let exit = [".exit", "(0)"].concat();
        let relaunch = [".request_", "restart()"].concat();
        let approve = [".0.store", "(true"].concat();
        let mut checked = 0;
        for (file, src) in [("lib.rs", include_str!("lib.rs")), ("quit.rs", include_str!("quit.rs"))] {
            for call in [&exit, &relaunch] {
                for (at, _) in src.match_indices(call.as_str()) {
                    let start = src[..at].rfind("fn ").unwrap_or(0);
                    let approved = src[start..at].contains(approve.as_str());
                    assert!(approved, "{file}: {call} in `{}` comes before the quit is approved", src[start..].lines().next().unwrap_or(""));
                    checked += 1;
                }
            }
        }
        assert_eq!(checked, 3, "quit_app, quit_and_stop_agents and apply_update_relaunch");
    }

    #[test]
    fn the_app_leaves_its_own_folder_before_it_starts_anything_that_inherits_it() {
        let run = body_of(include_str!("lib.rs"), "run");
        let leave = run.find("leave_app_folder();").expect("run leaves the app folder");
        let builds = run.find("tauri::Builder").expect("run builds the app");
        assert!(leave < builds, "{run}");
    }
}

#[cfg(test)]
mod working_dir_tests {
    use super::working_dir_away_from;
    use std::path::{Path, PathBuf};

    #[test]
    fn a_working_directory_inside_the_app_folder_moves_home() {
        let home = Some(PathBuf::from("/home/me"));
        assert_eq!(working_dir_away_from(Path::new("/apps/Centralu"), Path::new("/apps/Centralu"), home.clone()), home);
        assert_eq!(
            working_dir_away_from(Path::new("/apps/Centralu/resources"), Path::new("/apps/Centralu"), home.clone()),
            home
        );
    }

    #[test]
    fn any_other_working_directory_is_kept() {
        let home = Some(PathBuf::from("/home/me"));
        assert_eq!(working_dir_away_from(Path::new("/home/me/project"), Path::new("/apps/Centralu"), home.clone()), None);
        assert_eq!(working_dir_away_from(Path::new("/apps/Centralu.old-1"), Path::new("/apps/Centralu"), home), None);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[cfg(target_os = "macos")]
mod traffic_lights;

#[cfg(target_os = "macos")]
fn draw_without_acceleration() {
    use objc2_foundation::{ns_string, NSDictionary, NSNumber, NSUserDefaults};
    let off = NSDictionary::from_slices(&[ns_string!("WebKitDebugAcceleratedDrawingEnabled")], &[NSNumber::new_bool(false).as_ref()]);
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&off) };
}

pub fn run() {
    #[cfg(target_os = "windows")]
    leave_app_folder();
    #[cfg(target_os = "macos")]
    draw_without_acceleration();
    let supervisor = Supervisor::new();
    let quit_approved = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(supervisor.clone())
        .manage(QuitApproved(quit_approved.clone()))
        .invoke_handler(tauri::generate_handler![
            host_info,
            host_error,
            host_store_work,
            first_screen_shown,
            restart_host,
            set_badge,
            alert,
            open_in_ide,
            reveal_path,
            trash_path,
            open_report,
            file_manager_name,
            focus_window,
            window_controls_inset,
            window_controls_drawn,
            shortcut_keys,
            quit_app,
            host_build,
            background_mode,
            set_background_mode,
            quit_and_stop_agents,
            restart_keeper,
            relaunch_info,
            apply_update_relaunch
        ])
        .on_menu_event(|app, event| {
            if event.id() == "cc-quit" {
                let _ = app.emit("quit-requested", ());
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("quit-requested", ());
            }
        })
        .setup({
            let sup = supervisor.clone();
            move |app| {
                sup.start(app.handle().clone());
                sidecar::ending::install(app.handle());
                #[cfg(target_os = "macos")]
                traffic_lights::install(app.handle());
                own_title_bar(app);
                #[cfg(target_os = "macos")]
                if let Err(e) = replace_the_unvetoable_quit_item(app.handle()) {
                    eprintln!("[menu] could not install the quit item: {e}");
                }
                Ok(())
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build the Tauri app")
        .run(move |app, event| {
            if let RunEvent::ExitRequested { api, code, .. } = &event {
                if exit_waits_for_the_persons_confirmation(*code, quit_approved.load(std::sync::atomic::Ordering::SeqCst)) {
                    api.prevent_exit();
                    let _ = app.emit("quit-requested", ());
                    return;
                }
            }
            if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
                supervisor.shutdown();
            }
        });
}
