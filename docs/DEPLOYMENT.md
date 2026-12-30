# Running Galley on a server

This guide sets up Galley on your own server with the Docker Compose files under [`deploy/`](../deploy/).

Everything runs behind one **Caddy v2** proxy on one public domain (`PUBLIC_DOMAIN`), which gets its own HTTPS certificate. Nothing else can be reached from outside: not Postgres, Redis, file storage, the web app, the API, the MCP server or the optional mail relay. They talk over Docker networks that have no way out, except where one needs it.

> **What has been tried.** On 29 December 2026, all four images were built and started with the steps below on one Apple Silicon Mac, on a spare local port, with a practice company and Caddy's own test certificate. That covered the migrations, the first admin, a campaign from its first module to its approval record, renders, share links, an assistant signing in, the mail relay answering, a dry run of the audit script, and a backup restored into an empty database.
>
> **What hasn't.** A real domain with a public certificate, an x86-64 server, an upgrade from an earlier version, storage outside the pack, many people at once, and any real email platform, sign-in service or mail server. No automatic check builds these images, so a later change can break them. Build and try each version yourself before people depend on it.

---

## 1. Architecture & Network Isolation

```mermaid
flowchart LR
  Internet["Internet / Clients\n(Browser, Outlook, Entra/Okta SCIM, MCP, Mail Clients)"]
  Caddy["caddy\n(:80, :443, :443/udp)"]
  Web["web\n(@galley/web :4700)"]
  Api["api\n(@galley/api :4710 +\nBullMQ + Chromium)"]
  Mcp["mcp\n(@galley/mcp :4720)"]
  Relay["relay (optional)\n(--profile relay :4795)"]
  Pg[("postgres\n(Postgres 16 :5432)")]
  Redis[("redis\n(Redis 7 AOF :6379)")]
  S3[("objects\n(VersityGW :7070)\nor External S3/R2")]
  Ext["Outbound HTTPS\n(OIDC, Graph, Gmail,\nESPs, LLMs, ACME)"]

  Internet -->|"HTTPS / HTTP/3"| Caddy
  Caddy -->|"proxy net (internal)"| Web
  Caddy -->|"proxy net (internal)"| Api
  Caddy -->|"proxy net (internal)"| Mcp
  Web -->|"proxy net: http://api:4710"| Api
  Relay -->|"proxy net: /v1/relay/signature"| Api
  Api -->|"data net (internal)"| Pg
  Api -->|"data net (internal)"| Redis
  Api -->|"data net (internal)"| S3
  Api -.->|"egress net (no inbound ports)"| Ext
  Caddy -.->|"egress net (ACME)"| Ext
```

### Network Segmentation (`deploy/compose.prod.yaml`)

| Service | Published Ports | `proxy` (`internal: true`) | `data` (`internal: true`) | `egress` (outbound only) | Notes |
|---|---|---|---|---|---|
| `caddy` | `80`, `443/tcp`, `443/udp` | Yes | No | Yes (ACME TLS) | Only internet-facing container; cannot reach DB/Redis/S3 |
| `web` | None | Yes | No | No | Can't reach the internet. Passes `/api/*` on over the internal `proxy` net |
| `api` | None | Yes | Yes | Yes (SSO/ESP/LLM/Gmail) | Runs API, BullMQ workers, and Playwright Chromium renderer |
| `mcp` | None | Yes | No | Yes | MCP Streamable HTTP + SSE server (`/mcp`) |
| `relay` | None | Yes | No | Yes | Optional mail relay, `--profile relay` (`:4795`) |
| `postgres` | None | No | Yes | No | Postgres 16 on `pg_data` volume. Can't reach the internet |
| `redis` | None | No | Yes | No | Redis 7 with AOF + `noeviction` + password auth on `redis_data` |
| `objects` | None | No | Yes | No | VersityGW S3 on `objects_data` (or override with external S3/R2) |

### Files in the Deployment Pack

| Path | Purpose |
|---|---|
| [`deploy/Dockerfile.api`](../deploy/Dockerfile.api) | Multi-stage Node 22 slim build for `@galley/api` + Playwright Chromium + Drizzle migrations |
| [`deploy/Dockerfile.web`](../deploy/Dockerfile.web) | Multi-stage Node 22 slim build for `@galley/web` (`next build` + `next start`) |
| [`deploy/Dockerfile.mcp`](../deploy/Dockerfile.mcp) | Multi-stage Node 22 slim build for `@galley/mcp` HTTP server (`dist/http.js`) |
| [`deploy/Dockerfile.relay`](../deploy/Dockerfile.relay) | Multi-stage Node 22 slim build for the optional mail relay (`packages/connectors/src/relay-main.ts`) |
| [`deploy/Caddyfile`](../deploy/Caddyfile) | Automatic HTTPS, HSTS/CSP security headers, route table, and zero-buffer SSE streaming |
| [`deploy/compose.prod.yaml`](../deploy/compose.prod.yaml) | The whole stack. Refuses to start without its secrets, and runs with `read_only` and `no-new-privileges` |
| [`deploy/.env.prod.example`](../deploy/.env.prod.example) | Documented production environment template |
| [`deploy/scripts/anchor-audit-head.sh`](../deploy/scripts/anchor-audit-head.sh) | Stores a signed receipt of the audit log somewhere else, on a schedule |

---

## 2. Prerequisites

- **Host OS**: Linux x86_64 or arm64 with Docker Engine 24+, Docker Compose v2.20+ and the Docker Buildx plugin, which Compose needs to build the images.
- **Sizing**:
  - Minimum: **2 vCPU / 4 GB RAM / 20 GB SSD** (Chromium Render Lab and stacked PDF generation allocate `/dev/shm` up to `512mb` and run up to 4 concurrent headless contexts).
  - Recommended for active teams: **4 vCPU / 8 GB RAM / 50+ GB SSD**.
- **DNS & Firewall**:
  - Create an `A` (and/or `AAAA`) DNS record pointing `PUBLIC_DOMAIN` (e.g., `galley.example.com`) to your host.
  - Allow inbound TCP `80`, TCP `443`, and UDP `443` (HTTP/3) to Caddy. Block all other inbound application ports at the cloud security group / host firewall.
  - Allow outbound TCP `443` from the host for ACME TLS issuance, OIDC identity providers, Microsoft Graph, Google APIs, ESPs, and LLM providers.

---

## 3. Secrets & Environment Setup

Create `deploy/.env.prod` from the template and lock down its file permissions immediately:

```bash
cp deploy/.env.prod.example deploy/.env.prod
chmod 600 deploy/.env.prod
```

Generate cryptographically strong secrets with OpenSSL:

```bash
# Master encryption & signing key (MUST be exactly 64 lowercase hex chars / 32 bytes)
openssl rand -hex 32   # -> SECRET_KEY

# Database, Redis, and local S3 credentials
openssl rand -hex 24   # -> POSTGRES_PASSWORD
openssl rand -hex 24   # -> REDIS_PASSWORD
openssl rand -hex 24   # -> S3_SECRET_KEY

# Optional: only required if enabling --profile relay
openssl rand -hex 32   # -> RELAY_SECRET
```

Edit `deploy/.env.prod` and set at minimum:

```env
PUBLIC_DOMAIN=galley.example.com
ACME_EMAIL=ops@example.com
SECRET_KEY=<64-hex-char output>
POSTGRES_PASSWORD=<48-hex-char output>
REDIS_PASSWORD=<48-hex-char output>
S3_SECRET_KEY=<48-hex-char output>
```

> **Back up `SECRET_KEY` in your secrets manager.** Galley uses `SECRET_KEY` to encrypt stored ESP, LLM, HR/directory, Gmail, and OIDC client secrets in PostgreSQL (`apps/api/src/crypto.ts`) and to authenticate internal token exchanges between `@galley/mcp` and `@galley/api`. Losing or changing `SECRET_KEY` makes stored integration credentials unrecoverable, and approval records issued before can no longer be checked.

### Using External S3 / Cloudflare R2 / MinIO Instead of VersityGW

By default, `compose.prod.yaml` runs a local `objects` container (`versity/versitygw:latest`) backed by the `objects_data` volume. To store rendered proofs, images, and brand assets in external object storage instead:

1. Create a private bucket in AWS S3, Cloudflare R2, or MinIO (public access disabled — Galley proxies images via `/a/:id` and `/b/:id/image` with immutable cache headers).
2. Override the S3 variables in `deploy/.env.prod`:
   ```env
   S3_ENDPOINT=https://s3.us-east-1.amazonaws.com   # or https://<account-id>.r2.cloudflarestorage.com
   S3_BUCKET=company-galley-assets
   S3_ACCESS_KEY=<iam-or-r2-access-key>
   S3_SECRET_KEY=<iam-or-r2-secret-key>
   ```
   > Note: `apps/api/src/storage.ts` configures AWS SDK v3 with `forcePathStyle: true` and `region: 'us-east-1'`, so `S3_ENDPOINT` must be set explicitly even for AWS S3.
3. Optionally start without the local VersityGW container (`--scale objects=0`).

---

## 4. Building, Migrating, and Starting the Stack

Run all commands from the root of your copy.

### Step 1: Build the Production Images

```bash
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod build
```

### Step 2: Start the Data Tier and Apply Database Migrations

```bash
# Start Postgres, Redis, and object storage first
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod up -d postgres redis objects

# Run Drizzle migrations via the dedicated one-shot migrate profile
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod --profile migrate run --rm migrate
```

Expected output: `Migrations applied.`

> **Do not run `db:seed` in production** unless you are intentionally deploying a disposable evaluation environment — `db:seed` creates demo Acme Global Financial accounts with a known demo password and sandbox connectors.

### Step 3: Start the Full Stack

```bash
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod up -d
```

### Step 4: Create the First Admin

A new server has no company and nobody who can sign in. This makes both. It works once, on an empty server:

```bash
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod exec api \
  node --import /app/node_modules/tsx/dist/loader.mjs /app/apps/api/dist/first-admin.js \
  you@company.com "Your Name" "Company name"
```

It prints a link for choosing your password. The link works once, for 24 hours. The company starts with one library, a black-and-white Brand Book and one approval step, and nothing else. To get to a first campaign:

1. **Brand Books:** set your colors, fonts, required legal text and allowed link domains.
2. **Modules:** build and publish your sections. Lock the footer that holds your address and unsubscribe link, so neither people nor the draft writer can change it.
3. **People:** add a brand admin. Only that role can sign the approval step, and nobody can approve their own request.
4. **New campaign:** start from modules. Then open **Details** and save it as a template, because drafts from a brief need one.

If every admin is locked out later, this makes a new password link for one of them:

```bash
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod exec api \
  node --import /app/node_modules/tsx/dist/loader.mjs /app/apps/api/dist/password-link.js you@company.com
```

### Step 5: Verify Every Endpoint

```bash
# Container health status
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod ps

# API + PostgreSQL health check over automatic HTTPS
curl -fsS "https://${PUBLIC_DOMAIN}/health"
# -> {"ok":true}

# Web UI login page
curl -fsSI "https://${PUBLIC_DOMAIN}/login" | head -n 10

# OAuth 2.1 Authorization Server Metadata (RFC 8414)
curl -fsS "https://${PUBLIC_DOMAIN}/.well-known/oauth-authorization-server"

# MCP Protected Resource Metadata (RFC 9728)
curl -fsS "https://${PUBLIC_DOMAIN}/.well-known/oauth-protected-resource/mcp"

# Classic Outlook Add-in root allowlist
curl -fsS "https://${PUBLIC_DOMAIN}/.well-known/microsoft-officeaddins-allowed.json"
# -> {"allowed":[...]}
```

---

## 5. Database Migrations, Upgrades & Backups

### Upgrading

Try an upgrade on a copy of your data first. These steps have not been run on a server that was already in use.

An approval covers the finished email, down to the HTML. When an update changes how emails come out, campaigns that are approved or in review need a new review before they can be released or exported, and Galley says so on their **Review** page. Release what is ready first, and download its approval record. What has already been released or rolled out stays as it is.

```bash
# 1. Take a pre-upgrade PostgreSQL backup (see below)
# 2. Pull the new release commit/tag and rebuild images
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod build

# 3. Apply new additive Drizzle SQL migrations before restarting app containers
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod --profile migrate run --rm migrate

# 4. Recreate updated application services
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod up -d --remove-orphans
```

### PostgreSQL Backups

Take regular logical backups using `pg_dump` in custom compressed format (`-Fc`) and ship them to encrypted off-host storage:

```bash
set -a && source deploy/.env.prod && set +a
BACKUP_FILE="galley-pg-$(date -u +%Y%m%dT%H%M%SZ).dump"

docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod exec -T postgres \
  pg_dump -U "${POSTGRES_USER:-galley}" -d "${POSTGRES_DB:-galley}" -Fc --no-owner \
  > "${BACKUP_FILE}"
```

### Restoring a PostgreSQL Backup

> **Important (Append-Only Audit Trigger):** Migration `apps/api/migrations/0001_audit_append_only.sql` installs a trigger on `audit_log` rejecting `UPDATE`, `DELETE`, and `TRUNCATE`. Always restore into a **fresh, empty database** so `pg_restore` inserts rows before triggers block mutations:

This deletes the current database, so back it up first if you can. Set `BACKUP_FILE` to the backup you want:

```bash
set -a && source deploy/.env.prod && set +a
BACKUP_FILE="galley-pg-20260101T000000Z.dump"
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod stop api web mcp caddy

# Recreate database cleanly and restore
docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod exec -T postgres \
  psql -U "${POSTGRES_USER:-galley}" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS ${POSTGRES_DB:-galley} WITH (FORCE)" \
  -c "CREATE DATABASE ${POSTGRES_DB:-galley}"

docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod exec -T postgres \
  pg_restore -U "${POSTGRES_USER:-galley}" -d "${POSTGRES_DB:-galley}" --no-owner --single-transaction \
  < "${BACKUP_FILE}"

docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod up -d
```

### Redis & Object Storage Backups

- **Redis (`redis_data`)**: Configured with `--appendonly yes --appendfsync everysec --maxmemory-policy noeviction` so BullMQ render and signature rollout jobs are never evicted under memory pressure.
- **Object storage (`objects_data` or external S3/R2)**:
  - If using external AWS S3 / R2, enable bucket versioning and cross-region replication.
  - If using the bundled VersityGW container, snapshot the `objects_data` volume (or sync `/data` with `restic`/`rclone`) on the same schedule as PostgreSQL backups.

---

## 6. SSO (OIDC), SCIM 2.0, Outlook Add-in Root Hosting & MCP

`deploy/Caddyfile` exposes all required public paths cleanly on `https://<PUBLIC_DOMAIN>` without routing conflicts:

| Path | Upstream | Purpose |
|---|---|---|
| `/` | `web:4700` | Next.js Web UI, `/share/:token` viewer, `/review-guest/:token`, `/my-signature`, `/connect` |
| `/api/*` | `api:4710` (prefix stripped) | Same-origin Web API proxy, OIDC SSO callback, iframe previews, SSE streams |
| `/v1/*`, `/oauth/*` | `api:4710` | Direct REST API, OAuth 2.1 authorize/token/register/device/revoke, SSE streams |
| `/scim/*` | `api:4710` | SCIM 2.0 directory sync (`/scim/v2/Users`, `/scim/v2/Groups`, etc.) |
| `/.well-known/microsoft-officeaddins-allowed.json` | `api:4710` | Classic Outlook on Windows root add-in allowlist (**must** be at root of API host) |
| `/outlook/*` | `api:4710` | Outlook add-in `run.html`, `run.js`, `signature`, `icon-*.png` (Office iframe CSP) |
| `/b/*`, `/a/*`, `/u/*` | `api:4710` | Hosted dynamic banners (`/b/:id/image`, `/b/:id/click`), immutable assets (`/a/:id`), upload links (`/u/:token`) |
| `/share/:token/proof.pdf` & `/share/:token/:n.png` | `api:4710` | Shared render proof binary artifacts (while `/share/:token` stays on `web:4700`) |
| `/.well-known/oauth-authorization-server` | `api:4710` | OAuth 2.1 Authorization Server Metadata (RFC 8414) |
| `/.well-known/oauth-protected-resource/*` | `mcp:4720` | OAuth 2.1 Protected Resource Metadata for MCP (RFC 9728) |
| `/mcp`, `/mcp/*` | `mcp:4720` | MCP Streamable HTTP + SSE endpoint (`flush_interval -1`, so nothing is held back) |

### OIDC Single Sign-On & SCIM 2.0

Configure your identity provider using the full instructions in [`docs/SSO_AND_SCIM.md`](SSO_AND_SCIM.md):

- **OIDC Redirect URI**: `https://<PUBLIC_DOMAIN>/api/v1/auth/sso/callback`
- **SCIM 2.0 Base URL**: `https://<PUBLIC_DOMAIN>/scim/v2` (Caddy forwards `/scim/*` directly to `api:4710` with the `Authorization: Bearer <scim-token>` header intact)
- Keep at least one `super_admin` account with a strong password as break-glass recovery before enabling **Require work accounts**.

### Outlook Add-in Root Hosting

Microsoft's event-based Outlook add-in runtime has two strict hosting requirements that `deploy/Caddyfile` handles automatically:

1. **Root allowlist for Classic Outlook on Windows**: Classic Outlook refuses Nested App Authentication (NAA) unless `https://<PUBLIC_DOMAIN>/.well-known/microsoft-officeaddins-allowed.json` is served at the **origin root** of `API_URL` and lists `https://<PUBLIC_DOMAIN>/outlook/<company-key>/run.js`. Verify with `curl -fsS https://<PUBLIC_DOMAIN>/.well-known/microsoft-officeaddins-allowed.json`.
2. **Office iframe compatibility on `/outlook/*`**: `deploy/Caddyfile` omits `X-Frame-Options: DENY` on `/outlook/*` and applies an Office-compatible CSP allowing `https://appsforoffice.microsoft.com` (`office.js`), `https://login.microsoftonline.com` (Entra token acquisition), and Office/Outlook `frame-ancestors`.
3. In Microsoft Entra App Registration (see [`docs/SIGNATURES.md`](SIGNATURES.md#outlook)):
   - SPA redirect URI: `brk-multihub://<PUBLIC_DOMAIN>`
   - Application ID URI: `api://<PUBLIC_DOMAIN>/<client-id>` with scope `access_as_user`
   - Manifest: `requestedAccessTokenVersion: 2`

### MCP Server & SSE Streaming

External AI assistants (Claude, ChatGPT, Cursor, VS Code) connect to:

```text
https://<PUBLIC_DOMAIN>/mcp
```

`deploy/Caddyfile` disables proxy buffering (`flush_interval -1`, `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, `read_timeout 0`) on `/mcp`, `/api/*`, and `/v1/*` whenever `Accept: text/event-stream` is present so MCP Streamable HTTP notifications and Server-Sent Events stream in real time without idle disconnects.

---

## 7. Optional mail relay

Galley itself never handles company mail. If signatures also have to be on mail from phones and other apps, run the relay (`packages/connectors/src/relay-main.ts`, `deploy/Dockerfile.relay`) beside your own mail server. The mail server hands it a finished message and gets it back with the sender's signature. The relay doesn't receive or deliver mail by itself, so your mail server needs a step that can call an address, such as a Postfix content filter or a transport agent in Exchange. [SIGNATURES.md](SIGNATURES.md#mail-relay) says what it signs and what it leaves alone.

It has been tested with messages in many formats, but **not yet behind a real Postfix, Exchange or Google server**. Try it with one mailbox first, and compare what arrives.

### Start it

1. Set these in `deploy/.env.prod`:
   ```env
   RELAY_PORT=4795
   RELAY_SECRET=<output of: openssl rand -hex 32>
   GALLEY_API_URL=http://api:4710
   RELAY_API_TOKEN=<output of: openssl rand -hex 32>
   # Only when one server holds several companies
   RELAY_TENANT=
   RELAY_TIMEOUT_MS=1500
   RELAY_CACHE_TTL_MS=60000
   # true only if your mail server adds its DKIM signature after the relay
   RELAY_DKIM_RESIGNED=false
   ```
2. Build and start it:
   ```bash
   docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod --profile relay build relay
   docker compose -f deploy/compose.prod.yaml --env-file deploy/.env.prod --profile relay up -d
   ```
3. No port is published. To let a mail server on your private network reach it, add a small file such as `deploy/compose.relay-vpc.yaml` with that private address, and never a public one:
   ```yaml
   services:
     relay:
       ports:
         - "10.0.1.20:4795:4795"
   ```
   Start with `-f deploy/compose.prod.yaml -f deploy/compose.relay-vpc.yaml --profile relay up -d`.

### Connect your mail server

Send the message as it is, as `Content-Type: message/rfc822`. It comes back the same way, with `X-Galley-Stamped: true` or `false` and, if it was left alone, `X-Galley-Reason`.

```bash
curl -sf -X POST http://10.0.1.20:4795/stamp \
  -H "Authorization: Bearer $RELAY_SECRET" -H 'Content-Type: message/rfc822' \
  -H 'X-Galley-Sender: amara@example.com' -H 'X-Galley-Recipients: ben@example.com, client@example.org' \
  --data-binary @message.eml -o signed.eml
```

- **`X-Galley-Sender`** is the address your mail server knows the sender by. Always set it. Without it, the message's own From line counts, which anyone can write.
- **`X-Galley-Recipients`** is everyone it goes to, Bcc included. Without it, no message counts as mail between colleagues.
- **`X-Galley-Mode`** can be `full` or `compact`. Leave it out, and replies and forwards get the shorter signature by themselves.
- **If the call fails or times out, deliver the message as it was.** The relay answers with the unchanged message whenever it can't add a signature, but your mail server must also cope with a relay that isn't running.
- **DKIM:** put the relay before the step that signs. Otherwise the signature breaks and mail may land in spam. The relay leaves mail that already has a DKIM signature alone, unless `RELAY_DKIM_RESIGNED=true`.

`POST /stamp` also takes JSON, `{ rawMime, senderEmail?, recipients?, mode? }`, and answers `{ stamped, reason?, mime }`. `POST /stamp/batch` takes up to 50 of them. JSON can only carry mail in UTF-8, so use the raw form on a mail server.

### Watch it

`GET /health` returns how many messages were `stamped`, `skipped` and hit by `errors` since the start, and `reasons` with a count for each reason a message was left alone. `lookup_unavailable` means the relay couldn't reach Galley. A high `no_signature` means people are missing an assignment or a rollout.

---

## 8. Keep proof of the audit log somewhere else

Every entry in the audit log is linked to the one before it, and the database refuses to change or remove one. Someone with full control of the database could still switch that off and rewrite the whole log, and the result would look intact. If you need to rule that out, store a signed receipt regularly in a place that person can't change.

[`deploy/scripts/anchor-audit-head.sh`](../deploy/scripts/anchor-audit-head.sh) automates this workflow:

1. Authenticates via `GALLEY_AUDIT_TOKEN` (Bearer token), `GALLEY_SESSION_COOKIE`, or an ephemeral `GALLEY_AUDIT_EMAIL` + `GALLEY_AUDIT_PASSWORD` session (automatically logged out on exit; credentials are passed via stdin/temp `0600` config files and never exposed in `ps`).
2. Queries `GET /v1/audit/anchor` (and automatically falls back to `GET /v1/audit/verify` on HTTP `404`).
3. **Aborts with exit code `2` and fires `AUDIT_ALERT_WEBHOOK_URL`** if `valid !== true` (tampered or truncated audit chain).
4. Optionally adds an independent HMAC-SHA256 seal (`AUDIT_ANCHOR_SIGNING_KEY` held **off** the database host).
5. Appends the canonical JSON anchor record to one or more comma-separated targets (`s3`, `syslog`, `git`, `webhook`, `file`).

To check a stored record later, open **Audit log** in Galley and choose **Check a receipt**, or send it to `POST /v1/audit/anchor/check`. It says whether this workspace issued the record and whether the log still says everything it said then. A log rewritten from the first entry passes **Verify log**, but not this.

Only the dry run has been tried. Test your own target before you count on it.

### Dry Run

```bash
GALLEY_AUDIT_URL="https://${PUBLIC_DOMAIN}" \
GALLEY_AUDIT_TOKEN="<audit-token>" \
./deploy/scripts/anchor-audit-head.sh --dry-run
```

### Target A: AWS S3 Object Lock (COMPLIANCE Mode WORM Bucket)

Create an S3 bucket with Object Lock enabled at creation time, grant the anchor runner IAM principal `s3:PutObject` and `s3:PutObjectRetention` only (no `s3:DeleteObject` or `s3:BypassGovernanceRetention`), then run:

```bash
GALLEY_AUDIT_URL="https://${PUBLIC_DOMAIN}" \
GALLEY_AUDIT_TOKEN="<audit-token>" \
AUDIT_ANCHOR_SIGNING_KEY="<off-host 64-hex key>" \
AUDIT_ANCHOR_TARGET="s3" \
AUDIT_ANCHOR_S3_BUCKET="company-audit-worm" \
AUDIT_ANCHOR_S3_PREFIX="galley-audit-heads" \
AUDIT_ANCHOR_S3_LOCK_MODE="COMPLIANCE" \
AUDIT_ANCHOR_S3_RETENTION_DAYS="365" \
AUDIT_ALERT_WEBHOOK_URL="https://hooks.example.com/soc-alerts" \
./deploy/scripts/anchor-audit-head.sh
```

### Target B: Syslog SIEM + Branch-Protected Git Ledger (Multi-Target Fan-Out)

```bash
GALLEY_AUDIT_URL="https://${PUBLIC_DOMAIN}" \
GALLEY_AUDIT_TOKEN="<audit-token>" \
AUDIT_ANCHOR_SIGNING_KEY="<off-host 64-hex key>" \
AUDIT_ANCHOR_TARGET="syslog,git" \
AUDIT_ANCHOR_SYSLOG_SERVER="siem.internal.example.com" \
AUDIT_ANCHOR_SYSLOG_PORT="514" \
AUDIT_ANCHOR_SYSLOG_PROTO="tcp" \
AUDIT_ANCHOR_GIT_DIR="/var/lib/galley-audit-ledger" \
AUDIT_ANCHOR_GIT_SIGN="1" \
AUDIT_ANCHOR_GIT_PUSH="1" \
./deploy/scripts/anchor-audit-head.sh
```

### Scheduling with `systemd` Timer (Recommended)

Create `/etc/systemd/system/galley-audit-anchor.service`:

```ini
[Unit]
Description=Store a signed receipt of the Galley audit log outside this server
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=galley-audit
EnvironmentFile=/etc/galley/audit-anchor.env
ExecStart=/opt/galley/deploy/scripts/anchor-audit-head.sh
```

Create `/etc/systemd/system/galley-audit-anchor.timer` (runs hourly with minimal drift):

```ini
[Unit]
Description=Run Galley audit head anchoring hourly

[Timer]
OnCalendar=hourly
RandomizedDelaySec=60
Persistent=true

[Install]
WantedBy=timers.target
```

Enable and monitor:

```bash
sudo chmod 600 /etc/galley/audit-anchor.env
sudo systemctl daemon-reload
sudo systemctl enable --now galley-audit-anchor.timer
sudo systemctl list-timers galley-audit-anchor.timer
```

Alert on any non-zero exit status (especially **exit code `2`**, which indicates hash-chain tampering).

---

## 9. Security Hardening & Operations Checklist

- [ ] `deploy/.env.prod` has `chmod 600`, is excluded from Git, and `SECRET_KEY` is backed up in an external secrets manager.
- [ ] Only ports `80/tcp`, `443/tcp`, and `443/udp` are exposed on the host firewall; Postgres, Redis, VersityGW, API, Web, MCP and Relay publish none.
- [ ] All application containers run as non-root (`galley`, UID `10001`), with `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`.
- [ ] `api` retains `shm_size: 512mb` so headless Chromium Render Lab captures and stacked PDFs do not crash on large emails.
- [ ] External S3 or automated `pg_dump` + volume backups are scheduled and a restore into a blank database has been tested.
- [ ] `https://<PUBLIC_DOMAIN>/.well-known/microsoft-officeaddins-allowed.json` returns HTTP `200` JSON before uploading the Outlook add-in XML manifest.
- [ ] At least one `super_admin` retains a strong break-glass password before enabling **Require work accounts** in SSO settings.
- [ ] `anchor-audit-head.sh` runs on a schedule from an external host or isolated service account into an append-only S3 Object Lock bucket, SIEM, or branch-protected Git repository.
- [ ] For air-gapped or private-PKI deployments, configure `tls internal` or mount corporate CA certificates into `caddy` (`deploy/Caddyfile`) and add your corporate root CA to `api` / `mcp` via `NODE_EXTRA_CA_CERTS`.
