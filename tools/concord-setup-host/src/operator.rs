use crate::{refused, system, Directory};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Operator {
    pub uid: u32,
    pub gid: u32,
    pub groups: Vec<u32>,
    pub home: String,
    pub name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceAction {
    Inspect,
    VerifyReady,
    StartRunner,
    StartInfrastructure,
    StartApplication,
    Stop,
}

pub fn service_task(
    operator: &Operator,
    snapshot_hash: &str,
    action: ServiceAction,
    configuration: Value,
) -> io::Result<Value> {
    if snapshot_hash.len() != 64
        || !snapshot_hash.bytes().all(|c| c.is_ascii_hexdigit())
        || !operator.home.starts_with('/')
        || operator.home.contains('\0')
    {
        return Err(refused("operator_task_identity_invalid"));
    }
    let snapshot = Directory::root()?
        .open("usr")?
        .open("local")?
        .open("libexec")?
        .open("concord-setup")?
        .open(snapshot_hash)?;
    snapshot
        .open("scripts")?
        .open("concord-setup")?
        .read_file("pilot-service.mjs", false)?;
    let environment = BTreeMap::from([
        ("HOME".into(), operator.home.clone()),
        (
            "DOCKER_CONFIG".into(),
            "/etc/concord/deployments/concord-pilot/docker-client".into(),
        ),
    ]);
    let input =
        serde_json::to_vec(&serde_json::json!({"action":action,"configuration":configuration}))?;
    let output=system::run_operator("/usr/bin/node",&[format!("/usr/local/libexec/concord-setup/{snapshot_hash}/scripts/concord-setup/pilot-service.mjs")],operator,&environment,&input)?;
    serde_json::from_slice(&output).map_err(|_| refused("operator_task_output_invalid"))
}
