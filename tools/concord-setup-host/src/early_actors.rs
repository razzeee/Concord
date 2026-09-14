//! Durable stop authority available before the final service-control artifact.
use crate::{
    installed, refused, system,
    transaction::{Journal, Phase},
};
use serde_json::{json, Value};
use std::{collections::BTreeMap, io};

fn inspect(plan: &Value, id: &str) -> io::Result<Value> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(refused("early_actor_id_invalid"));
    }
    let operator = serde_json::from_value(plan["host"]["operator"].clone())
        .map_err(|_| refused("early_actor_operator_invalid"))?;
    let endpoint = plan["deployment"]["docker"]["endpoint"]
        .as_str()
        .ok_or_else(|| refused("early_actor_endpoint_invalid"))?;
    let info: Value = serde_json::from_slice(&system::run_operator(
        "/usr/bin/docker",
        &[
            "--host".into(),
            endpoint.into(),
            "info".into(),
            "--format".into(),
            "{{json .}}".into(),
        ],
        &operator,
        &BTreeMap::new(),
        &[],
    )?)
    .map_err(|_| refused("early_actor_daemon_invalid"))?;
    if info["ID"] != plan["deployment"]["docker"]["id"] {
        return Err(refused("early_actor_daemon_changed"));
    }
    let rows: Value = serde_json::from_slice(&system::run_operator(
        "/usr/bin/docker",
        &[
            "--host".into(),
            endpoint.into(),
            "container".into(),
            "inspect".into(),
            id.into(),
        ],
        &operator,
        &BTreeMap::new(),
        &[],
    )?)
    .map_err(|_| refused("early_actor_inspection_invalid"))?;
    if rows.as_array().is_none_or(|rows| rows.len() != 1) || rows[0]["Id"] != id {
        return Err(refused("early_actor_changed"));
    }
    Ok(rows[0].clone())
}
fn projection(row: &Value, installation: &str) -> io::Result<Value> {
    let user = row["Config"]["User"]
        .as_str()
        .ok_or_else(|| refused("early_actor_user_invalid"))?;
    let ids = user
        .split(':')
        .map(str::parse::<u32>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| refused("early_actor_user_invalid"))?;
    if ids.len() != 2
        || ids.contains(&0)
        || row["Config"]["Labels"]["concord.installation"] != installation
        || row["Config"]["Labels"]["com.docker.compose.project"] != "concord-pilot"
        || row["HostConfig"]["Privileged"] != false
        || row["HostConfig"]["AutoRemove"] == true
        || row["HostConfig"]["RestartPolicy"]["Name"] != "no"
    {
        return Err(refused("early_actor_ownership_invalid"));
    }
    let configuration = crate::transaction::plan_digest(
        &json!({"image":row["Image"],"user":row["Config"]["User"],"labels":row["Config"]["Labels"],"command":row["Config"]["Cmd"],"entrypoint":row["Config"]["Entrypoint"],"environment":row["Config"]["Env"],"host":row["HostConfig"],"mounts":row["Mounts"]}),
    )?;
    Ok(
        json!({"id":row["Id"],"image":row["Image"],"user":user,"service":row["Config"]["Labels"]["com.docker.compose.service"],"configurationHash":configuration}),
    )
}
pub fn record(
    journal: &mut Journal<'_>,
    plan: &Value,
    data: &Value,
    retire: bool,
) -> io::Result<Value> {
    if data.as_object().is_none_or(|o| o.len() != 1) {
        return Err(refused("early_actor_request_invalid"));
    }
    let id = data["id"]
        .as_str()
        .ok_or_else(|| refused("early_actor_id_invalid"))?;
    if !retire {
        crate::emergency::require_open(&journal.state.installation_id)?;
    }
    let row = inspect(plan, id)?;
    let actor = projection(&row, &journal.state.installation_id)?;
    let key = format!("early-actor:{id}");
    let previous = journal
        .state
        .effects
        .get(&key)
        .and_then(|e| e.receipt.as_ref());
    if let Some(p) = previous {
        if p["actor"] != actor || p["retired"] == true && !retire {
            return Err(refused("early_actor_changed"));
        }
    } else if !retire
        && (row["State"]["Status"] != "created"
            || row["State"]["Running"] != false
            || row["State"]["Pid"] != 0)
    {
        return Err(refused("early_actor_started_before_receipt"));
    }
    if retire && (row["State"]["Running"] != false || row["State"]["Pid"] != 0) {
        return Err(refused("early_actor_not_stopped"));
    }
    journal.effect_verified(
        &key,
        json!({"kind":"early-container","actor":actor,"retired":retire}),
    )?;
    if !retire {
        #[cfg(feature = "qualification-guest")]
        crate::boot_measurement::before_start(plan, &[id.into()])?;
        crate::emergency::require_open(&journal.state.installation_id)?;
    }
    Ok(json!({"id":id,"recorded":!retire,"retired":retire}))
}
pub fn operation(
    journal: &mut Journal<'_>,
    plan: &Value,
    data: &Value,
    complete: bool,
) -> io::Result<Value> {
    let id = data["id"]
        .as_str()
        .ok_or_else(|| refused("daemon_operation_invalid"))?;
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(refused("daemon_operation_invalid"));
    }
    let key = format!("daemon-operation:{id}");
    if complete {
        if data.as_object().is_none_or(|o| o.len() != 1)
            || !journal.state.effects.contains_key(&key)
        {
            return Err(refused("daemon_operation_missing"));
        }
        journal.effect_verified(
            &key,
            json!({"completed":true,"daemonId":plan["deployment"]["docker"]["id"]}),
        )?;
    } else {
        crate::emergency::require_open(&journal.state.installation_id)?;
        if data.as_object().is_none_or(|o| o.len() != 3)
            || ![
                "compose-create",
                "create",
                "run",
                "load",
                "pull",
                "start",
                "stop",
                "rm",
                "exec",
            ]
            .iter()
            .any(|s| data["kind"] == *s)
            || data["requestHash"]
                .as_str()
                .is_none_or(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(refused("daemon_operation_invalid"));
        }
        journal.effect_intent_recorded(
            &key,
            json!({"request":data,"daemonId":plan["deployment"]["docker"]["id"]}),
        )?;
        crate::emergency::require_open(&journal.state.installation_id)?;
    }
    Ok(json!({"recorded":true,"completed":complete}))
}
pub fn stop_control(journal: &Journal<'_>, plan: &Value) -> io::Result<Value> {
    let directory = crate::host_files::root_directory("/etc/concord/deployments/concord-pilot")?;
    let base = match installed::read_json(&directory, "service-control.json") {
        Ok(v) => Some(v),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let actors = journal
        .state
        .effects
        .values()
        .filter_map(|e| e.receipt.as_ref())
        .filter(|r| r["kind"] == "early-container" && r["retired"] == false)
        .map(|r| r["actor"].clone())
        .collect::<Vec<_>>();
    merge_control(
        base,
        &journal.state.installation_id,
        &journal.state.source_hash,
        &plan["deployment"]["docker"],
        actors,
    )
}
pub fn start_service(
    journal: &mut Journal<'_>,
    plan: &Value,
    operator: &crate::operator::Operator,
    action: crate::operator::ServiceAction,
    control: Value,
) -> io::Result<Value> {
    if !matches!(
        action,
        crate::operator::ServiceAction::StartInfrastructure
            | crate::operator::ServiceAction::StartRunner
            | crate::operator::ServiceAction::StartApplication
    ) || control["installationId"] != journal.state.installation_id
        || control["sourceHash"] != journal.state.source_hash
        || control["endpoint"] != plan["deployment"]["docker"]["endpoint"]
        || control["daemonId"] != plan["deployment"]["docker"]["id"]
    {
        return Err(refused("service_start_scope_invalid"));
    }
    #[cfg(feature = "qualification-guest")]
    crate::boot_measurement::before_start(
        plan,
        &control["containers"]
            .as_array()
            .ok_or_else(|| refused("service_start_actors_missing"))?
            .iter()
            .map(|r| r["id"].as_str().unwrap_or("").to_string())
            .collect::<Vec<_>>(),
    )?;
    let nonce = std::fs::read_to_string("/proc/sys/kernel/random/uuid")?;
    let key = format!("daemon-operation:{}", nonce.trim());
    journal.effect_intent_recorded(
        &key,
        json!({"kind":"service-start","action":serde_json::to_value(&action)?,"control":control}),
    )?;
    let result =
        crate::operator::service_task(operator, &journal.state.source_hash, action, control)?;
    journal.effect_verified(&key, json!({"completed":true,"result":result}))?;
    Ok(result)
}
fn merge_control(
    base: Option<Value>,
    installation: &str,
    source: &str,
    docker: &Value,
    actors: Vec<Value>,
) -> io::Result<Value> {
    let mut control=base.unwrap_or_else(||json!({"version":"concord-service-control-v1","installationId":installation,"sourceHash":source,"endpoint":docker["endpoint"],"daemonId":docker["id"],"containers":[]}));
    if control["version"] != "concord-service-control-v1"
        || control["installationId"] != installation
        || control["sourceHash"] != source
        || control["endpoint"] != docker["endpoint"]
        || control["daemonId"] != docker["id"]
    {
        return Err(refused("stop_manifest_changed"));
    }
    let rows = control["containers"]
        .as_array_mut()
        .ok_or_else(|| refused("stop_manifest_changed"))?;
    for actor in actors {
        if let Some(existing) = rows.iter().find(|x| x["id"] == actor["id"]) {
            if existing != &actor {
                return Err(refused("stop_actor_changed"));
            }
        } else {
            rows.push(actor);
        }
    }
    Ok(control)
}
pub fn unsettled(journal: &Journal<'_>) -> Vec<String> {
    let mut pending = journal
        .state
        .effects
        .iter()
        .filter(|(k, v)| {
            v.phase != Phase::Verified
                && (k.starts_with("daemon-operation:")
                    || k.starts_with("write-budget:") && *k != "write-budget:application-data")
        })
        .map(|(k, _)| k.clone())
        .collect::<Vec<_>>();
    for stage in ["bootstrap", "preflight", "ready", "physical_acceptance"] {
        if journal
            .state
            .operations
            .get(stage)
            .is_some_and(|op| op.phase != Phase::Verified)
        {
            pending.push(format!("runtime-stage:{stage}"));
        }
    }
    if let Some(acceptance) = journal.state.acceptance.as_ref().filter(|a| !a.complete) {
        pending.push(format!("runtime-acceptance:{}", acceptance.id));
    }
    pending
}
pub fn stop_acknowledgement(actors: Value, pending: Vec<String>) -> Value {
    let stopped = actors["ok"] == true && pending.is_empty();
    json!({"ok":stopped,"boundedFailure":stopped,"actors":actors,"unsettledOperations":pending})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn early_inventory_does_not_need_final_service_control() {
        let actor = json!({"id":"a","image":"b","user":"70:70","service":"postgres","configurationHash":"c"});
        let control = merge_control(
            None,
            "installation",
            "source",
            &json!({"endpoint":"unix:///run/docker.sock","id":"daemon"}),
            vec![actor.clone()],
        )
        .unwrap();
        assert_eq!(control["containers"], json!([actor]));
    }
    #[test]
    fn client_exit_or_container_stop_cannot_hide_pending_daemon_writes() {
        let result = stop_acknowledgement(
            json!({"ok":true,"stopped":["own"]}),
            vec!["daemon-operation:load".into()],
        );
        assert_eq!(result["boundedFailure"], false);
        assert_eq!(
            stop_acknowledgement(json!({"ok":false}), vec![])["ok"],
            false
        );
        assert_eq!(stop_acknowledgement(json!({"ok":true}), vec![])["ok"], true);
    }
}
