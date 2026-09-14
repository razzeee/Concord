use concord_setup_host::{receive, send};
use serde::Deserialize;
use std::io;

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Apply {
        sequence: u64,
        plan_hash: String,
        plan: serde_json::Value,
    },
    Resume {
        sequence: u64,
        plan_hash: String,
        #[serde(default)]
        stop_generation: Option<u64>,
    },
    Inspect {
        sequence: u64,
        plan_hash: String,
        plan: serde_json::Value,
    },
    Status {
        sequence: u64,
        plan_hash: String,
    },
    Verify {
        sequence: u64,
        plan_hash: String,
        level: String,
    },
}

fn main() {
    if let Err(error) = execute() {
        eprintln!(
            "{}",
            if error.to_string() == "request_binding_invalid" {
                "request_binding_invalid"
            } else {
                "concord_setup_host_refused"
            }
        );
        std::process::exit(3);
    }
}

fn execute() -> io::Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.first().map(String::as_str) == Some("--unit") {
        if args.len() != 2 || unsafe { libc::geteuid() } != 0 {
            return Err(io::Error::other("unit_invocation_invalid"));
        }
        let result = concord_setup_host::lifecycle::unit(&args[1])?;
        println!("{}", serde_json::to_string(&result)?);
        return Ok(());
    }
    let value: serde_json::Value = receive(&mut io::stdin().lock())?;
    if args.len() != 2 || concord_setup_host::transaction::plan_digest(&value)? != args[1] {
        return Err(io::Error::other("request_binding_invalid"));
    }
    let request: Request =
        serde_json::from_value(value).map_err(|_| io::Error::other("request_invalid"))?;
    let (sequence, plan_hash) = match &request {
        Request::Inspect {
            sequence,
            plan_hash,
            ..
        }
        | Request::Status {
            sequence,
            plan_hash,
        }
        | Request::Verify {
            sequence,
            plan_hash,
            ..
        }
        | Request::Apply {
            sequence,
            plan_hash,
            ..
        }
        | Request::Resume {
            sequence,
            plan_hash,
            ..
        } => (*sequence, plan_hash.clone()),
    };
    if sequence != 0
        || std::env::args().nth(1).as_deref() != Some(plan_hash.as_str())
        || plan_hash.len() != 64
        || !plan_hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "inspection_binding_invalid",
        ));
    }
    match request {
        Request::Apply { plan, .. } => {
            return send(
                &mut io::stdout().lock(),
                &concord_setup_host::driver::apply(plan, &plan_hash)?,
            )
        }
        Request::Resume {
            stop_generation, ..
        } => {
            return send(
                &mut io::stdout().lock(),
                &concord_setup_host::driver::resume(&plan_hash, stop_generation)?,
            )
        }
        Request::Status { .. } => {
            let status = concord_setup_host::installed::status()?;
            if status["planHash"] != plan_hash {
                return Err(io::Error::other("retained_plan_binding_changed"));
            }
            return send(&mut io::stdout().lock(), &status);
        }
        Request::Verify { level, .. } => {
            if level == "acceptance" {
                return send(
                    &mut io::stdout().lock(),
                    &concord_setup_host::driver::acceptance(&plan_hash)?,
                );
            }
            if !["installed", "ready"].contains(&level.as_str()) {
                return Err(io::Error::other("verification_level_invalid"));
            }
            return send(
                &mut io::stdout().lock(),
                &concord_setup_host::installed::verify(&plan_hash, level == "ready")?,
            );
        }
        Request::Inspect { plan, .. } => {
            return send(
                &mut io::stdout().lock(),
                &concord_setup_host::inspection::inspect_plan(&plan, &plan_hash)?,
            )
        }
    }
}
