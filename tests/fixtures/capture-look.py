"""Page prefill, reading view and safe formatting. capture-file.py checks the full tab."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

folder = str(Path('dist/capture/chromium').resolve())
origin = 'chrome-extension://lodjlaigpeklkbiamkminfhignogkcnf/index.html'
password = 'disposable layout passphrase'
article = 'https://example.org/article'
hostile = '\n'.join([
    '## Plan', '**Key claim:** বই *পড়ি*', '', '- first', '- [x] second', '> quoted', '',
    '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>',
    '[bad](javascript:window.hacked=1) ![pic](https://example.net/track.png)',
    '[good](https://example.org/table)'])


def unlock(page, fresh=False):
    expect(page.locator('#password')).to_be_focused()
    page.fill('#password', password)
    if fresh:
        page.fill('#repeat', password)
    page.keyboard.press('Enter')
    expect(page.locator('#desk')).to_be_visible()


def popup(ctx, address=article + '?utm=secret#part', title='Article title'):
    page = ctx.new_page()
    page.set_viewport_size({'width': 380, 'height': 600})
    page.add_init_script('if (chrome.tabs) chrome.tabs.query = async () => [%s]' %
                         ('{id: 2, title: "%s", url: "%s"}' % (title, address)))
    page.goto(origin)
    return page


def prefill(ctx):
    page = popup(ctx)
    page.click('#withPass')
    unlock(page, True)
    # The page is ready to save, without its tracking, and the note has focus.
    expect(page.locator('#url')).to_have_value(article)
    expect(page.locator('#title')).to_have_value('Article title')
    expect(page.locator('#note')).to_be_focused()
    box = page.locator('#save').bounding_box()
    assert box['y'] + box['height'] <= 600, 'Save must be visible without scrolling'
    assert page.locator('#note').bounding_box()['y'] < page.locator('#thread').bounding_box()['y']
    page.close()

    # On its own the page is not something people wrote, so it is not a draft.
    page = popup(ctx, 'https://example.org/other', 'Other title')
    assert not page.evaluate("Object.keys(localStorage).some(key => key.startsWith('mnemo-draft'))")
    unlock(page)
    expect(page.locator('#url')).to_have_value('https://example.org/other')
    expect(page.locator('#status')).to_be_empty()
    # Removing it is one click, and the choice is kept.
    page.click('#dropPage')
    for field in ('#url', '#title'):
        expect(page.locator(field)).to_have_value('')
    expect(page.locator('#note')).to_be_focused()
    page.close()
    page = popup(ctx)
    unlock(page)
    expect(page.locator('#link')).to_be_visible()
    expect(page.locator('#url')).to_have_value('')
    page.click('#link')
    expect(page.locator('#url')).to_have_value(article)
    page.fill('#note', hostile)
    page.click('#save')
    expect(page.locator('#status')).to_have_text('Saved in this browser.')
    expect(page.locator('#url')).to_have_value('')
    page.close()

    # Browser pages cannot be read. That is normal and needs no message.
    page = popup(ctx, 'chrome://settings', 'Settings')
    unlock(page)
    expect(page.locator('#note')).to_be_focused()
    expect(page.locator('#url')).to_have_value('')
    expect(page.locator('#link')).to_be_hidden()
    expect(page.locator('#quote')).to_be_hidden()
    expect(page.locator('#addLink')).to_be_visible()
    expect(page.locator('#status')).to_be_empty()
    page.fill('#note', 'Another thread')
    page.click('#save')
    expect(page.locator('#threads .name')).to_have_count(2)
    return page


def appending(ctx):
    page = popup(ctx)
    unlock(page)
    expect(page.locator('#url')).to_have_value(article)
    page.click('#browse')
    page.locator('#threads .name', has_text='Another thread').click()
    page.click('#append')
    # A note added to a thread is about the thread, not the page behind it.
    expect(page.locator('#url')).to_have_value('')
    expect(page.locator('#link')).to_be_visible()
    page.close()
    # That was not a request to stop filling in pages.
    page = popup(ctx)
    unlock(page)
    expect(page.locator('#url')).to_have_value(article)
    page.close()


def reading(page):
    page.click('#browse')
    row = page.locator('#threads .name', has_text='Article title')
    row.press('Enter')
    # The popup shows one thing at a time.
    expect(page.locator('#readerTitle')).to_be_focused()
    expect(page.locator('#recent')).to_be_hidden()
    expect(page.locator('#capture')).to_be_hidden()
    body = page.locator('#readerBody')
    expect(body.locator('h3')).to_have_text('Plan')
    expect(body.locator('strong')).to_have_text('Key claim:')
    expect(body.locator('em')).to_have_text('পড়ি')
    expect(body.locator('.item')).to_have_count(2)
    expect(body.locator('blockquote')).to_have_text('quoted')
    # Untrusted text stays text. Nothing runs and nothing loads.
    expect(body.locator('img,script,iframe,style')).to_have_count(0)
    expect(body).to_contain_text('<script>window.hacked=1</script>')
    links = body.locator('a').evaluate_all('list => list.map(a => [a.href, a.rel, a.target])')
    assert links and all(href.startswith('https://') and 'noopener' in rel and target == '_blank'
                         for href, rel, target in links), links
    assert 'https://example.org/table' in [link[0] for link in links]
    assert page.evaluate('window.hacked') is None
    page.click('#back')
    expect(row).to_be_focused()
    row.click()
    page.keyboard.press('Escape')
    expect(page.locator('#reader')).to_be_hidden()
    expect(row).to_be_focused()
    row.click()
    page.click('#append')
    expect(page.locator('#note')).to_be_focused()
    expect(page.locator('#thread')).not_to_have_value('')
    expect(page.locator('#capture')).to_be_visible()
    # An old message must not follow people to the next screen.
    page.fill('#note', 'Follow-up')
    page.click('#save')
    expect(page.locator('#status')).to_have_text('Saved in this browser.')
    page.click('#browse')
    expect(page.locator('#status')).to_be_empty()
    page.close()


with sync_playwright() as runner:
    for engine in ('chromium', 'brave') if os.getenv('BRAVE') else ('chromium',):
        options = {'executable_path': os.environ['BRAVE']} if engine == 'brave' else {'channel': 'chromium'}
        with TemporaryDirectory() as profile:
            ctx = runner.chromium.launch_persistent_context(profile, headless=True, offline=True, **options,
                args=['--disable-extensions-except=' + folder, '--load-extension=' + folder])
            traffic = []
            ctx.on('request', lambda r: traffic.append(r.url) if r.url.startswith('http') else None)
            try:
                expect.set_options(timeout=15000)
                reading(prefill(ctx))
                appending(ctx)
                assert not traffic, traffic
                print('PASS', engine, 'page prefill, reading view and safe formatting')
            finally:
                ctx.close()
