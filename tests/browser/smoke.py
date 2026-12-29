"""前端回歸測試。封測待辦清單第 1 項。

別直接跑這一支 —— 它需要一個已經起好的伺服器和一顆塞好資料的測試資料庫。
用 `node tests/browser/run.mjs`，那支會把環境準備好再叫它。

涵蓋範圍（每一條都是「壞掉同學會直接撞上」的東西）：
  1. 註冊、首頁、校園圖
  2. 開新對話、草稿保留、對話切換
  3. 送出訊息（離線模式，不呼叫模型）
  4. 真的上傳一份虛構 PDF，走完同意、預覽到確認
  5. 排課：產生方案、切換方案、搜尋候選、課程細節
  6. 手機寬度沒有橫向溢出
  7. 回答語言切換會存到帳號，登出重登仍在   ← 新增
  8. ANSWERED / UNGROUNDED / UNVERIFIED 三顆徽章            ← 新增
  9. 整段過程沒有任何未捕捉的前端錯誤

PDF 是程式當場產生的虛構資料（TST900「虛構測試課程」），不是任何人的
真實成績單。這一點很重要：這份測試會被重複跑，任何真實成績單都不該
出現在可以重複跑的東西裡。
"""

import html
import os
import sys
from pathlib import Path
from time import time

from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BROWSER_TEST_BASE_URL", "http://127.0.0.1:5180")
BADGE_USER = os.environ.get("BROWSER_TEST_BADGE_USER", "badge-check")
BADGE_PASSWORD = os.environ.get("BROWSER_TEST_BADGE_PASSWORD", "")
OUT = Path(os.environ.get("BROWSER_TEST_OUTPUT", ".runtime/browser-test"))
OUT.mkdir(parents=True, exist_ok=True)

errors: list[str] = []
username = f"ui-test-{int(time())}"
PASSWORD = "UI-Smoke-Test-Only-123"

passed = 0


def check(label: str) -> None:
    global passed
    passed += 1
    print(f"PASS {label}", flush=True)


def find_chrome() -> str:
    """Playwright 自己下載的瀏覽器優先，找不到才退回系統 Chrome。

    寫死路徑的話，換一台機器就跑不起來 —— 而「換一台機器跑不起來」
    正是這份測試原本沒進版控的理由。
    """
    override = os.environ.get("BROWSER_TEST_CHROME")
    if override:
        return override

    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    for path in candidates:
        if Path(path).exists():
            return path
    return ""  # 交給 Playwright 用自己下載的 chromium


def make_pdf(page) -> Path:
    """當場畫一份虛構成績單再印成 PDF。

    不放一份固定的 PDF 檔進版控，是因為那東西長得就像真的成績單，
    而版控裡不該有長得像真成績單的檔案 —— 即使它是假的。
    """
    rows = [
        (25, [(20, "114"), (146, "電機工程學系")]),
        (85, [(10, "系所"), (45, "課號"), (99, "學年"), (124, "學期"),
              (146, "課名"), (362, "選別"), (403, "得分"), (438, "學分"),
              (468, "累計"), (498, "分數"), (527, "說明")]),
        (105, [(10, "本系"), (45, "TST900"), (99, "114"), (124, "1"),
               (146, "虛構測試課程"), (362, "系必修"), (403, "通過"),
               (438, "3"), (468, "3"), (498, "85")]),
    ]
    cells = "".join(
        f'<span style="position:absolute;left:{x + 2}pt;top:{y}pt">{html.escape(value)}</span>'
        for y, row in rows
        for x, value in row
    )
    page.set_content(
        '<meta charset="utf-8">'
        '<style>@page{size:842pt 1200pt;margin:0}'
        'body{margin:0;font:9pt "Microsoft JhengHei",sans-serif}</style>' + cells
    )
    target = OUT / "record.pdf"
    page.pdf(path=str(target), prefer_css_page_size=True)
    return target


def log_in(page, who: str, secret: str) -> None:
    page.goto(BASE + "/login")
    page.locator("#username").fill(who)
    page.locator("#password").fill(secret)
    # 開放註冊時頁面上有兩顆「登入」：切換頁籤那顆（在上面），和送出那顆。
    # 這一頁沒有 <form> 元素可以用來縮範圍，所以取後面那顆。
    page.get_by_role("button", name="登入", exact=True).last.click()
    # 等登入真的完成再回手。少了這一步，後面的 goto 會跟登入後的導向搶，
    # 結果是被踢回 /login —— 而那看起來會像「語言沒有存起來」。
    expect(page).not_to_have_url(BASE + "/login", timeout=15000)


def log_out(page) -> None:
    # 側欄（含登出）在首頁 "/"，不是 /conversations —— 那個路由不存在。
    page.goto(BASE + "/")
    page.get_by_role("button", name="登出", exact=True).click()
    expect(page).to_have_url(BASE + "/login", timeout=10000)


with sync_playwright() as p:
    chrome = find_chrome()
    browser = p.chromium.launch(
        executable_path=chrome or None,
        headless=True,
    )
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))

    pdf_path = make_pdf(page)

    # --- 1. 註冊與首頁 -----------------------------------------------
    page.goto(BASE)
    expect(page).to_have_url(BASE + "/login")
    page.get_by_role("button", name="註冊", exact=True).click()
    page.locator("#username").fill(username)
    page.locator("#password").fill(PASSWORD)
    page.locator("#displayName").fill("測試同學")
    page.get_by_role("button", name="建立帳號").click()
    expect(page.get_by_role("heading", name="你好，測試同學！")).to_be_visible()
    expect(page.locator(".cf-home-hero-art img")).to_be_visible()
    assert page.locator(".cf-home-hero-art img").evaluate("(el) => el.naturalWidth > 0")
    page.screenshot(path=str(OUT / "home.png"), full_page=True)
    check("註冊、首頁與校園圖")

    # --- 2. 對話切換與草稿保留 ---------------------------------------
    page.get_by_role("button", name="開啟新對話", exact=True).click()
    expect(page.get_by_role("textbox", name="校務問題")).to_be_visible()
    first = page.url
    expect(page.get_by_text("常見問題", exact=True)).to_have_count(0)
    page.get_by_role("textbox", name="校務問題").fill("測試未送出草稿")
    page.get_by_role("banner").get_by_role("button", name="新對話", exact=True).click()
    page.wait_for_url(lambda url: url != first and "/c/" in url)
    expect(page.get_by_role("textbox", name="校務問題")).to_have_value("")
    page.set_viewport_size({"width": 1024, "height": 900})
    page.get_by_label("切換最近對話").select_option(first.split("/")[-1])
    expect(page.get_by_role("textbox", name="校務問題")).to_have_value("測試未送出草稿")
    check("開新對話、沒有預設問題、對話切換與草稿保留")

    # --- 3. 送出訊息（離線） ------------------------------------------
    page.get_by_role("textbox", name="校務問題").fill("測試離線回答")
    page.get_by_role("button", name="送出", exact=True).click()
    expect(page.get_by_role("textbox", name="校務問題")).to_have_value("", timeout=15000)
    expect(page.get_by_text("測試離線回答", exact=True)).to_be_visible()
    check("送出訊息（離線模式）")

    # --- 4. 真的上傳 PDF，走到確認 -------------------------------------
    page.get_by_role("button", name="我的修課資料").click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role("button", name="上傳並預覽")).to_be_disabled()
    for checkbox in dialog.get_by_role("checkbox").all():
        checkbox.check()
    dialog.locator('input[type="file"]').set_input_files(str(pdf_path))
    with page.expect_response(lambda res: "/student-records/parse?" in res.url) as response:
        dialog.get_by_role("button", name="上傳並預覽").click()
    result = response.value
    assert result.ok, result.text()
    expect(dialog.get_by_text("虛構測試課程", exact=True)).to_be_visible()
    page.screenshot(path=str(OUT / "upload.png"))
    dialog.get_by_role("button", name="我已確認，啟用個人化建議").click()
    expect(dialog.get_by_role("link", name="開始規劃選課")).to_be_visible()
    check("虛構 PDF 的解析、同意、預覽與確認")

    # --- 5. 排課 --------------------------------------------------------
    dialog.get_by_role("link", name="開始規劃選課").click()
    expect(page.get_by_role("heading", name="規劃條件")).to_be_visible()
    page.get_by_role("button", name="2 年級", exact=True).click()
    page.get_by_role("button", name="儲存條件").click()
    expect(page.get_by_role("button", name="產生選課方案")).to_be_visible()
    page.get_by_role("button", name="產生選課方案").click()
    explanation = page.get_by_role("region", name="課表安排理由")
    expect(explanation).to_be_visible(timeout=15000)
    assert explanation.locator("li").count() > 0
    expect(page.get_by_role("heading", name="每週課表")).to_be_visible()
    check("產生選課方案並保留安排理由")

    plans = page.get_by_role("group", name="比較選課方案").get_by_role("button")
    assert plans.count() >= 3
    plans.nth(1).click()
    expect(plans.nth(1)).to_have_attribute("aria-pressed", "true")
    expect(explanation).to_be_visible()
    page.get_by_role("searchbox", name="搜尋候選課程").fill("zzzz-no-course")
    expect(page.get_by_text("找不到符合條件的課程。")).to_be_visible()
    page.get_by_role("button", name="清除篩選").click()
    page.set_viewport_size({"width": 1440, "height": 1000})
    page.screenshot(path=str(OUT / "planner.png"), full_page=True)
    page.locator(".cf-planner-schedule ul.divide-y button").first.click()
    expect(page.get_by_role("dialog").get_by_text("為什麼推薦")).to_be_visible()
    page.keyboard.press("Escape")
    check("方案切換、候選搜尋、課程細節與推薦理由")

    # --- 6. 手機寬度 ----------------------------------------------------
    page.set_viewport_size({"width": 390, "height": 844})
    page.screenshot(path=str(OUT / "mobile.png"), full_page=True)
    assert page.evaluate(
        "document.documentElement.scrollWidth <= innerWidth + 1"
    ), "手機寬度有橫向溢出"
    page.set_viewport_size({"width": 1440, "height": 1000})
    check("手機寬度沒有橫向溢出")

    # --- 7. 回答語言跟著帳號走 ------------------------------------------
    #
    # 語言存在伺服器而不是 localStorage，理由見 language-switch.tsx。
    # 那個設計只有「登出再登入」才驗得到 —— 在同一個分頁按一下看它變色
    # 完全驗不出它有沒有存起來。
    # 回到第一個對話。不重新開一個，是因為排課頁的網址也含 /c/，
    # 用「現在在哪」去判斷要不要開新對話會判斷錯。
    page.goto(first)
    switcher = page.get_by_role("group", name="回答語言")
    expect(switcher).to_be_visible()
    expect(switcher.get_by_role("button", name="中文")).to_have_attribute("aria-pressed", "true")

    with page.expect_response(lambda res: "/auth/me/language" in res.url and res.request.method == "PATCH"):
        switcher.get_by_role("button", name="EN").click()

    # 切成英文之後，這組按鈕自己的 aria-label 也會換成英文 —— 所以要重新定位。
    # 這一點本身就值得驗：用螢幕閱讀器的人聽到的標籤要跟著設定走。
    switcher = page.get_by_role("group", name="Answer language")
    expect(switcher.get_by_role("button", name="EN")).to_have_attribute("aria-pressed", "true", timeout=10000)

    log_out(page)
    log_in(page, username, PASSWORD)
    page.goto(first)
    expect(page.get_by_role("textbox", name="校務問題")).to_be_visible(timeout=15000)
    switcher = page.get_by_role("group", name="Answer language")
    expect(switcher.get_by_role("button", name="EN")).to_have_attribute(
        "aria-pressed", "true", timeout=10000
    )
    check("回答語言切換會存到帳號，登出重登仍在")

    # --- 8. 三顆徽章 -----------------------------------------------------
    #
    # 用 seed.mjs 預先寫好的 run，不靠模型。
    assert BADGE_PASSWORD, "缺少 BROWSER_TEST_BADGE_PASSWORD，請用 run.mjs 執行"
    log_out(page)
    log_in(page, BADGE_USER, BADGE_PASSWORD)
    expect(page.get_by_text("徽章狀態").first).to_be_visible(timeout=10000)
    page.get_by_text("徽章狀態").first.click()
    page.wait_for_url(lambda url: "/c/" in url)

    for label in ["已回答", "無規章依據（LLM）", "未經 RAG 確認（LLM）"]:
        expect(page.get_by_text(label, exact=True).first).to_be_visible(timeout=10000)

    # 兩種「沒有依據」不能長得一樣 —— 同學要分得出哪一種誤信代價更高。
    ungrounded = page.get_by_text("無規章依據（LLM）", exact=True).first
    unverified = page.get_by_text("未經 RAG 確認（LLM）", exact=True).first
    classes = {
        ungrounded.evaluate("(el) => el.className"),
        unverified.evaluate("(el) => el.className"),
    }
    assert len(classes) == 2, f"兩種無依據徽章的樣式相同：{classes}"

    page.screenshot(path=str(OUT / "badges.png"), full_page=True)
    check("ANSWERED、UNGROUNDED、UNVERIFIED 三顆徽章")

    expect(page.get_by_text("查詢暫時失敗", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="重試查詢", exact=True)).to_have_count(1)
    expect(page.get_by_role("button", name="核可", exact=True)).to_have_count(1)
    expect(page.get_by_role("button", name="拒絕", exact=True)).to_have_count(1)
    with page.expect_request(lambda request: request.method == "POST" and request.url.endswith("/api/agent/runs")) as retry_request:
        page.get_by_role("button", name="重試查詢", exact=True).click()
    assert retry_request.value.post_data_json["request"] == "徽章測試：查詢故障"
    check("查詢故障提供重試，只有待確認的動作提供核可／拒絕")

    # --- 9. 沒有未捕捉的前端錯誤 ------------------------------------------
    assert not errors, errors
    check("整段過程沒有未捕捉的前端錯誤")

    browser.close()

print(f"\n前端回歸測試全部通過（{passed} 項）", flush=True)
sys.exit(0)
