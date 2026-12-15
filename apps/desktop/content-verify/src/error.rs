use std::fmt;
use std::io;
use std::path::PathBuf;

#[derive(Debug)]
pub enum Error {
    Missing(&'static str),
    BadFile {
        name: &'static str,
        reason: &'static str,
    },
    ManifestMalformed(String),
    SignatureMalformed(String),
    UnsupportedFormat(u64),
    UnknownKey(String),
    BadSignature,
    WrongPlatform {
        expected: String,
        found: String,
    },
    ShellTooOld {
        needed: u64,
        have: u64,
    },
    BadPath {
        path: String,
        reason: &'static str,
    },
    DuplicatePath(String),
    Symlink(String),
    NotRegularFile(String),
    SizeMismatch {
        path: String,
        expected: u64,
        found: u64,
    },
    HashMismatch(String),
    CopyMismatch(String),
    DestinationExists(PathBuf),
    BadVersion(String),
    Downgrade {
        candidate: String,
        highest: String,
    },
    Io {
        context: String,
        source: io::Error,
        step: IoStep,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IoStep {
    Read,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    Copy,
    Unreadable,
    Unsigned,
}

impl Error {
    pub(crate) fn io(context: impl Into<String>, source: io::Error) -> Error {
        Error::Io {
            context: context.into(),
            source,
            step: IoStep::Other,
        }
    }

    pub(crate) fn read_io(context: impl Into<String>, source: io::Error) -> Error {
        Error::Io {
            context: context.into(),
            source,
            step: IoStep::Read,
        }
    }

    pub fn reads_the_source(&self) -> bool {
        matches!(self, Error::Io { step: IoStep::Read, .. })
    }

    pub fn fault(&self, copying: bool) -> Fault {
        match self {
            Error::Io { .. } if copying && !self.reads_the_source() => Fault::Copy,
            Error::DestinationExists(_) => Fault::Copy,
            Error::Missing(_) | Error::Io { .. } => Fault::Unreadable,
            _ => Fault::Unsigned,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Missing(name) => write!(f, "{name} is missing"),
            Error::BadFile { name, reason } => write!(f, "{name} {reason}"),
            Error::ManifestMalformed(why) => write!(f, "the manifest is malformed: {why}"),
            Error::SignatureMalformed(why) => write!(f, "the signature file is malformed: {why}"),
            Error::UnsupportedFormat(n) => {
                write!(f, "format {n} is not supported by this verifier")
            }
            Error::UnknownKey(id) => write!(f, "signed with an unknown key {id}"),
            Error::BadSignature => write!(f, "the signature does not match the manifest"),
            Error::WrongPlatform { expected, found } => {
                write!(f, "the content is for {found}, this is {expected}")
            }
            Error::ShellTooOld { needed, have } => {
                write!(f, "the content needs shell {needed}, this is shell {have}")
            }
            Error::BadPath { path, reason } => write!(f, "listed path {path:?} {reason}"),
            Error::DuplicatePath(path) => write!(f, "{path:?} is listed twice"),
            Error::Symlink(path) => write!(f, "{path:?} goes through a symlink"),
            Error::NotRegularFile(path) => write!(f, "{path:?} is not a regular file"),
            Error::SizeMismatch {
                path,
                expected,
                found,
            } => {
                write!(f, "{path:?} is {found} bytes, the manifest says {expected}")
            }
            Error::HashMismatch(path) => write!(f, "{path:?} does not match its hash"),
            Error::CopyMismatch(path) => {
                write!(f, "the copy of {path:?} changed after it was written")
            }
            Error::DestinationExists(path) => write!(f, "{} already exists", path.display()),
            Error::BadVersion(v) => write!(f, "{v:?} is not a version"),
            Error::Downgrade { candidate, highest } => {
                write!(
                    f,
                    "{candidate} is older than {highest}, which has already run"
                )
            }
            Error::Io {
                context, source, ..
            } => write!(f, "{context}: {source}"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}
