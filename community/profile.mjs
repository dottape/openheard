// The profile and images become public. Keep deployment credentials outside the build.
import { readFileSync, writeFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { senderFor } from "../packages/db/src/community-mail.ts";
import { profile as example } from "../packages/db/src/community.ts";
import { migration, categorySeed } from "./catalog-sql.mjs";
export { migration, categorySeed };

const slug = /^[a-z][a-z0-9-]{0,62}$/;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const localPart = /^[a-z0-9](?:[a-z0-9+_-]|\.(?=[a-z0-9])){0,63}$/;
const label = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .&'-]{0,79}$/u;
const methods = ["community", "password", "magic-link", "google"];

function check(value, field) {
  if (!value) throw Error("Invalid community profile: " + field);
}
function fields(item, required, optional = []) {
  check(item && typeof item === "object" && !Array.isArray(item), "object expected");
  check(required.every(key => Object.hasOwn(item, key)), "missing field");
  check(Object.keys(item).every(key => required.includes(key) || optional.includes(key)), "unexpected field");
}
function distinct(values, field) {
  check(new Set(values).size === values.length, field);
}
function https(value) {
  check(typeof value === "string", "URL");
  const url = new URL(value);
  check(url.protocol === "https:" && !url.username && !url.password, "HTTPS URL");
  return url;
}
function name(value) {
  return typeof value === "string" && label.test(value) && value === value.trim();
}
function id(value) {
  return typeof value === "string" && slug.test(value) && value !== "constructor";
}

export function validate(p) {
  fields(p, ["host", "identityOrigin", "identityQuery", "rfcCount", "identityId", "signInPath",
    "statsUrl", "analyticsPath", "products", "categories", "authProviders"], ["hostedLoginOrigin", "hostedOAuthClientId", "oauthOnly"]);
  for (const key of ["host", "identityQuery", "identityId", "signInPath", "analyticsPath"])
    check(typeof p[key] === "string", key);
  check(/^(?:\?rfc=\d{4})?$/.test(p.identityQuery), "identityQuery");
  check(Number.isSafeInteger(p.rfcCount) && p.rfcCount >= 0, "rfcCount");
  check(domain.test(p.host) && id(p.identityId), "host or identityId");
  check(/^\/sign-in\/[a-z][a-z0-9-]*$/.test(p.signInPath) &&
    !["/sign-in/email","/sign-in/social","/sign-in/magic-link"].includes(p.signInPath), "signInPath");
  check(/^\/api\/[a-z][a-z0-9-]*\/analytics$/.test(p.analyticsPath), "analyticsPath");
  check(https(p.identityOrigin).origin === p.identityOrigin, "identityOrigin");
  https(p.statsUrl);
  const auth = p.authProviders;
  check(Array.isArray(auth) && auth.length && auth.every(key => methods.includes(key)), "authProviders");
  if (p.hostedLoginOrigin !== undefined) {
    check(auth.includes("community") && https(p.hostedLoginOrigin).origin === p.hostedLoginOrigin &&
      p.hostedLoginOrigin !== "https://" + p.host, "hostedLoginOrigin");
  }
  if (p.hostedOAuthClientId !== undefined) {
    check(Boolean(p.hostedLoginOrigin) && typeof p.hostedOAuthClientId === "string" &&
      /^[A-Za-z0-9._~-]{1,128}$/.test(p.hostedOAuthClientId), "hostedOAuthClientId");
  }
  if (p.oauthOnly !== undefined) {
    check(typeof p.oauthOnly === "boolean" && (!p.oauthOnly || Boolean(p.hostedOAuthClientId)), "oauthOnly");
  }
  distinct(auth, "duplicate provider");
  check(!auth.includes("community") || auth.length === 1, "community identity must be exclusive");

  check(Array.isArray(p.products) && p.products.length, "products");
  for (const item of p.products) {
    fields(item, ["id","name","domain","background","foreground","logoWidth","logoHeight"],
      ["senderName","senderLocalPart","newsletterDomain","newsletterLocalPart"]);
    check(id(item.id) && !["both","site"].includes(item.id), "product id");
    check(typeof item.domain === "string" && domain.test(item.domain), "domain");
    check(name(item.name), "product name");
    if (item.senderName !== undefined) check(name(item.senderName), "senderName");
    for (const local of [item.senderLocalPart, item.newsletterLocalPart])
      if (local !== undefined) check(typeof local === "string" && localPart.test(local), "sender address");
    if (item.newsletterDomain !== undefined)
      check(typeof item.newsletterDomain === "string" && domain.test(item.newsletterDomain), "newsletterDomain");
    for (const color of [item.background, item.foreground])
      check(typeof color === "string" && /^#[a-fA-F0-9]{6}$/.test(color), "color");
    for (const size of [item.logoWidth, item.logoHeight])
      check(Number.isInteger(size) && size > 0 && size <= 512, "logo size");
  }
  distinct(p.products.map(item => item.id), "duplicate product");
  distinct(p.products.map(item => item.name.toLowerCase()), "duplicate product name");
  distinct(p.products.map(item => senderFor(item, "release")), "duplicate newsletter sender");
  check(Array.isArray(p.categories), "categories");
  for (const category of p.categories) {
    fields(category, ["id","name"], ["product","kind","link"]);
    check(id(category.id) && name(category.name), "category");
    check(category.kind === undefined || category.kind === "rfc", "category kind");
    if (category.link !== undefined) https(category.link);
    if (category.product !== undefined)
      check(p.products.some(item => item.id === category.product), "unknown category product");
  }
  distinct(p.categories.map(item => item.id), "duplicate category");
  return p;
}

// Support existing two-product installations without changing the saved preferences.
export function normalize(input) {
  if (!Object.hasOwn(input, "primary")) return validate(input);
  const { primary, secondary, ...settings } = input;
  fields(settings, ["host","identityOrigin","identityQuery","rfcCount","identityId","signInPath","statsUrl","analyticsPath"]);
  const { board: firstBoard, ...first } = primary;
  const { board: secondBoard, ...second } = secondary;
  return validate({ ...settings, products:[first,second], authProviders:["community"], categories:[
    { id:"rfc", name:"Specifications & RFCs", kind:"rfc" },
    { id:"ideas", name:"Ideas" }, { id:"support", name:"Questions & support" },
    { id:"showcase", name:"Showcase" }, { id:"developers", name:"Developers" },
    { id:secondBoard, name:second.name, product:second.id, link:"https://" + second.domain + "/" },
    { id:firstBoard, name:first.name, product:first.id },
  ] });
}

export function logoModule(products) {
  const imports = products.map(({id}, i) => 'import logo' + i + ' from "./' + id + '.png?inline";');
  const entries = products.map(({id}, i) => JSON.stringify(id) + ": logo" + i);
  return imports.join("\n") + "\n\nexport const logos: Record<string, string> = { " + entries.join(", ") + " };\n";
}

function image(path) {
  const file = lstatSync(path);
  check(file.isFile() && file.size < 512000, "PNG file");
  const data = readFileSync(path);
  check(data.subarray(0,8).toString("hex") === "89504e470d0a1a0a", "PNG header");
  return data;
}

export function configure(dir, root = ".") {
  const input = JSON.parse(readFileSync(join(dir,"profile.json"), "utf8"));
  const next = normalize(input);
  const outputs = new Map([
    ["apps/web/public/site.png", image(join(dir, "site.png"))],
    ["apps/web/src/assets/mail/catalog.ts", logoModule(next.products)],
    ["packages/db/src/community.ts", 'import type { CommunityProfile } from "./community-types";\n\nexport const profile: CommunityProfile = ' + JSON.stringify(next, null, 2) + ";\n"],
  ]);
  for (const [index, product] of next.products.entries()) {
    const basename = input.primary ? ["primary","secondary"][index] : product.id;
    outputs.set("apps/web/src/assets/mail/" + product.id + ".png", image(join(dir, basename + ".png")));
  }
  for (const file of ["0023_subscriptions.sql","0024_mail_delivery.sql"]) {
    const path = "packages/db/migrations/" + file;
    outputs.set(path, migration(readFileSync(join(root,path),"utf8"), example.products, next.products));
  }
  for (const [file, data] of outputs) writeFileSync(join(root,file), data);
  return next;
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (dir === "--categories") process.stdout.write(categorySeed(validate(example).categories));
  else {
    if (!dir || process.env.OPENHEARD_BUILD_COPY !== "1") throw Error("Use a disposable build checkout");
    configure(dir);
  }
}
