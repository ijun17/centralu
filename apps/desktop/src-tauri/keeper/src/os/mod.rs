#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::running_for;
#[cfg(target_os = "macos")]
use macos as this_unix;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as this_unix;

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
mod other_unix;
#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
use other_unix as this_unix;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;

#[cfg(not(target_os = "macos"))]
pub fn running_for() -> std::io::Result<std::time::Duration> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "how long this process has run is not read here"))
}

pub fn is_system_stop(sender: i32) -> bool {
    sender == 1
}

pub fn parse_probe_output(out: &str) -> Option<String> {
    out.lines()
        .find_map(|l| l.trim().strip_prefix("__CC_NODE__:"))
        .map(str::trim)
        .filter(|p| !p.is_empty() && std::path::Path::new(p).exists())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_launchd_stops_for_the_system() {
        assert!(is_system_stop(1));
        for sender in [0, 2, 4242, std::process::id() as i32, -1] {
            assert!(!is_system_stop(sender), "{sender}");
        }
    }
}
