import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Icons } from "@/components/icons";

export function SystemGuideDialog({ trigger }: { trigger?: ReactNode }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2 text-xs"
          >
            <Icons.help className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">使用說明</span>
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>CampusFlow 使用說明</DialogTitle>
          <DialogDescription>
            這套系統協助查找校務規定與規劃修課，但不會替代校方的正式審查或未經同意執行動作。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 text-sm leading-relaxed">
          <section>
            <h3 className="mb-1 font-semibold">怎麼開始</h3>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>
                選擇一個服務領域；這個動作只會協助分類，不會自動替你送出問題。
              </li>
              <li>
                在輸入框用自己的情況描述問題，按 Enter 送出，Shift+Enter
                可換行。
              </li>
              <li>回答若引用校務資料，可在工作區查看來源與適用學年度。</li>
            </ol>
            <p className="mt-2 text-muted-foreground">
              每則回答左上角的標籤就是它的依據狀態：
              <strong>已回答</strong>表示有引用到規章條文；
              <strong>未經 RAG 確認</strong>表示這是校務問題，但知識庫裡沒有可引用的條文，
              回答來自語言模型本身的認知；<strong>無規章依據</strong>表示問題不屬於校務查詢。
              後兩種都沒有條文依據，涉及學分、期限與申請流程時請向系辦或教務處查證。
            </p>
          </section>

          <section>
            <h3 className="mb-1 font-semibold">個人化選課</h3>
            <p className="text-muted-foreground">
              點選「我的修課資料」，閱讀資料使用說明並主動同意後，上傳校務系統匯出的
              「畢業資格審查個人詳細報表」PDF。系統會先去識別化與解析，必須由你預覽確認後，
              才會把必要摘要用於目前工作階段的選課回答。
            </p>
          </section>

          <section>
            <h3 className="mb-1 font-semibold">排課表</h3>
            <p className="text-muted-foreground">
              修課資料確認後，「我的修課資料」裡會出現「開始規劃選課」。
              課表是由程式計算的 —— 畢業缺口、是否修過、衝堂、學分上下限
              都由程式判定，不是語言模型心算的。每一門推薦課都看得到理由、
              來源與警告，也可以鎖定、移除或從候選清單換課，每次變更都會
              重新驗證一次。
            </p>
            <p className="mt-2 text-muted-foreground">
              兩件事必須先知道：目前的開課目錄只含電機系的開課班別，所以
              通識、共同必修、院必修與外語的課排不進來；而正式的先修、擋修
              與限修規則系統查不到，所以每一門課的先修都標成「尚待人工確認」——
              那不表示沒有先修條件。確認方案只是你自己的規劃紀錄，
              系統不會替你送出加退選。
            </p>
          </section>

          <section>
            <h3 className="mb-1 font-semibold">資料與隱私</h3>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>
                原始 PDF 只在伺服器記憶體中解析，不寫入硬碟、對話紀錄，
                也不會進入所有人共用的知識庫索引。
              </li>
              <li>
                姓名與學號不會被收進解析結果；LLM
                只會取得必要的修課摘要，不取得數值成績。
              </li>
              <li>
                每次回答時，系統只依你這一題的內容取出相關的摘要片段送給 LLM。
                例如問通識學分時，不會送出你的逐學期修課紀錄。
              </li>
              <li>
                排出來的課表方案與規劃條件也只在記憶體，跟著工作階段一起失效，
                不會寫進資料庫 —— 一份課表會明確列出你還缺哪些必修。
              </li>
              <li>
                待你確認的解析預覽保留 15
                分鐘；確認後的私人摘要以目前登入工作階段隔離，兩小時逾時、登出或手動刪除後失效。
              </li>
              <li>
                摘要失效不等於對話消失：你問過的問題與系統的回答會保留在對話紀錄中，
                需要移除時請刪除該對話。
              </li>
              <li>不同意上傳不影響一般校務問答。</li>
            </ul>
          </section>

          <section className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            <h3 className="mb-1 font-semibold">使用限制</h3>
            <p>
              這是學生自行開發的試用系統，<strong>不是校方正式系統</strong>
              ，也未連接 Portal、選課系統或任何校務 API。
              知識庫是依官方公開資料做的非官方整理。
            </p>
            <p className="mt-1">
              個人化結果是規劃參考，不是正式畢業資格審查。抵免、轉系、雙主修、輔系、特殊學籍與
              系必分類等情況，仍應向系辦或教務單位確認。
            </p>
            <p className="mt-1">
              文件配送相關畫面是流程模擬，學校沒有這項服務，系統也不會替你送出任何申請或簽核。
            </p>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
