import fs from "node:fs/promises";
import path from "node:path";
import {
  joinPromptSections,
  selectPaperclipPromptSections,
} from "@paperclipai/adapter-utils/server-utils";
import type { AdapterExecutionContext, AdapterExecutionResult } from "../types.js";
import { asNumber, asString, parseObject } from "../utils.js";
import { suaiInternalApiBaseUrl, suaiLlmSettings } from "../../services/suai-config.js";

/**
 * Sự AI API agent.
 *
 * Runs an agent entirely through an OpenAI-compatible chat API (FreeLLMAPI).
 * No local process, shell, or file system tool is ever started: the model can
 * only act through the narrow Paperclip task tools defined below, each of which
 * calls this server's own REST API with the run-scoped agent token.
 */

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: ToolCall[] };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

interface TokenQuotaStatus {
  enabled: boolean;
  limit: number;
  used: number;
  remaining: number | null;
  exceeded: boolean;
  period: string;
}

const MAX_TOOL_RESULT_CHARS = 12_000;
const QUOTA_EXCEEDED_CODE = "suai_token_quota_exceeded";

const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_task",
      description: "Read a task (issue): status, title, description, parent and goal context, and comment cursor.",
      parameters: {
        type: "object",
        properties: { issueId: { type: "string", description: "Task id (UUID)." } },
        required: ["issueId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_comments",
      description: "List the comment thread of a task, oldest first.",
      parameters: {
        type: "object",
        properties: { issueId: { type: "string" } },
        required: ["issueId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_my_inbox",
      description: "List the tasks currently assigned to you.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "checkout_task",
      description: "Take ownership of a task before working on it. Required before changing its status.",
      parameters: {
        type: "object",
        properties: { issueId: { type: "string" } },
        required: ["issueId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "post_comment",
      description: "Post a markdown comment on a task. Use it to deliver results and progress.",
      parameters: {
        type: "object",
        properties: {
          issueId: { type: "string" },
          body: { type: "string", description: "Markdown comment text." },
        },
        required: ["issueId", "body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_task",
      description: "Change a task's status (todo, in_progress, in_review, blocked, done, cancelled), optionally with a comment.",
      parameters: {
        type: "object",
        properties: {
          issueId: { type: "string" },
          status: { type: "string", enum: ["todo", "in_progress", "in_review", "blocked", "done", "cancelled"] },
          comment: { type: "string" },
        },
        required: ["issueId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_document",
      description: "Create or replace a markdown document (for example a plan or report) attached to a task.",
      parameters: {
        type: "object",
        properties: {
          issueId: { type: "string" },
          key: { type: "string", description: "Lowercase key such as plan or report." },
          title: { type: "string" },
          body: { type: "string" },
        },
        required: ["issueId", "key", "title", "body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_agents",
      description: "List the agents (AI employees) in your company with their ids, names, roles and titles.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "create_subtask",
      description: "Delegate work: create a task, optionally assigned to another agent, under a parent task.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          assigneeAgentId: { type: "string", description: "Agent id from list_agents." },
          parentId: { type: "string", description: "Parent task id. Defaults to the current task." },
        },
        required: ["title", "description"],
      },
    },
  },
] as const;

function truncate(text: string, max = MAX_TOOL_RESULT_CHARS): string {
  return text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]` : text;
}

/** Rough token estimate when the provider does not report usage. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

function messagesText(messages: ChatMessage[]): string {
  return messages
    .map((message) => {
      if (message.role === "assistant") {
        return `${message.content ?? ""}${JSON.stringify(message.tool_calls ?? [])}`;
      }
      return message.content;
    })
    .join("\n");
}

async function readAgentInstructions(config: Record<string, unknown>): Promise<string> {
  const filePath = asString(config.instructionsFilePath, "");
  if (filePath && path.isAbsolute(filePath)) {
    try {
      return (await fs.readFile(filePath, "utf8")).trim();
    } catch {
      // Fall back to the prompt template below.
    }
  }
  return asString(config.promptTemplate, "").trim();
}

function currentIssueId(context: Record<string, unknown>): string | null {
  const direct = asString(context.issueId, "") || asString(context.taskId, "");
  if (direct) return direct;
  const wake = parseObject(context.paperclipWake);
  const issue = parseObject(wake.issue);
  return asString(issue.id, "") || null;
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const { runId, agent, config, context, onLog, authToken, signal } = ctx;
  const settings = suaiLlmSettings();
  const apiBase = suaiInternalApiBaseUrl();
  const model = asString(config.model, "") || settings.defaultModel;
  const maxSteps = Math.max(1, Math.min(30, asNumber(config.maxSteps, settings.maxSteps)));
  const issueId = currentIssueId(context);

  const log = (line: string) => onLog("stdout", `${line}\n`);

  if (!settings.baseUrl || !settings.apiKey) {
    return {
      exitCode: 1, signal: null, timedOut: false,
      errorCode: "suai_llm_not_configured",
      errorMessage: "SUAI_LLM_BASE_URL and SUAI_LLM_API_KEY must be set on the server.",
    };
  }
  if (!authToken) {
    return {
      exitCode: 1, signal: null, timedOut: false,
      errorCode: "suai_llm_missing_agent_token",
      errorMessage: "The server did not issue an agent token for this run (check PAPERCLIP_AGENT_JWT_SECRET).",
    };
  }

  async function paperclip(method: string, route: string, body?: unknown): Promise<{ status: number; text: string }> {
    const res = await fetch(`${apiBase}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${authToken}`,
        "x-paperclip-run-id": runId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
    return { status: res.status, text: await res.text() };
  }

  async function readQuota(): Promise<TokenQuotaStatus | null> {
    try {
      const res = await paperclip("GET", `/api/companies/${agent.companyId}/suai/token-quota`);
      if (res.status !== 200) return null;
      return JSON.parse(res.text) as TokenQuotaStatus;
    } catch {
      return null;
    }
  }

  ctx.onDispatch?.();

  const quota = await readQuota();
  if (quota?.enabled && quota.exceeded) {
    await log(`[suai] Token quota exhausted: ${quota.used}/${quota.limit} tokens (${quota.period}).`);
    if (issueId) {
      // Explain once, then release the task (back to todo, unassigned) so the
      // run leaves a valid disposition and recovery does not wake this agent
      // again for the same task.
      const current = await paperclip("GET", `/api/issues/${issueId}`).catch(() => null);
      const assignee = current?.status === 200 ? asString(parseObject(JSON.parse(current.text)).assigneeAgentId, "") : "";
      if (assignee === agent.id) {
        const body = `⚠️ Công ty đã dùng hết hạn mức **${quota.limit.toLocaleString("vi-VN")} token**. Agent tạm dừng, task được trả về chưa giao. Liên hệ Sự AI để được cấp thêm.`;
        await paperclip("POST", `/api/issues/${issueId}/comments`, { body }).catch(() => undefined);
        await paperclip("POST", `/api/issues/${issueId}/release`).catch(() => undefined);
      }
    }
    return {
      exitCode: 0, signal: null, timedOut: false,
      summary: "Token quota exhausted",
      errorCode: QUOTA_EXCEEDED_CODE,
      usage: { inputTokens: 0, outputTokens: 0 },
      usageBasis: "per_run",
    };
  }
  const remainingAtStart = quota?.enabled && quota.remaining !== null ? quota.remaining : null;

  const instructions = await readAgentInstructions(config);
  const sections = selectPaperclipPromptSections(context, {
    resumedSession: false,
    includeCommunicationGuidance: false,
  });
  const systemPrompt = joinPromptSections([
    `You are "${agent.name}", an AI employee inside a Paperclip company. Your agent id is ${agent.id} and your company id is ${agent.companyId}.`,
    instructions,
    [
      "## How you work",
      "- You have no computer, shell or files. You act only through the provided tools.",
      "- Before changing a task's status, call checkout_task on it.",
      "- Deliver results as a task comment (post_comment) or a task document (save_document), then set the status (update_task): done when finished, blocked with a reason when you cannot continue.",
      "- Delegate with create_subtask when another agent is better suited; use list_agents to find them.",
      "- Be concise. Write in Vietnamese unless the task is written in another language.",
      "- When you are finished, reply with a short final summary and no tool calls.",
    ].join("\n"),
  ]);
  const userPrompt = joinPromptSections([
    sections.wakePrompt,
    sections.taskContextNote,
    issueId ? `Current task id: ${issueId}` : "No specific task was given. Check your inbox with get_my_inbox.",
  ]) || "Check your inbox with get_my_inbox and work on your assigned tasks.";

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ];

  let inputTokens = 0;
  let outputTokens = 0;
  let servedModel = model;
  let finalText = "";

  async function runTool(call: ToolCall): Promise<string> {
    let args: Record<string, unknown> = {};
    try {
      args = parseObject(JSON.parse(call.function.arguments || "{}"));
    } catch {
      return "Error: tool arguments were not valid JSON.";
    }
    const id = (key: string) => encodeURIComponent(asString(args[key], ""));
    let res: { status: number; text: string };
    switch (call.function.name) {
      case "get_task":
        res = await paperclip("GET", `/api/issues/${id("issueId")}/heartbeat-context`);
        break;
      case "list_comments":
        res = await paperclip("GET", `/api/issues/${id("issueId")}/comments?order=asc`);
        break;
      case "get_my_inbox":
        res = await paperclip("GET", "/api/agents/me/inbox-lite");
        break;
      case "checkout_task":
        res = await paperclip("POST", `/api/issues/${id("issueId")}/checkout`, {
          agentId: agent.id,
          expectedStatuses: ["todo", "backlog", "blocked", "in_review", "in_progress"],
        });
        break;
      case "post_comment":
        res = await paperclip("POST", `/api/issues/${id("issueId")}/comments`, { body: asString(args.body, "") });
        break;
      case "update_task": {
        const patch: Record<string, unknown> = {};
        if (asString(args.status, "")) patch.status = asString(args.status, "");
        if (asString(args.comment, "")) patch.comment = asString(args.comment, "");
        res = await paperclip("PATCH", `/api/issues/${id("issueId")}`, patch);
        break;
      }
      case "save_document":
        res = await paperclip("PUT", `/api/issues/${id("issueId")}/documents/${id("key")}`, {
          title: asString(args.title, ""),
          format: "markdown",
          body: asString(args.body, ""),
          baseRevisionId: null,
        });
        if (res.status === 409) {
          const current = await paperclip("GET", `/api/issues/${id("issueId")}/documents/${id("key")}`);
          const latest = current.status === 200 ? asString(parseObject(JSON.parse(current.text)).latestRevisionId, "") : "";
          res = await paperclip("PUT", `/api/issues/${id("issueId")}/documents/${id("key")}`, {
            title: asString(args.title, ""),
            format: "markdown",
            body: asString(args.body, ""),
            baseRevisionId: latest || null,
          });
        }
        break;
      case "list_agents": {
        res = await paperclip("GET", `/api/companies/${agent.companyId}/agents`);
        if (res.status === 200) {
          try {
            const rows = JSON.parse(res.text) as Array<Record<string, unknown>>;
            res = {
              status: 200,
              text: JSON.stringify(rows.map((row) => ({
                id: row.id, name: row.name, role: row.role, title: row.title, status: row.status, reportsTo: row.reportsTo,
              }))),
            };
          } catch {
            // Return the raw body below.
          }
        }
        break;
      }
      case "create_subtask": {
        const payload: Record<string, unknown> = {
          title: asString(args.title, ""),
          description: asString(args.description, ""),
          status: "todo",
        };
        const assignee = asString(args.assigneeAgentId, "");
        if (assignee) payload.assigneeAgentId = assignee;
        const parentId = asString(args.parentId, "") || issueId;
        if (parentId) payload.parentId = parentId;
        res = await paperclip("POST", `/api/companies/${agent.companyId}/issues`, payload);
        break;
      }
      default:
        return `Error: unknown tool ${call.function.name}.`;
    }
    return truncate(`HTTP ${res.status}\n${res.text}`);
  }

  for (let step = 0; step < maxSteps; step += 1) {
    if (signal?.aborted) {
      return {
        exitCode: null, signal: "SIGTERM", timedOut: false, errorMessage: "Cancelled",
        usage: { inputTokens, outputTokens }, usageBasis: "per_run",
      };
    }
    if (remainingAtStart !== null && inputTokens + outputTokens >= remainingAtStart) {
      await log("[suai] Token quota reached during this run; stopping.");
      finalText = finalText || "Dừng vì đã chạm hạn mức token.";
      break;
    }

    await log(`[suai] Step ${step + 1}: calling ${model}`);
    const requestBody = { model, messages, tools: TOOL_DEFINITIONS, tool_choice: "auto" };
    const timeout = AbortSignal.timeout(settings.requestTimeoutMs);
    let response: Response;
    try {
      response = await fetch(`${settings.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${settings.apiKey}` },
        body: JSON.stringify(requestBody),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      return {
        exitCode: 1, signal: null, timedOut: timeout.aborted,
        errorCode: "suai_llm_request_failed",
        errorMessage: `LLM request failed: ${err instanceof Error ? err.message : String(err)}`,
        usage: { inputTokens, outputTokens }, usageBasis: "per_run",
      };
    }
    const raw = await response.text();
    if (!response.ok) {
      await log(`[suai] LLM HTTP ${response.status}: ${truncate(raw, 500)}`);
      return {
        exitCode: 1, signal: null, timedOut: false,
        errorCode: "suai_llm_http_error",
        errorMessage: `LLM returned HTTP ${response.status}`,
        usage: { inputTokens, outputTokens }, usageBasis: "per_run",
      };
    }
    let data: ChatCompletionResponse;
    try {
      data = JSON.parse(raw) as ChatCompletionResponse;
    } catch {
      return {
        exitCode: 1, signal: null, timedOut: false,
        errorCode: "suai_llm_invalid_response",
        errorMessage: "LLM response was not JSON",
        usage: { inputTokens, outputTokens }, usageBasis: "per_run",
      };
    }
    const routedVia = response.headers.get("x-routed-via");
    servedModel = routedVia || data.model || servedModel;
    const message = data.choices?.[0]?.message ?? {};
    const content = asString(message.content, "");
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

    const reportedInput = data.usage?.prompt_tokens;
    const reportedOutput = data.usage?.completion_tokens;
    if (typeof reportedInput === "number" || typeof reportedOutput === "number") {
      inputTokens += Math.max(0, reportedInput ?? 0);
      outputTokens += Math.max(0, reportedOutput ?? 0);
    } else {
      inputTokens += estimateTokens(messagesText(messages));
      outputTokens += estimateTokens(content + JSON.stringify(toolCalls));
    }

    if (content) await log(content);
    if (toolCalls.length === 0) {
      finalText = content;
      break;
    }
    messages.push({ role: "assistant", content: content || null, tool_calls: toolCalls });
    for (const call of toolCalls) {
      await log(`[suai] tool ${call.function.name} ${truncate(call.function.arguments ?? "", 300)}`);
      let result: string;
      try {
        result = await runTool(call);
      } catch (err) {
        result = `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
      await log(`[suai] → ${truncate(result, 300)}`);
      messages.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }

  await log(`[suai] Tokens this run: ${inputTokens} in / ${outputTokens} out (${servedModel})`);
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    summary: truncate(finalText || "Run finished", 2_000),
    usage: { inputTokens, outputTokens },
    usageBasis: "per_run",
    provider: "freellmapi",
    biller: "freellmapi",
    model: servedModel,
    billingType: "api",
    costUsd: 0,
    costStatus: "reported",
    resultJson: { summary: finalText },
  };
}
