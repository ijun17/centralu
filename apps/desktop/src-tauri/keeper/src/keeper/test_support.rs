use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

const SHORT_ENOUGH_FOR_A_UNIX_SOCKET_PATH_ON_MACOS: &str = "/tmp";

pub fn temp_path(tag: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let root = SHORT_ENOUGH_FOR_A_UNIX_SOCKET_PATH_ON_MACOS;
    let d = PathBuf::from(format!("{root}/cc-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

pub struct TempDir(pub PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn temp_dir(tag: &str) -> TempDir {
    TempDir(temp_path(tag))
}
