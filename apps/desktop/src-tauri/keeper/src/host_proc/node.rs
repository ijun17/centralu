use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::{hide_console, RememberedNode};
use crate::os::{self, ShellAnswer};
use crate::start_plan::Os;

pub(super) fn install_node_hint(os: Os) -> &'static str {
    match os {
        Os::MacOs => "`brew install node`",
        Os::Linux => "your distribution's package manager (for example, `apt install nodejs`)",
        Os::Windows => "`winget install OpenJS.NodeJS.LTS`",
    }
}

pub(super) fn upgrade_node_hint(os: Os) -> &'static str {
    match os {
        Os::MacOs => "`brew upgrade node`",
        Os::Linux => "your distribution's package manager",
        Os::Windows => "`winget upgrade OpenJS.NodeJS.LTS`",
    }
}

pub(super) fn first_look(os: Os) -> &'static str {
    match os {
        Os::Windows => "PATH",
        Os::MacOs | Os::Linux => "login shell PATH",
    }
}

fn probe_first() -> ShellAnswer {
    match Os::current() {
        Os::Windows => {
            let path = std::env::var_os("PATH").unwrap_or_default();
            ShellAnswer { node: first_on_path(std::env::split_paths(&path), "node.exe", |p| p.is_file()), path: None }
        }
        Os::MacOs | Os::Linux => os::probe_login_shell(),
    }
}

fn fallback_node_paths() -> Vec<String> {
    match Os::current() {
        Os::Windows => windows_node_paths(|name| std::env::var(name).ok().filter(|v| !v.is_empty()), nvm_windows_versions),
        Os::MacOs | Os::Linux => node_paths_under(&std::env::var("HOME").unwrap_or_default()),
    }
}

fn nvm_windows_versions(home: &str) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(home) else { return Vec::new() };
    let mut versions: Vec<(Vec<u32>, String)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let parts = version_parts(&name);
            (name.starts_with('v') && !parts.is_empty()).then_some((parts, name))
        })
        .collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0));
    versions.into_iter().map(|(_, n)| n).collect()
}

pub(super) fn node_missing_message(looked: &[String]) -> String {
    format!(
        "Could not find Node.js. Centralu requires {}.\n\
         Check with `node --version` in a terminal, and if it is missing, install it with \
         {} or from https://nodejs.org, then restart Centralu.\n\
         Looked in: {}",
        min_node().map_or_else(|_| "a newer Node".to_string(), |f| format!("Node {} or newer", floor_text(f))),
        install_node_hint(Os::current()),
        looked.join(", ")
    )
}

const LAUNCHER_PACKAGE: &str = include_str!("../../../../../../packaging/npm/centralu/package.json");

pub(super) fn min_node() -> Result<[u32; 3], String> {
    static FLOOR: std::sync::OnceLock<Result<[u32; 3], String>> = std::sync::OnceLock::new();
    FLOOR.get_or_init(|| read_floor(LAUNCHER_PACKAGE)).clone()
}

pub(super) fn read_floor(manifest: &str) -> Result<[u32; 3], String> {
    let bad = |what: String| format!("Centralu cannot tell which Node it needs: {what}; reinstall Centralu.");
    let manifest: serde_json::Value = serde_json::from_str(manifest).map_err(|e| bad(format!("its package.json is not JSON ({e})")))?;
    let range = manifest["engines"]["node"].as_str().ok_or_else(|| bad("its package.json has no engines.node".into()))?;
    floor_of(range).ok_or_else(|| bad(format!("engines.node is {range:?}, not a plain floor like \">=22.14.0\"")))
}

pub(super) fn floor_of(range: &str) -> Option<[u32; 3]> {
    let rest = range.trim().strip_prefix(">=")?.trim();
    let parts: Vec<u32> = rest.split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    match parts[..] {
        [a, b] => Some([a, b, 0]),
        [a, b, c] => Some([a, b, c]),
        _ => None,
    }
}

pub(super) fn floor_text(floor: [u32; 3]) -> String {
    floor.map(|n| n.to_string()).join(".")
}

pub(super) fn below_floor(found: &str, floor: [u32; 3]) -> bool {
    let v = found.trim();
    let v = v.strip_prefix(['v', 'V']).unwrap_or(v);
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let mut lead = v.splitn(3, '.');
    let (Some(a), Some(b), Some(c)) = (lead.next(), lead.next(), lead.next()) else { return false };
    if !digits(a) || !digits(b) || !c.starts_with(|ch: char| ch.is_ascii_digit()) {
        return false;
    }
    let v = v.split('+').next().unwrap_or(v);
    let (core, pre) = match v.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (v, None),
    };
    let mut parts = core.split('.');
    for x in floor {
        let Some(y) = parts.next().map(|p| if digits(p) { p.parse::<u64>().ok() } else { None }).unwrap_or(Some(0)) else {
            return false;
        };
        if u64::from(x) != y {
            return u64::from(x) > y;
        }
    }
    pre.is_some()
}

static NODE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

#[derive(Debug, Clone, PartialEq)]
pub struct FoundNode {
    pub program: String,
    pub path_of_the_shell_asked_just_now: Option<String>,
    pub search: Option<NodeSearch>,
    pub of_the_last_start: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NodeSearch {
    pub shell: Duration,
    pub version: Duration,
}

pub fn resolve_node(remembered: Option<&RememberedNode>) -> Result<FoundNode, String> {
    let known = remembered.and_then(|r| r.still_the_same_file());
    resolve_with(&NODE, known.as_deref(), probe_first)
}

pub(super) fn resolve_with(cache: &std::sync::OnceLock<String>, known: Option<&Path>, ask: impl FnOnce() -> ShellAnswer) -> Result<FoundNode, String> {
    if let (Os::MacOs | Os::Linux, Some(path), None) = (Os::current(), known, cache.get()) {
        let program = path.to_string_lossy().to_string();
        return Ok(FoundNode { program, path_of_the_shell_asked_just_now: None, search: None, of_the_last_start: true });
    }
    let mut asked = None;
    let mut search = None;
    let program = remember_found(cache, || {
        let began = Instant::now();
        let answer = ask();
        let shell = began.elapsed();
        asked = answer.path;
        let picked = pick_node(answer.node, fallback_node_paths(), |path| {
            let checked_before = known.is_some() && Path::new(path).canonicalize().ok().as_deref() == known;
            if checked_before { Ok(path.to_string()) } else { check_node_version(path) }
        });
        search = Some(NodeSearch { shell, version: began.elapsed() - shell });
        picked
    })?;
    Ok(FoundNode { program, path_of_the_shell_asked_just_now: asked, search, of_the_last_start: false })
}

pub(super) fn first_on_path(
    dirs: impl IntoIterator<Item = std::path::PathBuf>,
    name: &str,
    exists: impl Fn(&Path) -> bool,
) -> Option<String> {
    dirs.into_iter()
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|p| exists(p))
        .map(|p| p.to_string_lossy().to_string())
}

pub(super) fn remember_found(
    cache: &std::sync::OnceLock<String>,
    probe: impl FnOnce() -> Result<String, String>,
) -> Result<String, String> {
    if let Some(found) = cache.get() {
        return Ok(found.clone());
    }
    let found = probe()?;
    Ok(cache.get_or_init(|| found).clone())
}

pub(super) fn pick_node(from_shell: Option<String>, fallbacks: Vec<String>, check: impl Fn(&str) -> Result<String, String>) -> Result<String, String> {
    let mut looked = vec![first_look(Os::current()).to_string()];
    let mut ordered: Vec<String> = from_shell.into_iter().collect();

    for candidate in fallbacks {
        looked.push(candidate.clone());
        if Path::new(&candidate).exists() {
            ordered.push(candidate);
        }
    }

    let mut too_old: Option<String> = None;
    for path in ordered {
        match check(&path) {
            Ok(found) => return Ok(found),
            Err(why) => {
                too_old.get_or_insert(why);
            }
        }
    }

    Err(too_old.unwrap_or_else(|| node_missing_message(&looked)))
}

pub(super) fn windows_node_paths(env: impl Fn(&str) -> Option<String>, versions: impl Fn(&str) -> Vec<String>) -> Vec<String> {
    let mut paths = Vec::new();
    for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(dir) = env(var) {
            paths.push(format!("{dir}\\nodejs\\node.exe"));
        }
    }
    if let Some(local) = env("LOCALAPPDATA") {
        paths.push(format!("{local}\\Programs\\nodejs\\node.exe"));
        paths.push(format!("{local}\\Volta\\bin\\node.exe"));
    }
    if let Some(link) = env("NVM_SYMLINK") {
        paths.push(format!("{link}\\node.exe"));
    }
    if let Some(home) = env("NVM_HOME") {
        paths.extend(versions(&home).into_iter().map(|v| format!("{home}\\{v}\\node.exe")));
    }
    if let Some(profile) = env("USERPROFILE") {
        paths.push(format!("{profile}\\scoop\\shims\\node.exe"));
        paths.push(format!("{profile}\\scoop\\apps\\nodejs\\current\\node.exe"));
        paths.push(format!("{profile}\\scoop\\apps\\nodejs-lts\\current\\node.exe"));
    }
    let mut seen = std::collections::HashSet::new();
    paths.retain(|p| seen.insert(p.to_ascii_lowercase()));
    paths
}

pub(super) fn node_paths_under(home: &str) -> Vec<String> {
    let mut paths = vec![
        "/opt/homebrew/bin/node".to_string(),
        "/usr/local/bin/node".to_string(),
        "/opt/local/bin/node".to_string(),
        "/usr/bin/node".to_string(),
    ];
    if !home.is_empty() {
        paths.push(format!("{home}/.volta/bin/node"));
        paths.push(format!("{home}/.local/share/mise/shims/node"));
        paths.push(format!("{home}/.asdf/shims/node"));
        paths.push(format!("{home}/.local/bin/node"));
        paths.extend(nvm_versions(&format!("{home}/.nvm/versions/node")));
    }
    paths
}

pub(super) fn nvm_versions(root: &str) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut versions: Vec<(Vec<u32>, String)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let parts = version_parts(&name);
            (!parts.is_empty()).then(|| (parts, format!("{root}/{name}/bin/node")))
        })
        .collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0));
    versions.into_iter().map(|(_, p)| p).collect()
}

pub(super) fn version_parts(raw: &str) -> Vec<u32> {
    let trimmed = raw.trim().trim_start_matches('v').split(['-', '+']).next().unwrap_or("");
    let parts: Vec<u32> = trimmed.split('.').filter_map(|p| p.parse().ok()).collect();
    if parts.is_empty() {
        Vec::new()
    } else {
        parts
    }
}

pub(super) fn check_node_version(path: &str) -> Result<String, String> {
    let mut cmd = Command::new(path);
    cmd.arg("--version").stdin(Stdio::null());
    hide_console(&mut cmd);
    let Ok(out) = cmd.output() else {
        return Ok(path.to_string());
    };
    let raw = String::from_utf8_lossy(&out.stdout);
    let floor = min_node()?;
    if below_floor(&raw, floor) {
        let floor = floor_text(floor);
        return Err(format!(
            "Node {floor} or newer is required, but {path} is {}: older than that, the bundled database \
             crashes on its first use.\n\
             {}, or switch to {floor} or newer with nvm or mise, then restart Centralu.",
            raw.trim(),
            upgrade_node_hint(Os::current())
        ));
    }
    Ok(path.to_string())
}
