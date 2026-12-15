# AI-Stack 操作流程

這份指南適合用 AI-Stack 執行 Python 分析、GPU 訓練、推論或批次實驗。畫面名稱、可用映像、資源配額與使用期限由各機構設定。本文用 `gpu.example.org`、`31234` 和 `/mnt/workspace` 示範，操作時請依平台「服務資訊」與實際掛載路徑替換。

- [帳號與專案](#帳號與專案)
- [儲存與容器](#儲存與容器)
- [SSH 與 SCP](#ssh-與-scp)
- [驗證環境與執行](#驗證環境與執行)
- [本地 LLM 推論](#本地-llm-推論)
- [讓 CampusFlow 使用 H200](#讓-campusflow-使用-h200)
- [備份與續跑](#備份與續跑)
- [常見問題](#常見問題)

## 帳號與專案

1. 從機構公告或核准信確認入口、登入方式與網路要求。元智使用者可從校方算力申請頁取得最新版須知及教學。 [元智大學 AI 中心算力申請](https://ai.yzu.edu.tw/index.php/tw/ai-03)
2. 登入後查看「專案列表」。已有核准專案就進入該專案。若尚無專案，請由申請人依核准信建立專案或由專案管理者加入成員。
3. 記下專案的結束時間、CPU／RAM／GPU 配額、儲存容量及可用映像。容器可選的資源以專案額度為準。

## 儲存與容器

### 建立持久儲存

1. 進入「儲存管理」建立儲存裝置。名稱可用 `research01`，權限依需求選個人或專案成員讀寫。
2. 等狀態變為「可用／Available」，再建立容器。也可以選已有且有權存取的儲存裝置。

### 建立並掛載容器

1. 進入「容器管理 → 容器列表 → 建立」。選開始／結束時間、運算規格和映像。一般資料處理先用 CPU。GPU 工作優先選含所需框架的映像，並核對 Python 與 CUDA 版本。
2. 在「進階設定」啟用**掛載儲存裝置**，選剛建立的平台儲存。若畫面已有獨立的 `/mnt/` 前綴，只在欄位填 `workspace`，最後的容器路徑是 `/mnt/workspace`。
3. 「掛載外部儲存裝置」是另一個選項，依管理員提供的外部來源使用。以元智介面為例，從「儲存管理」建立的裝置使用一般掛載，可在容器詳細資料的「內部掛載」查看。
4. 使用 JupyterLab 時，可把掛載點設為預設工作目錄。共享記憶體按工作負載需求調整，設定前查看畫面顯示的剩餘系統 RAM。
5. 等容器成為「執行中／Running」，到「服務資訊」取得最新 SSH 主機、帳號與連接埠。

## SSH 與 SCP

### 登入｜筆電 PowerShell

把前三行改成目前容器「服務資訊」的值。變數只存在於目前 PowerShell 視窗，另開視窗時要重新設定。

~~~powershell
$stackHostName = "gpu.example.org"
$stackUser = "root"
$stackPort = 31234
$stackTarget = "$stackUser@$stackHostName"
ssh -p $stackPort $stackTarget
~~~

首次連線依平台提供的資訊核對主機指紋，再登入。提示符通常會從 `PS C:\...` 變成容器的 `user@container:~$` 或 `root@container:~#`。

### 檢查掛載｜SSH 容器 Bash

確認 `findmnt` 顯示的目標正是 `/mnt/workspace`。如果沒有顯示掛載來源，先回平台檢查設定，再上傳資料。

~~~bash
findmnt --mountpoint /mnt/workspace && df -hT /mnt/workspace && mkdir -p /mnt/workspace/project/{incoming,src,data,runs,envs}
~~~

在掛載區保留原始碼、資料、環境設定、模型權重及日誌。分開管理程式和資料，只傳送這次工作所需且獲准上傳的檔案。

### 上傳與下載｜筆電 PowerShell

在另一個**本機 PowerShell** 視窗設定好連線變數，切到上傳檔案所在的資料夾。以下以上傳已準備好的 `job.tgz`、下載名為 `smoke.log` 的結果為例。SSH 的連接埠參數是小寫 `-p`，SCP 是大寫 `-P`。

~~~powershell
scp -P $stackPort .\job.tgz "${stackTarget}:/mnt/workspace/project/incoming/"

New-Item -ItemType Directory -Force .\aistack-backup | Out-Null
scp -P $stackPort "${stackTarget}:/mnt/workspace/project/runs/smoke.log" .\aistack-backup\
~~~

小檔案也可透過平台提供的 JupyterLab 上傳。無論用哪一種方式，都先確認目標位於已掛載的儲存裝置上。

### 解壓程式｜SSH 容器 Bash

先用 `tar -tzf` 查看可信壓縮檔的內容。以下假設壓縮檔內的程式直接位於封裝根目錄。

~~~bash
tar -tzf /mnt/workspace/project/incoming/job.tgz | head
tar --no-same-owner --no-same-permissions -xzf /mnt/workspace/project/incoming/job.tgz -C /mnt/workspace/project/src
~~~

## 驗證環境與執行

### 確認配額與套件

在容器執行 `python3 --version`。GPU 工作另外執行 `nvidia-smi`，確認看得到 GPU 和可用顯存。`nproc` 或 `free -h` 可能顯示比容器配額更大的數字，應對照 AI-Stack 的資源規格。

若映像已提供專案所需的 Python 和框架，可以使用現有環境。若有 Python 但需要隔離依賴，可建立虛擬環境。以下假設映像具備 `venv`，且 `src` 有自己的 `requirements.txt`：

~~~bash
cd /mnt/workspace/project
python3 -m venv envs/job
source envs/job/bin/activate
python -m pip install -r src/requirements.txt
python -m pip check
~~~

若映像沒有 Python，優先選平台提供的 Python 或運算框架映像。重建容器後，掛載區裡的虛擬環境仍可能依賴原映像的 Python 或系統函式庫。保留映像名稱與依賴清單，方便用同一映像重新啟用或重建環境。

若使用 PyTorch，這個**容器內**的測試會執行一次實際的 GPU 運算：

~~~bash
python -c "import torch; assert torch.cuda.is_available(); print(torch.cuda.get_device_name(0)); print(torch.ones(4, device='cuda').sum().item())"
~~~

### 先小跑，再正式執行

1. 先跑少量資料，確認能讀取輸入、產生輸出並保存 checkpoint。GPU 工作可用 `nvidia-smi` 或平台監控查看顯存和使用率。
2. 正式工作用獨立的輸出目錄，記下映像、套件版本、程式版本、執行命令和必要參數。訓練依程式支援的方式定期存 checkpoint，並測一次恢復。
3. 若平台支援任務管理，可依平台方式提交。透過 SSH 執行長任務時，也可使用已安裝的 `tmux`。容器到期後，容器內的工作會停止。

例如，若你的入口是 `src/main.py`，以下可以把終端輸出同時保存到掛載區：

~~~bash
cd /mnt/workspace/project
set -o pipefail
python -u src/main.py 2>&1 | tee runs/smoke.log
~~~

## 本地 LLM 推論

單人測試可先用 4-bit 的小型模型。模型是否能全放 GPU，還取決於上下文長度、並行請求數和已使用的顯存。進入容器後先執行 `nvidia-smi`、`uname -m` 與 `command -v ollama`。

如果容器已有 Ollama，可直接啟動服務。如果沒有，以下是在 **`x86_64` Linux 容器**解壓官方套件到專案掛載區的指令，需要 `curl`、`tar`、`zstd` 與執行掛載區檔案的權限。另一個 SSH 終端若同樣需要執行 `ollama`，也要設定最後一行的 PATH。 [Ollama Linux 安裝](https://docs.ollama.com/linux) · [GPU 支援](https://docs.ollama.com/gpu)

~~~bash
findmnt --mountpoint /mnt/workspace &&
mkdir -p /mnt/workspace/project/llm/ollama &&
curl -fL https://ollama.com/download/ollama-linux-amd64.tar.zst \
  -o /mnt/workspace/project/llm/ollama-linux-amd64.tar.zst &&
tar -xf /mnt/workspace/project/llm/ollama-linux-amd64.tar.zst \
  -C /mnt/workspace/project/llm/ollama
export PATH="/mnt/workspace/project/llm/ollama/bin:$PATH"
~~~

在 **SSH 容器的第一個終端**啟動服務，並把模型權重放到持久儲存：

~~~bash
findmnt --mountpoint /mnt/workspace &&
mkdir -p /mnt/workspace/project/llm/models &&
OLLAMA_MODELS=/mnt/workspace/project/llm/models OLLAMA_NO_CLOUD=1 OLLAMA_HOST=127.0.0.1:11434 ollama serve
~~~

在 **SSH 容器的第二個終端**下載兩個模型。Qwen3 8B 提供聊天、意圖分類和重排，BGE-M3 提供多語向量。首次下載需要容器可連向模型來源。推論後用 `ollama ps` 查看 `PROCESSOR` 是否顯示 `100% GPU`。 [Qwen3 8B](https://ollama.com/library/qwen3:8b) · [BGE-M3](https://ollama.com/library/bge-m3) · [Ollama 本地模式](https://docs.ollama.com/faq)

~~~bash
ollama pull qwen3:8b
ollama pull bge-m3
ollama run qwen3:8b "請用繁體中文回覆：推論測試成功"
curl -fsS http://127.0.0.1:11434/api/embed \
  -H 'Content-Type: application/json' \
  -d '{"model":"bge-m3","input":["畢業學分","課程加簽"],"truncate":false}' |
  python3 -c 'import json, sys; vectors = json.load(sys.stdin)["embeddings"]; assert len(vectors) == 2 and len(vectors[0]) == len(vectors[1]) > 0; print("向量筆數", len(vectors), "維度", len(vectors[0]))'
ollama ps
~~~

若平台允許 SSH 連接埠轉送，在**筆電 PowerShell**沿用連線變數，執行下列指令並保留視窗。筆電程式即可透過自己的 `127.0.0.1:11434` 連線，容器端服務維持只監聽本機。

~~~powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:11434:127.0.0.1:11434 -p $stackPort $stackTarget
~~~

## 讓 CampusFlow 使用 H200

以筆電執行現有網頁和 API，並把模型請求透過 SSH 送到容器。校務知識庫索引仍存放在 CampusFlow 的 SQLite 裡。

### 從筆電確認兩個模型

在新的 PowerShell 視窗執行，保留 SSH 轉送視窗。

~~~powershell
$ollamaModels = Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 10
$ollamaModels.models | Select-Object name, digest
~~~

應看到 `qwen3:8b` 和 `bge-m3:latest`。若筆電已有本機 Ollama 佔用 11434，可以把 SSH 轉送改為 `-L 127.0.0.1:11435:127.0.0.1:11434`，並把檢查網址與下方的 `OLLAMA_BASE_URL` 同步改成 11435。

### 設定 CampusFlow

在 repo 根目錄編輯既有 `.env`，合併這些設定。兩個 provider 都選 `ollama` 時可以清空 OpenAI 和 Gemini 金鑰。

~~~dotenv
AGENT_MODE=live
FREE_TEXT_MODE=live
LLM_PROVIDER=ollama
EMBEDDING_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_CHAT_MODEL=qwen3:8b
OLLAMA_EMBEDDING_MODEL=bge-m3
OLLAMA_TIMEOUT_MS=120000
OLLAMA_NUM_CTX=16384
RERANK=true
INTENT_CLASSIFIER=true
~~~

### 重建向量索引並驗收

切換向量模型時要用 BGE-M3 重新計算整個 `knowledge/`。建索引與啟動後端須使用同一個 `CAMPUSFLOW_DB_PATH`。重建完成才會一次替換知識索引，帳號與對話資料表維持原樣。

以下從 repo 根目錄執行。

~~~powershell
$campusNode = ".\.tools\node-v24.21.0-win-x64\node.exe"
& $campusNode artifacts/api-server/build.mjs
if ($LASTEXITCODE -ne 0) { throw "後端建置失敗" }
& $campusNode --enable-source-maps artifacts/api-server/dist/ingest.mjs
if ($LASTEXITCODE -ne 0) { throw "知識索引重建失敗" }
& $campusNode --enable-source-maps artifacts/api-server/dist/evaluate.mjs
~~~

確認建索引成功、評測顯示 `ollama/bge-m3`，再用本專案原有的啟動方式重啟已執行的後端，以載入新的 `.env`。在網頁輸入「115-2 電機乙組大二有開哪些課？」測試生成與引用。用 `ollama ps` 確認容器端模型的實際執行情況。向量模型更換後，依評測結果重新校準 `RAG_MIN_SCORE` 和 `RAG_OFFTOPIC_SCORE`。

先用公開問題或虛構資料試跑。若要提供給同學，請先確認校方核准的容器用途與私人資料處理範圍。AI-Stack 容器到期或 SSH 中斷時，模型請求會失敗。重新開啟服務及轉送後即可繼續使用相同模型和索引。

## 備份與續跑

| 項目 | 到期前優先處理 |
| --- | --- |
| 容器 | 把權重、輸出和日誌放進掛載區。容器檔案系統內的資料與手動安裝的系統套件需要備份或重建。 |
| 專案與儲存 | 核對專案截止日期和儲存保留政策。到期前下載必要成果和重現所需設定。 |
| 新容器 | 儲存仍可用時，掛載同一個裝置到相同路徑。先驗證掛載和依賴，再用最新的 SSH 主機／連接埠登入並續跑。 |

> 元智 AI 中心試行須知 v9 第四、五條列出容器最長 5 日、任務最長 2 日，且**專案結束時，該專案的儲存空間也會刪除**。展延需在截止日前至少 3 個工作天申請。校外需依校方規定使用 VPN。其他機構或新版政策請以各自公告為準。 [元智 AI 中心試行須知 v9](https://ai.yzu.edu.tw/images/1150813元智大學AI中心HPC高速運算平台服務使用須知試行_v9.pdf)

優先下載最終報告、指標、checkpoint、運行設定和必要日誌。可在容器用 `sha256sum` 算雜湊，再用筆電 PowerShell 的 `Get-FileHash -Algorithm SHA256` 核對。新容器的程式能否續跑，仍取決於原本是否有保存可恢復的狀態。

## 常見問題

| 症狀 | 檢查方式 |
| --- | --- |
| `scp: bad port` | 確認 `$stackPort` 是數字、`$stackTarget` 有帳號和主機。新 PowerShell 視窗要重新設定變數。 |
| `ssh: connect ...` 或連線逾時 | 確認容器正在執行、主機與連接埠是最新的，以及是否需要校內網路或 VPN。可在 PowerShell 用 `Test-NetConnection -ComputerName $stackHostName -Port $stackPort` 測試。 |
| `Permission denied (publickey,password)` | 核對 SSH 帳號、密碼或金鑰，以及服務是否允許該登入方式。 |
| `findmnt` 查不到掛載 | 回平台核對掛載的儲存、位置及容器狀態。單看 `df` 顯示的大容量，無法確認檔案會留在持久儲存。 |
| `pip` 提示停用快取 | 若依賴本身能安裝且 `pip check` 通過，快取警告可單獨處理。可先用 `python -m pip install --no-cache-dir ...` 排除快取問題。有些 NFS 掛載會將容器 root 對應為匿名使用者。 |
| `nvidia-smi` 有結果，框架仍找不到 GPU | 核對框架是否為 GPU 版、CUDA／驅動相容性及 GPU 資源配置。有圖形渲染需求時，另外實測映像是否具備所需的 Vulkan 或其他圖形能力。 |
| 新容器找不到舊結果 | 先確認掛載的是原儲存裝置、路徑相同且專案仍有存取權。再從筆電備份還原需要的檔案。 |

平台畫面與進階欄位可另參考 [元智 AI-Stack 操作教學 PDF](https://ai.yzu.edu.tw/images/1150709元智大學AI中心高速運算平台操作教學v1.pdf)。
