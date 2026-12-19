import { profile } from "../packages/db/src/community.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { counts, releases, summary } from './analytics.mjs';
test('only visible contributions enter Open Analytics', () => {
  const db = new DatabaseSync(':memory:');
  const migrations = new URL('../packages/db/migrations/', import.meta.url);
  for (const file of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, migrations),'utf8'));
  db.exec(`
    INSERT INTO workspace(id,require_approval) VALUES('default',1);
    INSERT INTO board(id,name) VALUES('rfc','RFCs'), ('ideas','Ideas'), ('player','Beacon'), ('tools','Atlas'), ('unknown','Unknown');
    INSERT INTO status(workspace_id,key,label,color,kind,position) VALUES('default','open','Open','red','open',0),('default','hidden','Review','red','review',1);
    INSERT INTO post(id,board_id,status,title,vote_count,merged_into_id) VALUES
      (1,'rfc','open','public',3,NULL),(2,'ideas','hidden','secret',5,NULL),
      (3,'ideas','open','merged',7,1),(4,'ideas','open','another',2,NULL),
      (5,'player','open','player',4,NULL),(6,'unknown','open','excluded',10,NULL),
      (7,'player','hidden','pending',9,NULL),(8,'player','open','merged',3,5),
      (9,'tools','open','roadmap',6,NULL),(10,'tools','hidden','pending',8,NULL);
    INSERT INTO user(id,name,email) VALUES('u1','Test','test@example.invalid');
    INSERT INTO downvote(post_id,user_id) VALUES(1,'u1'),(2,'u1'),(3,'u1'),(5,'u1'),(6,'u1'),(7,'u1'),(9,'u1');
    INSERT INTO comment(post_id,internal,body) VALUES (1,0,'public'),(1,1,'secret'),(2,0,'hidden'),(5,0,'visible'),(5,1,'internal'),(6,0,'excluded'),(9,0,'roadmap'),(9,1,'internal');
    INSERT INTO changelog_entry(title,published_at) VALUES ('published',1),('draft',NULL),('later',9999999999999);
  `);
  const categories = [{id:'rfc',kind:'rfc'}, {id:'ideas'}, {id:'tools'}, {id:'player'}, {id:'empty'}];
  const result = summary(db.prepare(counts).all(), db.prepare(releases).get().total, new Date(), categories);
  assert.deepEqual(result.rfc, {posts:1,comments:1,votes:3,downvotes:1});
  assert.deepEqual([result.posts,result.votes,result.comments,result.changelog,result.statuses.review],[4,15,3,1,0]);
  assert.equal(result.downvotes,3);
  assert.deepEqual(result.boards,{rfc:1,ideas:1,tools:1,player:1,empty:0});
  assert.equal(result.statuses.open,4);
  assert.equal(JSON.stringify(result).includes('secret'), false);
  db.close();
});

test('the active profile is the only source of analytics dimensions', () => {
  assert.deepEqual(Object.keys(summary([], 0).boards).sort(), profile.categories.map(c => c.id).sort());
});

test('renamed and absent RFC categories preserve the aggregate without exposing other boards', () => {
  const groups = ['proposals', 'rfc', 'hidden', 'constructor'].map(board => ({
    board, kind:'open', posts:1, comments:2, votes:3, downvotes:4,
  }));
  const renamed = summary(groups, 0, new Date(), [{id:'proposals',kind:'rfc'}, {id:'rfc'}]);
  assert.deepEqual(renamed.boards, {proposals:1, rfc:1});
  assert.equal(renamed.posts, 2);
  assert.deepEqual(renamed.rfc, {posts:1, comments:2, votes:3, downvotes:4});
  const noRfc = summary(groups, 0, new Date(), [{id:'rfc'}]);
  assert.deepEqual(noRfc.boards, {rfc:1});
  assert.deepEqual(noRfc.rfc, {posts:0, comments:0, votes:0, downvotes:0});
  assert.equal(summary(groups, 0, new Date(), []).posts, 0);
});
