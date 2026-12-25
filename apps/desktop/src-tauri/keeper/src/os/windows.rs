use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub fn stop_earlier_keeper(_dev: bool) -> Option<String> {
    None
}

pub fn log_window(_data: &std::path::Path, msg: &str) {
    eprintln!("[window] {msg}");
}

pub fn serve_launcher() -> Option<PathBuf> {
    let data = crate::data_folder::data_dir_with(false);
    [data.join("remote").join("bin").join("centralu.cmd"), data.join("bin").join("centralu.cmd")].into_iter().find(|p| p.is_file())
}

pub fn home() -> Option<std::ffi::OsString> {
    std::env::var_os("USERPROFILE").filter(|h| !h.is_empty())
}

pub fn shell_shortens(name: &std::ffi::OsStr) -> bool {
    name.to_string_lossy().ends_with(['.', ' '])
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
    fn GetExitCodeProcess(process: *mut std::ffi::c_void, code: *mut u32) -> i32;
    fn GetProcessTimes(process: *mut std::ffi::c_void, created: *mut u64, exited: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
    fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    fn GetFileInformationByHandle(file: *mut std::ffi::c_void, information: *mut [u32; 13]) -> i32;
}

const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

pub fn pid_alive(pid: u32) -> bool {
    const STILL_ACTIVE: u32 = 259;
    if pid == 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return refused_as_another_users_process_that_exists();
        }
        let mut code = 0u32;
        let read = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        read != 0 && code == STILL_ACTIVE
    }
}

fn refused_as_another_users_process_that_exists() -> bool {
    const ERROR_ACCESS_DENIED: i32 = 5;
    std::io::Error::last_os_error().raw_os_error() == Some(ERROR_ACCESS_DENIED)
}

pub fn process_created_ms(pid: u32) -> Option<u64> {
    const UNIX_EPOCH_AS_FILETIME: u64 = 116_444_736_000_000_000;
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let (mut created, mut exited, mut kernel, mut user) = (0u64, 0u64, 0u64, 0u64);
        let read = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user);
        CloseHandle(handle);
        (read != 0 && created >= UNIX_EPOCH_AS_FILETIME).then(|| (created - UNIX_EPOCH_AS_FILETIME) / 10_000)
    }
}

pub fn create_private(path: &Path) -> io::Result<File> {
    File::options().create_new(true).write(true).open(path)
}

pub fn inode_of(path: &Path) -> io::Result<u64> {
    use std::os::windows::io::AsRawHandle;
    const FILE_INDEX_HIGH: usize = 11;
    const FILE_INDEX_LOW: usize = 12;
    let file = File::open(path)?;
    let mut information = [0u32; 13];
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(u64::from(information[FILE_INDEX_HIGH]) << 32 | u64::from(information[FILE_INDEX_LOW]))
}

pub fn process_start_text(_pid: u32) -> Option<String> {
    None
}

pub const RELAUNCH_WITHOUT_KEEPER: bool = false;

pub const SHEDS_APPIMAGE_ENV: bool = false;

pub const STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(crate::host_proc::HOST_SHUTDOWN_BOUND.as_secs() + 2);

pub const GROUP_KILL_GRACE: std::time::Duration = std::time::Duration::ZERO;

pub const CLOSE_STDIN_TO_STOP: bool = true;

pub fn group_signal_after_exit_is_safe(_pid: u32) -> bool {
    false
}

pub fn own_group(_cmd: &mut Command) {}


pub const RUNS_SH_SCRIPTS: bool = false;

pub fn probe_login_shell() -> super::ShellAnswer {
    super::ShellAnswer::default()
}

pub fn kill_pid(_pid: u32) {}

pub fn kill_group(pid: u32) {
    let _ = taskkill_tree(pid).status();
}

pub fn kill_group_now(pid: u32) {
    kill_group(pid);
}

pub fn group_left(_pgid: u32) -> bool {
    false
}

fn taskkill_tree(pid: u32) -> Command {
    let mut cmd = Command::new(windows_system_tool("taskkill.exe"));
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    hide_console(&mut cmd);
    cmd
}

fn windows_system_tool(name: &str) -> std::path::PathBuf {
    system_tool_under(std::env::var_os("SystemRoot").as_deref(), name)
}

fn system_tool_under(root: Option<&std::ffi::OsStr>, name: &str) -> std::path::PathBuf {
    let drive_absolute = |r: &std::ffi::OsStr| {
        let b = r.to_string_lossy().into_owned().into_bytes();
        b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
    };
    let root = match root {
        Some(r) if drive_absolute(r) => r,
        _ => std::ffi::OsStr::new("C:\\Windows"),
    };
    std::path::PathBuf::from(root).join("System32").join(name)
}

pub fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tree_is_ended_by_the_system32_taskkill() {
        let cmd = taskkill_tree(4242);
        let program = std::path::Path::new(cmd.get_program());
        assert!(program.is_absolute(), "{}", program.display());
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        assert_eq!(program, std::path::Path::new(&root).join("System32").join("taskkill.exe"));
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert_eq!(args, ["/PID", "4242", "/T", "/F"]);
    }

    #[test]
    fn an_ended_process_whose_handle_is_still_held_is_not_alive() {
        let mut child = Command::new(windows_system_tool("cmd.exe")).args(["/c", "exit 0"]).spawn().unwrap();
        child.wait().unwrap();
        assert!(!pid_alive(child.id()), "the process object our handle keeps counted as a running process");
    }

    #[test]
    fn a_process_creation_is_read_in_unix_epoch_milliseconds_as_the_launcher_reads_it() {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
        let created = process_created_ms(std::process::id()).expect("this process's creation");
        assert!(created <= now && now - created < 24 * 60 * 60 * 1000, "created {created}, now {now}");
    }

    #[test]
    fn a_system_root_that_is_not_a_whole_path_is_not_used() {
        use std::ffi::OsStr;
        let default = std::path::Path::new("C:\\Windows\\System32\\taskkill.exe");
        for bad in ["", "Windows", "C:Windows", "\\\\server\\share", "\\Windows"] {
            assert_eq!(system_tool_under(Some(OsStr::new(bad)), "taskkill.exe"), default, "{bad:?}");
        }
        assert_eq!(system_tool_under(None, "taskkill.exe"), default);
        assert_eq!(system_tool_under(Some(OsStr::new("D:\\WinNT")), "taskkill.exe"), std::path::Path::new("D:\\WinNT\\System32\\taskkill.exe"));
    }
}
