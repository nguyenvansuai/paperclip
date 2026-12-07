import type { AdapterConfigFieldsProps, UIAdapterModule } from "../types";
import type { CreateConfigValues } from "../../components/AgentConfigForm";
import { configFieldsForSection } from "../config-sections";
import { Field, DraftInput } from "../../components/agent-config-primitives";

const inputClass =
  "w-full rounded-md border border-border px-2.5 py-1.5 bg-transparent outline-none text-sm font-mono placeholder:text-muted-foreground/40";

function SuaiLlmConfigFields({ section, isCreate, values, set, config, eff, mark }: AdapterConfigFieldsProps) {
  return configFieldsForSection(section, (
    <Field label="Model (FreeLLMAPI)" hint="Để trống hoặc 'auto' để máy chủ tự chọn model miễn phí phù hợp.">
      <DraftInput
        value={isCreate ? values!.model : eff("adapterConfig", "model", String(config.model ?? ""))}
        onCommit={(v) => (isCreate ? set!({ model: v }) : mark("adapterConfig", "model", v || undefined))}
        immediate
        className={inputClass}
        placeholder="auto"
      />
    </Field>
  ));
}

function buildSuaiLlmConfig(v: CreateConfigValues): Record<string, unknown> {
  return { model: v.model?.trim() || "auto", timeoutSec: 900 };
}

export const suaiLlmUIAdapter: UIAdapterModule = {
  type: "suai_llm",
  label: "Sự AI Agent (API)",
  parseStdoutLine: (line, ts) => [{ kind: "stdout", ts, text: line }],
  ConfigFields: SuaiLlmConfigFields,
  buildAdapterConfig: buildSuaiLlmConfig,
};
