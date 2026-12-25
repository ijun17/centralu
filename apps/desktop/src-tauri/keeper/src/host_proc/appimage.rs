use std::process::Command;

const RUNTIME_VARS: [&str; 4] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

pub fn inherited_env() -> Vec<(String, String)> {
    std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect()
}

pub fn without_appimage_env(cmd: &mut Command, inherited: &[(String, String)]) {
    if !crate::os::SHEDS_APPIMAGE_ENV {
        return;
    }
    let set_by_the_caller: Vec<std::ffi::OsString> = cmd.get_envs().map(|(k, _)| k.to_owned()).collect();
    for (k, v) in env_changes(inherited) {
        if set_by_the_caller.iter().any(|s| *s == *k) {
            continue;
        }
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
}

fn env_changes(vars: &[(String, String)]) -> Vec<(String, Option<String>)> {
    let get = |name: &str| vars.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str());
    let (Some(appdir), Some(_)) = (get("APPDIR"), get("APPIMAGE")) else { return Vec::new() };
    let mount = appdir.trim_end_matches('/');
    if mount.is_empty() {
        return Vec::new();
    }
    let inside = |entry: &str| entry == mount || entry.strip_prefix(mount).is_some_and(|rest| rest.starts_with('/'));
    let mut out = Vec::new();
    for (k, v) in vars {
        if RUNTIME_VARS.contains(&k.as_str()) {
            out.push((k.clone(), None));
        } else if v.split(':').any(inside) {
            let kept = v.split(':').filter(|e| !inside(e)).collect::<Vec<_>>().join(":");
            out.push((k.clone(), Some(kept).filter(|k| !k.is_empty())));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const MOUNT: &str = "/tmp/.mount_CentraXYZ";

    fn vars(list: &[(&str, String)]) -> Vec<(String, String)> {
        list.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
    }

    fn inside_an_appimage() -> Vec<(String, String)> {
        let m = MOUNT;
        vars(&[
            ("APPDIR", format!("{m}/")),
            ("APPIMAGE", "/home/me/Apps/Centralu.AppImage".into()),
            ("ARGV0", "Centralu.AppImage".into()),
            ("OWD", "/home/me".into()),
            ("XDG_DATA_DIRS", format!("{m}/usr/share:/usr/local/share:/usr/share")),
            ("GDK_PIXBUF_MODULE_FILE", format!("{m}/usr/lib/gdk-pixbuf-2.0/loaders.cache")),
            ("GTK_PATH", format!("{m}/usr/lib/gtk-3.0")),
            ("PATH", format!("{m}/usr/bin:/usr/bin:/bin")),
            ("HOME", "/home/me".into()),
            ("NOT_IT", format!("{m}x/usr/share")),
        ])
    }

    #[test]
    fn nothing_that_points_into_the_mount_is_left() {
        let got = env_changes(&inside_an_appimage());
        let get = |k: &str| got.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        for k in ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GDK_PIXBUF_MODULE_FILE", "GTK_PATH"] {
            assert_eq!(get(k), Some(None), "{k} goes");
        }
        assert_eq!(get("XDG_DATA_DIRS"), Some(Some("/usr/local/share:/usr/share".into())));
        assert_eq!(get("PATH"), Some(Some("/usr/bin:/bin".into())));
        assert_eq!(get("HOME"), None, "the person's own variables are left alone");
        assert_eq!(get("NOT_IT"), None, "a folder that only starts with the mount's name is not in it");
    }

    #[test]
    fn outside_an_appimage_nothing_changes() {
        assert!(env_changes(&vars(&[("PATH", "/usr/bin".into()), ("OWD", "/home/me".into())])).is_empty());
        assert!(env_changes(&vars(&[("APPDIR", "/".into()), ("APPIMAGE", "/a.AppImage".into()), ("PATH", "/usr/bin".into())])).is_empty());
        assert!(env_changes(&vars(&[("APPDIR", "/usr".into()), ("PATH", "/usr/bin:/bin".into())])).is_empty(), "an APPDIR the person set is not an AppImage");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_host_started_from_an_appimage_gets_none_of_its_environment_but_what_the_launch_sets() {
        use crate::host_proc::{host_command, HostLaunch};
        use std::ffi::OsStr;
        let launch = HostLaunch { program: "/bin/true".into(), args: vec![], env: vec![("PATH".into(), "/opt/node/bin".into()), ("CC_STARTED_BY".into(), "app".into())], token: None, node: None };
        let cmd = host_command(&launch, &inside_an_appimage());
        let set: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        let get = |k: &str| set.iter().rev().find(|(n, _)| *n == OsStr::new(k)).map(|(_, v)| v.and_then(OsStr::to_str));
        for k in ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GDK_PIXBUF_MODULE_FILE", "GTK_PATH"] {
            assert_eq!(get(k), Some(None), "{k} reaches the host");
        }
        assert_eq!(get("XDG_DATA_DIRS"), Some(Some("/usr/local/share:/usr/share")));
        assert_eq!(get("PATH"), Some(Some("/opt/node/bin")), "the launch's own value wins");
        assert_eq!(get("CC_STARTED_BY"), Some(Some("app")));
        assert_eq!(get("HOME"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_value_the_caller_set_before_the_scrub_is_kept() {
        use std::ffi::OsStr;
        let mut cmd = Command::new("/bin/true");
        cmd.env("XDG_DATA_DIRS", "/opt/mine/share").env_remove("PATH");
        without_appimage_env(&mut cmd, &inside_an_appimage());
        let set: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        let get = |k: &str| set.iter().find(|(n, _)| *n == OsStr::new(k)).map(|(_, v)| v.and_then(OsStr::to_str));
        assert_eq!(get("XDG_DATA_DIRS"), Some(Some("/opt/mine/share")));
        assert_eq!(get("PATH"), Some(None));
        assert_eq!(get("APPDIR"), Some(None));
    }
}
