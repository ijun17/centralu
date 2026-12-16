use std::path::{Path, PathBuf};

pub fn code_candidates(path_var: Option<&str>, home: &str) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = path_var
        .map(|p| {
            std::env::split_paths(p)
                .filter(|dir| dir.is_absolute())
                .flat_map(|dir| CODE_NAMES.iter().map(move |name| dir.join(name)))
                .collect()
        })
        .unwrap_or_default();

    #[cfg(target_os = "macos")]
    {
        const BUNDLED: &str = "Visual Studio Code.app/Contents/Resources/app/bin/code";
        out.push(PathBuf::from("/usr/local/bin/code"));
        out.push(PathBuf::from("/opt/homebrew/bin/code"));
        out.push(Path::new("/Applications").join(BUNDLED));
        if !home.is_empty() {
            out.push(Path::new(home).join("Applications").join(BUNDLED));
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = home;
        out.push(PathBuf::from("/usr/bin/code"));
        out.push(PathBuf::from("/usr/local/bin/code"));
        out.push(PathBuf::from("/snap/bin/code"));
    }
    #[cfg(windows)]
    {
        let _ = home;
        for (var, sub) in [("LOCALAPPDATA", "Programs\\Microsoft VS Code"), ("ProgramFiles", "Microsoft VS Code")] {
            if let Some(base) = std::env::var_os(var) {
                out.push(PathBuf::from(base).join(sub).join("bin").join("code.cmd"));
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    let _ = home;

    out
}

#[cfg(windows)]
const CODE_NAMES: &[&str] = &["code.cmd"];
#[cfg(not(windows))]
const CODE_NAMES: &[&str] = &["code"];

pub fn pick_code(
    candidates: &[PathBuf],
    exists: impl Fn(&Path) -> bool,
) -> Result<PathBuf, String> {
    if let Some(found) = candidates.iter().find(|p| exists(p)) {
        return Ok(found.clone());
    }
    let looked: Vec<String> = candidates.iter().map(|p| p.display().to_string()).collect();
    Err(format!(
        "VS Code's `code` command was not found (looked in: {}). \
         In VS Code, run \"Shell Command: Install 'code' command in PATH\".",
        looked.join(", ")
    ))
}

pub fn find_code() -> Result<PathBuf, String> {
    let path_var = std::env::var("PATH").ok();
    let home = std::env::var("HOME").unwrap_or_default();
    pick_code(&code_candidates(path_var.as_deref(), &home), |p| {
        p.is_file()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    const GUI_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

    #[cfg(unix)]
    #[test]
    fn path_comes_first_when_it_has_code() {
        let found = pick_code(
            &code_candidates(Some("/somewhere/bin:/usr/bin"), "/Users/me"),
            |p| p == Path::new("/somewhere/bin/code") || p == Path::new("/opt/homebrew/bin/code"),
        );
        assert_eq!(found, Ok(PathBuf::from("/somewhere/bin/code")));
    }

    #[cfg(unix)]
    #[test]
    fn a_relative_path_entry_is_skipped() {
        let found = pick_code(&code_candidates(Some("bin:/somewhere/bin"), "/Users/me"), |p| {
            p == Path::new("bin/code") || p == Path::new("/somewhere/bin/code")
        });
        assert_eq!(found, Ok(PathBuf::from("/somewhere/bin/code")));
    }

    #[cfg(windows)]
    #[test]
    fn windows_finds_the_batch_file_on_path_never_the_sh_script_beside_it() {
        let dir = "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\bin";
        let found = pick_code(&code_candidates(Some(dir), ""), |p| p.starts_with(dir));
        assert_eq!(found, Ok(Path::new(dir).join("code.cmd")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn gui_path_still_finds_homebrew_code() {
        let found = pick_code(&code_candidates(Some(GUI_PATH), "/Users/me"), |p| {
            p == Path::new("/opt/homebrew/bin/code")
        });
        assert_eq!(found, Ok(PathBuf::from("/opt/homebrew/bin/code")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn gui_path_finds_the_bundled_code_without_any_link() {
        let bundled =
            "/Users/me/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
        let found = pick_code(&code_candidates(Some(GUI_PATH), "/Users/me"), |p| {
            p == Path::new(bundled)
        });
        assert_eq!(found, Ok(PathBuf::from(bundled)));
    }

    #[cfg(unix)]
    #[test]
    fn not_found_says_where_it_looked() {
        let err = pick_code(&code_candidates(Some(GUI_PATH), "/Users/me"), |_| false).unwrap_err();
        assert!(err.contains("/usr/bin/code"), "{err}");
        #[cfg(target_os = "macos")]
        assert!(err.contains("/opt/homebrew/bin/code"), "{err}");
        assert!(err.contains("Install 'code' command in PATH"), "{err}");
    }
}
