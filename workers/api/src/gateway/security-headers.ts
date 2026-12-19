import type { MiddlewareHandler } from "hono";
import type { Env } from "../env.ts";

/** Standard browser security headers applied to every API Worker response. */
export const securityHeaders: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
};
