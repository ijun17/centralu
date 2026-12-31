use super::node::*;
#[cfg(unix)]
use crate::os::{ask_shell, pid_alive, probe_login_shell, signal_target};
use crate::os::ShellAnswer;
use crate::start_plan::Os;
use super::*;
use std::io::BufReader;

#[cfg(unix)]
#[test]
fn kill_group_signals_the_group_the_pid_leads_and_nothing_else() {
    use std::io::BufRead;
    use std::os::unix::process::{CommandExt, ExitStatusExt};

    let mut leader = Command::new("/bin/sh")
        .args(["-c", "sleep 60 & echo $!; wait"])
        .stdout(Stdio::piped())
        .process_group(0)
        .spawn()
        .unwrap();
    let mut bystander = Command::new("sleep").arg("60").process_group(0).spawn().unwrap();
    let mut line = String::new();
    BufReader::new(leader.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let member: u32 = line.trim().parse().unwrap();

    kill_group(leader.id());

    let end = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(st) = leader.try_wait().unwrap() {
            break Some(st);
        }
        if Instant::now() > end {
            break None;
        }
        thread::sleep(Duration::from_millis(20));
    };
    while pid_alive(member) && Instant::now() < end {
        thread::sleep(Duration::from_millis(20));
    }
    let member_gone = !pid_alive(member);
    let bystander_running = bystander.try_wait().unwrap().is_none();
    if status.is_none() {
        let _ = leader.kill();
        let _ = leader.wait();
    }
    if !member_gone {
        unsafe { libc::kill(member as i32, libc::SIGKILL) };
    }
    let _ = bystander.kill();
    let _ = bystander.wait();

    assert_eq!(status.and_then(|s| s.signal()), Some(libc::SIGTERM), "the group's leader got no SIGTERM");
    assert!(member_gone, "the leader's child in the same group is still running");
    assert!(bystander_running, "a process outside the group was signalled");
}

#[cfg(unix)]
#[test]
fn signals_go_only_to_a_real_pid_or_group() {
    assert_eq!(signal_target(0), None);
    assert_eq!(signal_target(1), None);
    assert_eq!(signal_target(i32::MAX as u32 + 1), None);
    assert_eq!(signal_target(u32::MAX), None);
    assert_eq!(signal_target(2), Some(2));
    assert_eq!(signal_target(12345), Some(12345));
}

#[test]
fn the_dev_host_is_started_directly_never_through_a_package_manager() {
    let launch = source_launch(&[]);
    let root = workspace_root();
    let program = launch.program.replace('\\', "/");
    for wrapper in ["pnpm", "npm", "npx", "yarn"] {
        assert!(!program.ends_with(&format!("/{wrapper}")) && program != wrapper, "{program}");
    }
    if os::RUNS_SH_SCRIPTS {
        assert!(launch.program.ends_with("node"), "{}", launch.program);
        assert_eq!(launch.args[..3], ["--import".to_string(), format!("{root}/node_modules/tsx/dist/loader.mjs"), format!("{root}/packages/agent-host/src/main.ts")]);
    } else {
        assert_eq!(launch.args[0], format!("{root}/node_modules/tsx/dist/cli.mjs"));
        assert_eq!(launch.args[1], format!("{root}/packages/agent-host/src/main.ts"));
    }
    assert!(launch.args.iter().any(|a| a == "--watch-parent"), "{:?}", launch.args);
    assert!(launch.env.iter().any(|(k, v)| k == "CC_DEV" && v == "1"));
}

#[cfg(unix)]
#[test]
fn a_host_leads_a_process_group_of_its_own() {
    use std::io::BufRead;
    let launch = HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), "echo $$ $(ps -o pgid= -p $$)".into()], env: vec![], token: None, node: None };
    let mut child = spawn_host(&launch).unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let _ = child.wait();
    let ids: Vec<u32> = line.split_whitespace().map(|s| s.parse().unwrap()).collect();
    assert_eq!(ids.len(), 2, "{line:?}");
    assert_eq!(ids[1], ids[0], "the host's group is not its own: {line:?}");
    assert_ne!(ids[1] as i32, unsafe { libc::getpgrp() }, "the host shares the supervisor's group");
}

#[cfg(unix)]
fn group_with_a_member(script: &str) -> (Child, u32) {
    use std::io::BufRead;
    use std::os::unix::process::CommandExt;
    let mut leader = Command::new("/bin/sh").args(["-c", script]).stdout(Stdio::piped()).process_group(0).spawn().unwrap();
    let mut line = String::new();
    BufReader::new(leader.stdout.take().unwrap()).read_line(&mut line).unwrap();
    (leader, line.trim().parse().unwrap())
}

#[cfg(unix)]
fn gone_within(pid: u32, limit: Duration) -> bool {
    let end = Instant::now() + limit;
    while pid_alive(pid) && Instant::now() < end {
        thread::sleep(Duration::from_millis(20));
    }
    !pid_alive(pid)
}

#[cfg(unix)]
#[test]
fn a_group_whose_number_now_belongs_to_a_live_process_is_not_signalled() {
    let (mut other, member) = group_with_a_member("sleep 60 & m=$!; trap '' TERM; echo $m; wait");
    stop_pid_gracefully(other.id(), None, || true);
    let member_survived = !gone_within(member, Duration::from_millis(300));
    unsafe {
        libc::kill(member as i32, libc::SIGKILL);
        libc::kill(other.id() as i32, libc::SIGKILL);
    }
    let _ = other.wait();
    assert!(member_survived, "a group whose leader's pid is someone else's now was signalled");
}

#[cfg(unix)]
#[test]
fn the_members_a_reaped_host_left_behind_still_get_term() {
    let (mut host, member) = group_with_a_member("sleep 60 & m=$!; trap 'exit 0' TERM; echo $m; wait");
    stop_child(&mut host);
    let member_gone = gone_within(member, Duration::from_secs(10));
    if !member_gone {
        unsafe { libc::kill(member as i32, libc::SIGKILL) };
    }
    assert!(member_gone, "the member of a reaped host's group was left running");
}

#[cfg(unix)]
#[test]
fn a_group_member_that_ignores_term_is_gone_after_the_host_stop() {
    let (mut host, member) = group_with_a_member("sh -c 'trap \"\" TERM; echo $$; exec sleep 60' & wait");
    stop_child(&mut host);
    let member_gone = gone_within(member, Duration::from_secs(5));
    if !member_gone {
        unsafe { libc::kill(member as i32, libc::SIGKILL) };
    }
    assert!(member_gone, "a member of the host's group that ignores TERM outlived the stop");
}

#[cfg(unix)]
#[test]
fn a_group_that_empties_on_term_is_stopped_without_the_kill_grace() {
    let (mut host, sleeper) = group_with_a_member("exec sleep 60 & m=$!; echo $m; wait");
    let started = Instant::now();
    stop_child(&mut host);
    let took = started.elapsed();
    let sleeper_gone = gone_within(sleeper, Duration::from_secs(5));
    if !sleeper_gone {
        unsafe { libc::kill(sleeper as i32, libc::SIGKILL) };
    }
    assert!(sleeper_gone);
    assert!(took < GROUP_KILL_GRACE, "an emptied group was still waited for: {took:?}");
}

#[test]
fn the_workspace_root_is_the_repository_root() {
    assert!(Path::new(&workspace_root()).join("pnpm-workspace.yaml").is_file(), "{}", workspace_root());
}

#[test]
fn a_store_this_host_refuses_is_final_like_a_lock_conflict() {
    assert!(is_final_refusal("[agent-host] Another Centralu is already using this data (pid 42)."));
    assert!(is_final_refusal(
        "[agent-host] This data was written by a newer Centralu.\n  It can be read from store version 45 on"
    ));
    assert!(!is_final_refusal("agent-host exited (code Some(1))\nTypeError: x is undefined"));
    let gate = std::fs::read_to_string(Path::new(&workspace_root()).join("packages/agent-host/src/dev-services/store/reader-gate.ts")).unwrap();
    let refusals: Vec<&str> = gate.lines().filter(|line| line.contains("[agent-host] This data was written by")).collect();
    assert_eq!(refusals.len(), 3, "{refusals:?}");
    for refusal in refusals {
        assert_eq!(after_exit(0, Duration::ZERO, refusal, Some(1)), AfterExit::GiveUp(refusal.into()));
    }
}

#[test]
fn counts_consecutive_failures_and_gives_up_after_five() {
    let quick = Duration::from_secs(1);
    assert_eq!(after_exit(0, quick, "", Some(1)), AfterExit::Retry { attempt: 1 });
    assert_eq!(after_exit(4, quick, "", Some(1)), AfterExit::Retry { attempt: 5 });
    match after_exit(5, quick, "boom", Some(1)) {
        AfterExit::GiveUp(m) => assert!(m.contains("boom") && m.contains("Some(1)"), "{m}"),
        other => panic!("expected to give up, got {other:?}"),
    }
}

#[test]
fn a_death_after_a_stable_run_starts_the_count_over() {
    assert_eq!(after_exit(5, STABLE_UPTIME, "", None), AfterExit::Retry { attempt: 1 });
}

#[test]
fn another_owner_of_the_data_is_reported_at_once() {
    let reason = "[agent-host] Another Centralu is already using this data (pid 7).";
    assert_eq!(after_exit(0, Duration::ZERO, reason, Some(1)), AfterExit::GiveUp(reason.into()));
}

#[test]
fn backoff_doubles_and_stops_at_five_seconds() {
    assert_eq!(backoff(1), Duration::from_millis(400));
    assert_eq!(backoff(2), Duration::from_millis(800));
    assert_eq!(backoff(9), Duration::from_millis(5000));
}

#[test]
fn a_supervisor_that_gave_up_can_be_claimed_again() {
    let sup = Supervisor::new();
    assert!(sup.claim(false), "starts for the first time");
    assert!(!sup.claim(true), "does not launch a second one while the watcher thread is running");

    sup.set_error("agent-host exited (code Some(1))");
    drop(Running(sup.clone()));

    assert!(sup.claim(true), "launches again once it has ended");
    assert_eq!(sup.last_error(), None, "a fresh attempt must not look like it failed instantly for the old reason");
}

#[cfg(unix)]
#[test]
fn a_host_launched_while_quitting_is_stopped_at_once() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    struct Quiet;
    impl StatusSink for Quiet {
        fn status(&self, _: &HostStatus) {}
    }
    let file = std::env::temp_dir().join(format!("cc-host-launch-race-{}", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let (release, wait) = mpsc::channel::<()>();
    let wait = Mutex::new(wait);
    let entered = Arc::new(AtomicBool::new(false));
    let launcher: Launcher = {
        let entered = entered.clone();
        let file = file.to_string_lossy().to_string();
        Arc::new(move || {
            entered.store(true, Ordering::SeqCst);
            let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(10));
            Ok(HostLaunch {
                program: "/bin/sh".into(),
                args: vec!["-c".into(), "echo $$ > \"$F\"; while :; do sleep 0.05; done".into()],
                env: vec![("F".into(), file.clone())],
                token: None,
                node: None,
            })
        })
    };
    let sup = Supervisor::new();
    assert!(sup.start(Arc::new(Quiet), launcher));
    let end = Instant::now() + Duration::from_secs(10);
    while !entered.load(Ordering::SeqCst) && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    sup.shutdown();
    release.send(()).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while sup.is_running() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    let watching = sup.is_running();
    let pid = std::fs::read_to_string(&file).ok().and_then(|s| s.trim().parse::<u32>().ok());
    let running = pid.is_some_and(pid_alive);
    if let Some(pid) = pid.filter(|_| running) {
        unsafe { libc::kill(-(pid as i32), libc::SIGKILL) };
    }
    let _ = std::fs::remove_file(&file);
    assert!(!watching && !running, "a host started while quitting runs on (pid {pid:?}, watched: {watching})");
}

#[cfg(unix)]
#[test]
fn a_host_is_asked_to_stop_for_an_update_and_not_started_again() {
    use std::sync::atomic::{AtomicU32, Ordering};
    struct Quiet;
    impl StatusSink for Quiet {
        fn status(&self, _: &HostStatus) {}
    }
    let run = |name: &str, script: &str, wait: Duration| {
        let file = std::env::temp_dir().join(format!("cc-host-stop-update-{name}-{}", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let launches = Arc::new(AtomicU32::new(0));
        let launcher: Launcher = {
            let (launches, file, script) = (launches.clone(), file.to_string_lossy().to_string(), script.to_string());
            Arc::new(move || {
                launches.fetch_add(1, Ordering::SeqCst);
                Ok(HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), script.clone()], env: vec![("F".into(), file.clone())], token: None, node: None })
            })
        };
        let sup = Supervisor::new();
        assert!(sup.start(Arc::new(Quiet), launcher));
        let end = Instant::now() + Duration::from_secs(10);
        while sup.info().is_none() && Instant::now() < end {
            thread::sleep(Duration::from_millis(10));
        }
        let started = Instant::now();
        sup.stop_for_update(wait);
        let took = started.elapsed();
        let end = Instant::now() + Duration::from_secs(10);
        while sup.is_running() && Instant::now() < end {
            thread::sleep(Duration::from_millis(10));
        }
        let (told, running, launched) = (std::fs::read_to_string(&file).unwrap_or_default(), sup.is_running(), launches.load(Ordering::SeqCst));
        let _ = std::fs::remove_file(&file);
        (told, took, running, launched)
    };

    let ready = r#"echo '{"ready":true,"port":1,"token":"t"}'"#;
    let (told, took, running, launched) = run(
        "reads",
        &format!(r#"{ready}; while read l; do case "$l" in *'"op":"stop"'*'"forUpdate":true'*) echo asked >> "$F"; exit 0;; esac; done"#),
        Duration::from_secs(10),
    );
    assert_eq!(told.trim(), "asked", "the host was not asked to stop for an update");
    assert!(took < Duration::from_secs(5), "it waited out the host's grace instead of for its exit: {took:?}");
    assert!(!running && launched == 1, "the host was started again (launches {launched}, watched {running})");

    let (told, took, running, launched) = run("deaf", &format!(r#"{ready}; while :; do sleep 0.05; done"#), Duration::from_millis(300));
    assert_eq!(told, "");
    assert!(took >= Duration::from_millis(300), "it did not wait for the host: {took:?}");
    assert!(!running && launched == 1, "the host was started again (launches {launched}, watched {running})");
}

#[cfg(unix)]
#[test]
fn a_host_that_ended_is_reported_down_before_the_wait_that_precedes_its_restart() {
    use std::sync::atomic::{AtomicU32, Ordering};
    struct QuitsOnRestarting(Supervisor);
    impl StatusSink for QuitsOnRestarting {
        fn status(&self, status: &HostStatus) {
            if matches!(status, HostStatus::Restarting { .. }) {
                self.0.shutdown();
            }
        }
    }
    let launches = Arc::new(AtomicU32::new(0));
    let launcher: Launcher = {
        let launches = launches.clone();
        Arc::new(move || {
            launches.fetch_add(1, Ordering::SeqCst);
            Ok(HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), "exit 1".into()], env: vec![], token: None, node: None })
        })
    };
    let sup = Supervisor::new();
    assert!(sup.start(Arc::new(QuitsOnRestarting(sup.clone())), launcher));
    assert!(wait_until(Duration::from_secs(10), || !sup.is_running()));
    assert_eq!(launches.load(Ordering::SeqCst), 1, "the restart was reported only once its wait was over");
}

#[test]
fn no_restart_while_the_app_is_quitting() {
    let sup = Supervisor::new();
    sup.shutdown();
    assert!(!sup.claim(true));
}

#[test]
fn a_missing_node_is_not_remembered_but_a_found_one_is() {
    let cache = std::sync::OnceLock::new();
    assert_eq!(
        remember_found(&cache, || Err("could not find Node.js".into())),
        Err("could not find Node.js".to_string())
    );
    assert_eq!(
        remember_found(&cache, || Ok("/opt/homebrew/bin/node".into())),
        Ok("/opt/homebrew/bin/node".to_string())
    );
    assert_eq!(
        remember_found(&cache, || panic!("a successful find is not asked for again")),
        Ok("/opt/homebrew/bin/node".to_string())
    );
}

fn read(out: &str) -> ShellAnswer {
    let mut answer = ShellAnswer::default();
    let _ = out.lines().any(|line| answer.read_line(line));
    answer
}

#[cfg(unix)]
#[test]
fn picks_the_marked_lines_only() {
    let out = "Welcome to zsh!\n__CC_NODE__:/bin/sh\n  __CC_PATH__:/usr/bin:/bin\r\nsome trailing noise\n";
    assert_eq!(read(out), ShellAnswer { node: Some("/bin/sh".into()), path: Some("/usr/bin:/bin".into()) });
}

#[test]
fn the_path_goes_only_to_the_start_that_asked_the_shell_so_a_later_host_asks_it_again() {
    let node = fake_node("v99.0.0", "cc-test-node-hands-path");
    let cache = std::sync::OnceLock::new();
    let first = resolve_with(&cache, None, || ShellAnswer { node: Some(node.clone()), path: Some("/shell/bin".into()) }).unwrap();
    let search = first.search.clone();
    assert!(search.is_some(), "the times of a search are said once it was made");
    assert_eq!(first, FoundNode { program: node.clone(), path_of_the_shell_asked_just_now: Some("/shell/bin".into()), search, of_the_last_start: false });
    assert_eq!(path_the_host_gets(first), Some("/shell/bin".into()));
    let later = resolve_with(&cache, None, || panic!("a Node that was found is not looked for again")).unwrap();
    assert_eq!(later, FoundNode { program: node, path_of_the_shell_asked_just_now: None, search: None, of_the_last_start: false });
    assert_eq!(path_the_host_gets(later), None, "nor one this process inherited");
}

#[test]
fn the_node_of_the_last_start_is_not_asked_for_its_version_again_and_spares_the_shell_where_one_is_asked() {
    let node = fake_node("v18.0.0", "cc-test-node-of-the-last-start");
    let known = Path::new(&node).canonicalize().unwrap();
    let cache = std::sync::OnceLock::new();
    if Os::current() == Os::Windows {
        let found = resolve_with(&cache, Some(&known), || ShellAnswer { node: Some(node.clone()), path: None }).unwrap();
        assert_eq!((found.program, found.of_the_last_start), (node, false));
        return;
    }
    let found = resolve_with(&cache, Some(&known), || panic!("the login shell is not asked")).unwrap();
    let program = known.to_string_lossy().to_string();
    assert_eq!(found, FoundNode { program, path_of_the_shell_asked_just_now: None, search: None, of_the_last_start: true });
    assert_eq!(cache.get(), None, "it is compared again at the next start");
}

#[cfg(unix)]
#[test]
fn a_remembered_node_whose_host_never_got_ready_is_forgotten_and_one_that_did_is_kept() {
    struct Quiet;
    impl StatusSink for Quiet {
        fn status(&self, _: &HostStatus) {}
    }
    let data = std::env::temp_dir().join(format!("cc-node-forgotten-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(&data).unwrap();
    let node = fake_node("v99.0.0", "cc-test-node-forgotten");
    let said = serde_json::json!({ "node": { "path": node, "version": "v99.0.0" } }).to_string();
    let remembered = RememberedNode::in_folder(&data);
    let ready = r#"echo '{"ready":true,"port":1,"token":"t"}'"#;
    let known_at_each_launch = |first: &str| {
        remembered.told(&serde_json::json!({ "path": node, "version": "v99.0.0" }));
        let known = Arc::new(Mutex::new(Vec::new()));
        let launcher: Launcher = {
            let (known, remembered, first, second) = (known.clone(), remembered.clone(), first.to_string(), format!("{ready}; echo '{said}'; exec sleep 30"));
            Arc::new(move || {
                let mut known = known.lock().unwrap();
                known.push(remembered.still_the_same_file().is_some());
                let script = if known.len() == 1 { first.clone() } else { second.clone() };
                let node = LaunchedNode { remembered: remembered.clone(), of_the_last_start: known.len() == 1 };
                Ok(HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), script], env: vec![], token: None, node: Some(node) })
            })
        };
        let sup = Supervisor::new();
        assert!(sup.start(Arc::new(Quiet), launcher));
        let again = wait_until(Duration::from_secs(10), || known.lock().unwrap().len() == 2 && sup.info().is_some());
        let told = wait_until(Duration::from_secs(10), || remembered.still_the_same_file().is_some());
        sup.shutdown();
        assert!(again && told, "second launch {again}, told its Node {told}");
        let known = known.lock().unwrap().clone();
        known
    };
    assert_eq!(known_at_each_launch("exit 1"), [true, false]);
    assert_eq!(known_at_each_launch(&format!("{ready}; exit 1")), [true, true]);
    let _ = std::fs::remove_dir_all(&data);
}

fn path_the_host_gets(node: FoundNode) -> Option<std::ffi::OsString> {
    let cmd = host_command(&bundled_launch_on(node, RememberedNode::in_folder(Path::new("no-such-folder")), std::path::Path::new("main.mjs"), &[]), &[]);
    let set = cmd.get_envs().find(|(name, _)| *name == "CC_SHELL_PATH");
    set.expect("the variable is set or removed, never inherited").1.map(Into::into)
}

#[test]
fn ignores_a_path_that_is_not_there() {
    for out in ["__CC_NODE__:\n__CC_PATH__:\n", "__CC_NODE__:/nope/node\n", "node not found\n"] {
        assert_eq!(read(out), ShellAnswer::default(), "{out}");
    }
}

#[test]
fn compares_versions_as_numbers_not_text() {
    assert!(version_parts("v22.3.1") > version_parts("v9.11.2"));
    assert_eq!(version_parts("v22.3.1"), vec![22, 3, 1]);
    assert_eq!(version_parts("lts/*"), Vec::<u32>::new());
    assert_eq!(version_parts(""), Vec::<u32>::new());
}

fn fake_node(version: &str, name: &str) -> String {
    let name = format!("{name}-{}", std::process::id());
    #[cfg(windows)]
    {
        let path = std::env::temp_dir().join(format!("{name}.cmd"));
        std::fs::write(&path, format!("@echo {version}\r\n")).unwrap();
        path.to_string_lossy().to_string()
    }
    #[cfg(not(windows))]
    {
        let path = std::env::temp_dir().join(name).to_string_lossy().to_string();
        write_script_through_a_child_so_no_forking_test_thread_holds_it_open(&format!("#!/bin/sh\necho {version}\n"), &path);
        path
    }
}

pub(crate) fn write_script_through_a_child_so_no_forking_test_thread_holds_it_open(body: &str, path: &str) {
    let written = Command::new("/bin/sh")
        .args(["-c", "rm -f \"$2\" && printf '%s' \"$1\" > \"$2\" && chmod 755 \"$2\"", "sh", body, path])
        .status()
        .unwrap();
    assert!(written.success(), "could not write {path}");
}

#[test]
fn rejects_a_node_that_is_too_old() {
    let path = fake_node("v20.11.1", "cc-test-node-old");
    let err = check_node_version(&path).unwrap_err();
    assert!(err.contains("or newer is required"), "{err}");
    assert!(err.contains("v20.11.1"), "{err}");
}

#[test]
fn accepts_a_node_that_is_new_enough() {
    let path = fake_node("v22.14.0", "cc-test-node-ok");
    assert_eq!(check_node_version(&path), Ok(path));
}

#[test]
fn rejects_a_22_below_the_floor_and_names_it() {
    for old in ["v22.12.0", "v22.13.1", "v22.0.0"] {
        let path = fake_node(old, "cc-test-node-22-old");
        let err = check_node_version(&path).unwrap_err();
        assert!(err.contains(&format!("Node {} or newer is required", floor_text(min_node().unwrap()))), "{err}");
        assert!(err.contains(old), "{err}");
        assert!(err.contains("crashes on its first use"), "{err}");
    }
}

#[test]
fn the_floor_is_the_npm_packages_engines_and_nothing_else() {
    assert_eq!(floor_of(">=22.14.0"), Some([22, 14, 0]));
    assert_eq!(floor_of(">=22.14"), Some([22, 14, 0]));
    assert_eq!(floor_of(">=22"), None);
    assert_eq!(floor_of("^22.14.0"), None);
    assert_eq!(min_node(), Ok([22, 14, 0]));
    let floor = min_node().unwrap();
    assert_eq!(floor_text(floor).split('.').count(), 3);
    assert!(!below_floor(&floor_text(floor), floor));
    assert!(!below_floor(&format!("v{}.0.0", floor[0] + 2), floor));
    let just_below = if floor[2] > 0 {
        [floor[0], floor[1], floor[2] - 1]
    } else if floor[1] > 0 {
        [floor[0], floor[1] - 1, 99]
    } else {
        [floor[0] - 1, 99, 99]
    };
    assert!(below_floor(&floor_text(just_below), floor));
}

#[test]
fn the_floor_check_agrees_with_the_hubs_and_the_launchers() {
    const FIXTURE: &str = include_str!("../../../../../../tooling/fixtures/node-floor.json");
    let fixture: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
    let floor = floor_of(&format!(">={}", fixture["floor"].as_str().unwrap())).unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(cases.len() > 10, "the fixture lists its cases");
    for case in cases {
        let found = case["found"].as_str().unwrap();
        assert_eq!(below_floor(found, floor), case["below"].as_bool().unwrap(), "{found:?} against {}", floor_text(floor));
    }
}

#[test]
fn a_package_json_with_no_usable_floor_is_a_sentence_naming_it_not_a_panic() {
    let bad = |m: &str| read_floor(m).unwrap_err();
    assert!(bad(r#"{"engines":{"node":">=22"}}"#).contains("\">=22\", not a plain floor"));
    assert!(bad(r#"{"engines":{"node":"^22.14.0"}}"#).contains("^22.14.0"));
    assert!(bad(r#"{"name":"centralu"}"#).contains("no engines.node"));
    assert!(bad("not json").contains("not JSON"));
    assert_eq!(read_floor(r#"{"engines":{"node":">=20.1.0"}}"#), Ok([20, 1, 0]));
}

#[test]
fn a_prerelease_of_the_floor_is_below_it_and_unreadable_output_is_let_through() {
    let at_floor = fake_node("v22.14.0-rc.1", "cc-test-node-rc-at");
    assert!(check_node_version(&at_floor).unwrap_err().contains("v22.14.0-rc.1"));
    let below = fake_node("v22.13.1-rc.1", "cc-test-node-rc-below");
    assert!(check_node_version(&below).unwrap_err().contains("v22.13.1-rc.1"));
    let above = fake_node("v22.15.0-rc.1", "cc-test-node-rc-above");
    assert_eq!(check_node_version(&above), Ok(above.clone()));
    assert_eq!(version_parts("v22.14.0-rc.1+build5"), vec![22, 14, 0]);
    let garbage = fake_node("Segmentation fault", "cc-test-node-garbage");
    assert_eq!(check_node_version(&garbage), Ok(garbage.clone()));
}

#[test]
fn passes_when_the_version_cannot_be_read() {
    let path = fake_node("banana", "cc-test-node-weird");
    assert_eq!(check_node_version(&path), Ok(path));
}

#[cfg(unix)]
#[test]
fn finds_the_node_this_shell_knows() {
    let Ok(shell) = std::env::var("SHELL") else { return };
    if !Path::new(&shell).exists() {
        return;
    }
    let is_node = |line: &str| Path::new(line.trim()).is_absolute().then(|| line.trim().to_string());
    let mut said = None;
    ask_shell(&shell, "command -v node", std::time::Duration::from_secs(30), |line| {
        said = is_node(line);
        said.is_some()
    });
    let Some(expected) = said else { return };
    if !Path::new(&expected).exists() {
        return;
    }
    assert_eq!(probe_login_shell().node, Some(expected.clone()));
    assert_eq!(resolve_node(None).map(|n| n.program), Ok(expected));
}

#[test]
fn moves_on_when_the_shell_node_is_too_old() {
    let old = fake_node("v18.20.4", "cc-test-node-shell-old");
    let new = fake_node("v22.15.0", "cc-test-node-brew-new");
    assert_eq!(pick_node(Some(old), vec![new.clone()], check_node_version), Ok(new));
}

#[test]
fn explains_the_old_version_when_there_is_nothing_newer() {
    let old = fake_node("v18.20.4", "cc-test-node-only-old");
    let err = pick_node(Some(old), vec!["/nope/node".into()], check_node_version).unwrap_err();
    assert!(err.contains("v18.20.4"), "{err}");
    assert!(!err.contains("Could not find"), "{err}");
}

#[test]
fn reports_every_place_it_looked_when_nothing_is_there() {
    let err = pick_node(None, vec!["/nope/a/node".into(), "/nope/b/node".into()], check_node_version).unwrap_err();
    assert!(err.contains(first_look(Os::current())), "{err}");
    assert!(err.contains("/nope/a/node") && err.contains("/nope/b/node"), "{err}");
}

#[test]
fn looks_where_windows_installers_put_node() {
    let env = |name: &str| {
        match name {
            "ProgramFiles" | "ProgramW6432" => Some("C:\\Program Files"),
            "LOCALAPPDATA" => Some("C:\\Users\\me\\AppData\\Local"),
            "NVM_SYMLINK" => Some("C:\\nvm4w\\nodejs"),
            "NVM_HOME" => Some("C:\\Users\\me\\AppData\\Local\\nvm"),
            "USERPROFILE" => Some("C:\\Users\\me"),
            _ => None,
        }
        .map(String::from)
    };
    let paths = windows_node_paths(env, |_| vec!["v22.3.1".into(), "v20.1.0".into()]);
    assert_eq!(
        paths,
        vec![
            "C:\\Program Files\\nodejs\\node.exe",
            "C:\\Users\\me\\AppData\\Local\\Programs\\nodejs\\node.exe",
            "C:\\Users\\me\\AppData\\Local\\Volta\\bin\\node.exe",
            "C:\\nvm4w\\nodejs\\node.exe",
            "C:\\Users\\me\\AppData\\Local\\nvm\\v22.3.1\\node.exe",
            "C:\\Users\\me\\AppData\\Local\\nvm\\v20.1.0\\node.exe",
            "C:\\Users\\me\\scoop\\shims\\node.exe",
            "C:\\Users\\me\\scoop\\apps\\nodejs\\current\\node.exe",
            "C:\\Users\\me\\scoop\\apps\\nodejs-lts\\current\\node.exe",
        ],
        "ProgramFiles and ProgramW6432 name the same folder, so it is listed once"
    );
    assert!(windows_node_paths(|_| None, |_| Vec::new()).is_empty(), "nothing set, nothing guessed");
}

#[test]
fn a_windows_folder_named_in_two_cases_is_listed_once_as_windows_paths_ignore_case() {
    let env = |name: &str| match name {
        "ProgramFiles" => Some("C:\\Program Files".to_string()),
        "ProgramW6432" => Some("C:\\PROGRAM FILES".to_string()),
        _ => None,
    };
    assert_eq!(windows_node_paths(env, |_| Vec::new()), vec!["C:\\Program Files\\nodejs\\node.exe"]);
}

#[test]
fn a_relative_path_entry_is_never_searched() {
    use std::path::PathBuf;
    let base = std::env::temp_dir();
    let dirs = vec![PathBuf::from("bin"), base.join("a"), base.join("b")];
    let found = first_on_path(dirs, "node.exe", |p| p.starts_with("bin") || p.starts_with(base.join("b")));
    assert_eq!(found, Some(base.join("b").join("node.exe").to_string_lossy().to_string()));
}

#[test]
fn falls_back_to_a_real_path_when_the_shell_says_nothing() {
    let ok = fake_node("v22.14.0", "cc-test-node-fallback");
    assert_eq!(pick_node(None, vec!["/nope/node".into(), ok.clone()], check_node_version), Ok(ok));
}

#[test]
fn looks_where_version_managers_actually_put_node() {
    let paths = node_paths_under("/home/tester");
    for expected in [
        "/opt/homebrew/bin/node",
        "/home/tester/.volta/bin/node",
        "/home/tester/.local/share/mise/shims/node",
        "/home/tester/.asdf/shims/node",
    ] {
        assert!(paths.iter().any(|p| p == expected), "{expected} is not among the candidates: {paths:?}");
    }
}

#[test]
fn says_where_it_looked_when_there_is_no_node() {
    let msg = node_missing_message(&["login shell PATH".into(), "/opt/homebrew/bin/node".into()]);
    assert!(msg.contains("login shell PATH"));
    assert!(msg.contains("/opt/homebrew/bin/node"));
    assert!(msg.contains("22"));
}

#[cfg(unix)]
#[test]
fn a_host_is_stopped_pid_first_then_its_group_with_stdin_held() {
    let file = std::env::temp_dir().join(format!("cc-host-stop-order-{}", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let script = r#"
        exec 3<&0
        ( trap '' TERM; read x <&3; echo eof >> "$F" ) &
        ( trap 'echo member-term >> "$F"; exit 0' TERM; while kill -0 $PPID 2>/dev/null; do sleep 0.05; done ) &
        trap 'echo leader-term >> "$F"' TERM
        echo ready >> "$F"
        while kill -0 $PPID 2>/dev/null; do sleep 0.05; done
    "#;
    let launch = HostLaunch {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), script.into()],
        env: vec![("F".into(), file.to_string_lossy().to_string())],
        token: None,
        node: None,
    };
    let mut child = spawn_host(&launch).unwrap();
    let _ends_the_group = GroupGuard(Some(child.id()));
    let read = || std::fs::read_to_string(&file).unwrap_or_default();
    let until = |what: &str| {
        let end = Instant::now() + Duration::from_secs(10);
        while !read().contains(what) && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    until("ready");
    let during = {
        let file = file.clone();
        std::thread::spawn(move || {
            std::thread::sleep(STOP_GRACE - Duration::from_secs(1));
            std::fs::read_to_string(&file).unwrap_or_default()
        })
    };
    let started = Instant::now();
    stop_child(&mut child);
    let took = started.elapsed();
    let during = during.join().unwrap();
    until("member-term");
    until("eof");
    let lines: Vec<String> = read().lines().map(str::to_string).filter(|l| l != "ready").collect();
    let _ = std::fs::remove_file(&file);
    assert_eq!(lines.first().map(String::as_str), Some("leader-term"), "the host's pid first: {lines:?}");
    assert!(lines.iter().any(|l| l == "member-term"), "the group gets TERM in the end: {lines:?}");
    assert!(during.contains("leader-term"), "{during:?}");
    assert!(!during.contains("member-term"), "the group was signalled within the grace: {during:?}");
    assert!(!during.contains("eof"), "stdin was closed within the grace: {during:?}");
    assert!(took >= STOP_GRACE, "a real grace before the group: {took:?}");
}

#[cfg(windows)]
#[test]
fn a_windows_host_is_asked_to_stop_by_closing_its_stdin() {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let launch = HostLaunch { program: format!("{root}\\System32\\findstr.exe"), args: vec!["x".into()], env: vec![], token: None, node: None };
    let mut child = spawn_host(&launch).unwrap();
    let started = Instant::now();
    stop_child(&mut child);
    assert!(started.elapsed() < STOP_GRACE, "stopped only after the grace: {:?}", started.elapsed());
}

fn host_that_ignores_the_polite_stop() -> HostLaunch {
    #[cfg(windows)]
    {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        HostLaunch { program: format!("{root}\\System32\\PING.EXE"), args: vec!["-n".into(), "60".into(), "127.0.0.1".into()], env: vec![], token: None, node: None }
    }
    #[cfg(not(windows))]
    {
        let script = "trap '' TERM; echo '{\"ready\":true,\"port\":1,\"token\":\"t\"}'; while kill -0 $PPID 2>/dev/null; do sleep 0.05; done";
        HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], env: vec![], token: None, node: None }
    }
}

#[test]
fn the_supervisor_answers_while_a_host_is_given_its_stop_grace() {
    struct Quiet;
    impl StatusSink for Quiet {
        fn status(&self, _: &HostStatus) {}
    }
    let launch = host_that_ignores_the_polite_stop();
    let sup = Supervisor::new();
    assert!(sup.start(Arc::new(Quiet), Arc::new(move || Ok(launch.clone()))));
    let end = Instant::now() + Duration::from_secs(10);
    let started = || if cfg!(windows) { sup.pid().is_some() } else { sup.info().is_some() };
    while !started() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(started(), "the host did not start");
    let began = Instant::now();
    let stopping = {
        let sup = sup.clone();
        thread::spawn(move || sup.shutdown())
    };
    let mut slowest = Duration::ZERO;
    loop {
        let asked = Instant::now();
        let pid = sup.pid();
        slowest = slowest.max(asked.elapsed());
        if pid.is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    stopping.join().unwrap();
    let stop_took = began.elapsed();
    assert!(stop_took >= STOP_GRACE, "the host did not need its grace: {stop_took:?}");
    assert!(slowest < Duration::from_secs(1), "the supervisor was locked while the host was being stopped: {slowest:?}");
}

#[cfg(windows)]
#[test]
fn a_windows_tree_is_not_ended_by_a_pid_once_its_host_has_ended_since_the_pid_may_be_someone_elses() {
    let mut other = spawn_host(&host_that_ignores_the_polite_stop()).unwrap();
    stop_pid_gracefully(other.id(), None, || true);
    let survived = other.try_wait().unwrap().is_none();
    let _ = other.kill();
    let _ = other.wait();
    assert!(survived, "taskkill /T ended a tree by a pid whose host had already ended");
}

#[cfg(unix)]
#[test]
fn the_token_is_the_first_line_on_the_hosts_stdin_and_never_printed() {
    let file = std::env::temp_dir().join(format!("cc-test-token-line-{}", std::process::id()));
    let _ = std::fs::remove_file(&file);
    let launch = HostLaunch {
        program: "/bin/sh".into(),
        args: vec!["-c".into(), "read line; echo \"$line\" > \"$F\"; env > \"$F.env\"".into()],
        env: vec![("F".into(), file.to_string_lossy().to_string())],
        token: Some(HandedToken("tok-0123456789abcdef".into())),
        node: None,
    };
    assert!(!format!("{launch:?}").contains("tok-0123"), "{launch:?}");
    let mut child = spawn_host(&launch).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while !file.with_extension("env").exists() && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(std::fs::read_to_string(&file).unwrap().trim(), r#"{"token":"tok-0123456789abcdef"}"#);
    assert!(!std::fs::read_to_string(file.with_extension("env")).unwrap().contains("tok-0123"), "not in the environment");
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_file(&file);
    let _ = std::fs::remove_file(file.with_extension("env"));
}

#[cfg(unix)]
pub(crate) struct GroupGuard(pub(crate) Option<u32>);

#[cfg(unix)]
impl GroupGuard {
    fn members(pgid: u32) -> Option<Vec<u32>> {
        if !cfg!(target_os = "linux") {
            return None;
        }
        let mut found = Vec::new();
        for entry in std::fs::read_dir("/proc").ok()?.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
            let Some(rest) = stat.rsplit_once(')').map(|(_, r)| r) else { continue };
            let mut fields = rest.split_whitespace();
            let (state, _ppid, group) = (fields.next(), fields.next(), fields.next());
            if state != Some("Z") && group.and_then(|g| g.parse::<u32>().ok()) == Some(pgid) {
                found.push(pid);
            }
        }
        Some(found)
    }
}

#[cfg(unix)]
impl Drop for GroupGuard {
    fn drop(&mut self) {
        let Some(pgid) = self.0 else { return };
        if Self::members(pgid).is_some_and(|m| m.is_empty()) {
            return;
        }
        kill_group_now(pgid);
        let end = Instant::now() + Duration::from_secs(5);
        while Self::members(pgid).is_some_and(|m| !m.is_empty()) && Instant::now() < end {
            thread::sleep(Duration::from_millis(20));
        }
        let left = Self::members(pgid).unwrap_or_default();
        if !thread::panicking() {
            assert!(left.is_empty(), "the group {pgid} still has live processes after it was killed: {left:?}");
        }
    }
}

#[test]
fn the_system_ending_lines_are_the_hosts_control_lines() {
    let said = |line: &str| serde_json::from_str::<serde_json::Value>(line).unwrap();
    assert_eq!(said(SYSTEM_ENDING_LINE), serde_json::json!({ "op": "system-ending" }));
    assert_eq!(said(SYSTEM_ENDING_CANCELLED_LINE), serde_json::json!({ "op": "system-ending", "cancelled": true }));
    assert_eq!(said(SYSTEM_ENDING_LOGOFF_LINE), serde_json::json!({ "op": "system-ending", "logoff": true }));
    assert!(!SYSTEM_ENDING_LINE.contains('\n') && !SYSTEM_ENDING_CANCELLED_LINE.contains('\n'));
}

#[test]
fn the_waits_for_a_host_cover_its_own_shutdown_bound() {
    #[cfg(windows)]
    assert!(STOP_GRACE > HOST_SHUTDOWN_BOUND, "a Windows host is given its whole shutdown: {STOP_GRACE:?}");
    assert!(STOP_FOR_UPDATE_WAIT > HOST_SHUTDOWN_BOUND, "{STOP_FOR_UPDATE_WAIT:?}");
    assert!(STOP_WAIT + HOST_STOP_AFTER_ASKING < Duration::from_secs(30), "{:?}", STOP_WAIT + HOST_STOP_AFTER_ASKING);
    #[cfg(unix)]
    assert!(HOST_STOP_AFTER_ASKING < STOP_WAIT, "{HOST_STOP_AFTER_ASKING:?}");
}

#[test]
fn a_bundle_starts_with_the_heap_flags_its_bundle_info_names_and_no_others() {
    let cases: serde_json::Value = serde_json::from_str(include_str!("../../../../../../tooling/fixtures/node-flags.json")).unwrap();
    let dir = std::env::temp_dir().join(format!("cc-node-flags-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let main = dir.join("main.mjs");
    let script_and_own = [main.to_string_lossy().to_string(), "--port".into(), "0".into(), "--watch-parent".into(), "--extra".into()];
    for case in cases["cases"].as_array().unwrap() {
        std::fs::write(dir.join("bundle-info.json"), serde_json::json!({ "protocolVersion": 2, "nodeFlags": case["nodeFlags"] }).to_string()).unwrap();
        let args = bundled_args(&main, &["--extra".into()]);
        let kept: Vec<String> = case["kept"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(args[..kept.len()], kept[..], "{case}");
        assert_eq!(args[kept.len()..], script_and_own[..], "{case}");
    }
    std::fs::remove_file(dir.join("bundle-info.json")).unwrap();
    assert_eq!(bundled_args(&main, &["--extra".into()]), script_and_own);
    std::fs::remove_dir_all(&dir).unwrap();
}
