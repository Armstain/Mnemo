"""Offline WCAG checks against built popup resources. axe-core is a test dependency only."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path('dist/capture/chromium').resolve()
axe = Path(os.environ['AXE_PATH']).read_text()
url = 'http://localhost/index.html'
errors = []


def check(page, screen):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    issues = page.evaluate("""async () => {
      const result = await axe.run(document, {runOnly: {type: 'tag',
        values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
      return result.violations.map(rule => [rule.id, rule.nodes.map(n => n.target)]);
    }""")
    if issues:
        errors.append((screen, issues))


def serve(route):
    name = route.request.url.removeprefix('http://localhost/').split('?')[0]
    if name in ('index.html', 'capture.css', 'capture.js', 'icon-48.png', 'logo-dark.png',
                'literata.woff2', 'literata-italic.woff2', 'instrument.woff2', 'instrument-bold.woff2'):
        route.fulfill(path=root / name)
    elif name == 'favicon.ico':
        route.fulfill(status=204)
    else:
        errors.append(('unexpected request', route.request.resource_type))
        route.abort()


with sync_playwright() as runner:
    browser = runner.chromium.launch(channel='chromium', headless=True)
    try:
        for theme in ('light', 'dark'):
            ctx = browser.new_context(viewport={'width': 320, 'height': 580}, color_scheme=theme)
            ctx.add_init_script(script=axe)
            ctx.route('**/*', serve)
            page = ctx.new_page()
            page.set_default_timeout(12000)
            page.goto(url)
            expect(page.locator('#restoreTab')).to_be_visible()
            logo = page.locator('header img')
            expected = 'logo-dark.png' if theme == 'dark' else 'icon-48.png'
            assert logo.evaluate('img => img.currentSrc').endswith('/' + expected)
            assert logo.evaluate('img => img.naturalWidth === 48 && img.clientWidth === 24')
            assert logo.evaluate("img => getComputedStyle(img.parentElement, '::before').content === 'none'")
            check(page, theme + ' create')
            page.click('#drive')
            expect(page.locator('#connect')).to_be_visible()
            check(page, theme + ' pairing')
            page.goto(url + '?restore#restore')
            expect(page.locator('#restoreForm')).to_be_visible()
            check(page, theme + ' restore')
            page.goto(url)
            page.fill('#password', 'temporary password')
            page.fill('#repeat', 'temporary password')
            page.press('#repeat', 'Enter')
            expect(page.locator('#capture')).to_be_visible()
            check(page, theme + ' capture')
            page.fill('#note', 'Study · বই পড়ি')
            page.press('#title', 'Enter')
            expect(page.locator('#status')).to_have_text('Saved in this browser.')
            page.fill('#note', '## Plan\n**Key claim:** see [table 3](https://example.org/t)\n\n- first\n1. second\n> said\n`code`')
            page.click('#save')
            expect(page.locator('#threads .name')).to_have_count(2)
            page.click('#more')
            page.click('#backup summary')
            check(page, theme + ' saved, recent and menu')
            page.click('#more')
            page.click('#browse')
            check(page, theme + ' library')
            page.locator('#threads .name').first.click()
            expect(page.locator('#readerBody strong')).to_be_visible()
            check(page, theme + ' reading')
            page.click('#append')
            page.fill('#note', 'Groceries\n- milk\n- [x] eggs')
            page.click('#save')
            expect(page.locator('#note')).to_have_value('')
            page.locator('#threads .name').first.click()
            expect(page.locator('#readerBody input')).to_have_count(2)
            check(page, theme + ' checklist')
            page.click('#edit')
            check(page, theme + ' editing a thread')
            page.click('#cancelThread')
            page.locator('.entry button').last.click()
            check(page, theme + ' editing a note')
            page.keyboard.press('Escape')
            page.set_viewport_size({'width': 1100, 'height': 800})
            page.goto(url + '?full#app')
            page.fill('#password', 'temporary password')
            page.press('#password', 'Enter')
            expect(page.locator('#capture')).to_be_visible()
            check(page, theme + ' full page')
            page.locator('#threads .name').first.click()
            expect(page.locator('#readerBody strong')).to_be_visible()
            check(page, theme + ' reading, full page')
            page.set_viewport_size({'width': 320, 'height': 580})
            page.click('#lock')
            page.fill('#password', 'wrong')
            page.press('#password', 'Enter')
            expect(page.locator('#password')).to_be_focused()
            expect(page.locator('#fieldError')).to_be_visible()
            check(page, theme + ' unlock error')
            ctx.close()
    finally:
        browser.close()
assert not errors, errors
print('PASS automated accessibility checks for thirteen screens in both themes at 320px')
