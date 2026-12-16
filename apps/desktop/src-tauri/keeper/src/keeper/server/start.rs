use super::*;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Options {
    pub data_dir: Option<PathBuf>,
    pub host_source: Option<PathBuf>,
    pub bundle_path: Option<String>,
    pub app_version: Option<String>,
    pub take_over_fd: Option<i32>,
}

pub fn parse_args(args: &[String]) -> Options {
    let mut o = Options::default();
    let mut it = args.iter().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--data-dir" => o.data_dir = it.next().map(PathBuf::from),
            "--host-source" => o.host_source = it.next().map(PathBuf::from),
            "--bundle-path" => o.bundle_path = it.next().cloned(),
            "--app-version" => o.app_version = it.next().cloned(),
            "--take-over-fd" => o.take_over_fd = it.next().and_then(|s| s.parse().ok()),
            _ => {}
        }
    }
    if let Ok(p) = std::env::var("CC_KEEPER_HOST_SOURCE") {
        if !p.trim().is_empty() {
            o.host_source = Some(PathBuf::from(p));
        }
    }
    o
}

pub(in crate::keeper) fn own_build(o: &Options) -> BuildSource {
    match &o.host_source {
        Some(dir) => BuildSource::from_host_dir(dir, o.bundle_path.clone(), o.app_version.clone()),
        None => BuildSource::dev(),
    }
}

pub(in crate::keeper) fn missing_option(o: &Options) -> Option<&'static str> {
    (o.host_source.is_some() && o.app_version.as_deref().is_none_or(|v| v.trim().is_empty()))
        .then_some("--host-source without --app-version: the app's version is not compiled in, so a keeper running a built host must be told it")
}

pub(in crate::keeper) const EXIT_USAGE: i32 = 2;

pub(in crate::keeper) const EXIT_NO_TAKE_OVER: i32 = 7;

pub(in crate::keeper) const EXIT_NO_SOCKET: i32 = 5;

pub fn run(args: &[String]) -> i32 {
    let opts = parse_args(args);
    if opts.take_over_fd.is_some() {
        log("started to take over from another keeper, which this build no longer does (#1895 step 4); leaving everything to it");
        return EXIT_NO_TAKE_OVER;
    }
    let raised = os::raise_descriptor_limit();
    let data = opts.data_dir.clone().unwrap_or_else(super::data_dir);
    if let Some((from, to)) = raised {
        log(&format!("descriptor limit raised from {from} to {to}"));
    }
    if let Some(why) = missing_option(&opts) {
        log(&format!("not starting: {why}"));
        return EXIT_USAGE;
    }
    let sock = match a_socket_path_this_system_can_bind(&data) {
        Ok(sock) => sock,
        Err(why) => {
            log(&format!("not starting: {why}"));
            return EXIT_NO_SOCKET;
        }
    };
    if let Err(e) = move_the_legacy_folder_then_create_the_data_folder(&data) {
        log(&format!("cannot create the data folder {}: {e}", data.display()));
        return 1;
    }

    let lock = match OpenOptions::new().create(true).read(true).write(true).mode(0o600).open(data.join("keeper.lock")) {
        Ok(f) => f,
        Err(e) => {
            log(&format!("cannot open keeper.lock: {e}"));
            return 1;
        }
    };
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match os::try_lock(&lock) {
            Ok(true) => break,
            Ok(false) => {}
            Err(e) => {
                log(&format!("cannot lock keeper.lock: {e}"));
                return 1;
            }
        }
        if let Ok(v) = client::request(&sock, &json!({ "op": "status" }), Duration::from_secs(2)) {
            let pid = v.pointer("/view/keeper/pid").and_then(Value::as_u64).unwrap_or(0);
            log(&format!("another keeper (pid {pid}) already holds {}; leaving the host to it", data.display()));
            return EXIT_ALREADY_RUNNING;
        }
        if Instant::now() >= deadline {
            log("keeper.lock is held by a keeper that does not answer; giving up after 15s");
            return 4;
        }
        thread::sleep(Duration::from_millis(200));
    }
    record_lock_holder(&lock);

    let _ = fs::remove_file(&sock);
    let listener = match bind_for_this_user_only_with_no_moment_open_to_others(&sock) {
        Ok(l) => l,
        Err(e) => {
            log(&format!("cannot listen on {}: {e}", sock.display()));
            return EXIT_NO_SOCKET;
        }
    };

    remove_the_child_socket_a_dead_keeper_of_beta_48_or_older_left(&data);

    let desired = own_build(&opts);
    let settings = source::load_settings(&data);
    let door = match front_door::new_token().and_then(|t| FrontDoor::open(0, t)) {
        Ok(d) => d,
        Err(e) => {
            log(&format!("cannot open the front door: {e}"));
            return 6;
        }
    };
    let origin = content::own_origin(&data);
    let copies = source::Copies::new(&data, origin.dir().map(Path::to_path_buf));
    let keeper = Arc::new(Keeper {
        origin,
        info: KeeperInfo::of_this_process(&data, desired.clone()),
        data,
        sock,
        sup: Supervisor::new(),
        door,
        copies,
        state: Mutex::new(State::new(desired, settings)),
        idle: idle_limit(),
        started: Instant::now(),
        _lock: lock,
        listener,
    });
    log(&format!(
        "keeper {} started (pid {}, data {}, front door {}, background {}, idle limit {}s)",
        keeper.info.version,
        keeper.info.pid,
        keeper.data.display(),
        keeper.door.url(),
        keeper.state.lock().map(|s| s.settings.background).unwrap_or(false),
        keeper.idle.as_secs()
    ));
    log_origin(&keeper.origin);

    keeper.sup.start(sink(&keeper), launcher(&keeper));
    serve(keeper)
}

fn log_origin(origin: &content::Origin) {
    if let content::Origin::Content { dir, .. } = origin {
        log(&format!("running from verified content {}", dir.display()));
    }
}

fn record_lock_holder(mut lock: &File) {
    let _ = lock.set_len(0);
    let _ = lock.seek(std::io::SeekFrom::Start(0));
    let _ = writeln!(lock, "{}", std::process::id());
}

pub(super) fn a_socket_path_this_system_can_bind(data: &Path) -> Result<PathBuf, String> {
    let sock = socket_path(data);
    let bytes = sock.as_os_str().len();
    if bytes <= os::SOCKET_PATH_MAX_BYTES {
        return Ok(sock);
    }
    Err(format!(
        "the data folder {} is too deep for the keeper's socket: {} is {bytes} bytes and this system takes at most {}; choose a data folder with a shorter path",
        data.display(),
        sock.display(),
        os::SOCKET_PATH_MAX_BYTES
    ))
}

fn move_the_legacy_folder_then_create_the_data_folder(data: &Path) -> std::io::Result<()> {
    if let Some((from, to)) = super::prepare_default_dir(data, std::env::var("CC_DEV").as_deref() == Ok("1")) {
        log(&format!("data folder moved: {} -> {}", from.display(), to.display()));
    }
    fs::create_dir_all(data)
}

pub(super) fn bind_for_this_user_only_with_no_moment_open_to_others(sock: &Path) -> std::io::Result<UnixListener> {
    let listener = bind_born_closed_to_others(sock)?;
    let _ = fs::set_permissions(sock, fs::Permissions::from_mode(0o600));
    Ok(listener)
}

pub(super) fn bind_born_closed_to_others(sock: &Path) -> std::io::Result<UnixListener> {
    os::with_umask(0o077, || UnixListener::bind(sock))
}

fn remove_the_child_socket_a_dead_keeper_of_beta_48_or_older_left(data: &Path) {
    let _ = fs::remove_file(data.join("children.sock"));
}
