# Email signatures

Design one signature, fill it with each person's own details, have it approved, and roll it out. It lives under **Signatures**.

**How delivery works.** Galley puts signatures where people write mail: in Gmail, in Outlook, or pasted in by hand. It never sees a message. For mail written in other apps, such as a phone's own, your company can also run a small [mail relay](#mail-relay) beside its mail server. Then your mail does pass through that relay, on your own computers, and only the sender's address goes from there to Galley.

## How it fits together

| Step | Where | Who |
|---|---|---|
| Bring people in, by hand or on a schedule | Signatures > People | Super admin, brand admin |
| Design it, set what replies carry, flip through real people | Signatures > a design | Marketers and admins |
| Make banners | Signatures > Banners | Super admin, brand admin |
| Check and approve designs and banners | Reviews, with the same steps, locks, history and audit as a campaign | The library's reviewers |
| Decide who gets which | Signatures > Assignment | Super admin, brand admin |
| Send it to Gmail and Outlook, or hand out personal links | Signatures > Rollout, or People | Super admin, brand admin |

Assistants and the AI writer cannot read or change signatures, people, banners or rollouts.

## Starting a signature

Under **Signatures > New signature**, start from one of the library's signature templates or from a blank signature. The blank one (`packages/ast/src/signature-start.ts`) has the person's name, title and contact details in the first colors and body font of the library's own Brand Book, and nothing else.

## In a design

- **Parts:** text, picture, button, line, space and social links.
- **Details of a person** (`packages/ast/src/person.ts`): `name`, `pronouns`, `credentials` (such as `CFA, CFP`), `license` (such as `NMLS #1842901`), `title`, `department`, `email`, `phone`, `mobile`, `office`, `address`, `booking` and its text `calendarLabel`, `website`, `linkedin`, `twitter`, `github` and `photo`.
- **Missing details:** an empty one takes its whole line, separator, icon or link with it.
- **Who sees a part, and when:** only some countries, everyone else, or between two dates. The country is that of the person's office, never their home.
- **Pronouns** appear only if the person typed them in on their own page. Nothing imports them, and an admin can remove them but not add them.
- **What is sent** is an HTML table with inline styles, repeated as HTML attributes for mail programs that drop styles, and a plain-text version. Personal details are escaped. Links from a person's details must be plain `https://` addresses.

### Replies and forwards

Under **Replies, colleagues and banners**, a design can carry a shorter signature for replies. You start from the simple one and edit its parts like any others. **Legal text** adds the legal parts of the design below it, always as they currently are. If you leave it off, the checks say so, and whoever approves the signature reads it there.

Without a shorter one, replies carry the whole signature. Only Outlook and the mail relay tell a reply from a new message. Gmail adds the full signature to new messages, and its own rules decide the rest.

### Mail to colleagues only

A design can leave out banners, legal text, or both when everyone a message goes to is a colleague. Name your company's domains in the design. They are part of what gets approved. A message counts as internal only when every recipient is known and has an address at one of those domains. A group doesn't count, because outsiders can be members. If anything is unclear, the full signature is used.

### Badges

A design can hold up to 20 short lines, such as "See you at the summit", each with an optional link and dates. They are approved with the design. Each person turns one on or off on their own page. Badges don't appear in shorter replies.

### What reviewers see

The review page shows the signature with several real people, the shorter reply, the version for colleagues and every badge. If any of these changes, the approval ends like after any other edit.

## Banners

A banner is a picture with a link that is shown inside approved signatures for a while. You can change banners without rolling signatures out again.

1. An admin makes it under **Banners**: a library, a picture from the gallery, what the picture says for people who can't see it, a link, and optionally dates and which departments, offices or countries carry it.
2. **Ask for approval** puts it in front of the same people who approve that library's signatures. The Brand Book's banned words and allowed domains apply. Whoever made the last change can't approve it.
3. After the last signature it runs. Later edits are a new draft. The approved version keeps running until the new one has every signature too.

A design shows banners only if **Show running banners** is on in it, which its reviewers see. Then an approved banner of the same library appears above the legal text, or in place of one part you choose. An approved banner that no signature can show says so in the list.

**Outlook only.** Outlook asks for the signature each time, so banners start and stop by themselves. Gmail keeps what it was given, so Galley never puts one there. The mail relay adds them to new messages as well.

**Two versions.** Half of the people carry the second one, and always the same one. The difference shows which version did better among people who happened to carry it, and nothing more, because some people send far more mail than others.

**Counting.** The picture and link go through `/b/:id/image` and `/b/:id/click`. Galley counts loads and clicks per day, version, and the sender's department and country. It stores nothing about who opened a message, no addresses and no IP addresses. A load is not a person: some mail apps fetch pictures before anyone looks, and others keep a copy. Department and country count only on links Galley signed. If `API_URL` is an address only your computer can open, signatures use the picture and link directly and nothing is counted.

**Afterwards.** Outside its days, or when paused, a banner's picture turns into an invisible dot, also in mail already sent. The link of a finished or archived banner keeps working. The link of a paused or deleted one doesn't.

## People

People here are not Galley users. They cannot sign in and do not take a seat.

| Source | What it does |
|---|---|
| HR systems | BambooHR, Workday and Rippling. |
| Microsoft Entra ID | Read through Microsoft Graph. Also says who has an Exchange Online mailbox. |
| Google Workspace | Read through the Admin SDK Directory API. Also says who has a Gmail mailbox. |
| Okta | Read through the Okta Users API. |
| SCIM | People your sign-in provider sends, kept up to date by themselves. |
| CSV file | Up to 20,000 rows. Only `Email` is required. |
| By hand | One person at a time. |

Galley only reads from HR systems and directories, and only a fixed list of work details. An import runs when someone selects **See what changed**. It shows every change before anything is saved, and is refused if people changed in between.

A list is used only if it is complete. If a system stops halfway, repeats itself or doesn't say clearly that the list has ended, the import fails and nothing changes. Otherwise everyone missing from half a list would look as if they had left.

**When sources disagree**, the first one in this order that knows a detail wins: a correction made in Galley, HR, Entra ID, Google Workspace, SCIM, a file, a detail typed in. One person can come from several sources. They are matched by the source's own ID, then by email address. Someone whose address differs between Google and Microsoft shows up twice; erase or correct one of them.

**Leavers.** Someone has left when HR, a file or an admin says so. A switched-off account counts only if HR does not list the person as working and no other directory still has them active, because people who move from Google to Microsoft have one of each. If you have no HR source, read the directory people move *to* first. Leavers lose their assignment and personal link, and Outlook gets nothing more for them. A Gmail mailbox keeps the last signature until you restore the earlier one. Someone who is simply absent from an answer is marked for a person to look at, not treated as gone. Nor is someone who is on leave or locked out of their account.

SCIM still creates a Galley account for each person it sends, because that is what it is for. For staff who should not have one, use another source.

**People settings** holds office addresses and countries, rules for the mail system, and which details people may correct themselves. **Make personal links** creates a private page per person, which works for 30 days without signing in. Galley does not send the links; you do.

### Keeping it up to date

Under **Rollout > Keep it up to date**, Galley can compare your people systems with its own list on a schedule, from every 15 minutes to once a week, and look once a day for signatures people changed by hand in Gmail.

- **It changes nobody.** What it finds waits under **People** until someone looks and applies it. It never replaces an import someone is reading.
- **Send new signatures by itself** is a separate switch. It sends only approved designs whose pilot has worked, and only to people whose own signature is missing or out of date. It leaves alone anyone whose earlier signature you put back or who wrote their own since.
- **It works in the name of whoever saved it last.** If they leave or lose that role, it stops and says so.
- **Slack or Teams** hears about it once per piece of news, if a channel is set up for **Signature drift** under **Connections**.

The last run and its result are shown there. In the API: `GET` and `PUT /v1/signatures/sync-schedule`, and `POST /v1/signatures/sync-schedule/run` for one comparison now.

### Mail system: Google or Microsoft

A company can use one or both at once. Each person has one mail system, decided in this order:

1. A choice made for that person, or for several at once in **People**.
2. The first mail rule that fits, by email domain, office, country, department or group.
3. What the sources say. Google reports a Gmail mailbox, Entra ID an Exchange Online plan, and a file can have a `Mail system` column.

If two active sources name different systems, nobody guesses: the person is listed under **No mail system** until someone chooses. Mailboxes on your own Exchange server have no plan in Entra ID, so use a rule for them.

### BambooHR

1. In BambooHR, make an API key for an account that can see only the fields below.
2. In Galley, open **Connections**, choose BambooHR, and enter `https://yourcompany.bamboohr.com` and the key.

Galley calls [List Employees](https://documentation.bamboohr.com/reference/list-employees) and nothing else. It asks for work email, department, division, location, work phone and extension; the answer also carries the ID, name, job title and status. Mobile numbers are asked for only if you switch that on. The list is fixed in code and covered by a test: never pay, birthday, home address or ID numbers. Photos are not imported.

### Google Workspace directory

1. In the Google Cloud project, enable the **Admin SDK API**. You can use the service account from [Gmail](#gmail) below or another one.
2. In the Google Admin console, open **Security > Access and data control > API controls > Domain wide delegation** and give its client ID this scope, the narrowest for listing users:

   ```
   https://www.googleapis.com/auth/admin.directory.user.readonly
   ```

3. In Galley, open **Connections**, choose Google Workspace directory, paste the key file, and name an administrator who may read users. Google requires someone to act as.

Galley calls [`users.list`](https://developers.google.com/workspace/admin/directory/reference/rest/v1/users/list) and asks for ID, main address, full name, whether the account is suspended or archived, whether it has a mailbox, and the organization, phone and desk entries. Google cannot leave out one kind of phone number, so home numbers may arrive. They are dropped on arrival and never stored. Addresses are not asked for.

### Microsoft Entra ID

1. In [Microsoft Entra](https://entra.microsoft.com), register an app for this and create a client secret. Keep it apart from the Outlook add-in's app, which needs no secret.
2. Under **API permissions**, add the Microsoft Graph **application** permission `User.Read.All` and grant admin consent. It is the least that lets an application list users. It can read every user's full profile, so treat the secret like a password.
3. In Galley, open **Connections**, choose Microsoft Entra ID, and enter the client ID, secret and directory ID.

Galley calls [`GET /users`](https://learn.microsoft.com/en-us/graph/api/user-list) with a fixed `$select`: ID, name, mail, job title, department, office, business phones, whether the account is on, member or guest, and assigned plans. Guests and accounts without mail are left out. Mobile numbers, in all HR and directory sources, are read only if you switch that on.

### Workday

1. Issue a read-only access token for Workday's Workers REST API that can see only work contact details.
2. In Galley, open **Connections**, choose **Workday**, and enter your Workday base URL, tenant name and token.

Galley calls `GET /ccx/api/v1/{tenant}/workers`, 100 people at a time, and keeps ID, name, work email, business title, supervisory organization, work location, work phone, status and division (`WORKDAY_FIELDS`). Pay, national IDs, birthdays and home addresses are thrown away on arrival and never stored.

### Rippling

1. Create a read-only API token in Rippling's platform settings.
2. In Galley, open **Connections**, choose **Rippling**, and enter the token.

Galley calls `GET /platform/api/employees`, 100 people at a time until the list ends, and keeps `RIPPLING_FIELDS`: ID, name, work email, title, department, work location, work phone and employment state. Rippling now documents a newer address (`rest.ripplingapis.com/workers`). This one follows what other integrators publish, so confirm with Rippling that it still works, and compare the number of people on your first import.

### Okta

1. Create a read-only Okta API token with permission to list users.
2. In Galley, open **Connections**, choose **Okta Directory**, and enter your Okta address and token.

Galley calls [`GET /api/v1/users`](https://developer.okta.com/docs/api/openapi/okta-management/management/tags/user/user) and keeps `OKTA_FIELDS`: ID, status, name, work email, title, department, city or organization, and main phone. Okta leaves deactivated accounts out of that list, so Galley asks separately for those of the last 90 days. A locked account or an expired password doesn't mean someone left. A deactivated or suspended account does.

To add another source, implement `HrConnector` in `packages/connectors/src/types.ts`.

## Rollout

One rollout covers both systems, on one screen, with a result for each person.

- Only an approved, unchanged version goes out, and only when an admin starts it or has switched on [automatic sending](#keeping-it-up-to-date).
- A pilot group goes first. Put someone from each system you use in it. **Everyone** opens per signature and per system, so a pilot that worked in Gmail does not open Outlook.
- People who cannot be reached are listed with the reason, and do not hold up the rest.
- It refuses to start while images point to this computer, because nobody else could load them. Set `API_URL` to a public `https` address first.

The two systems work differently, so their status is shown apart:

| | Gmail | Outlook |
|---|---|---|
| What Galley does | Writes the signature to the mailbox | Hands it to an add-in that asks |
| **Done** in a rollout means | Written | Offered. Nothing has reached Outlook yet |
| Status shows | When it was written, and whether it was changed since | When Outlook last fetched it, and which Outlook |
| The pilot counts once | A pilot mailbox was written | Someone in the pilot group started a message and the add-in fetched it |
| Changed details, and parts with dates | Wait for the next rollout | Count from the next message |
| [Banners](#banners) | Never shown | Start and stop with the next message |
| A new approved design | Waits for the next rollout | Waits for the next rollout |
| Undo | Writes back the signature from before | Stops offering it. Outlook's own signature returns |

**Fetched** does not prove that a message was sent with the signature. Galley cannot see messages.

## Copy by hand, contact card and QR code

In **People**, open someone to copy their signature, download it as HTML, or download their contact card (`.vcf`) or a QR code of it.

On their own page, without signing in, each person can:

- copy their signature or download it, with steps for Gmail, Outlook, Apple Mail and the iPhone
- download their contact card or QR code
- correct the details you allow, choose a badge, and add or crop their photo

The key to that page stays after the `#` in the link, which browsers don't send to servers. This needs no mailbox connection.

## Gmail

Galley writes the signature of each person's mailbox through [`users.settings.sendAs`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs).

1. In Google Cloud, create a project, enable the **Gmail API**, create a service account and a JSON key for it.
2. In the Google Admin console, open **Security > Access and data control > API controls > Domain wide delegation > Manage > Add new**. Enter the service account's numeric client ID and this one scope:

   ```
   https://www.googleapis.com/auth/gmail.settings.basic
   ```

   It can take up to 24 hours to work.
3. In Galley, open **Connections**, choose Gmail signatures and paste the key file.

That scope is the narrowest that can change a signature. It cannot read, send or delete mail, but it does cover other basic mail settings, such as filters, for every user in the domain. Treat the key like an admin password. Galley stores it encrypted, never shows it again, and uses it only to read and write signatures.

- The signature a person had is saved before Galley first writes. If they later write their own in Gmail, the next rollout saves that one instead before it writes. **Put earlier signatures back** restores what was saved, for one person or all, and leaves alone anyone who has changed theirs since.
- **Try again** repeats only the mailboxes that failed.
- Gmail accepts 10,000 characters. People whose signature is longer are held back.

Gmail rewrites the HTML it stores. Galley therefore keeps a fingerprint of what Gmail gave back and compares later readings with that. **Look for changes** reads the mailboxes and lists the ones someone edited.

**Other addresses.** Someone can send as more than one address in Gmail. With **In Gmail, include the other addresses people send from** on the Rollout page, verified ones get the signature too. What each had before is saved and put back like the main one, and an address whose signature the person wrote since the last rollout is left alone.

**Dates.** Gmail keeps what it was given, so a part with a last day does not disappear by itself. Rollout lists those mailboxes under **Banner is out of date**, and the next rollout cleans them up.

Google adds this signature in Gmail on the web. The phone apps have their own. People can copy theirs from their own page, or you can use the mail relay.

## Outlook

An add-in asks Galley for the signature whenever someone starts a new message, a reply or a forward, or picks another **From** address. It uses [event-based activation](https://learn.microsoft.com/en-us/office/dev/add-ins/develop/event-based-activation) (`OnNewMessageCompose`, `OnMessageRecipientsChanged` and `OnMessageFromChanged` on desktop; `OnNewMessageCompose` on mobile) and `setSignatureAsync`. Galley must be reachable at a public `https` address.

1. In Microsoft Entra, open **App registrations > New registration**, for this directory only. Copy the **Application (client) ID** and **Directory (tenant) ID**.
2. Under **Authentication**, add a **Single-page application** redirect address: `brk-multihub://<API host>`. This is for nested app authentication.
3. Under **Expose an API**, set the Application ID URI to `api://<API host>/<client ID>`. Add a scope named `access_as_user` for admins and users.
4. On the same page, add the client application `ea5a67f6-b6f3-4338-b240-c655ddc3cc8e`, which stands for all Office apps, and give it that scope. This is for Outlook versions without nested app authentication.
5. Under **API permissions**, add the delegated permissions `openid` and `profile` and this app's own `access_as_user`, and grant admin consent. The add-in never shows a sign-in window, so consent has to be there already.
6. In the **Manifest**, set `requestedAccessTokenVersion` to `2`.
7. In Galley, open **Rollout > Microsoft 365 > Set up Outlook** and enter both IDs. Then download the add-in file.
8. In the Microsoft 365 admin center, open **Settings > Integrated apps > Upload custom apps**, choose **Office Add-in** with an XML manifest, and upload the file. Assign it to the pilot group first, then to everyone. Event-based add-ins start by themselves only when an admin installs them.

The file changes only if Galley's address or the application ID does. A changed file needs an admin's consent again.

**What it asks.** The add-in asks Outlook whether the message is new, a reply or a forward, and which address it is sent from. It gets back the signature for that, and for a design that leaves something out for colleagues, a second version with the domains it is for. It compares the recipients with those domains itself, so Galley never learns who a message goes to. When recipients change, it checks again and swaps the two.

**Who may fetch what.** The add-in sends a Microsoft sign-in token and nothing else about the person. It asks for one through [nested app authentication](https://learn.microsoft.com/en-us/office/dev/add-ins/develop/enable-nested-app-authentication-in-your-add-in), which Microsoft recommends, and falls back to the older Office token. Each company's add-in has its own address, and only that company's people are looked up there. Galley checks the token's signature, issuer, directory, audience, scope and dates, and answers only with that person's own signature. It identifies people by their permanent object ID. If you have read people from Entra ID, that ID is the only thing that counts. Otherwise the user name finds the person once, which is recorded in the audit log, and the ID is used from then on. People whose user name differs from their email address are then not found, so reading Entra ID is the better choice.

**When Galley cannot be reached**, the message is never blocked. The add-in gives up after 8 seconds, and a late answer is ignored. Outlook's own signature is switched off only once Galley's has arrived, so it stays if nothing comes.

**What differs per client**, from Microsoft's documentation:

| Client | Notes |
|---|---|
| Outlook on the web, new Outlook on Windows | Works as described, including `OnMessageRecipientsChanged` and `OnMessageFromChanged`. |
| Classic Outlook on Windows | Needs Windows 10 version 1903 or later, and Outlook with Mailbox 1.10. Runs one script without a page, and may only sign in from an address in `/.well-known/microsoft-officeaddins-allowed.json`, which Galley serves. That file must be at the root of the API host. |
| Mac | The new Outlook interface only. |
| iPhone, iPad, Android | Version 4.2352.0 or later (`OnNewMessageCompose`). In a reply, the signature appears when the reply is opened to the full screen. Starting a message from the iOS share menu does not start the add-in. Time is limited to 60 seconds. |
| Without a connection | Add-ins do not start at all. Outlook uses its own signature. |
| Gmail and other non-Microsoft accounts added to Outlook | Not covered. Microsoft supports no add-ins there, except for some accounts on Mac, and Galley has no Microsoft sign-in to check. |

Nested app authentication needs roughly: Windows build 2409 (Microsoft 365), Mac 16.89, phones 4.2433. Older versions use the fallback. Drafts that are opened again are left alone. The add-in does not ask to work in shared mailboxes or in someone else's mailbox. Outlook accepts 30,000 characters. In plain-text messages the add-in puts the plain-text version.

## Mail relay

An add-in can't reach every app people write mail in. A company that needs the same signature on all of it can run the relay (`packages/connectors/src/relay-server.ts`, `deploy/Dockerfile.relay`) beside its own mail server. The mail server hands it a finished message and gets it back signed. Setting it up needs whoever runs your mail server: see [DEPLOYMENT.md](DEPLOYMENT.md#7-optional-mail-relay).

- **Mail always goes on.** If Galley can't be reached within 1.5 seconds or has no signature for the sender, the message comes back exactly as it was. `GET /health` counts every reason a message was left alone, so watch it: nobody would notice a missing signature by itself.
- **Everything else stays as it was.** The signature is inserted. The rest of the message, its attachments and its encoding are not rewritten.
- **Replies** get the shorter signature, above the quoted thread. Mail that already carries the signature gets no second one.
- **Mail to colleagues** follows the design's rule, if the mail server passes on every recipient, including Bcc.
- **Some mail is left alone:** anything signed or encrypted, automatic replies and mailing lists, meeting invitations, Outlook's own rich text format, and messages it can't read for certain.
- **DKIM.** Changing a message breaks a DKIM signature it already has. Mail that has one is left alone, unless you confirm that your mail server signs after the relay (`RELAY_DKIM_RESIGNED=true`).

## Privacy

| Data | Kept |
|---|---|
| Work details and photo | Until you erase the person |
| Each person's earlier Gmail signatures | Until you erase the person or put them back |
| When Outlook last fetched a signature, and which Outlook | With the person. Only the latest time, not a history |
| Microsoft's account ID | With the person |
| Results of each rollout | With the person |
| Banner loads and clicks | Daily counts by banner, version, and the sender's department and country. Nothing about recipients |
| Audit log | Which fields changed and who changed them, not the old or new values |

**Erase** removes a person, their photo and their saved signature. It does not change their mailbox, so restore it first if you want to. Someone your directory or HR still sends comes back with the next import.

Personal links carry their key after a `#`, which browsers do not send to servers, so it stays out of logs. Only its hash is stored.

## What is proven

Everything that talks to a vendor was tested against local stand-ins. Most were written from the vendors' documentation. The one for Rippling, and how Workday splits its list into pages, follow what other integrators publish. **No real Google Workspace, Microsoft 365, BambooHR, Workday, Rippling or Okta account and no real mail server has been used, and the add-in has never been loaded in a real Outlook.**

| | Tested | Not proven |
|---|---|---|
| Signatures as HTML and text | Rules, escaping, missing details, contrast, links, replies, colleagues, badges with dates | How real Gmail, Outlook and Apple Mail show them after pasting |
| Banners | Approval, dates, who carries them, both versions, counts, what is shown when none runs | Mail programs that load pictures through their own servers |
| Contact card and QR code | The formats, and that long details still fit | Every phone's camera |
| HR systems and directories | Whole and broken lists, refusals, that private details are never stored, leavers, the schedule | Live accounts |
| Gmail | Sign-in, scope, pilot, retries, restoring, other addresses, and a stand-in that rewrites HTML | Real rewriting, delegation and rate limits |
| Outlook sign-in | Forged, expired and foreign tokens refused. Microsoft's own sign-in library runs inside the script against a stand-in for Outlook's side | A real token, and whether Entra accepts the app registration above for both ways of signing in |
| Outlook add-in | Its script in a stand-in for Outlook: new mail, replies, colleagues, changing recipients, slow answers and no connection | Any real Outlook, and Microsoft accepting the add-in file |
| Mail relay | Messages in many formats and encodings, compared with Python's own mail reader before and after, and damaged ones | A real Exchange, Google or Postfix server |

Before a real rollout, try three mailboxes: one with a photo, one with few details, and one in another country. Look at a sent message and a reply in Gmail, classic and new Outlook on Windows, Apple Mail and a phone. Microsoft's reference says `setSignatureAsync` does not support inline CSS while its own sample uses it. Galley repeats widths, colors and alignment as HTML attributes in case styles are dropped.

## Try it here

`pnpm dev` adds seven invented people, an approved signature with a running banner, and **Sandbox** connections for an HR system, both directories, Gmail and Outlook. Some people are on Google, some on Microsoft 365, and one has no mail system yet. Sign in as `admin@acme.example` and open **Signatures**.

On **Rollout**, **Open the sandbox message window** shows a stand-in for writing a message in Outlook. It runs the real add-in script. The sandbox can vouch for anyone, so Galley trusts it only while the app and the sandbox are both on this computer.

An existing demo company gets the samples once, on the next start, without changing anything you made.
