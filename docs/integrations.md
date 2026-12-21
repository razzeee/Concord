# Configure integrations

## Automatic workspace sources

To give each new workspace private context and application repositories:

1. Create a dedicated Forgejo service account that can create private repositories, write contents, and manage webhooks.
2. Set `PROVISIONING_FORGEJO_TOKEN` in `.env`. With a token, Compose defaults `PROVISIONING_FORGEJO_URL` to `http://forgejo:3000`. Outside Compose, set the URL on the API and the worker.
3. Set `PUBLIC_API_URL` to an address Forgejo can reach. Allow that host in Forgejo's webhook settings.
4. Apply the settings before creating the workspace. In Compose, run `docker compose up -d --force-recreate api worker`. Older workspaces keep their existing setup.

If provisioning fails, restore Forgejo access and restart the worker. A signed-in admin can then send `POST /api/system/workspaces/:workspaceId/provisioning/retry`. Werkli resumes setup with the same repositories.

Werkli keeps ownership of the repositories it creates. A workspace owner can connect one additional Git host account and select multiple repositories from that account. When an owner replaces a repository, Werkli switches the active source after a successful sync. Supply a credential for a private replacement even if its URL matches the original.

In Sources, use **Add application repository** to connect another codebase. Each repository has its own description and pinned revision. Workbench threads share one context repository. Each thread uses one application repository. Schedules and the Code and Delivery views use the primary application.

To set a story's default, choose **Target repository** in its draft and publish the change. Workbench uses the target from the published revision you open. You can override it for one thread. Stories without a target use the primary application. If the target is no longer connected, choose a replacement before starting.

The retired `POST /api/workspaces/:workspaceId/stories/implement` endpoint returns `410 Gone`. To implement a published story, send a request like this to `POST /api/workspaces/:workspaceId/workbench/threads`. Use the story's path and published commit:

```json
{
  "storyPath": "context/product/stories/receipts.md",
  "storyRevision": "0123456789abcdef0123456789abcdef01234567",
  "prompt": "Implement the receipts story and verify its acceptance criteria."
}
```

The old endpoint always used the primary application. To keep that behavior, include its connection ID as `repositoryId`. Otherwise, Workbench uses the story's target repository when one is set. Without `prompt`, the thread waits for your first message. Review the changes in the thread and use **Push PR**. Existing pull requests keep their story links.

## Penpot

For the bundled instance, download [penpot-security-headers.conf](../scripts/penpot-security-headers.conf) from the same commit as `compose.yaml`. Save it under `scripts/` next to `compose.yaml` before starting the profile.

The installer generates `PENPOT_DB_PASSWORD` and `PENPOT_SECRET_KEY`. For a new Penpot database on an older installation, generate each separately with `openssl rand -hex 32`. Keep existing values on upgrade. The bundled profile expects local HTTP. Keep it on loopback.

1. Enable the workspace's Design capability.
2. For the bundled Penpot 2.19.5 instance, run `docker compose --profile penpot up -d`. Compose sets `PENPOT_BASE_URL` to `http://penpot-frontend:8080`. In **Design**, choose **Connect built-in Penpot** to provision a project and starter file. For an external instance, open **Sources** and find **Penpot connection** under **Design studio**. Enter the connection details, personal access token, and file UUIDs.
3. Use a callback address that Penpot can reach. The bundled instance already allows `api`, the host in the default `PUBLIC_API_URL`. For a custom address, set `PUBLIC_API_URL` in Werkli and allow its exact hostname in the Penpot backend's `PENPOT_SSRF_ALLOWED_HOSTS`. For bundled Penpot, change that setting on `penpot-backend` in a Compose override. Compose sets it directly, so changing `.env` alone has no effect. Recreate `api`, `worker`, and `penpot-backend` with the override and the `penpot` profile.
4. To receive updates between five-minute polls, open **Penpot connection** in **Sources** and choose **Generate new callback URL**. Add the URL as an active JSON webhook in Penpot's team settings.

Treat the callback URL as a bearer secret. Penpot sends neither signatures nor delivery IDs. Rotating the URL or saving the connection invalidates the previous URL. Use HTTPS outside a local network. Werkli and the bundled Nginx redact callback paths from access logs. Nginx also suppresses error logs for callback locations. Configure external proxies and log collectors to do the same.

Werkli imports files, boards, flows, local components, and saved versions. You can link boards to stories and generate or revise story mockups. Imports exclude linked libraries and PNG or SVG previews. See [Penpot live acceptance](penpot.md) for the import and recovery checks.

## GitHub sign-in

Register a dedicated GitHub OAuth app with the callback `https://<werkli-host>/api/auth/github/callback`. Exclude callback query strings from proxy logs. Set `WEB_ORIGIN` to the public HTTPS origin, set `COOKIE_SECURE=true` and supply `GITHUB_SIGN_IN_CLIENT_ID` and `GITHUB_SIGN_IN_CLIENT_SECRET` to the API. Apply migrations and restart the API.

Sign in to Werkli first. In **Account settings**, choose **Link GitHub** and confirm the GitHub account to use. Werkli requests only `read:user` and matches the numeric GitHub ID. It does not create accounts, match email addresses or authorize repositories. To unlink GitHub, keep a local password or a linked identity with the active OpenID Connect provider.

## Single sign-on

Register Werkli as a confidential OpenID Connect client. Use authorization code flow, S256 PKCE, `client_secret_basic`, and RS256 ID tokens. Set the redirect URI to `https://<werkli-host>/api/auth/oidc/callback`. Exclude callback query strings from reverse proxy logs.

Set `WEB_ORIGIN` to the public HTTPS origin and `COOKIE_SECURE=true`. Configure the provider in **Admin > Authentication**. Alternatively, set `OIDC_ISSUER`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET` in the API environment, apply migrations, and restart the API.

Choose how users get access:

- **Existing account.** In **Admin > Users**, link the provider's exact issuer and client-specific subject to the Werkli user. Environment-configured providers require this link. Werkli never matches existing users by email. You can also create the link in `psql`:

  ```sql
  INSERT INTO oidc_identities (issuer, subject, user_id)
  VALUES ('https://identity.example.org', 'provider-subject', '00000000-0000-4000-8000-000000000001');
  ```

- **New account at first sign-in.** Enable just-in-time creation in **Authentication**. You can restrict email domains. The provider must return `email_verified: true`. New users have no admin privileges. A workspace admin must grant workspace access.

Delete the identity link to prevent future sign-ins with that identity. Password login stays available. Signing out ends only the Werkli session.

## AgentsView

Set `AGENTSVIEW_WORKSPACE_ID` to the workspace UUID and `AGENTSVIEW_AUTH_TOKEN` to a random hex secret. Start Compose with `--profile agentsview`. The web proxy at `/agentsview/` requires workspace membership. Each workspace has its own index.

## Private model discovery

In the API environment, set `WERKLI_MODEL_DISCOVERY_ALLOWED_PRIVATE_HOSTS` to a comma-separated list such as `llm.internal,192.168.1.15`. Compose reads this setting from `.env`. Discovery also permits loopback endpoints and `host.docker.internal`. On Linux Docker Engine, configure a host gateway mapping for the API container if you use that hostname.

## Workbench web search

Workbench can search the web through your SearXNG instance without an API key. SearXNG forwards queries to the search engines you configure.

1. Add `json` to `search.formats` in SearXNG's `settings.yml` and restart SearXNG.
2. Set `WERKLI_SEARXNG_URL` to the base URL the Werkli API can reach. For example, use `http://searxng:8080` if both services share a network. Omit `/search`.
3. Restart the API. If you set the URL in the Compose `.env` file, run `docker compose up -d api`.
4. In **Workspace settings > Web search**, check the endpoint and choose **Enable search**.

The upgrade disables web search and deletes stored Tavily keys and scheduled search approvals. After you enable search, approve each affected Schedule's queries again.

## Workbench public fetch

A participant can approve a single public HTTPS URL or a batch of up to three exact URLs. Each URL counts toward the fetch rate limit. To limit destinations, set `WERKLI_WEB_FETCH_ALLOWED_ORIGINS` in the API environment or Compose `.env` to a comma-separated list of exact origins, such as `https://docs.example.org,https://news.example.org:8443`. Leave off paths and trailing slashes. A redirect to another origin requires approval for its exact URL. Private addresses remain blocked.

## Sentry and GlitchTip

Set the optional values in [`.env.example`](../.env.example). For browser reporting, set `VITE_SENTRY_DSN` and `SENTRY_RELEASE` before building the web image from source. Changing `.env` after pulling the published web image cannot configure browser reporting. For a direct Vite build, set `VITE_SENTRY_RELEASE` to the same release. To resolve browser stack traces, upload JavaScript and source maps from `apps/web/dist/assets` to `~/assets` in that release.
