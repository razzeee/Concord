use crate::{refused, system, Directory};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Package {
    pub name: String,
    pub nevra: String,
    pub sha256: String,
    pub repository: String,
    pub signer: String,
}

pub fn replay(packages: &[Package]) -> io::Result<Value> {
    if packages.len() > 256 {
        return Err(refused("package_transaction_too_large"));
    }
    let mut names = std::collections::BTreeSet::new();
    let mut rpms = Vec::new();
    for (index, package) in packages.iter().enumerate() {
        if !names.insert(&package.name)
            || package.name.is_empty()
            || !package
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"+._-".contains(&c))
            || package.name.to_ascii_lowercase().contains("docker")
            || package.name.to_ascii_lowercase().contains("moby")
            || !package.nevra.starts_with(&format!("{}-", package.name))
            || !package
                .nevra
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"+._-:".contains(&c))
            || package.sha256.len() != 64
            || !package.sha256.bytes().all(|c| c.is_ascii_hexdigit())
            || package.repository.is_empty()
            || package.signer.len() < 8
            || !package.signer.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(refused("package_transaction_invalid"));
        }
        rpms.push(json!({"nevra":package.nevra,"action":"Install","reason":"User","repo_id":package.repository,"package_path":format!("package-{index}.rpm")}));
    }
    Ok(json!({"version":"1.0","rpms":rpms}))
}

pub fn installed() -> io::Result<Vec<String>> {
    let bytes = system::run(
        "/usr/bin/rpm",
        &["-qa".into(), "--qf".into(), "%{NAME}\t%{NEVRA}\n".into()],
        None,
        &BTreeMap::new(),
        &[],
    )?;
    let text = String::from_utf8(bytes).map_err(|_| refused("package_database_invalid"))?;
    let mut rows: Vec<_> = text.lines().map(String::from).collect();
    rows.sort();
    Ok(rows)
}

/// Empty transactions only observe state. Nonempty transactions require the
/// user's decision about native RPM installation and DNF bookkeeping.
pub fn require_lock_protocol(packages: &[Package]) -> io::Result<()> {
    if packages.is_empty() {
        Ok(())
    } else {
        Err(refused("package_installation_decision_required"))
    }
}

pub fn verify_empty_transaction(
    expected_before: &[String],
    observe: impl FnOnce() -> io::Result<Vec<String>>,
) -> io::Result<Vec<String>> {
    let mut expected = expected_before.to_vec();
    expected.sort();
    let mut actual = observe()?;
    actual.sort();
    if actual != expected {
        return Err(refused("package_database_changed"));
    }
    Ok(actual)
}

pub fn verify_required(required: &Value, installed: &[String]) -> io::Result<()> {
    let packages = required
        .as_array()
        .filter(|values| !values.is_empty())
        .ok_or_else(|| refused("package_qualification_missing"))?;
    for package in packages {
        let name = package["name"]
            .as_str()
            .ok_or_else(|| refused("package_qualification_invalid"))?;
        let nevra = package["nevra"]
            .as_str()
            .ok_or_else(|| refused("package_qualification_invalid"))?;
        if !installed.contains(&format!("{name}\t{nevra}")) {
            return Err(refused("package_installation_decision_required"));
        }
    }
    Ok(())
}

pub fn install(
    packages: &[Package],
    _staged: &Directory,
    expected_before: &[String],
) -> io::Result<Vec<String>> {
    replay(packages)?;
    require_lock_protocol(packages)?;
    verify_empty_transaction(expected_before, installed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unqualified_lock_protocol_refuses_before_observing_the_package_database() {
        let staged = Directory::root().unwrap();
        let package = Package {
            name: "podman".into(),
            nevra: "podman-5.8.4-1.x86_64".into(),
            sha256: "a".repeat(64),
            repository: "fedora".into(),
            signer: "0123456789abcdef".into(),
        };
        assert_eq!(
            install(&[package], &staged, &["unobserved-prestate".into()])
                .unwrap_err()
                .to_string(),
            "package_installation_decision_required"
        );
    }
    #[test]
    fn empty_transactions_verify_the_live_prestate_without_a_mutation_protocol() {
        let expected = vec!["podman\tpodman-5.8.4-1.x86_64".into()];
        require_lock_protocol(&[]).unwrap();
        assert_eq!(
            verify_empty_transaction(&expected, || Ok(expected.clone())).unwrap(),
            expected
        );
        assert_eq!(
            verify_empty_transaction(&expected, || Ok(vec![]))
                .unwrap_err()
                .to_string(),
            "package_database_changed"
        );
        let required = json!([{"name":"podman","nevra":"podman-5.8.4-1.x86_64"}]);
        verify_required(&required, &expected).unwrap();
        assert_eq!(
            verify_required(&required, &[]).unwrap_err().to_string(),
            "package_installation_decision_required"
        );
    }
    #[test]
    fn replay_has_only_exact_install_actions() {
        let package = Package {
            name: "podman".into(),
            nevra: "podman-5.8.4-1.x86_64".into(),
            sha256: "a".repeat(64),
            repository: "fedora".into(),
            signer: "0123456789abcdef".into(),
        };
        let value = replay(std::slice::from_ref(&package)).unwrap();
        assert_eq!(value["rpms"][0]["action"], "Install");
        assert_eq!(value["rpms"][0]["package_path"], "package-0.rpm");
        assert!(replay(&[package.clone(), package.clone()]).is_err());
        assert!(replay(&[Package {
            name: "moby-engine".into(),
            ..package
        }])
        .is_err());
    }
}
