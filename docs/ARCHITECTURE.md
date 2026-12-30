# Galley architecture

Galley is a governed creation platform for email, landing pages and email signatures. People, AI assistants and design tools all edit the same structured document, and one policy engine decides what is allowed.

## Principles

1. **One document format.** A JSON AST (`packages/ast`). HTML and plain text are always outputs, never sources.
2. **One way to write.** Every client sends operations (`Op` in `packages/governance/src/ops.ts`) to one service, `DocumentService.write`. No client carries its own rules.
3. **Declined is a result.** A write that breaks a rule still applies its valid parts. The rest comes back under `declined`.
4. **Checks run on what ships.** QA parses compiled HTML for every audience version, not just the base.
5. **Agents draft, people release.** No scope exists for requesting review, approving, deploying, sending test emails or mutating brand governance.

## Layout

| Path | Responsibility |
|---|---|
| `packages/ast` | Zod schemas (13 elements, dark mode, Gmail annotations, signature metadata including `eventBadges`), canonical hashing, variant enumeration, a blank signature built from a Brand Book (`signature-start.ts`) |
| `packages/governance` | Roles and scopes, guardrails, operations, QA, brand voice, safe module migration (`migrate.ts`), link and sender-record checks, estimated inbox preview (`deliverability.ts`), the list of checks that ran for an approval record (`evidence.ts`: `checksThatRan`) |
| `packages/compiler` | Email HTML (dark mode, VML backgrounds, Gmail annotations), plain-text MIME (`renderEmailText`), landing pages, signatures (compact/internal/banners/event badges, RFC 6350 vCard), QR codes as SVG (`qr.ts`), HTML/MJML module importer (`import.ts`), platform dialects, deterministic ZIP, `multipart/alternative` EML and the approval record as a page or ZIP (`renderApprovalRecordHtml`, `buildEvidenceZip`) |
| `packages/ai` | One request path to every model, for text and pictures (`gateway.ts`), brief reading, suggested edits, fixes, audience copy and pre-review, a suggested Brand Book from a website, emails or guidelines (`bootstrap.ts`), translation (`localize.ts`), A/B versions (`variants.ts`), advice on screenshots (`vision-qa.ts`) |
| `packages/renderer` | Playwright captures under client profiles, DOM visual metrics & signature thread previews (`visual.ts`), stacked PDF, approval record PDF (`renderEvidencePdf`) |
| `packages/connectors` | 28 platform adapters across 10 interfaces (including Postmark, Workday, Rippling, Okta Directory), connection checks (`verify.ts`), adding a signature to a message in transit (`transport-relay.ts`) and the optional relay server around it (`relay-server.ts`, `relay-main.ts`), local sandbox servers |
| `packages/figma-plugin` | Figma plugin: pull, validate, push |
| `apps/api` | Fastify REST API (`routes/v2.ts`, `routes/v3.ts` et al.), OAuth server, BullMQ worker & repeatable scheduler (`worker.ts`, `services/scheduler.ts`), SSE presence (`services/presence.ts`), `@mention` review threads, audit chain and its signed receipts, Slack/Teams notifications, Postgres schema (`migrations/`) and seed |
| `apps/mcp` | MCP server over Streamable HTTP (`MCP_HOST`, `API_INTERNAL_URL`, `MCP_ALLOWED_HOSTS`) and stdio (36 tools: 22 reference + 14 Galley-added). A thin client of the REST API |
| `apps/web` | Next.js app (builder, Visual Module Studio, SSE presence avatars, `@mention` autocomplete, approval record, real-device vendor renders panel, inline link popover, guest review `/review-guest/[token]`, banners, impact check, Brand Book from a website, headshot cropper, event badges, `/my-signature`) |

## Interface parts

`apps/web/src/ui/kit.tsx` is the only place screens take controls from. Dialogs, lists, menus, tips, messages and toggle groups are built on [`@base-ui/react`](https://base-ui.com) (MIT), which handles focus, keys, screen reader roles and positioning. It has no look of its own, so the styling stays in `kit.tsx`, `layers.tsx` and `select.tsx`. It brings in `@floating-ui` for positioning, also MIT.

Rich text editing (`apps/web/src/ui/builder/rich.tsx`) uses an inline link popover (with URL validation and UTM toggle) and an inline merge-tag picker instead of browser `window.prompt` dialogs.

In the campaign workspace no permanent toolbar covers the page. The toolbar and Ask bar are docked, and section actions stand beside the page or, on a phone, fold into one button on its edge. From 1024 px up, page and panel stand side by side, so a refusal is explained at the field that broke the rule and a suggested change in the panel's list; the page shows only an outline or a mark. Below that the panel is out of sight, so the choices, the suggestion and text formatting open next to the selection. `lib/wide.ts` holds that line. `interface.spec.ts` and `layout.spec.ts` check it. Heights are measured, because fonts and long names change them.

A screen has one solid green button, for the next step. Everything else is outlined or plain. `layout.spec.ts` counts them on the drawn page.

## Document and elements

`Doc` holds `channel`, `lang`, `settings`, campaign `tracking`, optional `variation`, an ordered list of `modules`, and (for signatures) `signatureMeta`. A module instance is a copy of a published module: rows, columns, elements and the guardrails attached to each element. Element ids repeat between modules, so an element is always addressed by module id plus element id.

### Governed elements (13 types)

| Group | Element types | Notes |
|---|---|---|
| Core email & shared | `text`, `button`, `image`, `divider`, `table`, `custom` | `custom` allows admins to author HTML while writers may set declared variable values only |
| Added in v2 | `spacer`, `social`, `callout`, `video` | `spacer` (4–160 px vertical spacing); `social` (1–10 links across LinkedIn, X, GitHub, YouTube, Instagram, Facebook, Website); `callout` (eyebrow, metric, body card with accent left border); `video` (thumbnail image + play CTA bar linking to `videoUrl`) |
| Landing-page only | `accordion`, `carousel`, `form` | Refused on `email` and `signature` channels |

Signatures support `text`, `image`, `button`, `divider`, `spacer` and `social`.

### Document settings & signature metadata

- `DocSettings`: `title`, `subject`, `preheader`, optional `plainTextOverride` (held to the email's rules: allowed link domains, https, banned words, required disclaimers, an unsubscribe tag, no markup or template code) and optional `gmailAnnotation` (`dealBadge`, `promoCode`, `expiresAt`, `logoUrl`; plain words, a real date and an approved image source). Both are checked on save and again by `runQa`, and both are shown to approvers.
- `ModuleStyle`: `background`, `paddingY`, `paddingX`, plus v2 `backgroundImage`, `backgroundSize` (`cover` | `contain`), `borderColor` and `borderRadius`.
- `Doc.signatureMeta` (edited via `set_signature_meta`): `compactModules` (reply/forward signature), `internalRules` (`hideBanners`, `hideDisclaimers`, `internalDomains`), `bannerCampaignKey` and `eventBadges` (up to 20 admin-approved temporary `EventBadge` entries with `key`, `label`, `text`, optional `https://` `url` and inclusive `from`/`to` dates).
- `BrandBook`: `palette`, `fonts`, `spacing`, `logos` (with optional `darkSrc`), `disclaimers`, `prohibited`, `allowedDomains`, `voice`, `variations`, plus v2 `darkMode` (`pageBackground`, `surface`, `text`, `mutedText`, `accent`, `accentText`), `emailWidth` (480–720 px, default 600 px) and `tokens`.

### Visual Module Studio

- **Visual Module Studio (`apps/web/src/app/(app)/admin/modules/[key]/page.tsx`).** Brand admins design reusable modules with a live preview canvas (`POST /v1/modules/preview`) supporting desktop (600 px), mobile (375 px) and dark-mode toggles, multi-column row controls (reorder up/down, move across columns, duplicate), full element editors and guardrails across all 13 element types, and a live Brand Book compliance badge checking spacing scale and palette colors.

A dynamic module embeds its Segment Set by value, so a later admin edit cannot change an approved document. Each segment stores overrides on the base elements. `enumerateVariants` returns every audience combination and refuses to run past 64 rather than skip any.

A document's `channel` is `email`, `landing_page` or `signature`. A signature uses the same write path, approvals and audit, and compiles to a table fragment instead of a page. Personal details are not stored in the document: they are merged from `employees` when drawn. A module instance may carry `when` (countries, dates), and approval covers every resulting version (including each configured `eventBadge`). See [SIGNATURES.md](SIGNATURES.md).

## Newer tables

Every change to the database is a numbered file in `apps/api/migrations`. These came after sign-in services (`0007`):

| Update | Adds | For |
|---|---|---|
| `0008_v2_platform.sql` | `signature_banners`, `signature_banner_events` | Banners in signatures, and daily counts of loads and clicks by banner, version, and the sender's department and country. No recipient is recorded |
| | `signature_sync_schedules` | One schedule for each company, and what its last run found |
| | `ab_tests` | A/B tests: the versions, their results and the winner |
| | `external_review_links` | Guest links, stored as hashes |
| | `notification_channels` | Which events each Slack or Teams connection gets |
| `0009_v3_features.sql` | `employees.event_badge` | The badge someone chose on `/my-signature` |
| | `signature_rollouts.include_aliases` | Whether a rollout also reaches a person's other Gmail addresses |
| | `sla_reminder_log` | One reminder a day for each overdue step |
| `0010_guest_links_and_measured_tests.sql` | `external_review_links.review_id`, `content_hash` | Ties a link that can sign to one review of one version |
| | `ab_tests.plan`, `connection_id` | The click rate and improvement a test was planned for, fixed before results arrive, and where the results come from |
| `0011_banner_approvals.sql` | `signature_banners.library_id`, `review`, `live`, `edited_by` | Who has to approve a banner, and the approved copy that runs while the next one is edited. Banners that were running go back to draft, because nobody had approved them |
| | `signature_mailboxes.aliases` | What a person's other addresses held before a rollout, so undoing puts it back |
| | `signature_sync_schedules.updated_by` | Whose permissions a schedule runs with |
| `0012_alert_results.sql` | `notification_channels.last_sent_at`, `last_error` | Shows when alerts stop arriving |

## Error contract

| Code | HTTP | Meaning |
|---|---|---|
| `INSUFFICIENT_SCOPE` | 403 | The connection lacks a scope. Checked first |
| `PERMISSION_DENIED` | 403 | The person's role lacks the permission |
| `GUARDRAIL_VIOLATION` | 200 with `declined[]`, or 403 if nothing applied | A value breaks an admin rule |
| `LOCKED_CONTENT` | 200 with `declined[]`, or 403 if nothing applied | The target cannot be edited |
| `VERSION_CONFLICT` | 409 | `save_version` is stale. Nothing applied |
| `FIELD_NOT_ENABLED` | 422 | The library disables that setting. The whole call is refused |
| `RELEASE_BLOCKED` | 409 | QA or approvals are not satisfied |

The original brief asked for three separate 403 classes. The reference product's published contract applies the valid part of a write and reports the rest. The table satisfies both.

## Approvals, guest review and notifications

An approval is bound to a SHA-256 hash of the canonical document (`contentHash`) and the compiled output (`outputHash`). Editing or changing Brand Book rules voids earlier approvals. Deployment recomputes the hash, reruns QA and rechecks every stage on the server.

**Guest review, without an account (`/review-guest/[token]`).** People who edit or review can make a link that runs out, by default after 14 days (`POST /v1/emails/:id/external-review`). Only a SHA-256 hash of its token is stored, and `DELETE /v1/emails/:id/external-review/:linkId` cancels it. A guest sees every version of the email, but only the notes they started and the answers to them.

A link that can sign is a delegation. Only the person whose turn it is can make one, and never someone who asked for the review themselves. It belongs to that review, that step and that content hash, and works once. When a guest signs, `ReviewService.decideAsGuest` checks again that the host could still sign, and records both names. Guest actions are audited under `ext:<linkId>`.

**Live presence (SSE) & `@mention` review threads.**
- `PresenceService` (`apps/api/src/services/presence.ts`) tracks active viewers per `tenantId:emailId` room with a 45-second TTL. Clients heartbeat every 25 seconds via `POST /v1/emails/:id/presence`, subscribe to live updates over Server-Sent Events at `GET /v1/emails/:id/presence` (`Accept: text/event-stream`, 20-second keepalives; returns a JSON snapshot without the SSE header), and leave immediately on unmount/pagehide via `DELETE /v1/emails/:id/presence`.
- `GET /v1/users/mentionable` lists active workspace users for `@mention` autocomplete in comment threads (`apps/web/src/ui/comments.tsx`). On comment creation, `parseMentions` (`apps/api/src/services/reviews.ts`) resolves `@Name`, `@"First Last"` and `@email` tokens, records matched mentions in `comment.added` audit entries, and dispatches non-blocking `comment_mention` Slack/Teams notifications.

**BullMQ recurring scheduler (`apps/api/src/services/scheduler.ts`, `apps/api/src/worker.ts`).** On startup, `SchedulerService.registerRepeatableJobs` idempotently registers two BullMQ repeatable schedulers on the `renders` queue:
- `scheduler:sla`, every 15 minutes, or now with `POST /v1/scheduler/sla-check`. Finds steps past their due date with no decision, and reminds the chat channels about each one at most once a day (`sla_reminder_log`).
- `scheduler:signature-sync`, every 5 minutes. Runs each company's schedule when it is due. A run compares the people systems with Galley and changes nobody: someone still looks at the import and applies it. If automatic rollout is on, it also sends approved signatures to people whose own is out of date, under the same rules as a rollout by hand. Otherwise it looks once a day for signatures their owners changed in Gmail, and leaves those alone. It acts in the name of whoever last saved the schedule, so it stops when that person leaves or loses the role. The same news is sent to chat once, not on every run.

**Chat notifications.** Review requests, overdue SLA reminders, approvals, change requests, `@mentions`, signature drift alerts and completed rollouts go to the Slack and Microsoft Teams channels that ask for them (`apps/api/src/services/notifications.ts`, `GET/POST /v1/notifications/channels`, `POST /v1/notifications/test`). Work never waits for chat. Each channel keeps when an alert last arrived and why the latest one failed, and **Connections** shows both. Channels belong to the whole company, so anyone in one sees the names of campaigns from every library.

## Audit chain, approval record & external anchor

Each entry stores the previous entry's hash and its own hash over canonical JSON. Appends take a per-tenant advisory lock inside the same transaction as the change. A database trigger rejects UPDATE, DELETE and TRUNCATE. `GET /v1/audit/verify` recomputes the chain.

- **Approval record (`GET /v1/emails/:id/evidence?format=json|pdf|zip`, `apps/api/src/services/evidence.ts`).** Issued only while every stage has approved the current version, and only after the checks pass again at that moment. Anything else gets `RELEASE_BLOCKED` with the reasons. It holds the content hash, who approved which stage and when (for a guest, also who invited them), each check that ran and what it found, the head of the audit chain, and where Galley placed the work. Every issue is written to the audit log. The seal is an HMAC with a key derived from `SECRET_KEY`, so only this server can make one. The ZIP holds `evidence.json`, `approval-record.pdf` and the pages reviewers saw, each with its hash in the record.
- **Checking a record (`POST /v1/evidence/check`).** Says whether this server issued it, whether the record or its files were changed, and whether the approval still stands. A new `SECRET_KEY` makes older records impossible to check. Records in the first format (`galley.evidence.v1`) carried a plain hash that anyone could recompute, so they prove nothing.
- **Signed receipts of the audit log (`GET /v1/audit/anchor`, `POST /v1/audit/anchor/check`).** Someone with full control of the database could drop the triggers and rewrite the whole chain, and the result would look intact. A receipt says where the log stood (`{ tenantId, seq, hash, entries, valid, anchoredAt }`), signed with a key derived from `SECRET_KEY`. Kept somewhere else and checked later, it shows whether the log still says everything it said then. [`deploy/scripts/anchor-audit-head.sh`](../deploy/scripts/anchor-audit-head.sh) stores one on a schedule; the check accepts its records too.

## Compiler, plain text and module import

AST compiles directly to table-based HTML, not through MJML. Reasons: MJML 5 buttons have no VML shape in classic Outlook, and Galley needs stable element markers, per-branch output and byte-identical results. Text that contains a platform's own script syntax is converted to entities so it can never execute.

Key v2 compiler capabilities:

- **Configurable width & VML backgrounds.** Outer wrapper width follows `brand.emailWidth` (480–720 px, default 600 px). Modules with `backgroundImage` emit CSS `background-image` plus Outlook `<!--[if gte mso 9]><v:rect><v:fill type="frame" ...>` VML wrappers.
- **Brand-aware dark mode & logo swaps.** Emits `@media (prefers-color-scheme:dark)` plus Outlook `[data-ogsc]`/`[data-ogsb]` rules driven by `BrandBook.darkMode`. Images matching a Brand Book logo with `darkSrc` emit paired light/dark `<img>` tags (`g-logo-light` / `g-logo-dark`) with dark images hidden from classic Outlook (`mso-hide:all`).
- **Gmail Promotions annotations.** When `doc.settings.gmailAnnotation` is set, emits sanitized `<script type="application/ld+json">` blocks for `Organization` and `DiscountOffer`.
- **Deterministic plain text & exports.** `renderEmailText` produces 76-column wrapped `text/plain` MIME (honoring `plainTextOverride`), exposed at `GET/PATCH /v1/emails/:id/plain-text`, bundled in `multipart/alternative` EML (`toEml`/`buildEml`) and ZIP exports (`toZip`/`buildZip` with `email.html` + `email.txt` / `plain-text.txt`).
- **HTML / MJML module importer (`packages/compiler/src/import.ts`).** `POST /v1/modules/import` parses raw HTML or MJML markup with a self-contained tokenizer, maps markup to governed AST elements, and names everything it leaves out, such as `<script>`, `<style>` and forms. Markup is read in one pass (`markup.ts`) with limits on length, tags and nesting (`IMPORT_LIMITS`). Previewing and saving both need `module.manage`; saving also needs `save: true`.

| Platform | Where audience logic goes |
|---|---|
| Salesforce Marketing Cloud | Inline AMPscript |
| Braze | Inline Liquid |
| Adobe Journey Optimizer | Inline `{%#if%}` expressions |
| Mailgun | Inline Handlebars `if` and `equal` (refuses unsupported operators before deploy) |
| Marketo | Velocity in an email script token. Marketo documents no API to create one, so Galley checks for it and shows the script to paste |
| Eloqua | A Dynamic Content asset, plus field merge assets. Same treatment |

Modern ESP connectors (`klaviyo`, `resend`, `postmark` in `packages/connectors/src/modern-esp.ts`) accept compiled `Package` HTML and plain text as drafts or templates and never send or publish.

## Deliverability checks, real-device renders and safe upgrades

- **Inbox envelope preview (`GET /v1/emails/:id/inbox-preview`).** Grapheme-aware truncation, emoji count and copy tips for Gmail Desktop, Apple Mail iOS, Outlook Desktop and Outlook Mobile.
- **Link and picture check (`POST /v1/emails/:id/check-links`).** Opens each address with `apps/api/src/services/link-opener.ts`: public https only, one redirect at a time, with every address checked again at connect time, so neither a DNS answer nor a redirect can reach a private one. Each link is `works`, `broken` or `not_checked` with a reason; merge tags, `mailto:` and addresses that refuse automated visits are never counted as fine. Also reports missing tracking and sites the Brand Book or module does not allow.
- **Sender records (`GET /v1/deliverability/domain`).** Looks up SPF, DMARC, BIMI and DKIM in public DNS. Each is `found`, `none` or `not_looked_up` (the lookup itself failed), with what the record shows to be wrong. DKIM needs a selector, so without one Galley tries common names and says that finding none proves nothing. It sees no mail, so it gives no score and does not say that mail will pass.
- **Real-device render vendor submission (`POST /v1/emails/:id/render-vendor`, `GET /v1/emails/:id/render-vendor/:testId`).** Submits compiled HTML to a connected Litmus or Email on Acid account and polls client captures (tested against local sandboxes; built-in `/v1/renders` remains headless Chromium simulation).
- **Module updates (`POST /v1/emails/:id/modules/:moduleId/upgrade`).** `migrateModuleInstance` (`packages/governance/src/migrate.ts`) moves an outdated module instance to the latest published version. Copy goes only to the slot it came from, matched by number, type and name, or by a type and name that only one slot has. Never by position. Copy the new version refuses is replaced with the module's own and listed under `declined` with what it said; audience copy follows the same rules. Saving runs the `update_module_version` operation, and `apply: false` shows the same plan.
- **Impact check (`GET /v1/governance/blast-radius`).** Compares the unarchived emails and signatures the person can see with the published modules and required disclaimers. An unknown module, library or disclaimer key is a 404 that names it, and a disclaimer that nothing requires is a 422, so neither looks like “nothing affected”. `compared` says what was looked at, and `not_checked` lists work it could not read.

## Identity

Web sessions use an HTTP-only cookie. Connections use OAuth 2.1 authorization code with PKCE and dynamic client registration, or a device code for programs without a browser. The API is the authorization server. The API applies scope, then role, and reads the person's role and libraries on every request, so removing access ends open sessions and tokens at once.

The MCP server is a resource server that publishes RFC 9728 metadata. Its tokens name it as their audience, and the API refuses them. The MCP server exchanges each one at `/oauth/token` for a token the API accepts, and proves it is the MCP server with an internal key. Its **36 tools** (22 reference + 14 Galley-added) hold no rules of their own. In containerized deployments (`apps/mcp/src/http.ts`, `server.ts`), `MCP_HOST` controls the bind interface, `API_INTERNAL_URL` routes internal API/token-exchange traffic over Docker's private network while preserving the public `API_URL` in OAuth metadata and edit links, and `MCP_ALLOWED_HOSTS` configures the DNS-rebinding host allowlist.

Single sign-on is OpenID Connect with PKCE, state and nonce. Directory sync is SCIM 2.0 at `/scim/v2`, with tokens of its own that open nothing else. Both change people through `services/directory.ts`, which turns groups into a role, never touches a super admin's role, and ends sessions and tokens when someone is switched off. See [SSO_AND_SCIM.md](SSO_AND_SCIM.md).

Rate limits count per person or token. Only a live session or token earns its own allowance. Made-up credentials share the limit of the address they come from.

## Web app

The browser talks only to the web app's own origin. The route handler at `apps/web/src/app/api/[...path]` passes requests on to the API, so cookies are never sent across origins. The email preview is a sandboxed frame that cannot run scripts. Saves go through one queue, so two quick edits cannot conflict with each other.

## Brand Books and modules

Palette, words, domains and voice are checked on every edit to a campaign. The spacing scale and approved logos are checked when a module is saved or published, against every Brand Book the module is used with. Changing the scale later does not alter published modules: each one must meet it the next time it is saved.

Publishing a module as mandatory blocks release of campaigns that still use an older version. Marketers can see what an update would change, then apply it, one section at a time. Admins can see which work it affects with the impact check. A new draft made from a template starts on the current module versions.

## Connections and the optional mail relay

Credentials are encrypted with `SECRET_KEY`. Disconnecting erases them and keeps the row, so past deployments still show where they went. Adapters implement one of ten small interfaces in `packages/connectors/src/types.ts`: `EmailConnector`, `TestSendConnector`, `WorkConnector`, `ReviewConnector`, `AssetConnector`, `HrConnector`, `MailboxConnector`, `CmsConnector`, `ChatConnector` and `RenderVendorConnector` (**28 platform adapters** total). `POST /v1/connections/:id/verify` and `POST /v1/settings/llm/verify` check a connection without changing anything, and say `not_checked` where that is impossible. See [CONNECTIONS.md](CONNECTIONS.md).

A company that wants signatures added on its own mail server can run the relay (`createRelayServer` in `packages/connectors/src/relay-server.ts`, packaged as `deploy/Dockerfile.relay`). Its mail server hands it a message over HTTP and gets it back signed. If the relay cannot reach Galley, or cannot read the message, the message comes back unchanged. It asks `GET /v1/relay/signature`, which answers with what a rollout last gave that person, and with nothing when no rollout has reached them or theirs was undone. That route opens only for the relay's own key (`RELAY_API_TOKEN`) or a signed-in brand admin. With several companies on one server, `RELAY_TENANT` names the one the key serves. It has never run behind a real mail server.

## Self-hosting & production deployment

[DEPLOYMENT.md](DEPLOYMENT.md) covers one server with one domain and automatic HTTPS, the optional relay, backups, and keeping audit receipts outside the server.
