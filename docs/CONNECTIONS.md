# Connections

How Galley reaches other products. Super admins manage all of it under **Governance > Connections**.

> **What has been proven.** Everything here except WordPress has only been tested against local stand-ins on a developer's computer, never a live vendor account. Most stand-ins were written from the vendor's documentation. For Rippling, Litmus and parts of Workday, that documentation doesn't describe what Galley calls ([what to confirm first](ESP_CONTRACTS.md#verify-on-a-real-tenant)). Mailgun's generated templates were also run on Mailgun's own open-source engine (`github.com/mailgun/raymond`). WordPress has been tested against a real WordPress 6.9.4 in Docker, not a hosted site. No real sign-in to any product in the tool server picker has been tested. The addresses in the picker come from public documentation, and a product may still refuse an app it does not know.

## Checking a connection

**Verify**, on a connection or under **Draft writer**, answers one of three things (`packages/connectors/src/verify.ts`):

- **Verified:** Galley signed in, made one request that only reads, and the answer had something in it that only that platform sends. A sign-in page or a proxy that says yes to everything does not pass. The result says what was read and what was not tried, such as saving an email.
- **Verification failed:** with the platform's own reason where it gave one.
- **Not checked:** nothing can be learned without posting, sending or paying, so Galley contacted nobody. This is the answer for Slack and Teams webhooks, SMTP relays, Litmus and Gmail. The result says how to try each one.

For a model provider, Galley asks for the chosen model by name. A model that Anthropic has retired fails, although it is still on record. A compatible server that answers but doesn't list the model is **Not checked**. Nothing is written, so use **Test saved writer** to see a real answer. On a connection marked **Sandbox**, Galley's own practice server answers, and the result says so.

The API returns `{ ok, state, provider, latencyMs, detail, account? }`, with `state` one of `ok`, `failed` or `not_checked` (`POST /v1/connections/:id/verify`, `POST /v1/settings/llm/verify`).

Every check goes through `guard.ts`: HTTPS only away from loopback, private/link-local/metadata IPs blocked (including DNS-rebinding checks at connect time), redirects refused, response sizes capped at 2 MB, timeouts at 10 seconds, and credential values redacted from every detail string.

## Tool servers (MCP)

Galley can use tools that other products offer over the Model Context Protocol. This is the opposite direction from [`apps/mcp`](../apps/mcp), where an assistant uses Galley.

### Set one up

1. **Add tool server.** Pick a product or paste an address. Only remote servers over Streamable HTTP work. Galley never starts a program on its own server to reach one.
2. **Sign in** with an account that can only read what Galley needs. Everyone who uses the connection acts through that account. Products that do not register apps by themselves need a client ID first: create an app there with the redirect address shown (`<your web address>/api/v1/mcp/callback`). An access token works too.
3. **List tools** and allow the ones you need. Every tool starts off.
4. **Get briefs.** Choose the tool, which argument takes the task ID, and fixed values for anything else it requires. Try it with a real task, point at the title and text in the result, and save. The connection now appears in New campaign next to the other work tools.

### Rules

| Rule | How it works |
| --- | --- |
| Off until allowed | Allowing sends back the fingerprint the admin was shown. If the tool changed in the meantime, the request is refused. |
| Changes turn a tool off | The fingerprint covers the name, title, description, schemas and hints. Galley reads the tool again on the same connection right before each call. If it differs, the tool is not called, is turned off, and shows the old and new text for review. A server can still change what a tool does without changing how it describes it. |
| Hints are claims | "Only reads" is shown as something the server says. Galley never relies on it. |
| Results are only text | A result fills the brief box for a person to read. It cannot approve, release or send, or call another tool. Control and invisible characters are removed, and the 60,000 character limit for briefs applies. |
| Every call is logged | Who, which tool and job, the outcome, size and time. The task ID and content are not logged. |
| Nothing offered back | Galley declares no abilities to the server, so it cannot ask Galley to run a model or ask a person questions. |

### Sign-in

OAuth 2.1 with PKCE. The server says who handles its sign-in, and Galley checks that the settings are for the address the admin entered and that the issuer matches. PKCE with S256 must be offered. Galley registers itself where the service allows that.

- The state works once, for ten minutes, and only for the same admin in the same browser.
- Tokens go only to the addresses kept from sign-in. Galley does not look them up again when it refreshes.
- Tokens and secrets are encrypted with `SECRET_KEY`, never returned and never logged. Disconnecting erases them, then asks the service to revoke them where it can.
- If the service ends the sign-in, the connection shows **Not signed in**.

### Outbound requests

Public https only. Private, link-local, metadata and reserved addresses are refused, and the address is checked while connecting, so DNS cannot change in between. This covers discovery, registration and token addresses, verification probes, live link checks and every connector's requests. Redirects are never followed by connectors or verification probes. One call has 30 seconds and 2 MB in total.

The bundled sandbox is the only local address allowed, and only while the web app itself runs on this computer.

### Known servers

An unsigned request on 2026-12-28 was answered with a request to sign in by: Figma, Canva, Notion, Klaviyo, Customer.io, Atlassian, monday.com, Adobe Workfront, Adobe Experience Manager, Adobe Journey Optimizer and Marketo Engage. That is all that was checked.

Slack, Asana and HubSpot need a client ID. The addresses for Braze, Contentful, Sanity and Webflow come from their documentation and were not contacted.

### Sandbox

**Sandbox work tool** is in the picker on a development computer. `TASK-1` is an ordinary brief. `TASK-2` contains text that tries to give orders. Other tools change their description after each call, take a minute, or answer with far too much. Its workspace is `acme`.

### Not built

- A second job, such as finding images.
- A tool per person. Everyone shares the account that signed in.
- Client ID metadata documents, which some services accept in place of registration.

## Klaviyo, Resend and Postmark

These work like the larger email platforms: they get drafts or templates, and Galley never sends or publishes. The code is in `packages/connectors/src/modern-esp.ts`.

| Platform | Provider ID | What Galley writes | Results for A/B tests |
| --- | --- | --- | --- |
| **Klaviyo** | `klaviyo` | `CODE` templates via `/api/templates/` (JSON:API, revision `2026-10-15`), with HTML and plain text | `POST /api/campaign-values-reports/` |
| **Resend** | `resend` | Broadcast drafts via `/broadcasts` (never calls `/broadcasts/{id}/send`), plus test sends via `POST /emails` | `GET /emails/metrics?broadcast_id={id}` |
| **Postmark** | `postmark` | `Standard` templates via `/templates` (`X-Postmark-Server-Token`, never sends), plus test sends via `POST /email` (optional `MessageStream`) | None |

**Results for A/B tests.** `POST /v1/emails/:id/ab-tests/:testId/sync-metrics` reads each version’s counts from the platform that sent it: Braze, Klaviyo, Resend or Mailgun. If the platform has none, Galley says so. How a test is planned and read is in [the guide](guide/audiences-and-translations.md#test-which-version-works-better).

**Audiences.** Rules that show each audience its own copy are written for Marketing Cloud, Braze, Journey Optimizer, Mailgun, Marketo and Eloqua (`packages/compiler/src/dialects.ts`). These three get one finished version.

**Tested:** local stand-in servers for all three (`packages/connectors/test/ecosystem.test.ts`, `packages/connectors/test/v3-enterprise.test.ts`). **Not tested:** live vendor accounts.

## Test sends (Resend, Mailgun, Postmark, SMTP Relay)

`POST /v1/emails/:id/send-test` sends a compiled HTML + `text/plain` preview of a single audience variant to up to 20 recipients, prefixing `[Test]` to the subject line.

- **Signed-in people only.** Assistants and OAuth tokens are refused (`INSUFFICIENT_SCOPE`). Rate-limited to 20 calls per 5 minutes.
- **Colleagues only.** Every address must belong to someone with an active account, or be at one of the company's own sign-in domains. A subdomain counts only if it is listed itself.
- **One sender.** A test comes from the **From address** set on the connection. There is no field for another one. A connection without one can't send tests.
- **The right connection.** Only one that the email's library may use. Without a choice, Galley takes the first of those that has a From address.
- **On record.** The audit log holds every address (`email.test_sent`), also when the provider refused or never answered (`email.test_failed`). `accepted` in the result means the provider took it, not that it was delivered.
- **Separate from deploys.** `TestSendConnector` (`packages/connectors/src/test-send.ts`) supports **Resend** (`POST /emails`), **Mailgun** (`POST /v3/{domain}/messages`), **Postmark** (`POST /email`) and **SMTP Relay** (`smtp`, HTTP relay `POST /send` with Bearer API key or Basic auth, or the local sandbox relay during development). Deploying a campaign to an ESP still never triggers a send.

**Tested:** local stand-in endpoints (`packages/connectors/test/ecosystem.test.ts`, `packages/connectors/test/v3-enterprise.test.ts`, `apps/api/test/v2-platform.test.ts`). **Not tested:** live Resend, Mailgun, Postmark or external SMTP relays.

## Mailgun

An email platform like the others: approved email only, stored as a template, never sent by deploy. Choose the region your account uses, and enter the sending domain and an API key that may manage templates.

- The first deploy creates a template named after the campaign. Its first version is active at once, because Mailgun always makes it so. Nothing is sent by that, but anything already set to send this template would use it. The Release page says so.
- Later deploys add a version and do not make it active. The Release page says which version to activate in Mailgun. The same content is never stored twice.
- Mailgun allows 40 versions of a template. Galley stops there and asks for old ones to be deleted.
- Mailgun also supports internal test sends (`POST /v3/{domain}/messages`) via `TestSendConnector` and aggregate delivery stats (`pullMetrics`).

### What its templates can express

Mailgun's templates have `if` (has a value) and `equal`, and nothing for size, "contains" or "is not". Galley refuses an email it cannot express, before anything is sent to Mailgun, and names the audience and the reason.

| In Galley | In Mailgun |
| --- | --- |
| Name with a fallback | `{{#if recipient.first_name}}…{{else}}fallback{{/if}}` |
| Has a value, in any combination, with other content for everyone else | Yes. `0` and `false` count as no value |
| Is one of several values of one attribute | Yes, if people who match nothing see nothing |
| Is a value, with other content for everyone else | Refused. `equal` shows nothing when it does not match, and Mailgun's engine ignores its `{{else}}` |
| More than, less than, contains, is not | Refused |
| View in browser | Refused. Mailgun has no such link |
| Personal details in the subject | Refused. Mailgun does not document them |

Personal details are read from `recipient.…`, which is where `recipient-variables` arrive. If you pass them once per message with `t:variables` instead, choose that when connecting.

Templates hold no plain-text version. Send with `t:text=yes` so Mailgun makes one.

**Tested:** the calls, against a stand-in built from Mailgun's published API description. The template code, with Mailgun's own open-source engine (`github.com/mailgun/raymond`) on 2026-12-28. **Not tested:** a real Mailgun account.

## Work tools (Jira, Linear, Workfront, Asana)

In addition to Adobe Workfront and Asana, `packages/connectors/src/work.ts` adds two issue-tracker adapters implementing `WorkConnector`:

- **Jira (`jira`):** Calls Jira REST API v3 (`GET /rest/api/3/issue/{id}`, `POST /rest/api/3/issue/{id}/comment`) using Basic (`email:apiToken`) or Bearer auth. Converts Atlassian Document Format (ADF) descriptions into clean plain text (`adfToText`) for campaign briefs and posts comments back as ADF.
- **Linear (`linear`):** Calls Linear's GraphQL API (`POST /graphql`) using a personal API key or Bearer token. Resolves both human identifiers (e.g. `MKT-42`) and UUIDs for briefs and comments.

**Tested:** local stand-ins (`packages/connectors/test/ecosystem.test.ts`). **Not tested:** live Jira Cloud/Server or Linear workspaces.

## Chat notifications (Slack & Microsoft Teams)

Super admins choose which channels hear about what under **Governance > Connections** (`GET/POST /v1/notifications/channels`, `DELETE /v1/notifications/channels/:id`, `POST /v1/notifications/test`):

- **Slack (`slack`):** Supports Incoming Webhooks or the Slack Web API (`chat.postMessage` with a Bot token and channel ID), formatted as Slack Block Kit (`formatSlackBlocks`).
- **Microsoft Teams (`teams`):** Supports Incoming Webhooks (optional Bearer token), formatted as Adaptive Card 1.4 (`formatTeamsCard`).
- **The address is a password.** Anyone who has a webhook address can post with it. It is stored encrypted with the other credentials, only its host is ever shown, error messages leave it out, and disconnecting erases it. Addresses saved by an earlier version are moved the next time the server starts. That version showed them to every signed-in person and to assistants that may read emails, so make new ones in Slack or Teams.
- **Events:** `review_requested`, `review_approved`, `changes_requested`, `comment_mention`, `signature_drift` and `rollout_complete`. A chat outage never holds up a review or a rollout. The list shows when the last alert arrived, or why it didn't.
- **Everyone in the channel sees it.** Alerts name the campaign and what happened, whichever library it belongs to.

**Tested:** local webhook/API stand-ins (`packages/connectors/test/ecosystem.test.ts`, `apps/api/test/v2-platform.test.ts`). **Not tested:** live Slack or Microsoft Teams tenants.

## Real-device render vendors (Litmus & Email on Acid)

Galley's built-in render API (`POST /v1/renders`) runs client simulations in headless Chromium. For teams that want real-device inbox captures, `packages/connectors/src/render-vendors.ts` provides `RenderVendorConnector` adapters wired into the **Checks** page and REST API (`POST /v1/emails/:id/render-vendor` to submit compiled HTML, `GET /v1/emails/:id/render-vendor/:testId` to poll captures):

- **Litmus (`litmus`):** `POST /v1/email_tests` and `GET /v1/email_tests/{id}` (Basic `apiKey:password` or Bearer token).
- **Email on Acid (`eoa`):** `POST /v5/email/tests` and `GET /v5/email/tests/{id}/results` (Basic `apiKey:password`).

**Tested:** local stand-in servers, API submit/poll routes, and the connection check for Email on Acid (`packages/connectors/test/ecosystem.test.ts`, `packages/connectors/test/verify.test.ts`, `apps/api/test/v3-platform.test.ts`). **Not tested:** live Litmus or Email on Acid accounts. Litmus’s public documentation does not describe the address this adapter calls, so confirm it with Litmus first.

## HR systems and directories

Six read-only connectors (`HrConnector`) bring in the work details that signatures need. The list of fields is fixed in code. Pay, ID numbers, birthdays and home addresses are never stored, and mobile numbers only if you switch that on:

- **BambooHR (`bamboohr`):** `GET /api/v1/employees` (`BAMBOO_FIELDS`, Basic API key).
- **Workday (`workday`):** `GET /ccx/api/v1/{tenant}/workers` (`WORKDAY_FIELDS`, Bearer access token, offset paging).
- **Rippling (`rippling`):** `GET /platform/api/employees` (`RIPPLING_FIELDS`, Bearer API token, `next`/`nextCursor` paging). Rippling now documents a newer address, so confirm this one still works.
- **Okta Directory (`okta`):** `GET /api/v1/users?limit=200` (`OKTA_FIELDS`, `SSWS` API token, RFC 5988 `Link` paging).
- **Google Workspace directory (`googledirectory`):** Admin SDK `users.list` (`GOOGLE_FIELDS`, domain-wide delegation `admin.directory.user.readonly`).
- **Microsoft Entra ID (`entra`):** Microsoft Graph `GET /users` (`ENTRA_FIELDS`, client credentials `User.Read.All`).

**Tested:** local stand-ins, paging, work-only allowlists and `verifyConnection` probes (`packages/connectors/test/signatures.test.ts`, `packages/connectors/test/v3-enterprise.test.ts`). **Not tested:** live vendor tenants. Details and privacy rules are in [SIGNATURES.md](SIGNATURES.md#people).

## Websites

An approved landing page can go to your website as a draft. The same rule holds as for email: every stage has approved this exact content, or nothing is sent. Galley never publishes.

### WordPress

1. In WordPress, open **Users > Profile** for an Editor or Administrator and make an application password. The site needs https.
2. In Galley, connect **WordPress** with the site's address, the user name and that password. To leave out the theme's own title, enter one of its page templates, such as `page-no-title` in Twenty Twenty-Five.
3. On a landing page's **Release** page, choose the website and **Save as a draft page**.

What happens there:

- The page is saved as one Custom HTML block. Its styles apply inside its own wrapper only, so they cannot change the rest of the site.
- Before saving, Galley checks that the user may keep unfiltered HTML. Without that right, WordPress removes styles, scripts and forms and leaves the style code on the page as text. Galley refuses instead. This includes sites that set `DISALLOW_UNFILTERED_HTML`, which takes the right from everyone, although WordPress only shows that on an existing page. On a site with no pages yet, the comparison after saving catches it.
- After saving, Galley compares what WordPress kept with what was approved. If anything is missing, the deployment is marked failed and says what was removed. The draft stays, and the next try mends it.
- WordPress normally changes plain text when it shows a page: it curls quotes, turns `--` into a dash and `:)` into a picture, and runs `[text in brackets]` as a shortcode. Galley writes those characters as codes, so visitors read the approved words. If a plugin still changes the text, the Release page says so.
- Later deploys update the draft. WordPress keeps the earlier text as a revision, including edits someone made there. If the page is live, scheduled or private, Galley leaves it alone and makes a new draft.

Pages with audience versions or email links, such as unsubscribe, are refused, because a website shows everyone the same page. Personal details become their fallback. WordPress has no field for the page description, so the Release page shows it for you to add in your search plugin. Pictures keep loading from Galley's address, so that address must be public. The approved content is fixed, but the theme around it is not: preview the draft before publishing.

**Tested** on 2026-12-28 with WordPress 6.9.4 in Docker and the Twenty Twenty-Five theme: Administrator, Editor, Author, an Editor without `unfiltered_html`, and a site with `DISALLOW_UNFILTERED_HTML`. **Not tested:** a hosted site, multisite, other themes, and security or page-builder plugins.

To run it again, start a WordPress with `WP_ENVIRONMENT_TYPE` set to `local`, create the four users with an application password each, then run the command below. It adds test pages. With `DISALLOW_UNFILTERED_HTML` set, add `WP_LIVE_LOCKED=1`, which deletes every page on the site.

```
WP_LIVE_URL=http://127.0.0.1:5980 WP_LIVE_USERS="admin=…,editor=…,author=…,limited=…" pnpm --filter @galley/api exec vitest run test/wordpress.live.test.ts
```

### Adding another CMS

Write the `CmsConnector` interface from `packages/connectors/src/types.ts` in its own file, add it to `PROVIDERS` with kind `cms`, and to `cmsConnector`. The Release page, approval rule, history and audit then work as they are. A connector must compare what the site kept with what was sent, and must never change a page visitors can see. Only WordPress is built.

## Mail relay

A small server you can run beside your own mail server, for mail that no add-in reaches. It adds the approved signature and hands the message back, so mail never goes through Galley or anyone else (`packages/connectors/src/relay-server.ts`, `transport-relay.ts`, `deploy/Dockerfile.relay`). See [SIGNATURES.md](SIGNATURES.md#mail-relay) and [DEPLOYMENT.md](DEPLOYMENT.md#7-optional-mail-relay).
