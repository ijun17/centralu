use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildSource {
    pub commit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub built_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy_dir: Option<String>,
}

impl BuildSource {
    pub fn key(&self) -> String {
        build_key(&self.commit, self.built_at.as_deref())
    }

    pub fn same_build(&self, other: &BuildSource) -> bool {
        self.key() == other.key()
    }

    pub fn from_host_dir(host_dir: &Path, bundle_path: Option<String>, version: Option<String>) -> BuildSource {
        let info = fs::read_to_string(host_dir.join("bundle-info.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
        let text = |k: &str| info.as_ref().and_then(|v| v.get(k)).and_then(|v| v.as_str()).map(str::to_string);
        let commit = text("commit").filter(|c| !c.trim().is_empty()).unwrap_or_else(|| "unknown".into());
        let built_at = text("builtAt").or_else(|| {
            fs::metadata(host_dir.join("main.mjs"))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs().to_string())
        });
        let protocol_version = info
            .as_ref()
            .and_then(|v| v.get("protocolVersion"))
            .and_then(|v| v.as_u64())
            .map(|n| n as u32);
        BuildSource {
            commit,
            built_at,
            version,
            protocol_version,
            bundle_path,
            host_dir: Some(host_dir.to_string_lossy().to_string()),
            copy_dir: None,
        }
    }

    pub fn dev() -> BuildSource {
        BuildSource { commit: "dev".into(), ..Default::default() }
    }
}

pub fn build_key(commit: &str, built_at: Option<&str>) -> String {
    let clean = |s: &str| -> String {
        s.chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect()
    };
    let mut key = clean(commit.trim());
    if key.is_empty() || key.chars().all(|c| c == '_') {
        key = "unknown".into();
    }
    if key == "dev" {
        return key;
    }
    let exact = key != "unknown" && !key.ends_with("-dirty");
    if !exact {
        let stamp: String = built_at.unwrap_or("").chars().filter(|c| c.is_ascii_digit()).collect();
        key = format!("{key}-{}", if stamp.is_empty() { "nostamp".into() } else { stamp });
    }
    key
}

pub fn hosts_dir(data: &Path) -> PathBuf {
    data.join("hosts")
}

pub fn copy_into(data: &Path, src: &BuildSource) -> Result<PathBuf, String> {
    let from = src.host_dir.as_deref().ok_or("this build has no host folder to copy")?;
    let from = Path::new(from);
    let hosts = hosts_dir(data);
    let key = src.key();
    let target = hosts.join(&key);
    if complete(&target) {
        return Ok(target);
    }
    if !from.join("main.mjs").is_file() {
        return Err(format!("no host in {} (main.mjs is missing)", from.display()));
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&hosts)
        .map_err(|e| format!("cannot create {}: {e}", hosts.display()))?;
    let tmp = hosts.join(format!(".tmp-{key}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&tmp);
    copy_tree(from, &tmp).map_err(|e| format!("copying the host from {} failed: {e}", from.display()))?;
    if !complete(&tmp) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(format!("the copy of {} is incomplete", from.display()));
    }
    let _ = fs::remove_dir_all(&target);
    fs::rename(&tmp, &target).map_err(|e| format!("cannot move the host copy into place: {e}"))?;
    Ok(target)
}

fn complete(dir: &Path) -> bool {
    dir.join("main.mjs").is_file() && dir.join("bundle-info.json").is_file()
}

pub(super) fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let dest = to.join(entry.file_name());
        if kind.is_symlink() {
            std::os::unix::fs::symlink(fs::read_link(entry.path())?, &dest)?;
        } else if kind.is_dir() {
            copy_tree(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

pub fn stale_copies(names: &[String], keep: &HashSet<String>) -> Vec<String> {
    names.iter().filter(|n| !keep.contains(n.as_str())).cloned().collect()
}

fn clean_copies(data: &Path, keep: &HashSet<String>) -> Vec<String> {
    let hosts = hosts_dir(data);
    let Ok(entries) = fs::read_dir(&hosts) else { return Vec::new() };
    let names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    let mut removed = Vec::new();
    for name in stale_copies(&names, keep) {
        let path = hosts.join(&name);
        if name.starts_with(".tmp-") && in_progress(&path) {
            continue;
        }
        let gone = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
        if gone.is_ok() {
            removed.push(name);
        }
    }
    removed
}

const COPY_IN_PROGRESS: std::time::Duration = std::time::Duration::from_secs(10 * 60);

fn in_progress(path: &Path) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .map(|age| age < COPY_IN_PROGRESS)
        .unwrap_or(false)
}

pub struct Copies {
    data: PathBuf,
    own: Option<PathBuf>,
    inner: Mutex<Held>,
}

#[derive(Default)]
struct Held {
    claims: HashMap<PathBuf, usize>,
}

pub struct Claim<'a> {
    copies: &'a Copies,
    folder: PathBuf,
    path: PathBuf,
    released: bool,
}

impl Copies {
    pub fn new(data: &Path, own: Option<PathBuf>) -> Copies {
        Copies { data: data.to_path_buf(), own, inner: Mutex::new(Held::default()) }
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn hold<'a>(&'a self, held: &mut Held, folder: PathBuf, path: PathBuf) -> Claim<'a> {
        *held.claims.entry(folder.clone()).or_default() += 1;
        Claim { copies: self, folder, path, released: false }
    }

    pub fn claim(&self, src: &BuildSource) -> Result<Claim<'_>, String> {
        let mut held = self.held();
        if let Some(dir) = src.host_dir.as_deref().map(Path::new) {
            if let Some(folder) = super::content::version_dir_of(&self.data, dir) {
                if !dir.join("main.mjs").is_file() {
                    return Err(format!("no host in {} (main.mjs is missing)", dir.display()));
                }
                return Ok(self.hold(&mut held, folder, dir.to_path_buf()));
            }
        }
        let path = copy_into(&self.data, src)?;
        Ok(self.hold(&mut held, path.clone(), path))
    }

    pub fn clean<I: IntoIterator<Item = PathBuf>>(&self, keep: impl FnOnce() -> I) -> Vec<String> {
        let held = self.held();
        let mut folders: Vec<PathBuf> = held.claims.keys().cloned().collect();
        folders.extend(self.own.clone());
        for dir in keep() {
            folders.push(super::content::version_dir_of(&self.data, &dir).unwrap_or(dir));
        }
        let hosts = hosts_dir(&self.data);
        let names: HashSet<String> = folders
            .iter()
            .filter(|f| f.parent() == Some(hosts.as_path()))
            .filter_map(|f| f.file_name().map(|n| n.to_string_lossy().to_string()))
            .collect();
        let mut removed = clean_copies(&self.data, &names);
        removed.extend(super::content::clean(&self.data, &folders, &|p| !in_progress(p)));
        removed
    }

}

impl Claim<'_> {
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn release(&mut self, held: &mut Held) {
        if self.released {
            return;
        }
        self.released = true;
        if let Some(n) = held.claims.get_mut(&self.folder) {
            *n -= 1;
            if *n == 0 {
                held.claims.remove(&self.folder);
            }
        }
    }

}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if !self.released {
            let copies = self.copies;
            let mut held = copies.held();
            self.release(&mut held);
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settings {
    pub background: bool,
    pub rest: serde_json::Map<String, serde_json::Value>,
}

impl Settings {
    pub fn from_json(text: &str) -> Result<(Settings, Vec<String>), String> {
        let value: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("not JSON ({e})"))?;
        let serde_json::Value::Object(mut rest) = value else { return Err("not a JSON object".into()) };
        let mut problems = Vec::new();
        let background = match rest.remove("background") {
            None => false,
            Some(serde_json::Value::Bool(on)) => on,
            Some(other) => {
                problems.push(format!("background is {other}, not true or false"));
                false
            }
        };
        Ok((Settings { background, rest }, problems))
    }

    pub fn to_json(&self) -> serde_json::Value {
        let mut all = self.rest.clone();
        all.insert("background".into(), serde_json::Value::Bool(self.background));
        serde_json::Value::Object(all)
    }
}

pub fn settings_path(data: &Path) -> PathBuf {
    data.join("keeper-settings.json")
}

pub fn load_settings(data: &Path) -> Settings {
    let path = settings_path(data);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Settings::default(),
        Err(e) => {
            super::server::log(&format!("cannot read {} ({e}); background mode reads as off", path.display()));
            return Settings::default();
        }
    };
    match Settings::from_json(&text) {
        Ok((settings, problems)) => {
            for p in problems {
                super::server::log(&format!("{}: {p}; it reads as off", path.display()));
            }
            settings
        }
        Err(why) => {
            super::server::log(&format!("{} is {why}; background mode reads as off until it is set again", path.display()));
            Settings::default()
        }
    }
}

pub fn save_settings(data: &Path, settings: &Settings) -> io::Result<()> {
    write_private(&settings_path(data), &serde_json::to_vec_pretty(&settings.to_json())?)
}

pub fn save_background(data: &Path, on: bool) -> io::Result<Settings> {
    let mut settings = load_settings(data);
    settings.background = on;
    save_settings(data, &settings)?;
    Ok(settings)
}

static NEXT_TMP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let n = NEXT_TMP.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{n}", std::process::id()));
    let written = (|| {
        use std::io::Write;
        let open = || fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&tmp);
        let mut f = match open() {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                fs::remove_file(&tmp)?;
                open()?
            }
            opened => opened?,
        };
        f.write_all(bytes)?;
        f.write_all(b"\n")?;
        f.sync_all()?;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keeper::test_support::temp_path as temp;

    #[test]
    fn a_stale_temporary_file_of_a_dead_process_with_this_pid_does_not_stop_the_write() {
        let dir = temp("stale-tmp");
        let path = dir.join("shell-status.json");
        let from = NEXT_TMP.load(std::sync::atomic::Ordering::Relaxed);
        for n in from..from + 256 {
            fs::write(path.with_extension(format!("tmp-{}-{n}", std::process::id())), b"stale").unwrap();
        }
        write_private(&path, b"fresh").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"fresh
");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_private_writes_never_tear_or_fail() {
        let dir = temp("concurrent-writes");
        let path = dir.join("keeper.json");
        let bodies: Vec<Vec<u8>> = (0..8u8).map(|i| vec![b'a' + i; 64 * 1024]).collect();
        let failures = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let torn = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let threads: Vec<_> = bodies
            .iter()
            .cloned()
            .map(|body| {
                let (path, failures, torn, bodies) = (path.clone(), failures.clone(), torn.clone(), bodies.clone());
                std::thread::spawn(move || {
                    for _ in 0..50 {
                        if write_private(&path, &body).is_err() {
                            failures.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        }
                        if let Ok(read) = fs::read(&path) {
                            let whole = read.last() == Some(&b'\n') && bodies.iter().any(|b| b[..] == read[..read.len() - 1]);
                            if !whole {
                                torn.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            }
                        }
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let left: Vec<_> = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
        let _ = fs::remove_dir_all(&dir);
        let (failures, torn) = (failures.load(std::sync::atomic::Ordering::SeqCst), torn.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!((failures, torn), (0, 0), "writes that failed, reads of a torn file");
        assert_eq!(left.len(), 1, "temporary files left behind: {left:?}");
    }

    fn fake_host(dir: &Path, commit: &str, built_at: &str) {
        fs::create_dir_all(dir.join("node_modules/node-pty/prebuilds")).unwrap();
        fs::write(dir.join("main.mjs"), format!("// {commit}")).unwrap();
        let helper = dir.join("node_modules/node-pty/prebuilds/spawn-helper");
        fs::write(&helper, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(
            dir.join("bundle-info.json"),
            format!(r#"{{"commit":"{commit}","builtAt":"{built_at}","protocolVersion":1}}"#),
        )
        .unwrap();
    }

    #[test]
    fn a_clean_commit_is_its_own_key() {
        assert_eq!(build_key("3e742a93", Some("2026-10-04T07:56:33.816Z")), "3e742a93");
    }

    #[test]
    fn a_dirty_or_unknown_build_is_told_apart_by_its_build_time() {
        assert_eq!(build_key("3e742a93-dirty", Some("2026-10-04T07:56:33.816Z")), "3e742a93-dirty-20261004075633816");
        assert_ne!(
            build_key("3e742a93-dirty", Some("2026-10-04T07:56:33.816Z")),
            build_key("3e742a93-dirty", Some("2026-10-04T08:00:00.000Z"))
        );
        assert_eq!(build_key("unknown", None), "unknown-nostamp");
        assert_eq!(build_key("", Some("1")), "unknown-1");
    }

    #[test]
    fn a_commit_string_cannot_climb_out_of_the_hosts_folder() {
        let key = build_key("../../etc", None);
        assert!(!key.contains('/') && !key.contains(".."), "{key}");
    }

    #[test]
    fn reads_the_build_stamp_from_the_bundle() {
        let dir = temp("read");
        fake_host(&dir, "abc1234", "2026-10-04T00:00:00Z");
        let src = BuildSource::from_host_dir(&dir, Some("/Applications/Centralu.app".into()), Some("0.1.0".into()));
        assert_eq!(src.commit, "abc1234");
        assert_eq!(src.protocol_version, Some(1));
        assert_eq!(src.bundle_path.as_deref(), Some("/Applications/Centralu.app"));
        assert_eq!(src.key(), "abc1234");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_build_compares_code_not_paths() {
        let a = BuildSource { commit: "abc".into(), bundle_path: Some("/Applications/Centralu.app".into()), ..Default::default() };
        let b = BuildSource { commit: "abc".into(), bundle_path: Some("/tmp/Centralu.app".into()), ..Default::default() };
        let c = BuildSource { commit: "def".into(), bundle_path: a.bundle_path.clone(), ..Default::default() };
        assert!(a.same_build(&b));
        assert!(!a.same_build(&c), "a fresh build at the same path is a different build");
    }

    #[test]
    fn the_copy_survives_the_bundle_being_rewritten_and_keeps_the_exec_bit() {
        let data = temp("copy-data");
        let bundle = temp("copy-bundle");
        fake_host(&bundle, "abc1234", "t1");
        let src = BuildSource::from_host_dir(&bundle, None, None);
        let copy = copy_into(&data, &src).unwrap();
        assert_eq!(copy, data.join("hosts/abc1234"));
        assert!(copy.join("main.mjs").is_file());
        let mode = fs::metadata(copy.join("node_modules/node-pty/prebuilds/spawn-helper")).unwrap().permissions().mode();
        assert!(mode & 0o111 != 0, "spawn-helper lost its exec bit: {mode:o}");

        fs::write(bundle.join("main.mjs"), "// rewritten").unwrap();
        assert_eq!(fs::read_to_string(copy.join("main.mjs")).unwrap(), "// abc1234");
        let _ = fs::remove_dir_all(&data);
        let _ = fs::remove_dir_all(&bundle);
    }

    #[test]
    fn a_complete_copy_is_reused_and_a_half_one_is_replaced() {
        let data = temp("reuse-data");
        let bundle = temp("reuse-bundle");
        fake_host(&bundle, "abc1234", "t1");
        let src = BuildSource::from_host_dir(&bundle, None, None);
        let copy = copy_into(&data, &src).unwrap();
        fs::write(copy.join("marker"), "kept").unwrap();
        assert!(copy_into(&data, &src).unwrap().join("marker").is_file(), "a complete copy is reused");

        fs::remove_file(copy.join("main.mjs")).unwrap();
        let again = copy_into(&data, &src).unwrap();
        assert!(again.join("main.mjs").is_file() && !again.join("marker").exists(), "a half copy is replaced");
        let _ = fs::remove_dir_all(&data);
        let _ = fs::remove_dir_all(&bundle);
    }

    #[test]
    fn a_complete_copy_outlives_the_folder_it_came_from() {
        let data = temp("gone-data");
        let bundle = temp("gone-bundle");
        fake_host(&bundle, "abc1234", "t1");
        let src = BuildSource::from_host_dir(&bundle, None, None);
        let copy = copy_into(&data, &src).unwrap();
        fs::remove_dir_all(&bundle).unwrap();
        assert_eq!(copy_into(&data, &src), Ok(copy.clone()), "the copy is still there to run");

        fs::remove_file(copy.join("main.mjs")).unwrap();
        assert!(copy_into(&data, &src).unwrap_err().contains("main.mjs"), "a half copy with no source is refused");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn refuses_a_folder_with_no_host_in_it() {
        let data = temp("empty-data");
        let bundle = temp("empty-bundle");
        let src = BuildSource::from_host_dir(&bundle, None, None);
        assert!(copy_into(&data, &src).unwrap_err().contains("main.mjs"));
        let _ = fs::remove_dir_all(&data);
        let _ = fs::remove_dir_all(&bundle);
    }

    #[test]
    fn cleanup_keeps_only_the_running_copy() {
        let names = vec!["abc".to_string(), "def".to_string(), ".tmp-ghi-12".to_string()];
        let keep: HashSet<String> = ["def".to_string()].into();
        assert_eq!(stale_copies(&names, &keep), vec!["abc".to_string(), ".tmp-ghi-12".to_string()]);

        let data = temp("clean");
        for n in &names {
            fs::create_dir_all(hosts_dir(&data).join(n)).unwrap();
        }
        age(&hosts_dir(&data).join(".tmp-ghi-12"), 3600);
        let mut removed = Copies::new(&data, None).clean(|| Some(hosts_dir(&data).join("def")));
        removed.sort();
        assert_eq!(removed, vec![".tmp-ghi-12".to_string(), "abc".to_string()]);
        assert!(hosts_dir(&data).join("def").is_dir());
        let _ = fs::remove_dir_all(&data);
    }

    fn age(path: &Path, secs: i64) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
        let t = libc::timeval { tv_sec: (now - secs) as libc::time_t, tv_usec: 0 };
        let c = std::ffi::CString::new(path.to_string_lossy().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::utimes(c.as_ptr(), [t, t].as_ptr()) }, 0);
    }

    #[test]
    fn cleanup_leaves_a_copy_being_written_alone() {
        let data = temp("clean-fresh");
        fs::create_dir_all(hosts_dir(&data).join(".tmp-next-7")).unwrap();
        fs::create_dir_all(hosts_dir(&data).join("old")).unwrap();
        assert_eq!(Copies::new(&data, None).clean(|| None), vec!["old".to_string()]);
        assert!(hosts_dir(&data).join(".tmp-next-7").is_dir());
        let _ = fs::remove_dir_all(&data);
    }

    fn two_builds(name: &str) -> (PathBuf, BuildSource, BuildSource, PathBuf, PathBuf) {
        let data = temp(&format!("{name}-data"));
        let a = temp(&format!("{name}-a"));
        let c = temp(&format!("{name}-c"));
        fake_host(&a, "handoff-A", "t1");
        fake_host(&c, "handoff-C", "t2");
        let (a_src, c_src) = (BuildSource::from_host_dir(&a, None, None), BuildSource::from_host_dir(&c, None, None));
        (data, a_src, c_src, a, c)
    }

    #[test]
    fn a_claimed_copy_survives_the_cleanup_a_ready_host_sets_off() {
        let (data, a_src, c_src, a, c) = two_builds("held");
        let copies = Copies::new(&data, None);
        let running = copies.claim(&a_src).unwrap().path().to_path_buf();

        let held = copies.claim(&c_src).unwrap();
        let removed = copies.clean(|| Some(running.clone()));
        assert!(held.path().join("main.mjs").is_file(), "the cleanup deleted a claimed copy (removed {removed:?})");
        assert!(running.join("main.mjs").is_file(), "the running host's copy is kept");
        assert!(removed.is_empty(), "{removed:?}");

        drop(held);
        assert_eq!(copies.clean(|| Some(running.clone())), vec!["handoff-C".to_string()]);
        for d in [&data, &a, &c] {
            let _ = fs::remove_dir_all(d);
        }
    }

    #[test]
    fn the_cleanup_keeps_the_copy_the_host_runs_from_when_it_runs() {
        let (data, a_src, c_src, a, c) = two_builds("late");
        let copies = Copies::new(&data, None);
        let a_copy = copies.claim(&a_src).unwrap().path().to_path_buf();
        let running = Mutex::new(a_copy);
        let launch = copies.claim(&c_src).unwrap();
        *running.lock().unwrap() = launch.path().to_path_buf();
        drop(launch);
        assert_eq!(copies.clean(|| Some(running.lock().unwrap().clone())), vec!["handoff-A".to_string()]);
        assert!(hosts_dir(&data).join("handoff-C/main.mjs").is_file());
        for d in [&data, &a, &c] {
            let _ = fs::remove_dir_all(d);
        }
    }

    #[test]
    fn a_claimed_copy_is_never_taken_by_a_concurrent_cleanup() {
        let (data, a_src, c_src, a, c) = two_builds("race");
        let copies = Copies::new(&data, None);
        let running = copies.claim(&a_src).unwrap().path().to_path_buf();
        let stop = std::sync::atomic::AtomicBool::new(false);
        std::thread::scope(|s| {
            s.spawn(|| {
                while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                    copies.clean(|| Some(running.clone()));
                }
            });
            for i in 0..100 {
                let launch = copies.claim(&c_src).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(1));
                let whole = launch.path().join("main.mjs").is_file();
                drop(launch);
                if !whole {
                    stop.store(true, std::sync::atomic::Ordering::SeqCst);
                    panic!("round {i}: the held copy was deleted");
                }
            }
            stop.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        for d in [&data, &a, &c] {
            let _ = fs::remove_dir_all(d);
        }
    }

    #[test]
    fn background_mode_is_off_unless_saved_on() {
        let data = temp("settings");
        assert!(!load_settings(&data).background, "off by default");
        fs::write(settings_path(&data), "not json").unwrap();
        assert!(!load_settings(&data).background, "an unreadable file reads as off");
        save_background(&data, true).unwrap();
        assert!(load_settings(&data).background);
        let mode = fs::metadata(settings_path(&data)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_newer_settings_file_keeps_what_this_build_does_not_know() {
        let data = temp("settings-newer");
        let newer = r#"{ "background": true, "idleQuitMinutes": 30, "windows": { "reopen": ["main"] } }"#;
        fs::write(settings_path(&data), newer).unwrap();
        let read = load_settings(&data);
        assert!(read.background);
        assert_eq!(read.rest.get("idleQuitMinutes"), Some(&serde_json::json!(30)));

        save_background(&data, false).unwrap();
        let written: serde_json::Value = serde_json::from_str(&fs::read_to_string(settings_path(&data)).unwrap()).unwrap();
        assert_eq!(written, serde_json::json!({ "background": false, "idleQuitMinutes": 30, "windows": { "reopen": ["main"] } }));

        fs::write(settings_path(&data), r#"{ "background": { "on": true }, "idleQuitMinutes": 30 }"#).unwrap();
        let (settings, problems) = Settings::from_json(&fs::read_to_string(settings_path(&data)).unwrap()).unwrap();
        assert!(!settings.background);
        assert_eq!(settings.rest.get("idleQuitMinutes"), Some(&serde_json::json!(30)));
        assert_eq!(problems.len(), 1, "{problems:?}");
        assert!(!load_settings(&data).background);

        for broken in ["[true]", "true", "null", "{", ""] {
            fs::write(settings_path(&data), broken).unwrap();
            assert!(!load_settings(&data).background, "{broken:?}");
            assert!(Settings::from_json(broken).is_err(), "{broken:?}");
        }
        save_background(&data, true).unwrap();
        assert!(load_settings(&data).background);
        let _ = fs::remove_dir_all(&data);
    }
}
