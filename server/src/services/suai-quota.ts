import { and, eq, gte, sql } from "drizzle-orm";
import { costEvents, type Db } from "@paperclipai/db";
import { suaiTokenQuotaSettings, type SuaiTokenQuotaPeriod } from "./suai-config.js";

export interface SuaiTokenQuotaStatus {
  enabled: boolean;
  limit: number;
  used: number;
  remaining: number | null;
  exceeded: boolean;
  period: SuaiTokenQuotaPeriod;
  periodStart: string | null;
}

function periodStart(period: SuaiTokenQuotaPeriod, now: Date): Date | null {
  if (period !== "monthly") return null;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Tokens a company has used, from the recorded cost ledger. Independent of
 * the USD budgets: this counts input, cached input and output tokens.
 */
export async function suaiCompanyTokenQuota(db: Db, companyId: string, now = new Date()): Promise<SuaiTokenQuotaStatus> {
  const settings = suaiTokenQuotaSettings();
  const start = periodStart(settings.period, now);
  const enabled = settings.limit > 0 && !settings.exemptCompanyIds.has(companyId);
  const conditions = [eq(costEvents.companyId, companyId)];
  if (start) conditions.push(gte(costEvents.occurredAt, start));
  const [row] = await db
    .select({
      used: sql<string>`coalesce(sum(${costEvents.inputTokens} + ${costEvents.cachedInputTokens} + ${costEvents.outputTokens}), 0)::text`,
    })
    .from(costEvents)
    .where(and(...conditions));
  const used = Number(row?.used ?? 0);
  return {
    enabled,
    limit: settings.limit,
    used,
    remaining: enabled ? Math.max(0, settings.limit - used) : null,
    exceeded: enabled && used >= settings.limit,
    period: settings.period,
    periodStart: start ? start.toISOString() : null,
  };
}
