/**
 * Sự AI deployment settings.
 *
 * Every Sự AI behavior is opt-in through environment variables, so an
 * instance without them behaves exactly like upstream Paperclip.
 */

export type SuaiTokenQuotaPeriod = "lifetime" | "monthly";

function readList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function readPositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt((raw ?? "").trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readBool(raw: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes((raw ?? "").trim().toLowerCase());
}

/**
 * Adapter types that may be selected or executed. `null` means no
 * restriction (upstream behavior).
 */
export function suaiAllowedAdapterTypes(env: NodeJS.ProcessEnv = process.env): Set<string> | null {
  const list = readList(env.SUAI_ALLOWED_ADAPTERS);
  return list.length > 0 ? new Set(list) : null;
}

export function isSuaiAdapterTypeAllowed(type: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const allowed = suaiAllowedAdapterTypes(env);
  return allowed === null || allowed.has(type);
}

export interface SuaiTokenQuotaSettings {
  /** 0 disables the quota. */
  limit: number;
  period: SuaiTokenQuotaPeriod;
  exemptCompanyIds: Set<string>;
}

export function suaiTokenQuotaSettings(env: NodeJS.ProcessEnv = process.env): SuaiTokenQuotaSettings {
  const period = (env.SUAI_TOKEN_QUOTA_PERIOD ?? "").trim().toLowerCase() === "monthly" ? "monthly" : "lifetime";
  return {
    limit: readPositiveInt(env.SUAI_TOKEN_QUOTA, 0),
    period,
    exemptCompanyIds: new Set(readList(env.SUAI_TOKEN_QUOTA_EXEMPT_COMPANY_IDS)),
  };
}

export interface SuaiLlmSettings {
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  maxSteps: number;
  requestTimeoutMs: number;
}

export function suaiLlmSettings(env: NodeJS.ProcessEnv = process.env): SuaiLlmSettings {
  return {
    baseUrl: (env.SUAI_LLM_BASE_URL ?? "").trim().replace(/\/+$/, ""),
    apiKey: (env.SUAI_LLM_API_KEY ?? "").trim(),
    defaultModel: (env.SUAI_LLM_DEFAULT_MODEL ?? "").trim() || "auto",
    maxSteps: Math.max(1, Math.min(30, readPositiveInt(env.SUAI_LLM_MAX_STEPS, 10))),
    requestTimeoutMs: Math.max(10_000, readPositiveInt(env.SUAI_LLM_TIMEOUT_MS, 180_000)),
  };
}

export interface SuaiProvisioningSettings {
  enabled: boolean;
  templateDir: string;
}

export function suaiProvisioningSettings(env: NodeJS.ProcessEnv = process.env): SuaiProvisioningSettings {
  return {
    enabled: readBool(env.SUAI_AUTO_PROVISION_COMPANY),
    templateDir: (env.SUAI_TEMPLATE_DIR ?? "").trim() || "/app/suai/template",
  };
}

/** Base URL the in-process adapter uses to call this server's own API. */
export function suaiInternalApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.SUAI_INTERNAL_API_URL ?? "").trim();
  if (explicit) return explicit.replace(/\/+$/, "").replace(/\/api$/, "");
  const port = env.PAPERCLIP_LISTEN_PORT ?? env.PORT ?? "3100";
  return `http://127.0.0.1:${port}`;
}
