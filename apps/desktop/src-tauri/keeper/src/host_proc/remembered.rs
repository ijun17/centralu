use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use super::node::{below_floor, min_node, version_parts};
use crate::{data_folder, os};

#[derive(Debug, Clone, PartialEq)]
pub struct RememberedNode(PathBuf);

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Record {
    path: PathBuf,
    version: String,
    size: u64,
    modified: u64,
    inode: u64,
}

impl Record {
    fn of(path: &Path, version: &str) -> Option<Record> {
        if !path.is_absolute() || version_parts(version).is_empty() || below_floor(version, min_node().ok()?) {
            return None;
        }
        let path = path.canonicalize().ok()?;
        let file = path.metadata().ok().filter(|m| m.is_file())?;
        let modified = file.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        Some(Record { version: version.to_string(), size: file.len(), modified: u64::try_from(modified.as_nanos()).ok()?, inode: os::inode_of(&path).ok()?, path })
    }
}

impl RememberedNode {
    pub fn in_folder(data: &Path) -> Self {
        Self(data.join("node.json"))
    }

    pub(super) fn still_the_same_file(&self) -> Option<PathBuf> {
        let record = self.read()?;
        (Record::of(&record.path, &record.version)? == record).then_some(record.path)
    }

    pub(super) fn told(&self, node: &serde_json::Value) {
        let text = |key: &str| node.get(key).and_then(|v| v.as_str());
        let record = text("path").zip(text("version")).and_then(|(path, version)| Record::of(Path::new(path), version));
        let Some(record) = record else { return self.forget() };
        if self.read().as_ref() == Some(&record) {
            return;
        }
        let written = serde_json::to_vec(&record).map_err(std::io::Error::from).and_then(|bytes| data_folder::write_private(&self.0, &bytes));
        if let Err(e) = written {
            eprintln!("[agent-host] could not remember its Node in {}: {e}", self.0.display());
        }
    }

    pub(super) fn forget(&self) {
        let _ = std::fs::remove_file(&self.0);
    }

    fn read(&self) -> Option<Record> {
        serde_json::from_slice(&std::fs::read(&self.0).ok()?).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs::{self, File};

    #[test]
    fn a_node_counts_only_while_it_is_the_very_file_the_host_named() {
        let dir = std::env::temp_dir().join(format!("cc-remembered-node-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (node, twin) = (dir.join("node"), dir.join("twin"));
        fs::write(&node, "one").unwrap();
        let real = node.canonicalize().unwrap();
        let modified = node.metadata().unwrap().modified().unwrap();
        let set_modified = |path: &Path, at| File::options().write(true).open(path).unwrap().set_modified(at).unwrap();
        let remembered = RememberedNode::in_folder(&dir);
        let named = json!({ "path": node, "version": "v99.0.0" });
        assert_eq!(remembered.still_the_same_file(), None, "nothing is remembered yet");

        remembered.told(&named);
        assert_eq!(remembered.still_the_same_file(), Some(real.clone()));

        set_modified(&node, modified + std::time::Duration::from_secs(1));
        assert_eq!(remembered.still_the_same_file(), None, "another time");
        set_modified(&node, modified);
        assert_eq!(remembered.still_the_same_file(), Some(real.clone()));

        fs::write(&node, "longer").unwrap();
        set_modified(&node, modified);
        assert_eq!(remembered.still_the_same_file(), None, "another size");
        fs::write(&node, "one").unwrap();
        set_modified(&node, modified);
        assert_eq!(remembered.still_the_same_file(), Some(real));

        fs::write(&twin, "two").unwrap();
        set_modified(&twin, modified);
        fs::rename(&twin, &node).unwrap();
        assert_eq!(remembered.still_the_same_file(), None, "another file of the same size and time in its place");

        for unusable in [json!(null), json!({ "path": node, "version": "v18.0.0" }), json!({ "path": node, "version": "?" }), json!({ "path": "node", "version": "v99.0.0" }), json!({ "path": dir, "version": "v99.0.0" })] {
            remembered.told(&named);
            assert!(remembered.still_the_same_file().is_some());
            remembered.told(&unusable);
            assert_eq!(remembered.still_the_same_file(), None, "{unusable}");
        }
        remembered.told(&named);
        fs::remove_file(&node).unwrap();
        assert_eq!(remembered.still_the_same_file(), None, "a file that is gone");
        fs::write(dir.join("node.json"), "{").unwrap();
        assert_eq!(remembered.still_the_same_file(), None, "a record cut short");
        let _ = fs::remove_dir_all(&dir);
    }
}
