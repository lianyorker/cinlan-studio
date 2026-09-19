import assert from 'node:assert/strict'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const LOCAL_ID = 'history-regression-live-local'

function installHistoryFixture(png) {
  const originalFetch = window.fetch.bind(window)
  const state = window.__cinlanHistoryRegression = {
    requests: [],
    deleted: [],
    failInitialHistory: true,
    failPageOnce: 0,
    section: () => [...document.querySelectorAll('[data-testid="history-work-count"]')].find((node) => node.offsetParent != null)?.closest('section'),
  }
  const now = Date.now()
  const image = 'data:image/png;base64,' + png
  const record = (name, prompt, status, expected, resultCount, age) => ({
    id: 'job_history_regression_' + name,
    type: 'image', model: 'mock-sync-image', prompt, status,
    expected_count: expected,
    result_url: resultCount ? image : null,
    result_urls: Array.from({ length: resultCount }, () => image),
    thumbnail_url: null, credits_used: 0,
    created_at: new Date(now - age * 1000).toISOString(),
    error: status === 'FAILED' ? 'History regression failure' : null,
  })
  const failures = Array.from({ length: 24 }, (_, index) => record('failed_' + index, 'Failed attempt ' + index, 'FAILED', 1, 0, index))
  const works = [
    record('group', 'Four outputs', 'COMPLETED', 4, 4, 25),
    record('newer', 'Shared partial prompt', 'COMPLETED', 1, 1, 26),
    record('partial', 'Shared partial prompt', 'PARTIAL_SUCCESS', 2, 1, 27),
    record('partial_unique', 'Partial without a newer attempt', 'PARTIAL_SUCCESS', 2, 1, 28),
    record('single', 'Independent work', 'COMPLETED', 1, 1, 29),
  ]
  const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } })
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href)
    const method = (init?.method || (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()
    if (url.pathname === '/api/v1/creative/config' && method === 'GET') {
      return json({ enabled: true, database: 'postgresql', asset_storage: 'filesystem', planner_enabled: true,
        features: { image: true, text: true, video: true }, api_key_login_enabled: true,
        feature_status: Object.fromEntries(['image', 'text', 'video'].map((kind) => [kind, { configured: true, available: true, degraded: false, group_id: 7 }])),
      })
    }
    if (url.pathname === '/api/v1/generations' && method === 'GET') {
      const page = Number(url.searchParams.get('page') || 1)
      const type = url.searchParams.get('type')
      state.requests.push({ page, type })
      if (type === null && page === 1 && state.failInitialHistory) {
        throw new TypeError('Intentional initial history request failure')
      }
      if (type === null && page === state.failPageOnce) {
        state.failPageOnce = 0
        throw new TypeError('Intentional history refresh page failure')
      }
      const remainingFailures = failures.filter((item) => !state.deleted.includes(item.id))
      const remaining = works.filter((item) => !state.deleted.includes(item.id))
      if (type === 'image') {
        return json({ generations: [failures[0], works[3]], pagination: { page, pageSize: 24, totalCount: 2, workCount: 1, totalPages: 1, hasMore: false } })
      }
      const generations = type === 'video' ? [] : page === 1 ? remainingFailures : page === 2 ? remaining : []
      return json({ generations, pagination: {
        page, pageSize: 24, totalCount: type === 'video' ? 0 : remainingFailures.length + remaining.length,
        workCount: type === 'video' ? 0 : remaining.reduce((sum, item) => sum + item.result_urls.length, 0),
        totalPages: type === 'video' ? 0 : 2, hasMore: type !== 'video' && page === 1,
      } })
    }
    if (url.pathname === '/api/v1/creative/jobs' && method === 'GET') {
      return json({ jobs: [], pagination: { page: 1, pageSize: 100, totalCount: 0, totalPages: 0, hasMore: false } })
    }
    if (url.pathname.startsWith('/api/v1/creative/jobs/job_history_regression_') && method === 'DELETE') {
      state.deleted.push(decodeURIComponent(url.pathname.split('/').pop()))
      return new Response(null, { status: 204 })
    }
    return originalFetch(input, init)
  }
}

/** Run after login, before the smoke test creates local works. Restores the page and mocks. */
export async function runHistoryBrowserRegression(client, { waitForEvaluation, click }) {
  const originalLocale = await client.evaluate('localStorage.getItem("locale")')
  const { identifier } = await client.send('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + installHistoryFixture.toString() + ')(' + JSON.stringify(PNG) + ')',
  })
  try {
    await client.evaluate('localStorage.setItem("locale", "en")')
    await client.send('Page.reload')
    await waitForEvaluation(client, 'document.readyState === "complete" && [...document.querySelectorAll("button")].some((item) => item.getAttribute("aria-label") === "History")', 30_000)
    await click(client, 'item.getAttribute("aria-label") === "Image" && item.offsetParent != null')
    await waitForEvaluation(client, "[...document.querySelectorAll('button')].some((item) => item.textContent.includes('Retry') && item.offsetParent != null)")
    const partialTaskSelector = JSON.stringify('[data-history-key="cloud:job_history_regression_partial_unique:output:1"]')
    const partialTaskActions = await client.evaluate('(() => { const card = [...document.querySelectorAll(' + partialTaskSelector + ')].find((item) => item.offsetParent != null); return card ? [...card.querySelectorAll("button")].length : -1; })()')
    assert.equal(partialTaskActions, 0, 'Partial success exposed an unsupported retry or a delete action that would remove successful outputs')
    await click(client, 'item.getAttribute("aria-label") === "History" && item.offsetParent != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression.section()?.querySelector("[data-testid=history-load-error] button") != null')
    const initialPages = await client.evaluate('window.__cinlanHistoryRegression.requests.filter((item) => item.type === null).map((item) => item.page)')
    assert.ok(initialPages.length > 0 && initialPages.every((page) => page === 1), "Initial history failure skipped straight to another page")
    await client.evaluate('window.__cinlanHistoryRegression.failInitialHistory = false')
    await click(client, 'item.closest("[data-testid=history-load-error]") && item.offsetParent != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression?.section()?.querySelectorAll("[data-history-key^=\\"cloud:job_history_regression_failed_\\"]").length === 24')
    assert.equal(await client.evaluate('Boolean(window.__cinlanHistoryRegression.section().querySelector("[data-testid=history-gallery]"))'), false, 'The first page must contain only failed tasks to exercise the paging regression')
    assert.equal(await client.evaluate('Boolean(window.__cinlanHistoryRegression.section().querySelector("[data-testid=history-load-more-sentinel] button"))'), true, 'A task-only first page has no load-more action')
    await click(client, 'item.closest("[data-testid=history-load-more-sentinel]") && item.offsetParent != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression.section()?.querySelectorAll("[data-testid=history-gallery] [data-history-key^=\\"cloud:job_history_regression_\\"]").length === 8')
    const partial = await client.evaluate('(() => { const section = window.__cinlanHistoryRegression.section(); return { output: Boolean(section.querySelector("[data-history-key=\\"cloud:job_history_regression_partial:output:0\\"]")), siblingDelete: Boolean(section.querySelector("[data-history-key=\\"cloud:job_history_regression_partial_unique:output:1\\"] [data-testid=delete-creative-job]")), siblingRetry: [...(section.querySelector("[data-history-key=\\"cloud:job_history_regression_partial_unique:output:1\\"]")?.querySelectorAll("button") || [])].some((button) => button.textContent.includes("Retry")) }; })()')
    assert.deepEqual(partial, { output: true, siblingDelete: false, siblingRetry: false }, 'Partial success lost an output or exposed a destructive/unsupported failure action')

    // Deleting a failed task refreshes every loaded page. Reject page two once.
    const gallerySelector = JSON.stringify('[data-testid=history-gallery] [data-history-key^="cloud:job_history_regression_"]')
    const workCountBeforeFailure = await client.evaluate('window.__cinlanHistoryRegression.section().querySelector("[data-testid=history-work-count]").textContent')
    await client.evaluate('window.__cinlanHistoryRegression.failPageOnce = 2')
    const failedTaskSelector = JSON.stringify('[data-history-key="cloud:job_history_regression_failed_23:output:0"]')
    await click(client, 'item.getAttribute("data-testid") === "delete-creative-job" && item.closest(' + failedTaskSelector + ') && item.offsetParent != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression.section()?.querySelector("[data-testid=history-load-error]") != null')
    assert.equal(await client.evaluate('window.__cinlanHistoryRegression.section().querySelectorAll(' + gallerySelector + ').length'), 8, 'A failed remote refresh erased already-loaded works')
    assert.equal(await client.evaluate('window.__cinlanHistoryRegression.section().querySelector("[data-testid=history-work-count]").textContent'), workCountBeforeFailure, 'A failed remote refresh reset the work count')
    const requestsBeforeRetry = await client.evaluate('window.__cinlanHistoryRegression.requests.length')
    await click(client, 'item.closest("[data-testid=history-load-error]") && item.offsetParent != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression.section()?.querySelector("[data-testid=history-load-error]") === null')
    assert.deepEqual(await client.evaluate('window.__cinlanHistoryRegression.requests.slice(' + requestsBeforeRetry + ').filter((item) => item.type === null).map((item) => item.page)'), [1, 2], 'Retry must reload the failed page instead of advancing the pagination cursor')
    assert.equal(await client.evaluate('window.__cinlanHistoryRegression.section().querySelectorAll(' + gallerySelector + ').length'), 8, 'Retry lost the previously loaded second page')

    await click(client, 'item.textContent?.trim() === "Manage" && item.offsetParent != null')
    await click(client, 'item.closest("[data-history-key=\\"cloud:job_history_regression_group:output:0\\"]") && item.offsetParent != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression.section()?.innerText.includes("Delete selected (4)")')
    const selected = await client.evaluate('[...window.__cinlanHistoryRegression.section().querySelectorAll("[data-testid=history-gallery] [data-history-key]")].filter((node) => node.classList.contains("ring-2")).map((node) => node.dataset.historyKey)')
    assert.equal(selected.length, 4, 'Selecting one output did not select its entire four-output job')
    assert.equal(selected.every((key) => key.startsWith('cloud:job_history_regression_group:')), true, 'Group selection affected another job')
    await click(client, 'item.closest("[data-history-key=\\"cloud:job_history_regression_group:output:2\\"]") && item.offsetParent != null')
    await waitForEvaluation(client, '!window.__cinlanHistoryRegression.section()?.innerText.includes("Delete selected")')
    await click(client, 'item.closest("[data-history-key=\\"cloud:job_history_regression_group:output:0\\"]") && item.offsetParent != null')
    await click(client, 'item.textContent?.trim() === "Delete selected (4)" && item.offsetParent != null')
    await waitForEvaluation(client, '!window.__cinlanHistoryRegression.section()?.querySelector("[data-history-key=\\"cloud:job_history_regression_group:output:0\\"]")')
    assert.deepEqual(await client.evaluate('window.__cinlanHistoryRegression.deleted'), ['job_history_regression_failed_23', 'job_history_regression_group'], 'Deleting the selected group must send exactly one job deletion')
    await click(client, 'item.textContent?.trim() === "Done" && item.offsetParent != null')

    // A background text generation can save while the paginated History surface is visible.
    const requestsBeforeLocalWrite = await client.evaluate('window.__cinlanHistoryRegression.requests.length')
    await client.evaluate('(async () => { const { history_scope: ownerScope } = await fetch("/api/v1/me").then((response) => response.json()); window.__cinlanHistoryRegression.ownerScope = ownerScope; return new Promise((resolve, reject) => { const request = indexedDB.open("cinlan-studio-history", 2); request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains("owned-items")) request.result.createObjectStore("owned-items", { keyPath: ["ownerScope", "id"] }).createIndex("ownerScope", "ownerScope"); }; request.onerror = () => reject(request.error); request.onsuccess = () => { const db = request.result; const transaction = db.transaction("owned-items", "readwrite"); transaction.objectStore("owned-items").put({ ownerScope, id: ' + JSON.stringify(LOCAL_ID) + ', type: "text", source: "cloud", model: "mock-text", prompt: "New hidden-history text result", textResult: "Live local history result", status: "COMPLETED", createdAt: Date.now() }); transaction.onerror = () => reject(transaction.error); transaction.oncomplete = () => { db.close(); window.dispatchEvent(new CustomEvent("cinlan:local-history-changed", { detail: { ownerScope } })); resolve(true); }; }; }); })()' )
    await waitForEvaluation(client, 'document.querySelector("[data-history-key=\\"cloud:' + LOCAL_ID + '\\"]") != null')
    await waitForEvaluation(client, 'window.__cinlanHistoryRegression.section()?.querySelector("[data-history-key=\\"cloud:' + LOCAL_ID + '\\"]") != null')
    assert.equal(await client.evaluate('window.__cinlanHistoryRegression.requests.length'), requestsBeforeLocalWrite, 'Local history notification re-fetched remote pages')
    assert.equal(await client.evaluate('window.__cinlanHistoryRegression.section().querySelectorAll("[data-testid=history-gallery] [data-history-key^=\\"cloud:job_history_regression_\\"]").length'), 4, 'Local history notification lost already-loaded remote page two')
    console.log('History browser regression passed: task-only paging, grouped deletion, partial outputs, live local history, remote failure recovery')
  } finally {
    await client.evaluate('new Promise((resolve) => { const request = indexedDB.open("cinlan-studio-history", 2); request.onerror = () => resolve(false); request.onsuccess = () => { const db = request.result; const ownerScope = window.__cinlanHistoryRegression?.ownerScope; if (!ownerScope || !db.objectStoreNames.contains("owned-items")) { db.close(); resolve(true); return; } const transaction = db.transaction("owned-items", "readwrite"); transaction.objectStore("owned-items").delete([ownerScope, ' + JSON.stringify(LOCAL_ID) + ']); transaction.oncomplete = () => { db.close(); resolve(true); }; transaction.onerror = () => { db.close(); resolve(false); }; }; })').catch(() => {})
    await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    await client.evaluate(originalLocale === null ? 'localStorage.removeItem("locale")' : 'localStorage.setItem("locale", ' + JSON.stringify(originalLocale) + ')')
    await client.send('Page.reload')
    await waitForEvaluation(client, 'document.readyState === "complete" && document.querySelector("textarea") != null', 30_000)
  }
}
