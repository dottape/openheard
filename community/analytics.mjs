import { profile } from "../packages/db/src/community.ts";
// Fixed dimensions only. No account data, content, identifiers or private workflow counts.
export const counts = `
 SELECT p.board_id AS board, s.kind, COUNT(*) AS posts,
        SUM(p.vote_count) AS votes,
        SUM((SELECT COUNT(*) FROM downvote d WHERE d.post_id=p.id)) AS downvotes,
        SUM((SELECT COUNT(*) FROM comment c WHERE c.post_id=p.id AND c.internal=0)) AS comments,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM comment c WHERE c.post_id=p.id AND c.internal=0) THEN 1 ELSE 0 END) AS answered
 FROM post p JOIN workspace w ON w.id=p.workspace_id
 JOIN status s ON s.workspace_id=p.workspace_id AND s.key=p.status
 JOIN board b ON b.workspace_id=p.workspace_id AND b.id=p.board_id
 WHERE p.workspace_id='default' AND p.merged_into_id IS NULL
 AND (w.require_approval=0 OR s.kind<>'review')
 GROUP BY p.board_id, s.kind`;
export const releases = "SELECT COUNT(*) AS total FROM changelog_entry WHERE workspace_id='default' AND published_at<=unixepoch()*1000";

export function summary(groups, changelog, now = new Date(), categories = profile.categories) {
  const boards = Object.fromEntries(categories.map(({ id }) => [id, 0]));
  const rfcBoards = new Set(categories.filter(({ kind }) => kind === 'rfc').map(({ id }) => id));
  const statuses = { open:0, review:0, planned:0, progress:0, done:0, closed:0 };
  const totals = () => ({ posts:0, comments:0, votes:0, downvotes:0 });
  const result = { asOf:now.toISOString(), ...totals(), boards, statuses, rfc:totals(), changelog };
  let answered = 0;
  for (const row of groups) {
    if (!Object.hasOwn(boards, row.board) || !Object.hasOwn(statuses, row.kind)) continue;
    boards[row.board] += row.posts;
    answered += row.answered;
    statuses[row.kind] += row.posts;
    for (const key of ['posts','comments','votes','downvotes']) {
      result[key] += row[key];
      if (rfcBoards.has(row.board)) result.rfc[key] += row[key];
    }
  }
  if (answered>=10 && result.posts-answered>=10) result.withReplies = answered;
  return result;
}

export async function analytics(request, db, ctx, memberCache) {
  if (request.method !== 'GET') return new Response(null, {status:405,headers:{Allow:'GET'}});
  const url = new URL(profile.analyticsPath, 'https://' + profile.host);
  // A changed category allowlist must not reuse a previous aggregation.
  url.searchParams.set('boards', JSON.stringify(profile.categories.map(({id, kind}) => [id, kind])));
  if (memberCache) url.searchParams.set('membership', dailyKey(Date.now()));
  const key = new Request(url);
  const cached = await caches.default.match(key);
  if (cached) return cached;
  const [data, news] = await db.batch([db.prepare(counts), db.prepare(releases)]);
  const report = summary(data.results, news.results[0].total);
  const membership = await publicMembers(memberCache, Date.now()).catch(()=>undefined);
  if (membership) report.membership = membership;
  const response = Response.json(report, {
    headers:{'Cache-Control':'public, max-age=60','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'},
  });
  ctx.waitUntil(caches.default.put(key, response.clone()));
  return response;
}

// Current workspace membership is a stock. Include administrators once using
// the workspace/user primary key. Never send the exact count or any member row.
export const memberCount = `SELECT CASE WHEN COUNT(*) >= 10 THEN COUNT(*) / 10 * 10 END AS minimum
  FROM membership WHERE workspace_id='default'`;
const day = 86400000;
const dailyKey = stamp => 'public-members-v1:' + Math.floor(stamp / day);

export async function collectMembers(env, now) {
  if (env.PUBLIC_MEMBER_COUNTS !== 'enabled' || !env.CACHE) return;
  const key = dailyKey(now);
  if (await env.CACHE.get(key)) return;
  const {minimum} = await env.DB.prepare(memberCount).first();
  if (minimum!==null && (!Number.isSafeInteger(minimum) || minimum<10 || minimum%10)) return;
  await env.CACHE.put(key, JSON.stringify({checkedAt:now,minimum}), {expirationTtl:172800});
}

export async function publicMembers(cache, now) {
  if (!cache) return;
  const reading = await cache.get(dailyKey(now),'json');
  if (!reading) return;
  const {checkedAt,minimum} = reading;
  if (!Number.isSafeInteger(checkedAt) || checkedAt>now || dailyKey(checkedAt)!==dailyKey(now)) return;
  if (minimum===null) return {checkedAt};
  if (Number.isSafeInteger(minimum) && minimum>=10 && minimum%10===0) return {checkedAt,minimum};
}
