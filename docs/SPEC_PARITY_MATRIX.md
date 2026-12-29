# Parity matrix

Source: Stensul's public developer documentation, platform page and REST reference, read on 2026-12-27. This file describes behavior in our own words. Galley shares no code, branding or tool names with Stensul and is not affiliated with it.

Status: **Built** has code and an automated test. **Sandbox** is built and tested against a local server that imitates the vendor's documented API, not a real account. **Not built** is out of scope for this version.

## MCP tools (22 of 22)

| Reference tool | Galley tool | Scope | Test |
|---|---|---|---|
| `stensul-check-auth` | `galley_check_auth` | none | `apps/mcp/test` |
| `stensul-get-auth-url` | `galley_get_auth_url` | none | `apps/mcp/test` |
| `stensul-health` | `galley_health` | none | `apps/mcp/test` |
| `stensul-get-libraries` | `galley_get_libraries` | libraries:read | `apps/mcp/test` |
| `stensul-list-emails` | `galley_list_emails` | emails:read | `apps/mcp/test` |
| `stensul-read-email` | `galley_read_email` | emails:read | `apps/mcp/test` |
| `stensul-build-email` | `galley_build_email` | emails:write | `apps/mcp/test` |
| `stensul-create-email` | `galley_create_email` | emails:write | `apps/mcp/test` |
| `stensul-copy-email` | `galley_copy_email` | emails:write | `apps/mcp/test` |
| `stensul-update-email-content` | `galley_update_email_content` | emails:write | `apps/mcp/test` |
| `stensul-update-email-settings` | `galley_update_email_settings` | emails:write | `apps/mcp/test` |
| `stensul-add-email-module` | `galley_add_email_module` | emails:write | `apps/mcp/test` |
| `stensul-delete-email-module` | `galley_delete_email_module` | emails:write | `apps/mcp/test` |
| `stensul-apply-email-variation` | `galley_apply_email_variation` | emails:write | `apps/mcp/test` |
| `stensul-list-gallery-images` | `galley_list_gallery_images` | dam:read | `apps/mcp/test` |
| `stensul-upload-images` | `galley_upload_images` | images:write | `apps/mcp/test` |
| `stensul-image-upload-session` | `galley_image_upload_session` | images:write | `apps/mcp/test` |
| `stensul-preview-email` | `galley_preview_email` | emails:read, plus renders:write | `apps/mcp/test` |
| `stensul-run-quality-check` | `galley_run_quality_check` | emails:read | `apps/mcp/test` |
| `stensul-list-segment-sets` | `galley_list_segment_sets` | dynamic-content:read | `apps/mcp/test` |
| `stensul-apply-segment-set` | `galley_apply_segment_set` | dynamic-content:write | `apps/mcp/test` |
| `stensul-update-segment-content` | `galley_update_segment_content` | dynamic-content:write | `apps/mcp/test` |

Galley adds five tools: `galley_render_test` and `galley_get_render` (client captures), `galley_localize_email` and `galley_check_translation` (linked translations and drift), and `galley_get_brief` (Workfront and Asana). That makes 27.

Parameters left out of the reference tools: `callback_url`, `project_id` (a free-text `project` instead), `type` on create and copy, `include`, `has_modules_locked`, `target: studio`, `libraryId` on applying a Segment Set, and sorting by date for galleries and libraries.

Behaviors carried over: content addressed by position when building and by module plus element id when editing; `save_version` on writes with 409 on conflict; partial application with declined items; numbered questions and a list token when a module name is ambiguous; confirmation before a deletion removes more than was asked; no tool to send, schedule, approve or deploy.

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
| Link domains and https | `policy.ts` | `policy.test.ts` |
| Tracking parameters: defined, required, accepted values | `policy.ts` | `policy.test.ts` |
| Custom elements: variable values only | `policy.ts` | `policy.test.ts` |
| Prohibited terms (hard), brand voice (advisory) | `voice.ts` | `policy.test.ts` |
| Spacing scale and approved logos, on modules | `routes/admin.ts` | `people.test.ts` |
| Mandatory and optional module updates | `ops.ts` | `qa.test.ts` |

## Platform

| Capability | Galley | Status | Test |
|---|---|---|---|
| Libraries by brand, region or unit, with scoped access | `apps/api` | Built | `slice.test.ts`, `people.test.ts` |
| Brand Book: palette, fonts, spacing, logos, disclaimers, terms, voice | `apps/web` admin | Built | `lifecycle.spec.ts` a, `builder.spec.ts` |
| Module builder with field-level rules, drafts and publishing | `apps/web` admin | Built | `lifecycle.spec.ts` a |
| Drag-and-drop builder, undo, snapshots, live preview | `apps/web` editor | Built | `builder.spec.ts` |
| Campaign lifecycle from brief to deployment | whole stack | Built | `lifecycle.spec.ts` |
| Landing pages with accordion, carousel and form | `compiler/landing.ts` | Built | `compiler.test.ts`, `builder.spec.ts` |
| Brief to draft from Markdown, text, PDF or DOCX | `packages/ai` | Built | `ai.test.ts`, `lifecycle.spec.ts` b1 |
| Bring your own model: OpenAI, Anthropic, Google, compatible endpoints | `packages/ai` | Built. Live providers need your keys and were not called in testing. Data retention is set by your contract with the provider: no header turns it off for all of them (OpenAI requests set `store: false`) | `ai.test.ts` |
| Segment Sets with ordered rules and a fallback, on a section or the whole email | `ops.ts`, `variants.ts` | Built | `policy.test.ts`, `people.test.ts`, `builder.spec.ts` |
| QA on every audience version | `qa.ts` | Built | `qa.test.ts` |
| Accessibility checks against WCAG 2.1 AA | `qa.ts` | Built. A pass is not a certification | `qa.test.ts`, `lifecycle.spec.ts` c |
| Linked localization with drift tracking | `apps/api` | Built | `apps/mcp/test/agent.test.ts` |
| Render previews across clients | `packages/renderer` | Built as a simulation in Chromium, not real clients | `render.test.ts`, `apply.test.ts` |
| Render testing API | `POST /v1/renders` | Built | `live-check.mjs` |
| Stacked PDF of every version | `packages/renderer` | Built | `render.test.ts`, `lifecycle.spec.ts` d |
| Comments, approval stages, due dates | `apps/api`, `apps/web` | Built | `slice.test.ts`, `lifecycle.spec.ts` e |
| Hash-linked audit log, JSON and CSV export | `apps/api` | Built. Someone with direct database admin rights could rewrite both the log and its saved head, so export or anchor the head hash elsewhere for regulated use | `audit.test.ts`, `lifecycle.spec.ts` f |
| Figma plugin, two-way | `packages/figma-plugin` | Built, not run inside Figma | `plugin.test.ts`, `people.test.ts` |
| Marketing Cloud, Marketo, Braze, Journey Optimizer, Eloqua | `packages/connectors` | Sandbox | `connectors.test.ts`, `lifecycle.spec.ts` f |
| Mailgun templates | `connectors/mailgun.ts`, `compiler/mailgun.ts` | Sandbox. Template code also run on Mailgun’s own engine | `connectors.test.ts`, `mailgun.test.ts`, `slice.test.ts` |
| WordPress: landing pages as drafts | `connectors/wordpress.ts` | Built. Run against a local WordPress 6.9.4, not a hosted site | `wordpress.live.test.ts`, `slice.test.ts`, `lifecycle.spec.ts` |
| Tool servers: Galley as an MCP client, for briefs | `connectors/mcp`, `services/mcp.ts` | Sandbox. No real sign-in tested | `mcp-hub.test.ts`, `guard.test.ts`, `admin.spec.ts` |
| Workfront, Asana, Veeva Vault | `packages/connectors` | Sandbox | `connectors.test.ts`, `people.test.ts` |
| Adobe Experience Manager Assets: browse and copy in | `connectors/assets.ts` | Sandbox | `connectors.test.ts`, `builder.spec.ts` |
| ZIP, HTML, EML export | `compiler/export.ts` | Built | `compiler.test.ts` |
| Single sign-on with Microsoft, Google and other OpenID Connect services, roles from groups | `services/sso.ts` | Sandbox. Not run against live Entra, Google or Okta accounts. No SAML | `sso.test.ts`, `accounts.test.ts`, `admin.spec.ts` |
| Password change, one-time reset links | `services/passwords.ts` | Works. Galley does not send the link | `accounts.test.ts`, `admin.spec.ts` |
| SCIM provisioning of people and groups | `services/scim.ts` | Built from the vendors' documented requests. Not run against live Entra or Okta | `scim.test.ts`, `admin.spec.ts` |
| IP allowlist | | Not built | |
| Pardot, Campaign Classic, Iterable, Zeta, Responsys and others | | Not built. They would implement `EmailConnector` | |
| Jira | | Not built. It would implement `WorkConnector` | |
| Bynder, WebDAM | | Not built. They would implement `AssetConnector` | |
| Movable Ink, GenStudio, RSS | | Not built | |
| Real device and client renders | | Not built. Needs a vendor such as Litmus or Email on Acid | |

## Email signatures that Galley adds

Everything that talks to a vendor ran against a local stand-in only. See [SIGNATURES.md](SIGNATURES.md).

| Capability | Galley | Status | Test |
|---|---|---|---|
| Signature as a kind of document: brand rules, locks, checks, approvals, history | `compiler/signature.ts`, `services/signatures.ts` | Built | `compiler/test/signature.test.ts`, `apps/api/test/signatures.test.ts`, `signatures.spec.ts` |
| People apart from accounts, from several sources with a fixed order of precedence, and a preview | `services/employees.ts`, `people-plan.ts` | Built | `signatures.test.ts`, `scim-work.test.ts`, `admin.spec.ts` |
| BambooHR, read only, fixed list of work fields | `connectors/people.ts` | Sandbox | `connectors/test/signatures.test.ts` |
| Google Workspace directory and Microsoft Entra ID, read only, fixed list of work fields | `connectors/directories.ts` | Sandbox | `connectors/test/signatures.test.ts` |
| Mail system per person: by hand, by rule or from the source | `people-plan.ts` | Built | `signatures.test.ts`, `admin.spec.ts` |
| One rollout for Gmail and Outlook, with a pilot in each | `services/rollouts.ts` | Built | `signatures.test.ts`, `admin.spec.ts` |
| Ordered rules, first match wins, with people left out listed | `services/signatures.ts` | Built | `signatures.test.ts`, `admin.spec.ts` |
| Personal page: copy, download, permitted corrections | `app/my-signature` | Built | `signatures.test.ts`, `admin.spec.ts` |
| Gmail: results per person, retry, restore, look for changes | `services/rollouts.ts`, `connectors/gmail.ts` | Sandbox | `signatures.test.ts`, `admin.spec.ts` |
| Outlook add-in: sign-in, script, manifest, last fetched | `services/outlook.ts`, `outlook-script.ts` | Sandbox. Never loaded in a real Outlook | `signatures.test.ts`, `admin.spec.ts` |
| Adding signatures to mail in transit | | Not built, on purpose | |

## AI that Galley adds

Tested with the built-in sample writer and a local stand-in for a model. No live provider was called. See [AI.md](AI.md).

| Capability | Galley | Status | Test |
|---|---|---|---|
| Suggest edits from an instruction, checked by the rules and of which a person accepts any part, in one save | `packages/ai/src/propose.ts`, `routes/ai.ts` | Built | `suggest.test.ts`, `apps/api/test/ai.test.ts`, `ai.spec.ts` |
| Signed proposals, and an audit label a client can't forge | `services/proposals.ts` | Built. A reworded suggestion counts as the person's edit | `ai.test.ts` |
| Suggest fixes for quality issues, confirmed by the same checks | `fix.ts` | Built | `suggest.test.ts`, `ai.test.ts`, `ai.spec.ts` |
| Copy for every audience, with new and missing facts flagged | `audiences.ts`, `facts.ts` | Built | `suggest.test.ts`, `ai.test.ts`, `ai.spec.ts` |
| Compliance pre-review with verified quotes | `review.ts` | Built. Advice only | `suggest.test.ts`, `ai.test.ts`, `ai.spec.ts` |
| Brand Book changes from a guideline file | `guidelines.ts` | Built | `suggest.test.ts`, `ai.test.ts`, `admin.spec.ts` |
| Which rules refuse the most, by library and source | `services/insights.ts` | Built | `ai.test.ts`, `admin.spec.ts` |
