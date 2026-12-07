import { useQuery } from "@tanstack/react-query";
import { suaiApi } from "../api/suai";
import { useCompany } from "../context/CompanyContext";
import { cn } from "../lib/utils";

const SUAI_SITE = "https://suai.vn";

/** Sự AI logo: dark artwork on light theme, light artwork on dark theme. */
export function SuaiLogo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center", className)}>
      <img src="/suai/logo-dark.png" alt="Sự AI" className="h-full w-auto dark:hidden" />
      <img src="/suai/logo-light.png" alt="Sự AI" className="hidden h-full w-auto dark:block" />
    </span>
  );
}

function formatTokens(value: number): string {
  return value.toLocaleString("vi-VN");
}

function SuaiTokenQuotaMeter({ companyId }: { companyId: string }) {
  const { data, error } = useQuery({
    queryKey: ["suai", "token-quota", companyId],
    queryFn: () => suaiApi.tokenQuota(companyId),
    refetchInterval: 60_000,
  });
  if (error) {
    return <p className="text-xs text-destructive">Không tải được hạn mức token.</p>;
  }
  if (!data || !data.enabled) return null;
  const percent = data.limit > 0 ? Math.min(100, Math.round((data.used / data.limit) * 100)) : 0;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Token {data.period === "monthly" ? "tháng này" : "đã dùng"}</span>
        <span className={cn("tabular-nums", data.exceeded && "text-destructive")}>
          {formatTokens(data.used)} / {formatTokens(data.limit)}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", data.exceeded ? "bg-destructive" : "bg-primary")}
          style={{ width: `${percent}%` }}
        />
      </div>
      {data.exceeded ? (
        <p className="text-xs text-destructive">Đã hết hạn mức. Liên hệ Sự AI để được cấp thêm.</p>
      ) : null}
    </div>
  );
}

/** Sidebar card: Sự AI branding, owner avatar and the company token quota. */
export function SuaiSidebarCard() {
  const { selectedCompanyId } = useCompany();
  return (
    <div className="mx-2 mt-auto flex flex-col gap-3 rounded-lg border border-border p-3">
      <a href={SUAI_SITE} target="_blank" rel="noreferrer" className="flex items-center gap-3">
        <img src="/suai/avatar.jpg" alt="Sự AI" className="h-9 w-9 shrink-0 rounded-full object-cover" />
        <div className="flex min-w-0 flex-col">
          <SuaiLogo className="h-5" />
          <span className="truncate text-xs text-muted-foreground">Đào tạo AI thực chiến · suai.vn</span>
        </div>
      </a>
      {selectedCompanyId ? <SuaiTokenQuotaMeter companyId={selectedCompanyId} /> : null}
    </div>
  );
}

/** Header block for the sign-in page. */
export function SuaiAuthBrand() {
  return (
    <div className="mb-6 flex flex-col items-center gap-3 text-center">
      <img src="/suai/avatar.jpg" alt="Sự AI" className="h-16 w-16 rounded-full object-cover" />
      <SuaiLogo className="h-8" />
      <p className="text-sm text-muted-foreground">
        Sân tập công ty AI dành cho học viên{" "}
        <a href={SUAI_SITE} target="_blank" rel="noreferrer" className="underline">
          Sự AI
        </a>
      </p>
    </div>
  );
}
