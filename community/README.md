# Two-product Community profile

This fork extends Openheard with a trusted identity service, embedded discussions,
public aggregate counts, subscription preferences, and paced release mail.
The checked-in profile uses reserved example domains. No account is needed to
build the web app or run the tests.

Use Node 26 and Bun 1.3.11 from the repository root.

```sh
bun install --frozen-lockfile
bun run --filter web test
node --test community/*.test.mjs
bun run check-types
bun run build
```

## Custom build

Keep the installation profile outside the public checkout. Prepare a directory
with a public profile.json matching packages/db/src/community.ts, two mail marks
(primary.png and secondary.png), and a site.png icon. Supply web-safe PNGs
with no private metadata. The first product owns combined confirmations.
Both product names and IDs must be distinct. Keep them stable after launch.
Titles prefixed with the product name followed by " · " select a release audience.

In a disposable clone, before running the build and tests above, run
`OPENHEARD_BUILD_COPY=1 node community/profile.mjs /path/to/profile`.
It materializes the public profile and installation-specific SQL literals.
For upgrades compare the previously applied migrations to the generated files.
Never rerun existing migrations or apply the example profile to a live database.

## Worker packaging

Set CLOUDFLARE_ACCOUNT_ID and the variables prefixed OPENHEARD_ with suffixes
DB_ID, KV_ID, WORKER, BUCKET, IDENTITY, QUEUE, USER_LIMIT and IP_LIMIT.
The last two are rate-limit namespace IDs. The identity service must implement
the code, verify, thread and logout endpoints in packages/auth/src/identity.ts.
It is accessed through a service binding. Set BETTER_AUTH_SECRET as a separate
Worker secret at deployment. Provision the two sender domains per product and
the delivery event queue before enabling mail.

Run `node community/package.mjs` after building in the same clone. It uses
the tracked file list and working copies to provide the corresponding source
at /openheard-source.tar.gz, including the public profile and assets. Never
put keys, account identifiers, private scripts or recipient lists in the profile.
Keep the source link and license available to users of modified versions.
