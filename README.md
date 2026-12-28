# Galley

Governed creation for email and landing pages. Admins set the rules once: colors, wording, locked legal text, tracking, approval steps. Marketers, an AI draft writer, connected assistants and Figma all build inside those rules, because every edit goes through the same check on the server.

Galley is an independent project. It is not affiliated with Stensul and shares no code or branding with it.

## Start

You need [Node 22+](https://nodejs.org), [pnpm](https://pnpm.io/installation) and Docker with Compose.

```sh
pnpm install && pnpm dev
```

The first run writes `.env` with random secrets, starts Postgres, Redis and file storage, downloads a headless Chromium for screenshots and PDFs if it is missing, applies migrations and creates the demo company. It prints the addresses when everything is ready. `Ctrl+C` stops the apps. `docker compose down` stops the data services and keeps their data.

| What | Address |
|---|---|
| App | http://localhost:4700 |
| API reference (OpenAPI 3.1) | http://localhost:4710/docs |
| OpenAPI JSON | http://localhost:4710/docs/json |
| MCP server | http://localhost:4720/mcp |

## Sign in

Everyone's password is `galley-demo`. The company, people and campaigns are invented.

| Email | Role | Try this |
|---|---|---|
| `admin@acme.example` | Super admin | People, connections, the draft writer, audit log |
| `brand@acme.example` | Brand admin | Brand Books, modules, segments, libraries |
| `marketer@acme.example` | Marketer | Build campaigns, request review, deploy |
| `retail@acme.example` | Marketer, Retail Banking only | Shows library-scoped access |
| `lead@acme.example` | Marketing lead | First approval |
| `reviewer@acme.example` | Brand reviewer | Second approval |
| `legal@acme.example` | Legal reviewer | Final approval |
| `viewer@acme.example` | Viewer | Read only |

### A five-minute tour

1. As the marketer, choose **New campaign**, library **Wealth Management**. Enter task `WF-1001`, select **Get brief**, then **Write draft**. The result lists what the brand rules caught.
2. Select the hero button and enter `#FF00FF` as a custom fill. The server refuses it and says which colors are allowed.
3. Select the hero section and **Apply Segment Set**. Pick an audience above the page, double-click the headline and type. **Audiences** shows all three versions side by side.
4. Set the button text to `Click here` and **Run checks**. Fix what it finds, including the empty `utm_campaign` under **Settings**.
5. Under **Checks and proofs**, create the stacked PDF and run a render test. Then **Review > Request review**.
6. Sign in as the lead, the brand reviewer and Legal in turn to approve. Back as the marketer, deploy from **Release**. **History** shows every step.

## Connect an assistant (MCP)

27 tools to find modules, draft, edit, write audience copy, translate, check and preview. Each call runs as the person who signed in, with the same rules. No tool can request review, approve, deploy or send.

**Claude Code**

```sh
claude mcp add --transport http galley http://localhost:4720/mcp
```

**Claude Desktop** (local process). Replace both paths with absolute ones: `which node`, and this folder. Ask it to sign in to Galley and it returns a link and a code.

```json
{ "mcpServers": { "galley": {
  "command": "/absolute/path/to/node",
  "args": ["/absolute/path/to/galley/node_modules/tsx/dist/cli.mjs", "/absolute/path/to/galley/apps/mcp/src/stdio.ts"],
  "env": { "API_URL": "http://localhost:4710" }
} } }
```

**Cursor** (`~/.cursor/mcp.json`)

```json
{ "mcpServers": { "galley": { "url": "http://localhost:4720/mcp" } } }
```

**Antigravity** (`~/.gemini/config/mcp_config.json`)

```json
{ "mcpServers": { "galley": { "serverUrl": "http://localhost:4720/mcp" } } }
```

These settings follow each app's documentation. The server is tested with the official MCP client library, not yet inside these apps.

## Load the Figma plugin

1. Run `pnpm --filter @galley/figma-plugin build`.
2. In the Figma desktop app, open a design file, then **Plugins > Development > Import plugin from manifest**.
3. Choose `packages/figma-plugin/manifest.json`.
4. Run **Galley** from **Plugins > Development**, connect, and enter the code it shows in the page that opens.

Pull approved modules into frames, edit them, check them against the rules, and push them back as a draft.

## Use your own model

Drafts come from a built-in sample writer that needs no account and only follows simple rules. To get real copy, sign in as the admin and open **Connections > Draft writer**. Choose Anthropic, OpenAI, Google Gemini or any OpenAI-compatible address, including a local one. The key is encrypted and never shown again. How long a provider keeps your data depends on your contract with it.

Some models require a retention period. Check the provider's page for the model you choose if your account has zero data retention.

## Connect a real platform

Demo connections marked **Sandbox** are local stand-ins. Add your own under **Connections**: Marketing Cloud, Marketo, Braze, Journey Optimizer, Eloqua, Workfront, Asana, Veeva Vault or Experience Manager Assets. The connectors follow each vendor's documentation but have not run against live accounts. Start with a vendor test account and the list in [docs/ESP_CONTRACTS.md](docs/ESP_CONTRACTS.md).

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Everything, with reload |
| `pnpm start` | Everything, from a production build |
| `pnpm verify` | Every gate. Writes [VERIFICATION_REPORT.md](VERIFICATION_REPORT.md) from the real output |
| `pnpm test` | Package, API and MCP suites |
| `pnpm e2e` | Browser suite, on its own database and ports |
| `pnpm check:live` | Quick check of a running stack |
| `pnpm db:reset` | Deletes the demo data and builds it again. Asks first |

The test commands need `docker compose up -d`, which `pnpm dev` runs for you.

## Before you put this on the internet

This repository runs on one computer. For a shared deployment, also set up HTTPS (cookies turn secure when `WEB_URL` is https), managed Postgres, Redis and storage, a secrets manager for `SECRET_KEY`, [single sign-on and directory sync](docs/SSO_AND_SCIM.md), a rate limiter at the edge, backups, and a second home for the audit log's latest hash. Remove the demo company first.

## Read more

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): layout, data model, rule engine, compiler, MCP sign-in
- [docs/AI.md](docs/AI.md): what AI may suggest, how a person accepts it, limits, and what a provider receives
- [docs/SPEC_PARITY_MATRIX.md](docs/SPEC_PARITY_MATRIX.md): what matches Stensul, what is simulated, what is not built
- [docs/SSO_AND_SCIM.md](docs/SSO_AND_SCIM.md): sign-in with a work account, and people and roles from your directory
- [docs/ESP_CONTRACTS.md](docs/ESP_CONTRACTS.md): each platform's calls and what to verify first

## License

[MIT](LICENSE). To help out, start with [CONTRIBUTING.md](CONTRIBUTING.md). Product names belong to their owners and are used only to say what Galley connects to or compares with.
