# Email signatures

Design one signature, fill it with each person's own details, have it approved, and roll it out. It lives under **Signatures**.

**What it does not do.** Galley does not route or change company mail in transit. It never sees a message. It puts a signature where people write their mail, so mail sent from a phone app or another mail program does not get one from here.

## How it fits together

| Step | Where | Who |
|---|---|---|
| Bring people in | Signatures > People | Super admin, brand admin |
| Design, and flip through real people | Signatures > a design | Marketers and admins |
| Check and approve | The same checks, review stages, locks, history and audit as a campaign | The library's reviewers |
| Decide who gets which | Signatures > Assignment | Super admin, brand admin |
| Put it in mailboxes | Signatures > Rollout | Super admin, brand admin |

A signature is a third kind of document beside emails and landing pages. It has no subject, preheader or footer, so those checks do not apply. Approval covers the design and every version of it, such as each region's legal text, with sample details. It does not cover each person's details, which come from HR. A change to the design or to the brand rules ends the approval.

Assistants and the AI writer cannot read or change signatures, people or rollouts.

**In a design**

- An empty detail takes its whole line, icon or link with it.
- A part can be shown only in some countries, to everyone else, or between two dates. The country is that of the person's office.
- Pronouns appear only if the person typed them in on their own page. Nothing imports them, and an admin can remove them but not add them.
- The result is an HTML table with inline styles, plus plain text. Personal details are escaped, and links must be `https`, `mailto` or `tel`.

## People

People here are not Galley users. They cannot sign in and do not take a seat.

| Source | What it does |
|---|---|
| HR system | BambooHR today. Read only, when someone selects **See what changed**. |
| Company directory | People your SCIM provider sends, kept up to date by themselves. |
| CSV file | Up to 20,000 rows. Only `Email` is required. |
| By hand | One person at a time. |

An import shows every change before anything is saved. If people change in the meantime, the preview is refused and you look again. A correction wins over HR until someone undoes it.

**Leavers.** Someone HR marks inactive, the directory switches off, or a complete file no longer lists loses their assignment and personal link. Their mailbox keeps the last signature until you restore the earlier one. Someone who is simply absent from an HR answer is marked for a person to look at, not treated as gone.

SCIM still creates a Galley account for each person it sends, because that is what it is for. For staff who should not have one, use HR or a file.

**Offices and self-service** holds office addresses and countries, and which details people may correct themselves. **Make personal links** creates a private page per person, which works for 30 days without signing in. Galley does not send the links; you do.

### BambooHR

1. In BambooHR, make an API key for an account that can see only the fields below.
2. In Galley, open **Connections**, choose BambooHR, and enter `https://yourcompany.bamboohr.com` and the key.

Galley calls [List Employees](https://documentation.bamboohr.com/reference/list-employees) and nothing else. It asks for work email, department, division, location, work phone and extension; the answer also carries the ID, name, job title and status. Mobile numbers are asked for only if you switch that on. The list is fixed in code and covered by a test: never pay, birthday, home address or ID numbers. Photos are not imported.

To add another HR system, implement `HrConnector` in `packages/connectors/src/types.ts`.

## Copy by hand

In **People**, open someone and choose **Copy signature** or **Download HTML**. People can do the same on their personal page, with steps for Gmail and Outlook. This needs no connection.

## Google Workspace

Galley writes the signature of each person's main address through [`users.settings.sendAs`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs).

1. In Google Cloud, create a project, enable the **Gmail API**, create a service account and a JSON key for it.
2. In the Google Admin console, open **Security > Access and data control > API controls > Domain wide delegation > Manage > Add new**. Enter the service account's numeric client ID and this one scope:

   ```
   https://www.googleapis.com/auth/gmail.settings.basic
   ```

   It can take up to 24 hours to work.
3. In Galley, open **Connections**, choose Gmail signatures and paste the key file.
4. Mark a few people as the pilot group, then use **Rollout**.

That scope is the narrowest that can change a signature. It cannot read, send or delete mail, but it does cover other basic mail settings, such as filters, for every user in the domain. Treat the key like an admin password. Galley stores it encrypted, never shows it again, and uses it only to read and write signatures.

**What a rollout does**

- Only an approved, unchanged version goes out, and only when a signed-in admin starts it.
- **Everyone** stays closed until that version has reached a pilot mailbox.
- The signature a person had is saved before the first overwrite and never replaced. **Put earlier signatures back** restores it, for one person or all.
- Each mailbox has its own result. **Try again** repeats only the failed ones.
- It refuses to start while images point to this computer, because nobody else could load them. Set `API_URL` to a public `https` address first.
- Gmail accepts 10,000 characters. Longer signatures are refused before anything is written.

Gmail rewrites the HTML it stores. Galley therefore keeps a fingerprint of what Gmail gave back and compares later readings with that. **Look for changes** reads the mailboxes and lists the ones someone edited.

**Dates.** Gmail keeps what it was given, so a banner does not disappear by itself on its last day. Rollout lists those mailboxes under **Banner is out of date**. Send again to fix them. Galley never writes to mailboxes on its own.

Google adds this signature in Gmail on the web. The phone apps have their own.

## Microsoft 365

Outlook works the other way round. An add-in asks Galley for the signature whenever someone starts a message, so changes, dates and leavers take effect by themselves. It uses [event-based activation](https://learn.microsoft.com/en-us/office/dev/add-ins/develop/event-based-activation) and `setSignatureAsync`. Galley must be reachable at a public `https` address.

1. In [Microsoft Entra](https://entra.microsoft.com), open **App registrations > New registration**, for this directory only. Copy the **Application (client) ID** and **Directory (tenant) ID**.
2. Under **Expose an API**, set the Application ID URI to `api://<API host>/<client ID>`. Add a scope named `access_as_user` for admins and users.
3. On the same page, add the client application `ea5a67f6-b6f3-4338-b240-c655ddc3cc8e`, which stands for all Office apps, and give it that scope.
4. Under **API permissions**, add the delegated permissions `openid` and `profile`, and grant admin consent.
5. In the **Manifest**, set `requestedAccessTokenVersion` to `2`.
6. In Galley, open **Rollout > Outlook > Set up** and enter both IDs. Then choose **Use in Outlook** beside an approved signature and download the add-in file.
7. In the Microsoft 365 admin center, open **Settings > Integrated apps > Upload custom apps** and upload the file. Assign it to a few people first. Event-based add-ins only start by themselves when an admin installs them.

The add-in proves who is asking with a Microsoft sign-in token. Galley checks its signature, directory, audience, scope and dates. It matches a person's user name once, then remembers their permanent directory ID, so a renamed or reused address cannot fetch someone else's signature. If user names in your directory differ from email addresses, those people are not matched.

It needs Mailbox requirement set 1.10 and adds the signature to new messages, not replies. Outlook accepts 30,000 characters. Microsoft now calls this sign-in method legacy and suggests nested app authentication for new add-ins; Galley uses it because the event-based guide still does.

## Privacy

| Data | Kept |
|---|---|
| Work details and photo | Until you erase the person |
| Each person's earlier Gmail signature | Until you erase the person, so it can be restored |
| Results of each rollout | With the person |
| Audit log | Which fields changed and who changed them, not the old or new values |

**Erase** removes a person, their photo and their saved signature. It does not change their mailbox, so restore it first if you want to. Someone your directory or HR still sends comes back with the next import.

Personal links carry their key after a `#`, which browsers do not send to servers, so it stays out of logs. Only its hash is stored.

## What is proven

Everything here was tested against local stand-ins written from the vendors' documentation. **Nothing has run against a live Google, Microsoft or BambooHR account.**

| | Tested | Not proven |
|---|---|---|
| HTML | Rules, escaping, missing details, contrast and links | How Gmail and Outlook show it after pasting |
| BambooHR | Paging, restricted fields, refusals, exact fields requested | A live account |
| Gmail | Token request, scope, pilot, retries, restore, and a stand-in that rewrites HTML | The real rewriting, delegation and rate limits |
| Outlook | Token checks, script and manifest text | Loading in any version of Outlook, and Microsoft accepting the manifest |

Before a real rollout, try three mailboxes: one with a photo, one with few details, and one in another country. Look at a sent message in Gmail, Outlook on Windows and a phone. Microsoft's reference says `setSignatureAsync` does not support inline CSS while its own sample uses it. Galley repeats widths, colors and alignment as HTML attributes in case styles are dropped.

## Try it here

`pnpm dev` adds seven invented people, an approved signature and **Sandbox** connections for an HR system and Gmail. Sign in as `brand@acme.example` and open **Signatures**. An existing demo company gets the samples once, on the next start, without changing anything you made.
