#[cfg(unix)]
use super::Choice;
use super::Supervisor;
use centralu_keeper_core::host_proc::{SYSTEM_ENDING_CANCELLED_LINE, SYSTEM_ENDING_LINE, SYSTEM_ENDING_LOGOFF_LINE};
use tauri::AppHandle;

impl Supervisor {
    pub fn system_ending(&self, what: EndSession) {
        #[cfg(unix)]
        if self.choice() == Choice::Keeper {
            if let Err(e) = self.link().and_then(|l| l.system_ending(what == EndSession::Cancelled)) {
                eprintln!("[system-ending] the keeper did not tell the host: {e}");
            }
            return;
        }
        if let Err(e) = self.direct.send_line(line_of(what)) {
            eprintln!("[system-ending] the host was not told: {e}");
        }
    }
}

fn line_of(what: EndSession) -> &'static str {
    match what {
        EndSession::Cancelled => SYSTEM_ENDING_CANCELLED_LINE,
        EndSession::Ending { logoff: true } => SYSTEM_ENDING_LOGOFF_LINE,
        EndSession::Ending { logoff: false } => SYSTEM_ENDING_LINE,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EndSession {
    Ending { logoff: bool },
    Cancelled,
}

const WM_QUERYENDSESSION: u32 = 0x0011;
const WM_ENDSESSION: u32 = 0x0016;
#[cfg_attr(not(windows), allow(dead_code))]
const CONFIRMED_END_WAIT: std::time::Duration = std::time::Duration::from_millis(500);
const ENDSESSION_CLOSEAPP: u32 = 0x1;
const ENDSESSION_LOGOFF: u32 = 0x8000_0000;

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn end_session_message(msg: u32, wparam: usize, lparam: isize) -> Option<EndSession> {
    let flags = lparam as u32;
    if !matches!(msg, WM_QUERYENDSESSION | WM_ENDSESSION) || flags & ENDSESSION_CLOSEAPP != 0 {
        return None;
    }
    Some(if msg == WM_ENDSESSION && wparam == 0 { EndSession::Cancelled } else { EndSession::Ending { logoff: flags & ENDSESSION_LOGOFF != 0 } })
}

pub(crate) struct Notifier {
    tx: std::sync::mpsc::Sender<EndSession>,
    queued: std::sync::atomic::AtomicU64,
    handled: std::sync::Arc<(std::sync::Mutex<u64>, std::sync::Condvar)>,
}

impl Notifier {
    pub(crate) fn new(mut handle: impl FnMut(EndSession) + Send + 'static) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<EndSession>();
        let handled = std::sync::Arc::new((std::sync::Mutex::new(0u64), std::sync::Condvar::new()));
        let seen = handled.clone();
        std::thread::spawn(move || {
            for what in rx {
                handle(what);
                if let Ok(mut n) = seen.0.lock() {
                    *n += 1;
                    seen.1.notify_all();
                }
            }
        });
        Self { tx, queued: std::sync::atomic::AtomicU64::new(0), handled }
    }

    pub(crate) fn send(&self, what: EndSession) {
        self.queued.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _ = self.tx.send(what);
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn flush(&self, limit: std::time::Duration) -> bool {
        let want = self.queued.load(std::sync::atomic::Ordering::SeqCst);
        let Ok(n) = self.handled.0.lock() else { return false };
        self.handled.1.wait_timeout_while(n, limit, |n| *n < want).map(|(_, r)| !r.timed_out()).unwrap_or(false)
    }
}

fn notifier(app: AppHandle) -> Notifier {
    use tauri::Manager;
    Notifier::new(move |what| {
        if let Some(sup) = app.try_state::<Supervisor>() {
            sup.system_ending(what);
        }
    })
}

pub(crate) fn install(app: &AppHandle) {
    #[cfg(windows)]
    use tauri::Manager;
    #[cfg(windows)]
    if let Some(w) = app.get_webview_window("main") {
        if let Ok(hwnd) = w.hwnd() {
            subclass_on_the_thread_that_made_it(hwnd.0 as windows_sys::Win32::Foundation::HWND, notifier(app.clone()));
        }
    }
    #[cfg(target_os = "macos")]
    observe_power_off_for_the_life_of_the_process(notifier(app.clone()));
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = app;
}

#[cfg(windows)]
fn subclass_on_the_thread_that_made_it(hwnd: windows_sys::Win32::Foundation::HWND, tell: Notifier) {
    use windows_sys::Win32::UI::Shell::SetWindowSubclass;
    let data = leak_for_the_life_of_the_process(tell);
    let ok = unsafe { SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, data) };
    if ok == 0 {
        eprintln!("[system-ending] could not hear the end-session messages: SetWindowSubclass failed");
    }
}

#[cfg(windows)]
const SUBCLASS_ID: usize = 0x4343_5345;

#[cfg(windows)]
unsafe extern "system" fn subclass_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
    _id: usize,
    data: usize,
) -> windows_sys::Win32::Foundation::LRESULT {
    if let Some(what) = end_session_message(msg, wparam, lparam) {
        hand_over_before_the_process_may_end(unsafe { the_notifier_leaked_for_the_life_of_the_process(data) }, msg, what);
    }
    pass_on_to_the_next_procedure_never_refusing_the_end(hwnd, msg, wparam, lparam)
}

#[cfg(windows)]
fn leak_for_the_life_of_the_process(tell: Notifier) -> usize {
    Box::into_raw(Box::new(tell)) as usize
}

#[cfg(windows)]
unsafe fn the_notifier_leaked_for_the_life_of_the_process(data: usize) -> &'static Notifier {
    unsafe { &*(data as *const Notifier) }
}

#[cfg(windows)]
fn pass_on_to_the_next_procedure_never_refusing_the_end(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    unsafe { windows_sys::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam) }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn hand_over_before_the_process_may_end(tell: &Notifier, msg: u32, what: EndSession) {
    tell.send(what);
    if msg == WM_ENDSESSION && what != EndSession::Cancelled {
        tell.flush(CONFIRMED_END_WAIT);
    }
}

#[cfg(target_os = "macos")]
fn observe_power_off_for_the_life_of_the_process(tell: Notifier) {
    use block2::RcBlock;
    use objc2_app_kit::{NSWorkspace, NSWorkspaceWillPowerOffNotification};
    use objc2_foundation::NSNotification;
    use std::ptr::NonNull;
    let block = RcBlock::new(move |_note: NonNull<NSNotification>| tell.send(EndSession::Ending { logoff: false }));
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    let observer = unsafe { center.addObserverForName_object_queue_usingBlock(Some(NSWorkspaceWillPowerOffNotification), None, None, &block) };
    std::mem::forget(observer);
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOGOFF: isize = 0x8000_0000u32 as i32 as isize;
    const LOGOFF_ZERO_EXTENDED: isize = 0x8000_0000;
    const CRITICAL: isize = 0x4000_0000;

    #[test]
    fn the_question_is_the_end_announced() {
        for lparam in [0, CRITICAL] {
            assert_eq!(end_session_message(WM_QUERYENDSESSION, 0, lparam), Some(EndSession::Ending { logoff: false }), "{lparam:#x}");
        }
        for lparam in [LOGOFF, LOGOFF_ZERO_EXTENDED, LOGOFF | CRITICAL] {
            assert_eq!(end_session_message(WM_QUERYENDSESSION, 0, lparam), Some(EndSession::Ending { logoff: true }), "{lparam:#x}");
        }
    }

    #[test]
    fn an_end_session_with_false_is_the_end_called_off_and_with_true_the_end() {
        assert_eq!(end_session_message(WM_ENDSESSION, 0, 0), Some(EndSession::Cancelled));
        assert_eq!(end_session_message(WM_ENDSESSION, 0, LOGOFF), Some(EndSession::Cancelled));
        assert_eq!(end_session_message(WM_ENDSESSION, 1, 0), Some(EndSession::Ending { logoff: false }));
        assert_eq!(end_session_message(WM_ENDSESSION, 1, LOGOFF), Some(EndSession::Ending { logoff: true }));
    }

    #[test]
    fn a_restart_managers_request_to_close_is_no_end() {
        for (msg, wparam) in [(WM_QUERYENDSESSION, 0), (WM_ENDSESSION, 0), (WM_ENDSESSION, 1)] {
            assert_eq!(end_session_message(msg, wparam, ENDSESSION_CLOSEAPP as isize), None, "{msg:#x} {wparam}");
        }
    }

    #[test]
    fn other_messages_say_nothing() {
        for msg in [0x0010, 0x0012, 0x000F, 0x0000] {
            assert_eq!(end_session_message(msg, 1, 0), None, "{msg:#x}");
        }
    }

    #[test]
    fn each_notice_is_the_line_the_host_takes() {
        use centralu_keeper_core::host_proc::*;
        assert_eq!(line_of(EndSession::Ending { logoff: false }), SYSTEM_ENDING_LINE);
        assert_eq!(line_of(EndSession::Ending { logoff: true }), SYSTEM_ENDING_LOGOFF_LINE);
        assert_eq!(line_of(EndSession::Cancelled), SYSTEM_ENDING_CANCELLED_LINE);
    }

    #[test]
    fn a_flush_waits_for_the_notices_sent_and_gives_up_on_a_stuck_one() {
        use std::sync::{mpsc, Arc, Mutex};
        use std::time::Duration;
        let written = Arc::new(Mutex::new(Vec::new()));
        let w = written.clone();
        let n = Notifier::new(move |what| {
            std::thread::sleep(Duration::from_millis(50));
            w.lock().unwrap().push(what);
        });
        assert!(n.flush(Duration::from_millis(10)), "nothing queued is written already");
        n.send(EndSession::Ending { logoff: false });
        n.send(EndSession::Cancelled);
        assert!(n.flush(Duration::from_secs(10)));
        assert_eq!(*written.lock().unwrap(), vec![EndSession::Ending { logoff: false }, EndSession::Cancelled]);

        let (release, held) = mpsc::channel::<()>();
        let stuck = Notifier::new(move |_| {
            let _ = held.recv();
        });
        stuck.send(EndSession::Ending { logoff: false });
        assert!(!stuck.flush(Duration::from_millis(50)), "a host that stops reading does not hold the system");
        drop(release);
    }

    #[test]
    fn a_confirmed_end_is_written_before_the_window_procedure_returns() {
        use std::sync::{Arc, Mutex};
        use std::time::Duration;
        let written = Arc::new(Mutex::new(Vec::new()));
        let w = written.clone();
        let n = Notifier::new(move |what| {
            std::thread::sleep(Duration::from_millis(100));
            w.lock().unwrap().push(what);
        });
        hand_over_before_the_process_may_end(&n, WM_ENDSESSION, EndSession::Ending { logoff: true });
        assert_eq!(*written.lock().unwrap(), vec![EndSession::Ending { logoff: true }]);
    }
}
