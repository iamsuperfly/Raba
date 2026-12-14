// Serving the built web app from the service, so the hosted demo is
// one container and one origin: API routes answer first, everything
// else is a file from web/dist, and unknown paths fall back to
// index.html so app routes like /group/<id> load on refresh.
// No framework, same as the rest of the service.
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
};

// Resolve a request path inside the static root, or null when it
// tries to leave the root. Exported for tests.
export function staticFilePath(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const relative = normalize(decoded.replace(/^\/+/, ""));
  if (relative === ".") return join(resolve(root), "index.html");
  const full = resolve(join(root, relative));
  const base = resolve(root);
  if (full !== base && !full.startsWith(base + sep)) return null;
  return full;
}

async function sendFile(
  response: ServerResponse,
  filePath: string,
): Promise<boolean> {
  let data: Buffer;
  try {
    data = await readFile(filePath);
  } catch {
    return false;
  }
  const type = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const isIndex = filePath.endsWith("index.html");
  response.writeHead(200, {
    "content-type": type,
    // Hashed asset names can cache hard. The index must not, or a new
    // deploy keeps pointing at old assets.
    "cache-control": isIndex
      ? "no-cache"
      : "public, max-age=31536000, immutable",
  });
  response.end(data);
  return true;
}

// Returns true when the request was answered as a static file or the
// SPA fallback. API paths never reach here, the HTTP layer routes
// them first and only calls this for other GET paths.
export async function serveStatic(
  root: string,
  urlPath: string,
  response: ServerResponse,
): Promise<boolean> {
  const filePath = staticFilePath(root, urlPath);
  if (filePath && (await sendFile(response, filePath))) return true;
  // SPA fallback: an unknown path with no file extension is an app
  // route, so hand back index.html and let the app route it. A path
  // that looks like a missing file stays a plain 404 from the caller.
  if (!extname(urlPath)) {
    return sendFile(response, join(resolve(root), "index.html"));
  }
  return false;
}
