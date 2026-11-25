import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { MINIAPP_PATHS } from "@backchannel/shared";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context } from "hono";

export const MINIAPP_BUILD_COMMAND = "pnpm --filter @backchannel/miniapp build";

const INDEX_FILE = "index.html";
const ASSETS_PREFIX = "assets/";
const NO_CACHE = "no-cache";
const IMMUTABLE = "public, max-age=31536000, immutable";

export type StaticTarget =
  | { kind: "api" }
  | { kind: "rejected" }
  | { kind: "index" }
  | { kind: "asset"; relativePath: string }
  | { kind: "file_or_index"; relativePath: string };

function decodeSegments(rest: string): string[] | null {
  try {
    return decodeURIComponent(rest).split(/[/\\]/);
  } catch {
    return null;
  }
}

// Hono decodes the path with decodeURI, which leaves %2F and %5C encoded, so decode fully here
// before looking for dot segments.
export function staticTarget(path: string): StaticTarget {
  if (path === MINIAPP_PATHS.api || path.startsWith(`${MINIAPP_PATHS.api}/`))
    return { kind: "api" };
  const segments = decodeSegments(path.slice(MINIAPP_PATHS.app.length));
  if (
    segments === null ||
    segments.some((segment) => segment === "." || segment === ".." || segment.includes("\0"))
  ) {
    return { kind: "rejected" };
  }
  const relativePath = segments.filter((segment) => segment !== "").join("/");
  if (relativePath === "") return { kind: "index" };
  if (relativePath.startsWith(ASSETS_PREFIX)) return { kind: "asset", relativePath };
  return { kind: "file_or_index", relativePath };
}

export function miniappBuilt(dist: string): boolean {
  return existsSync(join(dist, INDEX_FILE));
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function miniappStaticHandler(dist: string) {
  const serve = async (c: Context, relativePath: string, cacheControl: string) => {
    c.header("Cache-Control", cacheControl);
    const response = await serveStatic({ root: dist, path: relativePath })(c, async () => {});
    return response ?? c.json({ ok: false, error: "not_found" }, 404);
  };

  return async (c: Context) => {
    const target = staticTarget(c.req.path);
    if (target.kind === "api" || target.kind === "rejected") return c.notFound();
    if (!miniappBuilt(dist)) return c.json({ ok: false, error: "miniapp_not_built" }, 503);
    switch (target.kind) {
      case "index":
        return serve(c, INDEX_FILE, NO_CACHE);
      case "asset":
        return isFile(join(dist, target.relativePath))
          ? serve(c, target.relativePath, IMMUTABLE)
          : c.notFound();
      case "file_or_index":
        return isFile(join(dist, target.relativePath))
          ? serve(c, target.relativePath, NO_CACHE)
          : serve(c, INDEX_FILE, NO_CACHE);
    }
  };
}
