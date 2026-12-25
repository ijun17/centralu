use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{fs, io};

pub fn data_dir() -> PathBuf {
    data_dir_with(std::env::var("CC_DEV").as_deref() == Ok("1"))
}

pub fn data_dir_with(dev: bool) -> PathBuf {
    if let Ok(d) = std::env::var("CC_DATA_DIR") {
        if !d.trim().is_empty() {
            return PathBuf::from(d);
        }
    }
    let home = crate::os::home().unwrap_or_default();
    PathBuf::from(home).join(if dev { DATA_FOLDER_DEV } else { DATA_FOLDER })
}

pub(crate) const DATA_FOLDER: &str = ".centralu";
pub(crate) const DATA_FOLDER_DEV: &str = ".centralu-dev";
pub const LEGACY_DATA_FOLDER: &str = ".control-center";
pub const LEGACY_DATA_FOLDER_DEV: &str = ".control-center-dev";

pub(crate) static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let n = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{n}", std::process::id()));
    let written = (|| {
        use std::io::Write;
        let mut f = match crate::os::create_private(&tmp) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                fs::remove_file(&tmp)?;
                crate::os::create_private(&tmp)?
            }
            opened => opened?,
        };
        f.write_all(bytes)?;
        f.write_all(b"\n")?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_folder_names_are_the_ones_the_host_picks_for_itself() {
        let brand = include_str!("../../../../../packages/protocol/src/brand.ts");
        assert!(brand.contains(&format!("export const DATA_DIR = '{DATA_FOLDER}'")), "{DATA_FOLDER}");
        assert!(brand.contains(&format!("export const DATA_DIR_DEV = '{DATA_FOLDER_DEV}'")), "{DATA_FOLDER_DEV}");
    }

    #[test]
    fn the_legacy_folder_names_are_the_ones_the_host_moves_from() {
        let brand = include_str!("../../../../../packages/protocol/src/brand.ts");
        let legacy = format!("export const DATA_DIR_LEGACY = {{ prod: '{LEGACY_DATA_FOLDER}', dev: '{LEGACY_DATA_FOLDER_DEV}' }}");
        assert!(brand.contains(&legacy), "{legacy}");
    }
}
