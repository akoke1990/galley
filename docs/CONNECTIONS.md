# Connections

How Galley reaches other products. Super admins manage all of it under **Governance > Connections**.

> **What has been proven.** Everything here has been tested against stand-ins on a developer's computer. No real sign-in to any product listed below has been tested. The addresses in the picker come from public documentation, and a product may still refuse an app it does not know.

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
