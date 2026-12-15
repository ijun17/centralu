use content_verify::{embedded_keys, TrustedKey};

pub fn trusted_keys() -> content_verify::Result<Vec<TrustedKey>> {
    embedded_keys()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_keeper_trusts_exactly_keys_json() {
        let ids = |keys: Vec<TrustedKey>| keys.into_iter().map(|k| (k.name, k.id)).collect::<Vec<_>>();
        let trusted = ids(trusted_keys().unwrap());
        assert_eq!(trusted, ids(embedded_keys().unwrap()));
        assert_eq!(trusted.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), ["current", "next"]);
    }
}
