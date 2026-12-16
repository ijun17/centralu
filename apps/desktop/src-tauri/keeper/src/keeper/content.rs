use std::fs;
use std::path::{Component, Path, PathBuf};

use content_verify::version::{check_not_downgrade, read_highest_seen, Rollback, Version};
use content_verify::{read_verified_manifest, remove_content, Error, Expect, Fault, Manifest, TrustedKey};

use super::exe::KEEPER_EXE;

pub const CONTENT_DIR: &str = "content";
pub const FLOOR_FILE: &str = "highest-started";
pub const HOST_DIR: &str = "host";

pub fn content_root(data: &Path) -> PathBuf {
    data.join(CONTENT_DIR)
}

pub fn floor_path(data: &Path) -> PathBuf {
    content_root(data).join(FLOOR_FILE)
}

pub fn version_dir(data: &Path, version: &str) -> PathBuf {
    content_root(data).join(version)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Origin {
    Content { dir: PathBuf, version: String },
    Direct,
}

impl Origin {
    pub fn dir(&self) -> Option<&Path> {
        match self {
            Origin::Content { dir, .. } => Some(dir),
            Origin::Direct => None,
        }
    }
}

pub fn origin_of(exe: &Path, data: &Path) -> Origin {
    let resolve = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let exe = resolve(exe);
    if exe.file_name().map(|n| n != KEEPER_EXE).unwrap_or(true) {
        return Origin::Direct;
    }
    let Some(dir) = exe.parent() else { return Origin::Direct };
    let Some(version) = dir.file_name().and_then(|v| v.to_str()) else { return Origin::Direct };
    if dir.parent() != Some(content_root(&resolve(data)).as_path()) || Version::parse(version).is_err() {
        return Origin::Direct;
    }
    Origin::Content { dir: version_dir(data, version), version: version.to_string() }
}

pub fn own_origin(data: &Path) -> Origin {
    match std::env::current_exe() {
        Ok(exe) => origin_of(&exe, data),
        Err(_) => Origin::Direct,
    }
}

pub fn version_dir_of(data: &Path, host_dir: &Path) -> Option<PathBuf> {
    let within = |root: &Path, dir: &Path| -> Option<String> {
        let mut parts = dir.strip_prefix(root).ok()?.components();
        let (Some(Component::Normal(v)), Some(Component::Normal(h)), None) = (parts.next(), parts.next(), parts.next()) else {
            return None;
        };
        let v = v.to_str()?;
        (h == HOST_DIR && Version::parse(v).is_ok()).then(|| v.to_string())
    };
    let version = within(&content_root(data), host_dir).or_else(|| {
        let root = fs::canonicalize(content_root(data)).ok()?;
        within(&root, &fs::canonicalize(host_dir).ok()?)
    })?;
    Some(version_dir(data, &version))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub reason: &'static str,
    pub message: String,
    pub check: Option<&'static str>,
    pub file: Option<String>,
    pub hashes: Option<(String, String)>,
}

impl Refusal {
    pub fn new(reason: &'static str, message: impl Into<String>) -> Refusal {
        Refusal { reason, message: message.into(), check: None, file: None, hashes: None }
    }

    pub fn because(mut self, e: &Error) -> Refusal {
        self.check = Some(check_id(e));
        self.file = file_of(e).map(String::from);
        self
    }

    pub fn with_check(mut self, check: &'static str) -> Refusal {
        self.check = Some(check);
        self
    }
}

pub fn check_id(e: &Error) -> &'static str {
    match e {
        Error::Missing(_) => "missing-file",
        Error::BadFile { .. } => "bad-file",
        Error::ManifestMalformed(_) => "manifest-malformed",
        Error::SignatureMalformed(_) => "signature-malformed",
        Error::UnsupportedFormat(_) => "unsupported-format",
        Error::UnknownKey(_) => "unknown-key",
        Error::BadSignature => "bad-signature",
        Error::WrongPlatform { .. } => "wrong-platform",
        Error::ShellTooOld { .. } => "shell-too-old",
        Error::BadPath { .. } => "bad-path",
        Error::DuplicatePath(_) => "duplicate-path",
        Error::Symlink(_) => "symlink",
        Error::NotRegularFile(_) => "not-regular-file",
        Error::SizeMismatch { .. } => "size-mismatch",
        Error::HashMismatch(_) => "hash-mismatch",
        Error::CopyMismatch(_) => "copy-mismatch",
        Error::DestinationExists(_) => "destination-exists",
        Error::BadVersion(_) => "bad-version",
        Error::Downgrade { .. } => "downgrade",
        Error::Io { .. } => "io",
    }
}

pub fn file_of(e: &Error) -> Option<&str> {
    match e {
        Error::BadPath { path, .. } | Error::SizeMismatch { path, .. } => Some(path),
        Error::DuplicatePath(p) | Error::Symlink(p) | Error::NotRegularFile(p) | Error::HashMismatch(p) | Error::CopyMismatch(p) => Some(p),
        Error::Missing(name) => Some(name),
        Error::BadFile { name, .. } => Some(name),
        _ => None,
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.reason)
    }
}

pub struct Verifier<'a> {
    pub keys: &'a [TrustedKey],
    pub platform: String,
    pub log: &'a dyn Fn(&str),
}

impl Verifier<'_> {
    fn expect(&self) -> Expect {
        Expect { platform: self.platform.clone(), shell_version: None }
    }

    pub fn check(&self, data: &Path, src: &Path) -> Result<(Manifest, Vec<u8>), Refusal> {
        if !fs::metadata(src).map(|m| m.is_dir()).unwrap_or(false) {
            return Err(Refusal::new("no-content", format!("the new build carries no signed content at {}", src.display())));
        }
        let resolve = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        if src.starts_with(content_root(data)) || resolve(src).starts_with(content_root(&resolve(data))) {
            return Err(Refusal::new("content", format!("{} is inside the folder the keeper copies into", src.display())));
        }
        let (manifest, bytes) = read_verified_manifest(src, self.keys, &self.expect()).map_err(|e| self.refusal(e, src))?;
        let has = |path: &str, exe: bool| manifest.files.iter().any(|f| f.path == path && (!exe || f.executable));
        if !has(KEEPER_EXE, true) {
            return Err(Refusal::new("content", format!("the new build's content has no executable {KEEPER_EXE}")));
        }
        if !has(&format!("{HOST_DIR}/main.mjs"), false) {
            return Err(Refusal::new("content", format!("the new build's content has no {HOST_DIR}/main.mjs")));
        }
        let floor = floor_path(data);
        let highest = read_highest_seen(&floor).unwrap_or_else(|e| {
            (self.log)(&format!("ignoring an unreadable {}: {e}", floor.display()));
            None
        });
        check_not_downgrade(&manifest.app_version, highest.as_deref(), Rollback::Refuse).map_err(|e| match &e {
            Error::Downgrade { candidate, highest } => Refusal::new(
                "downgrade",
                format!("Centralu {candidate} is older than {highest}, which has already run here; an older version starts only when rolled back on purpose"),
            )
            .because(&e),
            other => Refusal::new("content", other.to_string()).because(&e),
        })?;
        Ok((manifest, bytes))
    }

}
impl Verifier<'_> {
    fn refusal(&self, e: Error, src: &Path) -> Refusal {
        let mut r = refusal_text(&e, src).because(&e);
        if let Error::HashMismatch(path) = &e {
            if let Some((expected, found)) = self.hash_detail(src, path) {
                r.message = format!("{}; the signed manifest lists {expected}, the file is {found}", r.message);
                r.hashes = Some((expected, found));
            }
        }
        r
    }

    fn hash_detail(&self, src: &Path, path: &str) -> Option<(String, String)> {
        let (manifest, _) = read_verified_manifest(src, self.keys, &self.expect()).ok()?;
        let entry = manifest.files.iter().find(|f| f.path == path)?;
        let found = hash_listed(src, path, entry.size).ok().flatten()?;
        Some((content_verify::hex(&entry.sha256), found))
    }
}

fn through_symlink(root: &Path, rel: &str) -> Option<String> {
    let mut so_far = String::new();
    for part in rel.split('/') {
        if !so_far.is_empty() {
            so_far.push('/');
        }
        so_far.push_str(part);
        if fs::symlink_metadata(root.join(&so_far)).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
            return Some(so_far);
        }
    }
    None
}

fn hash_listed(root: &Path, rel: &str, size: u64) -> std::io::Result<Option<String>> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(link) = through_symlink(root, rel) {
        return Err(std::io::Error::other(format!("{link:?} is a symlink")));
    }
    let mut f = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(root.join(rel))?;
    if !f.metadata()?.is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > size {
            return Ok(None);
        }
        hasher.update(&buf[..n]);
    }
    Ok(Some(content_verify::hex(&hasher.finalize())))
}

pub fn diagnose_with(v: &Verifier, data: &Path, src: &Path) -> Option<Refusal> {
    let (manifest, _) = match v.check(data, src) {
        Ok(c) => c,
        Err(r) => return Some(r),
    };
    for f in &manifest.files {
        let found = |check: &'static str, message: String| {
            let mut r = Refusal::new("content", format!("the content at {} is not what the project signed: {message}", src.display())).with_check(check);
            r.file = Some(f.path.clone());
            Some(r)
        };
        if let Some(link) = through_symlink(src, &f.path) {
            return found("symlink", format!("{:?} goes through a symlink at {link:?}", f.path));
        }
        let path = src.join(&f.path);
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) => return found("file-unreadable", format!("{:?} is listed but cannot be read: {e}", f.path)),
        };
        if !meta.is_file() {
            return found("not-regular-file", format!("{:?} is not a regular file", f.path));
        }
        if meta.len() != f.size {
            return found("size-mismatch", format!("{:?} is {} bytes, the manifest says {}", f.path, meta.len(), f.size));
        }
        match hash_listed(src, &f.path, f.size) {
            Ok(Some(hash)) if hash == content_verify::hex(&f.sha256) => {}
            Ok(Some(hash)) => {
                let expected = content_verify::hex(&f.sha256);
                let mut r = found(
                    "hash-mismatch",
                    format!("{:?} does not match its hash: the signed manifest lists {expected}, the file is {hash}", f.path),
                )?;
                r.hashes = Some((expected, hash));
                return Some(r);
            }
            Ok(None) => return found("size-mismatch", format!("{:?} is longer than the {} bytes the manifest says", f.path, f.size)),
            Err(e) => return found("file-unreadable", format!("{:?} cannot be read: {e}", f.path)),
        }
    }
    None
}

pub fn diagnose(data: &Path, src: &Path) -> Option<Refusal> {
    let keys = super::keys::trusted_keys().ok()?;
    let log = |_: &str| ();
    diagnose_with(&Verifier { keys: &keys, platform: content_verify::current_platform(), log: &log }, data, src)
}

fn refusal_text(e: &Error, src: &Path) -> Refusal {
    match e.fault(false) {
        Fault::Copy => Refusal::new("copy", format!("could not copy the new build's content: {e}")),
        Fault::Unreadable => {
            Refusal::new("content", format!("the new build's content at {} is incomplete or unreadable: {e}", src.display()))
        }
        Fault::Unsigned => Refusal::new("content", format!("the new build's content at {} is not what the project signed: {e}", src.display())),
    }
}

pub fn stale_content(entries: &[(String, bool)], keep: &[String], stale: &dyn Fn(&str) -> bool) -> Vec<String> {
    entries
        .iter()
        .filter(|(name, is_dir)| {
            *is_dir
                && if name.starts_with('.') {
                    name.contains(".partial-") && stale(name)
                } else {
                    Version::parse(name).is_ok() && !keep.iter().any(|k| k == name)
                }
        })
        .map(|(name, _)| name.clone())
        .collect()
}

pub(super) fn clean(data: &Path, keep: &[PathBuf], stale: &dyn Fn(&Path) -> bool) -> Vec<String> {
    let root = content_root(data);
    let Ok(entries) = fs::read_dir(&root) else { return Vec::new() };
    let entries: Vec<(String, bool)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            Some((name, e.file_type().map(|t| t.is_dir()).unwrap_or(false)))
        })
        .collect();
    let keep: Vec<String> = keep
        .iter()
        .filter(|k| k.parent() == Some(root.as_path()))
        .filter_map(|k| k.file_name()?.to_str().map(str::to_string))
        .collect();
    let mut removed = Vec::new();
    for name in stale_content(&entries, &keep, &|n| stale(&root.join(n))) {
        if remove_content(&root.join(&name)).is_ok() {
            removed.push(format!("{CONTENT_DIR}/{name}"));
        }
    }
    removed
}

#[cfg(test)]
mod tests;
