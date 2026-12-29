# Run the workspace

Add people, set up sign-in and connect the systems you already use. For super admins.

## Add someone

1. Open **People** and select **Add person**.
2. Enter their name, email and a **First password** of at least 12 characters. Galley doesn't email it, so share it with them privately.
3. Choose a **Role**. See [what each role can do](getting-started.md#what-your-role-can-do).
4. Choose their libraries, or leave **All libraries** ticked.

Give people the least they need. Most need Marketer or a reviewer role. Keep at least two super admins, so one person being away doesn't lock you out.

To change someone's role, choose **Edit** beside their name. When someone leaves, choose **Edit**, then **Remove access**. Their past work and approvals stay on record.

**Passwords can't be changed or reset yet**, by them or by you. For more than a few people, set up work accounts so your company's own sign-in handles this.

## Let people use their work account

**Sign-in** connects Galley to your company's sign-in service. The page walks you through it in order, and you can't require work accounts until one has worked.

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
