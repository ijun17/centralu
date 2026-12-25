use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

pub const RELAUNCH_WITHOUT_KEEPER: bool = true;

pub const SHEDS_APPIMAGE_ENV: bool = false;

static STOP_PIPE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

fn die_by_term() {
    unsafe {
        libc::signal(libc::SIGTERM, libc::SIG_DFL);
        libc::raise(libc::SIGTERM);
    }
}

extern "C" fn on_term(_sig: libc::c_int, info: *mut libc::siginfo_t, _ctx: *mut libc::c_void) {
    leaving_errno_as_the_interrupted_code_had_it(|| {
        let (from, fd) = unsafe { ((*info).si_pid, STOP_PIPE.load(std::sync::atomic::Ordering::Relaxed)) };
        if super::is_system_stop(from) && fd >= 0 {
            unsafe { hand_over_to_the_stop_thread_since_a_handler_may_not_lock_or_allocate(fd) };
        } else {
            die_by_term()
        }
    })
}

fn leaving_errno_as_the_interrupted_code_had_it(handle: impl FnOnce()) {
    let errno = unsafe { *libc::__error() };
    handle();
    unsafe { *libc::__error() = errno };
}

unsafe fn hand_over_to_the_stop_thread_since_a_handler_may_not_lock_or_allocate(fd: libc::c_int) {
    unsafe { libc::write(fd, b"1".as_ptr().cast(), 1) };
}

unsafe fn never_block_the_handler_on_a_full_pipe(write: libc::c_int) {
    unsafe { libc::fcntl(write, libc::F_SETFL, libc::fcntl(write, libc::F_GETFL) | libc::O_NONBLOCK) };
}

pub fn on_system_stop(told: impl Fn() + Send + 'static) {
    let mut fds = [0 as libc::c_int; 2];
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return;
    }
    let (read, write) = (fds[0], fds[1]);
    for fd in [read, write] {
        let _ = super::set_cloexec(fd);
    }
    unsafe { never_block_the_handler_on_a_full_pipe(write) };
    STOP_PIPE.store(write, std::sync::atomic::Ordering::Relaxed);
    std::thread::spawn(move || {
        let mut byte = [0u8; 1];
        while unsafe { libc::read(read, byte.as_mut_ptr().cast(), 1) } < 0 {}
        told();
        die_by_term()
    });
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = on_term as *const () as usize;
        action.sa_flags = libc::SA_SIGINFO;
        libc::sigemptyset(&mut action.sa_mask);
        libc::sigaction(libc::SIGTERM, &action, std::ptr::null_mut());
    }
}

const LOCAL_PEERPID: libc::c_int = 0x002;
const SOL_LOCAL: libc::c_int = 0;

pub fn peer_pid(stream: &UnixStream) -> io::Result<u32> {
    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    let rc = unsafe { libc::getsockopt(stream.as_raw_fd(), SOL_LOCAL, LOCAL_PEERPID, &mut pid as *mut libc::pid_t as *mut libc::c_void, &mut len) };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    u32::try_from(pid).ok().filter(|&p| p > 0).ok_or_else(|| io::Error::other("the kernel named no peer process"))
}

pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
    if rc == 0 {
        Ok(uid as u32)
    } else {
        Err(io::Error::last_os_error())
    }
}

pub fn is_zombie(pid: u32) -> bool {
    let Ok(pid) = libc::c_int::try_from(pid) else { return false };
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let n = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 1, &mut info as *mut _ as *mut libc::c_void, size) };
    n == size && info.pbi_status == libc::SZOMB
}

pub fn exe_of_pid(pid: u32) -> io::Result<std::path::PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    const PROC_PIDPATHINFO_MAXSIZE: usize = 4 * 1024;
    let mut buf = vec![0u8; PROC_PIDPATHINFO_MAXSIZE];
    let pid = libc::c_int::try_from(pid).map_err(|_| io::Error::other("pid out of range"))?;
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if n <= 0 {
        return Err(io::Error::last_os_error());
    }
    buf.truncate(n as usize);
    Ok(std::path::PathBuf::from(std::ffi::OsStr::from_bytes(&buf)))
}

pub fn process_started(pid: u32) -> io::Result<u64> {
    let pid = libc::c_int::try_from(pid).map_err(|_| io::Error::other("pid out of range"))?;
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let n = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, &mut info as *mut _ as *mut libc::c_void, size) };
    if n != size {
        return Err(io::Error::last_os_error());
    }
    Ok(info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)
}

pub fn running_for() -> io::Result<std::time::Duration> {
    let started = std::time::Duration::from_micros(process_started(std::process::id())?);
    (std::time::UNIX_EPOCH + started).elapsed().map_err(io::Error::other)
}

pub fn code_signature_display(exe: &std::path::Path) -> Option<String> {
    let out = std::process::Command::new("/usr/bin/codesign").arg("--display").arg("--verbose=2").arg(exe).output().ok()?;
    Some(String::from_utf8_lossy(&out.stderr).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_process_has_run_since_its_start_and_not_since_1970() {
        let first = running_for().unwrap();
        assert!(first < std::time::Duration::from_secs(24 * 60 * 60), "{first:?}");
        assert!(running_for().unwrap() >= first);
    }
}
