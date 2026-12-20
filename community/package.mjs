import { senderFor } from "../packages/db/src/community-mail.ts";
import { validate } from "./profile.mjs";
import { profile } from "../packages/db/src/community.ts";
// Run from the repository root after bun run build. Keep deploy secrets outside the build.
import { lstatSync, readFileSync, cpSync, mkdirSync, rmSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { CLOUDFLARE_ACCOUNT_ID: accountId, OPENHEARD_DB_ID: id, OPENHEARD_KV_ID: kv } = process.env;
if (!accountId || !id || !kv) throw Error('Missing resource identifiers');
const resource = key => {
  const name = process.env['OPENHEARD_' + key];
  if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) throw Error('Missing or invalid ' + key);
  return name;
};
const worker = resource('WORKER');
const bucket = resource('BUCKET');
validate(profile);
const authBindings = {};
if (profile.authProviders.includes("community")) {
  authBindings.COMMUNITY_IDENTITY = {type:"worker", worker:resource("IDENTITY")};
  if (process.env.OPENHEARD_MOBILE_CLIENTS && process.env.OPENHEARD_MOBILE_IDENTITY) {
    authBindings.MOBILE_IDENTITY = {type:"worker", worker:resource("MOBILE_IDENTITY")};
  }
}
if (profile.authProviders.some(key => key === "password" || key === "magic-link")) {
  const address = senderFor(profile.products[0], "confirmation");
  authBindings.EMAIL = { type:"send-email", allowedSenderAddresses:[address] };
  authBindings.EMAIL_FROM = {type:"text", value:address};
  authBindings.EMAIL_FROM_NAME = {type:"text", value:profile.products[0].name};
}
const senders = stream => [...new Set(profile.products.map(p => senderFor(p,stream)))];
const queue = resource('QUEUE');
const userLimit = resource('USER_LIMIT');
const ipLimit = resource('IP_LIMIT');
const root = '.cloudflare/output/v1';
const dir = root + '/workers/default';
rmSync(root,{recursive:true,force:true});
mkdirSync(dir+'/bundle',{recursive:true});
cpSync('apps/web/dist/client',dir+'/assets',{recursive:true});
const esbuild = readdirSync('node_modules/.bun').find(file=>file==='esbuild@0.28.2');
if (!esbuild) throw Error('Install the pinned Bun lockfile first');
// Vite emits createRequire('react') for use-sync-external-store. Expose that
// dependency to the final bundler instead of asking workerd to load node_modules.
const server = 'apps/web/dist/server/server.js';
const source = readFileSync(server, 'utf8');
const buildID = createHash('sha256').update(source).digest('hex').slice(0,16);
if (source.includes('__require("react")')) {
  writeFileSync(server, 'import bundledReact from "react";\n' + source.replaceAll('__require("react")','bundledReact'));
}
try {
execFileSync('node_modules/.bun/'+esbuild+'/node_modules/esbuild/bin/esbuild',[
  'community/entry.mjs','--define:process.env.COMMUNITY_BUILD_ID='+JSON.stringify(buildID),'--bundle','--platform=node','--conditions=workerd,worker,browser',
  '--format=esm','--loader:.png=dataurl','--external:cloudflare:*','--minify','--define:process.env.NODE_ENV="production"',
  '--outfile='+dir+'/bundle/index.js',
],{stdio:'inherit'});
} finally { writeFileSync(server,source); }
// The source archive includes the upstream tree and this deployment's changes, never local data.
const tmp = mkdtempSync(join(tmpdir(),'openheard-src-'));
try {
  const files = execFileSync('git',['ls-files','-z']).toString().split('\0').filter(Boolean);
  const logoDir = "apps/web/src/assets/mail/";
  const sourceFiles = files.filter(path => !path.startsWith(logoDir) || !path.endsWith(".png"));
  for (const product of profile.products) sourceFiles.push(logoDir + product.id + ".png");
  for(const file of sourceFiles) {
    if (/(^|\/)(\.env($|\.(?!example))|\.local\/|local\.db|\.dev.vars|\.cloudflare\/)/.test(file)) throw Error('Private file in source list');
    if (!lstatSync(file).isFile()) throw Error('Unexpected non-file in source list');
    cpSync(file,join(tmp,file));
  }
  execFileSync('tar',['-czf',dir+'/assets/openheard-source.tar.gz','-C',tmp,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
} finally { rmSync(tmp,{recursive:true,force:true}); }
const text=value=>({type:'text',value});
const rate=namespace=>({type:'rate-limit',namespace,simple:{limit:10,period:60}});
const origin='https://' + profile.host;
const config={
  name:worker,compatibilityDate:'2026-12-15',compatibilityFlags:['nodejs_compat'],
  workersDev:false,previewUrls:false,domains:[profile.host],
  triggers:[{type:'scheduled',schedule:'*/15 * * * *'},{type:'queue',name:queue,maxBatchSize:20,maxBatchTimeout:10,maxRetries:3}],
  assets:{htmlHandling:'none',notFoundHandling:'none'},
  env:{
    DB:{type:'d1',id},CACHE:{type:'kv',id:kv},UPLOADS:{type:'r2',name:bucket,jurisdiction:'eu'},
    UPLOAD_USER_LIMIT:rate(userLimit),UPLOAD_IP_LIMIT:rate(ipLimit),
    UPDATES_EMAIL:{type:'send-email',allowedSenderAddresses:senders('confirmation')},
    NEWS_EMAIL:{type:'send-email',allowedSenderAddresses:senders('release')},
    ...authBindings,MAIL_EVENT_QUEUE:text(queue),
    ...(process.env.OPENHEARD_MEMBER_COUNTS === 'enabled' ? { PUBLIC_MEMBER_COUNTS:text('enabled') } : {}),
    ...(process.env.OPENHEARD_MOBILE_CLIENTS ? { MOBILE_CLIENTS: text(process.env.OPENHEARD_MOBILE_CLIENTS) } : {}),
    BETTER_AUTH_URL:text(origin),ROOT_DOMAIN:text(''),OG_IMAGE_URL:text(profile.identityOrigin+'/social.png'),
    LEGAL_PRIVACY_URL:text(profile.identityOrigin+'/privacy/'),LEGAL_TERMS_URL:text(profile.identityOrigin+'/governance/'),
    SOURCE_URL:text(origin+'/openheard-source.tar.gz'),
  },
  manifest:{type:'complete',mainModule:'index.js',modules:{'index.js':{type:'esm'}}},
};
writeFileSync(root+'/config.json',JSON.stringify({settings:{accountId},buildContext:{isPreview:false,mode:'production'}}));
writeFileSync(dir+'/worker.config.json',JSON.stringify(config));
