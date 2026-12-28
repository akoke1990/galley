# Platform contracts

What each adapter in `packages/connectors` sends, based on vendor documentation read on 2026-12-27 and 2026-12-28. No real account was called. The local sandbox enforces these same rules, so passing tests show that the adapter matches the documentation, not that a live account accepts it.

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

## Calls

| Platform | Sign-in | Create | Update | Notes |
|---|---|---|---|---|
| [Marketing Cloud](https://developer.salesforce.com/docs/marketing/marketing-cloud/references/mc_rest_assets/createAsset.html) | `POST /v2/token` | `POST /asset/v1/content/assets`, type 208 | `PUT` on the asset | 200 or 201 accepted. Both error casings accepted |
| [Marketo](https://experienceleague.adobe.com/en/docs/marketo-developer/marketo/rest/assets/emails) | `GET /oauth/token` | Template, approve, email, then content | Template content, approve, subject, content | Failures arrive as HTTP 200 with `success: false`. Form or multipart only. The email stays an unapproved draft |
| [Braze](https://www.braze.com/docs/api/endpoints/templates/email_templates/post_create_email_template) | REST key | `POST /templates/email/create` | `POST /templates/email/update` | Both return 201. 400 KB limit checked first |
| [Journey Optimizer](https://github.com/AdobeDocs/journey-optimizer-apis) | Adobe IMS | `POST /ajo/content/templates` | `PUT` with `If-Match` | Id is in `x-resource-id`. No `Accept` header on writes |
| [Mailgun](https://documentation.mailgun.com/docs/mailgun/api-reference/send/mailgun/templates) | API key, Basic | `POST /v3/{domain}/templates` | `POST …/versions` | Form data. A new version is never made active. See [Mailgun](CONNECTIONS.md#mailgun) |
| [Eloqua](https://docs.oracle.com/en/cloud/saas/marketing/eloqua-rest-api/op-api-rest-2.0-assets-email-post.html) | `POST /auth/oauth2/token` | `POST /api/REST/2.0/assets/email` | `GET`, merge, then `PUT` | `PUT` can blank omitted fields. Ids are strings |
| [Veeva Vault](https://general.veevavault.dev/vault-api/api-reference/25.3/) | `POST /api/v25.3/auth` | `POST /objects/documents` | | Checks it signed in to the expected Vault |
| [Workfront](https://experienceleague.adobe.com/en/docs/workfront/using/adobe-workfront-api/api-general-information/api-basics) | Adobe IMS | `POST /note` | | Reads a task as a brief |
| [Experience Manager Assets](https://experienceleague.adobe.com/en/docs/experience-manager-cloud-service/content/assets/admin/mac-api-assets) | Access token | `GET /api/assets/{folder}.json`, then the asset's `content` link | | Read only. Copies PNG, JPG and GIF pictures in |
| [Asana](https://developers.asana.com/reference/createstoryfortask) | Access token | `POST /tasks/{id}/stories` | | Reads a task as a brief |

## Transport rules

- https only, except on this machine. Redirects are refused, so credentials stay on the configured host.
- Calls time out after 30 seconds. A 429 is retried up to twice, honoring `Retry-After` up to 30 seconds.
- Tokens are cached in memory until a minute before expiry and replaced once if rejected.
- Request logs hold method, path and status only. Known credential values are removed from error messages.
- Adapters use `node:http`, because `fetch` always adds `Accept: */*`.

## Verify on a real tenant

1. Eloqua: the lookup paths `/assets/dynamicContents` and `/assets/fieldMerges`, and the `elqid` span. Oracle's public reference confirms none of them. If lookup fails, map ids by hand with `dynamicContentIds` and `fieldMergeIds`, which skips the content comparison.
2. Marketo: whether the tokens endpoint lists script tokens with their body, and which type name it uses. Also the template content update call and `fullContent` read-back.
3. Marketing Cloud: success status, error field casing, and raw HTML between AMPscript blocks.
4. Journey Optimizer: whether `Accept: */*` also triggers a 406, and the unsubscribe and mirror page tags.
5. Workfront: passing an IMS token as Bearer, and the note field names. Older Workfront custom OAuth apps stop working on 2027-02-01.
6. Braze: the template read endpoint used for read-back.
7. Eloqua: whether merges work in the subject line, and the real token lifetime. Galley assumes an hour at most.
8. Veeva: extra required fields in PromoMats, and which lifecycle states count as approved.
9. Experience Manager: the token type your environment issues and its lifetime, because Galley does not refresh it, and whether the `content` link redirects. Galley refuses redirects.
10. Mailgun: that a template is stored byte for byte, how links to `%unsubscribe_url%` behave inside a stored template, and the version limit on your plan.
