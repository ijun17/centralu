//! Copying verified content into place (Unix).
//!
//! The order is what makes this safe, so it is spelled out:
//!
//! 1. The manifest and the signature are read from the source folder without following a symlink,
//!    and the signature is checked before anything in the manifest is believed.
//! 2. Each listed file is opened by walking its path one component at a time with `openat` and
//!    `O_NOFOLLOW`, so no component can be a symlink, and `fstat` on that descriptor must say
//!    regular file. The bytes are read **once**, from that descriptor, and each chunk is hashed and
//!    written to the copy in the same step. There is no check of one file followed by use of
//!    another: what was hashed is exactly what was copied.
//! 3. The copy goes into a fresh folder beside the destination (created `0700`, so no other user can
//!    write into it), is read back and hashed again, and everything in it is made read-only. Its
//!    top folder is then renamed onto the destination with a rename that refuses to replace
//!    anything, and made read-only last, through a descriptor opened before the rename (macOS will
//!    not rename a folder its owner cannot write; see `place`). A refusal at any point removes the
//!    copy; the destination either does not exist or holds all of it.
//!
//! What this does not protect against: another process of the same user, which can change the copy
//! after this returns as it can change anything else of that user's (thin-shell.md §4).

use std::collections::BTreeSet;
use std::ffi::{CStr, CString};
use std::fs::{self, DirBuilder, File, OpenOptions, Permissions};
use std::io::{self, Read, Write};
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use sha2::{Digest, Sha256};

use crate::manifest::verify_manifest;
use crate::{
    Error, Expect, FileEntry, Manifest, Result, TrustedKey, MANIFEST_NAME, MAX_MANIFEST_BYTES,
    MAX_SIGNATURE_BYTES, SIGNATURE_NAME,
};

const CHUNK: usize = 256 * 1024;

/// Verify the content in `source_dir` against `keys` and `expect`, and copy what it lists to
/// `dest_dir`, which must not exist yet. The manifest and its signature are copied too, so the
/// copy can be verified again later. Returns the manifest that was verified.
pub fn verify_and_copy(
    source_dir: &Path,
    dest_dir: &Path,
    keys: &[TrustedKey],
    expect: &Expect,
) -> Result<Manifest> {
    // The source folder itself may be reached through a symlink (`/tmp` and `/var` are symlinks on
    // macOS); only what is below it is held to the no-symlink rule.
    let root = open_dir(source_dir)?;
    let manifest_bytes = read_small(&root, MANIFEST_NAME, MAX_MANIFEST_BYTES)?;
    let signature_bytes = read_small(&root, SIGNATURE_NAME, MAX_SIGNATURE_BYTES)?;
    let manifest = verify_manifest(&manifest_bytes, &signature_bytes, keys, expect)?;

    if fs::symlink_metadata(dest_dir).is_ok() {
        return Err(Error::DestinationExists(dest_dir.to_path_buf()));
    }
    let partial = make_partial_dir(dest_dir)?;
    let result = fill(
        &root,
        &manifest,
        &partial,
        &manifest_bytes,
        &signature_bytes,
        &|_| (),
    )
    .and_then(|()| place(&partial, dest_dir, &manifest, &|_| ()));
    if result.is_err() {
        // Gone already if the rename happened; `place` cleans up after itself from there.
        let _ = remove_content(&partial);
    }
    result.map(|()| manifest)
}

/// Read the manifest in `dir` and check its signature and what `expect` asks, without looking at
/// any listed file. Returns the manifest and its exact bytes. The shell uses this to learn the
/// version (and so the destination, and whether it is a downgrade) before copying anything.
pub fn read_verified_manifest(dir: &Path, keys: &[TrustedKey], expect: &Expect) -> Result<(Manifest, Vec<u8>)> {
    let root = open_dir(dir)?;
    let manifest_bytes = read_small(&root, MANIFEST_NAME, MAX_MANIFEST_BYTES)?;
    let signature_bytes = read_small(&root, SIGNATURE_NAME, MAX_SIGNATURE_BYTES)?;
    let manifest = verify_manifest(&manifest_bytes, &signature_bytes, keys, expect)?;
    Ok((manifest, manifest_bytes))
}

/**
 * Verify, where it is, a copy `verify_and_copy` made earlier: the signature over its manifest,
 * every listed file (reached without a symlink, a regular file, its size and hash, read-only, and
 * executable exactly when listed so), and nothing in the folder the manifest does not list: no
 * other file, folder or symlink at any depth. Returns the manifest and its exact bytes.
 *
 * For a start that finds the version's folder already there (the shell starting the same release
 * again). It is as strong as copying again against a change made before it ran, and as weak after
 * it: another process of the same user can change the folder once this returns, as it can the
 * folder a fresh copy goes into (module docs).
 */
pub fn verify_in_place(dir: &Path, keys: &[TrustedKey], expect: &Expect) -> Result<(Manifest, Vec<u8>)> {
    use std::os::unix::fs::MetadataExt;
    let (manifest, bytes) = read_verified_manifest(dir, keys, expect)?;
    let root = open_dir(dir)?;
    for entry in &manifest.files {
        let mut f = open_beneath(&root, &entry.path)?;
        let mode = f.metadata().map_err(|e| Error::read_io(format!("stat {}", entry.path), e))?.mode();
        if mode & 0o222 != 0 || ((mode & 0o111) != 0) != entry.executable {
            return Err(Error::CopyMismatch(entry.path.clone()));
        }
        let (size, hash) = hash_all(&mut f, entry)?;
        if size != entry.size {
            return Err(Error::SizeMismatch { path: entry.path.clone(), expected: entry.size, found: size });
        }
        if hash != entry.sha256 {
            return Err(Error::HashMismatch(entry.path.clone()));
        }
    }
    // Everything on disk must be listed, or be a folder on the way to something listed.
    let mut allowed: BTreeSet<String> = [MANIFEST_NAME, SIGNATURE_NAME].map(String::from).into();
    for entry in &manifest.files {
        let mut acc = String::new();
        for part in entry.path.split('/') {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(part);
            allowed.insert(acc.clone());
        }
    }
    fn walk(dir: &Path, rel: &str, allowed: &BTreeSet<String>) -> Result<()> {
        let entries = fs::read_dir(dir).map_err(|e| Error::io(format!("list {}", dir.display()), e))?;
        for entry in entries {
            let entry = entry.map_err(|e| Error::io(format!("list {}", dir.display()), e))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            if !allowed.contains(&path) {
                return Err(Error::CopyMismatch(path));
            }
            let kind = entry.file_type().map_err(|e| Error::read_io(format!("stat {path}"), e))?;
            if kind.is_symlink() {
                return Err(Error::Symlink(path));
            }
            if kind.is_dir() {
                walk(&entry.path(), &path, allowed)?;
            }
        }
        Ok(())
    }
    walk(dir, "", &allowed)?;
    Ok((manifest, bytes))
}

/// Remove a content folder this crate wrote. Its folders are read-only, so a plain recursive
/// remove fails on them; this gives the owner write permission back first. Symlinks are not
/// followed.
pub fn remove_content(dir: &Path) -> io::Result<()> {
    fn writable(p: &Path) -> io::Result<()> {
        if fs::symlink_metadata(p)?.is_dir() {
            fs::set_permissions(p, Permissions::from_mode(0o700))?;
            for entry in fs::read_dir(p)? {
                writable(&entry?.path())?;
            }
        }
        Ok(())
    }
    writable(dir)?;
    fs::remove_dir_all(dir)
}

/// `before_read_back` runs between writing the copy and reading it back; only the tests give it
/// anything to do.
fn fill(
    root: &OwnedFd,
    manifest: &Manifest,
    partial: &Path,
    manifest_bytes: &[u8],
    signature_bytes: &[u8],
    before_read_back: &dyn Fn(&Path),
) -> Result<()> {
    let mut dirs = BTreeSet::new();
    for entry in &manifest.files {
        if let Some((parent, _)) = entry.path.rsplit_once('/') {
            let mut acc = String::new();
            for part in parent.split('/') {
                if !acc.is_empty() {
                    acc.push('/');
                }
                acc.push_str(part);
                if dirs.insert(acc.clone()) {
                    DirBuilder::new()
                        .mode(0o700)
                        .create(partial.join(&acc))
                        .or_else(|e| {
                            if e.kind() == io::ErrorKind::AlreadyExists {
                                Ok(())
                            } else {
                                Err(e)
                            }
                        })
                        .map_err(|e| Error::io(format!("create {acc}"), e))?;
                }
            }
        }
        copy_one(root, entry, &partial.join(&entry.path))?;
    }
    for (name, bytes) in [
        (MANIFEST_NAME, manifest_bytes),
        (SIGNATURE_NAME, signature_bytes),
    ] {
        let mut f =
            create_new(&partial.join(name)).map_err(|e| Error::io(format!("write {name}"), e))?;
        f.write_all(bytes)
            .and_then(|()| f.sync_all())
            .and_then(|()| f.set_permissions(Permissions::from_mode(0o444)))
            .map_err(|e| Error::io(format!("write {name}"), e))?;
    }

    before_read_back(partial);
    // Read every copy back. The bytes were hashed on the way in; this catches the copy being
    // changed or lost between the write and here.
    let copy_root = open_dir(partial)?;
    for entry in &manifest.files {
        let mut f = open_beneath(&copy_root, &entry.path)?;
        let (size, hash) = hash_all(&mut f, entry)?;
        if size != entry.size || hash != entry.sha256 {
            return Err(Error::CopyMismatch(entry.path.clone()));
        }
    }

    // Deepest first, so a parent is not made read-only before its children are done.
    let mut ordered: Vec<&String> = dirs.iter().collect();
    ordered.sort_by_key(|d| std::cmp::Reverse(d.matches('/').count()));
    for d in ordered {
        let p = partial.join(d);
        File::open(&p)
            .and_then(|f| f.sync_all())
            .map_err(|e| Error::io(format!("sync {d}"), e))?;
        fs::set_permissions(&p, Permissions::from_mode(0o555))
            .map_err(|e| Error::io(format!("chmod {d}"), e))?;
    }
    // Not the top folder: it stays 0700 until `place` has renamed it (see there).
    File::open(partial)
        .and_then(|f| f.sync_all())
        .map_err(|e| Error::io("sync the copy", e))
}

/// Rename the filled `partial` onto `dest`, then make its top folder read-only.
///
/// In that order because macOS refuses to rename a folder its owner cannot write: always on
/// macOS 14 (EACCES on CI, #445), and on macOS 27 when the new name is in another parent (moving
/// a folder rewrites its `..`). So the top folder is still `0700` when it is renamed. The
/// descriptor opened before the rename follows the folder, so the `fchmod` after it changes the
/// folder that was filled and not whatever is at `dest` by then. In between, only the owner could
/// have written into it, and only at the top (every folder below is read-only already); the
/// listing after the `fchmod` refuses the copy if anything was added there.
///
/// `between` runs after the rename and before the `fchmod`; only the tests give it work.
fn place(partial: &Path, dest: &Path, manifest: &Manifest, between: &dyn Fn(&Path)) -> Result<()> {
    let top = File::from(open_dir(partial)?);
    rename_no_replace(partial, dest)?;
    between(dest);
    let finish = || -> Result<()> {
        top.set_permissions(Permissions::from_mode(0o555))
            .map_err(|e| Error::io("chmod the copy", e))?;
        let mut expected: BTreeSet<String> =
            [MANIFEST_NAME, SIGNATURE_NAME].map(String::from).into();
        for f in &manifest.files {
            expected.insert(f.path.split('/').next().unwrap_or_default().to_string());
        }
        let entries = fs::read_dir(dest).map_err(|e| Error::io("list the copy", e))?;
        for entry in entries {
            let name = entry
                .map_err(|e| Error::io("list the copy", e))?
                .file_name();
            let name = name.to_string_lossy();
            if !expected.contains(name.as_ref()) {
                return Err(Error::CopyMismatch(name.into_owned()));
            }
        }
        Ok(())
    };
    finish().inspect_err(|_| remove_if_still_the_same_folder(&top, dest))
}

fn remove_if_still_the_same_folder(folder: &File, path: &Path) {
    use std::os::unix::fs::MetadataExt;
    if let (Ok(a), Ok(b)) = (folder.metadata(), fs::symlink_metadata(path)) {
        if a.dev() == b.dev() && a.ino() == b.ino() {
            let _ = remove_content(path);
        }
    }
}

fn copy_one(root: &OwnedFd, entry: &FileEntry, dest: &Path) -> Result<()> {
    let mut src = open_beneath(root, &entry.path)?;
    let mut out =
        create_new(dest).map_err(|e| Error::io(format!("create the copy of {}", entry.path), e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    let mut total: u64 = 0;
    loop {
        let n = match src.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(Error::read_io(format!("read {}", entry.path), e)),
        };
        total += n as u64;
        // Stop at the first byte past the listed size: a file that grows (or never ends) is not
        // read to its end.
        if total > entry.size {
            return Err(Error::SizeMismatch {
                path: entry.path.clone(),
                expected: entry.size,
                found: total,
            });
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])
            .map_err(|e| Error::io(format!("write the copy of {}", entry.path), e))?;
    }
    if total != entry.size {
        return Err(Error::SizeMismatch {
            path: entry.path.clone(),
            expected: entry.size,
            found: total,
        });
    }
    if <[u8; 32]>::from(hasher.finalize()) != entry.sha256 {
        return Err(Error::HashMismatch(entry.path.clone()));
    }
    let mode = if entry.executable { 0o555 } else { 0o444 };
    out.sync_all()
        .and_then(|()| out.set_permissions(Permissions::from_mode(mode)))
        .map_err(|e| Error::io(format!("finish the copy of {}", entry.path), e))
}

fn hash_all(f: &mut File, entry: &FileEntry) -> Result<(u64, [u8; 32])> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    let mut total = 0u64;
    loop {
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                total += n as u64;
                if total > entry.size {
                    return Err(Error::CopyMismatch(entry.path.clone()));
                }
                hasher.update(&buf[..n]);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(Error::io(format!("read back {}", entry.path), e)),
        }
    }
    Ok((total, hasher.finalize().into()))
}

fn create_new(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
}

fn cstr(s: &[u8], what: &str) -> Result<CString> {
    CString::new(s).map_err(|_| Error::BadPath {
        path: what.to_string(),
        reason: "contains a NUL byte",
    })
}

fn open_dir(path: &Path) -> Result<OwnedFd> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open(path)
        .map(OwnedFd::from)
        .map_err(|e| Error::read_io(format!("open {}", path.display()), e))
}

fn openat_owned(dir: BorrowedFd, name: &CStr, flags: libc::c_int) -> io::Result<OwnedFd> {
    let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn file_type_at_without_following(dir: BorrowedFd, name: &CStr) -> Option<libc::mode_t> {
    let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
    let r = unsafe { libc::fstatat(dir.as_raw_fd(), name.as_ptr(), st.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) };
    (r == 0).then(|| unsafe { st.assume_init() }.st_mode & libc::S_IFMT)
}

/// Open `rel` below `root` without following a symlink at any component, and only if it is a
/// regular file. Every component is resolved from the descriptor of the one before, so nothing can
/// swap a component for a symlink between a check and the open.
fn open_beneath(root: &OwnedFd, rel: &str) -> Result<File> {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut owned: Option<OwnedFd> = None;
    for (i, part) in parts.iter().enumerate() {
        let dir = owned.as_ref().unwrap_or(root).as_fd();
        let last = i == parts.len() - 1;
        let c = cstr(part.as_bytes(), rel)?;
        // O_NONBLOCK: opening a FIFO for reading would otherwise wait for a writer forever. On a
        // folder component O_DIRECTORY already refuses a FIFO before opening it (ENOTDIR, macOS
        // 27); O_NONBLOCK there too costs nothing on a system that checks later. It changes
        // nothing for a regular file or a folder.
        let flags = libc::O_RDONLY
            | libc::O_NOFOLLOW
            | libc::O_CLOEXEC
            | libc::O_NONBLOCK
            | if last { 0 } else { libc::O_DIRECTORY };
        let next = openat_owned(dir, &c, flags).map_err(|err| classify(dir, &c, rel, err))?;
        owned = Some(next);
    }
    let file = File::from(owned.expect("a checked path has at least one component"));
    let meta = file
        .metadata()
        .map_err(|e| Error::read_io(format!("stat {rel}"), e))?;
    if !meta.file_type().is_file() {
        return Err(Error::NotRegularFile(rel.to_string()));
    }
    Ok(file)
}

/// Turn a failed `openat` into the refusal it stands for. Only the message depends on this: the
/// open has already failed.
fn classify(dir: BorrowedFd, name: &CStr, rel: &str, err: io::Error) -> Error {
    match file_type_at_without_following(dir, name) {
        Some(libc::S_IFLNK) => Error::Symlink(rel.to_string()),
        Some(libc::S_IFDIR) | None => Error::read_io(format!("open {rel}"), err),
        Some(_) => Error::NotRegularFile(rel.to_string()),
    }
}

fn read_small(root: &OwnedFd, name: &'static str, max: u64) -> Result<Vec<u8>> {
    let mut f = match open_beneath(root, name) {
        Ok(f) => f,
        Err(Error::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
            return Err(Error::Missing(name))
        }
        Err(Error::Symlink(_)) => {
            return Err(Error::BadFile {
                name,
                reason: "is a symlink",
            })
        }
        Err(Error::NotRegularFile(_)) => {
            return Err(Error::BadFile {
                name,
                reason: "is not a regular file",
            })
        }
        Err(e) => return Err(e),
    };
    let mut bytes = Vec::new();
    (&mut f)
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| Error::read_io(format!("read {name}"), e))?;
    if bytes.len() as u64 > max {
        return Err(Error::BadFile {
            name,
            reason: "is too large",
        });
    }
    Ok(bytes)
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A new, empty, owner-only folder beside `dest`, named so it is hidden and recognisable.
fn make_partial_dir(dest: &Path) -> Result<PathBuf> {
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let name = dest
        .file_name()
        .ok_or_else(|| Error::io("destination", io::ErrorKind::InvalidInput.into()))?;
    loop {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let mut leaf = std::ffi::OsString::from(".");
        leaf.push(name);
        leaf.push(format!(".partial-{}-{nonce:x}-{n}", std::process::id()));
        let path = parent.join(leaf);
        match DirBuilder::new().mode(0o700).create(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(Error::io(
                    format!("create a folder in {}", parent.display()),
                    e,
                ))
            }
        }
    }
}

/// Rename `from` onto `to`, failing if `to` exists, also when it appeared after the check in
/// `verify_and_copy`. A plain `rename` would replace an empty folder there.
fn rename_no_replace(from: &Path, to: &Path) -> Result<()> {
    let a = cstr(from.as_os_str().as_bytes(), &from.display().to_string())?;
    let b = cstr(to.as_os_str().as_bytes(), &to.display().to_string())?;
    if let Err(err) = exclusive_rename(&a, &b) {
        if err.kind() == io::ErrorKind::AlreadyExists || err.raw_os_error() == Some(libc::ENOTEMPTY)
        {
            return Err(Error::DestinationExists(to.to_path_buf()));
        }
        return Err(Error::io(format!("rename into {}", to.display()), err));
    }
    let _ = File::open(
        to.parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )
    .and_then(|f| f.sync_all());
    Ok(())
}

fn renamed(r: libc::c_int) -> io::Result<()> {
    if r == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn exclusive_rename(from: &CStr, to: &CStr) -> io::Result<()> {
    renamed(unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) })
}

#[cfg(target_os = "linux")]
fn exclusive_rename(from: &CStr, to: &CStr) -> io::Result<()> {
    renamed(unsafe {
        libc::renameat2(libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_NOREPLACE)
    })
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux")))]
use rename_that_replaces_a_destination_appearing_after_the_existence_check as exclusive_rename;

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux")))]
fn rename_that_replaces_a_destination_appearing_after_the_existence_check(from: &CStr, to: &CStr) -> io::Result<()> {
    renamed(unsafe { libc::rename(from.as_ptr(), to.as_ptr()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("content-verify-unit-{tag}-{}", std::process::id()));
        let _ = remove_content(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn one_file_source(tag: &str) -> (PathBuf, Manifest, OwnedFd) {
        let t = temp(tag);
        fs::create_dir(t.join("src")).unwrap();
        fs::write(t.join("src/a"), b"a").unwrap();
        let manifest = Manifest {
            app_version: "1.0.0".into(),
            platform: "p".into(),
            min_shell_version: 1,
            files: vec![FileEntry { path: "a".into(), size: 1, sha256: Sha256::digest(b"a").into(), executable: false }],
            key_id: String::new(),
        };
        let root = open_dir(&t.join("src")).unwrap();
        (t, manifest, root)
    }

    fn filled(tag: &str) -> (PathBuf, Manifest, PathBuf) {
        let (t, manifest, root) = one_file_source(tag);
        let partial = t.join(".dest.partial");
        DirBuilder::new().mode(0o700).create(&partial).unwrap();
        fill(&root, &manifest, &partial, b"{}", b"{}", &|_| ()).unwrap();
        (t, manifest, partial)
    }

    fn mode(p: &Path) -> u32 {
        fs::symlink_metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn the_top_folder_is_made_read_only_through_the_descriptor_opened_before_the_rename() {
        let (t, manifest, partial) = filled("swapped");
        let (dest, moved) = (t.join("dest"), t.join("moved"));
        place(&partial, &dest, &manifest, &|d: &Path| {
            fs::rename(d, &moved).unwrap();
            DirBuilder::new().mode(0o700).create(d).unwrap();
        })
        .unwrap();
        assert_eq!(mode(&moved), 0o555, "the folder that was filled stayed writable");
        assert_eq!(mode(&dest), 0o700, "the folder swapped in at the destination was changed");
        remove_content(&t).unwrap();
    }

    #[test]
    fn a_refused_copy_is_removed_only_while_the_destination_is_still_that_copy() {
        let (t, manifest, partial) = filled("not-ours");
        let (dest, moved) = (t.join("dest"), t.join("moved"));
        let result = place(&partial, &dest, &manifest, &|d: &Path| {
            fs::rename(d, &moved).unwrap();
            fs::create_dir(d).unwrap();
            fs::write(d.join("planted"), b"x").unwrap();
        });
        assert!(matches!(result, Err(Error::CopyMismatch(ref n)) if n == "planted"), "{result:?}");
        assert!(dest.join("planted").exists(), "a folder that is not the copy was removed");
        remove_content(&t).unwrap();
    }

    #[test]
    fn the_staging_folder_is_hidden_beside_the_destination_and_private_to_its_owner() {
        let t = temp("staging");
        let staging = make_partial_dir(&t.join("dest")).unwrap();
        assert_eq!(staging.parent(), Some(t.as_path()));
        assert!(staging.file_name().unwrap().to_string_lossy().starts_with(".dest.partial-"), "{}", staging.display());
        assert_eq!(mode(&staging), 0o700);
        remove_content(&t).unwrap();
    }

    #[test]
    fn a_copy_lost_before_its_read_back_is_worded_as_a_read_as_every_installed_shell_words_it() {
        let (t, manifest, root) = one_file_source("lost");
        let partial = t.join("partial");
        DirBuilder::new().mode(0o700).create(&partial).unwrap();
        let result = fill(&root, &manifest, &partial, b"{}", b"{}", &|p: &Path| fs::remove_file(p.join("a")).unwrap());
        assert!(matches!(result, Err(ref e) if e.reads_the_source()), "{result:?}");
        remove_content(&t).unwrap();
    }

    /// Nothing in the public API can change the copy between the write and the read-back, so the
    /// read-back is tested here, with the hook doing what another writer would.
    #[test]
    fn the_read_back_catches_a_copy_changed_after_it_was_written() {
        let t = temp("readback");
        fs::create_dir(t.join("src")).unwrap();
        fs::write(t.join("src/a"), b"abc").unwrap();
        let manifest = Manifest {
            app_version: "1.0.0".into(),
            platform: "p".into(),
            min_shell_version: 1,
            files: vec![FileEntry {
                path: "a".into(),
                size: 3,
                sha256: Sha256::digest(b"abc").into(),
                executable: false,
            }],
            key_id: String::new(),
        };
        let root = open_dir(&t.join("src")).unwrap();
        for change in [&b"abd"[..], b"ab", b"abcd"] {
            let partial = t.join("partial");
            DirBuilder::new().mode(0o700).create(&partial).unwrap();
            let result = fill(&root, &manifest, &partial, b"{}", b"{}", &|p: &Path| {
                fs::set_permissions(p.join("a"), Permissions::from_mode(0o644)).unwrap();
                fs::write(p.join("a"), change).unwrap();
            });
            assert!(
                matches!(result, Err(Error::CopyMismatch(ref p)) if p == "a"),
                "{change:?}: {result:?}"
            );
            remove_content(&partial).unwrap();
        }
        let ok = t.join("partial");
        DirBuilder::new().mode(0o700).create(&ok).unwrap();
        fill(&root, &manifest, &ok, b"{}", b"{}", &|_| ()).unwrap();
        remove_content(&t).unwrap();
    }

    /// The rename and the read-only top folder, for every shape of copy, with the destination
    /// beside the staging folder (as `verify_and_copy` places it) and in another folder. macOS
    /// refuses to rename a folder its owner cannot write (always on macOS 14, across parents on
    /// macOS 27), so a copy made read-only before the rename fails here.
    #[test]
    fn a_filled_copy_is_placed_and_then_made_read_only_in_any_parent() {
        let shapes: [&[(&str, &[u8])]; 3] = [
            &[],
            &[("a", b"a")],
            &[("a/b/c", b"c"), ("a/d", b""), ("e", b"e")],
        ];
        for (n, files) in shapes.iter().enumerate() {
            for other_parent in [false, true] {
                let t = temp(&format!("place-{n}-{other_parent}"));
                fs::create_dir(t.join("src")).unwrap();
                fs::create_dir(t.join("elsewhere")).unwrap();
                let mut entries = Vec::new();
                for (path, bytes) in files.iter() {
                    let p = t.join("src").join(path);
                    fs::create_dir_all(p.parent().unwrap()).unwrap();
                    fs::write(&p, bytes).unwrap();
                    entries.push(FileEntry {
                        path: path.to_string(),
                        size: bytes.len() as u64,
                        sha256: Sha256::digest(bytes).into(),
                        executable: false,
                    });
                }
                let manifest = Manifest {
                    app_version: "1.0.0".into(),
                    platform: "p".into(),
                    min_shell_version: 1,
                    files: entries,
                    key_id: String::new(),
                };
                let root = open_dir(&t.join("src")).unwrap();
                let partial = t.join(".dest.partial");
                DirBuilder::new().mode(0o700).create(&partial).unwrap();
                fill(&root, &manifest, &partial, b"{}", b"{}", &|_| ()).unwrap();
                let dest = if other_parent {
                    t.join("elsewhere/dest")
                } else {
                    t.join("dest")
                };
                let placed = place(&partial, &dest, &manifest, &|_| ());
                assert!(
                    placed.is_ok(),
                    "shape {n}, other parent {other_parent}: {placed:?}"
                );
                assert_eq!(
                    fs::metadata(&dest).unwrap().permissions().mode() & 0o777,
                    0o555
                );
                for (path, bytes) in files.iter() {
                    assert_eq!(&fs::read(dest.join(path)).unwrap(), bytes);
                }
                assert!(!partial.exists());
                remove_content(&t).unwrap();
            }
        }
    }

    /// The top folder is writable by its owner between the rename and the `fchmod`; anything
    /// added there in that moment is refused, and the copy is removed.
    #[test]
    fn something_added_to_the_top_folder_before_it_is_read_only_is_refused() {
        let t = temp("added");
        fs::create_dir(t.join("src")).unwrap();
        fs::write(t.join("src/a"), b"a").unwrap();
        let manifest = Manifest {
            app_version: "1.0.0".into(),
            platform: "p".into(),
            min_shell_version: 1,
            files: vec![FileEntry {
                path: "a".into(),
                size: 1,
                sha256: Sha256::digest(b"a").into(),
                executable: false,
            }],
            key_id: String::new(),
        };
        let root = open_dir(&t.join("src")).unwrap();
        let partial = t.join(".dest.partial");
        DirBuilder::new().mode(0o700).create(&partial).unwrap();
        fill(&root, &manifest, &partial, b"{}", b"{}", &|_| ()).unwrap();
        let result = place(&partial, &t.join("dest"), &manifest, &|d: &Path| {
            fs::write(d.join("dropped.mjs"), b"x").unwrap();
        });
        assert!(
            matches!(result, Err(Error::CopyMismatch(ref n)) if n == "dropped.mjs"),
            "{result:?}"
        );
        assert!(
            !t.join("dest").exists(),
            "the refused copy was left in place"
        );
        remove_content(&t).unwrap();
    }

    /// The exclusive rename on its own, without the existence check before it: a folder that
    /// appears at the destination after that check is not replaced.
    #[test]
    fn the_rename_refuses_a_destination_that_appeared_after_the_check() {
        let t = temp("rename");
        fs::create_dir(t.join("from")).unwrap();
        fs::write(t.join("from/x"), b"x").unwrap();
        fs::create_dir(t.join("to")).unwrap();
        assert!(matches!(
            rename_no_replace(&t.join("from"), &t.join("to")),
            Err(Error::DestinationExists(_))
        ));
        assert!(t.join("from/x").exists() && fs::read_dir(t.join("to")).unwrap().count() == 0);
        fs::remove_dir(t.join("to")).unwrap();
        rename_no_replace(&t.join("from"), &t.join("to")).unwrap();
        assert_eq!(fs::read(t.join("to/x")).unwrap(), b"x");
        remove_content(&t).unwrap();
    }
}
