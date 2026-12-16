use tauri::{AppHandle, State};

#[cfg(target_os = "macos")]
pub(crate) fn replace_the_unvetoable_quit_item(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        let items = app_menu.items()?;
        if let Some(MenuItemKind::Predefined(_)) = items.last() {
            app_menu.remove_at(items.len() - 1)?;
            let quit =
                MenuItem::with_id(app, "cc-quit", "Quit Centralu", true, Some("CmdOrCtrl+Q"))?;
            app_menu.append(&quit)?;
        }
    }
    app.set_menu(menu)?;
    Ok(())
}

#[tauri::command]
pub(crate) fn quit_app(app: AppHandle, approved: State<QuitApproved>) {
    approved.0.store(true, std::sync::atomic::Ordering::SeqCst);
    app.exit(0);
}

pub(crate) struct QuitApproved(pub(crate) std::sync::Arc<std::sync::atomic::AtomicBool>);
