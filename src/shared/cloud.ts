#!/usr/bin/env node
/**
 * Host the remote MCP on Google Cloud Run — serverless, no VPS and no computer to keep on:
 *
 *   analyticsdev-mcp cloud deploy        build + deploy (first time and every update), test, print URLs
 *   analyticsdev-mcp cloud env           upload changed credentials from .env (no rebuild)
 *   analyticsdev-mcp cloud status        URL and health
 *   analyticsdev-mcp cloud delete        remove the service (and its secret)
 *
 * Credentials go to Secret Manager in your own Google Cloud project and are mounted read-only; the
 * container scales to zero when idle (free tier covers light use). Needs the gcloud CLI and a project
 * with billing enabled.
 */
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { configRoot, optionalEnv, projectEnv, saveEnv } from "./env.js";
import { ask } from "./prompt.js";
import { usable } from "./readiness.js";
import { connectGuide } from "./remote.js";
import { BRAND, BUNDLES, projectRoot, SERVERS } from "./servers.js";

const SERVICE = optionalEnv("MCP_CLOUD_SERVICE", "analyticsdev-mcp");
const SECRET = `${SERVICE}-env`;
const REGION = optionalEnv("MCP_CLOUD_REGION", "us-central1");
const CARD = resolve(configRoot, "remote-connect.md");

const tty = process.stderr.isTTY;
const bold = (s: string) => (tty ? `\x1b[1m${s}\x1b[0m` : s);
const green = (s: string) => (tty ? `\x1b[32m${s}\x1b[0m` : s);
const red = (s: string) => (tty ? `\x1b[31m${s}\x1b[0m` : s);
const dim = (s: string) => (tty ? `\x1b[2m${s}\x1b[0m` : s);
const say = (s = "") => console.error(s);
const fail = (msg: string): never => {
  say(red(`✗ ${msg}`));
  process.exit(1);
};

function gcloud(args: string[], opts: SpawnSyncOptions & { quiet?: boolean } = {}) {
  const r = spawnSync("gcloud", args, { encoding: "utf8", stdio: opts.quiet === false ? "inherit" : ["inherit", "pipe", "pipe"], ...opts });
  return { ok: r.status === 0, out: String(r.stdout ?? "").trim(), err: String(r.stderr ?? "").trim() };
}

async function ensureGcloud() {
  if (spawnSync("which", ["gcloud"], { stdio: "ignore" }).status === 0) return;
  say(red("The Google Cloud CLI (gcloud) is not installed."));
  if (process.platform === "darwin" && spawnSync("which", ["brew"], { stdio: "ignore" }).status === 0 && process.stdin.isTTY) {
    const a = (await ask("  Install it now with Homebrew (brew install --cask google-cloud-sdk)? (Y/n): ")).toLowerCase();
    if (!a || a.startsWith("y")) {
      if (spawnSync("brew", ["install", "--cask", "google-cloud-sdk"], { stdio: "inherit" }).status === 0) {
        say(green("✓ Installed. Open a new terminal window and run the same command again."));
        process.exit(0);
      }
    }
  }
  fail("Install it from https://cloud.google.com/sdk/docs/install, then run this again.");
}

async function ensureLogin() {
  const acct = gcloud(["auth", "list", "--filter=status:ACTIVE", "--format=value(account)"]).out;
  if (acct) return acct;
  say(bold("Sign in to Google Cloud") + " — a browser opens; use the Google account that owns your Cloud project.");
  if (!gcloud(["auth", "login"], { quiet: false }).ok) fail("Google Cloud sign-in did not finish.");
  return gcloud(["auth", "list", "--filter=status:ACTIVE", "--format=value(account)"]).out;
}

/** Project ID: MCP_CLOUD_PROJECT, else the project that owns the Google OAuth client, else gcloud's default. */
function project(): { id: string; number: string } {
  const fromClient = (optionalEnv("GOOGLE_OAUTH_CLIENT_ID") || optionalEnv("GA4_OAUTH_CLIENT_ID")).split("-")[0];
  const want = optionalEnv("MCP_CLOUD_PROJECT") || (/^\d+$/.test(fromClient) ? fromClient : "") || gcloud(["config", "get-value", "project"]).out;
  if (!want) fail("No Google Cloud project found — set MCP_CLOUD_PROJECT=<project-id> in .env");
  const d = gcloud(["projects", "describe", want, "--format=json"]);
  if (!d.ok) fail(`Cannot open project ${want}: ${d.err.split("\n")[0]}`);
  const j = JSON.parse(d.out) as { projectId: string; projectNumber: string };
  return { id: j.projectId, number: j.projectNumber };
}

/** The .env values the cloud copy needs: non-empty, minus machine-local settings. */
function cloudEnv(): string {
  const skip = /^(MCP_HOME|MCP_GATEWAY_PORT|MCP_GATEWAY_HOST|MCP_GATEWAY_PUBLIC_URL|MCP_REMOTE_\w+|MCP_CLOUD_\w+|MCP_PROFILE|GOOGLE_APPLICATION_CREDENTIALS)$/;
  const lines = readFileSync(projectEnv, "utf8").split("\n");
  const out = lines.filter((l) => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m || !m[2].trim() || skip.test(m[1])) return false;
    if (/^(keychain:|op:\/\/)/.test(m[2].trim())) say(dim(`  ${m[1]} is stored in the Keychain/1Password — not available in the cloud; put the value in .env to upload it.`));
    return !/^(keychain:|op:\/\/)/.test(m[2].trim());
  });
  if (!out.some((l) => l.startsWith("MCP_GATEWAY_TOKEN="))) {
    const t = randomBytes(24).toString("hex");
    saveEnv("MCP_GATEWAY_TOKEN", t);
    out.push(`MCP_GATEWAY_TOKEN=${t}`);
  }
  return out.join("\n") + "\n";
}

function uploadSecret(p: { id: string; number: string }) {
  const dir = mkdtempSync(join(tmpdir(), "adv-"));
  const file = join(dir, "env");
  writeFileSync(file, cloudEnv(), { mode: 0o600 });
  try {
    const exists = gcloud(["secrets", "describe", SECRET, `--project=${p.id}`]).ok;
    const r = exists
      ? gcloud(["secrets", "versions", "add", SECRET, `--data-file=${file}`, `--project=${p.id}`])
      : gcloud(["secrets", "create", SECRET, `--data-file=${file}`, "--replication-policy=automatic", `--project=${p.id}`]);
    if (!r.ok) fail(`Could not save the credentials secret: ${r.err.split("\n").pop()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  gcloud(["secrets", "add-iam-policy-binding", SECRET, `--project=${p.id}`, `--member=serviceAccount:${p.number}-compute@developer.gserviceaccount.com`, "--role=roles/secretmanager.secretAccessor"]);
}

async function health(url: string, seconds = 60) {
  for (let i = 0; i < seconds; i += 3) {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(20000) });
      if (r.ok) return (await r.json()) as { servers: string[] };
    } catch {
      /* cold start */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return undefined;
}

function writeGuide(url: string) {
  const servers = SERVERS.filter(usable);
  writeFileSync(CARD, connectGuide(url, optionalEnv("MCP_GATEWAY_TOKEN"), servers), { mode: 0o600 });
}

function printUrls(url: string, served: string[]) {
  say(`\n${bold("Your remote MCP (always on, hosted on Google Cloud Run)")}`);
  say(`  All tools:  ${bold(`${url}/mcp`)}`);
  for (const [k, b] of Object.entries(BUNDLES)) if (b.servers.some((s) => served.includes(s))) say(`  ${k.padEnd(10)}  ${url}/${k}/mcp`);
  say(`\n  ${bold("claude.ai / Claude Desktop / ChatGPT:")} Settings → Connectors → Add custom connector → paste the URL → approve with your gateway token.`);
  say(`  ${bold("Cursor, Antigravity, opencode, Codex, Gemini CLI, VS Code…:")} ready configs with the token in:\n    ${CARD}`);
  say(dim("    (contains the token — never paste it into a chat or share it)"));
}

async function deploy() {
  await ensureGcloud();
  const acct = await ensureLogin();
  const p = project();
  say(`${bold(BRAND + " → Google Cloud Run")}  ${dim(`project ${p.id} · region ${REGION} · ${acct}`)}`);

  const billing = gcloud(["billing", "projects", "describe", p.id, "--format=value(billingEnabled)"]);
  if (billing.ok && billing.out.toLowerCase() !== "true")
    fail(`Billing is not enabled on ${p.id}. Cloud Run needs a billing account even within the free tier:\n  https://console.cloud.google.com/billing/linkedaccount?project=${p.id}\n  then run this again.`);

  say("1/4 · Enabling Cloud Run, Cloud Build, Artifact Registry and Secret Manager (first time takes a minute)…");
  const en = gcloud(["services", "enable", "run.googleapis.com", "cloudbuild.googleapis.com", "artifactregistry.googleapis.com", "secretmanager.googleapis.com", `--project=${p.id}`]);
  if (!en.ok) fail(en.err.split("\n").pop() ?? "could not enable APIs");

  say("2/4 · Uploading your credentials to Secret Manager (encrypted, only this service can read them)…");
  uploadSecret(p);
  const served = SERVERS.filter(usable).map((s) => s.name);
  say(dim(`  Servers with credentials: ${served.join(", ")}`));

  if (!existsSync(resolve(projectRoot, ".gcloudignore")))
    writeFileSync(resolve(projectRoot, ".gcloudignore"), ".env\n.env.*\n!.env.example\nnode_modules/\ndist/\nbuild/\n.state/\nreports/\nschedules/\nremote-connect.md\nremote.log\n*.log\nservice-account*.json\ncredentials*.json\n.git/\n");

  say("3/4 · Building and deploying (3–6 minutes the first time)…");
  const memory = served.length > 12 ? "2Gi" : "1Gi";
  const d = gcloud(
    [
      "run", "deploy", SERVICE, `--source=${projectRoot}`, `--region=${REGION}`, `--project=${p.id}`,
      "--allow-unauthenticated", "--max-instances=1", "--min-instances=0", `--memory=${memory}`, "--cpu=1", "--timeout=300", "--concurrency=40",
      `--set-secrets=/secrets/mcp/env=${SECRET}:latest`,
      "--set-env-vars=MCP_ENV_FILE=/secrets/mcp/env,MCP_HOME=/tmp/analyticsdev,MCP_GATEWAY_PORT=8080",
      "--args=serve,--configured,--oauth,--host,0.0.0.0", "--quiet",
    ],
    { quiet: false },
  );
  if (!d.ok) fail("Deploy failed — see the messages above. Common fixes: enable billing, or ask an org admin to allow unauthenticated Cloud Run services.");

  const url = gcloud(["run", "services", "describe", SERVICE, `--region=${REGION}`, `--project=${p.id}`, "--format=value(status.url)"]).out;
  saveEnv("MCP_CLOUD_URL", url);
  saveEnv("MCP_CLOUD_PROJECT", p.id);
  say("4/4 · Testing…");
  const h = await health(url);
  if (!h) return fail(`Deployed, but ${url}/health did not answer yet — try again in a minute: analyticsdev-mcp cloud status`);
  say(green(`  ✓ Live at ${url} — serving ${h.servers.length} servers`));
  writeGuide(url);
  printUrls(url, h.servers);
  say(`\n  Update later: change credentials with  ${bold("analyticsdev-mcp setup <server>")}  then  ${bold("analyticsdev-mcp cloud env")}`);
}

async function env() {
  await ensureGcloud();
  await ensureLogin();
  const p = project();
  say("Uploading credentials…");
  uploadSecret(p);
  say("Restarting the service with the new credentials…");
  const r = gcloud(["run", "services", "update", SERVICE, `--region=${REGION}`, `--project=${p.id}`, `--update-env-vars=MCP_ENV_REVISION=${Date.now()}`, "--quiet"], { quiet: false });
  if (!r.ok) fail("Update failed — has it been deployed? Run: analyticsdev-mcp cloud deploy");
  const url = optionalEnv("MCP_CLOUD_URL");
  const h = url ? await health(url) : undefined;
  say(h ? green(`✓ Updated — serving ${h.servers.join(", ")}`) : red("Updated, but the health check did not answer yet."));
  if (url) writeGuide(url);
}

async function status() {
  const url = optionalEnv("MCP_CLOUD_URL");
  if (!url) fail("Not deployed yet — run: analyticsdev-mcp cloud deploy");
  const h = await health(url, 30);
  say(`${bold(BRAND + " — cloud status")}`);
  say(`  URL: ${url}/mcp   ${h ? green("up") : red("not answering")}`);
  if (h) say(`  Servers: ${h.servers.join(", ")}`);
  say(`  Project: ${optionalEnv("MCP_CLOUD_PROJECT")} · region ${REGION} · service ${SERVICE}`);
  if (existsSync(CARD)) say(`  Connect guide: ${CARD}`);
}

async function remove() {
  await ensureGcloud();
  await ensureLogin();
  const p = project();
  const a = (await ask(`Delete the Cloud Run service "${SERVICE}" and its credentials secret in ${p.id}? Connectors stop working. Type yes: `)).toLowerCase();
  if (a !== "yes") return say("Cancelled.");
  gcloud(["run", "services", "delete", SERVICE, `--region=${REGION}`, `--project=${p.id}`, "--quiet"], { quiet: false });
  gcloud(["secrets", "delete", SECRET, `--project=${p.id}`, "--quiet"], { quiet: false });
  saveEnv("MCP_CLOUD_URL", "");
  say(green("✓ Removed."));
}

const [sub] = process.argv.slice(2);
if (sub === "deploy") await deploy();
else if (sub === "env") await env();
else if (sub === "status") await status();
else if (sub === "delete") await remove();
else say("Usage: analyticsdev-mcp cloud deploy | env | status | delete");
