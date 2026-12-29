# Run the workspace

Add people, set up sign-in and connect the systems you already use. For super admins.

## Add someone

1. Open **People** and select **Add person**.
2. Enter their name, email and a **First password** of at least 12 characters. Galley doesn't email it, so share it with them privately.
3. Choose a **Role**. See [what each role can do](getting-started.md#what-your-role-can-do).
4. Choose their libraries, or leave **All libraries** ticked.

Give people the least they need. Most need Marketer or a reviewer role. Keep at least two super admins, so one person being away doesn't lock you out.

To change someone's role, choose **Edit** beside their name. When someone leaves, choose **Edit**, then **Remove access**. Their past work and approvals stay on record.

### Someone forgot their password

1. In **People**, choose **Edit** beside their name, then **Make password link**.
2. Copy the link and send it to them privately. Galley doesn't send it for you.

The link works once, for 24 hours. Using it signs them out everywhere and disconnects their assistants. If the only super admin is locked out, whoever runs the server can make a link with `pnpm password:link name@company.com`.

## Let people use their work account

Open **Sign-in** and choose **Add service**. Pick **Microsoft**, **Google** or **Another service**, and follow the steps shown. You can use more than one at once.

1. Add the service, then **Save domains** with your company's email domains.
2. Select **Switch on**. People with those addresses now see its button when they sign in.
3. Sign in with it once yourself, in a private window.
4. When you're ready, choose **Require work accounts** to turn passwords off for everyone except super admins.

| | Microsoft | Google |
|---|---|---|
| Roles from company groups | Yes. Enter each group's object ID | No. Google doesn't share groups, so set roles in **People** |
| Personal accounts | Always refused | Always refused, even with a company address |

**Want to try it first?** While Galley runs on your own computer, choose **Add a practice version**. It needs no account.

> Microsoft and Google sign-in have been tested with practice versions, not yet with real company accounts. Try yours with one or two people before you require it.

Keep one super admin with a password. If your sign-in service goes down, that's how you get back in.

You'll need someone who manages your company's sign-in service. Send them the [technical setup guide](../SSO_AND_SCIM.md).

## Connect your systems

Open **Connections** and select **Connect a platform**.

| Kind | What it gives you |
|---|---|
| Email platform | Approved emails arrive there as drafts |
| Website | Approved landing pages arrive there as drafts |
| Briefs | Marketers can pull a brief by its task number |
| Picture library | Marketers can copy in approved pictures |
| HR system | Employee details for signatures |

Anything marked **Sandbox** is a practice stand-in. Nothing leaves Galley, so it's safe to try. Connect a test account before your real one, and release one test campaign first.

To stop using a connection, choose **Disconnect**. That erases its saved credentials, and past releases stay in the history.

Technical details are in [Connections](../CONNECTIONS.md).

## Connect a tool server

Other products can offer tools to Galley. Select **Add tool server**, sign in, then allow only the tools you need. They're all off to begin with.

If a tool changes after you allowed it, Galley turns it off and shows you what changed. Everyone uses a tool server through the one account you signed in with, so choose an account with limited access.

## Choose the AI model

Under **Draft writer** on **Connections**, choose a provider and enter your key. That provider bills you for use, and its own terms cover the text it receives. Until then, Galley uses a built-in sample writer that's only for trying things out. See [how AI works in Galley](../AI.md).

## Before real customers' work goes in

- Replace all demo accounts and passwords.
- Test each connection with a real test account.
- Set up backups of the database and stored files.
- Read [the README's section on going online](../../README.md#before-you-put-this-on-the-internet).
