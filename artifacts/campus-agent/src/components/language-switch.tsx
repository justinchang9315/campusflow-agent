/**
 * 回答語言的切換。**介面不跟著換。**
 *
 * 這顆按鈕原本寫成「介面與回答」，那是假的 —— 前端一行 i18n 都沒有，
 * 切到 EN 之後整個介面仍然是中文。封測期間沒有人在旁邊解釋，一個
 * 說會換介面卻沒換的開關，會讓同學以為是壞了而不是沒做。
 *
 * 所以標示縮到真的做到的範圍：換的是 Agent 回答的語言
 * （校務問答、開課查詢、無依據與未驗證的提示，見 api-server/src/lib/i18n.ts）。
 * 介面 i18n 不在封測範圍內，見封測待辦清單第 6 項。
 *
 * 存在伺服器而不是 localStorage：同學換裝置、或在系上電腦登入，拿到的仍是
 * 自己設定的語言。模型選擇（model-picker.tsx）是存在瀏覽器的，因為那是
 * 「這次想用哪一家」的臨時決定，兩者性質不同。
 *
 * 切換成功後要讓 /auth/me 失效並重抓：語言是從 user 物件讀的，不重抓的話
 * 介面會停在舊語言，但下一則回答已經換語言了 —— 那種半套狀態最難懂。
 */
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCurrentUserQueryKey,
  useGetCurrentUser,
  useUpdateLanguage,
  type Language,
} from "@workspace/api-client-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const OPTIONS: Array<{ value: Language; label: string; title: string }> = [
  { value: "zh-TW", label: "中文", title: "Agent 用繁體中文回答（介面固定為中文）" },
  { value: "en", label: "EN", title: "Agent answers in English (the interface stays in Chinese)" },
];

export function LanguageSwitch({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const { data: user } = useGetCurrentUser();
  const update = useUpdateLanguage();
  const current: Language = user?.language ?? "zh-TW";

  const choose = async (language: Language) => {
    if (language === current || update.isPending) return;
    try {
      await update.mutateAsync({ data: { language } });
      await queryClient.invalidateQueries({ queryKey: getGetCurrentUserQueryKey() });
    } catch {
      // 失敗時不要讓按鈕停在新語言：user 沒重抓，current 仍是舊值，畫面
      // 自然會彈回去，提示訊息用目前這個語言講。
      toast.error(current === "en" ? "Could not switch language. Please try again." : "切換語言失敗，請稍後再試");
    }
  };

  return (
    <div
      className={cn("inline-flex items-center gap-0.5 rounded-md border p-0.5", className)}
      title={current === "en" ? "Answer language" : "回答語言"}
      role="group"
      aria-label={current === "en" ? "Answer language" : "回答語言"}
    >
      {OPTIONS.map((option) => (
        <Button
          key={option.value}
          size="sm"
          variant={option.value === current ? "secondary" : "ghost"}
          className="h-7 px-2 text-xs"
          disabled={update.isPending}
          aria-pressed={option.value === current}
          title={option.title}
          onClick={() => void choose(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}
