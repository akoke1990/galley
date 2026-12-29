# Single sign-on and directory sync

Two features let a company's directory decide who can use Galley:

- **Single sign-on (OpenID Connect).** People sign in with their work account.
- **Directory sync (SCIM 2.0).** The directory adds people, changes their role through groups, and switches them off when they leave.

Use either one or both. Both share one **group map**.

> **What has been tested.** Automated tests run single sign-on against the bundled sandbox, with real signatures, and send SCIM requests in the shapes Microsoft and Okta document. Neither has run against a live Microsoft Entra or Okta account. Try them with a test tenant first.

## Before you start

- You need to be a super admin in Galley. Everything below is on the **Sign-in** screen, and through the API at `/v1/settings/sso`.
- `WEB_URL` must be the https address people use. The redirect URI is `WEB_URL` followed by `/api/v1/auth/sso/callback`.
- For directory sync, the API itself (`API_URL`) must be reachable from the internet over https. The SCIM address is `API_URL` followed by `/scim/v2`. It does not work through the web app's address, which does not pass bearer tokens on.
- The Sign-in screen shows both addresses, ready to copy.

## Set up single sign-on

### Microsoft Entra ID

1. In the Entra admin center, open **App registrations** and [register an application](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app). Choose accounts in your own directory only. Add a **Web** redirect URI with the address above.
2. Create a client secret and note when it expires.
3. Under **Token configuration**, [add the optional claim](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims) `email` to the ID token. Galley needs it the first time someone signs in. If `xms_edov` is offered, add it too: it says whether the address is verified, and Galley refuses the address when it says no. Without it, Galley relies on your directory for correct addresses.
4. Choose **Add groups claim** and **Groups assigned to the application**. Entra sends each group's object ID, so use object IDs in the group map. Over 200 groups, [Entra leaves the list out](https://learn.microsoft.com/en-us/entra/identity/hybrid/connect/how-to-connect-fed-group-claims).
5. In Galley, open **Sign-in**, choose **Add service**, then **Microsoft**. Enter the directory (tenant) ID, the application (client) ID and the secret. Galley builds the issuer from the directory ID, so only your own directory is accepted.

### Google Workspace

1. In the [Google Cloud console](https://developers.google.com/identity/openid-connect/openid-connect), use a project that belongs to your organization and set the audience of its consent screen to **Internal**.
2. Create an OAuth client ID of the type **Web application**. Add the redirect URI above.
3. In Galley, open **Sign-in**, choose **Add service**, then **Google**. Enter the client ID and the secret.

Add every domain of your Workspace that people sign in from, including its primary domain. Google answers for every Google account in the world, so Galley checks at each sign-in that the signed token names one of your domains as the account's organization (`hd`) and that the address is verified. A personal Google account is refused, even one with a company address.

Google sends no groups. New people get the default role, and Galley leaves the role of existing people alone.

### Okta

1. Create an [OIDC web application](https://help.okta.com/oie/en-us/content/topics/apps/apps_app_integration_wizard_oidc.htm) with the authorization code grant. Add the redirect URI above.
2. On the **Sign On** tab, [add a groups claim](https://developer.okta.com/docs/guides/customize-tokens-groups-claim/main/) named `groups`, with a filter that covers only the groups Galley needs.
3. In Galley, choose **Add service**, then **Another service**. The issuer is your Okta address, such as `https://company.okta.com`.

### Then, in Galley

1. Save your email domains, then select **Switch on** beside the service. You can have several on at once.
2. Select **Test**. It checks that the service answers. It cannot check the secret.
3. Sign in once with single sign-on, in a private window.
4. If you want, select **Require work accounts**. Galley refuses this until a sign-in has worked, and asks for proof again if the issuer or client ID changes. While it is required, the last service that has worked can't be switched off, changed or removed.

While it is required, only super admins can sign in with a password. That is the way back in if the directory has a problem, so keep one super admin with a strong password. If that is lost too, run `pnpm password:link name@company.com` on the server. It prints a link that sets a new one. People already signed in stay signed in for up to 12 hours.

## Set up directory sync

Create a token under **Directory sync**. It is shown once. It works only for `/scim`, does not expire, and keeps working if the person who made it leaves. Revoke it on the same screen.

### Microsoft Entra ID

1. [Create your own application](https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups) under **Enterprise apps** and open **Provisioning**.
2. Enter the SCIM address as the tenant URL and the token as the secret token. Select **Test Connection**.
3. Under **Attribute mapping**, map `externalId` to `objectId`, for people and for groups. The group map can then use the same object IDs as single sign-on. Keep job title, department, phone numbers and work address if you use [email signatures](SIGNATURES.md). You can remove the other mappings.
4. If your user names are not email addresses, match people on `emails[type eq "work"].value`.
5. Assign the people and groups, try **Provision on demand**, then start.

Both forms of Entra's requests are accepted, with and without the [`aadOptscim062020` flag](https://learn.microsoft.com/en-us/entra/identity/app-provisioning/application-provisioning-config-problem-scim-compatibility).

### Okta

1. [Add SCIM provisioning](https://help.okta.com/oie/en-us/content/topics/apps/apps_app_integration_wizard_scim.htm) to the application. Okta offers this for OIDC applications only if they were made in its newer wizard. Otherwise make a second application for provisioning.
2. Enter the SCIM address as the base URL, `userName` as the unique identifier, and **HTTP Header** with the token. Turn on pushing new users, profile updates and groups.
3. Under **To App**, turn on create, update and deactivate.
4. On the **Push Groups** tab, [push the groups](https://help.okta.com/oie/en-us/content/topics/users-groups-profiles/app-assignments-group-push.htm) the group map uses.

## How roles are decided

The group map is a list. Each line names a group, a role and the libraries it opens. **The first line that matches wins**, so put the strongest role first. An empty library list means every library.

- A line can name a group by its name or by its ID in the directory. Capitals count. IDs are safer, because names can be changed.
- Someone in none of the groups gets the default role and default libraries. The default is viewer. Set default libraries as well if some libraries are private: left empty, they mean every library.
- If directory sync has sent any group, its groups decide for the people it manages. Otherwise the groups in the sign-in decide, each time someone signs in.
- If a sign-in says there are too many groups to list, an existing person keeps their role and a new one gets the default. If it lists none, that counts as no groups.
- After you change the map, people managed by directory sync change at once. Others change at their next sign-in.

### People you change by hand

**What you set by hand stays.** Changing someone's role or libraries in Galley marks them as set by hand, and the directory then leaves both alone, even if their groups change. Everyone added before you connected a directory starts this way. To hand someone back, edit them under **People** and select **Let the directory set the role**.

The directory can still switch these people off. Someone **you** switched off stays off until you switch them on again.

### Super admins

The directory can never make anyone a super admin, change a super admin's role or email address, or switch one back on. It can switch a super admin off, but never the last active one: that request gets a 403.

## When someone leaves

Deactivating or deleting someone in the directory ends their open sessions and connected assistants at once. Galley never erases the person, because campaigns and the audit log refer to them. After a delete, the directory no longer sees them. If it adds the same email address again, the same account comes back with a role from its groups, so do not give a former colleague's address to someone new.

## How accounts are matched

The first sign-in links a work account to a Galley account by email address. The address must be in one of your domains, in your company, and not marked as unverified. After that Galley uses the directory's permanent ID, so a changed address does not matter.

If you change the issuer or client ID, all links are cleared, and each person links again by email address at their next sign-in. Microsoft gives people a different ID for each client ID, so the old links could not work.

If a second work account arrives with the same address, it is refused. Use **Unlink work account** under **People** when someone's work account was made again.

Galley does not check that you own a domain. It only makes sure that no two companies on one installation use the same one, and refuses public mail services such as gmail.com.

## Messages on the sign-in page

A failed sign-in returns to `/login?sso_error=<code>`. The server log has more detail.

| Code | Meaning |
|---|---|
| `not_available` | Single sign-on is off for this domain, the settings just changed, or the service does not answer |
| `expired` | It took over 10 minutes, was used already, or began in another browser or tab. Start again |
| `cancelled` | The person or the service declined |
| `failed` | The answer did not pass Galley's checks. Check the client ID and secret |
| `email_missing` | The service sent no email address |
| `email_unverified` | The service says the address is not verified |
| `domain_not_allowed` | The address is not in your list of domains |
| `not_company_account` | A Google account that does not belong to one of your domains |
| `no_account` | No account, and creating them automatically is off |
| `account_disabled` | The account is switched off |
| `account_conflict` | The address is linked to another work account or used elsewhere |

## Limits

- SCIM lists return up to 200 entries at a time. Filters support `eq`, joined with `and`. Bulk requests, sorting, ETags, groups inside groups and password sync are not supported.
- Each SCIM token may make 1,800 requests a minute.
- Galley keeps the user name, name, one email address, external ID and groups. For [email signatures](SIGNATURES.md) it also keeps job title, department, work and mobile phone, and the work address. It ignores everything else, including passwords and home details.
- Signing out of Galley does not sign you out of the directory. SAML is not supported.

## Try it without a directory

The demo company uses a sandbox sign-in service at `http://127.0.0.1:4790/idp`, next to normal password sign-in. Open `http://localhost:4700/api/v1/auth/sso/start?domain=acme.example` and choose a person. Two of them have no account yet, so you can watch one being created.

The sandbox asks for no password, so anyone can be anyone. It listens only on your own computer, only sends people back to an app on it, and Galley refuses it unless `WEB_URL` is `localhost`. A demo database made before this feature has no sandbox settings. `pnpm db:reset` adds them, and deletes the demo's data.
