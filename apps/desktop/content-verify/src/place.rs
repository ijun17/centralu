use std::fs::{self, DirBuilder};
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

use crate::copy::{remove_content, verify_and_copy, verify_in_place};
use crate::version::Version;
use crate::{Error, Expect, Manifest, TrustedKey};

pub struct Placement<'a> {
    pub root: &'a Path,
    pub src: &'a Path,
    pub manifest: &'a Manifest,
    pub manifest_bytes: &'a [u8],
    pub keys: &'a [TrustedKey],
    pub expect: &'a Expect,
    pub in_use: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placing<'a> {
    Reused(&'a Path),
    Replacing(&'a Path, &'a str),
    Copied(&'a Path, usize),
}

#[derive(Debug)]
pub enum PlaceError {
    CreateRoot(PathBuf, io::Error),
    InUse(PathBuf, String),
    Remove(PathBuf, io::Error),
    SourceChanged,
    Copy(Error),
}

pub fn place(p: &Placement, log: &mut dyn FnMut(Placing)) -> Result<PathBuf, PlaceError> {
    Version::parse(&p.manifest.app_version).map_err(PlaceError::Copy)?;
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(p.root)
        .map_err(|e| PlaceError::CreateRoot(p.root.to_path_buf(), e))?;
    let dest = p.root.join(&p.manifest.app_version);
    let differs = |dest: &Path| -> Option<String> {
        match verify_in_place(dest, p.keys, p.expect) {
            Ok((_, bytes)) if bytes == p.manifest_bytes => None,
            Ok(_) => Some("holds a differently signed manifest".to_string()),
            Err(e) => Some(format!("does not verify ({e})")),
        }
    };
    if fs::symlink_metadata(&dest).is_ok() {
        match differs(&dest) {
            None => {
                log(Placing::Reused(&dest));
                return Ok(dest);
            }
            Some(why) if p.in_use => return Err(PlaceError::InUse(dest, why)),
            Some(why) => {
                log(Placing::Replacing(&dest, &why));
                discard(&dest).map_err(|e| PlaceError::Remove(dest.clone(), e))?;
            }
        }
    }
    match verify_and_copy(p.src, &dest, p.keys, p.expect) {
        Ok(copied) if copied == *p.manifest => {
            log(Placing::Copied(&dest, copied.files.len()));
            Ok(dest)
        }
        Ok(_) => {
            let _ = remove_content(&dest);
            Err(PlaceError::SourceChanged)
        }
        Err(Error::DestinationExists(_)) if differs(&dest).is_none() => Ok(dest),
        Err(e) => Err(PlaceError::Copy(e)),
    }
}

pub fn discard(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.is_dir() => remove_content(path),
        Ok(_) => fs::remove_file(path),
    }
}
