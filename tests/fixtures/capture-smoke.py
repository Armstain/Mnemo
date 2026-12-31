"""Installed Chromium extension plus shared popup/storage checks on Chromium and Firefox."""
import os
import json
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path("dist/capture").resolve()
extension_id = "lodjlaigpeklkbiamkminfhignogkcnf"
password = "disposable lab test passphrase"
quote = "বই পড়ি – selected text"
for target in ("chromium", "firefox"):
    manifest = json.loads((root / target / "manifest.json").read_text())
    assert not {"content_scripts", "web_accessible_resources"} & set(manifest)
    assert manifest["background"] == ({"service_worker": "capture.js"} if target == "chromium"
                                       else {"scripts": ["capture.js"], "persistent": False})
    assert set(manifest["permissions"]) == ({"activeTab", "scripting", "contextMenus", "storage"} |
                                             ({"identity", "alarms"} if manifest.get("host_permissions") else set()))
    assert manifest.get("host_permissions", []) in ([], ["https://www.googleapis.com/*"])
    assert manifest["commands"]["_execute_action"]
    assert manifest["action"]["default_popup"] == "index.html"


def exercise(page, url):
    page.set_default_timeout(12000)
    page.goto(url)
    if url.startswith("chrome-extension://"):
        expect(page.locator("#password")).to_be_hidden()
        page.click("#withPass")
    expect(page.locator("#enter")).to_have_text("Create notebook")
    page.fill("#password", password)
    page.fill("#repeat", password)
    page.click("#enter")
    expect(page.locator("#capture")).to_be_visible()
    page.select_option("#category", "study")
    page.fill("#title", "Study")
    page.fill("#note", quote)
    page.click("#addLink")
    page.fill("#url", "https://example.org/chapter")
    page.click("#save")
    expect(page.locator("#status")).to_have_text("Saved in this browser.")
    # An unrelated note starts afresh. Continuing the thread is one click.
    expect(page.locator("#thread")).to_have_value("")
    page.click("#threads .add")
    page.fill("#note", "Second paragraph")
    page.click("#save")
    expect(page.locator("#status")).to_have_text("Saved in this browser.")
    expect(page.locator("#threads .name")).to_have_count(1)
    page.click("#browse")
    expect(page.locator("#threads .meta")).to_contain_text("Study")
    # A browser-only notebook is complete. It has no sync state to report.
    expect(page.locator("#summary")).to_be_hidden()
    # Every thread is in the same place, so there is nothing to filter by.
    expect(page.locator("#filterPlace")).to_be_hidden()
    expect(page.locator("#filterCategory option")).to_have_count(9)
    page.fill("#search", "বই")
    page.select_option("#filterCategory", "work")
    expect(page.locator("#empty")).to_be_visible()
    page.select_option("#filterCategory", "study")
    page.click("#threads .name")
    page.click("#edit")
    page.select_option("#move", "ideas")
    page.press("#threadTitle", "Enter")
    expect(page.locator("#status")).to_have_text("Changes saved.")
    page.click("#back")
    page.select_option("#filterCategory", "")
    expect(page.locator("#threads .meta")).to_contain_text("Ideas")
    page.fill("#search", "example.org")
    expect(page.locator("#threads .name")).to_have_count(1)
    page.click("#lock")
    expect(page.locator("#enter")).to_have_text("Unlock")
    assert quote not in page.locator("body").inner_text()
    page.fill("#password", "incorrect passphrase")
    page.click("#enter")
    expect(page.locator("#fieldError")).to_contain_text("Couldn’t unlock")
    page.fill("#password", password)
    page.press("#password", "Enter")
    expect(page.locator("#threads .meta")).to_contain_text("Ideas")
    page.click("#threads .name")
    expect(page.locator("#reader")).to_contain_text(quote)
    expect(page.locator("#reader")).to_contain_text("Second paragraph")
    expect(page.locator("#reader a")).to_have_attribute("href", "https://example.org/chapter")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.keyboard.press("Escape")
    # A new capture retried after reopening must not silently make another thread.
    page.select_option("#thread", "")
    page.fill("#note", "Repeat · বই")
    page.click("#save")
    expect(page.locator("#threads .name")).to_have_count(2)
    page.reload()
    page.fill("#password", password)
    page.press("#password", "Enter")
    page.fill("#note", "Repeat · বই")
    page.click("#save")
    expect(page.locator("#status")).to_contain_text("Already saved")
    expect(page.locator("#threads .name")).to_have_count(2)
    expect(page.locator("#note")).to_have_value("Repeat · বই")
    page.click("#saveCopy")
    expect(page.locator("#threads .name")).to_have_count(3)
    expect(page.locator("#saveCopy")).to_be_hidden()
    # Leaving the page mid-sentence keeps the note, but only behind the lock.
    page.locator("#note").press_sequentially("Unfinished thought")
    page.reload()
    expect(page.locator("#enter")).to_have_text("Unlock")
    assert "Unfinished" not in page.evaluate("JSON.stringify(localStorage)")
    page.fill("#password", password)
    page.press("#password", "Enter")
    expect(page.locator("#note")).to_have_value("Unfinished thought")
    page.reload()
    expect(page.locator("#enter")).to_have_text("Unlock")
    assert quote not in page.locator("body").inner_text()


with sync_playwright() as runner:
    for engine, target in (("chromium", "chromium"), ("firefox", "firefox")):
        browser = getattr(runner, engine).launch(headless=True)
        try:
            page = browser.new_page(viewport={"width": 320, "height": 580}, color_scheme="dark")
            unexpected = []

            def route(request):
                url = request.request.url
                prefix = "http://localhost/"
                name = url.removeprefix(prefix)
                if url.startswith(prefix) and name in ("index.html", "capture.css", "capture.js", "icon-48.png", "logo-dark.png",
                                                               "literata.woff2", "literata-italic.woff2", "instrument.woff2", "instrument-bold.woff2"):
                    request.fulfill(path=root / target / name)
                elif name == "favicon.ico":
                    request.fulfill(status=204)
                else:
                    unexpected.append(url)
                    request.abort()

            page.route("**/*", route)
            exercise(page, "http://localhost/index.html")
            assert not unexpected
            print("PASS", engine, "offline capture, append, resume, lock, no external requests", flush=True)
        finally:
            browser.close()

    for engine in ("chromium", "brave") if os.environ.get("BRAVE") else ("chromium",):
        profile_dir = tempfile.TemporaryDirectory()
        profile = profile_dir.name
        folder = str(root / "chromium")
        context = runner.chromium.launch_persistent_context(
            profile, headless=True,
            **({"channel": "chromium"} if engine == "chromium" else {"executable_path": os.environ["BRAVE"]}),
            args=["--disable-extensions-except=" + folder, "--load-extension=" + folder])
        try:
            page = context.new_page()
            exercise(page, "chrome-extension://" + extension_id + "/index.html")
            assert len(context.service_workers) <= 1
            assert all(worker.url.endswith('/capture.js') for worker in context.service_workers)
            assert page.evaluate("async () => (await chrome.alarms.getAll()).length") == 0
            expect(page.locator("#drive")).to_be_visible()
            print("PASS installed", engine, "extension, pinned ID, no alarms before opt-in")
        finally:
            context.close()
            profile_dir.cleanup()
