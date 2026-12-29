# Galley

**Governed creation for email and landing pages.** Brand and legal set the rules once. Marketers and AI build freely inside them, and nothing ships until the right people sign.

![Home: what needs you now, how far each campaign is, and a box to start from a brief](docs/images/home.png)

Every edit goes through the same check on the server, whoever makes it: a marketer, the AI writer, a connected assistant or a Figma import.

| | |
|---|---|
| ![AI suggestions on the page, with a missing date flagged](docs/images/ask.png) | **Ask Galley for a change.** Suggestions appear on the page, struck out and written in like a proofreader's marks. If one adds or loses a price, date or claim, it is flagged and left out until you choose it. |
| ![A refused color with the allowed ones beside it](docs/images/refused.png) | **Rules that help.** Break one and the allowed choices open where you are working. One click fixes it. |
| ![One email turned into its High Net Worth version, differences numbered](docs/images/audiences.png) | **One email, every audience.** Turn one page into each version and see only what differs. |
| ![Risky wording highlighted before legal review](docs/images/advice.png) | **Advice before review.** Finds wording a legal reviewer may question, with the exact quote. Advice only: it never approves or blocks. |
| ![Every signature with name, role and time](docs/images/signed.png) | **Signed for real.** Approvals are tied to the exact content. Change a word and they end. |
| ![An email signature filled in with one person's details, with arrows to see the next person](docs/images/signatures.png) | **Email signatures, too.** Design one, flip it through real people's details, and roll it out to Gmail and Outlook. |

Galley is an independent project. It is not affiliated with Stensul and shares no code or branding with it.

## Start

You need [Node 22+](https://nodejs.org), [pnpm](https://pnpm.io/installation) and Docker with Compose.

```sh
git clone https://github.com/akoke1990/galley.git && cd galley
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
| `admin@acme.example` | Super admin | People, sign-in, connections, the draft writer, audit log |
| `brand@acme.example` | Brand admin | Brand Books, reading your guidelines, modules, segments, rule insights |
| `marketer@acme.example` | Marketer | Build campaigns, request review, deploy |
| `retail@acme.example` | Marketer, Retail Banking only | Shows library-scoped access |
| `lead@acme.example` | Marketing lead | First approval |
| `reviewer@acme.example` | Brand reviewer | Second approval |
| `legal@acme.example` | Legal reviewer | Final approval |
| `viewer@acme.example` | Viewer | Read only |

### A five-minute tour

1. As the marketer, choose **New campaign**, library **Wealth Management**. Enter task `WF-1001`, select **Get brief**, then **Write draft**. Watch what the brand rules caught, then **Open draft**.
2. Select the hero button and enter `#FF00FF` as a custom fill. It is refused, and the allowed colors open beside it.
3. Press `/` and ask: `Make it shorter and move the checklist to the top`. Accept what you like.
4. Open **Audiences**, then **Write for each audience**. Afterwards, **Flip through** the versions.
5. Open **Checks** and **Run checks**. Try **Suggest fixes**, and fill in what only a person can.
6. Open **Review**. Read the advice, then **Request review**. Sign in as the lead, the brand reviewer and Legal in turn to approve. Back as the marketer, deploy from **Release**.

Press `Cmd+K` or `Ctrl+K` anywhere to jump to a campaign, section or action.

To try a work account, type `new.marketer@acme.example` on the sign-in page and choose **Continue with your work account**. It uses a stand-in sign-in service on your computer.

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

Drafts, suggestions and advice come from a built-in sample writer. It needs no account, but it only follows simple rules, so it shows the workflow and not what a real model can write. No paid model has been tested yet. To connect one, sign in as the admin and open **Connections > Draft writer**. Choose Anthropic, OpenAI, Google Gemini or any OpenAI-compatible address, including a local one. The key is encrypted and never shown again. How long a provider keeps your data depends on your contract with it.

Some models require a retention period. Check the provider's page for the model you choose if your account has zero data retention.

## Work accounts and directory sync

Super admins set these up under **Sign-in**: OpenID Connect sign-in, company groups matched to roles, and SCIM 2.0 to add people and switch them off when they leave. Tested with a local stand-in, not yet with a live Okta or Microsoft Entra tenant. Steps for both are in [docs/SSO_AND_SCIM.md](docs/SSO_AND_SCIM.md).

## Email signatures

Design a signature, flip it through real people's details, have it approved and roll it out to Gmail and Outlook together, or let people copy it. A company can use Google, Microsoft 365 or both. People come from an HR system, Google Workspace, Microsoft Entra ID, SCIM or a file, and do not become Galley users. Tested with local stand-ins, not yet with a live Google, Microsoft or BambooHR account. Setup and privacy are in [docs/SIGNATURES.md](docs/SIGNATURES.md).

## Connect a real platform

Demo connections marked **Sandbox** are local stand-ins. Add your own under **Connections**: Marketing Cloud, Marketo, Braze, Journey Optimizer, Eloqua, Mailgun, WordPress, Workfront, Asana, Veeva Vault or Experience Manager Assets. The connectors follow each vendor's documentation but have not run against live accounts. Start with a vendor test account and the list in [docs/ESP_CONTRACTS.md](docs/ESP_CONTRACTS.md).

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

- **[Using Galley](docs/guide/README.md)**: guides for marketers, reviewers and admins. The app shows the same pages under **Help**.
- [docs/CONNECTIONS.md](docs/CONNECTIONS.md): tool servers (MCP), Mailgun and WordPress, and what has been tested
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): layout, data model, rule engine, compiler, MCP sign-in
- [docs/AI.md](docs/AI.md): what AI may suggest, how a person accepts it, limits, and what a provider receives
- [docs/SPEC_PARITY_MATRIX.md](docs/SPEC_PARITY_MATRIX.md): what matches Stensul, what is simulated, what is not built
- [docs/SSO_AND_SCIM.md](docs/SSO_AND_SCIM.md): sign-in with a work account, and people and roles from your directory
- [docs/SIGNATURES.md](docs/SIGNATURES.md): email signatures, people from HR, Google and Microsoft setup, privacy
- [docs/ESP_CONTRACTS.md](docs/ESP_CONTRACTS.md): each platform's calls and what to verify first

## License

[MIT](LICENSE). To help out, start with [CONTRIBUTING.md](CONTRIBUTING.md). Product names belong to their owners and are used only to say what Galley connects to or compares with.
