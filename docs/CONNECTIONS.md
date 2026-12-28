# Connections

How Galley reaches other products. Super admins manage all of it under **Governance > Connections**.

> **What has been proven.** Tool servers and Mailgun have been tested against stand-ins on a developer's computer. WordPress has also been tested against a real WordPress 6.9.4 on that computer, not against a hosted site. No real sign-in to any product in the tool server picker has been tested. The addresses in the picker come from public documentation, and a product may still refuse an app it does not know.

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

Public https only. Private, link-local, metadata and reserved addresses are refused, and the address is checked while connecting, so DNS cannot change in between. This covers discovery, registration and token addresses, and the other connectors' requests too. Redirects are never followed. One call has 30 seconds and 2 MB in total.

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

## Mailgun

An email platform like the others: approved email only, stored as a template, never sent. Choose the region your account uses, and enter the sending domain and an API key that may manage templates.

- The first deploy creates a template named after the campaign. Its first version is active at once, because Mailgun always makes it so. Nothing is sent by that, but anything already set to send this template would use it. The Release page says so.
- Later deploys add a version and do not make it active. The Release page says which version to activate in Mailgun. The same content is never stored twice.
- Mailgun allows 40 versions of a template. Galley stops there and asks for old ones to be deleted.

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
