# Platform contracts

What each adapter in `packages/connectors` sends, based on vendor documentation read on 2026-12-27 through 2026-12-29. No real account was called (except WordPress 6.9.4 in Docker). The local sandbox enforces these same rules, so passing tests show that the adapter matches the documentation, not that a live account accepts it.

## Where audience logic lives

| Platform | Location | Set up by |
|---|---|---|
| Marketing Cloud | AMPscript in the HTML | Galley |
| Braze | Liquid in the HTML | Galley |
| Journey Optimizer | `{%#if%}` expressions in the HTML | Galley |
| Mailgun | Handlebars `if` and `equal` in the HTML, for the audiences they can express | Galley |
| Marketo | Velocity in an Email Script token, referenced as `{{my.name}}` | A person, in Marketo |
| Eloqua | Dynamic Content and field merge assets | A person, in Eloqua |

For Marketo and Eloqua, Galley looks up each item, compares it with what the email expects, and refuses to deploy if one is missing or out of date. The error includes the exact script or rules to paste.

Klaviyo, Resend and Postmark get one finished version, as HTML and plain text, without audience rules.

## Calls

| Platform | Sign-in | Create | Update | Notes |
|---|---|---|---|---|
| [Marketing Cloud](https://developer.salesforce.com/docs/marketing/marketing-cloud/references/mc_rest_assets/createAsset.html) | `POST /v2/token` | `POST /asset/v1/content/assets`, type 208 | `PUT` on the asset | 200 or 201 accepted. Both error casings accepted |
| [Marketo](https://experienceleague.adobe.com/en/docs/marketo-developer/marketo/rest/assets/emails) | `GET /oauth/token` | Template, approve, email, then content | Template content, approve, subject, content | Failures arrive as HTTP 200 with `success: false`. Form or multipart only. The email stays an unapproved draft |
| [Braze](https://www.braze.com/docs/api/endpoints/templates/email_templates/post_create_email_template) | REST key | `POST /templates/email/create` | `POST /templates/email/update` | Both return 201. 400 KB limit checked first. Metrics via `/campaigns/data_series` |
| [Journey Optimizer](https://github.com/AdobeDocs/journey-optimizer-apis) | Adobe IMS | `POST /ajo/content/templates` | `PUT` with `If-Match` | Id is in `x-resource-id`. No `Accept` header on writes |
| [Mailgun](https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/templates) | API key, Basic | `POST /v3/{domain}/templates` | `POST …/versions` | Form data. A new version is never made active. Test sends via `POST /v3/{domain}/messages`. See [Mailgun](CONNECTIONS.md#mailgun) |
| [Eloqua](https://docs.oracle.com/en/cloud/saas/marketing/eloqua-rest-api/op-api-rest-2.0-assets-email-post.html) | `POST /auth/oauth2/token` | `POST /api/REST/2.0/assets/email` | `GET`, merge, then `PUT` | `PUT` can blank omitted fields. Ids are strings |
| Klaviyo | `Klaviyo-API-Key` + `revision: 2026-10-15` | `POST /api/templates/` | `PATCH /api/templates/{id}/` | JSON:API (`application/vnd.api+json`), `editor_type: "CODE"`. Metrics via `POST /api/campaign-values-reports/` |
| Resend | Bearer API key | `POST /broadcasts` | `PATCH /broadcasts/{id}` | Draft broadcasts only (never calls `/send`). Test sends via `POST /emails`. Metrics via `GET /emails/metrics` |
| Postmark | `X-Postmark-Server-Token` | `POST /templates` | `PUT /templates/{id}` | Saves `Standard` templates without sending (`GET /templates/{id}` read-back). Test sends via `POST /email`. Verified via `GET /server` |
| SMTP Relay | Bearer API key or Basic | `POST /send` | | Test-send relay only (never used for bulk deployment). Can only be tested by sending |
| [Veeva Vault](https://general.veevavault.dev/vault-api/api-reference/25.3/) | `POST /api/v25.3/auth` | `POST /objects/documents` | | Checks it signed in to the expected Vault |
| [Workfront](https://experienceleague.adobe.com/en/docs/workfront/using/adobe-workfront-api/api-general-information/api-basics) | Adobe IMS | `POST /note` | | Reads a task as a brief |
| [Experience Manager Assets](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/assets/admin/mac-api-assets) | Access token | `GET /api/assets/{folder}.json`, then the asset's `content` link | | Read only. Copies PNG, JPG and GIF pictures in |
| [Asana](https://developers.asana.com/reference/createstoryfortask) | Access token | `POST /tasks/{id}/stories` | | Reads a task as a brief |
| Jira | Basic (`email:apiToken`) or Bearer | `POST /rest/api/3/issue/{id}/comment` | | Reads `GET /rest/api/3/issue/{id}` and converts ADF to plain text (`adfToText`) |
| Linear | API key or Bearer | `POST /graphql` (`commentCreate`) | | Reads issues by key (e.g. `MKT-42`) or UUID via GraphQL |
| Slack | Webhook URL (kept with the credentials) or Bot token | `POST <webhook>` or `POST /api/chat.postMessage` | | Block Kit notifications; bot mode verified via `POST /api/auth.test` |
| Microsoft Teams | Webhook URL (kept with the credentials, optional Bearer) | `POST <webhook>` | | Adaptive Card 1.4 notifications |
| Litmus | Basic (`apiKey:password`) or Bearer | `POST /v1/email_tests` | | Exposed via `POST /v1/emails/:id/render-vendor` and polled via `GET /v1/email_tests/{id}` |
| Email on Acid | Basic (`apiKey:password`) | `POST /v5/email/tests` | | Exposed via `POST /v1/emails/:id/render-vendor` and polled via `GET /v5/email/tests/{id}/results` |
| Workday | Bearer access token | `GET /ccx/api/v1/{tenant}/workers?limit=100&offset=…` | | Read-only HR sync (`WORKDAY_FIELDS`, optional `mobilePhone`). Never reads pay, SSN, birthdays or home address |
| Rippling | Bearer API token | `GET /platform/api/employees?limit=100` | | Read-only HR sync (`RIPPLING_FIELDS`, optional `mobilePhone`). Supports `next` link and `nextCursor` pagination |
| Okta Directory | `SSWS <apiToken>` | `GET /api/v1/users?limit=200` | | Read-only directory sync (`OKTA_FIELDS`, optional `profile.mobilePhone`). RFC 5988 `Link` header pagination |

## Transport rules

- https only, except on this machine. Redirects are refused, so credentials stay on the configured host.
- Calls time out after 30 seconds (10 seconds for connection checks). A 429 is retried up to twice, honoring `Retry-After` up to 30 seconds.
- Tokens are cached in memory until a minute before expiry and replaced once if rejected.
- Request logs hold method, path and status only. Known credential values are removed from error messages and verification details.
- Adapters use `node:http`/`node:https`, because `fetch` always adds `Accept: */*`.

## Verify on a real tenant

1. Eloqua: the lookup paths `/assets/dynamicContents` and `/assets/fieldMerges`, and the `elqid` span. Oracle's public reference confirms none of them. If lookup fails, map ids by hand with `dynamicContentIds` and `fieldMergeIds`, which skips the content comparison.
2. Marketo: whether the tokens endpoint lists script tokens with their body, and which type name it uses. Also the template content update call and `fullContent` read-back.
3. Marketing Cloud: success status, error field casing, and raw HTML between AMPscript blocks.
4. Journey Optimizer: whether `Accept: */*` also triggers a 406, and the unsubscribe and mirror page tags.
5. Workfront: passing an IMS token as Bearer, and the note field names. Older Workfront custom OAuth apps stop working on 2027-02-01.
6. Braze: the template read endpoint used for read-back and `campaign_id` mapping for `/campaigns/data_series`.
7. Eloqua: whether merges work in the subject line, and the real token lifetime. Galley assumes an hour at most.
8. Veeva: extra required fields in PromoMats, and which lifecycle states count as approved.
9. Experience Manager: the token type your environment issues and its lifetime, because Galley does not refresh it, and whether the `content` link redirects. Galley refuses redirects.
10. Mailgun: that a template is stored byte for byte, how links to `%unsubscribe_url%` behave inside a stored template, and the version limit on your plan.
11. Klaviyo, Resend & Postmark: required key scopes and server tokens, `from` domain verification, Postmark `MessageStream` and template `TemplateType`, draft update fields and the exact shape of Klaviyo’s and Resend’s results on live accounts.
12. Jira, Linear, Slack, Teams, Litmus & Email on Acid: live workspace authentication headers, webhook rate limits, and real client ID lists for Litmus and Email on Acid.
13. Workday, Rippling & Okta Directory: tenant worker REST permissions (`GET /ccx/api/v1/{tenant}/workers`), pagination fields (`total`/`nextOffset`, `next`/`nextCursor`, RFC 5988 `Link`), active/inactive status values, and verifying that HR field scopes expose only work details.
14. Litmus: the address itself. The adapter calls `instant-api.litmus.com/v1/email_tests`, which Litmus's public documentation does not describe. It covers `previews-api.litmus.com/api/v1/EmailTests` and a newer API at `api.litmus.com`.
15. Rippling: its current documentation describes `rest.ripplingapis.com/workers`. The adapter reads the older `/platform/api/employees`.
16. **Verify** on a connection: the vendors' own documentation shows the answer Galley looks for, except from Marketing Cloud (`count` and `items` in the asset list), Vault (`/objects/users/me`), Workday (`data` and `total`) and Rippling. If a working account fails there, start with that.

To run Galley on a server, see [DEPLOYMENT.md](DEPLOYMENT.md).
