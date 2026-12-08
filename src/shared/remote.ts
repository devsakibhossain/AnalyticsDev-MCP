#!/usr/bin/env node
/**
 * Remote MCP in one command — makes the servers reachable over HTTPS for claude.ai, ChatGPT, Cursor,
 * Antigravity, opencode, Codex, Gemini CLI, VS Code and any other MCP client:
 *
 *   analyticsdev-mcp remote                      start: tunnel + gateway (OAuth on) + live test + connect guide
 *   analyticsdev-mcp remote start ga4,gtm        only some servers (default: every configured server)
 *   analyticsdev-mcp remote start --read-only    write tools disabled for remote clients
 *   analyticsdev-mcp remote tunnel mcp.example.com      permanent URL with a Cloudflare named tunnel
 *   analyticsdev-mcp remote tunnel --ngrok you.ngrok-free.app   permanent URL with an ngrok static domain
 *   analyticsdev-mcp remote install | uninstall  keep it running in the background (macOS, starts at login)
 *   analyticsdev-mcp remote status | connect     is it up? / show the connect guide again
 *
 * Without a permanent tunnel a free Cloudflare quick tunnel is used (new URL on every start).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { configRoot, optionalEnv, saveEnv } from "./env.js";
import { ask } from "./prompt.js";
import { usable } from "./readiness.js";
import { BRAND, BUNDLES, pick, projectRoot, SERVERS, type ServerInfo } from "./servers.js";

const LABEL = "com.analyticsdev.mcp.remote";
const PLIST = resolve(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const CARD = resolve(configRoot, "remote-connect.md");
const LOG = resolve(configRoot, "remote.log");
const port = Number(optionalEnv("MCP_GATEWAY_PORT", "8787"));
const local = `http://127.0.0.1:${port}`;

const tty = process.stderr.isTTY;
const bold = (s: string) => (tty ? `\x1b[1m${s}\x1b[0m` : s);
const green = (s: string) => (tty ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s: string) => (tty ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s: string) => (tty ? `\x1b[2m${s}\x1b[0m` : s);
const say = (s = "") => console.error(s);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const has = (cmd: string) => spawnSync("which", [cmd], { stdio: "ignore" }).status === 0;

// ---- connect guide ----------------------------------------------------------------------------

/** Ready-to-paste setup for every AI app, for one URL. Exported for tests. */
export function connectGuide(base: string, token: string, servers: ServerInfo[], oauth = true): string {
  const url = `${base}/mcp`;
  const secretUrl = `${base}/${token}/mcp`;
  const auth = `Bearer ${token}`;
  const bundles = Object.entries(BUNDLES).filter(([, b]) => servers.some((s) => b.servers.includes(s.name)));
  const j = (o: unknown) => JSON.stringify(o, null, 2);
  const name = "analytics-dev";
  return `# ${BRAND} — remote MCP connect guide

Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} · ${servers.length} servers: ${servers.map((s) => s.name).join(", ")}

> **This file contains your gateway token — treat it like a password.** Anyone with the token can use
> these tools on your accounts. Rotate it: delete \`MCP_GATEWAY_TOKEN\` from .env and restart the remote.

## Your URLs

| What | URL |
|---|---|
| **All tools** (one connector) | \`${url}\` |
${bundles.map(([k, b]) => `| ${b.title} | \`${base}/${k}/mcp\` |`).join("\n")}
${servers.map((s) => `| ${s.title} only | \`${base}/${s.name}/mcp\` |`).join("\n")}

Tip: AI apps work best with fewer tools — use a group URL (e.g. \`/google/mcp\`) instead of *All tools* when you only need one area.

**Sign-in options** (every URL above):
${oauth ? `- **OAuth** — the app opens a consent page; paste your gateway token there once. Used by claude.ai, Claude Desktop, ChatGPT, Le Chat.\n` : ""}- **Header** — \`Authorization: ${auth}\`
- **Secret path** (apps with no auth options) — put the token in the path: \`${secretUrl}\` (or \`${base}/${token}/<group or server>/mcp\`)

Your token: \`${token}\`

---

## Claude (claude.ai web, mobile, Claude Desktop)
Settings → **Connectors** → **Add custom connector** → Name \`${BRAND}\`, URL \`${url}\` → **Add** → **Connect** → paste the gateway token on the consent page → **Approve**.
(Team/Enterprise: an owner adds it under Organization settings → Connectors.) Connectors added on the web also work on mobile and Claude Desktop.

## ChatGPT (web & desktop)
Settings → **Apps & Connectors** → Advanced → turn on **Developer mode** → **Create** → Name \`${BRAND}\`, MCP server URL \`${url}\`, Authentication **OAuth** → Create → sign in with the gateway token.
In a chat: **+** → Developer mode → enable ${BRAND}.

## Claude Code
\`\`\`bash
claude mcp add --scope user --transport http ${name} ${url} --header "Authorization: ${auth}"
\`\`\`

## Cursor — \`~/.cursor/mcp.json\`
\`\`\`json
${j({ mcpServers: { [name]: { url, headers: { Authorization: auth } } } })}
\`\`\`

## Google Antigravity — Agent panel → ⋯ → MCP Servers → Manage → View raw config (\`~/.gemini/antigravity/mcp_config.json\`)
\`\`\`json
${j({ mcpServers: { [name]: { serverUrl: url, headers: { Authorization: auth } } } })}
\`\`\`

## Windsurf — \`~/.codeium/windsurf/mcp_config.json\`
\`\`\`json
${j({ mcpServers: { [name]: { serverUrl: url, headers: { Authorization: auth } } } })}
\`\`\`

## opencode — \`~/.config/opencode/opencode.json\` (or \`opencode.json\` in a project)
\`\`\`json
${j({ $schema: "https://opencode.ai/config.json", mcp: { [name]: { type: "remote", url, headers: { Authorization: auth }, enabled: true } } })}
\`\`\`

## VS Code (GitHub Copilot) — Command Palette → *MCP: Open User Configuration*
\`\`\`json
${j({ servers: { [name]: { type: "http", url, headers: { Authorization: auth } } } })}
\`\`\`

## OpenAI Codex (CLI & IDE) — \`~/.codex/config.toml\`
\`\`\`toml
[mcp_servers.analytics_dev]
url = "${url}"
http_headers = { Authorization = "${auth}" }
\`\`\`

## Gemini CLI — \`~/.gemini/settings.json\`
\`\`\`json
${j({ mcpServers: { [name]: { httpUrl: url, headers: { Authorization: auth } } } })}
\`\`\`

## Cline · Roo Code · Kilo Code — MCP Servers → Configure (\`cline_mcp_settings.json\`)
\`\`\`json
${j({ mcpServers: { [name]: { type: "streamableHttp", url, headers: { Authorization: auth } } } })}
\`\`\`

## Mistral Le Chat
Intelligence → **Connectors** → Add connector → Custom MCP → URL \`${url}\` → OAuth (gateway token) or no auth with \`${secretUrl}\`.

## Any other MCP client (LM Studio, Open WebUI, n8n MCP Client, Copilot Studio, Zed, Continue, Goose, Kiro…)
Transport **Streamable HTTP**, URL \`${url}\`, header \`Authorization: ${auth}\`.
If it cannot send headers, use \`${secretUrl}\` with no auth.

---

Check: open \`${base}/health\` in a browser — it lists the servers being served (no secrets).
`;
}

// ---- tunnels ----------------------------------------------------------------------------------

type Tunnel = { url: string; proc?: ChildProcess };

async function ensureCloudflared(): Promise<boolean> {
  if (has("cloudflared")) return true;
  say(red("cloudflared is not installed") + " — it creates the free HTTPS tunnel.");
  if (process.platform === "darwin" && has("brew") && process.stdin.isTTY) {
    const a = (await ask("  Install it now with Homebrew (brew install cloudflared)? (Y/n): ")).toLowerCase();
    if (!a || a.startsWith("y")) return spawnSync("brew", ["install", "cloudflared"], { stdio: "inherit" }).status === 0;
  }
  say("  Install: macOS  brew install cloudflared   ·   Windows  winget install Cloudflare.cloudflared   ·   Linux  see developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads");
  return false;
}

function startTunnel(): Promise<Tunnel> {
  const kind = optionalEnv("MCP_REMOTE_TUNNEL", "quick");
  const host = optionalEnv("MCP_REMOTE_HOSTNAME");
  return new Promise((done, fail) => {
    if (kind === "none") return done({ url: (optionalEnv("MCP_GATEWAY_PUBLIC_URL") || local).replace(/\/+$/, "") });
    let proc: ChildProcess;
    if (kind === "ngrok") {
      if (!host) return fail(new Error("MCP_REMOTE_HOSTNAME (your ngrok static domain) is not set — run: analyticsdev-mcp remote tunnel --ngrok <domain>"));
      proc = spawn("ngrok", ["http", `--url=${host}`, String(port), "--log", "stdout"], { stdio: ["ignore", "pipe", "pipe"] });
    } else if (kind === "cloudflare") {
      if (!host) return fail(new Error("MCP_REMOTE_HOSTNAME is not set — run: analyticsdev-mcp remote tunnel <hostname>"));
      proc = spawn("cloudflared", ["tunnel", "--no-autoupdate", "run", "--url", local, optionalEnv("MCP_REMOTE_TUNNEL_NAME", "analyticsdev-mcp")], { stdio: ["ignore", "pipe", "pipe"] });
    } else proc = spawn("cloudflared", ["tunnel", "--no-autoupdate", "--url", local], { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    const fixed = kind === "quick" ? undefined : `https://${host}`;
    const timer = setTimeout(() => (fixed ? done({ url: fixed, proc }) : fail(new Error(`The tunnel did not report a URL in 40 s:\n${log.slice(-800)}`))), 40_000);
    const onData = (d: Buffer) => {
      log += d.toString();
      const m = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      const ready = fixed && /Registered tunnel connection|started tunnel|url=https?:\/\//i.test(log);
      if (m || ready) {
        clearTimeout(timer);
        done({ url: m ? m[0] : fixed!, proc });
      }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`The tunnel stopped (exit ${code}):\n${log.slice(-800)}`));
    });
  });
}

async function waitFor(url: string, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  return false;
}

/**
 * Waits until public DNS has the tunnel's hostname, asking Cloudflare's DNS-over-HTTPS directly.
 * Looking the name up through the Mac before it exists makes macOS cache "not found" for a while,
 * which would break the reachability check (and this Mac's browser) even though the URL works.
 */
async function publicIp(host: string, seconds: number): Promise<string | undefined> {
  for (let i = 0; i < seconds; i += 2) {
    try {
      const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`, { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(4000) });
      const d = (await r.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
      const a = d.Answer?.find((x) => x.type === 1)?.data;
      if (d.Status === 0 && a) return a;
    } catch {
      /* retry */
    }
    await sleep(2000);
  }
  return undefined;
}

/** GET https://<host>/health through the given IP (TLS still verified for the hostname), bypassing local DNS. */
function healthVia(host: string, ip: string): Promise<boolean> {
  return new Promise((done) => {
    const req = httpsRequest({ host: ip, servername: host, port: 443, path: "/health", headers: { Host: host }, timeout: 8000 }, (res) => {
      res.resume();
      done(res.statusCode === 200);
    });
    req.on("error", () => done(false));
    req.on("timeout", () => (req.destroy(), done(false)));
    req.end();
  });
}

async function reachable(base: string): Promise<boolean> {
  const host = new URL(base).hostname;
  const ip = await publicIp(host, 90);
  if (!ip) return false;
  for (let i = 0; i < 20; i++) {
    if (await healthVia(host, ip)) return true;
    await sleep(1500);
  }
  return false;
}

// ---- commands ---------------------------------------------------------------------------------

function ensureToken(): string {
  let t = optionalEnv("MCP_GATEWAY_TOKEN");
  if (!t) {
    t = randomBytes(24).toString("hex");
    saveEnv("MCP_GATEWAY_TOKEN", t);
  }
  return t;
}

async function start(args: string[]) {
  const readOnly = args.includes("--read-only") || /^(1|true|yes)$/i.test(optionalEnv("MCP_REMOTE_READ_ONLY"));
  const names = args.filter((a) => !a.startsWith("--"));
  const chosen = names.length ? pick(names) : (optionalEnv("MCP_REMOTE_SERVERS") ? pick([optionalEnv("MCP_REMOTE_SERVERS")]) : SERVERS.filter(usable));
  if (!chosen.length) {
    say(red("No server has credentials yet.") + " Set one up first, e.g.  analyticsdev-mcp setup ga4");
    process.exit(1);
  }
  const kind = optionalEnv("MCP_REMOTE_TUNNEL", "quick");
  if ((kind === "quick" || kind === "cloudflare") && !(await ensureCloudflared())) process.exit(1);
  if (kind === "ngrok" && !has("ngrok")) {
    say(red("ngrok is not installed") + " — brew install ngrok, then ngrok config add-authtoken <token>");
    process.exit(1);
  }
  const token = ensureToken();

  say(bold(`\n${BRAND} — remote MCP`));
  say(`  Servers (${chosen.length}): ${chosen.map((s) => s.name).join(", ")}${readOnly ? dim("  · read-only") : ""}`);
  say(`  Starting the ${kind === "quick" ? "Cloudflare quick tunnel" : kind === "none" ? "gateway" : `${kind} tunnel`}…`);
  const tunnel = await startTunnel().catch((e: Error) => {
    say(red(`  ✗ ${e.message}`));
    process.exit(1);
  });
  const base = tunnel.url;

  const gateway = spawn(process.execPath, [resolve(projectRoot, "dist", "shared", "http-gateway.js"), chosen.map((s) => s.name).join(","), "--oauth", "--port", String(port)], {
    cwd: projectRoot,
    env: { ...process.env, MCP_GATEWAY_PUBLIC_URL: base, ...(readOnly ? { MCP_READ_ONLY: "true" } : {}) },
    stdio: ["ignore", "inherit", "pipe"],
  });
  let gwLog = "";
  gateway.stderr?.on("data", (d: Buffer) => {
    gwLog += d.toString();
    const lines = d.toString().split("\n").filter((l) => / → /.test(l));
    for (const l of lines) say(dim(`  ${l.trim()}`));
  });
  const stop = () => {
    tunnel.proc?.kill();
    gateway.kill();
  };
  process.on("SIGINT", () => (stop(), process.exit(0)));
  process.on("SIGTERM", () => (stop(), process.exit(0)));
  gateway.on("exit", (code) => {
    say(red(`Gateway stopped (exit ${code}). ${gwLog.slice(-500)}`));
    tunnel.proc?.kill();
    process.exit(1);
  });
  tunnel.proc?.on("exit", () => {
    say(red("Tunnel stopped."));
    gateway.kill();
    process.exit(1);
  });

  if (!(await waitFor(`${local}/health`, 20))) {
    say(red("  ✗ The gateway did not start. Is port " + port + " already in use? (set MCP_GATEWAY_PORT)"));
    stop();
    process.exit(1);
  }
  say(green("  ✓ Gateway running") + dim(` on ${local}`));
  const publicOk = base === local || (await reachable(base));
  if (base === local) say(dim(`  No tunnel (MCP_REMOTE_TUNNEL=none) — reachable on this computer only, or through your own reverse proxy.`));
  else say(publicOk ? green(`  ✓ Reachable from the internet: ${base}`) : red(`  ✗ ${base} is not reachable yet — DNS can take a minute; keep this running and try ${base}/health`));

  const guide = connectGuide(base, token, chosen);
  mkdirSync(configRoot, { recursive: true });
  writeFileSync(CARD, guide, { mode: 0o600 });
  saveEnv("MCP_REMOTE_LAST_URL", base);

  say(`\n${bold("Connect your AI apps")}`);
  say(`  One URL for everything:   ${bold(`${base}/mcp`)}`);
  for (const [k, b] of Object.entries(BUNDLES)) if (chosen.some((s) => b.servers.includes(s.name))) say(`  ${k.padEnd(10)} ${dim(`${base}/${k}/mcp`)}`);
  say(`\n  ${bold("claude.ai / Claude Desktop / ChatGPT:")} add the URL as a custom connector → approve with your gateway token (it is in the guide file).`);
  say(`  ${bold("Cursor, Antigravity, opencode, Codex, Gemini CLI, VS Code, Windsurf, Claude Code:")} copy the block for your app from:`);
  say(`    ${CARD}`);
  say(dim("    (that file contains the token — never paste it into a chat or share it)"));
  if (kind === "quick") say(`\n  ${red("Note:")} this quick-tunnel URL changes every time you restart. For a permanent URL:  ${bold("analyticsdev-mcp remote tunnel <your-subdomain>")}`);
  if (!args.includes("--service")) say(`\n  ${dim("Keep this window open while you use it (Ctrl+C stops). Run in the background instead: analyticsdev-mcp remote install")}`);
}

async function setupTunnel(args: string[]) {
  const ngrok = args.includes("--ngrok");
  const host = args.find((a) => !a.startsWith("--"))?.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!host) {
    say("Usage: analyticsdev-mcp remote tunnel <hostname>            e.g. mcp.analyticsdev.com (domain must use Cloudflare DNS)");
    say("       analyticsdev-mcp remote tunnel --ngrok <domain>      your free ngrok static domain, e.g. you.ngrok-free.app");
    process.exit(1);
  }
  if (ngrok) {
    if (!has("ngrok")) say(red("Install ngrok first: brew install ngrok, then: ngrok config add-authtoken <token from dashboard.ngrok.com>"));
    saveEnv("MCP_REMOTE_TUNNEL", "ngrok");
    saveEnv("MCP_REMOTE_HOSTNAME", host);
    say(green(`✓ Saved: remote URL will be https://${host}`) + "  — now run: analyticsdev-mcp remote");
    return;
  }
  if (!(await ensureCloudflared())) process.exit(1);
  const name = "analyticsdev-mcp";
  if (!existsSync(resolve(homedir(), ".cloudflared", "cert.pem"))) {
    say(bold("Step 1/3 · Log in to Cloudflare") + " — a browser opens; pick the domain " + host.split(".").slice(-2).join("."));
    if (spawnSync("cloudflared", ["tunnel", "login"], { stdio: "inherit" }).status !== 0) process.exit(1);
  } else say(green("✓ Step 1/3 · Already logged in to Cloudflare"));
  const list = spawnSync("cloudflared", ["tunnel", "list", "-o", "json"], { encoding: "utf8" });
  const exists = /"name"\s*:\s*"analyticsdev-mcp"/.test(list.stdout ?? "");
  if (!exists) {
    say(bold("Step 2/3 · Create the tunnel"));
    if (spawnSync("cloudflared", ["tunnel", "create", name], { stdio: "inherit" }).status !== 0) process.exit(1);
  } else say(green(`✓ Step 2/3 · Tunnel "${name}" exists`));
  say(bold(`Step 3/3 · Point ${host} at the tunnel`));
  if (spawnSync("cloudflared", ["tunnel", "route", "dns", "--overwrite-dns", name, host], { stdio: "inherit" }).status !== 0) {
    say(red("Could not create the DNS record — the domain must be on Cloudflare DNS (dash.cloudflare.com → Add a site)."));
    process.exit(1);
  }
  saveEnv("MCP_REMOTE_TUNNEL", "cloudflare");
  saveEnv("MCP_REMOTE_TUNNEL_NAME", name);
  saveEnv("MCP_REMOTE_HOSTNAME", host);
  say(green(`\n✓ Permanent URL ready: https://${host}`) + "\n  Start it: analyticsdev-mcp remote      Always on: analyticsdev-mcp remote install");
}

function install(args: string[]) {
  if (process.platform !== "darwin") {
    say("Background install is for macOS. On Linux use the systemd unit in docs/REMOTE.md, or run it in Docker.");
    process.exit(1);
  }
  const x = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const argv = [process.execPath, resolve(projectRoot, "dist", "shared", "remote.js"), "start", "--service", ...args.filter((a) => a !== "--service")];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array>${argv.map((a) => `<string>${x(a)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${x(projectRoot)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>${process.env.MCP_HOME ? `<key>MCP_HOME</key><string>${x(configRoot)}</string>` : ""}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>15</integer>
<key>StandardOutPath</key><string>${x(LOG)}</string>
<key>StandardErrorPath</key><string>${x(LOG)}</string>
</dict></plist>
`;
  const uid = String(process.getuid?.() ?? "");
  spawnSync("launchctl", ["bootout", `gui/${uid}/${LABEL}`], { stdio: "ignore" });
  mkdirSync(resolve(homedir(), "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(PLIST, plist);
  const r = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, PLIST], { stdio: "inherit" });
  if (r.status !== 0) process.exit(1);
  say(green("✓ Remote MCP now runs in the background and starts at login."));
  if (optionalEnv("MCP_REMOTE_TUNNEL", "quick") === "quick") say(red("  The quick-tunnel URL changes on every restart") + " — set a permanent one: analyticsdev-mcp remote tunnel <hostname>");
  say(`  URL and connect guide (in ~15 s): analyticsdev-mcp remote status\n  Logs: ${LOG}\n  Stop: analyticsdev-mcp remote uninstall`);
}

function uninstall() {
  spawnSync("launchctl", ["bootout", `gui/${process.getuid?.()}/${LABEL}`], { stdio: "ignore" });
  if (existsSync(PLIST)) rmSync(PLIST);
  say(green("✓ Background remote MCP stopped and removed."));
}

async function status() {
  const svc = process.platform === "darwin" && spawnSync("launchctl", ["print", `gui/${process.getuid?.()}/${LABEL}`], { stdio: "ignore" }).status === 0;
  const up = await waitFor(`${local}/health`, 1);
  const url = optionalEnv("MCP_REMOTE_LAST_URL");
  say(`${bold(BRAND + " — remote status")}`);
  say(`  Background service: ${svc ? green("installed") : dim("not installed")}`);
  say(`  Gateway on ${local}: ${up ? green("running") : red("not running")}`);
  if (url) {
    const pub = url !== local && (await waitFor(`${url}/health`, 3));
    say(`  Public URL: ${url}/mcp  ${pub ? green("reachable") : red("not reachable")}`);
  }
  say(`  Tunnel: ${optionalEnv("MCP_REMOTE_TUNNEL", "quick")}${optionalEnv("MCP_REMOTE_HOSTNAME") ? ` (${optionalEnv("MCP_REMOTE_HOSTNAME")})` : ""}`);
  if (existsSync(CARD)) say(`  Connect guide: ${CARD}`);
  if (!up) say(`\n  Start: analyticsdev-mcp remote      (or in the background: analyticsdev-mcp remote install)`);
}

function connect() {
  if (!existsSync(CARD)) {
    say("No connect guide yet — start the remote first: analyticsdev-mcp remote");
    process.exit(1);
  }
  process.stdout.write(readFileSync(CARD, "utf8"));
}

const [sub, ...rest] = process.argv.slice(2);
const main = async () => {
  if (!sub || sub === "start" || sub.startsWith("--") || !["tunnel", "install", "uninstall", "status", "connect", "help"].includes(sub)) return start(sub && sub !== "start" ? [sub, ...rest] : rest);
  if (sub === "tunnel") return setupTunnel(rest);
  if (sub === "install") return install(rest);
  if (sub === "uninstall") return uninstall();
  if (sub === "status") return status();
  if (sub === "connect") return connect();
  say("Usage: analyticsdev-mcp remote [start [servers] [--read-only] | tunnel <hostname> | tunnel --ngrok <domain> | install | uninstall | status | connect]");
};
if (process.argv[1] && /remote\.js$/.test(process.argv[1])) await main();
