"""Run from repo root after npm run sync:extension. Requires Playwright and Chromium."""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

EXTENSION_ID = "lodjlaigpeklkbiamkminfhignogkcnf"
BUILD = Path("dist/sync-probe").resolve()


def phone(data=None):
    source = """
      import { createServer } from 'vite';
      import fs from 'node:fs';
      import { randomBytes } from 'node:crypto';
      const vite = await createServer({configFile:false, logLevel:'silent',
        server:{middlewareMode:true,hmr:false}, optimizeDeps:{noDiscovery:true}});
      try {
        const { createRun, restoreRun } = await vite.ssrLoadModule('/phase0/phone.ts');
        const { verify } = await vite.ssrLoadModule('/packages/sync-core/probe.ts');
        const input = JSON.parse(fs.readFileSync(0,'utf8'));
        if (input) {
          const run = restoreRun(JSON.stringify(input.run));
          verify(run.code, input.reply, run.packet);
        } else console.log(JSON.stringify(createRun(randomBytes)));
      } finally { await vite.close(); }
    """
    result = subprocess.run(["node", "--input-type=module", "-e", source],
                            input=json.dumps(data), capture_output=True, text=True, check=True)
    if data is None:
        return json.loads(result.stdout)


manifest = json.loads((BUILD / "manifest.json").read_text())
brave = 'identity' in manifest.get('permissions', []) and not manifest.get('oauth2')
if not brave and not manifest.get('oauth2'):
    assert not any(key in manifest for key in ("permissions", "host_permissions"))
run = phone()
with tempfile.TemporaryDirectory() as profile, sync_playwright() as p:
    browser = p.chromium.launch_persistent_context(
        profile, executable_path=os.getenv("CHROMIUM") or p.chromium.executable_path, headless=True,
        ignore_default_args=["--disable-extensions"],
        args=[f"--disable-extensions-except={BUILD}", f"--load-extension={BUILD}"])
    page = browser.new_page()
    page.set_default_timeout(8000)
    page.goto(f"chrome-extension://{EXTENSION_ID}/lab.html")
    if brave:
        expect(page.get_by_label("Google Drive")).to_be_checked()
        assert page.evaluate("chrome.identity.getRedirectURL()") == f"https://{EXTENSION_ID}.chromiumapp.org/"
        assert page.evaluate("typeof chrome.identity.launchWebAuthFlow") == 'function'
        page.get_by_label("Manual").check()
    submit = page.get_by_role("button", name="Verify and create reply")
    result = page.get_by_role("status")
    page.locator("#code").fill("0" * 32)
    page.locator("#packet").fill(run["packet"])
    submit.click()
    expect(result).to_contain_text("did not authenticate")
    expect(page.locator("#reply")).to_be_hidden()
    page.locator("#code").fill(" ".join(run["code"][i:i+4] for i in range(0, 32, 4)))
    submit.click()
    expect(result).to_contain_text("Study · বই পড়ি")
    phone({"run": run, "reply": page.locator("#reply").input_value()})
    page.get_by_role("button", name="Clear").click()
    expect(page.locator("#code")).to_have_value("")
    expect(page.locator("#reply")).to_have_value("")
    browser.close()
print("PASS · Android logic in Node → Chromium MV3 → restored Android logic in Node. No Drive requests.")

# Exercise a second build with synthetic OAuth and a worker-local REST fixture.
# Neither the placeholder ID nor the test code enters the distributable build.
with tempfile.TemporaryDirectory() as directory, sync_playwright() as p:

    lab = Path(directory) / "extension"
    shutil.copytree(BUILD, lab)
    if not brave:
        manifest.update(permissions=["storage", "identity"], oauth2={
            "client_id": "123456-fixture.apps.googleusercontent.com",
            "scopes": ["https://www.googleapis.com/auth/drive.appdata"]})
    (lab / "manifest.json").write_text(json.dumps(manifest))
    fixture = Path(__file__).with_name("drive-fixture.js").resolve()
    shutil.copyfile(fixture, lab / fixture.name)
    worker = lab / "worker.js"
    worker.write_text("import './drive-fixture.js';\n" + worker.read_text())
    browser = p.chromium.launch_persistent_context(
        str(Path(directory) / "profile"), executable_path=os.getenv("CHROMIUM") or p.chromium.executable_path,
        headless=True, ignore_default_args=["--disable-extensions"],
        args=[f"--disable-extensions-except={lab}", f"--load-extension={lab}"])
    page = browser.new_page()
    page.set_default_timeout(12000)
    page.goto(f"chrome-extension://{EXTENSION_ID}/lab.html")
    cdp = browser.new_cdp_session(page)
    versions = []
    cdp.on("ServiceWorker.workerVersionUpdated", lambda e: versions.extend(e["versions"]))
    cdp.send("ServiceWorker.enable")
    page.evaluate("packet => chrome.storage.session.set({packet})", run["packet"])
    page.get_by_label("Google Drive").check()
    page.locator("#code").fill(run["code"])
    connect = page.get_by_role("button", name="Connect and send reply")
    connect.click()
    page.wait_for_function("async () => !!(await chrome.storage.session.get('saved')).saved")
    version = next(v for v in reversed(versions) if EXTENSION_ID in v["scriptURL"])
    cdp.send("ServiceWorker.stopWorker", {"versionId": version["versionId"]})
    expect(page.get_by_role("status")).to_contain_text("interrupted")
    connect.click()
    expect(page.get_by_role("status")).to_contain_text("Reply verified")
    reply = page.evaluate("async () => (await chrome.storage.session.get('saved')).saved.packet")
    assert not page.evaluate("() => chrome.storage.local.get(null)")
    phone({"run": run, "reply": reply})
    browser.close()
print("PASS · Stopped MV3 worker mid-upload and verified retry against simulated Drive. OAuth mocked.")
