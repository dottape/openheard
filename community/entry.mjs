import { profile } from "../packages/db/src/community.ts";
import { collectDelivery, dispatchReleases } from "../apps/web/src/lib/mail-delivery.ts";
import app from '../apps/web/dist/server/server.js';
import { analytics } from './analytics.mjs';

export default {
  async scheduled(controller, env) { controller.noRetry(); await dispatchReleases(env); },
  async queue(batch, env) {
    if (batch.queue !== env.MAIL_EVENT_QUEUE) throw Error("Unexpected queue");
    await collectDelivery(env.DB, batch.messages);
  },
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === profile.analyticsPath) return analytics(request, env.DB, ctx);
    if (pathname === '/new' || pathname === '/demo' || pathname === '/start' || pathname === '/landing') {
      return Response.redirect('https://' + profile.host + '/', 302);
    }
    return app.fetch(request, env, ctx);
  },
};
