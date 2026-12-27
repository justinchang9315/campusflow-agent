import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Icons } from "@/components/icons";

function GuideSection({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Icons.help;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="cf-guide-card cf-inner-card">
      <h3 className="flex items-center gap-3 text-base font-bold">
        <span className="cf-inner-icon cf-inner-icon-teal">
          <Icon aria-hidden="true" />
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

export function SystemGuideDialog({ trigger }: { trigger?: ReactNode }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2 text-xs"
            aria-label="使用說明"
          >
            <Icons.help className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">使用說明</span>
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="cf-inner cf-inner-dialog cf-guide-dialog max-w-2xl">
        <DialogHeader className="cf-dialog-header cf-guide-header border-b">
          <DialogTitle className="cf-inner-heading">CampusFlow 使用說明</DialogTitle>
          <DialogDescription>
            查校務資料、看回答來源，或用自己的修課紀錄規劃課表。系統只會在你同意後執行需要授權的動作。
          </DialogDescription>
        </DialogHeader>

        <div
          className="cf-guide-body"
          role="region"
          tabIndex={0}
          aria-label="使用說明內容"
        >
          <GuideSection icon={Icons.listChecks} title="開始使用">
            <ol className="list-decimal space-y-2 ps-5">
              <li><strong>選擇服務領域。</strong> 卡片只協助分類，不會送出問題。</li>
              <li><strong>用自己的情況描述問題。</strong> 按 <kbd>Enter</kbd> 送出，按 <kbd>Shift + Enter</kbd> 換行。</li>
              <li><strong>查看回答。</strong> 若回答引用校務資料，可在工作區查看來源及適用學年度。</li>
            </ol>
          </GuideSection>

          <GuideSection icon={Icons.searchCode} title="如何看懂回答？">
            <dl className="space-y-2">
              <div className="rounded-lg bg-accent p-3">
                <dt className="font-semibold text-accent-foreground">已回答</dt>
                <dd>已完成回答。校務查詢可查看引用來源，課表規劃可查看計算結果與安排理由。</dd>
              </div>
              <div className="rounded-lg bg-background p-3">
                <dt className="font-semibold">未經 RAG 確認（LLM）</dt>
                <dd>這是校務問題，但目前找不到可引用的條文。回答來自 AI 模型本身的知識。</dd>
              </div>
              <div className="rounded-lg bg-background p-3">
                <dt className="font-semibold">無規章依據（LLM）</dt>
                <dd>問題不屬於校務查詢，因此沒有校務條文可引用。</dd>
              </div>
            </dl>
            <p>後兩種回答都沒有校務條文佐證。學分、期限或申請流程等重要事項，請向系辦或教務處確認。</p>
          </GuideSection>

          <GuideSection icon={Icons.fileUp} title="個人化選課">
            <ol className="list-decimal space-y-2 ps-5">
              <li>開啟「我的修課資料」，閱讀資料使用說明並主動勾選同意。</li>
              <li>上傳校務系統匯出的「畢業資格審查個人詳細報表」PDF。系統會解析並移除識別資訊。</li>
              <li>檢查預覽並確認後，系統才會用必要摘要提供個人化選課建議。</li>
            </ol>
            <p>上傳是自願的，一般校務問答不需要修課資料。</p>
          </GuideSection>

          <GuideSection icon={Icons.calendar} title="規劃課表">
            <ul className="list-disc space-y-2 ps-5">
              <li>確認修課資料後，點「開始規劃選課」。程式會檢查畢業缺口、是否修過、衝堂和學分上下限，並列出還缺哪些必修。</li>
              <li>查看推薦理由、來源與警告。你可以鎖定、移除或從候選清單換課，每次變更都會重新驗證。</li>
              <li>目錄目前只含電機系開課班別，通識、共同必修、院必修及外語無法排入。</li>
              <li>系統查不到正式先修、擋修與限修規則。看到「尚待人工確認」時，請查官方資料或問系辦。</li>
              <li>確認方案只會留下個人規劃紀錄，實際加退選請到校方系統辦理。</li>
            </ul>
          </GuideSection>

          <GuideSection icon={Icons.lock} title="資料與隱私">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="cf-guide-time">
                <strong className="block text-lg">15 分鐘</strong>
                待確認的解析預覽
              </div>
              <div className="cf-guide-time">
                <strong className="block text-lg">2 小時</strong>
                確認後私人摘要的初始期限
              </div>
            </div>
            <ul className="list-disc space-y-2 ps-5">
              <li>原始 PDF 只在伺服器記憶體解析，不寫入硬碟、對話紀錄或共用知識庫索引。</li>
              <li>解析結果不含姓名與學號。AI 模型每次只收到與問題相關的必要摘要片段，內容不含數值成績。若使用校外模型，相關片段可能傳給該模型。例如，問通識學分時不會送出逐學期紀錄。</li>
              <li>課表方案存在伺服器記憶體。學分目標、避開時段等規劃條件儲存在資料庫，並與個人工作階段綁定。</li>
              <li>私人摘要依登入工作階段隔離，逾時、登出或手動刪除後失效。畫面允許時，可手動延長 1 小時，單次工作階段上限 8 小時。</li>
              <li>摘要失效後，問題與回答仍留在對話紀錄。需要移除時，請刪除該對話。</li>
            </ul>
            <div className="mt-3 space-y-1.5 border-t pt-3">
              <p className="font-medium">各項資料存多久</p>
              <ul className="list-disc space-y-1 ps-5">
                <li>上傳預覽 15 分鐘；修課摘要與課表草稿閒置 2 小時、最長 8 小時，伺服器重啟一律清除。</li>
                <li>登入階段 7 天。</li>
                <li>帳號、對話與執行紀錄保留到你自己刪除，或試用結束後整個資料庫銷毀。</li>
              </ul>
              <p className="font-medium pt-1">你可以自己刪掉的</p>
              <ul className="list-disc space-y-1 ps-5">
                <li>單一對話 —— 對話列表上的刪除鈕，會連同底下的執行紀錄一起刪。</li>
                <li>修課摘要 —— 本對話框的「清除我的資料」。</li>
                <li>整個帳號 —— 側邊欄最下方的「刪除我的帳號」，需再次輸入密碼，無法復原。</li>
              </ul>
              <p className="pt-1 text-muted-foreground">
                刪不掉的：伺服器日誌（不含問題內容與修課資料）、已經做好的資料庫備份，
                以及先前送到校外模型供應商的內容。完整說明見開發者提供的《資料保存說明》。
              </p>
            </div>
          </GuideSection>

          <section className="cf-guide-card cf-inner-warning">
            <h3 className="flex items-center gap-2 text-base font-bold">
              <Icons.alert aria-hidden="true" className="h-5 w-5 shrink-0" />
              使用限制
            </h3>
            <p>CampusFlow 是學生自行開發的試用系統，並非校方正式系統，也未連接 Portal、選課系統或任何校務 API。知識庫由官方公開資料整理，屬非官方內容。</p>
            <p>個人化結果僅供規劃參考。正式畢業資格審查，以及抵免、轉系、雙主修、輔系、特殊學籍和系必分類等情況，請向系辦或教務單位確認。</p>
            <p>文件配送畫面僅供流程模擬，學校沒有這項服務，系統也不會送出任何申請或簽核。</p>
          </section>
        </div>

        <div className="cf-guide-footer border-t">
          <DialogClose asChild>
            <Button className="cf-inner-cta">我知道了</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
