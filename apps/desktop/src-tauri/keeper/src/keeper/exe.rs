use std::path::{Path, PathBuf};

pub const KEEPER_EXE: &str = "centralu-keeper";

pub const IN_PROCESS_ENV: &str = crate::start_plan::KEEPER_IN_PROCESS_ENV;

pub const EXIT_NOT_A_KEEPER: i32 = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct Start {
    pub data_dir: PathBuf,
    pub host_source: Option<PathBuf>,
    pub bundle_path: Option<String>,
    pub app_version: String,
    pub dev: bool,
    pub in_process: bool,
}

impl Start {
    pub fn args(&self) -> Vec<String> {
        let mut args = Vec::new();
        if self.in_process {
            args.push(super::KEEPER_FLAG.to_string());
        }
        args.push("--data-dir".into());
        args.push(self.data_dir.to_string_lossy().to_string());
        if let Some(dir) = &self.host_source {
            args.push("--host-source".into());
            args.push(dir.to_string_lossy().to_string());
        }
        if let Some(b) = &self.bundle_path {
            args.push("--bundle-path".into());
            args.push(b.clone());
        }
        args.push("--app-version".into());
        args.push(self.app_version.clone());
        args
    }

    pub fn env(&self) -> Vec<(String, String)> {
        let mut env: Vec<(String, String)> = if self.dev { vec![("CC_DEV".into(), "1".into())] } else { Vec::new() };
        if self.in_process {
            env.push((IN_PROCESS_ENV.into(), "1".into()));
        }
        env
    }

    pub fn log_path(&self) -> PathBuf {
        super::log_path(&self.data_dir)
    }

    pub fn spawn(&self, exe: &Path) -> std::io::Result<std::process::Child> {
        super::client::spawn_detached(exe, &self.args(), &self.env(), &self.log_path())
    }
}

pub fn beside(window_exe: &Path) -> PathBuf {
    window_exe.with_file_name(KEEPER_EXE)
}

pub fn runs_in_process(asked: bool, build: crate::start_plan::Build) -> bool {
    asked && build == crate::start_plan::Build::Debug
}

pub fn run_from_window(args: &[String]) -> i32 {
    let asked = asked_in_process_and_hidden_from_every_child();
    if runs_in_process(asked, crate::start_plan::Build::current()) {
        return super::server::run(args);
    }
    eprintln!(
        "[keeper] `centralu --keeper` starts no keeper (#461): the keeper is the {KEEPER_EXE} executable beside this one"
    );
    EXIT_NOT_A_KEEPER
}

fn asked_in_process_and_hidden_from_every_child() -> bool {
    let asked = std::env::var_os(IN_PROCESS_ENV).is_some();
    std::env::remove_var(IN_PROCESS_ENV);
    asked
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::start_plan::Build;
    use std::process::{Command, Stdio};

    #[test]
    fn a_keeper_start_writes_the_command_line_the_keeper_reads() {
        let start = Start {
            data_dir: PathBuf::from("/d ata"),
            host_source: Some(PathBuf::from("/c/0.1.0/host")),
            bundle_path: Some("/Applications/Centralu.app".into()),
            app_version: "0.1.0".into(),
            dev: false,
            in_process: false,
        };
        assert_eq!(
            start.args(),
            ["--data-dir", "/d ata", "--host-source", "/c/0.1.0/host", "--bundle-path", "/Applications/Centralu.app", "--app-version", "0.1.0"],
            "no --keeper for centralu-keeper (#461)"
        );
        assert!(start.env().is_empty(), "a release start adds nothing to the environment");
        assert_eq!(start.log_path(), PathBuf::from("/d ata/keeper.log"));
        let mut argv = vec!["centralu-keeper".to_string()];
        argv.extend(start.args());
        let o = super::super::server::parse_args(&argv);
        assert_eq!(o.data_dir.as_deref(), Some(Path::new("/d ata")));
        assert_eq!(o.bundle_path.as_deref(), Some("/Applications/Centralu.app"));
        assert_eq!(o.app_version.as_deref(), Some("0.1.0"));

        let dev = Start { host_source: None, bundle_path: None, dev: true, in_process: true, ..start };
        assert_eq!(dev.args(), ["--keeper", "--data-dir", "/d ata", "--app-version", "0.1.0"]);
        assert_eq!(dev.env(), [("CC_DEV".to_string(), "1".to_string()), (IN_PROCESS_ENV.to_string(), "1".to_string())]);
    }

    #[test]
    fn a_keeper_still_reads_a_command_line_that_starts_with_keeper() {
        let argv: Vec<String> =
            ["centralu-keeper", "--keeper", "--data-dir", "/d", "--app-version", "0.1.0"].iter().map(|s| s.to_string()).collect();
        let o = super::super::server::parse_args(&argv);
        assert_eq!(o.data_dir.as_deref(), Some(Path::new("/d")));
        assert_eq!(o.app_version.as_deref(), Some("0.1.0"));
    }

    #[test]
    fn the_keeper_is_looked_for_next_to_the_window() {
        assert_eq!(
            beside(Path::new("/Applications/Centralu.app/Contents/MacOS/centralu")),
            PathBuf::from("/Applications/Centralu.app/Contents/MacOS/centralu-keeper")
        );
        assert_eq!(beside(Path::new("/tmp/.mount_x/usr/bin/centralu")), PathBuf::from("/tmp/.mount_x/usr/bin/centralu-keeper"));
    }

    #[test]
    fn only_a_debug_window_that_asked_runs_the_keeper_in_its_own_executable() {
        assert!(runs_in_process(true, Build::Debug));
        assert!(!runs_in_process(false, Build::Debug), "a debug `centralu --keeper` nobody asked for refuses too");
        assert!(!runs_in_process(true, Build::Release));
        assert!(!runs_in_process(false, Build::Release));
    }

    #[test]
    fn refusing_child() {
        if std::env::var_os("CC_TEST_REFUSING_CHILD").is_none() {
            return;
        }
        let args: Vec<String> =
            ["centralu", "--keeper", "--data-dir", "/nonexistent/cc-461"].iter().map(|s| s.to_string()).collect();
        std::process::exit(run_from_window(&args));
    }

    #[test]
    fn the_window_executable_refuses_to_run_as_a_keeper() {
        let status = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "keeper::exe::tests::refusing_child", "--test-threads", "1", "--nocapture"])
            .env("CC_TEST_REFUSING_CHILD", "1")
            .env_remove(IN_PROCESS_ENV)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(EXIT_NOT_A_KEEPER), "it refused: {status}");
    }
}
