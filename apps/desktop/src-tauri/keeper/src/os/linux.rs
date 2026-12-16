use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

pub const RELAUNCH_WITHOUT_KEEPER: bool = false;

pub const SHEDS_APPIMAGE_ENV: bool = true;

pub fn on_system_stop(_told: impl Fn() + Send + 'static) {}

pub fn peer_pid(stream: &UnixStream) -> io::Result<u32> {
    let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut libc::ucred as *mut libc::c_void,
            &mut len,
        )
    };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    u32::try_from(cred.pid).ok().filter(|&p| p > 0).ok_or_else(|| io::Error::other("the kernel named no peer process"))
}

pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut libc::ucred as *mut libc::c_void,
            &mut len,
        )
    };
    if rc == 0 {
        Ok(cred.uid)
    } else {
        Err(io::Error::last_os_error())
    }
}

pub fn is_zombie(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| ended_or_being_reaped(&stat))
}

fn ended_or_being_reaped(stat: &str) -> bool {
    matches!(proc_state(stat), Some('Z' | 'X' | 'x'))
}

fn proc_state(stat: &str) -> Option<char> {
    stat.rsplit_once(')')?.1.trim_start().chars().next()
}

pub fn exe_of_pid(pid: u32) -> io::Result<std::path::PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe"))
}

pub fn process_started(pid: u32) -> io::Result<u64> {
    start_ticks(&std::fs::read_to_string(format!("/proc/{pid}/stat"))?)
}

fn start_ticks(stat: &str) -> io::Result<u64> {
    let after = stat.rsplit_once(')').map(|(_, rest)| rest).ok_or_else(|| io::Error::other("no command name in stat"))?;
    after.split_whitespace().nth(19).and_then(|s| s.parse().ok()).ok_or_else(|| io::Error::other("no start time in stat"))
}

pub fn code_signature_display(_exe: &std::path::Path) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stat_line(state: char) -> String {
        format!("4242 (a b) (c)) {state} 1 4242 4242 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 98765 0 0")
    }

    #[test]
    fn a_process_in_state_x_being_reaped_counts_as_ended_as_a_zombie_does() {
        for state in ['Z', 'X', 'x'] {
            assert!(ended_or_being_reaped(&stat_line(state)), "{state}");
        }
        for state in ['R', 'S', 'D', 'T'] {
            assert!(!ended_or_being_reaped(&stat_line(state)), "{state}");
        }
    }

    #[test]
    fn a_command_name_holding_spaces_and_parentheses_shifts_no_field_of_stat() {
        assert_eq!(proc_state(&stat_line('S')), Some('S'));
        assert_eq!(start_ticks(&stat_line('S')).unwrap(), 98765);
    }
}
