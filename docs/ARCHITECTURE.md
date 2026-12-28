# Galley architecture

Galley is a governed creation platform for email and landing pages. People, AI assistants and design tools all edit the same structured document, and one policy engine decides what is allowed.

## Principles

1. **One document format.** A JSON AST (`packages/ast`). HTML is always an output, never a source.
2. **One way to write.** Every client sends operations (`Op` in `packages/governance/src/ops.ts`) to one service, `DocumentService.write`. No client carries its own rules.
3. **Declined is a result.** A write that breaks a rule still applies its valid parts. The rest comes back under `declined`.
4. **Checks run on what ships.** QA parses compiled HTML for every audience version, not just the base.
5. **Agents draft, people release.** No scope exists for requesting review, approving or deploying.

## Layout

| Path | Responsibility |
|---|---|
| `packages/ast` | Zod schemas, canonical hashing, variant enumeration |
| `packages/governance` | Roles and scopes, guardrails, operations, QA, brand voice |
| `packages/compiler` | Email and landing page HTML, platform dialects, ZIP and EML |
| `packages/ai` | Model gateway, brief ingestion, constrained generation, repair loop |
| `packages/renderer` | Playwright captures under client profiles, stacked PDF |
| `packages/connectors` | Platform adapters and local sandbox servers |
| `packages/figma-plugin` | Figma plugin: pull, validate, push |
| `apps/api` | Fastify REST API, OAuth server, jobs, audit chain, Postgres schema and seed |
| `apps/mcp` | MCP server over Streamable HTTP and stdio. A thin client of the REST API |
| `apps/web` | Next.js app |

## Interface parts

`apps/web/src/ui/kit.tsx` is the only place screens take controls from. Dialogs, lists, menus, tips, messages and toggle groups are built on [`@base-ui/react`](https://base-ui.com) (MIT), which handles focus, keys, screen reader roles and positioning. It has no look of its own, so the styling stays in `kit.tsx`, `layers.tsx` and `select.tsx`. It brings in `@floating-ui` for positioning, also MIT.

In the campaign workspace no permanent toolbar covers the page. The toolbar and Ask bar are docked, and section actions stand beside the page or, on a phone, fold into one button on its edge. From 1024 px up, page and panel stand side by side, so a refusal is explained at the field that broke the rule and a suggested change in the panel's list; the page shows only an outline or a mark. Below that the panel is out of sight, so the choices, the suggestion and text formatting open next to the selection. `lib/wide.ts` holds that line. `interface.spec.ts` and `layout.spec.ts` check it. Heights are measured, because fonts and long names change them.

A screen has one solid green button, for the next step. Everything else is outlined or plain. `layout.spec.ts` counts them on the drawn page.

## Document

`Doc` holds settings, campaign tracking and an ordered list of module instances. A module instance is a copy of a published module: rows, columns, elements, and the guardrails attached to each element. Element ids repeat between modules, so an element is always addressed by module id plus element id.

A dynamic module embeds its Segment Set by value, so a later admin edit cannot change an approved document. Each segment stores overrides on the base elements. `enumerateVariants` returns every audience combination and refuses to run past 64 rather than skip any.

A document's `channel` is `email`, `landing_page` or `signature`. A signature uses the same write path, approvals and audit, and compiles to a table fragment instead of a page. Personal details are not in it: they are merged from `employees` when it is drawn. A module instance may carry `when` (countries, dates), and approval covers every resulting version. See [SIGNATURES.md](SIGNATURES.md).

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

## Approvals and release

An approval is bound to a SHA-256 hash of the canonical document. Editing changes the hash, which voids earlier approvals. Deployment recomputes the hash, reruns QA and rechecks every stage on the server.

## Audit chain

Each entry stores the previous entry's hash and its own hash over canonical JSON. Appends take a per-tenant advisory lock inside the same transaction as the change. A database trigger rejects UPDATE, DELETE and TRUNCATE. `GET /v1/audit/verify` recomputes the chain. A hash chain shows tampering inside the log; someone who can rewrite the whole database could rebuild it, so export the head hash elsewhere for strong evidence.

## Compiler

AST to table-based HTML directly, not through MJML. Reasons: MJML 5 buttons have no VML shape in classic Outlook, and Galley needs stable element markers, per-branch output and byte-identical results. Text that contains a platform's own script syntax is converted to entities so it can never execute.

| Platform | Where audience logic goes |
|---|---|
| Salesforce Marketing Cloud | Inline AMPscript |
| Braze | Inline Liquid |
| Adobe Journey Optimizer | Inline `{%#if%}` expressions |
| Marketo | Velocity in an email script token. Marketo documents no API to create one, so Galley checks for it and shows the script to paste |
| Eloqua | A Dynamic Content asset, plus field merge assets. Same treatment |

## Identity

Web sessions use an HTTP-only cookie. Connections use OAuth 2.1 authorization code with PKCE and dynamic client registration, or a device code for programs without a browser. The API is the authorization server. The API applies scope, then role, and reads the person's role and libraries on every request, so removing access ends open sessions and tokens at once.

The MCP server is a resource server that publishes RFC 9728 metadata. Its tokens name it as their audience, and the API refuses them. The MCP server exchanges each one at `/oauth/token` for a token the API accepts, and proves it is the MCP server with an internal key. Its 27 tools hold no rules of their own.

Single sign-on is OpenID Connect with PKCE, state and nonce. Directory sync is SCIM 2.0 at `/scim/v2`, with tokens of its own that open nothing else. Both change people through `services/directory.ts`, which turns groups into a role, never touches a super admin's role, and ends sessions and tokens when someone is switched off. See [SSO_AND_SCIM.md](SSO_AND_SCIM.md).

Rate limits count per person or token. Only a live session or token earns its own allowance. Made-up credentials share the limit of the address they come from.

## Web app

The browser talks only to the web app's own origin. The route handler at `apps/web/src/app/api/[...path]` passes requests on to the API, so cookies are never sent across origins. The email preview is a sandboxed frame that cannot run scripts. Saves go through one queue, so two quick edits cannot conflict with each other.

## Brand Books and modules

Palette, words, domains and voice are checked on every edit to a campaign. The spacing scale and approved logos are checked when a module is saved or published, against every Brand Book the module is used with. Changing the scale later does not alter published modules: each one must meet it the next time it is saved.

Publishing a module as mandatory blocks release of campaigns that still use an older version. A new draft made from a template starts on the current module versions.

## Connections

Credentials are encrypted with `SECRET_KEY`. Disconnecting erases them and keeps the row, so past deployments still show where they went. Adapters are one of four small interfaces: `EmailConnector`, `WorkConnector`, `ReviewConnector` and `AssetConnector`.
