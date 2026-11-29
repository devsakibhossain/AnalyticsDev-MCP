import "./env.js";
import type { ServerInfo } from "./servers.js";

/** Refresh token each Google server needs after its browser sign-in. */
export const GOOGLE_TOKEN: Record<string, string> = {
  ga4: "GA4_OAUTH_REFRESH_TOKEN", gtm: "GTM_OAUTH_REFRESH_TOKEN", "search-console": "SEARCH_CONSOLE_OAUTH_REFRESH_TOKEN", "merchant-center": "MERCHANT_OAUTH_REFRESH_TOKEN",
  "youtube-analytics": "YOUTUBE_OAUTH_REFRESH_TOKEN", "google-sheets": "SHEETS_OAUTH_REFRESH_TOKEN", bigquery: "BIGQUERY_OAUTH_REFRESH_TOKEN", "looker-studio": "LOOKER_STUDIO_OAUTH_REFRESH_TOKEN", "google-ads": "GOOGLE_ADS_OAUTH_REFRESH_TOKEN",
};
/** Servers that only use other servers (ready when at least one of those is). */
const CROSS = new Set(["ads-hub", "tracking-audit", "conversion-sync", "monitor"]);

/** Values a server cannot work without (everything else is an optional default). */
export const REQUIRED: Record<string, string[]> = {
  meta: ["META_ACCESS_TOKEN"], "google-ads": ["GOOGLE_ADS_DEVELOPER_TOKEN"], "microsoft-ads": ["MSADS_DEVELOPER_TOKEN", "MSADS_ACCOUNT_ID"], "openai-ads": ["OPENAI_ADS_API_KEY"],
  reddit: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "REDDIT_USER_AGENT"], matomo: ["MATOMO_URL", "MATOMO_TOKEN"], bigquery: ["BIGQUERY_PROJECT_ID"], stape: ["SGTM_URL"],
  n8n: ["N8N_URL", "N8N_API_KEY"], clickup: ["CLICKUP_API_TOKEN"], slack: ["SLACK_USER_TOKEN"], "zoho-crm": ["ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET", "ZOHO_DC"],
  odoo: ["ODOO_URL", "ODOO_API_KEY"], ghl: ["GHL_API_TOKEN", "GHL_LOCATION_ID"], pipedrive: ["PIPEDRIVE_DOMAIN", "PIPEDRIVE_API_TOKEN"], salesforce: ["SF_CLIENT_ID", "SF_CLIENT_SECRET", "SF_LOGIN_URL"],
  "merchant-center": ["MERCHANT_ACCOUNT_ID"], "linkedin-ads": ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"], "pinterest-ads": ["PINTEREST_APP_ID", "PINTEREST_APP_SECRET"],
  "snapchat-ads": ["SNAPCHAT_CLIENT_ID", "SNAPCHAT_CLIENT_SECRET"], "x-ads": ["X_CONSUMER_KEY", "X_CONSUMER_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_TOKEN_SECRET"],
  "amazon-ads": ["AMAZON_ADS_CLIENT_ID", "AMAZON_ADS_CLIENT_SECRET", "AMAZON_ADS_REGION"], "tiktok-business": ["TIKTOK_ACCESS_TOKEN"], shopify: ["SHOPIFY_STORE", "SHOPIFY_ACCESS_TOKEN"],
  woocommerce: ["WOO_URL", "WOO_CONSUMER_KEY", "WOO_CONSUMER_SECRET"], hubspot: ["HUBSPOT_ACCESS_TOKEN"], posthog: ["POSTHOG_API_KEY", "POSTHOG_PROJECT_ID"],
  mixpanel: ["MIXPANEL_SERVICE_ACCOUNT", "MIXPANEL_SERVICE_SECRET", "MIXPANEL_PROJECT_ID"], amplitude: ["AMPLITUDE_API_KEY", "AMPLITUDE_SECRET_KEY"], clarity: ["CLARITY_API_TOKEN"],
  klaviyo: ["KLAVIYO_API_KEY"], mailchimp: ["MAILCHIMP_API_KEY"], whatsapp: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID"],
  airtable: ["AIRTABLE_TOKEN"], notion: ["NOTION_TOKEN"],
};


const isSet = (k: string) => !!process.env[k];

/** ready = every required value (and sign-in) is present; partial = some; none = nothing; n/a = needs no keys. */
export function serverState(s: ServerInfo): "ready" | "partial" | "none" | "n/a" {
  if (CROSS.has(s.name)) return "n/a";
  const token = GOOGLE_TOKEN[s.name];
  const needs = [...(REQUIRED[s.name] ?? []), ...(token ? [token] : [])];
  if (!needs.length) return "n/a";
  const done = needs.filter(isSet).length + (token && !isSet(token) && isSet("GOOGLE_APPLICATION_CREDENTIALS") ? 1 : 0);
  return done >= needs.length ? "ready" : done ? "partial" : "none";
}

/** Servers worth exposing: configured ones plus the cross-platform and no-key servers. */
export const usable = (s: ServerInfo) => ["ready", "n/a"].includes(serverState(s));
