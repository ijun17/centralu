mod error;
mod hash;
mod keys;
mod manifest;
pub mod version;

#[cfg(unix)]
mod copy;
#[cfg(unix)]
mod place;

pub use error::{Error, Fault, IoStep};
pub use hash::{hex, sha256_file};
pub use keys::{embedded_keys, key_id, TrustedKey};
pub use manifest::{
    current_platform, verify_manifest, Expect, FileEntry, Manifest, MANIFEST_FORMAT,
};

#[cfg(unix)]
pub use copy::{read_verified_manifest, remove_content, verify_and_copy, verify_in_place};
#[cfg(unix)]
pub use place::{discard, place, PlaceError, Placement, Placing};

pub const MANIFEST_NAME: &str = "content-manifest.json";
pub const SIGNATURE_NAME: &str = "content-manifest.json.sig";

pub const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_SIGNATURE_BYTES: u64 = 64 * 1024;

pub type Result<T> = std::result::Result<T, Error>;
