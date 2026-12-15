use super::*;

#[cfg(not(test))]
pub(in crate::keeper) const WINDOW_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
#[cfg(test)]
pub(in crate::keeper) const WINDOW_WRITE_TIMEOUT: Duration = Duration::from_millis(200);

pub(super) fn attach(k: Arc<Keeper>, mut stream: UnixStream, reader: BufReader<UnixStream>, req: &Value) {
    let protocol = req.get("protocol").and_then(Value::as_u64).unwrap_or(0);
    if protocol != KEEPER_PROTOCOL as u64 {
        return reply(
            &mut stream,
            &json!({ "ok": false, "error": format!("keeper protocol mismatch (keeper {KEEPER_PROTOCOL}, app {protocol})") }),
        );
    }
    let client: Option<BuildSource> = req.get("build").cloned().and_then(|b| serde_json::from_value(b).ok());
    let (full, peer) = judged(&k, &stream);
    let id = {
        let Ok(mut st) = k.state.lock() else { return };
        if st.stopping {
            drop(st);
            return reply(&mut stream, &json!({ "ok": false, "error": "the keeper is stopping" }));
        }
        let id = st.count_window();
        if st.reattach_until.take().is_some() {
            log("a window attached after the keeper had closed one that stopped taking its status");
        }
        let same = match (&client, &st.source) {
            (Some(c), Some(s)) => Some(c.same_build(s)),
            _ => None,
        };
        let keeper_same = match (&client, &k.info.build) {
            (Some(c), Some(b)) => Some(c.same_build(b)),
            _ => None,
        };
        let _ = client::pushes_may_be_quiet_for_days_so_reads_wait_unbounded(&stream);
        let Some(w) = Window::start(&k, id, stream, full, peer) else {
            st.attached = st.attached.saturating_sub(1);
            return;
        };
        let answer = json!({ "ok": true, "view": k.view(&st, w.full), "sameBuild": same, "keeperSameBuild": keeper_same });
        w.push.answer(json_line(&answer));
        st.subscribers.push(w);
        k.broadcast(&mut st);
        id
    };
    watch_window(k, id, reader);
}

fn watch_window(k: Arc<Keeper>, id: u64, mut reader: BufReader<UnixStream>) {
    while let Ok(Some(_)) = read_line(&mut reader) {}
    let stop = {
        let Ok(mut st) = k.state.lock() else { return };
        st.remove_window(id);
        st.attached = st.attached.saturating_sub(1);
        let now = Instant::now();
        st.last_detach = now;
        k.broadcast(&mut st);
        if st.attached == 0 && st.reattaching(now) {
            log(&format!("the last window was closed for not taking its status; waiting up to {}s for it to attach again", REATTACH_GRACE.as_secs()));
        }
        stop_on_detach(st.attached, st.settings.background, st.reattaching(now))
    };
    if stop {
        k.shutdown("the last window closed and background mode is off");
    }
}

#[cfg(test)]
pub(super) fn add_test_window(k: &Arc<Keeper>, stream: UnixStream) {
    let Ok(read_half) = stream.try_clone() else { return };
    let _ = stream.set_write_timeout(Some(WINDOW_WRITE_TIMEOUT));
    let (full, peer) = judged(k, &stream);
    let id = {
        let Ok(mut st) = k.state.lock() else { return };
        let id = st.count_window();
        st.reattach_until = None;
        if let Some(w) = Window::start(k, id, stream, full, peer) {
            st.subscribers.push(w);
        }
        id
    };
    let k = k.clone();
    thread::spawn(move || watch_window(k, id, BufReader::new(read_half)));
}

fn judged(k: &Keeper, stream: &UnixStream) -> (bool, Option<window_peer::Attached>) {
    match k.judge_attaching(stream) {
        Ok((window_peer::Taken::ByPath, peer)) => (true, peer),
        Ok((window_peer::Taken::Known, peer)) => {
            log("an attaching window whose executable no longer reads as the window's is one this keeper took before (an update replaced it)");
            (true, peer)
        }
        Err(why) => {
            log(&format!("an attaching client gets the limited credential: {why}"));
            (false, None)
        }
    }
}
