"""Drive HTTP and Google identity doubles around the shipped popup JS.
Only generated test keys and disposable user data pass through stdin.
"""
import os
import hashlib
import json
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

payload = json.load(sys.stdin)
files = payload["files"]
firefox = bool(os.getenv("TEST_FIREFOX_CALLBACK"))
root = Path("dist/capture", "firefox" if firefox else "chromium").resolve()
profile_pass = "disposable test passphrase"
requests = []
account = payload["account"]
failure = None
attempts = []
quick = payload.get("quick")
origin = ("chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html" if quick
          else "http://localhost/index.html")


def route(handler):
    req = handler.request
    url = urlsplit(req.url)
    if url.scheme == 'chrome-extension':
        handler.continue_()
        return
    if url.hostname == "localhost" and url.path in ("/index.html", "/capture.css", "/capture.js", "/qr.js", "/icon-48.png", "/logo-dark.png",
                                                             "/literata.woff2", "/literata-italic.woff2", "/instrument.woff2", "/instrument-bold.woff2"):
        handler.fulfill(path=root / url.path[1:])
        return
    if url.hostname == "localhost" and url.path == "/favicon.ico":
        handler.fulfill(status=204)
        return
    assert url.hostname == "www.googleapis.com"
    headers = {"Access-Control-Allow-Origin": "http://localhost",
               "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
               "Access-Control-Allow-Headers": "Authorization, Content-Type"}
    if req.method == "OPTIONS":
        handler.fulfill(status=204, headers=headers)
        return
    requests.append(url.path)
    assert req.headers.get("authorization") == "Bearer synthetic-grant"
    if url.path == "/drive/v3/about":
        if failure == "revoked":
            handler.fulfill(status=401, headers=headers)
            return
        data = {"user": {"permissionId": account}}
    elif url.path == "/drive/v3/changes/startPageToken":
        data = {"startPageToken": str(len(files))}
    elif url.path == "/drive/v3/changes":
        offset = int(parse_qs(url.query)["pageToken"][0])
        data = {"changes": [{"fileId": f["id"], "file": {
            "id": f["id"], "name": f["name"], "size": str(len(f["body"])),
            "sha256Checksum": hashlib.sha256(f["body"].encode()).hexdigest()
        }} for f in files[offset:]], "newStartPageToken": str(len(files))}
    elif url.path == "/drive/v3/files":
        if failure == "bad-size":
            data = {"files": [{"id": "private_fixture_id", "name": "mnemo-pilot-v1", "size": "0"}]}
            handler.fulfill(body=json.dumps(data), headers=headers, content_type="application/json")
            return
        params = parse_qs(url.query)
        assert params["spaces"] == ["appDataFolder"]
        query = params["q"][0]
        name = query.split("'")[1]
        matches = [f for f in files if (f["name"].startswith(name) if "contains" in query else f["name"] == name)]
        data = {"files": [{"id": f["id"], "name": f["name"], "size": str(len(f["body"])),
                            "sha256Checksum": hashlib.sha256(f["body"].encode()).hexdigest()} for f in matches]}
    elif url.path == "/upload/drive/v3/files":
        parts = req.post_data.split("--mnemo_pilot_boundary")
        meta = json.loads(parts[1].split("\r\n\r\n")[1])
        assert meta["parents"] == ["appDataFolder"]
        value = parts[2].split("\r\n\r\n")[1].strip()
        assert "Browser thought" not in value
        attempts.append((meta["name"], value))
        if failure == "quota":
            error = {"error": {"errors": [{"reason": "storageQuotaExceeded"}], "message": "private fixture detail"}}
            handler.fulfill(status=403, body=json.dumps(error), headers=headers, content_type="application/json")
            return
        file_id = "browser_" + str(len(files))
        files.append({"id": file_id, "name": meta["name"], "body": value})
        if failure == "lost-receipt":
            handler.abort("connectionfailed")
            return
        data = {"id": file_id}
    else:
        item = next(f for f in files if url.path == "/drive/v3/files/" + f["id"])
        handler.fulfill(body=item["body"], headers=headers, content_type="text/plain")
        return
    handler.fulfill(body=json.dumps(data), headers=headers, content_type="application/json")


def start():
    if quick:
        options = {"executable_path": os.environ["BRAVE"]} if os.getenv("BRAVE") else {"channel": "chromium"}
        context = runner.chromium.launch_persistent_context(folder, headless=True, **options,
            args=["--disable-extensions-except=" + str(root), "--load-extension=" + str(root)])
    elif firefox:
        context = runner.firefox.launch_persistent_context(folder, headless=True)
    else:
        context = runner.chromium.launch_persistent_context(folder, headless=True, executable_path=os.getenv("BRAVE"))
    context.route("**/*", route)
    identity = """
      const id = 'lodjlaigpeklkbiamkminfhignogkcnf';
      const redirect = 'https://' + id + '.chromiumapp.org/';
      window.browser = {
        runtime: window.chrome?.runtime?.id ? chrome.runtime : { id },
        identity: {
          getRedirectURL: () => redirect,
          launchWebAuthFlow: async ({url}) => {
            window.grants = (window.grants || 0) + 1;
            const p = new URL(url).searchParams;
            if (p.get('redirect_uri') !== redirect) throw Error();
            return redirect + '#' + new URLSearchParams({state:p.get('state'), token_type:'Bearer',
              scope:p.get('scope'), access_token:'synthetic-grant'});
          }
        },
        tabs: {query: async () => [{id: 2, title: 'Article', url: 'https://example.org/article?secret=one#private'}]},
        scripting: {executeScript: async () => [{result:'Browser thought'}]}
      };
    """
    if firefox:
        identity = identity.replace("'lodjlaigpeklkbiamkminfhignogkcnf'", "'capture-lab@mnemo.invalid'")
        identity = identity.replace("'https://' + id + '.chromiumapp.org/'",
                                    json.dumps(os.environ["TEST_FIREFOX_CALLBACK"]))
    context.add_init_script(identity)
    return context


def uploaded(tab, count):
    """What the fake Drive received, not what the page says it sent."""
    for _ in range(250):
        if len(attempts) == count:
            break
        tab.wait_for_timeout(100)
    assert len(attempts) == count, (len(attempts), count)


def quick_saves():
    global failure
    granted = page.evaluate("window.grants")
    page.click("#more")
    expect(page.locator("#quickToggle")).to_be_visible()
    popup = ctx.new_page()
    popup.goto(origin)
    expect(popup.locator("#enter")).to_have_text("Unlock")
    popup.close()
    page.click("#quickToggle")
    expect(page.locator("#quickToggle")).to_have_attribute("aria-pressed", "true")
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("Synced just now")
    grants = page.evaluate("window.grants")
    expect(page.locator("#threads .meta")).to_contain_text("Study")
    expect(page.locator("#summary")).to_have_text("Synced")
    assert grants == granted  # No second picker after pairing or repeat sync.
    for i in range(2):
        popup = ctx.new_page()
        popup.goto(origin)
        expect(popup.locator("#deskTitle")).to_have_text("Quick capture")
        expect(popup.locator("#summary")).to_have_text("Syncs each save")
        expect(popup.locator("#save")).to_have_text("Save")
        popup.select_option("#thread", "thread")
        if i:
            failure = "revoked"
            # The page is already filled in. Saving it takes one click.
            expect(popup.locator("#url")).to_have_value("https://example.org/article")
        else:
            popup.fill("#note", "Quick note · বই পড়ি")
            # The unlocked tab holds an unfinished note between popups.
            popup.close()
            popup = ctx.new_page()
            popup.goto(origin)
            expect(popup.locator("#note")).to_have_value("Quick note · বই পড়ি")
            expect(popup.locator("#thread")).to_have_value("thread")
        popup.click("#save")
        expect(popup.locator("#status")).to_contain_text("Saved here")
        popup.close()
        if not i:
            uploaded(page, 1)
            expect(page.locator("#status")).to_contain_text("Synced just now")
    expect(page.locator("#status")).to_contain_text("Drive access is unavailable")
    expect(page.locator("#summary")).to_have_text("1 change waiting")
    expect(page.locator("#threads .state")).to_have_text("Waiting to sync")
    expect(page.locator("#threads .name")).to_have_text("Private course")
    assert len(attempts) == 1 and page.evaluate("window.grants") == grants
    failure = None
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("Synced just now")
    expect(page.locator("#summary")).to_have_text("Synced")
    expect(page.locator("#threads .state")).to_have_count(0)
    assert len(attempts) == 2 and page.evaluate("window.grants") == grants + 1
    popup = ctx.new_page()
    popup.goto(origin)
    expect(popup.locator("#capture")).to_be_visible()
    popup.click("#lock")
    for view in [page, popup]:
        expect(view.locator("#enter")).to_have_text("Unlock")
        expect(view.locator("body")).not_to_contain_text("Private course")
    popup.close()
    page.close()
    count = len(requests)
    for action in ('idle', 'off', 'close'):
        owner = ctx.new_page()
        owner.clock.install()
        owner.goto(origin + "#sync")
        owner.fill("#password", profile_pass)
        owner.click("#enter")
        owner.click("#more")
        owner.click("#quickToggle")
        expect(owner.locator("#quickToggle")).to_have_attribute("aria-pressed", "true")
        popup = ctx.new_page()
        if action == 'off':
            # Delay one real port's ready event to model a busy background tab.
            popup.add_init_script("""(() => {
              const connect = chrome.runtime.connect.bind(chrome.runtime);
              chrome.runtime.connect = options => {
                const port = connect(options);
                const listen = port.onMessage.addListener.bind(port.onMessage);
                port.onMessage.addListener = fn => listen(message => {
                  if (message.type !== 'ready') return fn(message);
                  setTimeout(() => { window.delayed = true; fn(message); }, 800);
                });
                return port;
              };
            })()""")
        popup.goto(origin)
        expect(popup.locator("#deskTitle")).to_have_text("Quick capture")
        expect(popup.locator("#save")).to_have_text("Save")
        if action == 'idle':
            owner.clock.fast_forward(121000)
            expect(owner.locator("#enter")).to_have_text("Unlock")
        elif action == 'off':
            assert popup.evaluate("window.delayed")
            owner.click("#quickToggle")
        else:
            owner.close()
        expect(popup.locator("#enter")).to_have_text("Unlock")
        expect(popup.locator("body")).not_to_contain_text("Private course")
        popup.close()
        if not owner.is_closed():
            owner.close()
    assert len(requests) == count
    assert all(w.url.endswith("/capture.js") for w in ctx.service_workers)

    # Device notes are invisible in a paired profile until an explicit copy.
    device = ctx.new_page()
    device.goto(origin + "#device")
    # One browser copies from a notebook with a passphrase, the other without.
    own = bool(os.environ.get("BRAVE"))
    if own:
        device.click("#local")
    else:
        device.click("#withPass")
        device.fill("#password", profile_pass)
        device.fill("#repeat", profile_pass)
        device.click("#enter")
    device.select_option("#category", "health")
    device.fill("#title", "Lab device thread")
    device.fill("#note", "Keep this original")
    device.click("#save")
    expect(device.locator("#summary")).to_be_hidden()
    owner = ctx.new_page()
    owner.goto(origin + "#sync")
    owner.fill("#password", profile_pass)
    owner.click("#enter")
    expect(owner.locator("#threads .name")).to_have_count(1)
    for attempt in range(2):
        owner.click("#more")
        owner.click("#bring summary")
        if own:
            expect(owner.locator("#localPass")).to_be_hidden()
            owner.click("#fromDevice button")
        else:
            owner.fill("#localPass", profile_pass)
            owner.press("#localPass", "Enter")
        expect(owner.locator("#source option")).to_contain_text("Health")
        expect(owner.locator("#threads .name")).to_have_count(1 + attempt)
        owner.click("#copy")
        expect(owner.locator("#threads .name")).to_have_count(2)
        if attempt:
            expect(owner.locator("#status")).to_contain_text("Already copied")
    expect(device.locator("#summary")).to_be_hidden()
    expect(owner.locator("#summary")).to_have_text("1 change waiting")
    owner.select_option("#filterPlace", "waiting")
    expect(owner.locator("#threads .name")).to_have_text(["Lab device thread"])
    owner.select_option("#filterPlace", "drive")
    expect(owner.locator("#threads .name")).to_have_text(["Private course"])
    assert len(requests) == count
    owner.close()
    device.close()


def recover_offline_append():
    # The phone deletion only reaches this browser after its offline save.
    note = "Offline during deletion · বই পড়ি।"

    def unlock(context, sync=False):
        tab = context.new_page()
        if sync:
            tab.clock.install()
        tab.goto(origin + ("#sync" if sync else ""))
        tab.fill("#password", profile_pass)
        tab.click("#enter")
        return tab

    context = start()
    popup = unlock(context)
    popup.select_option("#thread", "thread")
    context.set_offline(True)
    before = len(requests)
    popup.fill("#note", note)
    # Leave out the page. Only the typed text may reach the phone.
    popup.click("#dropPage")
    popup.click("#save")
    expect(popup.locator("#status")).to_contain_text("Saved here")
    assert len(requests) == before
    context.close()

    files.extend(payload["deleted"])
    context = start()
    tab = unlock(context, sync=True)
    expect(tab.locator("#summary")).to_have_text("1 change waiting")
    tab.click("#transfer")
    expect(tab.locator("#status")).to_contain_text("Synced just now")
    expect(tab.locator("#threads .name")).to_have_count(0)
    expect(tab.locator("#choices article")).to_have_count(1)
    expect(tab.locator("#choices")).to_contain_text("Recovered change")
    expect(tab.locator("#choices")).to_contain_text(note)
    restore = tab.get_by_role("button", name="Restore as a new copy")
    tab.once("dialog", lambda dialog: dialog.dismiss())
    restore.click()
    expect(restore).to_be_visible()
    # Everything arrived, but it must not say "Synced" while a choice is open.
    expect(tab.locator("#summary")).to_have_text("1 change to review")
    tab.once("dialog", lambda dialog: dialog.accept())
    restore.press("Enter")
    expect(tab.locator("#status")).to_contain_text("Choice saved")
    expect(tab.locator("#reviews")).to_be_hidden()
    context.close()

    # A restart between restore and upload must preserve the choice.
    context = start()
    tab = unlock(context, sync=True)
    expect(tab.locator("#summary")).to_have_text("1 change waiting")
    sent = len(attempts)
    for _ in range(2):
        tab.click("#transfer")
        expect(tab.locator("#status")).to_contain_text("Synced just now")
        uploaded(tab, sent + 1)
        expect(tab.locator("#summary")).to_have_text("Synced")
        expect(tab.locator("#reviews")).to_be_hidden()
        expect(tab.locator("#threads .name")).to_have_text(["Recovered note"])
        tab.click("#threads .name")
        expect(tab.locator("#reader")).to_contain_text(note)
    assert len(attempts) == 2
    assert all(note not in body for _, body in attempts)
    before = len(requests)
    tab.clock.fast_forward(121000)
    expect(tab.locator("#enter")).to_have_text("Unlock")
    expect(tab.locator("body")).not_to_contain_text(note)
    assert len(requests) == before
    context.close()


with tempfile.TemporaryDirectory() as folder, sync_playwright() as runner:
    expect.set_options(timeout=25000)
    ctx = start()
    page = ctx.new_page()
    page.set_default_timeout(25000)
    page.goto(origin + "#sync")
    failure = "bad-size"
    page.click("#connect")
    expect(page.locator("#status")).to_contain_text("(D08)")
    expect(page.locator("body")).not_to_contain_text("private_fixture_id")
    assert not attempts
    failure = None
    page.click("#connect")
    expect(page.locator("#qr")).to_be_visible()
    page.click("#useCode")
    page.fill("#code", payload["code"])
    page.fill("#password", profile_pass)
    page.fill("#repeat", profile_pass)
    page.click("#enter")
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("Synced just now")
    expect(page.locator("#threads .name")).to_have_count(1)
    if quick:
        quick_saves()
        ctx.close()
        print(json.dumps(files))
        sys.exit(0)
    ctx.close()
    if "deleted" in payload:
        recover_offline_append()
        print(json.dumps(files))
        sys.exit(0)
    count = len(requests)

    ctx = start()
    page = ctx.new_page()
    page.set_default_timeout(25000)
    page.goto(origin)
    page.fill("#password", profile_pass)
    page.click("#enter")
    stale = ctx.new_page()
    stale.goto(origin + "#sync")
    stale.fill("#password", profile_pass)
    stale.click("#enter")
    expect(stale.locator("#transfer")).to_be_visible()
    page.select_option("#thread", "thread")
    page.click("#quote")
    expect(page.locator("#url")).to_have_value("https://example.org/article")
    page.click("#save")
    expect(page.locator("#status")).to_contain_text("Saved here")
    stale.click("#transfer")
    expect(stale.locator("#status")).to_contain_text("Another window saved")
    assert len(requests) == count
    ctx.close()

    def reopen_queue():
        context = start()
        tab = context.new_page()
        tab.goto(origin + "#sync")
        tab.fill("#password", profile_pass)
        tab.click("#enter")
        expect(tab.locator("#summary")).to_have_text("1 change waiting")
        return context, tab

    ctx, page = reopen_queue()
    account = "unrelated-account"
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("Different Google account")
    expect(page.locator("#summary")).to_have_text("1 change waiting")
    assert requests[count:] == ["/drive/v3/about"]
    account = payload["account"]
    failure = "revoked"
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("Drive access is unavailable")
    assert requests[count:] == ["/drive/v3/about"] * 2
    failure = "quota"
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("Google Drive is full")
    expect(page.locator("body")).not_to_contain_text("private fixture detail")
    expect(page.locator("#summary")).to_have_text("1 change waiting")
    assert len(attempts) == 1
    ctx.close()

    # Drive got the retry, but the response never reached the browser.
    failure = "lost-receipt"
    ctx, page = reopen_queue()
    page.click("#transfer")
    expect(page.locator("#status")).to_contain_text("reach Drive")
    expect(page.locator("#summary")).to_have_text("1 change waiting")
    assert len(attempts) == 2 and attempts[0] == attempts[1]
    ctx.close()

    failure = None
    ctx, page = reopen_queue()
    for _ in range(2):
        page.click("#transfer")
        expect(page.locator("#status")).to_contain_text("Synced just now")
        uploaded(page, 2)
        expect(page.locator("#summary")).to_have_text("Synced")
        expect(page.locator("#transfer")).to_be_enabled()
    assert len(attempts) == 2
    ctx.close()
    print(json.dumps(files))
