# Remote MCP — use Analytics Dev from any AI app

Turn your Analytics Dev servers into one **HTTPS remote MCP server** that claude.ai, Claude Desktop, ChatGPT, Cursor, Google Antigravity, opencode, OpenAI Codex, Gemini CLI, VS Code, Windsurf, Cline and any other MCP client can connect to — from your computer, phone or a cloud agent.

```
AI app (claude.ai, ChatGPT, Cursor, …)
        │  HTTPS + OAuth / token
        ▼
https://<your-url>/mcp   ← Cloudflare tunnel (free)
        │
gateway on your Mac (127.0.0.1:8787) ──► GA4 · GTM · Meta · Shopify · HubSpot · …
        │
credentials stay in your .env — they never leave your machine
```

## Two ways to host it

| | **Google Cloud Run (recommended)** | Your computer + tunnel |
|---|---|---|
| Command | `analyticsdev-mcp cloud deploy` | `analyticsdev-mcp remote` |
| Your computer must stay on | **No** — hosted by Google, always reachable | Yes |
| VPS / server to manage | None (serverless, scales to zero when idle) | None |
| URL | Permanent `https://analyticsdev-mcp-….run.app` | Changes on restart unless you set a permanent tunnel |
| Cost | Free tier covers light personal use; billing must be enabled on the project | Free |
| Credentials | Encrypted in Secret Manager in **your own** Google Cloud project | Stay in `.env` on your computer |

## Host on Google Cloud Run

One-time requirements: a Google Cloud project with **billing enabled** (the same project as your Google OAuth client works), and the Google Cloud CLI (`brew install --cask google-cloud-sdk` — the deploy command offers to install it).

```bash
analyticsdev-mcp cloud deploy     # first time and every update: build, deploy, test, print URLs + connect guide
analyticsdev-mcp cloud env        # after changing credentials (analyticsdev-mcp setup …): upload them, no rebuild
analyticsdev-mcp cloud status     # URL and health
analyticsdev-mcp cloud delete     # remove the service and its secret
```

`cloud deploy` signs you in to Google Cloud (browser, first time only), enables Cloud Run, Cloud Build, Artifact Registry and Secret Manager, uploads your filled-in `.env` values as an encrypted secret that only this service can read, builds the Docker image and deploys it with OAuth on, then checks it answers and writes the connect guide with your permanent URL. Use the URLs exactly as in [section 2](#2-your-urls) — `https://<your-service>.run.app/mcp` and the group URLs.

Notes:

- Only servers whose credentials are in `.env` are served. Browser sign-ins (`analyticsdev-mcp setup ga4`, `analyticsdev-mcp auth google`) still run once on your computer; then `analyticsdev-mcp cloud env` sends the new tokens.
- The service scales to zero when idle; the first request after a quiet period takes a few seconds. OAuth connectors stay signed in across restarts.
- Settings: `MCP_CLOUD_REGION` (default `us-central1`), `MCP_CLOUD_PROJECT`, `MCP_CLOUD_SERVICE` in `.env`.
- Keychain/1Password references can't be read in the cloud — those values must be plain in `.env` to be uploaded.

---

The rest of this guide covers running it from your own computer with a tunnel, and the details shared by both.

## Contents

1. [Quick start (5 minutes)](#1-quick-start)
2. [Your URLs: all tools or one group](#2-your-urls)
3. [Connect each AI app](#3-connect-each-ai-app)
4. [Permanent URL](#4-permanent-url)
5. [Keep it running in the background](#5-keep-it-running)
6. [Run it in the cloud instead](#6-run-it-in-the-cloud)
7. [Security](#7-security)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. Quick start

**No VPS or paid server needed** — your own computer runs the servers and a free Cloudflare tunnel gives them a public HTTPS address. Your computer just has to be on and online while you use it.

You need at least one platform set up (`analyticsdev-mcp setup ga4` — see [SETUP-GUIDE.md](SETUP-GUIDE.md)).

```bash
analyticsdev-mcp remote
```

That one command:

1. installs **cloudflared** if it is missing (asks first; Homebrew on macOS),
2. opens a free Cloudflare HTTPS tunnel,
3. starts the gateway with **OAuth** sign-in, serving every server that has credentials,
4. checks it is reachable from the internet,
5. prints your URLs and writes a **connect guide** with a ready-to-paste config for every AI app:
   `~/…/AnalyticsDev-…/remote-connect.md` (the path is printed).

Keep the window open while you use it (**Ctrl+C** stops it), or run it in the background — [section 5](#5-keep-it-running).

Options:

```bash
analyticsdev-mcp remote ga4,gtm,search-console   # only these servers
analyticsdev-mcp remote --read-only              # remote apps can read but not change anything
analyticsdev-mcp remote status                   # is it up? which URL?
analyticsdev-mcp remote connect                  # print the connect guide again
```

> The free quick-tunnel URL **changes every time you restart**. For a URL that never changes, do [section 4](#4-permanent-url) once.

## 2. Your URLs

| URL | Serves |
|---|---|
| `https://<url>/mcp` | **All tools** from every server being served — one connector for everything |
| `https://<url>/google/mcp` | GA4, GTM, Search Console, Merchant Center, YouTube, Sheets, BigQuery, Looker Studio, Google Ads |
| `https://<url>/ads/mcp` | Meta, Google Ads, Microsoft, OpenAI, LinkedIn, TikTok, Pinterest, Snapchat, X, Amazon, Reddit + Ads Hub |
| `https://<url>/analytics/mcp` | GA4, Search Console, Matomo, PostHog, Mixpanel, Amplitude, Clarity, YouTube |
| `https://<url>/tracking/mcp` | GTM, Stape/sGTM, GA4, Tracking Audit, Conversion Sync, Monitor |
| `https://<url>/crm/mcp` | HubSpot, Salesforce, Pipedrive, Zoho CRM, Odoo, HighLevel |
| `https://<url>/commerce/mcp` | Shopify, WooCommerce, Merchant Center |
| `https://<url>/messaging/mcp` | Klaviyo, Mailchimp, WhatsApp, Slack |
| `https://<url>/work/mcp` | ClickUp, n8n, Airtable, Notion, Sheets |
| `https://<url>/<server>/mcp` | One server, e.g. `/ga4/mcp`, `/gtm/mcp` |
| `https://<url>/health` | Status page (no secrets) |

Groups only include servers you have set up. **Fewer tools = faster, more accurate AI** — prefer a group (e.g. `/google/mcp`) over *All tools* when you work in one area. Many apps cap tools per connector (Cursor ~40 active, VS Code 128).

**Three ways to sign in** — every URL supports all three:

| Method | How | Used by |
|---|---|---|
| **OAuth** | The app opens a consent page; paste your gateway token there once. Tokens refresh automatically; revoke with `npm run serve -- --revoke-oauth` | claude.ai, Claude Desktop, ChatGPT, Le Chat, Claude Code, Cursor, VS Code |
| **Header** | `Authorization: Bearer <token>` | Cursor, Antigravity, opencode, Codex, Gemini CLI, VS Code, Windsurf, Cline |
| **Secret path** | `https://<url>/<token>/mcp` with no auth | Apps that can't send headers or do OAuth |

The token is `MCP_GATEWAY_TOKEN` in your `.env` (created automatically) and is printed in the connect guide.

## 3. Connect each AI app

The connect guide (`analyticsdev-mcp remote connect`) contains every block below **with your real URL and token filled in** — copy from there. Here `<url>` = your tunnel URL and `<token>` = your gateway token.

### Claude — claude.ai (web & mobile) and Claude Desktop
1. Settings → **Connectors** → **Add custom connector**.
2. Name `Analytics Dev`, URL `https://<url>/mcp` (or a group URL) → **Add**.
3. Click **Connect** → a consent page opens → paste your gateway token → **Approve**.
4. In a chat, open the **+ / tools** menu and enable the connector. Connectors added on the web also appear on mobile and Claude Desktop.
- Team/Enterprise: an owner adds it under **Organization settings → Connectors** first.

### ChatGPT (web & desktop)
1. Settings → **Apps & Connectors** → **Advanced settings** → turn on **Developer mode** (Plus, Pro, Business, Enterprise, Edu).
2. **Create** → name `Analytics Dev`, MCP server URL `https://<url>/mcp`, Authentication **OAuth** → **Create** → approve with the gateway token.
3. In a chat: **+** → **Developer mode** → enable Analytics Dev. ChatGPT asks before running write actions.

### Claude Code
```bash
claude mcp add --scope user --transport http analytics-dev https://<url>/mcp --header "Authorization: Bearer <token>"
```

### Cursor — `~/.cursor/mcp.json` (Settings → MCP → Add new global MCP server)
```json
{ "mcpServers": { "analytics-dev": { "url": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

### Google Antigravity — Agent panel → **⋯ → MCP Servers → Manage MCP Servers → View raw config** (`~/.gemini/antigravity/mcp_config.json`)
```json
{ "mcpServers": { "analytics-dev": { "serverUrl": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

### opencode — `~/.config/opencode/opencode.json`
```json
{ "$schema": "https://opencode.ai/config.json",
  "mcp": { "analytics-dev": { "type": "remote", "url": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" }, "enabled": true } } }
```

### OpenAI Codex (CLI & IDE extension) — `~/.codex/config.toml`
```toml
[mcp_servers.analytics_dev]
url = "https://<url>/mcp"
http_headers = { Authorization = "Bearer <token>" }
```

### Gemini CLI — `~/.gemini/settings.json`
```json
{ "mcpServers": { "analytics-dev": { "httpUrl": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

### VS Code (GitHub Copilot) — Command Palette → **MCP: Open User Configuration**
```json
{ "servers": { "analytics-dev": { "type": "http", "url": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

### Windsurf — `~/.codeium/windsurf/mcp_config.json`
```json
{ "mcpServers": { "analytics-dev": { "serverUrl": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

### Cline · Roo Code · Kilo Code — MCP Servers → Configure
```json
{ "mcpServers": { "analytics-dev": { "type": "streamableHttp", "url": "https://<url>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

### Mistral Le Chat
Intelligence → **Connectors** → Add connector → **Custom MCP** → URL `https://<url>/mcp` → OAuth (approve with the token), or no auth with `https://<url>/<token>/mcp`.

### Everything else
LM Studio, Open WebUI, n8n (MCP Client node), Microsoft Copilot Studio, Zed, Continue, Goose, Kiro, Devin, Manus…: transport **Streamable HTTP**, URL `https://<url>/mcp`, header `Authorization: Bearer <token>`. If headers aren't supported, use `https://<url>/<token>/mcp`.

## 4. Permanent URL

Do this once so your URL never changes (connectors keep working after restarts).

**Option A — Cloudflare named tunnel (free, your own domain).** The domain must use Cloudflare DNS (dash.cloudflare.com → *Add a site*).

```bash
analyticsdev-mcp remote tunnel mcp.yourdomain.com
```

It logs in to Cloudflare (browser opens — pick the domain), creates the tunnel `analyticsdev-mcp`, and adds the DNS record. From then on, `analyticsdev-mcp remote` serves `https://mcp.yourdomain.com/mcp`.

**Option B — ngrok static domain (free, no domain needed).**
1. Sign up at ngrok.com → **Domains** → claim your free static domain (e.g. `you.ngrok-free.app`).
2. `brew install ngrok` → `ngrok config add-authtoken <token from the ngrok dashboard>`.
3. `analyticsdev-mcp remote tunnel --ngrok you.ngrok-free.app`

Switch back to quick tunnels: set `MCP_REMOTE_TUNNEL=quick` in `.env`.

## 5. Keep it running

**macOS** — runs in the background, starts at login, restarts if it stops:

```bash
analyticsdev-mcp remote install      # add --read-only or a server list if you like
analyticsdev-mcp remote status       # URL and health (wait ~15 s after install)
analyticsdev-mcp remote uninstall    # stop and remove
```

Use a [permanent URL](#4-permanent-url) with this — quick-tunnel URLs change on every restart. Your Mac must be awake and online; System Settings → Battery → *Prevent automatic sleeping when the display is off* helps on a desktop Mac.

**Linux** — a systemd user unit (`~/.config/systemd/user/analyticsdev-mcp.service`):

```ini
[Unit]
Description=Analytics Dev remote MCP
After=network-online.target

[Service]
ExecStart=/usr/bin/env analyticsdev-mcp remote start --service
Restart=always

[Install]
WantedBy=default.target
```

`systemctl --user enable --now analyticsdev-mcp`

## 6. Run it in the cloud

For a server that is always on without your computer (team use, cloud agents), run the Docker image on a small VPS or container host:

```bash
docker build -t analyticsdev-mcp .
docker run -d --name analyticsdev-mcp --restart unless-stopped -p 127.0.0.1:8787:8787 \
  -v ~/.analyticsdev-mcp:/config analyticsdev-mcp serve --configured --oauth --host 0.0.0.0
```

- Put HTTPS in front: Cloudflare Tunnel on the server (`cloudflared tunnel run …`), Caddy, or your host's TLS. Set `MCP_GATEWAY_PUBLIC_URL=https://your-host` in `/config/.env` so OAuth links are right.
- Copy your `.env` (with the refresh tokens from your sign-ins) to `/config/.env` on the server, `chmod 600`.
- Hosts such as Render, Railway or Fly.io work the same way: deploy the Dockerfile, add the `.env` values as secrets, set the start command to `serve --configured --oauth --host 0.0.0.0`.

Running in the cloud means your platform credentials live on that host — use a provider you trust, give keys the smallest permissions, and consider `MCP_READ_ONLY=true`.

## 7. Security

- **The gateway token is a password.** Anyone with it (or with an approved OAuth connector) can use the served tools on your accounts. Never paste it into a chat; don't share the connect guide.
- **Rotate the token** if it leaks: delete `MCP_GATEWAY_TOKEN` from `.env`, restart the remote, and sign every connector out with `npm run serve -- --revoke-oauth`.
- **Serve only what you need**: `analyticsdev-mcp remote ga4,gtm` or `MCP_REMOTE_SERVERS=` in `.env`.
- **Read-only for sharing or experiments**: `--read-only` hides write tools and blocks write actions.
- **Allow/deny tools**: `MCP_GATEWAY_ALLOW` / `MCP_GATEWAY_DENY` (globs such as `ga4_run_*,*_delete*`).
- Write actions (spend, send, publish, delete) still require `confirm: true`, and apps like ChatGPT and Claude ask you before running them.
- Credentials stay in your `.env`; the tunnel only carries MCP requests and responses. The gateway listens on 127.0.0.1 — only the tunnel can reach it.
- Every tool call is logged in the remote window / `remote.log` (`time · group/server → tool`).

## 8. Troubleshooting

| Problem | Fix |
|---|---|
| A tool says *Auth failed (invalid_grant)* | Your Google sign-in expired. Google Cloud → OAuth consent screen → **Audience → Publish app** (Testing mode expires sign-ins every 7 days), then `analyticsdev-mcp auth google` — one sign-in renews every Google server |
| `cloudflared is not installed` | `brew install cloudflared` (macOS) · `winget install Cloudflare.cloudflared` (Windows) |
| URL not reachable right after start | Quick tunnels can take up to a minute for DNS — keep it running and open `https://<url>/health` |
| Connector worked yesterday, not today | Quick-tunnel URL changed on restart → set a [permanent URL](#4-permanent-url), then update the connector once |
| `401 unauthorized` | Wrong or old token in the header / path. `analyticsdev-mcp remote connect` shows the current one |
| claude.ai / ChatGPT: OAuth error | Check `https://<url>/.well-known/oauth-authorization-server` shows your https URL; if not, set `MCP_GATEWAY_PUBLIC_URL=https://<url>` |
| A tool says *Missing environment variable* | That platform isn't set up — `analyticsdev-mcp setup <server>`, then restart the remote |
| Too many tools / slow answers | Use a group URL (`/google/mcp`, `/ads/mcp`…) or a single server URL |
| `Gateway did not start` | Port 8787 is in use — set `MCP_GATEWAY_PORT=8788` in `.env` |
| Background service not running | `analyticsdev-mcp remote status`; read the log file it prints |
