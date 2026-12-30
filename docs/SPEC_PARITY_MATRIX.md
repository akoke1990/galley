# Parity matrix

Source: Stensul's public developer documentation, platform page and REST reference, read on 2026-12-27. This file describes behavior in our own words. Galley shares no code, branding or tool names with Stensul and is not affiliated with it.

Status: **Built** has code and an automated test. **Sandbox** is built and tested against a local server that imitates the vendor's documented API, not a real account. **Not built** is out of scope for this version.

## MCP tools (22 of 22 reference tools + 14 Galley tools = 36 total)

| Reference tool | Galley tool | Scope | Test |
|---|---|---|---|
| `stensul-check-auth` | `galley_check_auth` | none | `apps/mcp/test` |
| `stensul-get-auth-url` | `galley_get_auth_url` | none | `apps/mcp/test` |
| `stensul-health` | `galley_health` | none | `apps/mcp/test` |
| `stensul-get-libraries` | `galley_get_libraries` | libraries:read | `apps/mcp/test` |
| `stensul-list-emails` | `galley_list_emails` | emails:read | `apps/mcp/test` |
| `stensul-read-email` | `galley_read_email` | emails:read | `apps/mcp/test` |
| `stensul-build-email` | `galley_build_email` | emails:write, emails:read | `apps/mcp/test` |
| `stensul-create-email` | `galley_create_email` | emails:write, libraries:read | `apps/mcp/test` |
| `stensul-copy-email` | `galley_copy_email` | emails:write, emails:read | `apps/mcp/test` |
| `stensul-update-email-content` | `galley_update_email_content` | emails:write, emails:read | `apps/mcp/test` |
| `stensul-update-email-settings` | `galley_update_email_settings` | emails:write, emails:read | `apps/mcp/test` |
| `stensul-add-email-module` | `galley_add_email_module` | emails:write, emails:read, libraries:read | `apps/mcp/test` |
| `stensul-delete-email-module` | `galley_delete_email_module` | emails:write, emails:read | `apps/mcp/test` |
| `stensul-apply-email-variation` | `galley_apply_email_variation` | emails:write | `apps/mcp/test` |
| `stensul-list-gallery-images` | `galley_list_gallery_images` | dam:read | `apps/mcp/test` |
| `stensul-upload-images` | `galley_upload_images` | images:write | `apps/mcp/test` |
| `stensul-image-upload-session` | `galley_image_upload_session` | images:write | `apps/mcp/test` |
| `stensul-preview-email` | `galley_preview_email` | emails:read, plus renders:write | `apps/mcp/test` |
| `stensul-run-quality-check` | `galley_run_quality_check` | emails:read | `apps/mcp/test` |
| `stensul-list-segment-sets` | `galley_list_segment_sets` | dynamic-content:read | `apps/mcp/test` |
| `stensul-apply-segment-set` | `galley_apply_segment_set` | dynamic-content:write, emails:read | `apps/mcp/test` |
| `stensul-update-segment-content` | `galley_update_segment_content` | dynamic-content:write, emails:read | `apps/mcp/test` |

Galley adds 14 tools, for **36 MCP tools total**:

| Galley-added tool | What it does | Scope | Test |
|---|---|---|---|
| `galley_render_test` | Start Chromium client-simulation render test | renders:write, emails:read | `apps/mcp/test/agent.test.ts` |
| `galley_get_render` | Read render results and share URL | emails:read | `apps/mcp/test/agent.test.ts` |
| `galley_localize_email` | Create linked translation drafts | emails:write, emails:read | `apps/mcp/test/agent.test.ts` |
| `galley_check_translation` | Compare linked translation drift against source | emails:read | `apps/mcp/test/agent.test.ts` |
| `galley_get_brief` | Read campaign brief from connected work tools | emails:write, emails:read | `apps/mcp/test/agent.test.ts` |
| `galley_upgrade_module` | Preview or apply safe module upgrade with migration diff | emails:write, emails:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_get_plain_text` | Compiled `text/plain` MIME, override and inbox preview metadata | emails:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_check_links` | Open every link and picture Galley can reach, and list the ones it did not open and why | emails:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_bootstrap_brand` | Suggest a Brand Book and starter modules from a website, emails or guidelines, naming where each value came from (never saves) | libraries:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_import_module` | Preview-only HTML or MJML module conversion that names what it leaves out (never saves). For people who manage modules | libraries:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_list_ab_tests` | List an email's A/B tests, with what the results show so far and whether it could be luck | emails:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_blast_radius` | List campaigns and signatures that use an older module version or lack a required disclaimer. A module, library or disclaimer key that does not exist is an error, not an empty list | libraries:read | `apps/mcp/test/v2-tools.test.ts` |
| `galley_get_evidence` | Issue the approval record of approved work, sealed with a key only the server holds. Refused, with reasons, for anything else | emails:read | `apps/mcp/test/v3-tools.test.ts` |
| `galley_list_presence` | List active viewers/editors on a campaign to avoid edit collisions | emails:read | `apps/mcp/test/v3-tools.test.ts` |

Parameters left out of the reference tools: `callback_url`, `project_id` (a free-text `project` instead), `type` on create and copy, `include`, `has_modules_locked`, `target: studio`, `libraryId` on applying a Segment Set, and sorting by date for galleries and libraries.

Behaviors carried over: content addressed by position when building and by module plus element id when editing; `save_version` on writes with 409 on conflict; partial application with declined items; numbered questions and a list token when a module name is ambiguous; confirmation before a deletion removes more than was asked; no tool to send, schedule, approve, deploy or mutate brand rules.

## REST resources

The reference API is versioned under `/external-api/v1`. Galley's is under `/v1`, with an OpenAPI 3.1 document at `/docs/json`.

| Reference resource | Galley | Test |
|---|---|---|
| `GET /me` | `GET /v1/me` | `people.test.ts` |
| `GET /libraries`, `GET /libraries/{id}` | `GET /v1/libraries`, `GET /v1/libraries/{id}` | `slice.test.ts`, `people.test.ts` |
| `GET /libraries/{id}/modules/{key}` | Included in `GET /v1/libraries/{id}` | `people.test.ts` |
| `POST /modules`, `PUT /modules/{id}` | `POST /v1/modules` saves the next draft, `POST /v1/modules/{key}/publish` releases it | `people.test.ts` |
| `GET /emails`, `POST /emails`, `GET /emails/{id}`, `PATCH /emails/{id}` | Same paths under `/v1` | `slice.test.ts` |
| `PATCH /emails/{id}/content`, `POST /emails/{id}/modules` | `PATCH /v1/emails/{id}/content` with a list of operations, including `add_module` | `slice.test.ts` |
| `POST /emails/{id}/copies` | `POST /v1/emails` with `copy_of` | `builder.spec.ts` |
| `GET /emails/{id}/layout` | `doc` in `GET /v1/emails/{id}` | `slice.test.ts` |
| `GET /emails/{id}/render/html` | `GET /v1/emails/{id}/html` | `builder.spec.ts` |
| `GET /emails/{id}/render/png`, `/render/pdf` | `POST /v1/renders`, then `GET /v1/renders/{id}` | `live-check.mjs`, `lifecycle.spec.ts` |
| `GET /proofs/{id}` | `GET /v1/renders/{id}`, shared at `GET /share/{token}` | `live-check.mjs` |
| `POST /images` | `POST /v1/images`, `/from-urls`, `/sessions` | `fixes.test.ts`, `apps/mcp/test/agent.test.ts` |
| `GET /reviewers` | Approval stages are roles, set per library. `GET /v1/users` lists people | `people.test.ts` |
| `GET /settings`, `GET /capabilities` | Per library, in `GET /v1/libraries/{id}` | `slice.test.ts` |
| Element-level HTML renders (`/render/elements`, `/isolated`) | | Not built |
| SCIM `Users`, `Groups`, `Schemas` | Same resources under `/scim/v2`, with `ResourceTypes` and `ServiceProviderConfig` | `scim.test.ts` |
| SCIM `Bulk` | | Not built |

### Additional v2 REST resources

| Resource | Purpose | Test |
|---|---|---|
| `GET/PATCH /v1/emails/{id}/plain-text`, `GET /v1/emails/{id}/inbox-preview` | Text version, Gmail deal & inbox truncation metadata, held to the email's rules | `v2-platform.test.ts`, `email-rules.test.ts` |
| `POST /v1/emails/{id}/send-test`, `POST /v1/emails/{id}/check-links`, `GET /v1/deliverability/domain` | Test emails to colleagues only, a check of links and pictures, and a lookup of SPF, DKIM, DMARC and BIMI records | `v2-platform.test.ts`, `email-rules.test.ts` |
| `POST /v1/emails/{id}/modules/{moduleId}/upgrade`, `GET /v1/governance/blast-radius` | Module updates that list what they replace, and the work a change affects | `v2-platform.test.ts`, `email-rules.test.ts` |
| `GET/POST /v1/emails/{id}/ab-tests`, `PATCH /v1/emails/{id}/ab-tests/{testId}`, `POST .../sync-metrics`, `POST .../use` | A/B tests planned before they start, results from the platform that sent them, and putting the winner in the email | `experiments.test.ts` |
| `POST /v1/emails/{id}/ai/localize`, `/ai/ab-variants`, `/ai/vision-qa`, `POST /v1/brand-books/bootstrap` | AI: translate a linked translation, write A/B versions, look at screenshots, suggest a Brand Book | `guest-and-translation.test.ts`, `ai-engine.test.ts`, `v2-platform.test.ts` |
| `POST /v1/modules/import` | HTML / MJML module import (preview or save draft), both for people who manage modules | `v2-platform.test.ts`, `email-rules.test.ts` |
| `GET/POST /v1/emails/{id}/external-review`, `DELETE /v1/emails/{id}/external-review/{linkId}`, `GET /v1/ext-review/{token}`, `POST .../comments`, `POST .../approve` | Guest links for people without an account, who can sign only when someone passes them their own turn, and Veeva filing | `v2-platform.test.ts`, `guest-and-translation.test.ts` |
| `GET/POST /v1/notifications/channels`, `DELETE /v1/notifications/channels/{id}`, `POST /v1/notifications/test` | Which events go to Slack and Microsoft Teams, and whether the latest one arrived | `v2-platform.test.ts` |
| `POST /v1/connections/{id}/verify`, `POST /v1/settings/llm/verify` | Sign in and read once, for 28 kinds of connection and the model providers. Answers `ok`, `failed` or `not_checked` | `verify.test.ts`, `ecosystem.test.ts`, `honest-claims.test.ts` |
| `GET/POST /v1/signatures/banners`, `PATCH/DELETE /v1/signatures/banners/{id}`, `POST .../review`, `POST .../review/decision`, `POST .../status`, `GET .../analytics`, `GET /b/{id}/image`, `GET /b/{id}/click` | Banners that the library's own approvers sign before anyone sees them, with daily counts that name no recipient | `signature-gates.test.ts`, `signatures.test.ts` |
| `GET/PUT /v1/signatures/sync-schedule`, `POST .../run`, `GET /v1/people/{id}/vcard\|qr`, `POST /v1/my-signature/vcard\|qr` | A schedule that compares people systems and changes nobody, contact cards (`.vcf`) and QR codes | `signatures.test.ts` |

### Additional v3 REST resources

| Resource | Purpose | Test |
|---|---|---|
| `GET/POST/DELETE /v1/emails/{id}/presence`, `GET /v1/users/mentionable` | Who else has a campaign open, live, and `@mention` names | `v3-platform.test.ts` |
| `POST /v1/emails/{id}/render-vendor`, `GET /v1/emails/{id}/render-vendor/{testId}` | Captures from real mail programs through Litmus or Email on Acid | `v3-platform.test.ts` |
| `GET /v1/emails/{id}/evidence?format=json\|pdf\|zip`, `POST /v1/evidence/check` | Approval record of approved work, and a check that this server issued it and nobody changed it | `honest-claims.test.ts`, `evidence.test.ts`, `v3-compiler.test.ts`, `v3-pdf.test.ts` |
| `GET /v1/audit/anchor`, `POST /v1/audit/anchor/check` | A signed receipt of where the audit log stands, and a check that the log still matches one | `v3-platform.test.ts` |
| `POST /v1/scheduler/sla-check`, and the jobs `scheduler:sla` and `scheduler:signature-sync` | One reminder a day for each overdue step, and the signature schedule | `v3-platform.test.ts` |
| `GET /v1/people/{id}/aliases`, `POST /v1/signatures/rollouts` (`include_aliases`) | A person's other Gmail addresses, and rolling out to them | `v3-platform.test.ts` |
| `GET /v1/relay/signature` + standalone `createRelayServer` (`POST /stamp`, `/stamp/batch`, `GET /health`) | The signature a rollout gave one person, and the optional relay that adds it on a company's own mail server | `v3-platform.test.ts`, `v3-enterprise.test.ts` |

## The three 403 classes

| Reference case | Galley code | Test |
|---|---|---|
| Role lacks the permission, or the connection lacks a scope | `PERMISSION_DENIED`, `INSUFFICIENT_SCOPE` | `policy.test.ts`, `apps/mcp/test/access.test.ts` |
| Content breaks a guardrail | `GUARDRAIL_VIOLATION`, with the rule and allowed values | `policy.test.ts`, `lifecycle.spec.ts` b2 |
| Content is locked | `LOCKED_CONTENT` | `policy.test.ts`, `people.test.ts`, `lifecycle.spec.ts` b2 |

## Guardrails

| Rule | Where | Test |
|---|---|---|
| Locked elements, fixed headers and footers | `policy.ts`, `ops.ts` | `policy.test.ts` |
| Palette per element and per brand | `policy.ts` | `policy.test.ts` |
| Minimum and maximum characters | `policy.ts` | `policy.test.ts` |
| Font sizes, hideable elements, required alt text | `policy.ts` | `policy.test.ts` |
| Link domains and https (including `social`, `video`, the text version and `gmailAnnotation` logos) | `policy.ts`, `ops.ts`, `qa.ts` | `policy.test.ts`, `v2-policy.test.ts`, `email-rules.test.ts` |
| Tracking parameters: defined, required, accepted values | `policy.ts` | `policy.test.ts` |
| Custom elements: variable values only | `policy.ts` | `policy.test.ts` |
| Prohibited terms (hard, including `plainTextOverride` and `gmailAnnotation`), brand voice (advisory) | `voice.ts`, `ops.ts`, `qa.ts` | `policy.test.ts`, `v2-policy.test.ts` |
| Spacing scale and approved logos, on modules | `routes/admin.ts` | `people.test.ts` |
| Mandatory and optional module updates, with refused copy listed | `ops.ts`, `migrate.ts` | `qa.test.ts`, `migrate.test.ts`, `email-rules.test.ts` |
| Compact signature modules & person-tag validation | `ops.ts`, `qa.ts` | `v2-policy.test.ts`, `qa.test.ts` |

## Platform

| Capability | Galley | Status | Test |
|---|---|---|---|
| Libraries by brand, region or unit, with scoped access | `apps/api` | Built | `slice.test.ts`, `people.test.ts` |
| Brand Book: palette, dark mode palette, email width, fonts, spacing, logos (+ `darkSrc`), disclaimers, terms, voice | `apps/web` admin, `packages/ast` | Built | `lifecycle.spec.ts` a, `builder.spec.ts`, `schema.test.ts` |
| Module builder (Visual Module Studio) with live desktop/mobile/dark preview, multi-column controls, full element guardrails, Brand Book compliance badge, drafts, publishing & HTML/MJML importer | `apps/web` admin (`/admin/modules/[key]`), `compiler/import.ts` | Built | `lifecycle.spec.ts` a, `import.test.ts`, `v2-platform.test.ts` |
| Drag-and-drop builder, inline link popover & merge-tag picker, undo, snapshots, live preview | `apps/web` editor (`ui/builder/rich.tsx`) | Built | `builder.spec.ts` |
| Who else is here, live, and `@mentions` in review notes | `services/presence.ts`, `services/reviews.ts`, `routes/v3.ts`, `ui/email-v2/presence.tsx`, `ui/comments.tsx` | Built | `v3-platform.test.ts`, `v3-tools.test.ts` |
| Spacer, social links, callout and video elements under the same rules, and background pictures in classic Outlook | `ast/schema.ts`, `compiler/email.ts`, `governance/policy.ts` | Built | `schema.test.ts`, `v2-email.test.ts`, `v2-policy.test.ts` |
| Dark mode from the Brand Book, a second logo for dark backgrounds, and the email's width | `compiler/email.ts` | Built | `v2-email.test.ts` |
| Inbox preview for 4 mail programs, estimated from typical widths, & Gmail Promotions annotations (`application/ld+json`) | `governance/deliverability.ts`, `compiler/email.ts` | Built | `deliverability.test.ts`, `v2-email.test.ts`, `v2-platform.test.ts` |
| Deterministic `text/plain` MIME + `multipart/alternative` EML & ZIP (`email.html` + `email.txt`) | `compiler/email.ts`, `compiler/export.ts` | Built | `compiler.test.ts`, `v2-email.test.ts`, `v2-platform.test.ts` |
| Module updates with a preview of what changes | `governance/migrate.ts`, `routes/v2.ts` | Built | `migrate.test.ts`, `email-rules.test.ts`, `v2-tools.test.ts` |
| Impact check: work that uses an older module version or lacks a required disclaimer | `routes/v2.ts` | Built | `honest-claims.test.ts`, `v2-platform.test.ts`, `v2-tools.test.ts` |
| Link and picture check, and a lookup of SPF, DKIM, DMARC and BIMI records | `governance/deliverability.ts`, `services/link-opener.ts` | Built | `honest-claims.test.ts`, `deliverability.test.ts` |
| A/B tests: how many people a test needs, whether a difference is real, and a winner that a person picks | `governance/experiment.ts`, `services/experiments.ts` | Built. Results from Braze, Klaviyo, Resend and Mailgun: Sandbox | `experiment.test.ts`, `experiments.test.ts`, `ecosystem.test.ts` |
| Guest review without an account (`/review-guest/[token]`) | `routes/v2.ts`, `services/reviews.ts`, `app/review-guest` | Built | `v2-platform.test.ts`, `guest-and-translation.test.ts`, `editing.spec.ts` |
| Campaign lifecycle from brief to deployment | whole stack | Built | `lifecycle.spec.ts` |
| Landing pages with accordion, carousel and form | `compiler/landing.ts` | Built | `compiler.test.ts`, `builder.spec.ts` |
| Brief to draft from Markdown, text, PDF or DOCX | `packages/ai` | Built | `ai.test.ts`, `lifecycle.spec.ts` b1 |
| Bring your own model: OpenAI, Anthropic, Google, compatible endpoints (+ a check that the key works and the model exists) | `packages/ai`, `connectors/verify.ts` | Built. Live providers need your keys and were not called in testing (OpenAI requests set `store: false`) | `ai.test.ts`, `ecosystem.test.ts` |
| Segment Sets with ordered rules and a fallback, on a section or the whole email | `ops.ts`, `variants.ts` | Built | `policy.test.ts`, `people.test.ts`, `builder.spec.ts` |
| QA on every audience version | `qa.ts` | Built | `qa.test.ts` |
| Accessibility checks against WCAG 2.1 AA | `qa.ts` | Built. A pass is not a certification | `qa.test.ts`, `lifecycle.spec.ts` c |
| Linked translations that follow their original and keep translated words, also when a section moves to a newer version | `services/translation.ts` | Built | `guest-and-translation.test.ts`, `apps/mcp/test/agent.test.ts` |
| Render previews across clients (light & dark) + DOM visual metrics | `packages/renderer` | Built as a simulation in Chromium, not real clients | `render.test.ts`, `apply.test.ts`, `v2-renderer.test.ts` |
| Real device and client renders (Litmus & Email on Acid adapters + API routes & Checks panel) | `connectors/render-vendors.ts`, `routes/v3.ts`, `ui/email-v2/vendor-renders.tsx` | Sandbox. Adapters and API submit/poll verified against local stand-ins; built-in `/v1/renders` remains Chromium simulation; no live Litmus/EOA account tested | `ecosystem.test.ts`, `v3-platform.test.ts` |
| Render testing API | `POST /v1/renders` | Built | `live-check.mjs` |
| Stacked PDF of every version | `packages/renderer` | Built | `render.test.ts`, `lifecycle.spec.ts` d |
| Approval record for approved work (JSON, PDF, ZIP), sealed with a key only the server holds, and a way to check one | `services/evidence.ts`, `governance/evidence.ts`, `compiler/export.ts`, `renderer/pdf.ts` | Built | `honest-claims.test.ts`, `evidence.test.ts`, `v3-compiler.test.ts`, `v3-pdf.test.ts` |
| Comments, `@mentions`, approval stages, due dates and reminders | `services/reviews.ts`, `services/scheduler.ts`, `routes/v3.ts` | Built | `slice.test.ts`, `lifecycle.spec.ts` e, `v3-platform.test.ts` |
| Hash-linked audit log, JSON/CSV export, and signed receipts to keep elsewhere and check later | `apps/api`, `deploy/scripts/anchor-audit-head.sh` | Built. [DEPLOYMENT.md](DEPLOYMENT.md) shows how to store receipts outside the server | `audit.test.ts`, `v3-platform.test.ts`, `lifecycle.spec.ts` f |
| Hosting on one server with Docker Compose and automatic HTTPS | `deploy/`, [DEPLOYMENT.md](DEPLOYMENT.md) | Built. Run on one Mac, not on a rented server or with a real domain | By hand. See the guide |
| Figma plugin, two-way | `packages/figma-plugin` | Built, not run inside Figma | `plugin.test.ts`, `people.test.ts` |
| Marketing Cloud, Marketo, Braze, Journey Optimizer, Eloqua | `packages/connectors` | Sandbox | `connectors.test.ts`, `lifecycle.spec.ts` f |
| Klaviyo, Resend, Postmark (drafts/templates) | `connectors/modern-esp.ts` | Sandbox | `ecosystem.test.ts`, `v3-enterprise.test.ts` |
| Test emails to colleagues (Resend, Mailgun, Postmark, SMTP) | `connectors/test-send.ts`, `routes/v2.ts` | Sandbox | `ecosystem.test.ts`, `v3-enterprise.test.ts`, `v2-platform.test.ts` |
| Mailgun templates | `connectors/mailgun.ts`, `compiler/mailgun.ts` | Sandbox. Template code also run on Mailgun's own engine | `connectors.test.ts`, `mailgun.test.ts`, `slice.test.ts` |
| WordPress: landing pages as drafts | `connectors/wordpress.ts` | Built. Run against a local WordPress 6.9.4, not a hosted site | `wordpress.live.test.ts`, `slice.test.ts`, `lifecycle.spec.ts` |
| Tool servers: Galley as an MCP client, for briefs | `connectors/mcp`, `services/mcp.ts` | Sandbox. No real sign-in tested | `mcp-hub.test.ts`, `guard.test.ts`, `admin.spec.ts` |
| Workfront, Asana, Jira, Linear, Veeva Vault | `connectors/work.ts` | Sandbox | `connectors.test.ts`, `ecosystem.test.ts`, `people.test.ts` |
| Alerts in Slack and Microsoft Teams | `connectors/chat.ts`, `services/notifications.ts` | Sandbox | `ecosystem.test.ts`, `v2-platform.test.ts` |
| Connection check that passes only when the platform itself answers | `connectors/verify.ts`, `routes/admin.ts` | Sandbox | `verify.test.ts`, `honest-claims.test.ts` |
| Adobe Experience Manager Assets: browse and copy in | `connectors/assets.ts` | Sandbox | `connectors.test.ts`, `builder.spec.ts` |
| Single sign-on with Microsoft, Google and other OpenID Connect services, roles from groups | `services/sso.ts` | Sandbox. Not run against live Entra, Google or Okta accounts. No SAML | `sso.test.ts`, `accounts.test.ts`, `admin.spec.ts` |
| Password change, one-time reset links | `services/passwords.ts` | Works. Galley does not send the link | `accounts.test.ts`, `admin.spec.ts` |
| SCIM provisioning of people and groups | `services/scim.ts` | Built from the vendors' documented requests. Not run against live Entra or Okta | `scim.test.ts`, `admin.spec.ts` |
| IP allowlist | | Not built | |
| Pardot, Campaign Classic, Iterable, Zeta, Responsys and others | | Not built. They would implement `EmailConnector` | |
| Bynder, WebDAM | | Not built. They would implement `AssetConnector` | |
| Movable Ink, GenStudio, RSS | | Not built | |

## Email signatures that Galley adds

Everything that talks to a vendor ran against a local stand-in only. See [SIGNATURES.md](SIGNATURES.md).

| Capability | Galley | Status | Test |
|---|---|---|---|
| Signature as a kind of document: brand rules, locks, checks, approvals, history | `compiler/signature.ts`, `services/signatures.ts` | Built | `compiler/test/signature.test.ts`, `apps/api/test/signatures.test.ts`, `signatures.spec.ts` |
| Blank signature built from the library’s own Brand Book | `ast/signature-start.ts`, `routes/signatures.ts` | Built | `signature-start.test.ts`, `honest-claims.test.ts` |
| Banners in signatures, approved by the library's own people, in one or two versions, with daily counts that name no recipient | `services/banners.ts`, `routes/signatures.ts` | Built | `signature-gates.test.ts`, `signatures.test.ts`, `v2.spec.ts` |
| A shorter signature for replies, another for colleagues, approved event badges, and a preview of each | `compiler/signature.ts`, `renderer/visual.ts`, `routes/signatures.ts` | Built | `v2-signature.test.ts`, `v3-compiler.test.ts`, `v2-renderer.test.ts`, `signatures.test.ts`, `v3-platform.test.ts` |
| Round headshots, cropped in the browser | `ui/signatures/photo-crop.tsx`, `app/my-signature/view.tsx`, `ui/signatures/person.tsx` | Built | `signatures.test.ts` |
| Credentials, license ID, booking label & social person fields | `ast/person.ts`, `compiler/signature.ts` | Built | `person.test.ts`, `v2-signature.test.ts` |
| Contact cards (RFC 6350) and QR codes | `compiler/signature.ts`, `compiler/qr.ts`, `routes/signatures.ts` | Built | `v2-signature.test.ts`, `signatures.test.ts` |
| `/my-signature`: install steps for Gmail, Outlook, Apple Mail and iPhone, and choosing an event badge | `app/my-signature/view.tsx` | Built | `signatures.test.ts`, `v3-platform.test.ts`, `admin.spec.ts` |
| People apart from accounts, from several sources with a fixed order of precedence, and a preview | `services/employees.ts`, `people-plan.ts` | Built | `signatures.test.ts`, `scim-work.test.ts`, `admin.spec.ts` |
| A schedule that compares people systems, changes nobody, and says what is new once. It can also send approved signatures to people whose own is out of date | `services/scheduler.ts`, `services/rollouts.ts` | Built. People systems: Sandbox | `signature-gates.test.ts`, `v3-platform.test.ts` |
| BambooHR, Workday & Rippling HR connectors (read only, fixed work-only field allowlists) | `connectors/people.ts` | Sandbox | `connectors/test/signatures.test.ts`, `connectors/test/v3-enterprise.test.ts` |
| Google Workspace directory, Microsoft Entra ID & Okta Directory (read only, fixed work-only field allowlists) | `connectors/directories.ts` | Sandbox | `connectors/test/signatures.test.ts`, `connectors/test/v3-enterprise.test.ts` |
| Mail system per person: by hand, by rule or from the source | `people-plan.ts` | Built | `signatures.test.ts`, `admin.spec.ts` |
| One rollout for Gmail and Outlook, with a pilot in each | `services/rollouts.ts` | Built | `signatures.test.ts`, `admin.spec.ts` |
| Ordered rules, first match wins, with people left out listed | `services/signatures.ts` | Built | `signatures.test.ts`, `admin.spec.ts` |
| Gmail: results per person, retry, restore, drift check & multi-alias rollout (`include_aliases`, `GET /v1/people/:id/aliases`) | `services/rollouts.ts`, `connectors/gmail.ts`, `routes/signatures.ts` | Sandbox | `signatures.test.ts`, `ecosystem.test.ts`, `v3-platform.test.ts`, `admin.spec.ts` |
| Outlook add-in: sign-in, script, manifest (`OnNewMessageCompose`, `OnMessageRecipientsChanged`, `OnMessageFromChanged`), compact/internal/`From` handling | `services/outlook.ts`, `outlook-script.ts` | Sandbox. Never loaded in a real Outlook | `signatures.test.ts`, `admin.spec.ts` |
| An optional relay that adds signatures on a company's own mail server (`deploy/Dockerfile.relay`) | `connectors/transport-relay.ts`, `connectors/relay-server.ts`, `routes/v3.ts` | Built. Tested with made-up messages only, never behind a real mail server. Galley itself never carries mail | `transport-relay.test.ts`, `v3-enterprise.test.ts`, `v3-platform.test.ts` |

## AI that Galley adds

Tested with the built-in sample writer and local model stand-ins. No live paid provider was called. See [AI.md](AI.md).

| Capability | Galley | Status | Test |
|---|---|---|---|
| Suggest edits from an instruction, checked by the rules and of which a person accepts any part, in one save | `packages/ai/src/propose.ts`, `routes/ai.ts` | Built | `suggest.test.ts`, `apps/api/test/ai.test.ts`, `ai.spec.ts` |
| Signed proposals, and an audit label a client can't forge | `services/proposals.ts` | Built. A reworded suggestion counts as the person's edit | `ai.test.ts` |
| Suggest fixes for quality issues, confirmed by the same checks | `fix.ts` | Built | `suggest.test.ts`, `ai.test.ts`, `ai.spec.ts` |
| Copy for every audience, with new and missing facts flagged | `audiences.ts`, `facts.ts` | Built | `suggest.test.ts`, `ai.test.ts`, `ai.spec.ts` |
| Suggested translations, checked for length, set terms, lost numbers and legal text | `packages/ai/src/localize.ts`, `routes/v2.ts` | Built | `localize.test.ts`, `v2-platform.test.ts`, `guest-and-translation.test.ts` |
| A/B versions that follow the brand rules, with what each one tries | `packages/ai/src/variants.ts`, `routes/v2.ts` | Built | `variants.test.ts`, `v2-platform.test.ts` |
| Compliance pre-review with verified quotes | `review.ts` | Built. Advice only | `suggest.test.ts`, `ai.test.ts`, `ai.spec.ts` |
| Advice on screenshots, measured in the page and, if one is connected, by a model that can see | `packages/ai/src/vision-qa.ts`, `renderer/visual.ts`, `routes/v2.ts` | Built. Advisory only; live vision model not called in testing | `vision-qa.test.ts`, `v2-renderer.test.ts`, `v2-platform.test.ts` |
| Brand Book changes from a guideline file | `guidelines.ts` | Built | `suggest.test.ts`, `ai.test.ts`, `admin.spec.ts` |
| A suggested Brand Book and five starter modules, from a website, past emails or guidelines | `packages/ai/src/bootstrap.ts`, `routes/v2.ts` | Built | `bootstrap.test.ts`, `v2-platform.test.ts`, `v2-tools.test.ts` |
| Which rules refuse the most, by library and source | `services/insights.ts` | Built | `ai.test.ts`, `admin.spec.ts` |
