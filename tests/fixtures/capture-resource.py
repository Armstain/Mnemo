"""Optional installed popup measurement. Use a fresh profile with synthetic text only."""
import json
import os
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

root = Path("dist/capture/chromium").resolve()
origin = "chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html"
password = "disposable temporary words"
options = {"executable_path": os.environ["BRAVE"]} if os.getenv("BRAVE") else {"channel": "chromium"}

with TemporaryDirectory() as folder, sync_playwright() as runner:
    ctx = runner.chromium.launch_persistent_context(folder, headless=True, **options,
        args=["--disable-extensions-except=" + str(root), "--load-extension=" + str(root)])
    try:
        page = ctx.new_page()
        external = []
        page.on("request", lambda r: external.append(r.url) if r.url.startswith("http") else None)
        client = ctx.new_cdp_session(page)
        client.send("Performance.enable")

        def metrics():
            return {v["name"]: v["value"] for v in client.send("Performance.getMetrics")["metrics"]}

        def heap():
            client.send("HeapProfiler.collectGarbage")
            return round(metrics()["JSHeapUsedSize"] / 1048576, 2)

        page.goto(origin)
        page.fill("#password", password)
        page.fill("#repeat", password)
        page.click("#enter")
        expect(page.locator("#capture")).to_be_visible()
        start = heap()
        # Time submit to saved in the renderer without Playwright polling delays.
        page.evaluate("""() => {
          const status = document.querySelector('#status');
          const form = document.querySelector('#capture');
          const samples = [];
          let began;
          form.addEventListener('submit', () => { began = performance.now(); }, { capture: true });
          new MutationObserver(() => {
            if (began !== undefined && status.textContent === 'Saved in this browser.') {
              samples.push(performance.now() - began);
              began = undefined;
            }
          }).observe(status, {subtree: true, childList: true, characterData: true});
          window.sampleDurations = () => samples;
        }""")
        for number in range(100):
            page.fill("#note", "বই পড়ি · test note " + str(number))
            page.press("#note", "Tab")
            page.press("#url", "Enter")
            expect(page.locator("#note")).to_have_value("")
        times = page.evaluate('window.sampleDurations()')
        assert len(times) == 100
        expect(page.locator("#summary")).to_contain_text("1 thread")
        expect(page.locator("#status")).to_have_text("Saved in this browser.")
        full = heap()
        busy = metrics()["TaskDuration"]
        page.wait_for_timeout(5000)
        idle = metrics()["TaskDuration"] - busy
        page.click("#lock")
        expect(page.locator("#enter")).to_have_text("Unlock", timeout=20000)
        locked = heap()
        assert not external and not ctx.service_workers
        print(json.dumps({"notes": 100, "emptyHeapMiB": start, "filledHeapMiB": full, "lockedHeapMiB": locked,
                          "p95SaveMs": round(sorted(times)[94], 1), "firstTenMedianMs": round(median(times[:10]), 1), "lastTenMedianMs": round(median(times[-10:]), 1),
                          "idleTaskMsOver5s": round(idle * 1000, 2), "httpRequests": len(external),
                          "serviceWorkers": len(ctx.service_workers)}))
    finally:
        ctx.close()
