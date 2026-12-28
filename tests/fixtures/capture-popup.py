"""Measure the real, auto-sized Chromium toolbar popup in empty, offline profiles."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

folder = str(Path("dist/capture/chromium").resolve())
url = "chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html#sync"
engines = {"chromium": {"channel": "chromium"}}
if os.getenv("BRAVE"):
    engines["brave"] = {"executable_path": os.environ["BRAVE"]}

with sync_playwright() as runner:
    for engine, options in engines.items():
        with TemporaryDirectory() as tmp:
            ctx = runner.chromium.launch_persistent_context(
                tmp, headless=True, offline=True, **options,
                args=["--load-extension=" + folder, "--disable-extensions-except=" + folder])
            try:
                page = ctx.pages[0]
                page.goto(url)
                expect(page.locator("#connect")).to_have_text("Choose Google account")
                expect(page.locator("#connect")).to_be_visible()
                # A tab has a fixed viewport and misses popup sizing regressions.
                page.evaluate("() => chrome.action.openPopup()")
                page.wait_for_function("""() => {
                  const popup = chrome.extension.getViews({type:'popup'})[0];
                  const drive = popup?.document.querySelector('#drive');
                  return drive && !drive.disabled && drive.offsetWidth > 0;
                }""")
                page.evaluate("() => { window.popup = chrome.extension.getViews({type:'popup'})[0]; }")
                for selector in ["#drive", "#connect"]:
                    if selector == "#connect":
                        page.evaluate("() => popup.document.querySelector('#drive').click()")
                        page.wait_for_function("""() => {
                          const el = popup.document.querySelector('#connect');
                          return !el.hidden && !el.disabled && el.textContent === 'Open pairing tab';
                        }""")
                    page.wait_for_function("""selector => {
                      const doc = popup.document;
                      const rect = doc.querySelector(selector).getBoundingClientRect();
                      return popup.innerWidth >= 320 && doc.documentElement.scrollWidth <= popup.innerWidth &&
                        rect.width >= 110 && rect.left >= 0 && rect.right <= popup.innerWidth &&
                        rect.top >= 0 && rect.bottom <= popup.innerHeight;
                    }""", arg=selector, timeout=8000)
                    print("PASS", engine, selector, page.evaluate("() => [popup.innerWidth, popup.innerHeight]"))
            finally:
                ctx.close()
