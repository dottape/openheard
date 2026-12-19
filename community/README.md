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

Use a disposable checkout, Node 26 and Bun 1.3.11. Apply the profile once
before building or installing the database.

```sh
OPENHEARD_BUILD_COPY=1 node community/profile.mjs ../my-profile
bun install --frozen-lockfile
node --test community/*.test.mjs
bun run --filter web test
bun run check-types
bun run build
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
