import { profile } from "../packages/db/src/community.ts";
// Fixed dimensions only. No account data, content, identifiers or private workflow counts.
export const counts = `
 SELECT p.board_id AS board, s.kind, COUNT(*) AS posts,
        SUM(p.vote_count) AS votes,
        SUM((SELECT COUNT(*) FROM downvote d WHERE d.post_id=p.id)) AS downvotes,
        SUM((SELECT COUNT(*) FROM comment c WHERE c.post_id=p.id AND c.internal=0)) AS comments
 FROM post p JOIN workspace w ON w.id=p.workspace_id
 JOIN status s ON s.workspace_id=p.workspace_id AND s.key=p.status
 JOIN board b ON b.workspace_id=p.workspace_id AND b.id=p.board_id
 WHERE p.workspace_id='default' AND p.merged_into_id IS NULL
 AND (w.require_approval=0 OR s.kind<>'review')
 GROUP BY p.board_id, s.kind`;
export const releases = "SELECT COUNT(*) AS total FROM changelog_entry WHERE workspace_id='default' AND published_at<=unixepoch()*1000";

export function summary(groups, changelog, now = new Date()) {
  const boards = { rfc:0, ideas:0, support:0, showcase:0, developers:0, [profile.secondary.board]:0, [profile.primary.board]:0 };
  const statuses = { open:0, review:0, planned:0, progress:0, done:0, closed:0 };
  const totals = () => ({ posts:0, comments:0, votes:0, downvotes:0 });
  const result = { asOf:now.toISOString(), ...totals(), boards, statuses, rfc:totals(), changelog };
  for (const row of groups) {
    if (!Object.hasOwn(boards, row.board) || !Object.hasOwn(statuses, row.kind)) continue;
    boards[row.board] += row.posts;
    statuses[row.kind] += row.posts;
    for (const key of ['posts','comments','votes','downvotes']) {
      result[key] += row[key];
      if (row.board === 'rfc') result.rfc[key] += row[key];
    }
  }
  return result;
}

export async function analytics(request, db, ctx) {
  if (request.method !== 'GET') return new Response(null, {status:405,headers:{Allow:'GET'}});
  const key = new Request('https://' + profile.host + profile.analyticsPath);
  const cached = await caches.default.match(key);
  if (cached) return cached;
  const [data, news] = await db.batch([db.prepare(counts), db.prepare(releases)]);
  const response = Response.json(summary(data.results, news.results[0].total), {
    headers:{'Cache-Control':'public, max-age=60','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'},
  });
  ctx.waitUntil(caches.default.put(key, response.clone()));
  return response;
}
