use objc2::rc::Retained;
use objc2_app_kit::{NSView, NSWindow, NSWindowButton};
use tauri::{Manager, WindowEvent};

const HEADER_H: f64 = 36.0;
const INSET_X: f64 = 19.0;

pub fn install(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };

    apply_on_main_thread(&window);

    let (tx, rx) = std::sync::mpsc::channel::<()>();
    {
        let w = window.clone();
        std::thread::spawn(move || {
            while rx.recv().is_ok() {
                for wait_ms in [16u64, 48, 136] {
                    std::thread::sleep(std::time::Duration::from_millis(wait_ms));
                    let inner = w.clone();
                    if w.run_on_main_thread(move || apply_on_main_thread(&inner)).is_err() {
                        return;
                    }
                }
                while rx.try_recv().is_ok() {}
            }
        });
    }

    let w = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::Focused(_) | WindowEvent::ScaleFactorChanged { .. }
        ) {
            apply_on_main_thread(&w);
            let _ = tx.send(());
        }
    });
}

fn apply_on_main_thread(window: &tauri::WebviewWindow) {
    let Some(ns) = ns_window_living_as_long_as(window) else { return };
    unsafe { place_on_main_thread(ns) }
}

fn ns_window_living_as_long_as(window: &tauri::WebviewWindow) -> Option<&NSWindow> {
    let ptr = window.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    Some(unsafe { &*(ptr as *const NSWindow) })
}

unsafe fn place_on_main_thread(ns: &NSWindow) {
    let Some(close) = ns.standardWindowButton(NSWindowButton::CloseButton) else { return };
    let Some(bar) = close.superview() else { return };

    let bar_h = bar.frame().size.height;
    let btn = close.frame();

    let want_y = bar_h - (HEADER_H - btn.size.height) / 2.0 - btn.size.height;
    let dx = INSET_X - btn.origin.x;
    let dy = want_y - btn.origin.y;
    if dx.abs() < 0.5 && dy.abs() < 0.5 {
        return;
    }

    for kind in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        let Some(view) = ns.standardWindowButton(kind) else { continue };
        shift(&view, dx, dy);
    }
}

unsafe fn shift(view: &Retained<objc2_app_kit::NSButton>, dx: f64, dy: f64) {
    let mut f = view.frame();
    f.origin.x += dx;
    f.origin.y += dy;
    let v: &NSView = view;
    v.setFrameOrigin(f.origin);
}
