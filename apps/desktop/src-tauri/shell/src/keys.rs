use content_verify::{embedded_keys, TrustedKey};

#[cfg(all(feature = "test-key", not(debug_assertions)))]
compile_error!(
    "the test-key feature is for debug test builds only: a release shell trusts packaging/shell/keys.json and nothing else"
);

pub fn trusted_keys() -> content_verify::Result<Vec<TrustedKey>> {
    #[allow(unused_mut)]
    let mut keys = embedded_keys()?;
    #[cfg(feature = "test-key")]
    keys.push(test_key()?);
    Ok(keys)
}

pub const TEST_BUILD: bool = cfg!(feature = "test-key");

#[cfg(feature = "test-key")]
fn test_key() -> content_verify::Result<TrustedKey> {
    use base64_without_a_release_dependency::decode;
    let raw = decode(env!("CENTRALU_SHELL_TEST_KEY").trim())
        .ok_or_else(|| content_verify::Error::SignatureMalformed("CENTRALU_SHELL_TEST_KEY is not base64".into()))?;
    TrustedKey::from_raw("test", &raw)
}

#[cfg(feature = "test-key")]
mod base64_without_a_release_dependency {
    pub fn decode(s: &str) -> Option<Vec<u8>> {
        let val = |c: u8| -> Option<u32> {
            Some(match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return None,
            } as u32)
        };
        let bytes = s.trim_end_matches('=').as_bytes();
        let mut out = Vec::new();
        let mut acc = 0u32;
        let mut bits = 0;
        for &c in bytes {
            acc = (acc << 6) | val(c)?;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
                acc &= (1 << bits) - 1;
            }
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "test-key"))]
    #[test]
    fn a_build_without_the_test_feature_trusts_exactly_keys_json() {
        let ids = |keys: Vec<TrustedKey>| keys.into_iter().map(|k| (k.name, k.id)).collect::<Vec<_>>();
        let trusted = ids(trusted_keys().unwrap());
        assert_eq!(trusted, ids(embedded_keys().unwrap()));
        assert_eq!(trusted.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), ["current", "next"]);
        assert!(!TEST_BUILD);
    }
}
