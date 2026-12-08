/**
 * Minimal OAuth 2.1 authorization server for the HTTP gateway, so apps that only do OAuth for custom
 * MCP connectors (claude.ai, ChatGPT, Le Chat…) can connect without a token in the URL:
 *
 *   - protected-resource and authorization-server metadata (RFC 9728 / RFC 8414)
 *   - dynamic client registration (RFC 7591), public clients only
 *   - authorization code + PKCE S256, refresh tokens with rotation
 *
 * The consent page asks for MCP_GATEWAY_TOKEN — whoever knows it can approve a connector, exactly like
 * the bearer/secret-path modes. Access tokens live 1 hour; refresh tokens 30 days.
 *
 * Stateless: client IDs, codes and tokens are HMAC-signed with a key derived from MCP_GATEWAY_TOKEN, so
 * they survive restarts and work on serverless hosts that scale to zero (Cloud Run, Render…). Changing the
 * gateway token, or --revoke-oauth, invalidates them all.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { optionalEnv, saveEnv } from "./env.js";

type ClientReg = { client_id: string; client_name?: string; redirect_uris: string[]; created: number };
type Sealed = { t: string; exp?: number; [k: string]: unknown };

const ACCESS_TTL = 3600;
const REFRESH_TTL = 30 * 86400;
const CODE_TTL = 300;

const now = () => Math.floor(Date.now() / 1000);
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const key = () => createHash("sha256").update(`analyticsdev-oauth:${optionalEnv("MCP_GATEWAY_TOKEN")}:${optionalEnv("MCP_OAUTH_EPOCH", "0")}`).digest();

/** prefix_<payload>.<signature> */
function seal(prefix: string, data: Sealed): string {
  const p = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${prefix}_${p}.${createHmac("sha256", key()).update(p).digest("base64url")}`;
}
function unseal<T extends Sealed>(prefix: string, value: string | undefined, type: string): T | undefined {
  if (!value?.startsWith(`${prefix}_`)) return undefined;
  const [p, sig] = value.slice(prefix.length + 1).split(".");
  if (!p || !sig) return undefined;
  const want = createHmac("sha256", key()).update(p).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  try {
    const d = JSON.parse(Buffer.from(p, "base64url").toString()) as T;
    if (d.t !== type || (d.exp !== undefined && d.exp < now())) return undefined;
    return d;
  } catch {
    return undefined;
  }
}
/** Single use for codes and rotated refresh tokens within one running instance. */
const used = new Map<string, number>();
function useOnce(token: string, exp: number) {
  for (const [k, e] of used) if (e < now()) used.delete(k);
  const h = hash(token);
  if (used.has(h)) return false;
  used.set(h, exp);
  return true;
}
const clientOf = (id: string | undefined): ClientReg | undefined => {
  const c = unseal<Sealed & { r: string[]; n?: string; iat: number }>("mcpc", id, "c");
  return c ? { client_id: id!, client_name: c.n, redirect_uris: c.r, created: c.iat } : undefined;
};

/** Public base URL: MCP_GATEWAY_PUBLIC_URL, else the tunnel's forwarded host/proto, else the Host header. */
export function baseUrl(req: IncomingMessage): string {
  const fixed = optionalEnv("MCP_GATEWAY_PUBLIC_URL").replace(/\/+$/, "");
  if (fixed) return fixed;
  const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost").split(",")[0].trim();
  return `${proto}://${host}`;
}

/** True if the bearer is a live OAuth access token issued by this gateway. */
export function validAccessToken(bearer?: string): boolean {
  return !!unseal("mcpat", bearer, "a");
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  void res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", ...headers }).end(JSON.stringify(body));
const oauthError = (res: ServerResponse, error: string, description: string, status = 400) => json(res, status, { error, error_description: description });

async function body(req: IncomingMessage): Promise<Record<string, string>> {
  let raw = "";
  for await (const c of req) {
    raw += c;
    if (raw.length > 100_000) throw new Error("Body too large");
  }
  if (String(req.headers["content-type"] ?? "").includes("application/json")) return raw ? JSON.parse(raw) : {};
  return Object.fromEntries(new URLSearchParams(raw));
}

const allowedRedirect = (u: string) => {
  try {
    const url = new URL(u);
    return url.protocol === "https:" || ((url.protocol === "http:") && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  } catch {
    return false;
  }
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function consentPage(params: URLSearchParams, client: ClientReg, error?: string) {
  const hidden = [...params.entries()].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  const host = (() => {
    try {
      return new URL(params.get("redirect_uri") ?? "").host;
    } catch {
      return "?";
    }
  })();
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Approve MCP connector</title>
<style>body{font:16px system-ui,sans-serif;max-width:440px;margin:60px auto;padding:0 16px;color:#222}input[type=password]{width:100%;padding:10px;font-size:16px;box-sizing:border-box}button{margin-top:12px;padding:10px 18px;font-size:16px;cursor:pointer}.err{color:#b00020}.muted{color:#666;font-size:14px}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}.muted{color:#aaa}}</style></head>
<body><h2>Approve connector</h2><p><b>${esc(client.client_name ?? "An app")}</b> wants to use the tools on this Analytics Dev MCP gateway.</p>
<p class="muted">It will return to <b>${esc(host)}</b>. Only approve if you started this connection yourself.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/authorize">${hidden}<label>Gateway token (MCP_GATEWAY_TOKEN from your .env)<br><input type="password" name="gateway_token" autocomplete="current-password" autofocus required></label><br><button type="submit">Approve</button></form></body></html>`;
}

/**
 * Handles OAuth endpoints. Returns true if the request was an OAuth request (and was answered).
 * `sameToken` checks the gateway's MCP_GATEWAY_TOKEN; `resources` lists the MCP paths served.
 */
export async function handleOAuth(req: IncomingMessage, res: ServerResponse, sameToken: (t?: string) => boolean): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://gateway");
  const p = url.pathname;
  const base = baseUrl(req);

  if (req.method === "OPTIONS" && (p.startsWith("/.well-known/") || ["/register", "/token"].includes(p))) {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version" }).end();
    return true;
  }
  if (p.startsWith("/.well-known/oauth-protected-resource")) {
    const resource = base + (p.slice("/.well-known/oauth-protected-resource".length) || "");
    json(res, 200, { resource, authorization_servers: [base], bearer_methods_supported: ["header"], scopes_supported: ["mcp"] });
    return true;
  }
  if (p.startsWith("/.well-known/oauth-authorization-server") || p.startsWith("/.well-known/openid-configuration")) {
    json(res, 200, {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["mcp"],
    });
    return true;
  }
  if (p === "/register" && req.method === "POST") {
    const b = (await body(req)) as unknown as { redirect_uris?: string[]; client_name?: string };
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
    if (!uris.length || !uris.every(allowedRedirect)) return oauthError(res, "invalid_redirect_uri", "redirect_uris must be https (or http on localhost)"), true;
    if (uris.length > 10) return oauthError(res, "invalid_client_metadata", "too many redirect_uris"), true;
    const name = b.client_name?.slice(0, 100);
    const reg: ClientReg = { client_id: seal("mcpc", { t: "c", r: uris, n: name, iat: now() }), client_name: name, redirect_uris: uris, created: now() };
    json(res, 201, { ...reg, client_id_issued_at: reg.created, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] });
    return true;
  }
  if (p === "/authorize") {
    const params = req.method === "POST" ? new URLSearchParams(await body(req)) : url.searchParams;
    const client = clientOf(params.get("client_id") ?? undefined);
    const redirect = params.get("redirect_uri") ?? "";
    if (!client || !client.redirect_uris.includes(redirect)) {
      res.writeHead(400, { "Content-Type": "text/plain" }).end("Unknown client or redirect_uri — remove and re-add the connector.");
      return true;
    }
    const back = (q: Record<string, string>) => {
      const u = new URL(redirect);
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
      if (params.get("state")) u.searchParams.set("state", params.get("state")!);
      res.writeHead(302, { Location: u.toString() }).end();
    };
    if (params.get("response_type") !== "code") return back({ error: "unsupported_response_type" }), true;
    if (params.get("code_challenge_method") !== "S256" || !params.get("code_challenge")) return back({ error: "invalid_request", error_description: "PKCE S256 required" }), true;
    if (req.method !== "POST") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" }).end(consentPage(params, client));
      return true;
    }
    const entered = params.get("gateway_token") ?? "";
    params.delete("gateway_token");
    if (!sameToken(entered)) {
      await new Promise((r) => setTimeout(r, 1000));
      res.writeHead(401, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" }).end(consentPage(params, client, "Wrong token."));
      return true;
    }
    const code = seal("mcpcode", { t: "code", c: hash(client.client_id), r: redirect, ch: params.get("code_challenge")!, res: params.get("resource") ?? undefined, exp: now() + CODE_TTL, j: randomBytes(8).toString("hex") });
    console.error(`${new Date().toISOString()} OAuth: approved ${client.client_name ?? "a connector"}`);
    back({ code });
    return true;
  }
  if (p === "/token" && req.method === "POST") {
    const b = await body(req);
    const issue = (clientHash: string, resource?: string) => {
      const at = seal("mcpat", { t: "a", c: clientHash, res: resource, exp: now() + ACCESS_TTL, j: randomBytes(8).toString("hex") });
      const rt = seal("mcprt", { t: "r", c: clientHash, res: resource, exp: now() + REFRESH_TTL, j: randomBytes(8).toString("hex") });
      json(res, 200, { access_token: at, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: rt, scope: "mcp" });
    };
    if (b.grant_type === "authorization_code") {
      const c = unseal<Sealed & { c: string; r: string; ch: string; res?: string; exp: number }>("mcpcode", b.code, "code");
      const fresh = !!c && useOnce(b.code, c.exp);
      if (!c || !fresh || c.c !== hash(b.client_id ?? "") || c.r !== b.redirect_uri) return oauthError(res, "invalid_grant", "code is invalid or expired"), true;
      const expected = createHash("sha256").update(b.code_verifier ?? "").digest("base64url");
      if (expected.length !== c.ch.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(c.ch))) return oauthError(res, "invalid_grant", "PKCE verification failed"), true;
      issue(c.c, c.res);
      return true;
    }
    if (b.grant_type === "refresh_token") {
      const g = unseal<Sealed & { c: string; res?: string; exp: number }>("mcprt", b.refresh_token, "r");
      if (!g || (b.client_id && g.c !== hash(b.client_id)) || !useOnce(b.refresh_token, g.exp)) return oauthError(res, "invalid_grant", "refresh token is invalid or expired"), true;
      issue(g.c, g.res);
      return true;
    }
    oauthError(res, "unsupported_grant_type", "use authorization_code or refresh_token");
    return true;
  }
  return false;
}

/** Invalidate every OAuth client and token (npm run serve -- --revoke-oauth): rotates the signing key. */
export function revokeAll() {
  saveEnv("MCP_OAUTH_EPOCH", String(Date.now()));
  used.clear();
}
