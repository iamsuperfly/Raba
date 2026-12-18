// Raba fixed public API address.
//
// The site calls this one Supabase address forever. The Raba
// service itself runs behind a tunnel whose address can rotate.
// The supervisor writes the current backend address into the
// service-only raba_backend table, and this function forwards
// each request there. Address rotation needs no site rebuild
// and no repository push.
//
// CORS preflight is answered here, so browser warning pages on
// tunnel hosts never see a preflight. The tunnel skip headers
// are forwarded on the real request.

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, x-employer-address, tunnl-skip-browser-warning, x-pinggy-no-screen, authorization, apikey",
  "access-control-max-age": "86400",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

let cachedBackend = "";
let cachedAt = 0;

async function backendUrl(): Promise<string> {
  const now = Date.now();
  if (cachedBackend && now - cachedAt < 5000) return cachedBackend;
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/raba_backend?id=eq.current&select=url`,
    {
      headers: {
        apikey: SERVICE_KEY,
        authorization: `Bearer ${SERVICE_KEY}`,
      },
    },
  );
  if (!res.ok) throw new Error("backend lookup failed");
  const rows = (await res.json()) as { url: string }[];
  const url = rows[0]?.url ?? "";
  const host = new URL(url).hostname;
  const allowed =
    host.endsWith(".run.pinggy-free.link") ||
    host.endsWith(".free.pinggy.net") ||
    host.endsWith(".tunnl.gg");
  if (!url.startsWith("https://") || !allowed) {
    throw new Error("backend address not allowed");
  }
  cachedBackend = url.replace(/\/$/, "");
  cachedAt = now;
  return cachedBackend;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  try {
    const backend = await backendUrl();
    const incoming = new URL(req.url);
    // Strip /functions/v1/raba-api, keep the service path and query.
    const path =
      incoming.pathname.replace(/^\/(functions\/v1\/)?raba-api/, "") || "/";
    const target = `${backend}${path}${incoming.search}`;
    const headers: Record<string, string> = {
      "tunnl-skip-browser-warning": "1",
      "x-pinggy-no-screen": "1",
    };
    const contentType = req.headers.get("content-type");
    if (contentType) headers["content-type"] = contentType;
    const employer = req.headers.get("x-employer-address");
    if (employer) headers["x-employer-address"] = employer;
    const body =
      req.method === "GET" || req.method === "HEAD"
        ? undefined
        : await req.text();
    // Current backend first, fixed tunnel second. Edge requests
    // carry the skip header, so the tunnel warning page does
    // not block them. One dead road never takes the site down.
    const targets = [
      target,
      `https://sunny-elm-18c53061.tunnl.gg${path}${incoming.search}`,
    ];
    let upstream: Response | null = null;
    for (const t of targets) {
      try {
        const res = await fetch(t, {
          method: req.method,
          headers,
          body: body === "" ? undefined : body,
          redirect: "manual",
          signal: AbortSignal.timeout(140_000),
        });
        const peek = await res.clone().text().catch(() => "");
        const tunnelDown =
          [404, 502, 503].includes(res.status) &&
          !peek.includes('"error"');
        if (tunnelDown && t !== targets[targets.length - 1]) continue;
        upstream = res;
        break;
      } catch {
        if (t === targets[targets.length - 1]) throw new Error("backend down");
      }
    }
    if (!upstream) throw new Error("backend down");
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        ...CORS,
        "content-type":
          upstream.headers.get("content-type") ?? "application/json",
      },
    });
  } catch (_e) {
    return new Response(
      JSON.stringify({ error: "Raba service is getting ready. Try again in a minute." }),
      { status: 503, headers: { ...CORS, "content-type": "application/json" } },
    );
  }
});
