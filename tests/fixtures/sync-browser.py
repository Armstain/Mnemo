"""Disposable browser profile for the opt-in SQLite / IndexedDB test."""
import json
import os
import sys
import tempfile

from playwright.sync_api import sync_playwright

payload = json.load(sys.stdin)
origin = "http://localhost/index.html"
with tempfile.TemporaryDirectory() as profile, sync_playwright() as playwright:
    for restart in (False, True):
        context = playwright.chromium.launch_persistent_context(
            profile, executable_path=os.environ["CHROMIUM"], headless=True,
            args=["--disable-background-networking"],
        )
        try:
            context.route("**/*", lambda route: route.fulfill(
                content_type="text/html", body="<title>Local sync test</title>"
            ) if route.request.url == origin else route.abort())
            page = context.new_page()
            page.goto(origin)
            page.add_script_tag(path=sys.argv[1])
            result = page.evaluate("input => MnemoTest.exchange(input)", dict(payload, restart=restart))
        finally:
            context.close()
    print(json.dumps(result))
