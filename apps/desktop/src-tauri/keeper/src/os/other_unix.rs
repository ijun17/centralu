use std::io;
use std::os::unix::net::UnixStream;

pub const RELAUNCH_WITHOUT_KEEPER: bool = false;

pub const SHEDS_APPIMAGE_ENV: bool = false;

pub fn on_system_stop(_told: impl Fn() + Send + 'static) {}

pub fn is_zombie(_pid: u32) -> bool {
    false
}

pub fn peer_pid(_stream: &UnixStream) -> io::Result<u32> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "peer credentials are not implemented here"))
}

pub fn peer_uid(_stream: &UnixStream) -> io::Result<u32> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "peer credentials are not implemented here"))
}

pub fn exe_of_pid(_pid: u32) -> io::Result<std::path::PathBuf> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "a process's executable is not read here"))
}

pub fn process_started(_pid: u32) -> io::Result<u64> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "a process's start is not read here"))
}

pub fn code_signature_display(_exe: &std::path::Path) -> Option<String> {
    None
}
