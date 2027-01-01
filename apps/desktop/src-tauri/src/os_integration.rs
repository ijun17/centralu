use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::host_proc;
use crate::ide;
use crate::path_safety::{self, assert_safe_native_path};

#[tauri::command]
pub(crate) fn set_badge(app: AppHandle, count: u32) {
    let Some(window) = app.get_webview_window("main") else { return };
    if let Err(e) = write_badge(&window, count) {
        eprintln!("[badge] {e}");
    }
}

#[cfg(target_os = "macos")]
fn write_badge(window: &tauri::WebviewWindow, count: u32) -> tauri::Result<()> {
    window.set_badge_label(if count == 0 { None } else { Some(count.to_string()) })
}

#[cfg(not(target_os = "macos"))]
fn write_badge(window: &tauri::WebviewWindow, count: u32) -> tauri::Result<()> {
    window.set_badge_count(if count == 0 { None } else { Some(i64::from(count)) })
}

#[tauri::command]
pub(crate) fn open_in_ide(path: String, line: Option<u32>) -> Result<(), String> {
    let native_path = std::path::Path::new(&path);
    assert_safe_native_path(native_path).map_err(|e| e.to_string())?;
    let target = match line {
        Some(l) => format!("{path}:{l}"),
        None => path.clone(),
    };
    let code = ide::find_code()?;
    open_with_code(&code, &target).map(|_| ()).map_err(|e| format!("{}: {e}", code.display()))
}

fn open_with_code(code: &Path, target: &str) -> std::io::Result<u32> {
    let mut cmd = std::process::Command::new(code);
    cmd.arg("-g").arg(target);
    host_proc::hide_console(&mut cmd);
    spawn_and_reap(&mut cmd)
}

#[tauri::command]
pub(crate) fn reveal_path(path: String) -> Result<(), String> {
    let native_path = std::path::Path::new(&path);
    assert_safe_native_path(native_path).map_err(|e| e.to_string())?;
    tauri_plugin_opener::reveal_item_in_dir(native_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn open_report(path: String) -> Result<(), String> {
    let file = report_page(Path::new(&path), &reports_home()?)?;
    tauri_plugin_opener::open_path(&file, None::<&str>).map_err(|e| e.to_string())
}

fn reports_home() -> Result<PathBuf, String> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let home = std::env::var_os(var).ok_or_else(|| format!("{var} is not set"))?;
    Ok(PathBuf::from(home).join("Centralu").join("reports"))
}

fn report_page(folder: &Path, reports: &Path) -> Result<PathBuf, String> {
    assert_safe_native_path(folder).map_err(|e| e.to_string())?;
    let name = folder.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if folder.parent() != Some(reports) || !is_report_name(name) {
        return Err(format!("not a report folder: {}", folder.display()));
    }
    let file = folder.join("index.html");
    let meta = std::fs::symlink_metadata(&file).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file() {
        return Err(format!("not a report page: {}", file.display()));
    }
    Ok(file)
}

fn is_report_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() > 11
        && b[..10].iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
        && b[10] == b'-'
        && !name.ends_with('.')
        && !name.ends_with(' ')
}

#[tauri::command]
pub(crate) fn trash_path(path: String) -> Result<(), String> {
    let native_path = std::path::Path::new(&path);
    path_safety::assert_safe_native_entry(native_path).map_err(|e| e.to_string())?;
    send_to_trash(native_path).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn send_to_trash(path: &std::path::Path) -> Result<(), trash::Error> {
    trash_without_a_finder_automation_prompt().delete(path)
}

#[cfg(target_os = "macos")]
fn trash_without_a_finder_automation_prompt() -> trash::TrashContext {
    use trash::macos::{DeleteMethod, TrashContextExtMacos};
    let mut ctx = trash::TrashContext::default();
    ctx.set_delete_method(DeleteMethod::NsFileManager);
    ctx
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn send_to_trash(path: &std::path::Path) -> Result<(), trash::Error> {
    trash::delete(path)
}

#[cfg(target_os = "windows")]
fn send_to_trash(path: &std::path::Path) -> Result<(), trash::Error> {
    let owned = path.to_path_buf();
    let a_thread_with_no_com_apartment_yet = std::thread::spawn(move || trash::delete(&owned));
    a_thread_with_no_com_apartment_yet
        .join()
        .unwrap_or_else(|_| Err(trash::Error::Unknown { description: "the trash thread panicked".into() }))
}

#[tauri::command]
pub(crate) fn file_manager_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Finder"
    }
    #[cfg(target_os = "windows")]
    {
        "File Explorer"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        "file manager"
    }
}

#[tauri::command]
pub(crate) fn window_controls_inset() -> u32 {
    #[cfg(target_os = "macos")]
    {
        86
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

pub(crate) fn tell_webkit_before_the_page_loads() {
    #[cfg(target_os = "macos")]
    {
        draw_without_acceleration();
        keep_nothing_of_closed_screens();
    }
}

#[cfg(target_os = "macos")]
fn draw_without_acceleration() {
    use objc2_foundation::{ns_string, NSDictionary, NSNumber, NSUserDefaults};
    let off = NSDictionary::from_slices(&[ns_string!("WebKitDebugAcceleratedDrawingEnabled")], &[NSNumber::new_bool(false).as_ref()]);
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&off) };
}

#[cfg(target_os = "macos")]
const DOCUMENT_VIEWER: u32 = 0;

#[cfg(target_os = "macos")]
fn keep_nothing_of_closed_screens() {
    type SetCacheModel = unsafe extern "C" fn(context: *const std::ffi::c_void, model: u32);
    unsafe {
        let set = libc::dlsym(libc::RTLD_DEFAULT, c"WKContextSetCacheModel".as_ptr());
        if !set.is_null() {
            std::mem::transmute::<*mut std::ffi::c_void, SetCacheModel>(set)(std::ptr::null(), DOCUMENT_VIEWER);
        }
    }
}

pub(crate) fn framed_pages_make_no_calls<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("framed-pages")
        .js_init_script_on_all_frames("delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;")
        .build()
}

#[cfg(target_os = "macos")]
const WAKES_THE_APP_TO_ANIMATE: &str = "ThreadedTimeBasedAnimationsEnabled";

#[cfg(target_os = "macos")]
const CALLS_OF_A_FRAMED_PAGE: [&str; 2] = ["PeerConnectionEnabled", "LinkPreconnect"];

pub(crate) fn turn_webkit_features_off(app: &tauri::App) {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let Some(window) = app.get_webview_window("main") else { return };
        let _ = window.with_webview(|webview| unsafe { turn_off(&*webview.inner().cast()) });

        unsafe fn turn_off(view: &objc2::runtime::AnyObject) {
            use objc2::{class, msg_send, rc::Retained, runtime::{AnyObject, Sel}, sel};
            use objc2_foundation::{NSArray, NSString};
            let knows = |object: &AnyObject, name: Sel| -> bool { msg_send![object, respondsToSelector: name] };
            let configuration: Retained<AnyObject> = msg_send![view, configuration];
            let preferences: Retained<AnyObject> = msg_send![&*configuration, preferences];
            let class: &AnyObject = class!(WKPreferences).as_ref();
            if !knows(class, sel!(_features)) || !knows(&preferences, sel!(_setEnabled:forFeature:)) {
                return;
            }
            let features: Retained<NSArray<AnyObject>> = msg_send![class, _features];
            for feature in features.iter().filter(|feature| knows(feature, sel!(key))) {
                let key: Retained<NSString> = msg_send![&*feature, key];
                let key = key.to_string();
                if key == WAKES_THE_APP_TO_ANIMATE || CALLS_OF_A_FRAMED_PAGE.contains(&key.as_str()) {
                    let _: () = msg_send![&*preferences, _setEnabled: false, forFeature: &*feature];
                }
            }
        }
    }
    let _ = app;
}

pub(crate) fn own_title_bar(app: &tauri::App) {
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.set_decorations(false);
            let _ = w.set_shadow(true);
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[tauri::command]
pub(crate) fn window_controls_drawn() -> bool {
    cfg!(target_os = "windows")
}

#[derive(serde::Serialize)]
pub(crate) struct ShortcutKeys {
    #[serde(rename = "mod")]
    modifier: &'static str,
    alt: &'static str,
    join: &'static str,
}

#[tauri::command]
pub(crate) fn shortcut_keys() -> ShortcutKeys {
    #[cfg(target_os = "macos")]
    {
        ShortcutKeys { modifier: "⌘", alt: "⌥", join: "" }
    }
    #[cfg(not(target_os = "macos"))]
    {
        ShortcutKeys { modifier: "Ctrl", alt: "Alt", join: "+" }
    }
}

#[tauri::command]
pub(crate) fn alert(app: AppHandle, kind: String, sound: bool) {
    if sound {
        play_sound(&kind);
    }
    let Some(window) = app.get_webview_window("main") else { return };
    let attention = if kind == "done" || kind == "all_done" {
        tauri::UserAttentionType::Informational
    } else {
        tauri::UserAttentionType::Critical
    };
    if let Err(e) = window.request_user_attention(Some(attention)) {
        eprintln!("[alert] dock icon: {e}");
    }
}

#[cfg(target_os = "macos")]
fn play_sound(kind: &str) {
    let name = match kind {
        "error" => "Basso",
        "done" => "Tink",
        "all_done" => "Glass",
        _ => "Submarine",
    };
    let path = format!("/System/Library/Sounds/{name}.aiff");
    if let Err(e) = spawn_and_reap(std::process::Command::new("/usr/bin/afplay").arg(&path)) {
        eprintln!("[alert] failed to play sound ({path}): {e}");
    }
}

#[cfg(target_os = "linux")]
fn play_sound(kind: &str) {
    let event = match kind {
        "error" => "dialog-error",
        "done" => "complete",
        "all_done" => "complete",
        _ => "message",
    };
    if spawn_and_reap(std::process::Command::new("canberra-gtk-play").args(["-i", event])).is_ok() {
        return;
    }
    let file = format!("/usr/share/sounds/freedesktop/stereo/{event}.oga");
    if std::path::Path::new(&file).exists() && spawn_and_reap(std::process::Command::new("paplay").arg(&file)).is_ok() {
        return;
    }
    warn_once(
        "[alert] no way to play a sound: install libcanberra-gtk3 (canberra-gtk-play) \
         or pulseaudio-utils (paplay). Notifications still go out; only the sound is missing.",
    );
}

#[cfg(any(windows, test))]
fn windows_alias(kind: &str) -> &'static str {
    match kind {
        "error" => "SystemHand",
        "done" => "SystemAsterisk",
        "all_done" => "SystemNotification",
        _ => "SystemExclamation",
    }
}

#[cfg(windows)]
fn play_sound(kind: &str) {
    if !play_alias_from_a_name_winmm_copies_before_returning(windows_alias(kind)) {
        eprintln!("[alert] failed to play sound ({})", windows_alias(kind));
    }
}

#[cfg(windows)]
fn play_alias_from_a_name_winmm_copies_before_returning(alias: &str) -> bool {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_NODEFAULT};
    let nul_terminated: Vec<u16> = alias.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe { PlaySoundW(nul_terminated.as_ptr(), std::ptr::null_mut(), SND_ALIAS | SND_ASYNC | SND_NODEFAULT) != 0 }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn play_sound(_kind: &str) {}

fn spawn_and_reap(cmd: &mut std::process::Command) -> std::io::Result<u32> {
    spawn_reaped(cmd, &host_proc::appimage::inherited_env())
}

fn spawn_reaped(cmd: &mut std::process::Command, inherited: &[(String, String)]) -> std::io::Result<u32> {
    host_proc::appimage::without_appimage_env(cmd, inherited);
    let mut child = cmd.spawn()?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

#[cfg(target_os = "linux")]
fn warn_once(message: &str) {
    static SAID: std::sync::Once = std::sync::Once::new();
    SAID.call_once(|| eprintln!("{message}"));
}

#[tauri::command]
pub(crate) fn focus_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod framed_page_tests {
    #[test]
    fn a_page_in_a_frame_makes_no_calls_of_its_own() {
        let made = include_str!("os_integration.rs").split("fn framed_pages_make_no_calls").nth(1).expect("the function");
        let made = &made[..made.find("\n}\n").expect("its end")];
        for part in [".js_init_script_on_all_frames(", "delete window.RTCPeerConnection;", "delete window.webkitRTCPeerConnection;"] {
            assert!(made.contains(part), "{made}");
        }
        assert!(include_str!("lib.rs").contains(".plugin(framed_pages_make_no_calls())"), "the window has it");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod webkit_cache_tests {
    #[test]
    fn webkit_keeps_nothing_of_closed_screens() {
        type CacheModel = unsafe extern "C" fn(context: *const std::ffi::c_void) -> u32;
        let model = unsafe {
            let found = libc::dlsym(libc::RTLD_DEFAULT, c"WKContextGetCacheModel".as_ptr());
            assert!(!found.is_null(), "this macOS has no WKContextGetCacheModel");
            std::mem::transmute::<*mut std::ffi::c_void, CacheModel>(found)
        };
        assert_ne!(unsafe { model(std::ptr::null()) }, super::DOCUMENT_VIEWER);
        super::tell_webkit_before_the_page_loads();
        assert_eq!(unsafe { model(std::ptr::null()) }, super::DOCUMENT_VIEWER);
    }
}

#[cfg(all(test, windows))]
mod windows_trash_tests {
    use super::{send_to_trash, trash_path};

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *const std::ffi::c_void, coinit: u32) -> i32;
    }

    const COINIT_MULTITHREADED: u32 = 0;

    fn join_the_multithreaded_com_apartment() {
        let hr = unsafe { CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED) };
        assert!(hr >= 0, "CoInitializeEx: {hr:#x}");
    }

    #[test]
    fn trashing_from_a_thread_already_in_the_multithreaded_com_apartment_does_not_panic() {
        join_the_multithreaded_com_apartment();
        let never_written = std::env::temp_dir().join(format!("cc-trash-from-a-multithreaded-apartment-{}.txt", std::process::id()));
        assert!(!never_written.exists());
        let _ = send_to_trash(&never_written);
    }

    #[test]
    fn moving_a_folder_with_a_dot_at_its_end_to_the_trash_leaves_the_folder_without_one() {
        let temp = std::env::temp_dir().canonicalize().expect("the temp folder").join(format!("cc-trash-dotted-{}", std::process::id()));
        let (plain, dotted) = (temp.join("sub"), temp.join("sub."));
        for dir in [&temp, &plain, &dotted] {
            std::fs::create_dir(dir).expect("a test folder");
        }
        let asked = dotted.to_string_lossy().trim_start_matches(r"\\?\").to_owned();

        let said = trash_path(asked);
        let still_there = [plain.exists(), dotted.exists()];
        std::fs::remove_dir_all(&temp).expect("the test folder goes");

        assert_eq!(still_there, [true, true]);
        assert_eq!(
            said,
            Err("Windows ignores the dot or space at the end of \"sub.\" and could take another item instead. \
                 Rename it in Git Bash or WSL first."
                .into())
        );
    }
}

#[cfg(all(test, target_os = "macos"))]
mod macos_trash_tests {
    use super::trash_without_a_finder_automation_prompt;
    use trash::macos::{DeleteMethod, TrashContextExtMacos};

    #[test]
    fn the_trash_never_asks_finder_so_no_automation_prompt_can_stop_a_delete() {
        assert!(matches!(trash_without_a_finder_automation_prompt().delete_method(), DeleteMethod::NsFileManager));
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod reaping_tests {
    use super::{open_with_code, spawn_and_reap};
    use std::path::Path;
    use std::time::Duration;

    fn exists_even_as_a_zombie(pid: u32) -> bool {
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }

    #[test]
    fn a_played_sound_leaves_no_zombie_behind() {
        let pid = spawn_and_reap(std::process::Command::new("/bin/sh").args(["-c", "exit 0"])).expect("sh starts");
        let reaped = crate::host_proc::wait_until(Duration::from_secs(10), || !exists_even_as_a_zombie(pid));
        assert!(reaped, "the child {pid} was never reaped");
    }

    #[test]
    fn opening_a_file_in_the_editor_leaves_no_zombie_behind() {
        let pid = open_with_code(Path::new("/usr/bin/true"), "/nowhere/file.rs:3").expect("the editor starts");
        let reaped = crate::host_proc::wait_until(Duration::from_secs(10), || !exists_even_as_a_zombie(pid));
        assert!(reaped, "the editor {pid} was never reaped");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_child_of_a_window_started_from_an_appimage_gets_none_of_its_environment() {
        use std::ffi::OsStr;
        let m = "/tmp/.mount_CentraXYZ";
        let inherited: Vec<(String, String)> = [
            ("APPDIR", m.to_string()),
            ("APPIMAGE", "/home/me/Apps/Centralu.AppImage".to_string()),
            ("GTK_PATH", format!("{m}/usr/lib/gtk-3.0")),
            ("XDG_DATA_DIRS", format!("{m}/usr/share:/usr/share")),
            ("HOME", "/home/me".to_string()),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        let mut cmd = std::process::Command::new("/usr/bin/true");
        super::spawn_reaped(&mut cmd, &inherited).expect("the child starts");
        let set: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        let get = |k: &str| set.iter().find(|(n, _)| *n == OsStr::new(k)).map(|(_, v)| v.and_then(OsStr::to_str));
        for k in ["APPDIR", "APPIMAGE", "GTK_PATH"] {
            assert_eq!(get(k), Some(None), "{k} reaches the window's child");
        }
        assert_eq!(get("XDG_DATA_DIRS"), Some(Some("/usr/share")));
        assert_eq!(get("HOME"), None);
    }
}

#[cfg(test)]
mod windows_sound_tests {
    use super::windows_alias;

    #[test]
    fn the_four_alert_kinds_sound_different_and_an_unknown_one_is_the_waiting_sound() {
        let kinds = ["error", "done", "all_done", "approval"];
        let aliases: Vec<&str> = kinds.iter().map(|k| windows_alias(k)).collect();
        assert_eq!(aliases, ["SystemHand", "SystemAsterisk", "SystemNotification", "SystemExclamation"]);
        assert_eq!(windows_alias("anything else"), windows_alias("approval"));
    }
}

#[cfg(test)]
mod report_page_tests {
    use super::{is_report_name, report_page};
    use centralu_keeper_core::os::test_support::temp_dir;
    use std::fs;
    use std::path::{Path, PathBuf};

    fn reports_folder(dir: &Path) -> PathBuf {
        let reports = dir.join("Centralu").join("reports");
        fs::create_dir_all(&reports).unwrap();
        fs::canonicalize(&reports).unwrap()
    }

    #[test]
    fn a_report_name_starts_with_its_date_and_has_a_short_name() {
        assert!(is_report_name("2026-12-15-sales"));
        assert!(!is_report_name("2026-12-15-"));
        assert!(!is_report_name("2026-1-155-sales"));
        assert!(!is_report_name("notes"));
        assert!(!is_report_name("2026-12-15-sales."));
        assert!(!is_report_name("2026-12-15-sales "));
    }

    #[test]
    fn opens_only_a_report_folders_own_page() {
        let dir = temp_dir("report-page");
        let reports = reports_folder(&dir);
        let folder = reports.join("2026-12-15-sales");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("index.html"), "<p>hi</p>").unwrap();
        assert_eq!(report_page(&folder, &reports), Ok(folder.join("index.html")));

        let other = reports.parent().unwrap().join("2026-12-15-elsewhere");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("index.html"), "<p>hi</p>").unwrap();
        assert!(report_page(&other, &reports).is_err());

        let unnamed = reports.join("sales");
        fs::create_dir(&unnamed).unwrap();
        fs::write(unnamed.join("index.html"), "<p>hi</p>").unwrap();
        assert!(report_page(&unnamed, &reports).is_err());

        let no_page = reports.join("2026-12-15-empty");
        fs::create_dir(&no_page).unwrap();
        assert!(report_page(&no_page, &reports).is_err());
        fs::create_dir(no_page.join("index.html")).unwrap();
        assert!(report_page(&no_page, &reports).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_page_or_folder_that_is_a_link() {
        let dir = temp_dir("report-page");
        let reports = reports_folder(&dir);
        let real = reports.parent().unwrap().join("real");
        fs::create_dir(&real).unwrap();
        fs::write(real.join("index.html"), "<p>hi</p>").unwrap();
        let linked_folder = reports.join("2026-12-15-linked");
        std::os::unix::fs::symlink(&real, &linked_folder).unwrap();
        assert!(report_page(&linked_folder, &reports).is_err());

        let folder = reports.join("2026-12-15-page");
        fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(real.join("index.html"), folder.join("index.html")).unwrap();
        assert!(report_page(&folder, &reports).is_err());
    }
}
