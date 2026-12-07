import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
  ServerAdapterModule,
} from "../types.js";
import { suaiLlmSettings } from "../../services/suai-config.js";
import { execute } from "./execute.js";

export const SUAI_LLM_ADAPTER_TYPE = "suai_llm";

async function listModels(): Promise<{ id: string; label: string }[]> {
  const settings = suaiLlmSettings();
  const fallback = [{ id: settings.defaultModel, label: `${settings.defaultModel} (mặc định)` }];
  if (!settings.baseUrl || !settings.apiKey) return fallback;
  try {
    const res = await fetch(`${settings.baseUrl}/models`, {
      headers: { authorization: `Bearer ${settings.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return fallback;
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const ids = (body.data ?? [])
      .map((entry) => (typeof entry.id === "string" ? entry.id : ""))
      .filter((id) => id.length > 0);
    const unique = Array.from(new Set([settings.defaultModel, ...ids]));
    return unique.map((id) => ({ id, label: id === settings.defaultModel ? `${id} (mặc định)` : id }));
  } catch {
    return fallback;
  }
}

async function testEnvironment(ctx: AdapterEnvironmentTestContext): Promise<AdapterEnvironmentTestResult> {
  const settings = suaiLlmSettings();
  const checks: AdapterEnvironmentCheck[] = [];
  if (!settings.baseUrl || !settings.apiKey) {
    checks.push({
      code: "suai_llm_not_configured",
      level: "error",
      message: "Máy chủ chưa cấu hình SUAI_LLM_BASE_URL / SUAI_LLM_API_KEY.",
    });
  } else {
    try {
      const res = await fetch(`${settings.baseUrl}/models`, {
        headers: { authorization: `Bearer ${settings.apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      checks.push(res.ok
        ? { code: "suai_llm_reachable", level: "info", message: "Kết nối FreeLLMAPI OK." }
        : { code: "suai_llm_http_error", level: "error", message: `FreeLLMAPI trả về HTTP ${res.status}.` });
    } catch (err) {
      checks.push({
        code: "suai_llm_unreachable",
        level: "error",
        message: `Không kết nối được FreeLLMAPI: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  return {
    adapterType: ctx.adapterType,
    status: checks.some((check) => check.level === "error") ? "fail" : "pass",
    checks,
    testedAt: new Date().toISOString(),
  };
}

export const suaiLlmAdapter: ServerAdapterModule = {
  type: SUAI_LLM_ADAPTER_TYPE,
  execute,
  testEnvironment,
  supportsLocalAgentJwt: true,
  models: [],
  listModels,
  agentConfigurationDoc: `# suai_llm agent configuration

Adapter: suai_llm (Sự AI API agent through FreeLLMAPI)

Core fields:
- model (string, optional): model id, default from SUAI_LLM_DEFAULT_MODEL ("auto")
- maxSteps (number, optional): maximum tool-calling rounds per run
- timeoutSec (number, optional): run timeout in seconds
`,
};
