use std::path::PathBuf;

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
