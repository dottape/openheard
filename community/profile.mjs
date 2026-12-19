// Run only in a disposable build checkout, before compiling or installing migrations.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { profile as example } from "../packages/db/src/community.ts";

const slug = /^[a-z][a-z0-9-]{0,62}$/;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function check(value) {
  if (!value) throw Error("Invalid public community profile");
}
function fields(value, expected) {
  check(value && Object.keys(value).sort().join("|") === Object.keys(expected).sort().join("|"));
  for (const key of Object.keys(expected)) check(typeof value[key] === typeof expected[key]);
}

export function validate(profile) {
  fields(profile, example);
  check(/^(?:\?rfc=\d{4})?$/.test(profile.identityQuery));
  check(Number.isSafeInteger(profile.rfcCount) && profile.rfcCount >= 0);
  check(domain.test(profile.host) && slug.test(profile.identityId));
  check(/^\/sign-in\/[a-z][a-z0-9-]*$/.test(profile.signInPath) && profile.signInPath !== "/sign-in/email");
  check(/^\/api\/[a-z][a-z0-9-]*\/analytics$/.test(profile.analyticsPath));
  const issuer = new URL(profile.identityOrigin);
  const stats = new URL(profile.statsUrl);
  check(issuer.protocol === "https:" && issuer.origin === profile.identityOrigin);
  check(stats.protocol === "https:" && !stats.username && !stats.password);
  for (const item of [profile.primary, profile.secondary]) {
    fields(item, example.primary);
    check(slug.test(item.id) && item.id !== "both" && domain.test(item.domain));
    check(slug.test(item.board) && !["rfc","ideas","support","showcase","developers"].includes(item.board));
    check(/^[A-Za-z0-9][A-Za-z0-9 .&-]{0,62}$/.test(item.name) && item.name === item.name.trim());
    for (const color of [item.background, item.foreground]) check(/^#[a-fA-F0-9]{6}$/.test(color));
    for (const size of [item.logoWidth, item.logoHeight]) check(Number.isInteger(size) && size > 0 && size <= 512);
  }
  for (const key of ["name", "id", "board", "domain"]) check(profile.primary[key] !== profile.secondary[key]);
  return profile;
}

// Only replace exact, quoted SQL literals. Existing installations must keep their
// original product IDs and labels so past migrations stay byte-for-byte identical.
export function migration(sql, next) {
  const values = new Map();
  for (const key of ["primary", "secondary"]) {
    values.set(example[key].id, next[key].id);
    values.set(example[key].name + " · *", next[key].name + " · *");
  }
  return sql.replace(/'([^'\n]*)'/g, (original, value) =>
    values.has(value) ? "'" + values.get(value) + "'" : original);
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir || process.env.OPENHEARD_BUILD_COPY !== "1") throw Error("Use a disposable build checkout");
  const next = validate(JSON.parse(readFileSync(join(dir,"profile.json"), "utf8")));
  const assets = ["primary","secondary","site"].map(key => {
    const data = readFileSync(join(dir, key + ".png"));
    check(data.length < 512000 && data.subarray(0,8).toString("hex") === "89504e470d0a1a0a");
    return [key === "site" ? "apps/web/public/site.png" : "apps/web/src/assets/mail/" + key + ".png", data];
  });
  for (const file of ["0023_subscriptions.sql","0024_mail_delivery.sql"]) {
    const path = "packages/db/migrations/" + file;
    writeFileSync(path, migration(readFileSync(path, "utf8"), next));
  }
  for (const [file, data] of assets) writeFileSync(file, data);
  writeFileSync("packages/db/src/community.ts", "export const profile = " + JSON.stringify(next, null, 2) + " as const;\n");
}
