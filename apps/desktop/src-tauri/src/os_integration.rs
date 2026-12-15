//! The window's own OS integration (docs/plans/runtime-unification.md §3.3): the badge, sounds and
//! the dock icon, opening the IDE, the file manager and the trash, and what the UI may not ask the OS
//! itself (the file manager's name, the window controls' room, the keyboard's labels).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::host_proc;
use crate::ide;
use crate::path_safety::{self, assert_safe_native_path};

/// The dock icon badge (FR-12, display layer ④).
/// Cleared when the count is 0 — a number left over with nothing to act on is noise, not a
/// signal.
#[tauri::command]
pub(crate) fn set_badge(app: AppHandle, count: u32) {
    let Some(window) = app.get_webview_window("main") else { return };
    if let Err(e) = write_badge(&window, count) {
        eprintln!("[badge] {e}");
    }
}

#[cfg(target_os = "macos")]
fn write_badge(window: &tauri::WebviewWindow, count: u32) -> tauri::Result<()> {
    // The dock badge is a text bubble on macOS, so we hand it the number as a label.
    window.set_badge_label(if count == 0 { None } else { Some(count.to_string()) })
}

#[cfg(not(target_os = "macos"))]
fn write_badge(window: &tauri::WebviewWindow, count: u32) -> tauri::Result<()> {
    // `set_badge_label` is `#[cfg(target_os = "macos")]` inside tauri itself, so the
    // macOS branch above is not merely wrong off macOS — it does not compile there.
    // `set_badge_count` is the portable call.
    //
    // Be honest about what it buys us on Linux: it goes out over the Unity launcher
    // D-Bus API, which only some desktops listen to (GNOME with dash-to-dock, KDE).
    // Everywhere else it lands nowhere and there is nothing this process can do about
    // it. That is why Linux must not depend on the badge to reach a person — the
    // desktop notification in `notify()` and the urgency hint in `alert()` do that.
    window.set_badge_count(if count == 0 { None } else { Some(i64::from(count)) })
}

/// Opens a file in the editor (cuts the round-trip cost described in FR-4).
#[tauri::command]
pub(crate) fn open_in_ide(path: String, line: Option<u32>) -> Result<(), String> {
    let native_path = std::path::Path::new(&path);
    assert_safe_native_path(native_path).map_err(|e| e.to_string())?;
    let target = match line {
        Some(l) => format!("{path}:{l}"),
        None => path.clone(),
    };
    // Only an IDE is allowed here. Falling back to the OS generic opener can execute
    // attacker-authored files instead of editing them; reveal_path is the safe file-manager path.
    // Passing the bare name fails to find it on an installed build — a GUI app's PATH does
    // not contain `code` (ide.rs, #159).
    let code = ide::find_code()?;
    let mut cmd = std::process::Command::new(&code);
    cmd.arg("-g").arg(&target);
    // Windows: `code.cmd` runs under cmd.exe, which would flash a console window. Rust quotes
    // the arguments for cmd.exe itself, and refuses one it cannot pass safely.
    host_proc::hide_console(&mut cmd);
    cmd.spawn().map(|_| ()).map_err(|e| format!("{}: {e}", code.display()))
}

/// Shows the file in the file manager (the "Open in Finder" of #19).
///
/// Does not use `open` or `xdg-open` — those are commands that **open** a file, and if a
/// script was selected, they could execute it instead of just showing it. The plugin's
/// `reveal_item_in_dir` goes down to NSWorkspace on macOS and to org.freedesktop.FileManager1
/// on Linux (falling back to opening the parent folder if that is unavailable), which is the
/// "point at it, do not open it" kind of API.
///
/// Because this calls the plugin's **Rust function, not its JS command**, the
/// `opener:allow-reveal-item-in-dir` permission is not needed. What the webview calls is this
/// app's own command, and the only permission that needs is `allow-reveal-path` (build.rs,
/// capabilities/default.json).
///
/// The error returns **only the reason**. The screen already knows what it was trying to do
/// when it failed ("Could not show a.ts: …"), so appending that again here would say the same
/// thing twice.
#[tauri::command]
pub(crate) fn reveal_path(path: String) -> Result<(), String> {
    let native_path = std::path::Path::new(&path);
    assert_safe_native_path(native_path).map_err(|e| e.to_string())?;
    tauri_plugin_opener::reveal_item_in_dir(native_path).map_err(|e| e.to_string())
}

/// Opens a report (#2919) in the default browser.
///
/// The OS opener runs whatever program a file's type names, so only a report's own page is
/// handed to it: `index.html` in a folder of `<home>/Centralu/reports` named
/// `<YYYY-MM-DD>-<short-name>`, a regular file reached through no link. Anything else is refused
/// before the opener sees it.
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

/// Sends the file to the trash (#18) — this does not delete it.
///
/// This is the reason the trash was chosen over a confirmation dialog: the point where the
/// action can still be undone moves to **after** the click. A dialog can only be undone before
/// the click.
///
/// Switches the macOS backend to `NsFileManager`. The crate's default asks Finder to do it via
/// AppleScript, which prompts for automation permission (TCC), and if that is declined nothing
/// happens at all — this app has no signing certificate, so that prompt ends particularly
/// badly. The price is that Finder's "Put Back" context-menu item does not show up on some
/// versions of macOS (a macOS-side defect), but the file is still sitting in the trash and can
/// be dragged out, so the promise that this can be undone still holds. It is worse for
/// **deletion itself to fail silently** because a permission prompt got in the way.
#[tauri::command]
pub(crate) fn trash_path(path: String) -> Result<(), String> {
    let native_path = std::path::Path::new(&path);
    // The entry itself, a link included (#838): the `trash` crate canonicalizes only the parent,
    // so a link is moved as the link and what it points at stays where it is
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

/// On Linux, the default backend already is the OS's own trash.
/// The Linux side is an implementation of the freedesktop trash spec 1.0, so GNOME, KDE and
/// XFCE all land in the same place — per the spec, a file on a different mount point goes to
/// that volume's own `.Trash-$uid`, and on a filesystem that cannot support that (FAT and the
/// like) the failure is surfaced as-is. That is better than deleting silently.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn send_to_trash(path: &std::path::Path) -> Result<(), trash::Error> {
    trash::delete(path)
}

/// Windows: the Recycle Bin, through the shell's `IFileOperation`.
///
/// The crate initialises COM on the calling thread, single-threaded apartment, and **panics**
/// when that fails — which it does on a thread already initialised as multithreaded. With
/// `panic = "abort"` that would take the whole app down. A thread of our own has no COM state
/// yet, so the call cannot meet a mode it did not choose.
#[cfg(target_os = "windows")]
fn send_to_trash(path: &std::path::Path) -> Result<(), trash::Error> {
    let owned = path.to_path_buf();
    let a_thread_with_no_com_apartment_yet = std::thread::spawn(move || trash::delete(&owned));
    a_thread_with_no_com_apartment_yet
        .join()
        .unwrap_or_else(|_| Err(trash::Error::Unknown { description: "the trash thread panicked".into() }))
}

/// What this desktop calls its file manager.
///
/// The same trade as the keyboard labels (`shortcut_keys`): the UI cannot ask which OS it is
/// on, so it asks for a **name** and prints it as-is. Linux has no single answer (Nautilus,
/// Dolphin, Thunar), so it gets a generic noun instead of a guess.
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

/// How much room the OS window controls take on the left edge of our own top bar, in px.
///
/// macOS keeps the traffic lights *inside* our overlay title bar, so the bar has to
/// leave a hole for them or the first thing we draw sits under the buttons. Other
/// desktops draw their decorations in a separate strip above our bar, so the bar owns
/// the full width and the same padding would just be dead space.
///
/// The UI is not allowed to ask which OS it is on (docs/platform-abstraction.md): it
/// asks how much room to leave and we answer. That keeps the one number that has to
/// agree with `traffic_lights::INSET_X` on this side of the boundary.
#[tauri::command]
pub(crate) fn window_controls_inset() -> u32 {
    #[cfg(target_os = "macos")]
    {
        // INSET_X (19) + the three 12px buttons and the gaps macOS puts between them,
        // plus breathing room before our first item.
        86
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

/// Turns the OS title bar off where the top bar draws the window's controls itself (Windows, owner
/// 2026-10-18), so the top bar is the only strip as on macOS. The shadow keeps the window's edge and
/// the resize border an undecorated window would otherwise lose. Elsewhere it does nothing.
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

/// Whether the top bar draws the window's own minimize, maximize and close (owner, 2026-10-18).
///
/// On Windows the OS title bar is turned off at startup (`lib.rs`, setup) so the top bar is the only
/// strip, as on macOS where the traffic lights sit inside it; the controls it took away are drawn in
/// the bar instead. Answered as a yes/no so the UI never learns which OS it is on.
#[tauri::command]
pub(crate) fn window_controls_drawn() -> bool {
    cfg!(target_os = "windows")
}

/// What this machine's keyboard prints on the two modifier keys the UI shows.
///
/// `join` is what goes between keys when a combination is written as one string. macOS
/// writes `⌘⇧A` with nothing in between, which reads because the parts are symbols; carry
/// that rule over to keyboards where the parts are words and you get `CtrlShiftA`.
#[derive(serde::Serialize)]
pub(crate) struct ShortcutKeys {
    // `mod` is a Rust keyword, so the field is named for what it is and renamed on the wire.
    #[serde(rename = "mod")]
    modifier: &'static str,
    alt: &'static str,
    join: &'static str,
}

/// The labels for shortcut hints, since the UI is not allowed to ask which OS it is on.
///
/// The bindings themselves need no help — every handler already takes `metaKey ||
/// ctrlKey`, so the shortcuts work here and on Linux alike. Only the hints need the OS: a `⌘`
/// written out at each of them is wrong off macOS, and a key that is not on the keyboard is a
/// worse hint than none.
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

/// The two ways to call back a person who has stepped away — sound and the dock icon.
///
/// **This stands in for the banner, not alongside it.** On macOS, `tauri-plugin-notification`
/// goes through `NSUserNotification`, an API deprecated in 2018 (10.14), so nothing shows up
/// on a current OS at all. Worse, that plugin returns the permission state as a **constant**
/// (`Ok(PermissionState::Granted)`) and discards delivery failures with `let _ =` — so the app
/// could not even tell that not a single notification had gone out. This was confirmed by
/// measurement.
///
/// Sound and the dock icon go through neither the notification permission nor code signing.
/// This Mac has zero signing certificates (`security find-identity` → 0 valid identities), so
/// right now this is the only path that reaches the person.
///
/// On Linux the ranking is the other way round. The banner path there is real — the
/// notification plugin talks org.freedesktop.Notifications over D-Bus — while the badge
/// only reaches Unity-style launchers. So Linux leans on the banner, and this function
/// adds the two things a banner does not do: a sound, and an urgency hint on the window
/// so the taskbar entry keeps asking after the banner has faded.
#[tauri::command]
pub(crate) fn alert(app: AppHandle, kind: String, sound: bool) {
    if sound {
        play_sound(&kind);
    }
    let Some(window) = app.get_webview_window("main") else { return };
    // An approval or an error is only resolved once the person comes back, so it keeps
    // bouncing the dock icon until they do.
    // A completion only needs to be announced, so it bounces once — bouncing forever for
    // something that is already finished would just be nagging.
    let attention = if kind == "done" || kind == "all_done" {
        tauri::UserAttentionType::Informational
    } else {
        tauri::UserAttentionType::Critical
    };
    if let Err(e) = window.request_user_attention(Some(attention)) {
        eprintln!("[alert] dock icon: {e}");
    }
}

/// Plays one sound from `/System/Library/Sounds`.
///
/// `NSSound` looks lighter, but playback is asynchronous and the object has to be kept alive,
/// which needs storage that can cross threads (`Retained<NSSound>` is not Send). Rather than
/// pay that weight for one short sound, this hands the job to `afplay` — alerts fire rarely.
///
/// The argument is the alert *kind*, not a sound name. A sound name would make the caller
/// know what macOS calls its sounds — and another OS has no honest way to answer that.
#[cfg(target_os = "macos")]
fn play_sound(kind: &str) {
    // Distinguishing the sounds is a feature, not a taste — it tells someone in the next room
    // what happened without looking.
    let name = match kind {
        "error" => "Basso",    // the sound macOS has long used for "something is wrong"
        "done" => "Tink",      // one thing finished — light
        "all_done" => "Glass", // everything is finished
        _ => "Submarine",      // waiting (an approval)
    };
    let path = format!("/System/Library/Sounds/{name}.aiff");
    if let Err(e) = spawn_and_reap("/usr/bin/afplay", &[&path]) {
        eprintln!("[alert] failed to play sound ({path}): {e}");
    }
}

/// Same four meanings, spoken in freedesktop terms.
///
/// The names are XDG sound-theme event ids, not file paths, because the file layout is
/// not portable across distributions but the event ids are (the sound theme spec is what
/// every desktop implements). `canberra-gtk-play` resolves the id through the user's
/// chosen theme and honours their event-sound setting; if it is not installed we fall
/// back to playing the freedesktop theme file directly through PulseAudio/PipeWire.
///
/// If neither exists we say so once. A silent failure here is exactly the bug this whole
/// alert path was written to avoid: the person who walked away never learns that the
/// thing meant to call them back was never able to make a sound.
///
/// Known gap, stated rather than hidden: we only notice whether the player *started*,
/// not whether it found the sound. If canberra is installed but the sound theme is not,
/// it exits non-zero after we have already stopped looking, and the alert is silent.
/// Waiting for the exit status would mean blocking the alert path on a subprocess,
/// which is a worse trade for something that fires on every turn.
#[cfg(target_os = "linux")]
fn play_sound(kind: &str) {
    let event = match kind {
        "error" => "dialog-error",
        "done" => "complete",
        "all_done" => "complete",
        _ => "message", // waiting on a human (approval)
    };
    if spawn_and_reap("canberra-gtk-play", &["-i", event]).is_ok() {
        return;
    }
    let file = format!("/usr/share/sounds/freedesktop/stereo/{event}.oga");
    if std::path::Path::new(&file).exists() && spawn_and_reap("paplay", &[&file]).is_ok() {
        return;
    }
    warn_once(
        "[alert] no way to play a sound: install libcanberra-gtk3 (canberra-gtk-play) \
         or pulseaudio-utils (paplay). Notifications still go out; only the sound is missing.",
    );
}

/// The same four meanings as system sounds, by the aliases every Windows install registers (Control Panel > Sound),
/// so the person's own sound scheme and mute setting decide how they sound. Distinguishing them is a feature, as above.
/// Kept apart from the call so it can be tested on any machine.
#[cfg(any(windows, test))]
fn windows_alias(kind: &str) -> &'static str {
    match kind {
        "error" => "SystemHand",
        "done" => "SystemAsterisk",
        "all_done" => "SystemNotification",
        _ => "SystemExclamation", // waiting (an approval)
    }
}

/// Windows (#14, #2487): `PlaySoundW` with an alias, asynchronously (it returns at once, so the alert path never waits on
/// the sound). `SND_NODEFAULT` keeps an alias the person's scheme does not define silent instead of beeping the default.
/// Not heard on a Windows machine yet: the alert still also flashes the taskbar button (`request_user_attention`).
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

/// Deliberately silent, and deliberately not a compile error, where there is no way to play a sound here.
#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn play_sound(_kind: &str) {}

/// Spawns a fire-and-forget child and reaps it. `Err` means it could not start at all.
///
/// The reaping matters: without it every alert leaves a zombie behind, and alerts fire
/// for the whole life of the app. The error is handed back rather than logged here
/// because the caller knows what it was trying to play, and "could not play a sound"
/// without the reason is the kind of log line nobody can act on.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn spawn_and_reap(program: &str, args: &[&str]) -> std::io::Result<u32> {
    let mut child = std::process::Command::new(program).args(args).spawn()?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

/// Says a thing once. Repeating it on every alert would itself become the noise.
#[cfg(target_os = "linux")]
fn warn_once(message: &str) {
    static SAID: std::sync::Once = std::sync::Once::new();
    SAID.call_once(|| eprintln!("{message}"));
}

/// Brings the window to the front (used by clicking a notification and by the global
/// shortcut).
#[tauri::command]
pub(crate) fn focus_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(all(test, windows))]
mod windows_trash_tests {
    use super::send_to_trash;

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
        let file = std::env::temp_dir().join(format!("cc-trash-from-a-multithreaded-apartment-{}.txt", std::process::id()));
        std::fs::write(&file, "x").unwrap();
        let trashed = send_to_trash(&file);
        let left_in_place = file.exists();
        let _ = std::fs::remove_file(&file);
        assert!(trashed.is_ok(), "{trashed:?}");
        assert!(!left_in_place);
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
    use super::spawn_and_reap;
    use std::time::Duration;

    fn exists_even_as_a_zombie(pid: u32) -> bool {
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }

    #[test]
    fn a_played_sound_leaves_no_zombie_behind() {
        let pid = spawn_and_reap("/bin/sh", &["-c", "exit 0"]).expect("sh starts");
        let reaped = crate::host_proc::wait_until(Duration::from_secs(10), || !exists_even_as_a_zombie(pid));
        assert!(reaped, "the child {pid} was never reaped");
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
    use std::fs;
    use std::path::PathBuf;

    fn reports_folder(tag: &str) -> PathBuf {
        let unique = format!("cc-report-page-{tag}-{}", std::process::id());
        let reports = std::env::temp_dir().join(unique).join("Centralu").join("reports");
        let _ = fs::remove_dir_all(&reports);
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
        let reports = reports_folder("only");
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
        let _ = fs::remove_dir_all(reports.parent().unwrap().parent().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_page_or_folder_that_is_a_link() {
        let reports = reports_folder("link");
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
        let _ = fs::remove_dir_all(reports.parent().unwrap().parent().unwrap());
    }
}
