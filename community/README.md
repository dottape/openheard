# Community installation profiles

The source includes a working example with reserved domains. Its profile lives
in [community.ts](../packages/db/src/community.ts). To start a new installation,
export the example into a **separate directory outside the clone** with Node 26.

```sh
mkdir -p ../my-profile
node --input-type=module -e 'import {profile} from "./packages/db/src/community.ts"; console.log(JSON.stringify(profile,null,2))' > ../my-profile/profile.json
cp apps/web/public/site.png apps/web/src/assets/mail/*.png ../my-profile/
```

Edit the JSON and provide one public PNG named after each product ID plus
a site.png icon. Files must be smaller than 512000 bytes. Keep credentials,
recipient lists, operational scripts and private metadata out of the directory.
The public source download includes the applied presentation and assets.
Existing primary/secondary profiles and their two original PNG names are still accepted.

## Products and mail

Supply at least one product. Give each a stable lowercase ID, name, domain,
logo dimensions, foreground and background colors. The first product supplies
the default identity label, combined confirmations and unassigned categories.

- Optional senderName and senderLocalPart customize the display name and
  mailbox for confirmations and followed-post mail. The default mailbox is updates.
- Optional newsletterLocalPart and newsletterDomain override release delivery.
  The defaults use the same local part and the news subdomain. Each release
  address must be unique. Multiple mailboxes can share a domain.
- An editor selects a product by starting a release title with its exact name
  followed by ` · `. Untagged entries remain web-only. The newsletter uses
  that product's mark, sender, colors, delivery budget and metrics.
- A reader selects one product or all products. One product has no redundant
  combined choice. The combined choice keeps the existing storage value
  `both` for compatibility with issued confirmation links.

## Identity

Choose a nonempty authProviders list.

| Mode | Installation requirements |
| --- | --- |
| community | Exclusive. A trusted Worker supplies code, verify, thread and logout under /api/community/. Configure identityOrigin, identityId, signInPath and optional RFC query using identityQuery. An existing administrator can still use the password entry point. |
| password | Email verification and reset via the EMAIL binding. |
| magic-link | Sign in via an emailed link using the EMAIL binding. |
| google | Supply GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET separately at deploy. Register [the callback](https://www.better-auth.com/docs/authentication/google) at `https://<host>/api/auth/callback/google`. |

The last three methods can be combined. Public signup creates a member.
Provision the administrator separately. Automatic account linking is disabled.
Password and magic-link builds use the first product's confirmation sender.
Use an HTTPS identityOrigin for the site's legal and share links even when the
external identity service is disabled. Credentials never belong in the profile.

## Categories

Each category has a board ID and a display name. Optionally reference a
product ID for status mail or supply an HTTPS link to display on the board.
The optional kind `rfc` enables localized document links up to rfcCount.
Aggregate counts include only the listed categories. Profile labels apply
to the default workspace. Other boards and workspaces keep their stored data.

## Build and installation

Use a disposable checkout, Node 26 and Bun 1.5.0. Apply the profile once
before building or installing the database.

```sh
OPENHEARD_BUILD_COPY=1 node community/profile.mjs ../my-profile
bun install --frozen-lockfile
node --test community/*.test.mjs
bun run --filter web test
bun run build  # generates the TanStack route types
bun run check-types
node community/profile.mjs --categories > ../seed-boards.sql
```

For a new database, use the generated migrations in packages/db/migrations.
After creating the default workspace, review and apply the optional seed SQL
to add missing boards. It neither deletes boards nor overwrites existing rows.
The build and packaging commands do not connect to a database.

For an existing database compare migrations 0023 and 0024 with those previously
applied. Keep IDs and release names stable. Changing the catalog on an existing
installation requires a forward migration of its constraints and publication
trigger. Do not rerun past migrations or extend existing subscribers' consent
to new products. Review pending confirmations and deliveries before switching.

## Worker packaging

Set CLOUDFLARE_ACCOUNT_ID and the variables prefixed OPENHEARD_ with suffixes
DB_ID, KV_ID, WORKER, BUCKET, QUEUE, USER_LIMIT and IP_LIMIT. The last two
are rate-limit namespace IDs. Set OPENHEARD_IDENTITY for community mode only.
Provision the mail domains and delivery event queue. Supply BETTER_AUTH_SECRET
and any OAuth credentials as Worker secrets at deployment.

Run `node community/package.mjs` after building in the same checkout.
The output includes the corresponding public source at /openheard-source.tar.gz.
Keep the source link and license available to users of modified versions.

### Optional native clients

Enable only for a Community-only deployment with a verified identity service. The issuer must support a same-origin GET to `/api/community/identity` using its temporary session. It returns an exact `issuer`, stable `subject` and display `alias`. The bridge always ends the temporary session. No mobile app receives the issuer cookie, an administrator role or a mailbox.

Apply `packages/db/mobile-grants.sql` and `packages/db/mobile-feedback.sql` to the Community database before activation. These are additive. Keep the existing scheduled event for expiry and deletion of private feedback after 90 days. Set `OPENHEARD_MOBILE_CLIENTS` at packaging time to an array of registrations like this one. Omit it to disable all mobile routes. Use a separate reverse-domain callback per installed client, an existing board in the default workspace, and a distinct client ID.

```json
[{"id":"reader-ios","name":"Reader for iOS","redirect":"org.example.reader.ios://oauth/callback","board":"ideas"}]
```

Open `/api/mobile/v1/authorize` in the system browser with an authorization code request, state, and an S256 challenge. The logged-in member must grant access. Redeem the code once within 90 seconds using a JSON POST to `/api/mobile/v1/token` with the matching client, exact redirect and verifier. Tokens expire after seven days. The native app sends a bearer token without cookies for profile, board, comment, vote, feedback and logout calls. Grants are bound to the issuer, host and registration. POST to `/logout` revokes the token. Removing a registration blocks the corresponding tokens. Invalidate those grants in the database before reusing a retired registration.

Private submissions are stored only in `mobile_private_feedback`. Restrict inbox access to authorized operators. Do not copy bodies or tokens into analytics, notifications, logs or public issues. Apply the retention policy to any backups as well. A disabled API or missing inbox must never turn a private message into a post.

For optional social identity, set `OPENHEARD_MOBILE_IDENTITY` to the name of the trusted Worker that exposes mobile RPC methods on its default entrypoint. The private service implements `providers`, `start`, `redeem` and `profile`. The app uses the system browser with the registered issuer. Keep client secrets on that issuer. A link transaction takes its subject from the authenticated mobile bearer. A new social profile is accepted only from the registered issuer and never joins an existing account by matching the mailbox. Missing provider configuration keeps email sign-in available.

### Optional hosted sign-in

For the community provider, set `hostedLoginOrigin` to a separate HTTPS origin that handles the email and public name screens. The browser visits its `/login` route with a random state and an S256 challenge. The only allowed return is a form POST with `state` and a single-use `code` to the configured community host at `/api/identity/callback`. The identity binding must implement `hostedRedeem({ code, verifier })` and return a verified issuer, subject, email and alias. The issuer must reject expired, mismatched and replayed codes. Keep credentials and mail transport on the identity service.

The callback checks origin and host-only state before redeeming a code. A web login returns to a local path. Mobile clients receive a separate, five-minute approval bound to the exact authorization request. This flow never issues a web session or transfers administrative access. Verified administrators may use the same member-only board operations as other members. The normal password entry remains available for administrators.

### OAuth authorization for hosted accounts

Optionally configure `hostedOAuthClientId` alongside `hostedLoginOrigin`. Register the HTTPS callback `/account/return` on the community host. The server starts an authorization code flow with S256 PKCE, a random state and only the profile scope. The identity binding implements `communityExchange({ code, verifier }, ip)` returning issuer, subject, verified email, alias and an opaque grant ID. The issuer validates its fixed redirect URI, audience and client. The session check calls `communityActive({ subject, grantId })` and requires an active grant. No bearer token is stored by the community.

Enabling this setting requires a new sign-in on existing sessions. Roles come from the local workspace. The password recovery path remains restricted to existing administrators. Hosted deployments without a client ID continue using the form callback described above.

Set `oauthOnly: true` to delegate registration and all sign-in, including administrator access, to that issuer. First confirm that each administrator has a verified issuer identity with the same stable subject and email as their local account. Local sessions without a live grant and legacy mobile credentials are rejected. Only issuer-issued, scoped access tokens can use the mobile resource API. Local workspace records still hold roles and content ownership. Leave the flag unset or false to retain the configured provider and recovery options.

OAuth-only boards start browser sign-in at `/login` on the board host. This creates a host-only state cookie before the browser visits the configured issuer's `/oauth/authorize`. Use `/account/return` on the board as the exact redirect URI. Keep `identityOrigin` stable when changing the hosted login domain to preserve subject verification. A missing OAuth client stops sign-in instead of falling back to the legacy challenge flow.

The mobile API on these boards only accepts scoped issuer tokens. Native clients start authentication on the issuer and send the resulting access token to the board's resource endpoints. The legacy mobile authorization, social start and token exchange paths are unavailable in this mode.

## Optional membership snapshot

Set OPENHEARD_MEMBER_COUNTS=enabled only for an authorized single-workspace installation with an existing CACHE binding. The scheduled job checks one UTC day key before querying membership. Count each default workspace membership once, including administrators. Return only a lower bound rounded down to tens, omitted below ten. Cache a suppression marker even when there is no publishable value. The key expires after 48 hours and the public snapshot reads only today's key. KV propagation or failure may delay a reading. Never re-run the scheduler to force publication.

The public analytics response can include membership.checkedAt (UTC milliseconds), membership.minimum and withReplies. The latter counts visible posts with at least one public comment, including author replies, only when both the replied and unanswered groups reach ten. Never add it to posts. No account identifiers, message text, internal comments, member roles or private feedback are read into the response. Unset the build flag and rebuild to disable membership reporting.

### Desktop and browser clients

Issuer-only sites can accept a registered desktop application with an exact loopback callback of the form `http://127.0.0.1:PORT/oauth/callback` for ports 1024 through 65535. The resource server validates the issuer token and uses the configured client ID to select the board. Only the identity provider processes the desktop callback. The legacy authorization flow still accepts custom schemes only.

The hosted browser sign-in uses the generic [Account Kit helper](../apps/web/src/lib/account-kit.ts) under its [Apache 2.0 license](../apps/web/src/lib/account-kit.LICENSE). The installation supplies the issuer, client ID and callback. Keep the verifier in the short-lived HttpOnly flow cookie and exchange a validated code through the configured service binding.
