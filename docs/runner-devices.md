# Pair a Personal or Organization runner on Linux

Configured Instance runners need no pairing. To register a separate device, run these commands from a Werkli checkout with dependencies installed:

```sh
pnpm --filter @werkli/agents... build
node scripts/personal-runner.mjs pair https://werkli.example.org "Linux laptop"
```

Use your installation's HTTPS origin. Open the link printed by the CLI or choose **Account settings** then **Runners**. Enter the pairing code within five minutes. Check the device ID against the CLI output. The CLI connects outbound over WebSocket and falls back to HTTPS if the proxy blocks upgrades. Pairing establishes connectivity only.

For an Organization runner, an Admin or Owner selects the organization under **Runner owner** before pairing. Select **Grant access** beside each workspace that can use the device. Other Admins and Owners can manage it after the registrant leaves. Before you remove access, check the listed Schedules with active Runs. You can only see Schedule names in workspaces you can read.

To reconnect, run `node scripts/personal-runner.mjs connect RUNNER_ID` as the same Linux user. The CLI uses `secret-tool` with the session keyring when available. On a headless machine without a session bus or `secret-tool`, it stores the key in a private file under `$XDG_STATE_HOME/werkli/runners` or `~/.local/state/werkli/runners`. Keep the key on that device. If you lose the key, revoke the device in Account settings and pair again.

## Upgrade the Linux CLI

Install version `3` before any later signed release if your CLI reports `concord-personal-runner`. Version 3 supports the old installer's release check. After installation, `--version` reports `werkli-personal-runner` and protocol `1`.

Back up both `concord/runners` and `werkli/runners` under your state directory if they exist. Reconnect existing devices with the same ID. The CLI keeps their keyring attributes, outbox, journals and worktrees under the original identity. Leave those files in place. New pairings use `werkli/runners` and the `werkli-origin` and `werkli-runner` keyring attributes.

For Structured questions, upgrade the API, contracts, agents and CLI together. Stop new turns and let the CLI finish sending results. Stop the CLI and API. Back up PostgreSQL, the API's Workbench journals and each device's state directory at the same recovery point. Keep the SQLite outbox and the device's Pi Durable journals together.

Apply migration `0061_runner_questions` on the server. On each device, install the matching checkout and dependencies, then run `pnpm --filter @werkli/agents... build`. This builds the contracts too. A signed script upgrade alone cannot update those packages. Start the API and reconnect the same device with its original model. If you need to roll back the coordinated upgrade, stop both processes and restore the matching software and backups together. Check for work since the backup before restoring. Never replay a turn with an uncertain outcome.

Stop the CLI and keep a copy of the working `scripts/personal-runner.mjs`. Obtain the release publisher's Ed25519 public key through a trusted channel independent of the download. Save it as `scripts/personal-runner.pub` in PEM format. Keep the checkout writable only by trusted operators.

Run `node scripts/personal-runner.mjs --version` to see the installed release number and protocol. To pin that release, put its integer version alone in `scripts/personal-runner.pin`. Change the pin to the intended release number before upgrading, or remove the file to allow any newer compatible release. The CLI never checks for updates on its own.

Keep the downloaded script outside the checkout with its raw Ed25519 signature alongside it. For `release.mjs`, the publisher signs the exact script bytes and names the signature `release.mjs.sig`.

```sh
node scripts/personal-runner.mjs upgrade /path/to/release.mjs
node scripts/personal-runner.mjs connect RUNNER_ID
```

The CLI verifies the signature before it runs the staged script with `--version`. It replaces the installed file in one rename only if the new Linux Personal runner starts, speaks the installed protocol and passes the version checks. If an interruption leaves `scripts/.personal-runner-next.mjs`, confirm no upgrade is running before removing that file. After a rejection, reconnect with the existing CLI.

To roll back to version 2, stop the CLI and restore the saved script and previous pin. Reconnect only devices paired before the upgrade, using their original IDs. For devices paired with version 3, keep the `werkli/runners` directory and keyring entries intact. Reconnect them with version 3 or later when the matching server is available.

## Limit new work

Apply migration `0063_runner_capacity` and update the API first. Finish any checkouts started with an older CLI. Install the matching checkout and dependencies on the device and run `pnpm --filter @werkli/agents... build` before you save limits or pause the device. Older clients cannot confirm when a checkout finishes, so Werkli refuses their checkout requests once you set limits.

In Account settings, select **Edit limits** on a Personal or Organization runner. Set the daily window in UTC. For example, 22 to 6 allows new work overnight. **Pause** stops new work until you select **Resume**. Active jobs can still finish and report results.

Werkli reserves CPU, memory and disk for each active checkout or model turn. The CLI checks local resources before it starts. These checks govern admission. They do not cap a running process or account for disk space that completed checkouts still occupy.

If a result cannot reach Werkli, reconnect the same device with its original state directory. The CLI resends saved results. A disconnect alone never frees a slot. If the device lost its state, check the original work before retiring the device. Do not retry an uncertain operation.

## Prepare a local worktree

In Account settings, choose a workspace under Runners. For a Personal runner, select **Share** on your device and grant access to one member by email or to the entire workspace. Grant yourself access if you plan to use your own device. Participants still need Workbench and repository access.

Choose **Prefer** on a trusted device, then **Request worktree**. Give the displayed command to the device owner. The owner keeps the CLI connected and runs the command in another terminal with the path to a local checkout. The request expires after five minutes. A new request replaces the previous one.

The CLI prints the path to a separate, shallow checkout of the committed `HEAD` under the device's state directory. Staged edits, unstaged changes and untracked files stay in the original checkout. The owner supplies the path locally. Werkli receives neither the path nor the files. This step prepares a working copy without starting a Workbench turn.

**Remove access** cancels pending requests for that grant. **Clear preference** clears your choice for that workspace. Neither deletes local copies. If preparation fails, check Git and free space, inspect any partial copy and request a new worktree. If the device lacks worktree support, follow the [upgrade instructions](#upgrade-the-linux-cli) and reconnect with the same device ID.

## Run a read-only Workbench turn

On the device, choose an OpenAI-compatible Chat Completions endpoint and the model name used by the enabled Workbench agent profile. For example:

```sh
WERKLI_RUNNER_MODEL=local-code \
WERKLI_RUNNER_MODEL_URL=http://127.0.0.1:8080/v1 \
node scripts/personal-runner.mjs connect RUNNER_ID
```

For a provider, use an HTTPS base URL and supply `WERKLI_RUNNER_MODEL_KEY` through the device's secret manager. Leave it unset for a local model that needs no key. The CLI sends the key only to the configured endpoint and refuses redirects. The profile needs no provider credential in Werkli for these turns.

Grant access and choose **Prefer** before starting a new Workbench thread in supervised mode. The device receives conversation text, including files you mention with `@`, and sends it to the model you configured. Grant access only to participants who may use that model and incur its costs. A Personal runner can return text or ask a Structured question. An Organization runner returns text only. Neither can edit files, run commands or launch previews. ACP uses the same Workbench API and permissions.

Migration `0057_runner_turns` leaves existing threads on their original executor. Clearing a preference affects new threads only. If the device goes offline, reconnect the same ID with the matching model. Check access before continuing. Keep the API process that owns the Workbench session and the device connection together. The API host keeps its own Workbench journal and the repository copy used for mentions. Answering a Structured question also requires the original grant and matching journal on the Personal runner. If the journal is missing, you can still read synchronized history. The separate checkout from **Request worktree** stays private to the device.
