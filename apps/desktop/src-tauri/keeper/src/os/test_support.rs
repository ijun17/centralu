use std::fs;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

#[cfg(unix)]
use content_verify::remove_content as remove;
#[cfg(not(unix))]
use std::fs::remove_dir_all as remove;

const SHORT_ENOUGH_FOR_A_UNIX_SOCKET_PATH_ON_MACOS: &str = "/tmp";

pub struct TempDir(PathBuf);

impl Deref for TempDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<Path> for TempDir {
    fn as_ref(&self) -> &Path {
        self
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = remove(self);
    }
}

pub fn temp_dir(tag: &str) -> TempDir {
    static N: AtomicUsize = AtomicUsize::new(0);
    let root = if cfg!(unix) { SHORT_ENOUGH_FOR_A_UNIX_SOCKET_PATH_ON_MACOS.into() } else { std::env::temp_dir() };
    let dir = TempDir(root.join(format!("cc-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst))));
    let _ = remove(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}
