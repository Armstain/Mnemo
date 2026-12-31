"""Optional installed popup measurement. Use a fresh profile with synthetic text only."""
import json
import os
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

root = Path(os.getenv("CAPTURE_BUILD", "dist/capture/chromium")).resolve()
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
        if page.locator('#welcome').count():
            page.click('#withPass' if page.locator('#withPass').count() else '#local')
        page.fill("#password", password)
        page.fill("#repeat", password)
        page.click("#enter")
        expect(page.locator("#capture")).to_be_visible(timeout=25000)
        start = heap()
        # Time submit to saved in the renderer without Playwright polling delays.
        page.evaluate("""() => {
          const status = document.querySelector('#status');
          const form = document.querySelector('#capture');
          const samples = [];
          let began;
          const stages = [];
          const txn = IDBDatabase.prototype.transaction;
          IDBDatabase.prototype.transaction = function(...args) {
            const start = performance.now();
            const tx = txn.apply(this, args);
            // Unsaved drafts have their own database. Measure the notebook.
            if (began !== undefined && args[1] === 'readwrite' && this.name === 'mnemo-sync-pilot') {
              const stage = {prepare: start - began, written: 0};
              stages.push(stage);
              tx.addEventListener('complete', () => {
                stage.commit = performance.now() - start;
                stage.finished = performance.now();
              });
            }
            return tx;
          };
          for (const method of ['put', 'add']) {
            const write = IDBObjectStore.prototype[method];
            IDBObjectStore.prototype[method] = function(record, ...args) {
              const bytes = record.bytes || record;
              if (began !== undefined && this.transaction.db.name === 'mnemo-sync-pilot') stages.at(-1).written += bytes.byteLength || 0;
              return write.call(this, record, ...args);
            };
          }
          window.captureStages = () => stages;
          form.addEventListener('submit', () => { began = performance.now(); }, { capture: true });
          new MutationObserver(() => {
            if (began !== undefined && status.textContent === 'Saved in this browser.') {
              const end = performance.now();
              samples.push(end - began);
              stages.at(-1).render = end - stages.at(-1).finished;
              began = undefined;
            }
          }).observe(status, {subtree: true, childList: true, characterData: true});
          window.sampleDurations = () => samples;
        }""")
        for number in range(100):
            # Older builds kept the thread selected. Compare the same appends.
            for selector in ("#threads .add", "#again"):
                if number and page.locator(selector).count():
                    page.click(selector)
                    break
            page.fill("#note", "বই পড়ি · test note " + str(number))
            page.click("#save")
            expect(page.locator("#note")).to_have_value("")
        times = page.evaluate('window.sampleDurations()')
        stages = page.evaluate('window.captureStages()')
        assert len(stages) == len(times) == 100
        print(json.dumps({"writtenBytes": sum(s["written"] for s in stages),
                          "lastTenMedian": {k: round(median(s[k] for s in stages[-10:]), 2)
                                            for k in ['prepare', 'commit', 'render', 'written']}}), flush=True)
        expect(page.locator("#threads button:not(.add)")).to_have_count(1)
        expect(page.locator("#status")).to_have_text("Saved in this browser.")
        full = heap()
        busy = metrics()["TaskDuration"]
        page.wait_for_timeout(5000)
        idle = metrics()["TaskDuration"] - busy
        page.click("#lock")
        expect(page.locator("#enter")).to_have_text("Unlock", timeout=20000)
        locked = heap()
        assert not external and all(w.url.endswith("/capture.js") for w in ctx.service_workers)
        print(json.dumps({"notes": 100, "emptyHeapMiB": start, "filledHeapMiB": full, "lockedHeapMiB": locked,
                          "p95SaveMs": round(sorted(times)[94], 1), "firstTenMedianMs": round(median(times[:10]), 1), "lastTenMedianMs": round(median(times[-10:]), 1),
                          "idleTaskMsOver5s": round(idle * 1000, 2), "httpRequests": len(external),
                          "serviceWorkers": len(ctx.service_workers)}))
    finally:
        ctx.close()
