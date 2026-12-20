import { profile } from "../packages/db/src/community.ts";
import { collectDelivery, dispatchReleases } from "../apps/web/src/lib/mail-delivery.ts";
import app from '../apps/web/dist/server/server.js';
import { analytics, collectMembers } from './analytics.mjs';

export default {
  async scheduled(controller, env, ctx) {
    controller.noRetry();
    if (env.PUBLIC_MEMBER_COUNTS === 'enabled') {
      ctx.waitUntil(collectMembers(env, controller.scheduledTime));
    }
    if (env.MOBILE_CLIENTS) {
      ctx.waitUntil(env.DB.batch([
        env.DB.prepare("DELETE FROM mobile_grant WHERE expires <= unixepoch() * 1000"),
        env.DB.prepare("DELETE FROM mobile_private_feedback WHERE created_at <= (unixepoch() - 90 * 86400) * 1000"),
      ]));
    }
    await dispatchReleases(env);
  },
  async queue(batch, env) {
    if (batch.queue !== env.MAIL_EVENT_QUEUE) throw Error("Unexpected queue");
    await collectDelivery(env.DB, batch.messages);
  },
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === profile.analyticsPath) return analytics(request, env.DB, ctx,
      env.PUBLIC_MEMBER_COUNTS === 'enabled' ? env.CACHE : undefined);
    if (pathname === '/new' || pathname === '/demo' || pathname === '/start' || pathname === '/landing') {
      return Response.redirect('https://' + profile.host + '/', 302);
    }
    return app.fetch(request, env, ctx);
  },
};
