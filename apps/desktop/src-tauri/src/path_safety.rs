//! Native path handoff checks for path-based OS side effects.

use std::fmt;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, PartialEq, Eq)]
pub enum NativePathError {
    NonAbsolute(PathBuf),
    ParentTraversal(PathBuf),
    Metadata { path: PathBuf, message: String },
    SymlinkComponent(PathBuf),
    TrailingSeparator(PathBuf),
}

impl fmt::Display for NativePathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonAbsolute(path) => write!(f, "path is not absolute: {}", path.display()),
            Self::ParentTraversal(path) => {
                write!(f, "path contains parent traversal: {}", path.display())
            }
            Self::Metadata { path, message } => {
                write!(
                    f,
                    "could not inspect path component {}: {message}",
                    path.display()
                )
            }
            Self::SymlinkComponent(path) => {
                write!(f, "path component is a symbolic link: {}", path.display())
            }
            Self::TrailingSeparator(path) => {
                write!(f, "path ends in a separator or `.`: {}", path.display())
            }
        }
    }
}

/// Whether the path as written ends in a separator, or in a `.` component.
fn ends_like_a_folder(path: &Path) -> bool {
    let text = path.as_os_str().to_string_lossy();
    // `is_separator` is this platform's own rule (`\\` too on Windows), so no OS is asked here
    if path.parent().is_some() && text.ends_with(std::path::is_separator) {
        return true;
    }
    let last = text.rsplit(std::path::is_separator).next().unwrap_or("");
    last == "."
}

pub fn assert_safe_native_path(path: &Path) -> Result<(), NativePathError> {
    check_native_path(path, false)
}

/// The same checks for a path whose **last** component may itself be a symbolic link: the trash
/// moves an entry, and a link is moved as the link, never what it points at (#838). The host
/// resolves the folder the entry sits in and hands over the entry itself (`resolveEntry`), so a
/// link anywhere before the last component is still refused here.
pub fn assert_safe_native_entry(path: &Path) -> Result<(), NativePathError> {
    check_native_path(path, true)
}

fn check_native_path(path: &Path, final_link_allowed: bool) -> Result<(), NativePathError> {
    if !path.is_absolute() {
        return Err(NativePathError::NonAbsolute(path.to_path_buf()));
    }
    // `components()` drops a trailing separator and a trailing `.`: `link/` and `link/.` would be checked as `link`
    // (whose final link the entry check allows) while the OS follows the link (#838). Refused as written.
    if ends_like_a_folder(path) {
        return Err(NativePathError::TrailingSeparator(path.to_path_buf()));
    }

    let last = path.components().count().saturating_sub(1);
    let mut current = PathBuf::new();
    for (index, component) in path.components().enumerate() {
        match component {
            Component::Prefix(prefix) => current.push(prefix.as_os_str()),
            Component::RootDir => current.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(NativePathError::ParentTraversal(path.to_path_buf()));
            }
            Component::Normal(name) => {
                current.push(name);
                let metadata = std::fs::symlink_metadata(&current).map_err(|error| {
                    NativePathError::Metadata {
                        path: current.clone(),
                        message: error.to_string(),
                    }
                })?;
                if metadata.file_type().is_symlink() && !(final_link_allowed && index == last) {
                    return Err(NativePathError::SymlinkComponent(current));
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{assert_safe_native_path, NativePathError};
    #[cfg(unix)]
    use super::assert_safe_native_entry;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempTree {
        root: PathBuf,
    }

    impl TempTree {
        fn new(name: &str) -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("test clock must be after unix epoch")
                .as_nanos();
            let raw_root = std::env::temp_dir().join(format!(
                "centralu-path-safety-{name}-{}-{nonce}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&raw_root).expect("test temp root should be created");
            let root = raw_root
                .canonicalize()
                .expect("test temp root should canonicalize away system symlink prefixes");
            Self { root }
        }

        fn path(&self) -> &Path {
            &self.root
        }
    }

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn rejects_nonabsolute_path_when_native_handoff_is_validated() {
        // Given: a relative path supplied to a native side-effect command.
        let path = Path::new("relative/file.txt");

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(path);

        // Then: the command boundary rejects it before any OS side effect.
        assert!(matches!(result, Err(NativePathError::NonAbsolute(_))));
    }

    #[test]
    fn rejects_parent_traversal_when_absolute_path_is_validated() {
        // Given: an absolute path string that still contains a parent traversal component.
        let temp = TempTree::new("parent-traversal");
        // Built as a string, not with `join`: on Windows `canonicalize` returns a verbatim path
        // (`\\?\C:\…`), and pushing `..` onto a verbatim path pops the last component instead,
        // so `join("..")` would produce no traversal at all and the check below would see only a
        // missing file (#14).
        let sep = std::path::MAIN_SEPARATOR;
        let path = PathBuf::from(format!("{}{sep}..{sep}outside.txt", temp.path().display()));

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(&path);

        // Then: the command boundary rejects the traversal syntax.
        assert!(matches!(result, Err(NativePathError::ParentTraversal(_))));
    }

    #[test]
    fn accepts_ordinary_file_when_canonical_absolute_path_is_validated() {
        // Given: an ordinary file addressed by an absolute canonical path.
        let temp = TempTree::new("ordinary-file");
        let path = temp.path().join("file.txt");
        fs::write(&path, b"ok").expect("test file should be written");
        let canonical = path.canonicalize().expect("test file should canonicalize");

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(&canonical);

        // Then: the command boundary accepts it.
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn accepts_ordinary_directory_when_canonical_absolute_path_is_validated() {
        // Given: an ordinary directory addressed by an absolute canonical path.
        let temp = TempTree::new("ordinary-directory");
        let path = temp.path().join("dir");
        fs::create_dir(&path).expect("test directory should be created");
        let canonical = path
            .canonicalize()
            .expect("test directory should canonicalize");

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(&canonical);

        // Then: the command boundary accepts it.
        assert_eq!(result, Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_final_symlink_when_native_handoff_is_validated() {
        // Given: an absolute path whose final component is a symlink.
        let temp = TempTree::new("final-symlink");
        let target = temp.path().join("target.txt");
        let link = temp.path().join("link.txt");
        fs::write(&target, b"target").expect("test target should be written");
        std::os::unix::fs::symlink(&target, &link).expect("test symlink should be created");

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(&link);

        // Then: the command boundary rejects the symlink before any OS side effect.
        assert!(matches!(result, Err(NativePathError::SymlinkComponent(path)) if path == link));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_intermediate_symlink_when_native_handoff_is_validated() {
        // Given: an absolute path whose intermediate directory component is a symlink.
        let temp = TempTree::new("intermediate-symlink");
        let outside = temp.path().join("outside");
        let pivot = temp.path().join("pivot");
        fs::create_dir(&outside).expect("test outside directory should be created");
        fs::write(outside.join("file.txt"), b"outside")
            .expect("test outside file should be written");
        std::os::unix::fs::symlink(&outside, &pivot).expect("test symlink should be created");
        let path = pivot.join("file.txt");

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(&path);

        // Then: the command boundary rejects the symlinked intermediate component.
        assert!(matches!(result, Err(NativePathError::SymlinkComponent(path)) if path == pivot));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_dangling_final_symlink_when_native_handoff_is_validated() {
        // Given: an absolute path whose final component is a dangling symlink.
        let temp = TempTree::new("dangling-final-symlink");
        let missing = temp.path().join("missing.txt");
        let link = temp.path().join("dangling.txt");
        std::os::unix::fs::symlink(&missing, &link)
            .expect("test dangling symlink should be created");

        // When: the native handoff validator runs.
        let result = assert_safe_native_path(&link);

        // Then: the command boundary rejects the symlink, not the missing target.
        assert!(matches!(result, Err(NativePathError::SymlinkComponent(path)) if path == link));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_directory_swapped_to_symlink_after_earlier_validation() {
        // Given: an ordinary path that passed an earlier validation.
        let temp = TempTree::new("swapped-intermediate");
        let outside = temp.path().join("outside");
        let pivot = temp.path().join("pivot");
        fs::create_dir(&outside).expect("test outside directory should be created");
        fs::create_dir(&pivot).expect("test pivot directory should be created");
        let path = pivot.join("file.txt");
        fs::write(&path, b"inside").expect("test inside file should be written");
        assert_eq!(assert_safe_native_path(&path), Ok(()));

        // When: the directory is replaced by a symlink during the async web/RPC delay.
        fs::remove_file(&path).expect("test inside file should be removed");
        fs::remove_dir(&pivot).expect("test pivot directory should be removed");
        std::os::unix::fs::symlink(&outside, &pivot).expect("test symlink swap should be created");
        let result = assert_safe_native_path(&path);

        // Then: the just-before-use native validator rejects the swapped component.
        assert!(
            matches!(result, Err(NativePathError::SymlinkComponent(component)) if component == pivot)
        );
    }

    #[cfg(unix)]
    #[test]
    fn trash_entry_accepts_a_final_symlink_but_not_an_intermediate_one() {
        // Given: a link as the last component (what the trash moves, #838), and one in the middle.
        let temp = TempTree::new("entry-symlink");
        let dir = temp.path().join("dir");
        fs::create_dir(&dir).expect("test directory should be created");
        let link = temp.path().join("old-build");
        std::os::unix::fs::symlink(temp.path(), &link).expect("test symlink should be created");
        let pivot = temp.path().join("pivot");
        std::os::unix::fs::symlink(&dir, &pivot).expect("test symlink should be created");
        fs::write(dir.join("file.txt"), b"x").expect("test file should be written");

        // Then: the entry check takes the final link as the entry, still refuses a middle one,
        // traversal and a relative path; the ordinary check still refuses the final link.
        assert_eq!(assert_safe_native_entry(&link), Ok(()));
        assert!(matches!(assert_safe_native_entry(&pivot.join("file.txt")), Err(NativePathError::SymlinkComponent(p)) if p == pivot));
        assert!(matches!(assert_safe_native_entry(Path::new("relative")), Err(NativePathError::NonAbsolute(_))));
        let sep = std::path::MAIN_SEPARATOR;
        let up = PathBuf::from(format!("{}{sep}..{sep}x", temp.path().display()));
        assert!(matches!(assert_safe_native_entry(&up), Err(NativePathError::ParentTraversal(_))));
        assert!(matches!(assert_safe_native_path(&link), Err(NativePathError::SymlinkComponent(_))));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_trailing_separator_or_dot_that_components_would_drop() {
        // Given: a link to a folder, written with a trailing `/` or `/.`, which the OS follows
        let temp = TempTree::new("trailing");
        let dir = temp.path().join("dir");
        fs::create_dir(&dir).expect("test directory should be created");
        let link = temp.path().join("link");
        std::os::unix::fs::symlink(&dir, &link).expect("test symlink should be created");
        let slash = PathBuf::from(format!("{}/", link.display()));
        let dot = PathBuf::from(format!("{}/.", link.display()));

        // Then: both checks refuse them as written; the plain link is still the entry it was
        for p in [&slash, &dot] {
            assert!(matches!(assert_safe_native_entry(p), Err(NativePathError::TrailingSeparator(_))));
            assert!(matches!(assert_safe_native_path(p), Err(NativePathError::TrailingSeparator(_))));
        }
        assert_eq!(assert_safe_native_entry(&link), Ok(()));
        assert_eq!(assert_safe_native_path(&dir), Ok(()));
    }

    #[cfg(windows)]
    #[test]
    fn a_trailing_backslash_or_dot_that_components_would_drop_is_refused_on_windows() {
        let temp = TempTree::new("trailing-backslash");
        let dir = temp.path().join("dir");
        fs::create_dir(&dir).expect("test directory should be created");
        let slash = PathBuf::from(format!("{}\\", dir.display()));
        let dot = PathBuf::from(format!("{}\\.", dir.display()));
        for p in [&slash, &dot] {
            assert!(matches!(super::assert_safe_native_entry(p), Err(NativePathError::TrailingSeparator(_))), "{}", p.display());
            assert!(matches!(assert_safe_native_path(p), Err(NativePathError::TrailingSeparator(_))), "{}", p.display());
        }
        assert_eq!(super::assert_safe_native_entry(&dir), Ok(()));
    }
}
