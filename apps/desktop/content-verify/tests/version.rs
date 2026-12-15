//! The downgrade floor.

mod common;

use common::Temp;
use content_verify::version::{
    check_not_downgrade, read_highest_seen, record_started, Rollback, Version,
};
use content_verify::Error;

/// Strictly increasing, the SemVer 2.0 §11 example extended with this project's beta numbering,
/// where `beta.11` must sort after `beta.2` (numerically, not as text).
const ORDERED: &[&str] = &[
    "0.0.9",
    "0.1.0-alpha",
    "0.1.0-alpha.1",
    "0.1.0-alpha.beta",
    "0.1.0-beta",
    "0.1.0-beta.2",
    "0.1.0-beta.9",
    "0.1.0-beta.10",
    "0.1.0-beta.11",
    "0.1.0-rc.1",
    "0.1.0",
    "0.1.1",
    "0.2.0",
    "0.10.0",
    "1.0.0",
    "10.0.0",
];

#[test]
fn versions_order_as_semver_says() {
    for (i, a) in ORDERED.iter().enumerate() {
        for (j, b) in ORDERED.iter().enumerate() {
            let (va, vb) = (Version::parse(a).unwrap(), Version::parse(b).unwrap());
            assert_eq!(va.cmp(&vb), i.cmp(&j), "{a} vs {b}");
        }
    }
}

#[test]
fn malformed_versions_are_refused() {
    for v in [
        "",
        "1",
        "1.2",
        "1.2.3.4",
        "01.2.3",
        "1.02.3",
        "1.2.03",
        "v1.2.3",
        "1.2.3-",
        "1.2.3-a..b",
        "1.2.3-01",
        "1.2.3+b",
        "1.2.3-a+b",
        " 1.2.3",
        "1.2.3 ",
        "-1.2.3",
        "1.2.x",
        "1.2.3-a_b",
    ] {
        assert!(
            matches!(Version::parse(v), Err(Error::BadVersion(_))),
            "{v:?}"
        );
    }
}

#[test]
fn a_lower_version_is_refused_unless_rolling_back_on_purpose() {
    for (i, cand) in ORDERED.iter().enumerate() {
        for (j, high) in ORDERED.iter().enumerate() {
            let refused = check_not_downgrade(cand, Some(high), Rollback::Refuse);
            assert_eq!(refused.is_err(), i < j, "{cand} after {high}");
            if i < j {
                assert!(matches!(refused, Err(Error::Downgrade { .. })));
            }
            assert!(check_not_downgrade(cand, Some(high), Rollback::Allow).is_ok());
        }
        assert!(check_not_downgrade(cand, None, Rollback::Refuse).is_ok());
    }
}

#[test]
fn the_floor_only_rises_and_a_rollback_sets_it_on_purpose() {
    let t = Temp::new("floor");
    let f = t.join("highest-version");
    assert_eq!(read_highest_seen(&f).unwrap(), None);
    record_started(&f, "0.1.0-beta.10", Rollback::Refuse).unwrap();
    record_started(&f, "0.1.0-beta.9", Rollback::Refuse).unwrap();
    assert_eq!(
        read_highest_seen(&f).unwrap().as_deref(),
        Some("0.1.0-beta.10")
    );
    record_started(&f, "0.1.0-beta.11", Rollback::Refuse).unwrap();
    assert_eq!(
        read_highest_seen(&f).unwrap().as_deref(),
        Some("0.1.0-beta.11")
    );
    // The window asked for beta.9: the next start after a reboot must not refuse it.
    record_started(&f, "0.1.0-beta.9", Rollback::Allow).unwrap();
    assert_eq!(
        read_highest_seen(&f).unwrap().as_deref(),
        Some("0.1.0-beta.9")
    );
    assert!(check_not_downgrade("0.1.0-beta.9", Some("0.1.0-beta.9"), Rollback::Refuse).is_ok());
    let left: Vec<_> = std::fs::read_dir(t.path())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(left.len(), 1, "a temporary file was left: {left:?}");
}

#[test]
fn a_corrupt_floor_is_an_error_not_a_reset() {
    let t = Temp::new("corrupt");
    let f = t.join("highest-version");
    std::fs::write(&f, "garbage").unwrap();
    assert!(read_highest_seen(&f).is_err());
    assert!(record_started(&f, "9.9.9", Rollback::Refuse).is_err());
}

/// #840 item 14: writers recording at once (the shell and a keeper, two threads of a keeper) leave
/// the highest version they recorded, and every write succeeds. Without a lock one could read the
/// floor, another raise it, and the first write a lower version back over it; with one temporary
/// name per process, threads would write the same file and renames would fail.
#[test]
fn writers_at_once_leave_the_highest_floor() {
    let t = Temp::new("floor-race");
    let f = t.join("highest-version");
    let failures = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let threads: Vec<_> = (0..8u64)
        .map(|i| {
            let (f, failures) = (f.clone(), failures.clone());
            std::thread::spawn(move || {
                for round in 0..40u64 {
                    let v = format!("0.{}.{}", round, i);
                    if record_started(&f, &v, Rollback::Refuse).is_err() {
                        failures.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                }
            })
        })
        .collect();
    for th in threads {
        th.join().unwrap();
    }
    assert_eq!(failures.load(std::sync::atomic::Ordering::SeqCst), 0, "records failed");
    assert_eq!(read_highest_seen(&f).unwrap().as_deref(), Some("0.39.7"));
    let left: Vec<_> = std::fs::read_dir(t.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(left.len(), 1, "temporary files were left: {left:?}");
}

#[test]
fn a_reader_never_sees_half_a_floor_while_a_writer_replaces_it() {
    let t = Temp::new("floor-reader");
    let f = t.join("highest-version");
    record_started(&f, "0.0.1", Rollback::Refuse).unwrap();
    let done = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|s| {
        s.spawn(|| {
            for round in 0..1000u64 {
                record_started(&f, &format!("0.{round}.0"), Rollback::Allow).unwrap();
            }
            done.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        while !done.load(std::sync::atomic::Ordering::SeqCst) {
            let seen = read_highest_seen(&f);
            assert!(matches!(seen, Ok(Some(_))), "{seen:?}");
        }
    });
}
