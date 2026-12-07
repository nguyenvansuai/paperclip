import { api } from "./client";

export interface SuaiTokenQuota {
  enabled: boolean;
  limit: number;
  used: number;
  remaining: number | null;
  exceeded: boolean;
  period: "lifetime" | "monthly";
  periodStart: string | null;
}

export const suaiApi = {
  tokenQuota: (companyId: string) =>
    api.get<SuaiTokenQuota>(`/companies/${companyId}/suai/token-quota`),
};
