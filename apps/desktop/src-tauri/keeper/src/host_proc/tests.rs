use super::node::*;
#[cfg(unix)]
use crate::os::{ask_shell, pid_alive, probe_login_shell, signal_target};
use crate::os::parse_probe_output;
use crate::start_plan::Os;
use super::*;
use std::io::BufReader;

/**
 * `kill_group` reaches the whole group the host leads and nothing outside it (#350). It does not
 * use `/bin/kill -TERM -<pid>`, which procps-ng 4.0.4 (Ubuntu 24.04) turns into a signal to the
 * group named by the pid's first digit: there the leader and its child below survive, and a
 * pid starting with 1 sends SIGTERM to every process of the user, this test's runner included.
 * macOS's `kill` reads the argument as a group, so only a Linux run tells the two apart.
 */
#[cfg(unix)]
#[test]
fn kill_group_signals_the_group_the_pid_leads_and_nothing_else() {
    use std::io::BufRead;
    use std::os::unix::process::{CommandExt, ExitStatusExt};

    // A leader of a group of its own with a child in that group, and a bystander in another.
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
    // Reparented once its shell ended, so it is reaped by whoever adopts it.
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
        // SAFETY: a plain syscall to the test's own grandchild.
        unsafe { libc::kill(member as i32, libc::SIGKILL) };
    }
    let _ = bystander.kill();
    let _ = bystander.wait();

    assert_eq!(status.and_then(|s| s.signal()), Some(libc::SIGTERM), "the group's leader got no SIGTERM");
    assert!(member_gone, "the leader's child in the same group is still running");
    assert!(bystander_running, "a process outside the group was signalled");
}

/// The numbers `kill(2)` reads as something other than one process or one group are never
/// signalled: 0 is the caller's own group, -1 is everyone, and a pid past `i32::MAX` would turn
/// negative (#350).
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

/// PA13: the dev host is started directly, never through a package manager. Killing the pnpm
/// wrapper left the real host orphaned holding its port (M1.5 defect 1); on Windows `.bin/tsx` is
/// an sh script `CreateProcessW` cannot start, so Node runs tsx's own entry. On unix Node runs the
/// host itself with tsx's loader, so the host is the process the keeper started (#538: the child
/// socket answers the host's exact pid).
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

/// PA13: a host leads a process group of its own, so the whole tree it starts (what it runs
/// without a session of its own) can be stopped as one. The "host" here reports its pid and its group.
#[cfg(unix)]
#[test]
fn a_host_leads_a_process_group_of_its_own() {
    use std::io::BufRead;
    let launch = HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), "echo $$ $(ps -o pgid= -p $$)".into()], env: vec![], token: None };
    let mut child = spawn_host(&launch).unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let _ = child.wait();
    let ids: Vec<u32> = line.split_whitespace().map(|s| s.parse().unwrap()).collect();
    assert_eq!(ids.len(), 2, "{line:?}");
    assert_eq!(ids[1], ids[0], "the host's group is not its own: {line:?}");
    // SAFETY: getpgrp takes no arguments.
    assert_ne!(ids[1] as i32, unsafe { libc::getpgrp() }, "the host shares the supervisor's group");
}

/// A group leader and the pid of a member it started in its group, read from its first line. A
/// script must print that line only once its own trap is set, so a signal sent after the read finds
/// the leader ready, and start the member before the trap, so the member keeps the default TERM.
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

/// Once the host has ended, its group's number may belong to someone else: when every member is
/// gone the number is free, and a new process that got the host's pid and leads a group of its
/// own would take our TERM. A live, non-zombie process under the ended host's pid is that someone
/// else, so its group is left alone. Here the "host" is seen as ended (`gone` says so at once)
/// while its pid still runs, as a reused number would.
#[cfg(unix)]
#[test]
fn a_group_whose_number_now_belongs_to_a_live_process_is_not_signalled() {
    let (mut other, member) = group_with_a_member("sleep 60 & m=$!; trap '' TERM; echo $m; wait");
    stop_pid_gracefully(other.id(), None, || true);
    let member_survived = !gone_within(member, Duration::from_millis(300));
    // SAFETY: plain syscalls to the test's own child and grandchild.
    unsafe {
        libc::kill(member as i32, libc::SIGKILL);
        libc::kill(other.id() as i32, libc::SIGKILL);
    }
    let _ = other.wait();
    assert!(member_survived, "a group whose leader's pid is someone else's now was signalled");
}

/// The other half: a host that ended (and was reaped) leaves its group's members behind, and they
/// still get TERM. That is the orphan sweep the group signal is for.
#[cfg(unix)]
#[test]
fn the_members_a_reaped_host_left_behind_still_get_term() {
    let (mut host, member) = group_with_a_member("sleep 60 & m=$!; trap 'exit 0' TERM; echo $m; wait");
    stop_child(&mut host);
    let member_gone = gone_within(member, Duration::from_secs(10));
    if !member_gone {
        // SAFETY: a plain syscall to the test's own grandchild.
        unsafe { libc::kill(member as i32, libc::SIGKILL) };
    }
    assert!(member_gone, "the member of a reaped host's group was left running");
}

/// The dev host runs the source from the workspace root, four folders above this crate (#440).
#[test]
fn the_workspace_root_is_the_repository_root() {
    assert!(Path::new(&workspace_root()).join("pnpm-workspace.yaml").is_file(), "{}", workspace_root());
}

/// A store a newer Centralu wrote is reported at once, like a lock conflict; a plain crash is
/// still retried (#292).
#[test]
fn a_store_too_new_is_final_like_a_lock_conflict() {
    assert!(is_final_refusal("[agent-host] Another Centralu is already using this data (pid 42)."));
    assert!(is_final_refusal(
        "[agent-host] This data was written by a newer Centralu.\n  It can be read from store version 45 on"
    ));
    assert!(!is_final_refusal("agent-host exited (code Some(1))\nTypeError: x is undefined"));
    let too_new = "[agent-host] This data was written by a newer Centralu.";
    assert_eq!(after_exit(0, Duration::ZERO, too_new, Some(1)), AfterExit::GiveUp(too_new.into()));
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

/// Retry can relaunch a supervisor that has given up, and does not launch a second one on
/// top of a running one (#184).
#[test]
fn a_supervisor_that_gave_up_can_be_claimed_again() {
    let sup = Supervisor::new();
    assert!(sup.claim(false), "starts for the first time");
    assert!(!sup.claim(true), "does not launch a second one while the watcher thread is running");

    // The watcher thread emitted Failed and ended.
    sup.set_error("agent-host exited (code Some(1))");
    drop(Running(sup.clone()));

    assert!(sup.claim(true), "launches again once it has ended");
    assert_eq!(sup.last_error(), None, "a fresh attempt must not look like it failed instantly for the old reason");
}

/// #840 item 10: a quit that comes while a host is being launched (the launcher copying a build,
/// say) finds no child to stop. The host started a moment later is stopped as soon as it has
/// started, not left to run on unsupervised.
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
    // The watcher ends once the host it started is stopped; the host may be stopped before it
    // got as far as writing its pid.
    let end = Instant::now() + Duration::from_secs(10);
    while sup.is_running() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    let watching = sup.is_running();
    let pid = std::fs::read_to_string(&file).ok().and_then(|s| s.trim().parse::<u32>().ok());
    let running = pid.is_some_and(pid_alive);
    if let Some(pid) = pid.filter(|_| running) {
        // SAFETY: a plain syscall to the test's own host's group.
        unsafe { libc::kill(-(pid as i32), libc::SIGKILL) };
    }
    let _ = std::fs::remove_file(&file);
    assert!(!watching && !running, "a host started while quitting runs on (pid {pid:?}, watched: {watching})");
}

/// #1895: the window applying an update asks its host to stop for an update by a line on stdin and waits for it to be done;
/// the host is not started again. A host that does not finish in the time given is stopped the usual way.
#[cfg(unix)]
#[test]
fn a_host_is_asked_to_stop_for_an_update_and_not_started_again() {
    use std::sync::atomic::{AtomicU32, Ordering};
    struct Quiet;
    impl StatusSink for Quiet {
        fn status(&self, _: &HostStatus) {}
    }
    // The first host answers the line the way the real one does (ends when it has stopped); the second never reads it
    let run = |name: &str, script: &str, wait: Duration| {
        let file = std::env::temp_dir().join(format!("cc-host-stop-update-{name}-{}", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let launches = Arc::new(AtomicU32::new(0));
        let launcher: Launcher = {
            let (launches, file, script) = (launches.clone(), file.to_string_lossy().to_string(), script.to_string());
            Arc::new(move || {
                launches.fetch_add(1, Ordering::SeqCst);
                Ok(HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), script.clone()], env: vec![("F".into(), file.clone())], token: None })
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

    // Never reads the line: stopped the usual way once the time is up, and still not started again
    let (told, took, running, launched) = run("deaf", &format!(r#"{ready}; while :; do sleep 0.05; done"#), Duration::from_millis(300));
    assert_eq!(told, "");
    assert!(took >= Duration::from_millis(300), "it did not wait for the host: {took:?}");
    assert!(!running && launched == 1, "the host was started again (launches {launched}, watched {running})");
}

#[test]
fn no_restart_while_the_app_is_quitting() {
    let sup = Supervisor::new();
    sup.shutdown();
    assert!(!sup.claim(true));
}

/// Installing Node after the app is open and pressing Retry must trigger a fresh search
/// (#184).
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

// The login-shell probe is unix-only, and its sample answer is a unix path.
#[cfg(unix)]
#[test]
fn picks_the_marked_line_only() {
    // Only the marked line is checked, no matter what the shell configuration prints
    // (banners, warnings).
    let out = "Welcome to zsh!\n__CC_NODE__:/bin/sh\nsome trailing noise\n";
    assert_eq!(parse_probe_output(out), Some("/bin/sh".to_string()));
}

#[test]
fn ignores_a_path_that_is_not_there() {
    // `command -v` can return an empty string (not installed) or a dead symlink.
    assert_eq!(parse_probe_output("__CC_NODE__:\n"), None);
    assert_eq!(parse_probe_output("__CC_NODE__:/nope/node\n"), None);
    assert_eq!(parse_probe_output("node not found\n"), None);
}

#[test]
fn compares_versions_as_numbers_not_text() {
    // A lexical sort would make v9 > v22 and pick the old Node.
    assert!(version_parts("v22.3.1") > version_parts("v9.11.2"));
    assert_eq!(version_parts("v22.3.1"), vec![22, 3, 1]);
    assert_eq!(version_parts("lts/*"), Vec::<u32>::new());
    assert_eq!(version_parts(""), Vec::<u32>::new());
}

/// Sets up a script that pretends to be node and prints the given version.
/**
 * A stand-in `node` that prints `version`, named per test process so two `cargo test` runs on one
 * machine never rewrite each other's while one is running it.
 *
 * On unix the script is written by a `sh` child, never through a descriptor of this process (#368).
 * Tests run on threads of one process, and a thread that forks while another holds a script open
 * for writing hands that descriptor to its child until the child execs. Linux then refuses to run
 * the script (`ETXTBSY`, "Text file busy"). `check_node_version` passes a node it cannot run, so
 * a test would see `Ok` where it expects the too-old error. Here the only process that ever has
 * the file open for writing has exited before the test runs it.
 */
fn fake_node(version: &str, name: &str) -> String {
    let name = format!("{name}-{}", std::process::id());
    // Windows cannot run a sh script; a batch file is what Rust's Command can start there.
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

#[cfg(not(windows))]
pub(crate) fn write_script_through_a_child_so_no_forking_test_thread_holds_it_open(body: &str, path: &str) {
    let written = Command::new("/bin/sh")
        .args(["-c", "rm -f \"$2\" && printf '%s' \"$1\" > \"$2\" && chmod 755 \"$2\"", "sh", body, path])
        .status()
        .unwrap();
    assert!(written.success(), "could not write {path}");
}

#[test]
fn rejects_a_node_that_is_too_old() {
    // A low version is "needs an upgrade", not "missing" — the person has a different task.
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
    // 22.12.0 is the Node on which the bundled database module loads and then crashes on its first
    // use (#699): the major alone said it was fine.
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
    // `min_node` reads packaging/npm/centralu/package.json at compile time; this pins the reading
    // and what it must refuse, so a different shape of range cannot slip in unseen.
    assert_eq!(floor_of(">=22.14.0"), Some([22, 14, 0]));
    assert_eq!(floor_of(">=22.14"), Some([22, 14, 0]));
    assert_eq!(floor_of(">=22"), None);
    assert_eq!(floor_of("^22.14.0"), None);
    // The floor itself, once, so a quiet edit of engines.node is seen here as well as in the tooling tests
    assert_eq!(min_node(), Ok([22, 14, 0]));
    let floor = min_node().unwrap();
    assert_eq!(floor_text(floor).split('.').count(), 3);
    assert!(!below_floor(&floor_text(floor), floor));
    assert!(!below_floor(&format!("v{}.0.0", floor[0] + 2), floor));
    // Just below, whatever the floor is: one patch down, or the end of the previous minor or major
    let just_below = if floor[2] > 0 {
        [floor[0], floor[1], floor[2] - 1]
    } else if floor[1] > 0 {
        [floor[0], floor[1] - 1, 99]
    } else {
        [floor[0] - 1, 99, 99]
    };
    assert!(below_floor(&floor_text(just_below), floor));
}

/// The keeper, the hub and the launcher each check a Node against the floor, and must agree,
/// including on `v22.14.0-rc.1`, `v22` and `v22.x.1`. One fixture pins the three; the hub's and the
/// launcher's tests read it too (`packages/agent-host/src/links/node-floor.test.ts`).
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
    // `node --version` on a release candidate prints `v22.14.0-rc.1`, which comes before 22.14.0
    let at_floor = fake_node("v22.14.0-rc.1", "cc-test-node-rc-at");
    assert!(check_node_version(&at_floor).unwrap_err().contains("v22.14.0-rc.1"));
    let below = fake_node("v22.13.1-rc.1", "cc-test-node-rc-below");
    assert!(check_node_version(&below).unwrap_err().contains("v22.13.1-rc.1"));
    let above = fake_node("v22.15.0-rc.1", "cc-test-node-rc-above");
    assert_eq!(check_node_version(&above), Ok(above.clone()));
    // The numbers before the tag still order the folders a version manager keeps
    assert_eq!(version_parts("v22.14.0-rc.1+build5"), vec![22, 14, 0]);
    // Output that is not a version at all gives no basis to refuse
    let garbage = fake_node("Segmentation fault", "cc-test-node-garbage");
    assert_eq!(check_node_version(&garbage), Ok(garbage.clone()));
}

#[test]
fn passes_when_the_version_cannot_be_read() {
    // No basis to block it, so it is not blocked (an unexpected output format).
    let path = fake_node("banana", "cc-test-node-weird");
    assert_eq!(check_node_version(&path), Ok(path));
}

/// Checks that this Mac's login shell's own node is actually picked out.
///
/// A unit test alone cannot confirm "asks the shell instead of using a fixed path" — since
/// that is the entire point, this touches the real thing once. Passes silently
/// in an environment with no node (there is no basis to block it there).
#[cfg(unix)]
#[test]
fn finds_the_node_this_shell_knows() {
    let Ok(shell) = std::env::var("SHELL") else { return };
    if !Path::new(&shell).exists() {
        return;
    }
    // Asked the way the probe asks (`ask_shell`): bounded, no stdin, a session of its own. An interactive shell in the
    // background group of a terminal's session is stopped (SIGTTOU), and a plain `output()` never returns: under WSL a
    // full run hangs here (#1883).
    let is_node = |line: &str| Path::new(line.trim()).is_absolute().then(|| line.trim().to_string());
    let Some(expected) = ask_shell(&shell, "command -v node", std::time::Duration::from_secs(30), is_node) else {
        return;
    };
    if !Path::new(&expected).exists() {
        return;
    }
    assert_eq!(probe_login_shell(), Some(expected.clone()));
    assert_eq!(resolve_node(), Ok(expected));
}

#[test]
fn moves_on_when_the_shell_node_is_too_old() {
    // A Mac where nvm defaults to v18 but Homebrew has v22 — stopping here would fail to
    // launch even though a usable Node exists.
    let old = fake_node("v18.20.4", "cc-test-node-shell-old");
    let new = fake_node("v22.15.0", "cc-test-node-brew-new");
    assert_eq!(pick_node(Some(old), vec![new.clone()]), Ok(new));
}

#[test]
fn explains_the_old_version_when_there_is_nothing_newer() {
    // If nothing newer ever turns up, say "old", not "missing" — the task is an upgrade,
    // not an install.
    let old = fake_node("v18.20.4", "cc-test-node-only-old");
    let err = pick_node(Some(old), vec!["/nope/node".into()]).unwrap_err();
    assert!(err.contains("v18.20.4"), "{err}");
    assert!(!err.contains("Could not find"), "{err}");
}

#[test]
fn reports_every_place_it_looked_when_nothing_is_there() {
    // Finding nothing anywhere is the moment the person is most stuck — list every place
    // that was checked.
    let err = pick_node(None, vec!["/nope/a/node".into(), "/nope/b/node".into()]).unwrap_err();
    assert!(err.contains(first_look(Os::current())), "{err}");
    assert!(err.contains("/nope/a/node") && err.contains("/nope/b/node"), "{err}");
}

/// Windows (#14): the login shell and unix folders under `$HOME` find no Node on a packaged
/// Windows build. These are the folders the installers people actually use put it in.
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

/// PATH comes first on Windows, but only its absolute entries: `.` or `bin` on PATH would be
/// resolved against the working directory, which could be a cloned repository.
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
    assert_eq!(pick_node(None, vec!["/nope/node".into(), ok.clone()]), Ok(ok));
}

#[test]
fn looks_where_version_managers_actually_put_node() {
    // Not only the two Homebrew locations and /usr/bin: nvm, mise and volta put Node under the
    // home directory.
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

/**
 * SU3: a host is stopped by TERM to its pid alone, a real grace, then TERM to its group, with its
 * stdin held open until the end. A group TERM first would hit codex directly (#57); EOF before
 * TERM would race the signal into a second `shutdown()`.
 *
 * The "host" is a shell that writes what reaches it: its own TERM (it ignores it, like a host
 * still shutting down), a group member's TERM, and EOF on stdin.
 */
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
    // Two seconds into the grace: only the host's pid has been asked, and stdin is still open.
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

/// SU5: Windows has no TERM. A host is asked to stop by closing its stdin, and one that then ends
/// is not waited out or killed (`findstr` reads stdin to its end, as a host with `--watch-parent`
/// does).
#[cfg(windows)]
#[test]
fn a_windows_host_is_asked_to_stop_by_closing_its_stdin() {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let launch = HostLaunch { program: format!("{root}\\System32\\findstr.exe"), args: vec!["x".into()], env: vec![], token: None };
    let mut child = spawn_host(&launch).unwrap();
    let started = Instant::now();
    stop_child(&mut child);
    assert!(started.elapsed() < STOP_GRACE, "stopped only after the grace: {:?}", started.elapsed());
}

fn host_that_ignores_the_polite_stop() -> HostLaunch {
    #[cfg(windows)]
    {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        HostLaunch { program: format!("{root}\\System32\\PING.EXE"), args: vec!["-n".into(), "60".into(), "127.0.0.1".into()], env: vec![], token: None }
    }
    #[cfg(not(windows))]
    {
        let script = "trap '' TERM; while kill -0 $PPID 2>/dev/null; do sleep 0.05; done";
        HostLaunch { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], env: vec![], token: None }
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
    while sup.pid().is_none() && Instant::now() < end {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(sup.pid().is_some(), "the host did not start");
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

/// #538: the token goes as the first line on the host's stdin, never in its environment, which every
/// process of this user can read while the host runs (#502); and a launch can be logged without it.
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

/**
 * Ends what a test started in a process group, pass or fail (#1861). The scripts these tests run ignore TERM on
 * purpose, so a test that fails on an assertion, or ends before its kill step, would leave them looping for days. Held
 * by a test as soon as it has the pid; when it drops, the group gets SIGKILL and, where the system
 * can tell (Linux), the drop checks that no live process of the group is left. It cannot run when the test binary is killed:
 * the scripts end by themselves then (they stop looping once their parent is gone).
 */
#[cfg(unix)]
pub(crate) struct GroupGuard(pub(crate) Option<u32>);

#[cfg(unix)]
impl GroupGuard {
    /// The live (not zombie) processes whose group is `pgid`; None where the system cannot say
    fn members(pgid: u32) -> Option<Vec<u32>> {
        if !cfg!(target_os = "linux") {
            return None;
        }
        let mut found = Vec::new();
        for entry in std::fs::read_dir("/proc").ok()?.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
            // "pid (comm) S ppid pgrp ...": comm may hold spaces and parentheses, so read after its last one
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
        // Linux: a group with no live member is a number that may belong to someone else by now, and is not signalled.
        // Elsewhere the members cannot be listed, so the group is signalled whatever its state.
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

/// #1970: the lines the window and the keeper write are the control lines the host takes (`system-ending`, agent-host `main.ts`)
#[test]
fn the_system_ending_lines_are_the_hosts_control_lines() {
    let said = |line: &str| serde_json::from_str::<serde_json::Value>(line).unwrap();
    assert_eq!(said(SYSTEM_ENDING_LINE), serde_json::json!({ "op": "system-ending" }));
    assert_eq!(said(SYSTEM_ENDING_CANCELLED_LINE), serde_json::json!({ "op": "system-ending", "cancelled": true }));
    assert_eq!(said(SYSTEM_ENDING_LOGOFF_LINE), serde_json::json!({ "op": "system-ending", "logoff": true }));
    assert!(!SYSTEM_ENDING_LINE.contains('\n') && !SYSTEM_ENDING_CANCELLED_LINE.contains('\n'));
}

/// #2141/#2142 under load: a host ended before its own shutdown bound has run out may leave a terminal's grandchild whose parent it
/// already ended. The wait for the polite request covers that bound on Windows, and an update's wait covers it everywhere; the host's
/// bound itself is the same number as agent-host's `SHUTDOWN_BOUND_MS` (checked there, in `shutdown.test.ts`).
#[test]
fn the_waits_for_a_host_cover_its_own_shutdown_bound() {
    #[cfg(windows)]
    assert!(STOP_GRACE > HOST_SHUTDOWN_BOUND, "a Windows host is given its whole shutdown: {STOP_GRACE:?}");
    assert!(STOP_FOR_UPDATE_WAIT > HOST_SHUTDOWN_BOUND, "{STOP_FOR_UPDATE_WAIT:?}");
    // The stop for good: the line, then the usual way (`stop_by_line`), well inside what a quit waits for (60 s, `STOP_TIMEOUT`)
    assert!(STOP_WAIT + STOP_GRACE < Duration::from_secs(30), "{:?}", STOP_WAIT + STOP_GRACE);
}

#[test]
fn a_bundle_starts_with_the_heap_flags_its_bundle_info_names_and_no_others() {
    // The launcher's test reads the same cases (`nodeFlagsOf`, tooling/launcher-serve.test.ts)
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
