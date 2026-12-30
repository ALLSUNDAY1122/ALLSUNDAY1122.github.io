// EPUB PoC matrix harness (runs inside WKWebView, scheme epubpoc://).
// Not the production reader. It opens each test book through the
// base64-free custom-scheme route and reports machine-readable results
// to the native side via window.webkit.messageHandlers.poc (or console).
//
// foliate-js is bundled by CI into poc/foliate-bundle.js from
// readest/foliate-js pinned at 6170e9c19a7ae3d7bc76473d71e1df575eaf74a2
// (MIT). Readest app code (AGPL) is not used.
import 'epubpoc://app/poc/foliate-bundle.js'

const results = []
const statusEl = document.getElementById('status')
const report = (name, pass, detail) => {
    results.push({ name, pass: !!pass, detail: String(detail ?? '') })
    statusEl.textContent = `poc: ${name} ${pass ? 'PASS' : 'FAIL'}`
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const waitRelocate = (view, timeout = 8000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('relocate timeout')), timeout)
    view.addEventListener('relocate', e => { clearTimeout(t); resolve(e.detail) }, { once: true })
})

async function openBook(name) {
    const old = document.querySelector('foliate-view')
    old?.close?.()
    old?.remove()
    const view = document.createElement('foliate-view')
    document.body.append(view)
    const firstRelocate = waitRelocate(view)
    firstRelocate.catch(() => {})
    // Base64-free route under test: native WKURLSchemeHandler serves the
    // .epub file from the app container; foliate-js fetches this URL.
    await view.open(`epubpoc://book/${name}`)
    // Security layer 2: sanitize chapter XHTML before rendering.
    view.book?.transformTarget?.addEventListener('data', ({ detail }) => {
        detail.data = Promise.resolve(detail.data).then(data =>
            typeof data === 'string' && /xhtml|html|xml/.test(detail.type ?? '')
                ? window.PocSanitize.sanitizeChapter(data) : data)
    })
    await view.init({ showTextStart: true })
    await firstRelocate
    return view
}

const visibleText = view => {
    // relocate detail.range covers the visible area in paginator mode.
    return view.lastLocation?.range?.toString() ?? ''
}

async function testVertical() {
    const view = await openBook('vertical.epub')
    report('vertical:open', true, view.book?.metadata?.title ?? '')
    report('vertical:dir-rtl', view.book?.dir === 'rtl', view.book?.dir)
    // Page forward collecting line markers; assert strictly increasing,
    // no marker repeated across a page boundary in a way that indicates
    // overlap, and no large gaps (missing columns).
    const seen = []
    for (let i = 0; i < 30; i++) {
        const text = visibleText(view)
        for (const m of text.matchAll(/L(\d{4})/g)) seen.push(Number(m[1]))
        const p = waitRelocate(view).catch(() => null)
        view.renderer.next()
        if (!await p) break
        await sleep(120)
    }
    const uniq = [...new Set(seen)]
    const sorted = [...uniq].sort((a, b) => a - b)
    const gaps = []
    for (let i = 1; i < sorted.length; i++)
        if (sorted[i] - sorted[i - 1] > 40) gaps.push(`${sorted[i - 1]}->${sorted[i]}`)
    report('vertical:markers-monotonic', JSON.stringify(uniq) === JSON.stringify(sorted),
        `markers=${uniq.length}`)
    report('vertical:no-large-gaps', gaps.length === 0, gaps.join(','))
    // Slider jump (goToFraction) must not crash and must relocate.
    const p = waitRelocate(view)
    await view.goToFraction(0.5)
    const loc = await p
    report('vertical:slider-jump', !!loc, `fraction=${loc?.fraction}`)
    // Position restore: capture CFI, jump away, return.
    const cfi = view.lastLocation?.cfi
    if (cfi) {
        await view.goToFraction(0.9)
        await sleep(300)
        const p2 = waitRelocate(view)
        await view.goTo(cfi)
        await p2
        report('vertical:cfi-restore', view.lastLocation?.cfi === cfi,
            `${cfi} -> ${view.lastLocation?.cfi}`)
    } else report('vertical:cfi-restore', false, 'no CFI in lastLocation')
    // Font maximum: enlarge and confirm still relocates with text.
    view.renderer.setStyles?.('html { font-size: 200% !important; }')
    await sleep(600)
    report('vertical:font-max', visibleText(view).length > 0,
        `chars=${visibleText(view).length}`)
}

async function testHorizontal() {
    const view = await openBook('horizontal.epub')
    report('horizontal:open', true, view.book?.dir)
    const p = waitRelocate(view)
    view.renderer.next()
    report('horizontal:next', !!(await p), '')
}

async function testFixed() {
    const view = await openBook('fixed-rtl.epub')
    report('fixed:open', true, view.book?.dir)
    report('fixed:dir-rtl', view.book?.dir === 'rtl', view.book?.dir)
    await sleep(800)
    // Fixed-layout renderer should contain page image(s) in shadow DOM/iframe.
    const html = view.renderer?.shadowRoot?.innerHTML ?? ''
    report('fixed:page-rendered', html.length > 0, `shadow=${html.length}`)
    const p = waitRelocate(view).catch(() => null)
    view.renderer.next()
    report('fixed:next', !!(await p), '')
}

async function testMalicious() {
    window.__pocPwned = false
    const view = await openBook('malicious.epub')
    await sleep(1000)
    report('malicious:no-script-exec', window.__pocPwned !== true,
        `pwned=${window.__pocPwned}`)
    report('malicious:book-opened', !!view.book, '')
}

async function testBroken() {
    let failed = false
    try { await openBook('broken.epub') } catch { failed = true }
    report('broken:rejected-with-error', failed, '')
    // Recovery: a good book must still open afterwards (no white-screen lock).
    const view = await openBook('horizontal.epub')
    report('broken:recovery-open', !!view.book, '')
}

async function main() {
    const t0 = performance.now()
    for (const [name, fn] of [
        ['vertical', testVertical], ['horizontal', testHorizontal],
        ['fixed', testFixed], ['malicious', testMalicious], ['broken', testBroken],
    ]) {
        try { await fn() }
        catch (e) { report(`${name}:exception`, false, e?.message ?? e) }
    }
    const summary = {
        pass: results.every(r => r.pass),
        elapsedMs: Math.round(performance.now() - t0),
        results,
    }
    statusEl.textContent = `poc: done pass=${summary.pass}`
    const payload = JSON.stringify(summary)
    if (window.webkit?.messageHandlers?.poc)
        window.webkit.messageHandlers.poc.postMessage(payload)
    console.log('POC_RESULT ' + payload)
}
main()
