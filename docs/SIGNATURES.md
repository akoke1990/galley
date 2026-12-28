# Email signatures

Design one signature, fill it with each person's own details, have it approved, and roll it out. It lives under **Signatures**.

**What it does not do.** Galley does not route or change company mail in transit. It never sees a message. It puts a signature where people write their mail, in Gmail and in Outlook, so mail written in another program does not get one from here.

## How it fits together

| Step | Where | Who |
|---|---|---|
| Bring people in | Signatures > People | Super admin, brand admin |
| Design, and flip through real people | Signatures > a design | Marketers and admins |
| Check and approve | The same checks, review stages, locks, history and audit as a campaign | The library's reviewers |
| Decide who gets which | Signatures > Assignment | Super admin, brand admin |
| Send it to Gmail and Outlook | Signatures > Rollout | Super admin, brand admin |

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
| HR system | BambooHR today. |
| Microsoft Entra ID | Read through Microsoft Graph. Also says who has an Exchange Online mailbox. |
| Google Workspace | Read through the Admin SDK Directory API. Also says who has a Gmail mailbox. |
| SCIM | People your sign-in provider sends, kept up to date by themselves. |
| CSV file | Up to 20,000 rows. Only `Email` is required. |
| By hand | One person at a time. |

HR, Entra ID and Google are read only, and only when someone selects **See what changed**. An import shows what would change in people's signatures before anything is saved. If people change in the meantime, the preview is refused and you look again.

**When sources disagree**, the first one in this order that knows a detail wins: a correction made in Galley, HR, Entra ID, Google Workspace, SCIM, a file, a detail typed in. One person can come from several sources. They are matched by the source's own ID, then by email address. Someone whose address differs between Google and Microsoft shows up twice; erase or correct one of them.

**Leavers.** Someone has left when HR, a file or an admin says so. A switched-off account counts only if HR does not list the person as working and no other directory still has them active, because people who move from Google to Microsoft have one of each. If you have no HR source, read the directory people move *to* first. Leavers lose their assignment and personal link, and Outlook gets nothing more for them. A Gmail mailbox keeps the last signature until you restore the earlier one. Someone who is simply absent from an answer is marked for a person to look at, not treated as gone.

SCIM still creates a Galley account for each person it sends, because that is what it is for. For staff who should not have one, use another source.

**People settings** holds office addresses and countries, rules for the mail system, and which details people may correct themselves. **Make personal links** creates a private page per person, which works for 30 days without signing in. Galley does not send the links; you do.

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

Galley calls [`GET /users`](https://learn.microsoft.com/en-us/graph/api/user-list) with a fixed `$select`: ID, name, mail, job title, department, office, business phones, whether the account is on, member or guest, and assigned plans. Guests and accounts without mail are left out. Mobile numbers, in both directories, are read only if you switch that on.

To add another source, implement `HrConnector` in `packages/connectors/src/types.ts`.

## Rollout

One rollout covers both systems, on one screen, with a result for each person.

- Only an approved, unchanged version goes out, and only when a signed-in admin starts it.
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
| Changed details and banner dates | Wait for the next rollout | Count from the next message |
| A new approved design | Waits for the next rollout | Waits for the next rollout |
| Undo | Writes back the signature from before | Stops offering it. Outlook's own signature returns |

**Fetched** does not prove that a message was sent with the signature. Galley cannot see messages.

## Copy by hand

In **People**, open someone and choose **Copy signature** or **Download HTML**. People can do the same on their personal page, with steps for Gmail and Outlook. This needs no connection.

## Gmail

Galley writes the signature of each person's main address through [`users.settings.sendAs`](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.sendAs).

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

**Dates.** Gmail keeps what it was given, so a banner does not disappear by itself on its last day. Rollout lists those mailboxes under **Banner is out of date**. Send again to fix them. Galley never writes to mailboxes on its own.

Google adds this signature in Gmail on the web. The phone apps have their own.

## Outlook

An add-in asks Galley for the signature whenever someone starts a new message, a reply or a forward. It uses [event-based activation](https://learn.microsoft.com/en-us/office/dev/add-ins/develop/event-based-activation) and `setSignatureAsync`. Galley must be reachable at a public `https` address.

1. In Microsoft Entra, open **App registrations > New registration**, for this directory only. Copy the **Application (client) ID** and **Directory (tenant) ID**.
2. Under **Authentication**, add a **Single-page application** redirect address: `brk-multihub://<API host>`. This is for nested app authentication.
3. Under **Expose an API**, set the Application ID URI to `api://<API host>/<client ID>`. Add a scope named `access_as_user` for admins and users.
4. On the same page, add the client application `ea5a67f6-b6f3-4338-b240-c655ddc3cc8e`, which stands for all Office apps, and give it that scope. This is for Outlook versions without nested app authentication.
5. Under **API permissions**, add the delegated permissions `openid` and `profile` and this app's own `access_as_user`, and grant admin consent. The add-in never shows a sign-in window, so consent has to be there already.
6. In the **Manifest**, set `requestedAccessTokenVersion` to `2`.
7. In Galley, open **Rollout > Microsoft 365 > Set up Outlook** and enter both IDs. Then download the add-in file.
8. In the Microsoft 365 admin center, open **Settings > Integrated apps > Upload custom apps**, choose **Office Add-in** with an XML manifest, and upload the file. Assign it to the pilot group first, then to everyone. Event-based add-ins start by themselves only when an admin installs them.

The file changes only if Galley's address or the application ID does. A changed file needs an admin's consent again.

**Who may fetch what.** The add-in sends a Microsoft sign-in token and nothing else about the person. It asks for one through [nested app authentication](https://learn.microsoft.com/en-us/office/dev/add-ins/develop/enable-nested-app-authentication-in-your-add-in), which Microsoft recommends, and falls back to the older Office token. Each company's add-in has its own address, and only that company's people are looked up there. Galley checks the token's signature, issuer, directory, audience, scope and dates, and answers only with that person's own signature. It identifies people by their permanent object ID. If you have read people from Entra ID, that ID is the only thing that counts. Otherwise the user name finds the person once, which is recorded in the audit log, and the ID is used from then on. People whose user name differs from their email address are then not found, so reading Entra ID is the better choice.

**When Galley cannot be reached**, the message is never blocked. The add-in gives up after 8 seconds, and a late answer is ignored. Outlook's own signature is switched off only once Galley's has arrived, so it stays if nothing comes.

**What differs per client**, from Microsoft's documentation:

| Client | Notes |
|---|---|
| Outlook on the web, new Outlook on Windows | Works as described. |
| Classic Outlook on Windows | Needs Windows 10 version 1903 or later, and Outlook with Mailbox 1.10. Runs one script without a page, and may only sign in from an address in `/.well-known/microsoft-officeaddins-allowed.json`, which Galley serves. That file must be at the root of the API host. |
| Mac | The new Outlook interface only. |
| iPhone, iPad, Android | Version 4.2352.0 or later. In a reply, the signature appears when the reply is opened to the full screen. Starting a message from the iOS share menu does not start the add-in. Time is limited to 60 seconds. |
| Without a connection | Add-ins do not start at all. Outlook uses its own signature. |
| Gmail and other non-Microsoft accounts added to Outlook | Not covered. Microsoft supports no add-ins there, except for some accounts on Mac, and Galley has no Microsoft sign-in to check. |

Nested app authentication needs roughly: Windows build 2409 (Microsoft 365), Mac 16.89, phones 4.2433. Older versions use the fallback. Drafts that are opened again are left alone. The add-in does not ask to work in shared mailboxes or in someone else’s mailbox, and it does not react when someone changes the **From** address of a message. Outlook accepts 30,000 characters. In plain-text messages the add-in puts the plain-text version.

## Privacy

| Data | Kept |
|---|---|
| Work details and photo | Until you erase the person |
| Each person's earlier Gmail signature | Until you erase the person or put it back |
| When Outlook last fetched a signature, and which Outlook | With the person. Only the latest time, not a history |
| Microsoft's account ID | With the person |
| Results of each rollout | With the person |
| Audit log | Which fields changed and who changed them, not the old or new values |

**Erase** removes a person, their photo and their saved signature. It does not change their mailbox, so restore it first if you want to. Someone your directory or HR still sends comes back with the next import.

Personal links carry their key after a `#`, which browsers do not send to servers, so it stays out of logs. Only its hash is stored.

## What is proven

Everything here was tested against local stand-ins written from the vendors' documentation. **No real Google Workspace, Microsoft 365 or BambooHR account has been used, and the add-in has never been loaded in a real Outlook.**

| | Tested | Not proven |
|---|---|---|
| HTML | Rules, escaping, missing details, contrast and links | How Gmail and Outlook show it after pasting |
| BambooHR, Google directory, Entra ID | Paging, refusals, the exact fields requested, private details never stored | Live accounts |
| Gmail | Token request, scope, pilot, retries, restore, and a stand-in that rewrites HTML | The real rewriting, delegation and rate limits |
| Outlook sign-in | Forged, expired and foreign tokens refused. Microsoft's own sign-in library runs inside the script against a stand-in for Outlook's side | A real token, and whether Entra accepts the app registration above for both ways of signing in |
| Outlook script | Its logic, against a stand-in for Office.js: HTML, plain text, no signature, no connection, slow answers. It parses as ECMAScript 2016 and loads without a page | Running in any Outlook client, and Microsoft accepting the manifest |

Before a real rollout, try three mailboxes: one with a photo, one with few details, and one in another country. Look at a sent message in Gmail, classic and new Outlook on Windows, and a phone. Microsoft's reference says `setSignatureAsync` does not support inline CSS while its own sample uses it. Galley repeats widths, colors and alignment as HTML attributes in case styles are dropped.

## Try it here

`pnpm dev` adds seven invented people, an approved signature and **Sandbox** connections for an HR system, both directories, Gmail and Outlook. Some people are on Google, some on Microsoft 365, and one has no mail system yet. Sign in as `admin@acme.example` and open **Signatures**.

On **Rollout**, **Open the sandbox message window** shows a stand-in for writing a message in Outlook. It runs the real add-in script. The sandbox can vouch for anyone, so Galley trusts it only while the app and the sandbox are both on this computer.

An existing demo company gets the samples once, on the next start, without changing anything you made.
