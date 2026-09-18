use crate::{
    accounts, host_files, lifecycle, packages, preflight, storage, transaction, Directory,
    Identity, SecretKind, StorageJournal, StorageStage,
};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;

const DEPLOYMENT: &str = "/etc/concord/deployments/concord-pilot";
const SNAPSHOTS: &str = "/usr/local/libexec/concord-setup";
const IMAGE_DIR: &str = "/etc/concord/deployments/concord-pilot/images";
const PACKAGE_DIR: &str = "/var/lib/concord/install/concord-pilot/packages";
const MAX_RPC_BYTES: usize = 1024 * 1024;

fn invalid(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, reason)
}

fn text<'a>(value: &'a Value, key: &str) -> io::Result<&'a str> {
    value[key]
        .as_str()
        .ok_or_else(|| invalid("driver_field_invalid"))
}

fn account(plan: &Value) -> io::Result<accounts::Account> {
    let account: accounts::Account = serde_json::from_value(plan["account"].clone())
        .map_err(|_| invalid("account_plan_invalid"))?;
    account.validate()?;
    Ok(account)
}

fn ensure_root_directory(journal: &mut transaction::Journal<'_>, path: &str) -> io::Result<()> {
    if !path.starts_with('/') || path.ends_with('/') || path.contains("//") {
        return Err(invalid("host_path_invalid"));
    }
    let mut current = String::new();
    for component in path.split('/').skip(1) {
        current.push('/');
        current.push_str(component);
        if current == "/var"
            || current == "/usr"
            || current == "/usr/local"
            || current == "/etc"
            || current == "/srv"
            || current == "/run"
            || current == "/run/user"
        {
            continue;
        }
        match host_files::open_directory(&current, 0) {
            Ok(file)
                if journal
                    .state
                    .effects
                    .contains_key(&format!("directory:{current}")) =>
            {
                let receipt = journal
                    .state
                    .effects
                    .get(&format!("directory:{current}"))
                    .and_then(|effect| effect.receipt.as_ref())
                    .ok_or_else(|| invalid("directory_creation_ambiguous"))?;
                let expected: Identity = serde_json::from_value(receipt["identity"].clone())
                    .map_err(|_| invalid("directory_receipt_invalid"))?;
                if !expected.same_object(&Identity::read(&file)?) {
                    return Err(invalid("directory_identity_changed"));
                }
            }
            Ok(_) if ["/var/lib", "/usr/local/libexec"].contains(&current.as_str()) => {}
            Err(_error)
                if journal
                    .state
                    .effects
                    .contains_key(&format!("directory:{current}")) =>
            {
                let receipt = journal
                    .state
                    .effects
                    .get(&format!("directory:{current}"))
                    .and_then(|effect| effect.receipt.as_ref())
                    .ok_or_else(|| invalid("directory_creation_ambiguous"))?;
                let expected: Identity = serde_json::from_value(receipt["identity"].clone())
                    .map_err(|_| invalid("directory_receipt_invalid"))?;
                let file = host_files::open_directory(&current, expected.uid)?;
                if !expected.same_object(&Identity::read(&file)?) {
                    return Err(invalid("directory_identity_changed"));
                }
            }
            Ok(_) => return Err(invalid("reserved_directory_unowned")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let _ = host_files::owned_directory(journal, &current, 0o755)?;
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn ensure_service_directory(
    journal: &mut transaction::Journal<'_>,
    path: &str,
    uid: u32,
    gid: u32,
    mode: u32,
) -> io::Result<()> {
    let directory = host_files::owned_directory(journal, path, mode)?;
    host_files::handoff_directory(journal, path, &directory, uid, gid)
}

fn ensure_service_mountpoint_directory(
    journal: &mut transaction::Journal<'_>,
    path: &str,
    uid: u32,
    gid: u32,
    mode: u32,
) -> io::Result<()> {
    if let Some(receipt) = journal
        .state
        .effects
        .get(&format!("mount-ownership:{path}"))
        .and_then(|effect| effect.receipt.as_ref())
    {
        let expected: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| invalid("mount_target_receipt_invalid"))?;
        let current = host_files::open_directory(path, uid)?;
        let identity = Identity::read(&current)?;
        let mounted = journal
            .state
            .effects
            .get("mount:source-store")
            .and_then(|effect| effect.receipt.as_ref())
            .and_then(|receipt| serde_json::from_value::<Identity>(receipt["target"].clone()).ok());
        if !expected.same_object(&identity)
            && !mounted.is_some_and(|expected| expected.same_object(&identity))
        {
            return Err(invalid("mount_target_identity_changed"));
        }
        return Ok(());
    }
    let directory = host_files::owned_mountpoint(journal, path, mode)?;
    host_files::handoff_mountpoint(journal, path, &directory, uid, gid)
}

fn ensure_deployment(journal: &mut transaction::Journal<'_>) -> io::Result<()> {
    ensure_root_directory(journal, "/etc/concord")?;
    ensure_root_directory(journal, "/etc/concord/deployments")?;
    ensure_root_directory(journal, DEPLOYMENT)?;
    host_files::owned_directory(journal, &format!("{DEPLOYMENT}/secrets"), 0o700)?;
    ensure_root_directory(journal, "/etc/concord/deployments/concord-pilot/services")?;
    ensure_root_directory(
        journal,
        "/etc/concord/deployments/concord-pilot/maintenance",
    )?;
    ensure_root_directory(journal, IMAGE_DIR)
}

fn secret_kind(name: &str) -> io::Result<SecretKind> {
    match name {
        "database-admin" => Ok(SecretKind::DatabaseAdmin),
        "database" => Ok(SecretKind::Database),
        "minio_admin_user" => Ok(SecretKind::MinioAdminUser),
        "minio_admin_password" => Ok(SecretKind::MinioAdminPassword),
        "snapshot_access" => Ok(SecretKind::SnapshotAccess),
        "snapshot_secret" => Ok(SecretKind::SnapshotSecret),
        "snapshot_credentials" => Ok(SecretKind::SnapshotCredentials),
        "result_access" => Ok(SecretKind::ResultAccess),
        "result_secret" => Ok(SecretKind::ResultSecret),
        "result_credentials" => Ok(SecretKind::ResultCredentials),
        "repository_encryption" => Ok(SecretKind::RepositoryEncryption),
        "runner_bearer" => Ok(SecretKind::RunnerBearer),
        "runner_signing" => Ok(SecretKind::RunnerSigning),
        "runner_verification" => Ok(SecretKind::RunnerVerification),
        "forgejo_admin" => Ok(SecretKind::ForgejoAdmin),
        "forgejo_provider" => Ok(SecretKind::ForgejoProvider),
        "forgejo_secret_key" => Ok(SecretKind::ForgejoSecretKey),
        "forgejo_internal" => Ok(SecretKind::ForgejoInternal),
        "forgejo_jwt" => Ok(SecretKind::ForgejoJwt),
        "administrator" => Ok(SecretKind::Administrator),
        "reviewer" => Ok(SecretKind::Reviewer),
        "transport" => Ok(SecretKind::Transport),
        _ => Err(invalid("secret_name_invalid")),
    }
}

fn provider_secret(name: &str) -> bool {
    matches!(
        name,
        "snapshot_access"
            | "snapshot_secret"
            | "snapshot_credentials"
            | "result_access"
            | "result_secret"
            | "result_credentials"
            | "forgejo_admin"
            | "forgejo_provider"
    )
}

fn secret_owner(name: &str, account: &accounts::Account) -> (u32, u32) {
    let _ = (name, account);
    (0, 0)
}

fn service_secret_spec(
    name: &str,
    plan: &Value,
) -> io::Result<(u32, u32, &'static str, &'static [&'static str])> {
    let account = account(plan)?;
    match name {
        "services/api.json" => Ok((
            1000,
            account.gid,
            "api",
            &[
                "DATABASE_URL",
                "PGPASSWORD",
                "REPOSITORY_ENCRYPTION_KEY",
                "RUNNER_TOKEN",
                "RUNNER_VERIFICATION_TOKEN",
                "S3_ACCESS_KEY_ID",
                "S3_SECRET_ACCESS_KEY",
            ],
        )),
        "services/worker.json" => Ok((
            1000,
            account.gid,
            "worker",
            &[
                "DATABASE_URL",
                "PGPASSWORD",
                "REPOSITORY_ENCRYPTION_KEY",
                "RUNNER_TOKEN",
                "RUNNER_SIGNING_KEY",
                "RUNNER_VERIFICATION_TOKEN",
                "PROVISIONING_FORGEJO_TOKEN",
                "S3_ACCESS_KEY_ID",
                "S3_SECRET_ACCESS_KEY",
            ],
        )),
        "services/runner.json" => Ok((
            account.uid,
            account.gid,
            "runner",
            &[
                "RUNNER_TOKEN",
                "RUNNER_SIGNING_KEY",
                "RUNNER_VERIFICATION_TOKEN",
                "S3_ACCESS_KEY_ID",
                "S3_SECRET_ACCESS_KEY",
            ],
        )),
        "services/command-transport.json" => Ok((
            1000,
            account.gid,
            "command-transport",
            &["ACCEPTANCE_PROXY_TOKEN"],
        )),
        "services/pilot-tool.json" => Ok((
            1000,
            account.gid,
            "pilot-tool",
            &[
                "DATABASE_URL",
                "DATABASE_ADMIN_URL",
                "PGPASSWORD",
                "DATABASE_ADMIN_PASSWORD",
                "PILOT_ADMIN_PASSWORD",
                "PILOT_REVIEWER_PASSWORD",
                "PROVISIONING_FORGEJO_URL",
                "PROVISIONING_FORGEJO_TOKEN",
                "S3_ACCESS_KEY_ID",
                "S3_SECRET_ACCESS_KEY",
            ],
        )),
        _ => Err(invalid("service_secret_name_invalid")),
    }
}

fn raw_service_owner(name: &str, plan: &Value) -> io::Result<(u32, u32)> {
    let account = account(plan)?;
    match name {
        "services/database-admin" => Ok((70, 70)),
        "services/minio-admin-user"
        | "services/minio-admin-password"
        | "services/forgejo-secret-key"
        | "services/forgejo-internal"
        | "services/forgejo-jwt" => Ok((1000, account.gid)),
        _ => Err(invalid("service_secret_name_invalid")),
    }
}

fn validate_service_secret(
    name: &str,
    content: &str,
    plan: &Value,
    installation_id: &str,
) -> io::Result<(u32, u32)> {
    let (uid, gid, role, allowed) = service_secret_spec(name, plan)?;
    let value: Value =
        serde_json::from_str(content).map_err(|_| invalid("service_secret_json_invalid"))?;
    let object = value
        .as_object()
        .ok_or_else(|| invalid("service_secret_schema_invalid"))?;
    let mut keys = object.keys().map(String::as_str).collect::<Vec<_>>();
    keys.sort_unstable();
    if keys != ["installationId", "role", "uid", "values", "version"]
        || value["version"] != "concord-service-secrets-v1"
        || value["role"] != role
        || value["uid"].as_u64() != Some(u64::from(uid))
        || value["installationId"] != installation_id
    {
        return Err(invalid("service_secret_schema_invalid"));
    }
    let values = value["values"]
        .as_object()
        .ok_or_else(|| invalid("service_secret_values_invalid"))?;
    for (key, secret) in values {
        if !allowed.contains(&key.as_str()) {
            return Err(invalid("service_secret_key_invalid"));
        }
        let secret = secret
            .as_str()
            .ok_or_else(|| invalid("service_secret_value_invalid"))?;
        if secret.is_empty()
            || secret.len() > 8192
            || secret.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
        {
            return Err(invalid("service_secret_value_invalid"));
        }
    }
    if values.is_empty() {
        return Err(invalid("service_secret_key_set_invalid"));
    }
    Ok((uid, gid))
}

fn secret_file_key(name: &str) -> String {
    format!("file:{DEPLOYMENT}/secrets/{name}")
}

pub(crate) fn secret_value(
    journal: &transaction::Journal<'_>,
    name: &str,
    plan: &Value,
) -> io::Result<String> {
    let _ = secret_kind(name)?;
    let account = account(plan)?;
    let directory = host_files::root_directory("/etc/concord/deployments/concord-pilot/secrets")?;
    let pending = journal
        .state
        .effects
        .get(&secret_file_key(name))
        .filter(|effect| effect.phase == transaction::Phase::Intent)
        .and_then(|_| {
            journal
                .state
                .effects
                .get(&format!("publication-pending:{DEPLOYMENT}/secrets/{name}"))
        })
        .and_then(|effect| effect.receipt.as_ref())
        .filter(|pending| pending["complete"] != true);
    let pending_identity = pending
        .and_then(|pending| serde_json::from_value::<Identity>(pending["identity"].clone()).ok());
    let mut file = match host_files::read_owned_file(&directory, name, secret_owner(name, &account))
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if let (Some(pending), Some(identity)) = (pending, pending_identity.as_ref()) {
                let temporary = pending["temporary"]
                    .as_str()
                    .filter(|name| name.starts_with(".concord-publication-"))
                    .ok_or_else(|| invalid("secret_pending_invalid"))?;
                directory.read_matching_file(temporary, identity)?
            } else {
                return Err(invalid("secret_missing"));
            }
        }
        Err(error) => return Err(error),
    };
    let expected: Identity = pending_identity
        .clone()
        .or_else(|| {
            journal
                .state
                .effects
                .get(&format!("secret:{name}"))
                .or_else(|| journal.state.effects.get(&secret_file_key(name)))
                .and_then(|effect| effect.receipt.as_ref())
                .and_then(|receipt| serde_json::from_value(receipt["identity"].clone()).ok())
        })
        .ok_or_else(|| invalid("secret_unowned"))?;
    host_files::verify_persistent(&expected, &file, pending_identity.is_none())?;
    if let Some(pending) = pending {
        if pending["bytes"].as_u64() != Some(file.metadata()?.len())
            || Identity::read(&file)?.modified != expected.modified
            || expected.uid != 0
            || expected.gid != 0
        {
            return Err(invalid("secret_pending_changed"));
        }
    }
    let mut bytes = Vec::new();
    file.by_ref().take(8193).read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() > 8192 || bytes.contains(&0) || !bytes.is_ascii() {
        return Err(invalid("secret_encoding_invalid"));
    }
    String::from_utf8(bytes).map_err(|_| invalid("secret_encoding_invalid"))
}

fn create_or_read_secret(
    journal: &mut transaction::Journal<'_>,
    name: &str,
    plan: &Value,
) -> io::Result<(Identity, String)> {
    let kind = secret_kind(name)?;
    let account = account(plan)?;
    let owner = secret_owner(name, &account);
    let directory = host_files::root_directory("/etc/concord/deployments/concord-pilot/secrets")?;
    let key = format!("secret:{name}");
    let identity = if let Some(effect) = journal.state.effects.get(&key) {
        let receipt = effect
            .receipt
            .as_ref()
            .ok_or_else(|| invalid("secret_outcome_ambiguous"))?;
        let expected: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| invalid("secret_receipt_invalid"))?;
        let file = host_files::read_owned_file(&directory, name, owner)?;
        host_files::verify_persistent(&expected, &file, true)?;
        expected
    } else if journal.state.effects.contains_key(&key) {
        return Err(invalid("secret_outcome_ambiguous"));
    } else {
        match host_files::read_owned_file(&directory, name, owner) {
            Ok(_) => return Err(invalid("secret_unowned")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(invalid("secret_unowned")),
        }
        if provider_secret(name) {
            return Err(invalid("secret_missing"));
        }
        journal.effect_intent(&key)?;
        let identity = crate::create_secret(&directory, kind, owner)?;
        journal.effect_verified(&key, json!({"identity":identity}))?;
        identity
    };
    Ok((identity, secret_value(journal, name, plan)?))
}

fn snapshot_source(journal: &transaction::Journal<'_>) -> io::Result<Directory> {
    host_files::root_directory(&format!("{SNAPSHOTS}/{}", journal.state.source_hash))
}

fn stage_revalidate(journal: &transaction::Journal<'_>) -> io::Result<Value> {
    let key = format!("snapshot:{}", journal.state.source_hash);
    let receipt = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
        .ok_or_else(|| invalid("snapshot_receipt_missing"))?;
    let snapshot = snapshot_source(journal)?;
    let expected: Identity = serde_json::from_value(receipt["identity"].clone())
        .map_err(|_| invalid("snapshot_receipt_invalid"))?;
    let actual = snapshot.identity()?;
    if !expected.same_object(&actual) {
        return Err(invalid("snapshot_identity_changed"));
    }
    Ok(receipt.clone())
}

fn prepare_package_stage(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    packages: &[packages::Package],
) -> io::Result<Directory> {
    let operator: crate::operator::Operator =
        serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| invalid("operator_plan_invalid"))?;
    let snapshot = snapshot_source(journal)?;
    snapshot
        .open("scripts")?
        .open("concord-setup")?
        .read_file("download-packages.mjs", false)?;
    let cache = format!(
        "{}/.cache/concord-setup/{}/packages",
        operator.home, journal.state.plan_hash
    );
    let manifest_input = json!({
        "version":"concord-package-download-request-v1",
        "planHash":journal.state.plan_hash,
        "outputDir":cache,
        "packages":packages
    });
    let output = crate::system::run_operator(
        "/usr/bin/node",
        &[format!(
            "{SNAPSHOTS}/{}/scripts/concord-setup/download-packages.mjs",
            journal.state.source_hash
        )],
        &operator,
        &BTreeMap::from([("HOME".into(), operator.home.clone())]),
        &serde_json::to_vec(&manifest_input)?,
    )?;
    if output.len() > MAX_RPC_BYTES {
        return Err(invalid("package_manifest_too_large"));
    }
    let manifest: Value =
        serde_json::from_slice(&output).map_err(|_| invalid("package_manifest_invalid"))?;
    if manifest["version"] != "concord-package-download-v1" {
        return Err(invalid("package_manifest_invalid"));
    }
    let rows = manifest["packages"]
        .as_array()
        .ok_or_else(|| invalid("package_manifest_invalid"))?;
    if rows.len() != packages.len() {
        return Err(invalid("package_manifest_incomplete"));
    }
    ensure_root_directory(journal, PACKAGE_DIR)?;
    let cache_directory = host_files::operator_directory(&cache, operator.uid)?;
    let staged = host_files::root_directory(PACKAGE_DIR)?;
    for (index, (package, row)) in packages.iter().zip(rows).enumerate() {
        let source_name = format!("package-{index}.rpm");
        if text(row, "path")? != format!("{cache}/{source_name}")
            || row["bytes"].as_u64().is_none()
            || text(row, "sha256")? != package.sha256
        {
            return Err(invalid("package_manifest_identity_changed"));
        }
        let source = host_files::read_owned_file(
            &cache_directory,
            &source_name,
            (operator.uid, operator.gid),
        )?;
        let destination = format!("{PACKAGE_DIR}/{source_name}");
        host_files::copy_verified_file(
            journal,
            &source,
            host_files::CopySpec {
                source_owner: operator.uid,
                path: &destination,
                bytes: row["bytes"].as_u64().unwrap(),
                sha256: package.sha256.as_str(),
                mode: 0o600,
                gid: 0,
            },
        )?;
    }
    Ok(staged)
}

fn run_packages(journal: &mut transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    let packages: Vec<packages::Package> = serde_json::from_value(plan["packages"].clone())
        .map_err(|_| invalid("package_plan_invalid"))?;
    let expected = plan["host"]["packages"]
        .as_array()
        .ok_or_else(|| invalid("package_observation_missing"))?
        .iter()
        .map(|row| {
            format!(
                "{}\t{}",
                row["name"].as_str().unwrap_or(""),
                row["nevra"].as_str().unwrap_or("")
            )
        })
        .collect::<Vec<_>>();
    if packages.is_empty() {
        let actual = packages::verify_empty_transaction(&expected, packages::installed)?;
        packages::verify_required(&plan["qualification"]["packages"], &actual)?;
        return Ok(
            json!({"version":"concord-package-receipt-v1","installed":actual,"transaction":packages::replay(&packages)?,"noop":true}),
        );
    }
    packages::require_lock_protocol(&packages)?;
    let staged = prepare_package_stage(journal, plan, &packages)?;
    let installed = packages::install(&packages, &staged, &expected)?;
    Ok(
        json!({"version":"concord-package-receipt-v1","installed":installed,"transaction":packages::replay(&packages)?}),
    )
}

fn run_account(journal: &mut transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    let account = account(plan)?;
    let installation = journal.state.installation_id.clone();
    if let Some(effect) = journal.state.effects.get("account:group") {
        if effect.phase != transaction::Phase::Verified
            || effect.receipt.as_ref().is_none_or(|receipt| {
                receipt["gid"] != account.gid || receipt["name"] != account.name
            })
        {
            return Err(invalid("group_creation_ambiguous"));
        }
        accounts::verify_group(&account)?;
    } else {
        journal.effect_intent("account:group")?;
        accounts::create_group(&account)?;
        accounts::verify_group(&account)?;
        journal.effect_verified(
            "account:group",
            json!({"gid":account.gid,"name":account.name}),
        )?;
    }
    if journal.state.effects.contains_key("account:user") {
        // A saved intent plus the exact installation marker proves this user;
        // matching name/UID without that intent is never adoption authority.
        accounts::verify_user(&account, &installation)?;
    } else {
        journal.effect_intent("account:user")?;
        accounts::create_user(&account, &installation)?;
    }
    accounts::verify_user(&account, &installation)?;
    ensure_root_directory(journal, "/etc/concord")?;
    publish_podman_config(journal)?;
    let home_paths = [
        account.home.clone(),
        format!("{}/.config", account.home),
        format!("{}/.config/containers", account.home),
        format!("{}/image-archives", account.home),
        format!("{}/.config/systemd", account.home),
        format!("{}/.config/systemd/user", account.home),
        format!("{}/.config/systemd/user/podman.socket.d", account.home),
        format!("{}/.config/systemd/user/podman.service.d", account.home),
    ];
    let mut home_directories = Vec::new();
    for path in &home_paths {
        home_directories.push(host_files::owned_directory(journal, path, 0o700)?);
    }
    host_files::publish_file_owned(
        journal,
        &format!("{}/.config/containers/mounts.conf", account.home),
        &[],
        0o600,
        (account.uid, account.gid),
        false,
        false,
    )?;
    host_files::publish_file_owned(
        journal,
        &format!(
            "{}/.config/systemd/user/podman.socket.d/concord-pilot.conf",
            account.home
        ),
        b"[Socket]\nSocketMode=0600\n",
        0o600,
        (account.uid, account.gid),
        false,
        false,
    )?;
    host_files::publish_file_owned(journal, &format!("{}/.config/systemd/user/podman.service.d/concord-pilot.conf",account.home), b"[Service]\nExecStart=\nExecStart=/usr/bin/podman system service\nExecStartPre=\nExecStartPost=\nEnvironment=\nEnvironment=CONTAINERS_CONF=/etc/concord/podman-containers.conf\nEnvironmentFile=\nPassEnvironment=\nPAMName=\nUnsetEnvironment=CONTAINERS_CONF_OVERRIDE CONTAINERS_CONF_MODULES CONTAINERS_STORAGE_CONF CONTAINERS_REGISTRIES_CONF CONTAINERS_REGISTRIES_CONF_DIR CONTAINERS_POLICY CONTAINERS_MOUNTS_CONF CONTAINERS_HELPER_BINARY_DIR CONTAINER_HOST CONTAINER_CONNECTION STORAGE_DRIVER STORAGE_OPTS XDG_CONFIG_HOME XDG_CONFIG_DIRS\n", 0o600, (account.uid, account.gid), false, false)?;
    for (path, directory) in home_paths.iter().zip(&home_directories).rev() {
        host_files::handoff_directory(journal, path, directory, account.uid, account.gid)?;
    }
    journal.effect_verified(
        "account:user",
        json!({"uid":account.uid,"gid":account.gid,"home":account.home}),
    )?;
    let resuming = journal.state.effects.contains_key("account:subordinates");
    journal.effect_intent("account:subordinates")?;
    accounts::allocate_subordinates(&account, &installation, resuming)?;
    journal.effect_verified(
        "account:subordinates",
        json!({"subuidStart":account.subuid_start,"subgidStart":account.subgid_start,"count":account.count}),
    )?;
    accounts::with_verified_user(&account, &installation, || {
        crate::system::run(
            "/usr/bin/systemctl",
            &[
                "start".into(),
                format!("user-runtime-dir@{}.service", account.uid),
            ],
            None,
            &BTreeMap::new(),
            &[],
        )?;
        Ok(())
    })?;
    let runtime = host_files::open_directory(&format!("/run/user/{}", account.uid), account.uid)?;
    let runtime_identity = Identity::read(&runtime)?;
    if runtime_identity.uid != account.uid
        || runtime_identity.gid != account.gid
        || runtime_identity.mode & 0o777 != 0o700
    {
        return Err(invalid("runtime_directory_changed"));
    }
    journal.effect_verified("runtime-directory", json!({"identity":runtime_identity}))?;
    Ok(
        json!({"version":"concord-account-receipt-v1","name":account.name,"uid":account.uid,"gid":account.gid,"subuidStart":account.subuid_start,"subgidStart":account.subgid_start,"count":account.count}),
    )
}

fn run_storage(journal: &mut transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    ensure_root_directory(journal, "/var/lib/concord")?;
    ensure_root_directory(journal, "/srv")?;
    let parent = host_files::root_directory("/var/lib/concord")?;
    let journal_directory = host_files::root_directory(plan["paths"]["journal"].as_str().unwrap())?;
    let mountpoint_path = plan["paths"]["workspace"].as_str().unwrap();
    let mountpoint = host_files::owned_mountpoint(journal, mountpoint_path, 0o755)?;
    let filesystem_uuid = journal.identity("filesystem")?;
    let mut state = match journal_directory.read_file("storage-transaction.json", false) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take(1_048_577).read_to_end(&mut bytes)?;
            serde_json::from_slice::<storage::StorageState>(&bytes)
                .map_err(|_| invalid("storage_transaction_invalid"))?
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => storage::StorageState {
            journal: StorageJournal {
                version: "concord-install-storage-v1".into(),
                plan_hash: journal.state.plan_hash.clone(),
                filesystem_uuid: filesystem_uuid.clone(),
                parent: parent.identity()?,
                backing: None,
                bytes: 17_179_869_184,
                stage: StorageStage::FileIntent,
                sequence: 0,
            },
            binding: None,
            geometry: None,
            mount_target: None,
        },
        Err(error) => return Err(error),
    };
    if state.journal.plan_hash != journal.state.plan_hash
        || state.journal.filesystem_uuid != filesystem_uuid
        || !state.journal.parent.same_object(&parent.identity()?)
    {
        return Err(invalid("storage_journal_identity_changed"));
    }
    state.provision(&parent, &journal_directory, &mountpoint)?;
    let visible = host_files::open_directory(mountpoint_path, 0)?;
    if let Some(receipt) = journal
        .state
        .effects
        .get("mount:workspace:visible")
        .and_then(|effect| effect.receipt.as_ref())
    {
        let expected: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| invalid("workspace_identity_invalid"))?;
        if !expected.same_object(&Identity::read(&visible)?) {
            return Err(invalid("workspace_identity_changed"));
        }
        host_files::verify_owned_label(&visible)?;
    } else {
        host_files::label_owned(&visible)?;
        journal.effect_verified(
            "mount:workspace:visible",
            json!({"identity":Identity::read(&visible)?}),
        )?;
    }
    let identity = parent.identity()?;
    journal.state.identities.insert(
        "workspaceParent".into(),
        format!("{}:{}", identity.device, identity.inode),
    );
    journal.state.identities.insert(
        "filesystemUuid".into(),
        state.journal.filesystem_uuid.clone(),
    );
    journal.persist()?;
    Ok(
        json!({"version":"concord-storage-receipt-v1","stage":state.journal.stage,"filesystemUuid":state.journal.filesystem_uuid,"geometry":state.geometry,"binding":state.binding}),
    )
}

fn mapped_owner(journal: &transaction::Journal<'_>, slot: &Value) -> io::Result<(u32, u32)> {
    let uid = slot["id"]
        .as_str()
        .ok_or_else(|| invalid("slot_plan_invalid"))?;
    if !uid.starts_with("slot-") {
        return Err(invalid("slot_plan_invalid"));
    }
    let uid = journal
        .state
        .identities
        .get("mappedUid1000")
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| invalid("uid_mapping_unverified"))?;
    let gid = journal
        .state
        .identities
        .get("mappedGid1000")
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| invalid("gid_mapping_unverified"))?;
    Ok((uid, gid))
}

fn parse_id_map(bytes: &[u8]) -> io::Result<Vec<(u32, u32, u32)>> {
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("uid_mapping_invalid"))?;
    let mut rows = Vec::new();
    for line in text.lines().take(16) {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.len() != 3 {
            return Err(invalid("uid_mapping_invalid"));
        }
        let row: (u32, u32, u32) = (
            fields[0]
                .parse()
                .map_err(|_| invalid("uid_mapping_invalid"))?,
            fields[1]
                .parse()
                .map_err(|_| invalid("uid_mapping_invalid"))?,
            fields[2]
                .parse()
                .map_err(|_| invalid("uid_mapping_invalid"))?,
        );
        if row.2 == 0 || row.0.checked_add(row.2).is_none() || row.1.checked_add(row.2).is_none() {
            return Err(invalid("uid_mapping_invalid"));
        }
        rows.push(row);
    }
    if rows.is_empty() || text.lines().count() > 16 {
        return Err(invalid("uid_mapping_invalid"));
    }
    Ok(rows)
}

fn mapped_id(rows: &[(u32, u32, u32)], container: u32) -> io::Result<u32> {
    rows.iter()
        .find(|(inside, _, count)| container >= *inside && container - *inside < *count)
        .and_then(|(inside, outside, _)| outside.checked_add(container - inside))
        .ok_or_else(|| invalid("uid_mapping_missing"))
}

fn inspect_rootless_map(
    journal: &mut transaction::Journal<'_>,
    account: &accounts::Account,
) -> io::Result<()> {
    let environment = BTreeMap::from([
        ("HOME".into(), account.home.clone()),
        (
            "XDG_RUNTIME_DIR".into(),
            format!("/run/user/{}", account.uid),
        ),
        (
            "CONTAINERS_CONF".into(),
            "/etc/concord/podman-containers.conf".into(),
        ),
    ]);
    let uid_args = ["unshare".into(), "cat".into(), "/proc/self/uid_map".into()];
    let uid_map = crate::system::run(
        "/usr/bin/podman",
        &uid_args,
        Some((account.uid, account.gid)),
        &environment,
        &[],
    )?;
    let gid_args = ["unshare".into(), "cat".into(), "/proc/self/gid_map".into()];
    let gid_map = crate::system::run(
        "/usr/bin/podman",
        &gid_args,
        Some((account.uid, account.gid)),
        &environment,
        &[],
    )?;
    let uid = parse_id_map(&uid_map)?;
    let gid = parse_id_map(&gid_map)?;
    let uid1000 = mapped_id(&uid, 1000)?;
    let uid1001 = mapped_id(&uid, 1001)?;
    let gid1000 = mapped_id(&gid, 1000)?;
    let gid1001 = mapped_id(&gid, 1001)?;
    for value in [uid1000, uid1001] {
        if value < account.subuid_start || value >= account.subuid_start + account.count {
            return Err(invalid("uid_mapping_outside_subordinates"));
        }
    }
    for value in [gid1000, gid1001] {
        if value < account.subgid_start || value >= account.subgid_start + account.count {
            return Err(invalid("gid_mapping_outside_subordinates"));
        }
    }
    for (key, value) in [
        ("mappedUid1000", uid1000),
        ("mappedUid1001", uid1001),
        ("mappedGid1000", gid1000),
        ("mappedGid1001", gid1001),
    ] {
        let value = value.to_string();
        if journal
            .state
            .identities
            .get(key)
            .is_some_and(|previous| previous != &value)
        {
            return Err(invalid("rootless_mapping_changed"));
        }
        journal.state.identities.insert(key.into(), value);
    }
    journal.state.identities.insert(
        "rootlessUidMap".into(),
        String::from_utf8_lossy(&uid_map).trim().into(),
    );
    journal.state.identities.insert(
        "rootlessGidMap".into(),
        String::from_utf8_lossy(&gid_map).trim().into(),
    );
    journal.persist()
}

fn run_mounts(journal: &mut transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    let account = account(plan)?;
    lifecycle::create_canary(journal)?;
    inspect_rootless_map(journal, &account)?;
    let runtime_root = host_files::owned_directory(journal, "/srv/concord-runner", 0o700)?;
    ensure_service_mountpoint_directory(
        journal,
        "/srv/concord-runner/command-sources",
        account.uid,
        account.gid,
        0o700,
    )?;
    host_files::handoff_directory(
        journal,
        "/srv/concord-runner",
        &runtime_root,
        account.uid,
        account.gid,
    )?;
    let source_root = host_files::owned_directory(journal, "/var/lib/concord/source-store", 0o700)?;
    for name in ["mirrors", "bases", "staging", "state", "locks"] {
        let path = format!("/var/lib/concord/source-store/{name}");
        ensure_service_directory(journal, &path, account.uid, account.gid, 0o700)?;
    }
    for name in ["readiness-probe", "empty-template"] {
        let path = format!("/var/lib/concord/source-store/{name}");
        ensure_service_directory(journal, &path, account.uid, account.gid, 0o700)?;
    }
    host_files::handoff_directory(
        journal,
        "/var/lib/concord/source-store",
        &source_root,
        account.uid,
        account.gid,
    )?;

    let source_store = host_files::open_directory("/var/lib/concord/source-store", account.uid)?;
    let source_target =
        host_files::open_directory("/srv/concord-runner/command-sources", account.uid)?;
    let source_store_identity = Identity::read(&source_store)?;
    let source_target_base = Identity::read(&source_target)?;
    let previous_mount = journal
        .state
        .operations
        .get("mounts")
        .and_then(|operation| operation.receipt.as_ref());
    let recorded_target = previous_mount
        .and_then(|receipt| receipt.get("sourceTargetBase"))
        .and_then(|value| serde_json::from_value::<Identity>(value.clone()).ok())
        .or_else(|| {
            journal
                .state
                .effects
                .get("mount:source-target")
                .and_then(|effect| effect.receipt.as_ref())
                .and_then(|receipt| serde_json::from_value(receipt["identity"].clone()).ok())
        });
    let recorded_target = if let Some(identity) = recorded_target {
        identity
    } else {
        journal.effect_verified(
            "mount:source-target",
            json!({"identity":source_target_base.clone()}),
        )?;
        source_target_base.clone()
    };
    if !source_target_base.same_object(&source_store_identity) {
        if !recorded_target.same_object(&source_target_base) {
            return Err(invalid("source_mount_target_changed"));
        }
        let mount_key = "mount:source-store";
        if !journal.state.effects.contains_key(mount_key) {
            journal.effect_intent(mount_key)?;
        }
        host_files::bind_directory_files(&source_store, &source_target)?;
    }
    let source_target =
        host_files::open_directory("/srv/concord-runner/command-sources", account.uid)?;
    if !Identity::read(&source_target)?.same_object(&source_store_identity) {
        return Err(invalid("source_mount_identity_invalid"));
    }
    journal.effect_verified(
        "mount:source-store",
        json!({"source":source_store_identity,"target":Identity::read(&source_target)?}),
    )?;

    for (name, target) in [
        ("readiness-probe", "readiness-probe"),
        ("nested", "readiness-probe/nested"),
    ] {
        let canary_path = format!("/var/lib/concord/install/concord-pilot/canary/{name}");
        let canary_directory = host_files::open_directory(&canary_path, 0)?;
        let target_directory = host_files::open_relative_directory(&source_target, target)?;
        let canary_identity = Identity::read(&canary_directory)?;
        let target_identity = Identity::read(&target_directory)?;
        if !target_identity.same_object(&canary_identity) {
            let source_directory = if name == "nested" {
                host_files::open_directory(
                    "/var/lib/concord/install/concord-pilot/canary/readiness-probe/nested",
                    0,
                )?
            } else {
                host_files::open_directory(
                    &format!("/var/lib/concord/source-store/{name}"),
                    account.uid,
                )?
            };
            if !target_identity.same_object(&Identity::read(&source_directory)?) {
                return Err(invalid("fixture_mount_target_changed"));
            }
            let key = format!("mount:fixture:{name}");
            if !journal.state.effects.contains_key(&key) {
                journal.effect_intent(&key)?;
            }
            host_files::bind_directory_files(&canary_directory, &target_directory)?;
        }
        let visible = host_files::open_relative_directory(&source_target, target)?;
        if !Identity::read(&visible)?.same_object(&canary_identity) {
            return Err(invalid("canary_mount_identity_changed"));
        }
        journal.effect_verified(
            &format!("mount:fixture:{name}"),
            json!({"source":canary_identity,"target":Identity::read(&visible)?}),
        )?;
    }

    let slots = plan["storage"]["slots"]
        .as_array()
        .ok_or_else(|| invalid("slot_plan_invalid"))?;
    if slots.len() != 4 {
        return Err(invalid("slot_plan_invalid"));
    }
    let filesystem_uuid = journal
        .state
        .identities
        .get("filesystemUuid")
        .cloned()
        .ok_or_else(|| invalid("filesystem_uuid_missing"))?;
    let mut receipts = Vec::new();
    for (index, slot) in slots.iter().enumerate() {
        let slot_id = format!("slot-0{}", index + 1);
        let project = 10001 + index as u32;
        if slot["id"] != slot_id
            || slot["projectId"].as_u64() != Some(u64::from(project))
            || slot["bytes"].as_u64() != Some(1_073_741_824)
        {
            return Err(invalid("slot_plan_invalid"));
        }
        let owner = mapped_owner(journal, slot)?;
        let path = format!("/srv/concord-workspaces/{slot_id}");
        let key = format!("slot:{slot_id}");
        let verified = journal
            .state
            .effects
            .get(&key)
            .is_some_and(|effect| effect.phase == transaction::Phase::Verified);
        let slot_file = host_files::owned_directory(journal, &path, 0o700)?;
        let slot_directory = host_files::operator_directory(&path, slot_file.metadata()?.uid())?;
        if !verified {
            journal.effect_intent(&key)?;
            host_files::assign_project_directory(&slot_directory, project)?;
            host_files::handoff_directory(journal, &path, &slot_file, owner.0, owner.1)?;
            host_files::set_quota_path("/srv/concord-workspaces", &filesystem_uuid, project)?;
        }
        let slot_file = host_files::open_directory(&path, owner.0)?;
        if slot_file.metadata()?.uid() != owner.0
            || slot_file.metadata()?.gid() != owner.1
            || slot_file.metadata()?.mode() & 0o777 != 0o700
        {
            return Err(invalid("slot_owner_changed"));
        }
        let slot_directory = host_files::operator_directory(&path, owner.0)?;
        host_files::verify_project_directory(&slot_directory, project)?;
        host_files::verify_quota_path("/srv/concord-workspaces", &filesystem_uuid, project)?;
        let identity = Identity::read(&slot_file)?;
        journal.effect_verified(
            &key,
            json!({"id":slot_id,"projectId":project,"uid":owner.0,"gid":owner.1,"identity":identity}),
        )?;
        receipts.push(json!({"id":slot_id,"projectId":project,"uid":owner.0,"gid":owner.1,"identity":identity}));
    }
    Ok(
        json!({"version":"concord-mount-receipt-v1","sourceStore":"/var/lib/concord/source-store","source":"/srv/concord-runner/command-sources","sourceStoreIdentity":source_store_identity,"sourceTargetBase":recorded_target,"mappedUid1000":journal.state.identities["mappedUid1000"],"mappedGid1000":journal.state.identities["mappedGid1000"],"slots":receipts}),
    )
}

fn publish_podman_config(journal: &mut transaction::Journal<'_>) -> io::Result<Identity> {
    let hooks = host_files::owned_directory(journal, "/etc/concord/podman-hooks", 0o755)?;
    let _ = hooks;
    host_files::publish_file(
        journal,
        "/etc/concord/podman-containers.conf",
        br#"[containers]
env = []
env_host = false
http_proxy = false
mounts = []
volumes = []
devices = []
default_capabilities = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "NET_BIND_SERVICE", "SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT"]
log_driver = "none"
no_new_privileges = true
read_only = true
read_only_tmpfs = false

[engine]
runtime = "crun"
cgroup_manager = "systemd"
hooks_dir = ["/etc/concord/podman-hooks"]
"#,
        0o644,
        0,
        false,
        false,
    )
}

fn run_configuration(journal: &mut transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    ensure_deployment(journal)?;
    crate::emergency::initialize(journal)?;
    host_files::owned_directory(journal, "/var/lib/concord/app-data", 0o755)?;
    host_files::owned_directory(journal, "/var/lib/concord/acceptance", 0o755)?;
    ensure_service_directory(
        journal,
        "/var/lib/concord/provider-tools",
        plan["host"]["operator"]["uid"]
            .as_u64()
            .ok_or_else(|| invalid("operator_plan_invalid"))? as u32,
        plan["host"]["operator"]["gid"]
            .as_u64()
            .ok_or_else(|| invalid("operator_plan_invalid"))? as u32,
        0o700,
    )?;
    for (role, uid, gid) in [
        ("postgres", 70, 70),
        ("minio", 1000, 1000),
        ("forgejo", 1000, 1000),
    ] {
        ensure_service_directory(
            journal,
            &format!("/var/lib/concord/app-data/{role}"),
            uid,
            gid,
            0o700,
        )?;
    }
    let account = account(plan)?;
    let service_uid = account.uid;
    let podman_config = publish_podman_config(journal)?;
    let units = lifecycle::publish_units(journal, service_uid)?;
    let selinux = lifecycle::publish_selinux(journal, plan)?;
    Ok(
        json!({"version":"concord-configuration-receipt-v1","deployment":DEPLOYMENT,"podmanConfig":podman_config,"units":units,"selinux":selinux}),
    )
}

fn run_secrets(journal: &mut transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    ensure_deployment(journal)?;
    let names = plan["secrets"]
        .as_array()
        .ok_or_else(|| invalid("secret_plan_invalid"))?;
    let mut receipts = Vec::new();
    for name in names {
        let name = name
            .as_str()
            .ok_or_else(|| invalid("secret_name_invalid"))?;
        if provider_secret(name) {
            let status = match secret_value(journal, name, plan) {
                Ok(_) => json!({"status":"available"}),
                Err(error) if error.to_string() == "secret_missing" => {
                    json!({"status":"provider-pending"})
                }
                Err(error) => return Err(error),
            };
            receipts.push(json!({"name":name,"provider":status}));
            continue;
        }
        let (identity, _) = create_or_read_secret(journal, name, plan)?;
        receipts.push(json!({"name":name,"identity":identity}));
    }
    Ok(json!({"version":"concord-secret-receipt-v1","secrets":receipts}))
}

/// Revalidate all independent live facts before the first journaled effect.
pub fn revalidate(plan: &Value, approved: &str, fresh: bool) -> io::Result<std::fs::File> {
    preflight::validate_live(plan, approved, fresh)
}

/// Execute one native host stage. Application/bootstrap stages intentionally
/// remain outside this helper and are exchanged through `rpc` receipts.
pub fn run(journal: &mut transaction::Journal<'_>, plan: &Value, stage: &str) -> io::Result<Value> {
    if !matches!(
        stage,
        "revalidate" | "packages" | "account" | "storage" | "mounts" | "configuration" | "secrets"
    ) {
        return Err(invalid("host_stage_not_native"));
    }
    transaction::validate_plan(plan, &journal.state.plan_hash)?;
    match stage {
        "revalidate" => stage_revalidate(journal),
        "packages" => run_packages(journal, plan),
        "account" => run_account(journal, plan),
        "storage" => run_storage(journal, plan),
        "mounts" => run_mounts(journal, plan),
        "configuration" => run_configuration(journal, plan),
        "secrets" => run_secrets(journal, plan),
        _ => Err(invalid("host_stage_not_native")),
    }
}

pub fn context(journal: &transaction::Journal<'_>, plan: &Value) -> io::Result<Value> {
    transaction::validate_plan(plan, &journal.state.plan_hash)?;
    let mut receipts = Map::new();
    for (name, operation) in &journal.state.operations {
        if let Some(receipt) = &operation.receipt {
            receipts.insert(name.clone(), receipt.clone());
        }
    }
    for (name, effect) in &journal.state.effects {
        if let Some(receipt) = &effect.receipt {
            receipts.insert(format!("effect:{name}"), receipt.clone());
        }
    }
    Ok(json!({
        "version":"concord-host-context-v1",
        "installationId":journal.state.installation_id,
        "sourceHash":journal.state.source_hash,
        "snapshotRoot":format!("{SNAPSHOTS}/{}",journal.state.source_hash),
        "deploymentDir":DEPLOYMENT,
        "identities":journal.state.identities,
        "plan":plan,
        "receipts":receipts
    }))
}

fn artifact_path(name: &str) -> io::Result<(String, u32)> {
    let allowed = match name {
        "pilot.override.yaml"
        | "acceptance-transport.yaml"
        | "pilot.env"
        | "nginx.conf"
        | "runner-pool.json"
        | "minio-policy.json"
        | "minio-results-policy.json"
        | "runtime-request.json"
        | "assessment.json"
        | "activation.json"
        | "service-control.json" => Some(0o644),
        "compose.yaml" | "compose.runner-rootless.yaml" => Some(0o644),
        "maintenance/state.json" => Some(0o640),
        _ => None,
    };
    let mode = allowed.ok_or_else(|| invalid("artifact_name_invalid"))?;
    if name.split('/').any(|part| {
        part.is_empty()
            || part == "."
            || part == ".."
            || !part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    }) {
        return Err(invalid("artifact_name_invalid"));
    }
    Ok((
        if name == "runner-pool.json" {
            "/etc/concord/runner-pool.json".into()
        } else {
            format!("{DEPLOYMENT}/{name}")
        },
        mode,
    ))
}

fn observation_path(name: &str) -> io::Result<String> {
    if !matches!(
        name,
        "live-assessment.json" | "fresh-installation.json" | "fresh-quiescence.json"
    ) {
        return Err(invalid("observation_name_invalid"));
    }
    Ok(format!("{DEPLOYMENT}/{name}"))
}

fn publish_artifact(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    stage: &str,
    data: &Value,
) -> io::Result<Value> {
    ensure_deployment(journal)?;
    let name = text(data, "name")?;
    let content = text(data, "content")?;
    if content.len() > MAX_RPC_BYTES || content.as_bytes().contains(&0) {
        return Err(invalid("artifact_content_invalid"));
    }
    let (path, mode) = artifact_path(name)?;
    if name == "pilot.env"
        && content.lines().any(|line| {
            ["PASSWORD=", "TOKEN=", "SECRET=", "KEY="]
                .iter()
                .any(|needle| line.contains(needle))
                && !line.ends_with("=loaded-from-protected-file")
        })
    {
        return Err(invalid("artifact_secret_material"));
    }
    let retained = if name == "assessment.json" {
        host_files::retained_document(journal, &path)?
    } else {
        None
    };
    let content = if let Some((value, bytes)) = retained {
        crate::artifacts::content(journal, plan, stage, name, &serde_json::to_string(&value)?)?;
        bytes
    } else {
        crate::artifacts::content(journal, plan, stage, name, content)?
    };
    if name == "runtime-request.json" {
        let request: Value = serde_json::from_slice(&content)?;
        let key = format!("runtime-request:{}", transaction::plan_digest(&request)?);
        journal.effect_verified(
            &key,
            json!({"sourceHash":journal.state.source_hash,"request":request}),
        )?;
    }
    let identity = host_files::publish_file(
        journal,
        &path,
        &content,
        mode,
        account(plan)?.gid,
        matches!(
            name,
            "acceptance-transport.yaml" | "runtime-request.json" | "service-control.json"
        ),
        false,
    )?;
    Ok(json!({"name":name,"identity":identity,"secret":false}))
}

fn publish_observation(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    data: &Value,
) -> io::Result<Value> {
    ensure_deployment(journal)?;
    let name = text(data, "name")?;
    let content = text(data, "content")?;
    if content.len() > MAX_RPC_BYTES
        || content.as_bytes().contains(&0)
        || reject_secret_fields(
            &serde_json::from_str(content).map_err(|_| invalid("observation_json_invalid"))?,
        )
    {
        return Err(invalid("observation_content_invalid"));
    }
    let value: Value =
        serde_json::from_str(content).map_err(|_| invalid("observation_json_invalid"))?;
    let path = observation_path(name)?;
    let retained = if name != "live-assessment.json" {
        host_files::retained_document(journal, &path)?
    } else {
        None
    };
    let (published, content) = if let Some((value, bytes)) = retained {
        crate::artifacts::observation(journal, plan, name, &value)?;
        (value, bytes)
    } else {
        let checked = crate::artifacts::observation(journal, plan, name, &value)?;
        let bytes = serde_json::to_vec(&checked)?;
        (checked, bytes)
    };
    let identity = host_files::publish_file(
        journal,
        &path,
        &content,
        0o640,
        account(plan)?.gid,
        name == "live-assessment.json",
        false,
    )?;
    Ok(json!({"name":name,"identity":identity,"secret":false,"value":published}))
}

fn build_images(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    data: &Value,
) -> io::Result<Value> {
    let account = account(plan)?;
    snapshot_source(journal)?;
    let context = data["context"]
        .as_object()
        .ok_or_else(|| invalid("build_context_invalid"))?;
    let mut input = Value::Object(context.clone());
    let object = input.as_object_mut().unwrap();
    object.insert("plan".into(), plan.clone());
    object.insert(
        "installationId".into(),
        json!(journal.state.installation_id),
    );
    object.insert(
        "snapshotRoot".into(),
        json!(format!("{SNAPSHOTS}/{}", journal.state.source_hash)),
    );
    object.insert("sourceHash".into(), json!(journal.state.source_hash));
    object.insert("serviceUid".into(), json!(account.uid));
    object.insert(
        "installation".into(),
        Value::String(journal.state.installation_id.clone()),
    );
    object.insert("uid".into(), Value::from(account.uid));
    object.insert(
        "source".into(),
        Value::String(format!("{SNAPSHOTS}/{}", journal.state.source_hash)),
    );
    let archive_root = format!("{}/image-archives", account.home);
    ensure_root_directory(journal, &account.home)?;
    ensure_service_directory(journal, &archive_root, account.uid, account.gid, 0o700)?;
    object.insert("archiveRoot".into(), Value::String(archive_root.clone()));
    #[cfg(feature = "qualification-guest")]
    object.insert("qualificationRecording".into(), json!(true));
    let input_bytes = serde_json::to_vec(&input)?;
    if input_bytes.len() > MAX_RPC_BYTES {
        return Err(invalid("build_context_too_large"));
    }
    let builder = crate::operator::Operator {
        uid: account.uid,
        gid: account.gid,
        groups: vec![account.gid],
        home: account.home.clone(),
        name: account.name.clone(),
    };
    let source_hash = journal.state.source_hash.clone();
    let manifest = crate::dialogue::run_builder(&builder, &source_hash, input, |kind, data| {
        #[cfg(feature = "qualification-guest")]
        if kind == "qualification-command" {
            crate::guest_authority::event(
                json!({"kind":"invocation","stage":"images","observation":data}),
            )?;
            return Ok(json!({"recorded":true}));
        }
        let key = text(data, "key")?;
        if plan["qualification"]["writeBudgets"][key]["role"] != "build" {
            return Err(invalid("build_budget_scope_invalid"));
        }
        match kind {
            "space" => {
                let path = text(data, "path")?;
                if path != account.home && !path.starts_with(&format!("{}/", account.home)) {
                    return Err(invalid("build_storage_path_invalid"));
                }
                crate::space::check(journal, plan, key, Some(path))
            }
            "space-complete" => crate::space::complete(journal, key),
            _ => Err(invalid("build_rpc_invalid")),
        }
    })?;
    let archives = manifest["archives"]
        .as_object()
        .ok_or_else(|| invalid("build_manifest_invalid"))?;
    let source_directory = host_files::operator_directory(&archive_root, account.uid)?;
    let mut copied = Map::new();
    for target in ["api", "worker", "runner", "web", "command", "browser"] {
        let row = archives
            .get(target)
            .ok_or_else(|| invalid("build_manifest_incomplete"))?;
        let filename = format!("{target}.tar");
        if text(row, "path")? != format!("{archive_root}/{filename}") {
            return Err(invalid("build_archive_path_invalid"));
        }
        let bytes = row["bytes"]
            .as_u64()
            .ok_or_else(|| invalid("build_archive_identity_invalid"))?;
        let digest = text(row, "sha256")?;
        let source =
            host_files::read_owned_file(&source_directory, &filename, (account.uid, account.gid))?;
        let destination = format!("{IMAGE_DIR}/{filename}");
        let budget_key = format!("copy:{target}");
        let already_copied = journal
            .state
            .effects
            .get(&format!("file:{destination}"))
            .is_some_and(|effect| effect.phase == transaction::Phase::Verified);
        if !already_copied {
            crate::space::check(journal, plan, &budget_key, Some(IMAGE_DIR))?;
        }
        let identity = host_files::copy_verified_file(
            journal,
            &source,
            host_files::CopySpec {
                source_owner: account.uid,
                path: &destination,
                bytes,
                sha256: digest,
                mode: 0o640,
                gid: plan["host"]["operator"]["gid"]
                    .as_u64()
                    .ok_or_else(|| invalid("operator_plan_invalid"))? as u32,
            },
        )?;
        if journal
            .state
            .effects
            .contains_key(&format!("write-budget:{budget_key}"))
        {
            crate::space::complete(journal, &budget_key)?;
        }
        copied.insert(
            target.into(),
            json!({"path":destination,"bytes":bytes,"sha256":digest,"identity":identity,"id":row["id"],"name":row["name"],"reference":row["reference"]}),
        );
    }
    let receipt = json!({"version":"concord-image-receipt-v1","archives":copied});
    journal.effect_verified("images:build", receipt.clone())?;
    Ok(receipt)
}

fn publish_secret(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    data: &Value,
) -> io::Result<Value> {
    ensure_deployment(journal)?;
    let name = text(data, "name")?;
    let value = text(data, "value")?;
    if value.is_empty() || value.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return Err(invalid("secret_value_invalid"));
    }
    let (path, uid, gid) = if name.starts_with("services/") {
        if value.len() > 65536 {
            return Err(invalid("service_secret_too_large"));
        }
        let (uid, gid) = if matches!(
            name,
            "services/database-admin"
                | "services/minio-admin-user"
                | "services/minio-admin-password"
                | "services/forgejo-secret-key"
                | "services/forgejo-internal"
                | "services/forgejo-jwt"
        ) {
            raw_service_owner(name, plan)?
        } else {
            validate_service_secret(name, value, plan, &journal.state.installation_id)?
        };
        (format!("{DEPLOYMENT}/{name}"), uid, gid)
    } else {
        if value.len() > 8192 {
            return Err(invalid("secret_value_invalid"));
        }
        let _ = secret_kind(name)?;
        let (uid, gid) = secret_owner(name, &account(plan)?);
        (format!("{DEPLOYMENT}/secrets/{name}"), uid, gid)
    };
    let identity = host_files::publish_file_owned(
        journal,
        &path,
        value.as_bytes(),
        0o600,
        (uid, gid),
        name.starts_with("services/") && name.ends_with(".json"),
        true,
    )?;
    Ok(json!({"name":name,"identity":identity}))
}

fn publish_maintenance(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    data: &Value,
) -> io::Result<Value> {
    ensure_deployment(journal)?;
    let result = crate::maintenance::publish(journal, plan, data)?;
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::maybe_interrupt(&data["state"])?;
    Ok(result)
}

fn reject_secret_fields(value: &Value) -> bool {
    match value {
        Value::Object(object) => object.iter().any(|(key, value)| {
            ["value", "password", "token", "secret", "privateKey"].contains(&key.as_str())
                || reject_secret_fields(value)
        }),
        Value::Array(values) => values.iter().any(reject_secret_fields),
        _ => false,
    }
}

fn rpc_stage_allowed(stage: &str, kind: &str) -> bool {
    match kind {
        "replacement-begin" | "replacement-finish" => stage == "browser_acceptance",
        "space" | "space-complete" => stage == "images",
        "provider-config" => stage == "infrastructure",
        "artifact" => matches!(
            stage,
            "images"
                | "infrastructure"
                | "stores"
                | "bootstrap"
                | "finalize_pool"
                | "quiesce"
                | "activate"
                | "preflight"
                | "ready"
                | "physical_acceptance"
                | "onboarding"
                | "browser_acceptance"
        ),
        "secret" => matches!(
            stage,
            "secrets" | "infrastructure" | "stores" | "onboarding"
        ),
        "read-secret" => matches!(
            stage,
            "secrets"
                | "infrastructure"
                | "stores"
                | "bootstrap"
                | "finalize_pool"
                | "quiesce"
                | "activate"
                | "preflight"
                | "ready"
                | "onboarding"
                | "browser_acceptance"
        ),
        "maintenance" => matches!(
            stage,
            "preflight" | "ready" | "physical_acceptance" | "onboarding" | "browser_acceptance"
        ),
        "build-images" => stage == "images",
        "host-observation" => matches!(
            stage,
            "quiesce" | "activate" | "physical_acceptance" | "browser_acceptance"
        ),
        "identity" | "effect" => true,
        _ => false,
    }
}

pub(crate) fn secret_reply(name: &str, result: io::Result<String>) -> io::Result<Value> {
    match result {
        Ok(value) => Ok(json!({"name":name,"present":true,"value":value})),
        Err(error) if error.to_string() == "secret_missing" => {
            Ok(json!({"name":name,"present":false}))
        }
        Err(error) => Err(error),
    }
}

pub fn rpc(
    journal: &mut transaction::Journal<'_>,
    plan: &Value,
    stage: &str,
    kind: &str,
    data: &Value,
) -> io::Result<Value> {
    transaction::validate_plan(plan, &journal.state.plan_hash)?;
    if data.to_string().len() > MAX_RPC_BYTES
        || stage.is_empty()
        || !transaction::STAGES.contains(&stage)
        || !rpc_stage_allowed(stage, kind)
    {
        return Err(invalid("host_rpc_invalid"));
    }
    match kind {
        "replacement-begin" => crate::replacement::begin(journal, plan),
        "replacement-finish" => {
            crate::replacement::finish(journal, plan, text(data, "key")?, false)
        }
        "space" | "space-complete" => {
            let key = text(data, "key")?;
            if plan["qualification"]["writeBudgets"][key]["role"] != "application"
                || !(key.starts_with("docker-load:") || key.starts_with("docker-pull:"))
            {
                return Err(invalid("application_budget_scope_invalid"));
            }
            if kind == "space" {
                crate::space::check(
                    journal,
                    plan,
                    key,
                    Some(
                        plan["host"]["docker"]["root"]
                            .as_str()
                            .ok_or_else(|| invalid("docker_root_missing"))?,
                    ),
                )
            } else {
                crate::space::complete(journal, key)
            }
        }
        "provider-config" => {
            let content = include_str!("../../../scripts/concord-setup/forgejo.ini");
            if data["name"] != "forgejo.ini" || data["content"] != content {
                return Err(invalid("provider_configuration_changed"));
            }
            ensure_deployment(journal)?;
            let identity = host_files::publish_file_owned(
                journal,
                &format!("{DEPLOYMENT}/services/forgejo.ini"),
                content.as_bytes(),
                0o600,
                (1000, account(plan)?.gid),
                false,
                false,
            )?;
            Ok(json!({"name":"forgejo.ini","identity":identity}))
        }
        "artifact" => publish_artifact(journal, plan, stage, data),
        "secret" => publish_secret(journal, plan, data),
        "host-observation" => publish_observation(journal, plan, data),
        "read-secret" => {
            let name = text(data, "name")?;
            secret_reply(name, secret_value(journal, name, plan))
        }
        "identity" => {
            let name = text(data, "name")?;
            if name.len() > 128
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
            {
                return Err(invalid("identity_name_invalid"));
            }
            Ok(json!({"name":name,"value":journal.identity(name)?}))
        }
        "build-images" if stage == "images" => build_images(journal, plan, data),
        "maintenance" => publish_maintenance(journal, plan, data),
        "effect" => {
            if reject_secret_fields(data) {
                return Err(invalid("effect_secret_material"));
            }
            let key = text(data, "key")?;
            if key.is_empty()
                || key.len() > 128
                || !key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b":_-/.".contains(&byte))
            {
                return Err(invalid("effect_key_invalid"));
            }
            match text(data, "phase")? {
                "intent" => {
                    journal.effect_intent(key)?;
                    Ok(json!({"key":key,"phase":"intent"}))
                }
                "verified" => {
                    let receipt = data
                        .get("receipt")
                        .cloned()
                        .ok_or_else(|| invalid("effect_receipt_missing"))?;
                    journal.effect_verified(key, receipt.clone())?;
                    Ok(json!({"key":key,"phase":"verified","receipt":receipt}))
                }
                _ => Err(invalid("effect_phase_invalid")),
            }
        }
        _ => Err(invalid("host_rpc_kind_invalid")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_publications_keep_provider_files_out_of_generic_artifacts() {
        assert!(artifact_path("services/forgejo.ini").is_err());
        assert_eq!(artifact_path("pilot.env").unwrap().1, 0o644);
    }

    #[test]
    fn rpc_operations_are_bound_to_their_native_stage() {
        assert!(rpc_stage_allowed("images", "build-images"));
        assert!(rpc_stage_allowed("physical_acceptance", "maintenance"));
        assert!(rpc_stage_allowed("infrastructure", "secret"));
        assert!(!rpc_stage_allowed("account", "secret"));
        assert!(!rpc_stage_allowed("images", "build-images-not-real"));
    }
}
