// Cloudflare Workers entry point. Keep Cloudflare-specific code in this file only.
import { handleRequest } from "./app.ts";
import { D1Db, type D1DatabaseLike } from "./database/d1.ts";
import { runScheduledReports } from "./scheduled.ts";
import type { RawEnv } from "./shared/types.ts";

interface Env extends RawEnv {
  DB: D1DatabaseLike; // D1 binding from wrangler.jsonc
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    return handleRequest(request, { env, db: new D1Db(env.DB), waitUntil: (p) => ctx.waitUntil(p) });
  },

  // Cron triggers (wrangler.jsonc): the nightly reports.
  scheduled(controller: { scheduledTime: number }, env: Env, ctx: ExecutionContextLike): void {
    ctx.waitUntil(runScheduledReports({ env, db: new D1Db(env.DB) }, new Date(controller.scheduledTime)));
  },
};
