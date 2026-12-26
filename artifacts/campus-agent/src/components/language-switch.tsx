/**
 * 介面與回答共用的語言切換。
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
  { value: "zh-TW", label: "中文", title: "介面與回答都用繁體中文" },
  { value: "en", label: "EN", title: "Interface and answers in English" },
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
      role="group"
      aria-label={current === "en" ? "Language" : "語言"}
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
