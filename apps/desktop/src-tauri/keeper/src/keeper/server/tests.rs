use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[test]
fn reads_the_options_the_app_passes() {
    let args: Vec<String> = [
        "centralu",
        "--keeper",
        "--data-dir",
        "/tmp/d",
        "--host-source",
        "/A.app/Contents/Resources/resources/host",
        "--bundle-path",
        "/A.app",
        "--app-version",
        "0.1.0",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let o = parse_args(&args);
    assert_eq!(o.data_dir, Some(PathBuf::from("/tmp/d")));
    assert_eq!(o.bundle_path.as_deref(), Some("/A.app"));
    assert_eq!(o.app_version.as_deref(), Some("0.1.0"));
    if std::env::var("CC_KEEPER_HOST_SOURCE").is_err() {
        assert_eq!(o.host_source, Some(PathBuf::from("/A.app/Contents/Resources/resources/host")));
    }
}

#[test]
fn a_built_host_needs_the_app_version_and_the_keeper_reports_it() {
    let argv = |extra: &[&str]| -> Vec<String> {
        ["centralu-keeper", "--data-dir", "/tmp/d"].iter().chain(extra).map(|s| s.to_string()).collect()
    };
    let host = ["--host-source", "/c/0.2.0-beta.4/host"];
    let mut o = parse_args(&argv(&host));
    o.host_source = Some(PathBuf::from(host[1]));
    assert!(missing_option(&o).is_some_and(|w| w.contains("--app-version")));
    o.app_version = Some(" ".into());
    assert!(missing_option(&o).is_some());
    o.app_version = Some("0.2.0-beta.4".into());
    assert_eq!(missing_option(&o), None);
    let dir = std::env::temp_dir();
    let info = KeeperInfo::of_this_process(&dir, own_build(&o));
    assert_eq!(info.version, "0.2.0-beta.4");
    assert_eq!(info.build.and_then(|b| b.version).as_deref(), Some("0.2.0-beta.4"));
    let mut by_hand = parse_args(&argv(&[]));
    by_hand.host_source = None;
    assert_eq!(missing_option(&by_hand), None);
    assert_eq!(KeeperInfo::of_this_process(&dir, own_build(&by_hand)).version, crate::keeper::DEV_VERSION);
}

#[test]
fn a_keeper_told_a_built_host_without_the_app_version_does_not_start() {
    let base = std::env::temp_dir().join(format!("ckr-usage-{}", std::process::id()));
    fs::write(&base, b"a file, not a folder").unwrap();
    let data = base.join("data");
    let args = |extra: &[&str]| -> Vec<String> {
        ["centralu-keeper", "--data-dir", data.to_str().unwrap(), "--host-source", "/nonexistent/0.2.0-beta.4/host"]
            .iter()
            .chain(extra)
            .map(|s| s.to_string())
            .collect()
    };
    assert_eq!(run(&args(&[])), EXIT_USAGE);
    assert_eq!(run(&args(&["--app-version", "  "])), EXIT_USAGE);
    assert_eq!(run(&args(&["--app-version", "0.2.0-beta.4"])), 1);
    let _ = fs::remove_file(&base);
}

#[test]
fn a_keeper_started_to_take_another_over_exits_at_once() {
    let base = std::env::temp_dir().join(format!("ckr-takeover-{}", std::process::id()));
    fs::write(&base, b"a file, not a folder").unwrap();
    let data = base.join("data");
    let args: Vec<String> = ["centralu-keeper", "--take-over-fd", "3", "--data-dir", data.to_str().unwrap()].iter().map(|s| s.to_string()).collect();
    assert_eq!(run(&args), EXIT_NO_TAKE_OVER);
    let _ = fs::remove_file(&base);
}

#[test]
fn a_data_folder_too_deep_for_the_keepers_socket_is_refused_by_name_before_anything_is_created() {
    let base = PathBuf::from(format!("/tmp/ckr-deep-{}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    fs::create_dir_all(&base).unwrap();
    let folder_whose_socket_is = |bytes: usize| {
        let folder = base.join("d".repeat(bytes + 1 - socket_path(&base.join("d")).as_os_str().len()));
        assert_eq!(socket_path(&folder).as_os_str().len(), bytes);
        folder
    };
    let deepest = folder_whose_socket_is(os::SOCKET_PATH_MAX_BYTES);
    assert_eq!(a_socket_path_this_system_can_bind(&deepest), Ok(socket_path(&deepest)));
    fs::create_dir_all(&deepest).unwrap();
    UnixListener::bind(socket_path(&deepest)).expect("the longest path the check lets through binds");

    let too_deep = folder_whose_socket_is(os::SOCKET_PATH_MAX_BYTES + 1);
    let why = a_socket_path_this_system_can_bind(&too_deep).unwrap_err();
    assert!(why.contains(&too_deep.display().to_string()), "{why}");
    fs::create_dir_all(&too_deep).unwrap();
    assert!(UnixListener::bind(socket_path(&too_deep)).is_err(), "the system binds a path the check refuses");
    fs::remove_dir_all(&too_deep).unwrap();

    let args: Vec<String> = ["centralu-keeper", "--data-dir", too_deep.to_str().unwrap()].iter().map(|s| s.to_string()).collect();
    assert_eq!(run(&args), EXIT_NO_SOCKET);
    assert!(!too_deep.exists(), "the keeper made the data folder before finding its socket could not be bound there");
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn the_folders_in_use_are_the_running_and_the_next() {
    let b = |dir: &str| BuildSource { commit: dir.into(), host_dir: Some(format!("/d/content/{dir}/host")), ..Default::default() };
    let st = State { source: Some(BuildSource { copy_dir: Some("/d/hosts/abc".into()), ..b("0.2.0") }), ..State::new(b("0.2.0"), Settings::default()) };
    let dirs: Vec<String> = host_dirs_in_use(&st).into_iter().map(|p| p.to_string_lossy().into_owned()).collect();
    assert_eq!(dirs, ["/d/hosts/abc", "/d/content/0.2.0/host", "/d/content/0.2.0/host"]);
}

fn test_keeper(data: &Path) -> Arc<Keeper> {
    let sock = data.join("keeper.sock");
    let _ = fs::remove_file(&sock);
    Arc::new(Keeper {
        origin: content::Origin::Direct,
        info: KeeperInfo::of_this_process(data, BuildSource::dev()),
        listener: UnixListener::bind(&sock).unwrap(),
        sock,
        data: data.to_path_buf(),
        sup: Supervisor::new(),
        door: FrontDoor::open(0, "t".into()).unwrap(),
        copies: source::Copies::new(data, None),
        state: Mutex::new(State::new(BuildSource::dev(), Settings { background: true, ..Default::default() })),
        idle: Duration::from_secs(3600),
        started: Instant::now(),
        _lock: File::create(data.join("keeper.lock")).unwrap(),
    })
}

fn push_until_closed(k: &Arc<Keeper>) {
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        {
            let Ok(mut st) = k.state.lock() else { break };
            if st.subscribers.is_empty() {
                break;
            }
            k.broadcast(&mut st);
        }
        thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn a_window_whose_status_push_fails_is_closed_and_detached() {
    let data = PathBuf::from(format!("/tmp/cck-push-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = test_keeper(&data);
    let (window, keeper_end) = UnixStream::pair().unwrap();
    add_test_window(&k, keeper_end);
    assert_eq!(k.state.lock().unwrap().attached, 1);
    push_until_closed(&k);
    let end = Instant::now() + Duration::from_secs(3);
    while k.state.lock().unwrap().attached > 0 && Instant::now() < end {
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(k.state.lock().unwrap().attached, 0, "the window still counts as attached");
    assert!(k.state.lock().unwrap().subscribers.is_empty());
    drop(window);
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_closed_window_is_waited_for_with_background_mode_off() {
    if super::super::accept::few_descriptors::rerun("keeper::server::tests::a_closed_window_is_waited_for_with_background_mode_off").is_some() {
        return;
    }
    let data = PathBuf::from(format!("/tmp/cck-regrace-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = test_keeper(&data);
    k.state.lock().unwrap().settings.background = false;
    let (window, keeper_end) = UnixStream::pair().unwrap();
    add_test_window(&k, keeper_end);
    push_until_closed(&k);
    let end = Instant::now() + Duration::from_secs(3);
    while k.state.lock().unwrap().attached > 0 && Instant::now() < end {
        thread::sleep(Duration::from_millis(20));
    }
    thread::sleep(Duration::from_millis(300));
    let st = k.state.lock().unwrap();
    assert_eq!(st.attached, 0, "the window was closed");
    assert!(!st.stopping, "the keeper stopped for the window it closed itself");
    assert!(st.reattaching(Instant::now()), "it waits for the window to attach again");
    drop(st);
    let (again, keeper_end) = UnixStream::pair().unwrap();
    add_test_window(&k, keeper_end);
    assert!(k.state.lock().unwrap().reattach_until.is_none(), "a window back spends the grace");
    std::mem::forget(again);
    drop(window);
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_window_that_stops_reading_holds_up_no_push() {
    use std::io::{BufRead, BufReader};
    let data = PathBuf::from(format!("/tmp/cck-nonblock-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = test_keeper(&data);
    let (stuck, keeper_end) = UnixStream::pair().unwrap();
    add_test_window(&k, keeper_end);
    let (reading, keeper_end) = UnixStream::pair().unwrap();
    add_test_window(&k, keeper_end);
    let got = Arc::new(AtomicUsize::new(0));
    {
        let got = got.clone();
        thread::spawn(move || {
            for line in BufReader::new(reading).lines() {
                if line.is_err() {
                    break;
                }
                got.fetch_add(1, Ordering::SeqCst);
            }
        });
    }
    let mut slowest = Duration::ZERO;
    for _ in 0..300 {
        let began = Instant::now();
        {
            let mut st = k.state.lock().unwrap();
            k.broadcast(&mut st);
        }
        slowest = slowest.max(began.elapsed());
        thread::sleep(Duration::from_millis(1));
    }
    let reached = got.load(Ordering::SeqCst);
    drop(stuck);
    let _ = fs::remove_dir_all(&data);
    assert!(slowest < WINDOW_WRITE_TIMEOUT / 2, "a push held the state lock for {slowest:?}");
    assert!(reached > 0, "the window that reads got no status");
}

#[test]
fn a_host_gets_the_token_on_stdin() {
    let mut l = HostLaunch { program: "node".into(), args: vec![], env: vec![], token: None };
    host::hand_token("door-token", &mut l);
    assert_eq!(l.token, Some(host_proc::HandedToken("door-token".into())));
    assert!(l.env.contains(&("CC_HOST_TOKEN_ON_STDIN".into(), "1".into())));
    assert!(!l.env.iter().any(|(_, v)| v.contains("door-token")), "not in the environment");
}

#[test]
fn ops_are_listed() {
    let src = include_str!("mod.rs");
    let body = &src[src.find("fn handle(k: Arc<Keeper>").unwrap()..];
    let body = &body[..body.find("\n}\n").unwrap()];
    let mut answered: Vec<String> = Vec::new();
    for line in body.lines().map(str::trim_start) {
        if !line.starts_with('"') || !line.contains("=>") {
            continue;
        }
        let arms = line.split("=>").next().unwrap().split(" if ").next().unwrap();
        for op in arms.split('|').map(|a| a.trim().trim_matches('"')) {
            if !answered.iter().any(|o| o == op) {
                answered.push(op.to_string());
            }
        }
    }
    let mut listed: Vec<String> = OPS.iter().map(|s| s.to_string()).collect();
    answered.sort();
    listed.sort();
    assert_eq!(answered, listed, "an op the dispatcher answers is missing from OPS, or OPS names one it no longer answers");
}

const DOOR_TOKEN: &str = "0123456789abcdef0123456789abcdef";

fn keeper_with_a_host(data: &Path) -> Arc<Keeper> {
    let k = test_keeper(data);
    k.state.lock().unwrap().status = HostStatus::Ready(HostInfo { port: 4321, token: DOOR_TOKEN.into() });
    k
}

fn ask(sock: &Path, req: &Value, want: usize) -> Vec<String> {
    use std::io::BufRead;
    let mut s = UnixStream::connect(sock).unwrap();
    s.set_read_timeout(Some(Duration::from_millis(200))).unwrap();
    let mut r = BufReader::new(s.try_clone().unwrap());
    s.write_all(&json_line(req)).unwrap();
    let mut lines = Vec::new();
    let end = Instant::now() + Duration::from_secs(10);
    let mut line = String::new();
    while lines.len() < want && Instant::now() < end {
        match r.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) if line.ends_with('\n') => lines.push(std::mem::take(&mut line)),
            _ => continue,
        }
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

#[test]
fn no_reply_carries_the_token_to_a_process_that_is_not_a_window() {
    let data = PathBuf::from(format!("/tmp/cck-token-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = keeper_with_a_host(&data);
    let sock = k.sock.clone();
    {
        let k = k.clone();
        thread::spawn(move || accept_loop(&k));
    }
    let limited = limited::limited_token(DOOR_TOKEN);
    for op in OPS.iter().copied().filter(|op| !matches!(*op, "stop" | "restart")) {
        let req = match op {
            "attach" => json!({ "op": "attach", "protocol": KEEPER_PROTOCOL }),
            "set_background" => json!({ "op": "set_background", "on": true }),
            "switch" => json!({ "op": "switch", "source": { "commit": "abc" } }),
            "upgrade" => json!({ "op": "upgrade", "exe": "/tmp/centralu-keeper", "source": { "commit": "abc" } }),
            other => json!({ "op": other }),
        };
        let pushing = Arc::new(AtomicBool::new(op == "attach"));
        if op == "attach" {
            let (k2, pushing) = (k.clone(), pushing.clone());
            thread::spawn(move || {
                while pushing.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(50));
                    if let Ok(mut st) = k2.state.lock() {
                        k2.broadcast(&mut st);
                    }
                }
            });
        }
        let lines = ask(&sock, &req, if op == "attach" { 2 } else { usize::MAX });
        pushing.store(false, Ordering::SeqCst);
        assert!(!lines.is_empty(), "{op} answered nothing");
        for line in &lines {
            assert!(!line.contains(DOOR_TOKEN), "{op} handed the token to a process that is not a window: {line}");
        }
        match op {
            "status" | "attach" => {
                let first: Value = serde_json::from_str(&lines[0]).unwrap();
                assert_eq!(first["view"]["status"]["token"], json!(limited), "{op}");
                assert_eq!(first["view"]["rights"], json!("limited"), "{op}");
                if op == "attach" {
                    assert!(lines.len() >= 2, "the attach got no pushed status to check");
                    let pushed: Value = serde_json::from_str(&lines[1]).unwrap();
                    assert_eq!(pushed["view"]["status"]["token"], json!(limited));
                }
            }
            "switch" | "upgrade" => assert!(lines[0].contains("gone: "), "{op}: {}", lines[0]),
            "system_ending" => assert!(lines[0].contains("window_only"), "{op}: {}", lines[0]),
            _ => {}
        }
    }
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_window_gets_the_token_and_every_other_client_the_limited_credential() {
    let data = PathBuf::from(format!("/tmp/cck-rights-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = keeper_with_a_host(&data);
    let token = |v: &KeeperView| match &v.status {
        HostStatus::Ready(i) => i.token.clone(),
        _ => panic!("no host"),
    };
    {
        let st = k.state.lock().unwrap();
        assert_eq!(token(&k.view(&st, true)), DOOR_TOKEN);
        assert_eq!(k.view(&st, true).rights.as_deref(), Some("full"));
        assert_eq!(token(&k.view(&st, false)), limited::limited_token(DOOR_TOKEN));
    }
    let (w1, k1) = UnixStream::pair().unwrap();
    let (w2, k2) = UnixStream::pair().unwrap();
    add_test_window(&k, k1);
    add_test_window(&k, k2);
    {
        let mut st = k.state.lock().unwrap();
        assert!(st.subscribers.iter().all(|w| !w.full), "a process that is not a window was taken for one");
        st.subscribers[0].full = true;
        k.broadcast(&mut st);
    }
    let read = |s: &UnixStream| {
        use std::io::BufRead;
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut line = String::new();
        BufReader::new(s.try_clone().unwrap()).read_line(&mut line).unwrap();
        line
    };
    assert!(read(&w1).contains(DOOR_TOKEN));
    let other = read(&w2);
    assert!(!other.contains(DOOR_TOKEN) && other.contains(&limited::limited_token(DOOR_TOKEN)));
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn only_the_accepted_window_executable_gets_the_token() {
    const NAME: &str = "keeper::server::tests::only_the_accepted_window_executable_gets_the_token";
    if let Ok(sock) = std::env::var("CCK_TEST_CLIENT_SOCK") {
        let lines = ask(Path::new(&sock), &json!({ "op": "status" }), 1);
        println!("REPLY {}", lines.first().map(|l| l.trim()).unwrap_or(""));
        return;
    }
    let data = PathBuf::from(format!("/tmp/cck-named-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(data.join("elsewhere")).unwrap();
    let k = keeper_with_a_host(&data);
    let sock = k.sock.clone();
    {
        let k = k.clone();
        thread::spawn(move || accept_loop(&k));
    }
    let window = data.join("centralu");
    let renamed = data.join("elsewhere").join("centralu");
    for copy in [&window, &renamed] {
        fs::copy(std::env::current_exe().unwrap(), copy).unwrap();
    }
    k.state.lock().unwrap().desired.bundle_path = Some(window.to_string_lossy().to_string());
    let status_of = |exe: &Path| -> Value {
        let out = std::process::Command::new(exe)
            .args(["--exact", NAME, "--nocapture", "--test-threads=1"])
            .env("CCK_TEST_CLIENT_SOCK", &sock)
            .env_remove("CC_KEEPER_TEST_WINDOW_EXE")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        let reply = stdout.lines().find_map(|l| l.find("REPLY ").map(|at| l[at + 6..].to_string())).unwrap_or_else(|| {
            panic!("the copy made no request ({}): {stdout}
{}", out.status, String::from_utf8_lossy(&out.stderr))
        });
        serde_json::from_str(&reply).unwrap()
    };
    let v = status_of(&window);
    assert_eq!(v["view"]["status"]["token"], json!(DOOR_TOKEN), "{v}");
    assert_eq!(v["view"]["rights"], json!("full"));
    let v = status_of(&renamed);
    assert_eq!(v["view"]["status"]["token"], json!(limited::limited_token(DOOR_TOKEN)), "{v}");
    assert_eq!(v["view"]["rights"], json!("limited"));
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_window_whose_executable_an_update_replaced_can_still_stop_for_the_update() {
    use std::io::BufRead;
    use std::process::{Command, Stdio};
    const NAME: &str = "keeper::server::tests::a_window_whose_executable_an_update_replaced_can_still_stop_for_the_update";
    if let Ok(judge) = std::env::var("CCK_TEST_JUDGE_SOCK") {
        let _attached = std::env::var("CCK_TEST_ATTACH_SOCK").ok().map(|sock| {
            let mut s = UnixStream::connect(sock).unwrap();
            s.write_all(&json_line(&json!({ "op": "attach", "protocol": KEEPER_PROTOCOL }))).unwrap();
            let mut answer = String::new();
            BufReader::new(s.try_clone().unwrap()).read_line(&mut answer).unwrap();
            s
        });
        println!("READY");
        let mut go = String::new();
        std::io::stdin().read_line(&mut go).unwrap();
        let mut j = UnixStream::connect(judge).unwrap();
        let _ = std::io::Read::read(&mut j, &mut [0u8; 1]);
        return;
    }
    let data = PathBuf::from(format!("/tmp/cck-replaced-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = keeper_with_a_host(&data);
    {
        let k = k.clone();
        thread::spawn(move || accept_loop(&k));
    }
    let app = data.join("Centralu.app");
    let bundle_with_window = |app: &Path| {
        fs::create_dir_all(app.join("Contents").join("MacOS")).unwrap();
        fs::copy(std::env::current_exe().unwrap(), app.join("Contents").join("MacOS").join("centralu")).unwrap();
    };
    bundle_with_window(&app);
    let window = app.join("Contents").join("MacOS").join("centralu");
    k.state.lock().unwrap().desired.bundle_path = Some(app.to_string_lossy().to_string());
    let judge_sock = data.join("judge.sock");
    let judging = UnixListener::bind(&judge_sock).unwrap();
    let start = |attach: bool| {
        let mut c = Command::new(&window);
        c.args(["--exact", NAME, "--nocapture", "--test-threads=1"])
            .env("CCK_TEST_JUDGE_SOCK", &judge_sock)
            .env_remove("CC_KEEPER_TEST_WINDOW_EXE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if attach {
            c.env("CCK_TEST_ATTACH_SOCK", &k.sock);
        }
        let mut child = c.spawn().unwrap();
        let mut out = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        while !line.contains("READY") {
            line.clear();
            assert!(out.read_line(&mut line).unwrap() > 0, "the copy ended before it was ready");
        }
        (child, out)
    };
    let (mut window_proc, _window_out) = start(true);
    let (mut stranger, _stranger_out) = start(false);
    assert_eq!(k.attached_windows().len(), 1, "the copy at the accepted path attached as a window");
    let staging = data.join("Centralu.app.new");
    let aside = data.join("Centralu.app.old-1");
    bundle_with_window(&staging);
    fs::rename(&app, &aside).unwrap();
    fs::rename(&staging, &app).unwrap();
    fs::remove_dir_all(&aside).unwrap();
    let judged = |child: &mut std::process::Child| {
        writeln!(child.stdin.as_mut().unwrap()).unwrap();
        let (s, _) = judging.accept().unwrap();
        assert_eq!(crate::os::peer_pid(&s).unwrap(), child.id());
        (k.judge_window_for_update(&s), k.may_tell_system_ending(&s))
    };
    assert_eq!(judged(&mut window_proc), (Ok(()), true), "the attached window after its executable was replaced");
    let (stranger_judged, stranger_ending) = judged(&mut stranger);
    assert!(stranger_judged.as_ref().is_err_and(|e| e.contains("no Centralu window attached")), "{stranger_judged:?}");
    assert!(!stranger_ending, "a process that never attached told the host the system is ending");
    for mut c in [window_proc, stranger] {
        let _ = c.kill();
        let _ = c.wait();
    }
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_window_that_attaches_again_after_an_install_can_still_stop_for_the_update() {
    use std::io::BufRead;
    use std::process::{Command, Stdio};
    const NAME: &str = "keeper::server::tests::a_window_that_attaches_again_after_an_install_can_still_stop_for_the_update";
    let attach = |sock: &str| {
        let mut s = UnixStream::connect(sock).unwrap();
        s.write_all(&json_line(&json!({ "op": "attach", "protocol": KEEPER_PROTOCOL }))).unwrap();
        let mut answer = String::new();
        BufReader::new(s.try_clone().unwrap()).read_line(&mut answer).unwrap();
        let rights = serde_json::from_str::<Value>(&answer).unwrap()["view"]["rights"].as_str().unwrap_or("").to_string();
        (s, rights)
    };
    if let Ok(judge) = std::env::var("CCK_TEST_REATTACH_JUDGE_SOCK") {
        let sock = std::env::var("CCK_TEST_REATTACH_SOCK").unwrap();
        let (first, _) = attach(&sock);
        println!("READY");
        let mut go = String::new();
        std::io::stdin().read_line(&mut go).unwrap();
        drop(first);
        let (_again, rights) = attach(&sock);
        println!("RIGHTS {rights}");
        std::io::stdin().read_line(&mut go).unwrap();
        let mut j = UnixStream::connect(judge).unwrap();
        let _ = std::io::Read::read(&mut j, &mut [0u8; 1]);
        return;
    }
    let data = PathBuf::from(format!("/tmp/cck-reattach-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let k = keeper_with_a_host(&data);
    {
        let k = k.clone();
        thread::spawn(move || accept_loop(&k));
    }
    let app = data.join("Centralu.app");
    let bundle_with_window = |app: &Path| {
        fs::create_dir_all(app.join("Contents").join("MacOS")).unwrap();
        fs::copy(std::env::current_exe().unwrap(), app.join("Contents").join("MacOS").join("centralu")).unwrap();
    };
    bundle_with_window(&app);
    k.state.lock().unwrap().desired.bundle_path = Some(app.to_string_lossy().to_string());
    let judge_sock = data.join("judge.sock");
    let judging = UnixListener::bind(&judge_sock).unwrap();
    let mut child = Command::new(app.join("Contents").join("MacOS").join("centralu"))
        .args(["--exact", NAME, "--nocapture", "--test-threads=1"])
        .env("CCK_TEST_REATTACH_JUDGE_SOCK", &judge_sock)
        .env("CCK_TEST_REATTACH_SOCK", &k.sock)
        .env_remove("CC_KEEPER_TEST_WINDOW_EXE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut wait_for = |what: &str| -> String {
        let mut line = String::new();
        while !line.contains(what) {
            line.clear();
            assert!(out.read_line(&mut line).unwrap() > 0, "the copy ended before it said {what}");
        }
        line[line.find(what).unwrap()..].trim_end().to_string()
    };
    wait_for("READY");
    assert_eq!(k.attached_windows().len(), 1, "the copy at the accepted path attached as a window");
    let staging = data.join("Centralu.app.new");
    let aside = data.join("Centralu.app.old-1");
    bundle_with_window(&staging);
    fs::rename(&app, &aside).unwrap();
    fs::rename(&staging, &app).unwrap();
    fs::remove_dir_all(&aside).unwrap();
    writeln!(child.stdin.as_mut().unwrap()).unwrap();
    assert_eq!(wait_for("RIGHTS"), "RIGHTS full", "the window that attached again has the token");
    let end = Instant::now() + Duration::from_secs(10);
    while k.state.lock().unwrap().subscribers.len() != 1 {
        assert!(Instant::now() < end, "the first attach's end was never seen");
        thread::sleep(Duration::from_millis(20));
    }
    writeln!(child.stdin.as_mut().unwrap()).unwrap();
    let (s, _) = judging.accept().unwrap();
    assert_eq!(crate::os::peer_pid(&s).unwrap(), child.id());
    assert_eq!(k.judge_window_for_update(&s), Ok(()), "the window that attached again after its executable was replaced");
    let _ = child.kill();
    let _ = child.wait();
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_stop_for_update_needs_a_window_a_host_that_takes_it_and_a_keeper_at_rest() {
    let mut st = State::new(BuildSource::dev(), Settings::default());
    let host_not_up = stop_for_update_refusal(&st, true).expect("a host that has not said it takes the line");
    st.host_stops_for_update = true;
    assert_eq!(stop_for_update_refusal(&st, true), None);
    assert_eq!(stop_for_update_refusal(&st, false), Some(NOT_A_WINDOW));
    st.stopping = true;
    let stopping = stop_for_update_refusal(&st, true).unwrap();
    let reasons = [host_not_up, stopping, NOT_A_WINDOW];
    for (i, a) in reasons.iter().enumerate() {
        assert!(reasons[i + 1..].iter().all(|b| a != b), "two refusals say the same: {a}");
        assert!(!a.contains("background mode"), "{a}");
    }
}

struct StopsTheHost(Arc<Keeper>);
impl Drop for StopsTheHost {
    fn drop(&mut self) {
        self.0.sup.shutdown();
    }
}

fn keeper_with_a_fake_host(data: &Path, script: &str) -> (Arc<Keeper>, PathBuf, u32) {
    struct Quiet;
    impl host_proc::StatusSink for Quiet {
        fn status(&self, _: &HostStatus) {}
    }
    let k = test_keeper(data);
    let file = data.join("told");
    let script = format!(r#"echo '{{"ready":true,"port":1,"token":"t"}}'; {script}"#);
    let f = file.to_string_lossy().to_string();
    let launcher: host_proc::Launcher = Arc::new(move || {
        Ok(host_proc::HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), script.clone()], env: vec![("F".into(), f.clone())], token: None })
    });
    assert!(k.sup.start(Arc::new(Quiet), launcher));
    let end = Instant::now() + Duration::from_secs(10);
    while k.sup.info().is_none() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    let pid = k.sup.pid().expect("the fake host did not start");
    {
        let mut st = k.state.lock().unwrap();
        st.status = HostStatus::Ready(HostInfo { port: 1, token: "t".into() });
        st.host_stops_for_update = true;
    }
    (k, file, pid)
}

fn stop_for_update_of(k: &Arc<Keeper>, host: u32, window: bool, wait: Duration) -> (bool, Value, bool, Duration) {
    use std::io::BufRead;
    let (mut keeper_end, window_end) = UnixStream::pair().unwrap();
    window_end.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
    let started = Instant::now();
    let stopping = {
        let k = k.clone();
        thread::spawn(move || k.stop_for_update(&mut keeper_end, if window { Ok(()) } else { Err("a test's caller".into()) }, wait))
    };
    let mut line = String::new();
    BufReader::new(window_end).read_line(&mut line).unwrap();
    let (took, host_alive) = (started.elapsed(), crate::os::pid_alive(host));
    (stopping.join().unwrap(), serde_json::from_str(&line).unwrap(), host_alive, took)
}

#[test]
fn a_stop_for_update_answers_once_the_host_is_gone_and_then_ends_the_keeper() {
    let data = PathBuf::from(format!("/tmp/cck-sfu-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let (k, told, host) = keeper_with_a_fake_host(
        &data,
        r#"while read l; do case "$l" in *'"op":"stop"'*'"forUpdate":true'*) echo update >> "$F"; sleep 0.5; exit 0;; esac; done"#,
    );
    let (stopped, answer, host_alive, _) = stop_for_update_of(&k, host, true, Duration::from_secs(10));
    assert_eq!(answer, json!({ "ok": true }));
    assert!(stopped, "the dispatcher is not told to end the keeper");
    assert!(!host_alive, "the answer came while the host was still running");
    assert_eq!(fs::read_to_string(&told).unwrap_or_default().trim(), "update", "the host was not told it stops for an update");
    assert!(!k.sock.exists(), "the socket is still there: a window could reach a keeper on its way out");
    assert!(k.state.lock().unwrap().stopping && !k.sup.is_running());
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_host_that_ignores_the_stop_for_an_update_is_terminated_once_the_wait_is_up() {
    let data = PathBuf::from(format!("/tmp/cck-sfu-deaf-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let (k, told, host) = keeper_with_a_fake_host(&data, r#"trap 'echo term >> "$F"; exit 0' TERM; while :; do sleep 0.05; done"#);
    let wait = Duration::from_millis(400);
    let (stopped, answer, host_alive, took) = stop_for_update_of(&k, host, true, wait);
    assert_eq!(answer, json!({ "ok": true }));
    assert!(stopped && !host_alive, "answered with the host still up");
    assert!(took >= wait, "it did not wait for the host to take the line: {took:?}");
    assert_eq!(fs::read_to_string(&told).unwrap_or_default().trim(), "term", "the host was not stopped with TERM");
    assert!(!k.sup.is_running(), "the host was started again");
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_stop_for_an_update_from_a_process_that_is_not_a_window_is_refused() {
    let data = PathBuf::from(format!("/tmp/cck-sfu-nowin-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data);
    fs::create_dir_all(&data).unwrap();
    let (k, told, host) = keeper_with_a_fake_host(&data, "while :; do sleep 0.05; done");
    let _stops = StopsTheHost(k.clone());
    let sock = k.sock.clone();
    {
        let k = k.clone();
        thread::spawn(move || accept_loop(&k));
    }
    let lines = ask(&sock, &json!({ "op": "stop", "forUpdate": true }), 1);
    assert!(lines.first().is_some_and(|l| l.contains("window_only")), "{lines:?}");
    assert!(crate::os::pid_alive(host) && sock.exists() && !k.state.lock().unwrap().stopping, "something stopped");
    assert_eq!(fs::read_to_string(&told).unwrap_or_default(), "");
    let _ = fs::remove_dir_all(&data);
}

fn serving(k: &Arc<Keeper>) -> PathBuf {
    let k2 = k.clone();
    thread::spawn(move || accept_loop(&k2));
    k.sock.clone()
}

#[test]
fn the_control_socket_is_bound_for_this_user_only() {
    let data = crate::keeper::test_support::temp_dir("sock-mode");
    let sock = data.0.join("keeper.sock");
    let _listener = bind_for_this_user_only_with_no_moment_open_to_others(&sock).unwrap();
    assert_eq!(fs::metadata(&sock).unwrap().permissions().mode() & 0o777, 0o600);
}

#[test]
fn the_control_socket_is_born_closed_to_others_before_any_chmod() {
    let data = crate::keeper::test_support::temp_dir("sock-born");
    let sock = data.0.join("keeper.sock");
    let _listener = super::start::bind_born_closed_to_others(&sock).unwrap();
    assert_eq!(fs::metadata(&sock).unwrap().permissions().mode() & 0o077, 0, "others could reach the socket before its chmod");
}

#[test]
fn the_state_file_a_person_reads_never_holds_the_token() {
    let data = crate::keeper::test_support::temp_dir("state-file");
    let k = keeper_with_a_host(&data.0);
    k.write_state_file();
    let written = fs::read_to_string(data.0.join("keeper.json")).unwrap();
    assert!(written.contains("\"frontDoor\""), "{written}");
    assert!(!written.contains(DOOR_TOKEN), "the token was written down: {written}");
    assert!(!written.contains(&limited::limited_token(DOOR_TOKEN)), "the limited credential was written down: {written}");
}

#[test]
fn an_earlier_build_asking_what_the_keeper_holds_is_told_nothing() {
    let data = crate::keeper::test_support::temp_dir("children");
    let k = test_keeper(&data.0);
    let lines = ask(&serving(&k), &json!({ "op": "children" }), 1);
    let answer: Option<Value> = lines.first().and_then(|l| serde_json::from_str(l).ok());
    assert_eq!(answer, Some(json!({ "ok": true, "children": [] })), "{lines:?}");
}

#[test]
fn a_window_quiet_for_longer_than_a_request_may_take_stays_attached() {
    use std::io::BufRead;
    let data = crate::keeper::test_support::temp_dir("quiet-window");
    let k = test_keeper(&data.0);
    let mut window = UnixStream::connect(serving(&k)).unwrap();
    window.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    window.write_all(&json_line(&json!({ "op": "attach", "protocol": KEEPER_PROTOCOL }))).unwrap();
    let mut answer = String::new();
    BufReader::new(window.try_clone().unwrap()).read_line(&mut answer).unwrap();
    assert!(answer.contains("\"ok\":true"), "{answer}");
    thread::sleep(REQUEST_READ_TIMEOUT + Duration::from_secs(1));
    assert_eq!(k.state.lock().unwrap().attached, 1, "a window that said nothing for a while was taken for gone");
    drop(window);
}

#[test]
fn windows_are_shown_the_front_door_never_the_hosts_own_port() {
    let data = crate::keeper::test_support::temp_dir("door-shown");
    let k = test_keeper(&data.0);
    sink(&k).status(&HostStatus::Ready(HostInfo { port: 4321, token: k.door.token().into() }));
    assert_eq!(k.door.target(), Some(4321), "the door does not lead to the host");
    let shown = k.state.lock().unwrap().status.clone();
    assert_eq!(shown, HostStatus::Ready(HostInfo { port: k.door.port(), token: k.door.token().into() }));
}

#[test]
fn a_host_of_beta_48_or_earlier_that_says_only_keeps_agents_is_stopped_as_a_quit() {
    let data = crate::keeper::test_support::temp_dir("swap-line");
    let k = test_keeper(&data.0);
    let sink = sink(&k);
    assert!(sink.json_line(&json!({ "swap": { "stopsForUpdate": true } })));
    assert!(k.state.lock().unwrap().host_stops_for_update);
    assert!(sink.json_line(&json!({ "swap": { "keepsAgents": true } })));
    assert!(!k.state.lock().unwrap().host_stops_for_update, "a host that never said it takes the stop for an update is sent one");
}
