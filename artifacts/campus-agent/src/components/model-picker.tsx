/**
 * 讓同學自己選這一則問題要用哪一家的模型。
 *
 * 三件事是刻意的：
 *
 *   - 不可用的選項**顯示出來但不能點**，並且寫出原因。藏起來的話，同學會
 *     以為系統只有一個模型，我們也少掉一個解釋「為什麼不能用」的機會。
 *   - 選到校外模型時一定顯示資料會送到哪裡。那是他自己的修課摘要，去向
 *     不該藏在設定檔裡。
 *   - 付費模型顯示剩餘次數。按到被擋才知道有上限，比事先講清楚差得多。
 *
 * 伺服器才是權威：這裡顯示的可用性、理由與剩餘次數全部來自 /models，
 * 前端不自己推論。選了不能用的模型時伺服器會回 409 而不是悄悄換掉 ——
 * 所以這個元件的任務是「不要讓人選到那一步」，不是代替伺服器判斷。
 */
import { useEffect, useState } from "react";
import {
  useListModelProviders,
  type ModelProviderStatus,
} from "@workspace/api-client-react";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "campusflow.modelProvider";

export type ModelPicker = {
  /** null = 跟隨伺服器預設 */
  provider: string | null;
  setProvider: (next: string | null) => void;
  providers: ModelProviderStatus[];
  selected: ModelProviderStatus | undefined;
  /** 先前選的模型變成不可用而被退回預設時的說明 */
  droppedReason: string | null;
  paidRunsPerDay: number;
  paidRunsUsed: number;
};

export function useModelPicker(): ModelPicker {
  const { data } = useListModelProviders();
  const [provider, setProviderState] = useState<string | null>(() =>
    typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY),
  );
  const [droppedReason, setDroppedReason] = useState<string | null>(null);

  const providers = data?.providers ?? [];

  const setProvider = (next: string | null) => {
    setProviderState(next);
    setDroppedReason(null);
    if (typeof window === "undefined") return;
    if (next) window.localStorage.setItem(STORAGE_KEY, next);
    else window.localStorage.removeItem(STORAGE_KEY);
  };

  /**
   * 上次選的模型現在不能用了（例如索引被換掉、金鑰被移除）→ 退回伺服器
   * 預設，但要講出來。靜靜地換掉等於讓同學以為自己還在用原本那個模型。
   */
  useEffect(() => {
    if (!provider || providers.length === 0) return;
    const status = providers.find((item) => item.provider === provider);
    if (status?.available) return;

    setProviderState(null);
    window.localStorage.removeItem(STORAGE_KEY);
    setDroppedReason(
      status?.unavailableReason ?? `先前選的「${provider}」已不在可用清單裡。`,
    );
  }, [provider, providers]);

  const selected = providers.find((item) =>
    provider ? item.provider === provider : item.isDefault,
  );

  return {
    provider,
    setProvider,
    providers,
    selected,
    droppedReason,
    paidRunsPerDay: data?.paidRunsPerDay ?? 0,
    paidRunsUsed: data?.paidRunsUsed ?? 0,
  };
}

export function ModelPickerBar({
  picker,
  disabled = false,
}: {
  picker: ModelPicker;
  disabled?: boolean;
}) {
  const {
    providers,
    provider,
    setProvider,
    selected,
    droppedReason,
    paidRunsPerDay,
    paidRunsUsed,
  } = picker;

  if (providers.length === 0) return null;

  const remaining = Math.max(paidRunsPerDay - paidRunsUsed, 0);
  const unavailable = providers.filter((item) => !item.available);

  return (
    <div className="cf-model-picker mb-2 space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold">回答用的模型</span>

        {providers.map((item) => {
          const active = provider ? provider === item.provider : item.isDefault;
          return (
            <button
              key={item.provider}
              type="button"
              aria-pressed={active}
              disabled={disabled || !item.available}
              // 點目前的預設 = 回到「跟隨伺服器預設」，不必另外做一顆重設按鈕
              onClick={() => setProvider(item.isDefault && active ? null : item.provider)}
              title={item.available ? item.privacyNote : (item.unavailableReason ?? "")}
              className={cn(
                "cf-inner-chip rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground transition-colors",
                item.available && "hover:border-primary/40 hover:text-foreground",
                active && "border-primary bg-primary/5 text-primary",
                !item.available && "cursor-not-allowed opacity-45",
              )}
            >
              {item.label}
              {item.isDefault && "（預設）"}
              {item.external && " · 校外"}
            </button>
          );
        })}
      </div>

      {selected && (
        <p className="text-[11px] text-muted-foreground">
          {selected.chatModel}　{selected.privacyNote}
          {selected.external && paidRunsPerDay > 0 && (
            <span className={cn(remaining === 0 && "text-destructive")}>
              　付費模型今天還可以問 {remaining} 次。
            </span>
          )}
        </p>
      )}

      {unavailable.map((item) => (
        <p key={item.provider} className="text-[11px] text-muted-foreground/80">
          {item.label}目前不能選：{item.unavailableReason}
        </p>
      ))}

      {droppedReason && (
        <p className="text-[11px] text-amber-600 dark:text-amber-500">
          已改用預設模型：{droppedReason}
        </p>
      )}
    </div>
  );
}
