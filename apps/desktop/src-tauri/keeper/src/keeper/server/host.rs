use super::*;

pub(in crate::keeper) fn sink(k: &Arc<Keeper>) -> Arc<dyn StatusSink> {
    Arc::new(KeeperSink(k.clone()))
}

struct KeeperSink(Arc<Keeper>);

impl StatusSink for KeeperSink {
    fn status(&self, status: &HostStatus) {
        let k = &self.0;
        let ready = {
            let Ok(mut st) = k.state.lock() else { return };
            st.status = status.clone();
            if !matches!(status, HostStatus::Ready(_)) {
                st.busy = false;
                st.program_connected = false;
                st.host_stops_for_update = false;
            }
            k.broadcast(&mut st);
            matches!(status, HostStatus::Ready(_))
        };
        k.write_state_file();
        match status {
            HostStatus::Ready(info) => log(&format!("host ready on port {} (pid {:?})", info.port, k.sup.pid())),
            HostStatus::Failed { message } => log(&format!("host gave up: {message}")),
            HostStatus::Restarting { attempt } => log(&format!("host restarting (attempt {attempt})")),
            HostStatus::Starting => {}
        }
        if ready {
            let k = k.clone();
            thread::spawn(move || {
                let removed = k.copies.clean(|| k.state.lock().map(|st| host_dirs_in_use(&st)).unwrap_or_default());
                if !removed.is_empty() {
                    log(&format!("removed unused host copies: {}", removed.join(", ")));
                }
            });
        }
    }

    fn json_line(&self, line: &Value) -> bool {
        if let Some(report) = line.get("swap") {
            if let Ok(mut st) = self.0.state.lock() {
                st.host_stops_for_update = report.get("stopsForUpdate").and_then(Value::as_bool) == Some(true);
                self.0.broadcast(&mut st);
            }
            return true;
        }
        let Some(busy) = line.pointer("/activity/busy").and_then(Value::as_bool) else {
            return false;
        };
        if let Ok(mut st) = self.0.state.lock() {
            st.program_connected = line.pointer("/activity/programConnected").and_then(Value::as_bool) == Some(true);
            if st.busy != busy {
                st.busy = busy;
                self.0.broadcast(&mut st);
            }
        }
        true
    }
}

pub(in crate::keeper) fn host_dirs_in_use(st: &State) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut add = |b: &BuildSource| dirs.extend(b.copy_dir.iter().chain(b.host_dir.iter()).map(PathBuf::from));
    if let Some(s) = &st.source {
        add(s);
    }
    add(&st.desired);
    dirs
}

pub(in crate::keeper) fn launcher(k: &Arc<Keeper>) -> Launcher {
    let k = k.clone();
    Arc::new(move || {
        let desired = k.state.lock().map(|s| s.desired.clone()).map_err(|_| LaunchError::Fatal("keeper state poisoned".into()))?;
        let db = k.data.join("store.db").to_string_lossy().to_string();
        let extra = vec!["--db".to_string(), db];
        let mut running = desired.clone();
        let mut held_from_cleanup_until_the_state_names_it = None;
        let mut found = String::new();
        let mut launch: HostLaunch = if desired.host_dir.is_some() {
            let held = k.copies.claim(&desired).map_err(LaunchError::Retry)?;
            running.copy_dir = Some(held.path().to_string_lossy().to_string());
            log("host files ready; looking for Node");
            let remembered = host_proc::RememberedNode::in_folder(&k.data);
            let node = host_proc::resolve_node(Some(&remembered)).map_err(LaunchError::Fatal)?;
            found = how_found(&node);
            let launch = host_proc::bundled_launch_on(node, remembered, &held.path().join("main.mjs"), &extra);
            held_from_cleanup_until_the_state_names_it = Some(held);
            launch
        } else {
            host_proc::source_launch(&extra)
        };
        launch.env.extend(host_env(&k.data, &running));
        hand_token(&new_token().map_err(|e| LaunchError::Retry(format!("could not make a token for the host: {e}")))?, &mut launch);
        log(&format!("starting host {} from {}{}", running.key(), running.copy_dir.as_deref().unwrap_or("source"), found));
        if let Ok(mut st) = k.state.lock() {
            st.source = Some(running);
        }
        drop(held_from_cleanup_until_the_state_names_it);
        k.write_state_file();
        Ok(launch)
    })
}

fn how_found(node: &host_proc::FoundNode) -> String {
    if node.of_the_last_start {
        return " (the Node of the last start)".into();
    }
    let times = |s: &host_proc::NodeSearch| format!(" (login shell {} ms, Node's version {} ms)", s.shell.as_millis(), s.version.as_millis());
    node.search.as_ref().map(times).unwrap_or_default()
}

pub(super) fn host_env(data: &Path, running: &BuildSource) -> Vec<(String, String)> {
    vec![
        ("CC_DATA_DIR".into(), data.to_string_lossy().to_string()),
        ("CC_KEEPER".into(), "1".into()),
        ("CC_HOST_SOURCE".into(), serde_json::to_string(running).unwrap_or_default()),
    ]
}

fn new_token() -> std::io::Result<String> {
    Ok(content_verify::hex(&os::random_bytes::<16>()?))
}

pub(in crate::keeper) fn hand_token(token: &str, launch: &mut HostLaunch) {
    let (k, v) = host_proc::HandedToken::ENV;
    launch.env.push((k.into(), v.into()));
    launch.token = Some(host_proc::HandedToken(token.to_string()));
}
