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

export function summary(groups, changelog, now = new Date(), categories = profile.categories) {
  const boards = Object.fromEntries(categories.map(({ id }) => [id, 0]));
  const rfcBoards = new Set(categories.filter(({ kind }) => kind === 'rfc').map(({ id }) => id));
  const statuses = { open:0, review:0, planned:0, progress:0, done:0, closed:0 };
  const totals = () => ({ posts:0, comments:0, votes:0, downvotes:0 });
  const result = { asOf:now.toISOString(), ...totals(), boards, statuses, rfc:totals(), changelog };
  for (const row of groups) {
    if (!Object.hasOwn(boards, row.board) || !Object.hasOwn(statuses, row.kind)) continue;
    boards[row.board] += row.posts;
    statuses[row.kind] += row.posts;
    for (const key of ['posts','comments','votes','downvotes']) {
      result[key] += row[key];
      if (rfcBoards.has(row.board)) result.rfc[key] += row[key];
    }
  }
  return result;
}

export async function analytics(request, db, ctx) {
  if (request.method !== 'GET') return new Response(null, {status:405,headers:{Allow:'GET'}});
  const url = new URL(profile.analyticsPath, 'https://' + profile.host);
  // A changed category allowlist must not reuse a previous aggregation.
  url.searchParams.set('boards', JSON.stringify(profile.categories.map(({id, kind}) => [id, kind])));
  const key = new Request(url);
  const cached = await caches.default.match(key);
  if (cached) return cached;
  const [data, news] = await db.batch([db.prepare(counts), db.prepare(releases)]);
  const response = Response.json(summary(data.results, news.results[0].total), {
    headers:{'Cache-Control':'public, max-age=60','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'},
  });
  ctx.waitUntil(caches.default.put(key, response.clone()));
  return response;
}
