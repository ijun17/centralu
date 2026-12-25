use super::*;
use centralu_keeper_core::serve_window::Pick;

pub(super) fn direct_launcher(start: &Start) -> Launcher {
    let (host, dev, bundled, serve, fallback) = (start.plan.host, start.plan.dev, start.bundled.clone(), start.serve.clone(), start.fallback.clone());
    let refused_serve = start.refused_serve.clone();
    let host_cmd = start.host_cmd.clone();
    let linux = start.facts.os == start_plan::Os::Linux;
    if linux && start.facts.env.use_keeper {
        eprintln!("[window] CC_USE_KEEPER=1 is ignored: {}", start.plan.reason.text());
    }
    let earlier_keeper = std::sync::Once::new();
    let data = centralu_keeper_core::data_folder::data_dir_with(dev);
    Arc::new(move || {
        if linux {
            earlier_keeper.call_once(|| {
                if let Some(what) = centralu_keeper_core::os::stop_earlier_keeper(dev) {
                    eprintln!("[window] {what}");
                }
            });
        }
        if let (Some(Host::Serve), Some(launcher)) = (host, &serve) {
            match (fallback.next(), &bundled) {
                (Pick::Bundle, Some(dir)) => {
                    let mut launch = host_proc::bundled_launch(&data, &dir.join("main.mjs"), &[])?;
                    launch.env.push(started_by_app());
                    return Ok(launch);
                }
                _ => return Ok(serve_launch(launcher)),
            }
        }
        let mut launch: HostLaunch = match (host, host_cmd.clone(), &bundled) {
            (Some(Host::Command), Some((program, args)), _) => HostLaunch { program, args, env: Vec::new(), token: None, node: None },
            (Some(Host::Bundle), _, Some(dir)) => host_proc::bundled_launch(&data, &dir.join("main.mjs"), &[])?,
            _ => {
                let mut source = host_proc::source_launch(&[]);
                source.env.push(started_by_app());
                return Ok(source);
            }
        };
        if host == Some(Host::Bundle) {
            launch.env.push(started_by_app());
            if let Some(version) = &refused_serve {
                launch.env.push(("CC_REFUSED_SERVE".into(), version.clone()));
            }
        }
        if dev {
            launch.env.push(("CC_DEV".into(), "1".into()));
        }
        Ok::<_, LaunchError>(launch)
    })
}

fn started_by_app() -> (String, String) {
    ("CC_STARTED_BY".into(), "app".into())
}

fn serve_launch(launcher: &std::path::Path) -> HostLaunch {
    HostLaunch { program: launcher.to_string_lossy().to_string(), args: vec!["serve".into(), "--window".into()], env: Vec::new(), token: None, node: None }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_serve_host_is_asked_for_through_the_launcher_with_no_token_of_the_window() {
        let l = serve_launch(std::path::Path::new("C:/Users/me/.centralu/remote/bin/centralu.cmd"));
        assert_eq!(l.program, "C:/Users/me/.centralu/remote/bin/centralu.cmd");
        assert_eq!(l.args, vec!["serve".to_string(), "--window".to_string()]);
        assert!(l.token.is_none());
        assert!(l.env.is_empty());
    }

    #[test]
    fn the_launcher_runs_the_bundled_host_after_a_serve_attempt_that_never_got_ready() {
        use centralu_keeper_core::start_plan::{Build, Env, Facts, Os, Shell};
        let facts = Facts { os: Os::Windows, build: Build::Release, env: Env::default(), bundled_host: true, keeper_answering: false, shell: Shell::Untried, serve_usable: true };
        let plan = start_plan::plan(&facts);
        assert_eq!(plan.host, Some(Host::Serve));
        let dir = std::env::temp_dir().join(format!("cc-launch-fallback-{}", std::process::id()));
        let start = Start {
            plan,
            facts,
            bundled: Some(dir.clone()),
            serve: Some(dir.join("centralu.cmd")),
            fallback: Arc::new(ServeFallback::default()),
            resources: None,
            refused_serve: None,
            host_cmd: None,
        };
        let launcher = direct_launcher(&start);
        let first = launcher().expect("a launch");
        assert_eq!(first.args, vec!["serve".to_string(), "--window".to_string()]);
        let second = launcher().expect("a launch");
        assert!(second.args.iter().any(|a| a.ends_with("main.mjs")), "{second:?}");
        assert!(second.env.contains(&("CC_STARTED_BY".to_string(), "app".to_string())));
    }

    #[test]
    fn the_bundled_host_is_told_the_serve_the_window_found_too_old() {
        use centralu_keeper_core::start_plan::{Build, Env, Facts, Os, Shell};
        let facts = Facts { os: Os::Windows, build: Build::Release, env: Env::default(), bundled_host: true, keeper_answering: false, shell: Shell::Untried, serve_usable: false };
        let plan = start_plan::plan(&facts);
        assert_eq!(plan.host, Some(Host::Bundle));
        let dir = std::env::temp_dir().join(format!("cc-launch-refused-{}", std::process::id()));
        let start = |refused_serve: Option<String>| Start {
            plan: plan.clone(),
            facts: facts.clone(),
            bundled: Some(dir.clone()),
            serve: None,
            fallback: Arc::new(ServeFallback::default()),
            resources: None,
            refused_serve,
            host_cmd: None,
        };
        let told = direct_launcher(&start(Some("0.1.0-beta.56".into())))().expect("a launch");
        assert!(told.env.contains(&("CC_REFUSED_SERVE".to_string(), "0.1.0-beta.56".to_string())), "{told:?}");
        let not = direct_launcher(&start(None))().expect("a launch");
        assert!(!not.env.iter().any(|(k, _)| k == "CC_REFUSED_SERVE"), "{not:?}");
    }

    #[test]
    fn a_dev_host_is_told_it_is_one_so_it_never_opens_the_release_data_folder() {
        use centralu_keeper_core::start_plan::{Build, Env, Facts, Os, Shell, Var};
        let dir = std::env::temp_dir().join(format!("cc-launch-dev-{}", std::process::id()));
        for (build, bundled_host, serve_usable, command) in [
            (Build::Debug, false, false, false),
            (Build::Debug, true, false, false),
            (Build::Debug, false, false, true),
            (Build::Release, false, false, false),
            (Build::Release, true, false, false),
            (Build::Release, true, true, false),
            (Build::Release, true, false, true),
        ] {
            let env = Env { host_cmd: if command { Var::Set } else { Var::Unset }, ..Env::default() };
            let facts = Facts { os: Os::Windows, build, env, bundled_host, keeper_answering: false, shell: Shell::Untried, serve_usable };
            let plan = start_plan::plan(&facts);
            assert_eq!(plan.dev, !(build == Build::Release && bundled_host), "{facts:?}");
            let start = Start {
                plan,
                facts,
                bundled: (!plan.dev).then(|| dir.clone()),
                serve: (plan.host == Some(Host::Serve)).then(|| dir.join("centralu.cmd")),
                fallback: Arc::new(ServeFallback::default()),
                resources: None,
                refused_serve: None,
                host_cmd: command.then(|| ("node".to_string(), vec!["host.mjs".to_string()])),
            };
            assert_eq!(start.plan.host == Some(Host::Command), command, "{build:?}");
            let launcher = direct_launcher(&start);
            for launch in [launcher().expect("a launch"), launcher().expect("a launch")] {
                let told_dev = launch.env.contains(&("CC_DEV".to_string(), "1".to_string()));
                assert_eq!(told_dev, plan.dev, "{build:?}, bundled host {bundled_host}, serve {serve_usable}, command {command}: {launch:?}");
            }
        }
    }
}
