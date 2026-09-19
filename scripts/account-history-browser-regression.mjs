import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SCOPES = { a: 'history_v1_' + 'a'.repeat(64), b: 'history_v1_' + 'b'.repeat(64), key1: 'history_v1_' + 'c'.repeat(64), key2: 'history_v1_' + 'd'.repeat(64) }

function installAccountFixture(scopes) {
  localStorage.setItem('locale', 'en')
  const firstPage = !localStorage.getItem('__account-fixture-initialized')
  if (firstPage) {
    localStorage.setItem('__account-fixture-initialized', '1')
    localStorage.setItem('__account-fixture-owner', 'a')
  }
  const originalFetch = window.fetch
  const originalGetAll = IDBObjectStore.prototype.getAll
  const originalObjectUrl = URL.createObjectURL
  const originalAnchorClick = HTMLAnchorElement.prototype.click
  const encoder = new TextEncoder()
  const state = window.__accountHistoryRegression = {
    scopes, meOwners: [], textRequests: [], legacyReads: 0, holdHistory: false, logoutCalls: 0,
    get current() { return localStorage.getItem('__account-fixture-owner') },
    set current(owner) { if (owner) localStorage.setItem('__account-fixture-owner', owner); else localStorage.removeItem('__account-fixture-owner') },
    seed: firstPage ? new Promise((resolve, reject) => {
      const request = indexedDB.open('cinlan-studio-history', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('items', { keyPath: 'id' })
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('items', 'readwrite')
        tx.objectStore('items').put({ id: 'legacy-unassigned', type: 'text', source: 'cloud', model: 'Old model', prompt: 'LEGACY_PRIVATE_PROMPT', textResult: 'LEGACY_PRIVATE_CONTENT', status: 'COMPLETED', createdAt: 1 })
        tx.oncomplete = () => { db.close(); resolve(true) }
        tx.onerror = () => reject(tx.error)
      }
    }) : Promise.resolve(true),
    restore() {
      window.fetch = originalFetch
      IDBObjectStore.prototype.getAll = originalGetAll
      URL.createObjectURL = originalObjectUrl
      HTMLAnchorElement.prototype.click = originalAnchorClick
      state.releaseHistory?.()
      state.releaseLogout?.()
      state.releaseKeyChange?.()
      for (const request of state.textRequests) { if (!request.cancelled) { try { request.controller.error(new DOMException('Fixture closed', 'AbortError')) } catch {} } }
    },
  }
  IDBObjectStore.prototype.getAll = function (...args) { if (this.name === 'items') state.legacyReads++; return originalGetAll.apply(this, args) }
  URL.createObjectURL = function (blob) { if (blob.type === 'application/json') state.archiveBlob = blob; return originalObjectUrl.call(this, blob) }
  HTMLAnchorElement.prototype.click = function () {
    if (this.download === 'cinlan-unassigned-history.json') { state.archivePromise = state.archiveBlob.text().then((text) => { state.archive = JSON.parse(text) }); return }
    return originalAnchorClick.call(this)
  }
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const pagination = { page: 1, pageSize: 24, totalCount: 0, workCount: 0, totalPages: 1, hasMore: false }
  const user = (owner) => ({ id: owner.startsWith('key') ? 'api-key' : owner === 'a' ? 1 : 2, email: owner.startsWith('key') ? null : owner + '@account.test', name: owner, credits: 100, currency: 'USD', history_scope: scopes[owner] })
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href)
    const path = url.pathname
    if (path === '/api/v1/me') {
      await state.seed
      const owner = state.current
      state.meOwners.push(owner)
      return owner ? json(user(owner)) : json({ code: 'AUTH_REQUIRED' }, 401)
    }
    if (path === '/api/v1/auth/login') {
      const body = JSON.parse(init.body)
      if (body.email === 'b@account.test') return json({ requires_2fa: true, temp_token: 'account-fixture-2fa' })
      state.current = 'a'
      return json({ user: { id: 1, email: 'a@account.test' } })
    }
    if (path === '/api/v1/auth/login/2fa') { state.current = 'b'; return json({ user: { id: 2, email: 'b@account.test' } }) }
    if (path === '/api/v1/auth/key') {
      if (state.holdKeyChange) await new Promise((resolve) => { state.releaseKeyChange = resolve })
      state.current = JSON.parse(init.body).key === 'fixture-key-one' ? 'key1' : 'key2'
      return json({ connected: true })
    }
    if (path === '/api/v1/auth/logout') {
      state.logoutCalls++
      state.current = null
      if (state.holdLogout) await new Promise((resolve) => { state.releaseLogout = resolve })
      return json({ connected: false })
    }
    if (path === '/api/v1/models') return json({ authoritative: true, models: [
      { slug: 'gpt-image-2', name: 'Account Image', type: 'image', creator: 'Test' },
      { slug: 'gpt-4.1-mini', name: 'Account Text', type: 'text', creator: 'Test' },
      { slug: 'seedance-2.0', name: 'Account Video', type: 'video', creator: 'Test' },
    ] })
    if (path === '/api/v1/creative/config') return json({ enabled: true, features: { image: true, text: true, video: true }, api_key_login_enabled: true, feature_status: Object.fromEntries(['image', 'text', 'video'].map((type) => [type, { configured: true, available: true, degraded: false }])) })
    if (path === '/api/v1/creative/jobs') return json({ jobs: [], pagination })
    if (path === '/api/v1/examples') return json({ examples: [] })
    if (path === '/api/v1/generations') {
      const owner = state.current
      if (state.holdHistory && owner === 'a' && !url.searchParams.has('type')) await new Promise((resolve) => { state.releaseHistory = resolve })
      const generations = owner && (!url.searchParams.has('type') || url.searchParams.get('type') === 'video')
        ? [{ id: 'job_account_' + owner, type: 'video', model: 'Account Video', prompt: 'remote-' + owner, status: 'COMPLETED', result_url: 'data:video/mp4;base64,AAAA', created_at: new Date().toISOString() }]
        : []
      return json({ generations, pagination: { ...pagination, totalCount: generations.length, workCount: generations.length } })
    }
    if (path === '/api/v1/generate/text') {
      const request = { owner: state.current, prompt: JSON.parse(init.body).prompt, cancelled: false, aborted: false }
      state.textRequests.push(request)
      init.signal?.addEventListener('abort', () => { request.aborted = true }, { once: true })
      const stream = new ReadableStream({ start(controller) { request.controller = controller }, cancel() { request.cancelled = true } })
      request.emit = (text) => request.controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'))
      request.finish = () => request.controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (path.startsWith('/api/')) return json({})
    return originalFetch.call(window, input, init)
  }
}

/** Uses a disposable browser context, real React surfaces and the production IndexedDB implementation. */
export async function runAccountHistoryBrowserRegression(client, { waitForEvaluation, click }) {
  const origin = await client.evaluate('location.origin')
  const debugOrigin = new URL(client.url)
  debugOrigin.protocol = debugOrigin.protocol === 'wss:' ? 'https:' : 'http:'
  debugOrigin.pathname = '/json/version'
  debugOrigin.search = ''
  const versionResponse = await fetch(debugOrigin)
  assert.equal(versionResponse.ok, true, 'Browser debugger metadata was unavailable')
  const { webSocketDebuggerUrl } = await versionResponse.json()
  assert.ok(webSocketDebuggerUrl, 'Browser-level debugger websocket was unavailable')
  const browserClient = new client.constructor(webSocketDebuggerUrl)
  await browserClient.connect()
  let browserContextId
  let isolated
  let secondPage
  const validateExpressions = (page) => {
    const evaluate = page.evaluate.bind(page)
    page.evaluate = (expression) => {
      try { new Function(expression) } catch (error) { throw new Error('Invalid browser regression expression: ' + expression, { cause: error }) }
      return evaluate(expression)
    }
  }
  try {
    ({ browserContextId } = await browserClient.send('Target.createBrowserContext'))
    const { targetId } = await browserClient.send('Target.createTarget', { url: 'about:blank', browserContextId })
    const debuggerUrl = new URL(client.url)
    debuggerUrl.pathname = '/devtools/page/' + targetId
    isolated = new client.constructor(debuggerUrl.href)
    validateExpressions(isolated)
    await isolated.connect()
    await isolated.send('Page.enable')
    await isolated.send('Runtime.enable')
    await isolated.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installAccountFixture.toString() + ')(' + JSON.stringify(SCOPES) + ')' })
    await isolated.send('Page.navigate', { url: origin })
    await waitForEvaluation(isolated, 'document.readyState === "complete" && document.body.innerText.includes("Account Image")', 30_000)
    const bundle = await build({ absWorkingDir: ROOT, stdin: { contents: 'export * as history from "./lib/local/studio-history"; export * as local from "./lib/local/history"', resolveDir: ROOT, loader: 'ts' }, bundle: true, write: false, format: 'iife', globalName: 'AccountHistoryStorage', platform: 'browser' })
    await isolated.evaluate(bundle.outputFiles[0].text + '\ntrue')
    const storageResults = await isolated.evaluate("(async () => {\n  const { history: store, local } = AccountHistoryStorage;\n  const scopes = window.__accountHistoryRegression.scopes;\n  const item = (id, value, type = 'text') => ({ id, type, source: 'cloud', model: 'Account Text', prompt: value, textResult: value, resultUrl: type === 'video' ? 'data:video/mp4;base64,AAAA' : undefined, status: 'COMPLETED', createdAt: Date.now() });\n  const check = (value, message) => { if (!value) throw Error(message); };\n  await store.saveStudioHistory(scopes.a, item('shared-id', 'A'));\n  await store.saveStudioHistory(scopes.b, item('shared-id', 'B', 'video'));\n  check((await store.listStudioHistory(scopes.a))[0].textResult === 'A', 'A collision');\n  check((await store.listStudioHistory(scopes.b))[0].textResult === 'B', 'B collision');\n  check((await store.listStudioHistory(null)).length === 0, 'Signed-out history leaked');\n  await store.deleteStudioHistory(scopes.a, 'shared-id');\n  check((await store.listStudioHistory(scopes.b)).length === 1, 'Cross-owner delete');\n  await Promise.all(Array.from({ length: 201 }, (_, index) => store.saveStudioHistory(scopes.a, { ...item('prune-' + index, 'A-' + index), createdAt: index })));\n  check((await store.listStudioHistory(scopes.a)).length === 200 && (await store.listStudioHistory(scopes.b)).length === 1, 'Cross-owner pruning');\n  await store.clearStudioHistory(scopes.a, []);\n  check((await store.listStudioHistory(scopes.a)).length === 200, 'Empty deletion list cleared an account');\n  await store.clearStudioHistory(scopes.a);\n  check((await store.listStudioHistory(scopes.a)).length === 0 && (await store.listStudioHistory(scopes.b)).length === 1, 'Cross-owner clear');\n  await store.clearStudioHistory(scopes.b);\n  await store.saveStudioHistory(scopes.a, item('account-a-text', 'A_PRIVATE_TEXT'));\n  await store.saveStudioHistory(scopes.b, item('account-b-text', 'B_PRIVATE_TEXT'));\n  await store.saveStudioHistory(scopes.b, item('account-b-video', 'B_PRIVATE_VIDEO', 'video'));\n  await store.saveStudioHistory(scopes.key1, item('key-one-text', 'KEY_ONE_PRIVATE'));\n  await store.saveStudioHistory(scopes.key2, item('key-two-text', 'KEY_TWO_PRIVATE'));\n  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), (char) => char.charCodeAt(0));\n  await local.saveLocalGeneration({ id: 'device-image', prompt: 'DEVICE_IMAGE', width: 1, height: 1, seed: 1, createdAt: Date.now() }, new Blob([png], { type: 'image/png' }));\n  return { collisionSafe: true, nullEmpty: true, pruneOwnOnly: true, clearOwnOnly: true, legacyCount: await store.countLegacyStudioHistory() };\n})()")
    assert.deepEqual(storageResults, { collisionSafe: true, nullEmpty: true, pruneOwnOnly: true, clearOwnOnly: true, legacyCount: 1 })

    const state = 'window.__accountHistoryRegression'
    const input = '[...document.querySelectorAll("textarea")].find((node) => node.offsetParent != null)'
    const visibleText = 'document.querySelector("main")?.innerText || ""'
    const fill = async (selector, value) => {
      await isolated.evaluate('(() => { const input = document.querySelector(' + JSON.stringify(selector) + '); if (!input) throw Error("Input missing"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ' + JSON.stringify(value) + '); input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
    }
    const account = async () => {
      await click(isolated, 'item.getAttribute("aria-label") === "Account" && item.offsetParent != null')
      await waitForEvaluation(isolated, 'document.querySelector("[data-testid=connect-modal]") != null')
    }
    const editAccount = async () => {
      await account()
      const reconnect = await isolated.evaluate('[...document.querySelectorAll("[data-testid=connect-modal] button")].some((button) => button.textContent?.includes("Reconnect"))')
      if (reconnect) await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.textContent?.includes("Reconnect")')
    }
    const login = async (owner) => {
      await editAccount()
      await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.textContent?.trim() === "Account login"')
      await fill('input[autocomplete=email]', owner + '@account.test')
      await fill('input[autocomplete=current-password]', 'fixture-password')
      await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.classList.contains("primary-btn") && !item.disabled')
      if (owner === 'b') {
        await waitForEvaluation(isolated, 'document.querySelector("input[inputmode=numeric]") != null')
        await fill('input[inputmode=numeric]', '123456')
        await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.classList.contains("primary-btn") && !item.disabled')
      }
      await waitForEvaluation(isolated, 'document.querySelector("[data-testid=connect-modal]") === null && ' + state + '.meOwners.at(-1) === ' + JSON.stringify(owner))
    }
    const connectKey = async (name) => {
      await editAccount()
      await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.textContent?.trim() === "API Key"')
      await fill('input[placeholder="sk-..."]', name === 'key1' ? 'fixture-key-one' : 'fixture-key-two')
      await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.classList.contains("primary-btn") && !item.disabled')
      await waitForEvaluation(isolated, 'document.querySelector("[data-testid=connect-modal]") === null && ' + state + '.meOwners.at(-1) === ' + JSON.stringify(name))
    }
    const card = (key) => 'document.querySelector(' + JSON.stringify('[data-history-key="' + key + '"]') + ')'
    const history = async () => { await click(isolated, 'item.getAttribute("aria-label") === "History" && item.offsetParent != null') }

    await history()
    await waitForEvaluation(isolated, card('cloud:account-a-text') + ' != null')
    assert.equal(await isolated.evaluate(card('cloud:account-b-text') + ' === null'), true)
    assert.equal(await isolated.evaluate('(' + visibleText + ').includes("LEGACY_PRIVATE")'), false)
    assert.equal(await isolated.evaluate(state + '.legacyReads'), 0, 'Ordinary lists must not read legacy record contents')
    await waitForEvaluation(isolated, 'document.querySelector("[data-testid=history-export-legacy]") != null')
    await click(isolated, 'item.getAttribute("data-testid") === "history-export-legacy" && item.offsetParent != null')
    await waitForEvaluation(isolated, state + '.archive?.records?.length === 1')
    assert.equal(await isolated.evaluate(state + '.archive.records[0].id'), 'legacy-unassigned')
    assert.equal(await isolated.evaluate(state + '.archive.records[0].ownerScope === undefined'), true, 'Export must not claim legacy records')

    // Hold an A history response and a streaming text response while signing into B through 2FA.
    await click(isolated, 'item.getAttribute("aria-label") === "Text" && item.offsetParent != null')
    await isolated.evaluate('(() => { const input = ' + input + '; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "account-a-pending"); input.dispatchEvent(new Event("input", { bubbles: true })); })()')
    await click(isolated, 'item.getAttribute("aria-label") === "Generate" && item.offsetParent != null && !item.disabled')
    await waitForEvaluation(isolated, state + '.textRequests.length === 1')
    await isolated.evaluate(state + '.textRequests[0].emit("A_PRIVATE_STREAM")')
    await waitForEvaluation(isolated, 'document.querySelector("[data-testid=text-result]")?.textContent.includes("A_PRIVATE_STREAM")')
    await isolated.evaluate(state + '.holdHistory = true')
    await history()
    await waitForEvaluation(isolated, 'typeof ' + state + '.releaseHistory === "function"')
    await login('b')
    await waitForEvaluation(isolated, card('cloud:account-b-text') + ' != null')
    await isolated.evaluate(state + '.holdHistory = false; ' + state + '.releaseHistory()')
    await waitForEvaluation(isolated, state + '.textRequests[0].cancelled && ' + state + '.textRequests[0].aborted')
    assert.equal(await isolated.evaluate(card('cloud:account-a-text') + ' === null && ' + card('cloud:job_account_a:output:0') + ' === null'), true, 'A late local or remote response leaked into B')
    assert.equal(await isolated.evaluate('(' + visibleText + ').includes("A_PRIVATE_STREAM")'), false)
    assert.equal(await isolated.evaluate(card('local:device-image') + ' != null'), true, 'Free local images must remain device-wide')
    await isolated.evaluate('AccountHistoryStorage.history.saveStudioHistory(' + JSON.stringify(SCOPES.a) + ', { id: "late-a", type: "text", source: "cloud", model: "Account Text", prompt: "late-a", textResult: "A_LATE_WRITE", status: "COMPLETED", createdAt: Date.now() })')
    assert.equal(await isolated.evaluate(card('cloud:late-a') + ' === null'), true, 'A captured-owner write appeared under B')
    assert.equal(await isolated.evaluate('AccountHistoryStorage.history.listStudioHistory(' + JSON.stringify(SCOPES.b) + ').then((rows) => rows.some((row) => row.prompt === "account-a-pending"))'), false, 'Aborted A generation was saved under B')

    // An open result modal and its copy/delete state must disappear as soon as logout starts.
    await click(isolated, 'item.closest(' + JSON.stringify('[data-history-key="cloud:account-b-text"]') + ') && item.offsetParent != null')
    await waitForEvaluation(isolated, 'document.querySelector("[role=dialog]") != null')
    await isolated.evaluate(state + '.holdLogout = true')
    await account()
    await click(isolated, 'item.closest("[data-testid=connect-modal]") && item.textContent?.trim() === "Disconnect"')
    await waitForEvaluation(isolated, state + '.logoutCalls === 1')
    assert.equal(await isolated.evaluate('document.querySelector("[role=dialog]") === null && ' + card('cloud:account-b-text') + ' === null'), true, 'Logout kept an account result or modal visible')
    await waitForEvaluation(isolated, card('local:device-image') + ' != null')
    await isolated.evaluate(state + '.releaseLogout(); ' + state + '.holdLogout = false')
    await login('a')
    await waitForEvaluation(isolated, card('cloud:late-a') + ' != null')
    assert.equal(await isolated.evaluate(card('cloud:account-b-text') + ' === null'), true)

    // The second tab has an independent provider and reader, but shares the cookie fixture and IndexedDB.
    const { targetId: secondTarget } = await browserClient.send('Target.createTarget', { url: 'about:blank', browserContextId })
    debuggerUrl.pathname = '/devtools/page/' + secondTarget
    secondPage = new client.constructor(debuggerUrl.href)
    validateExpressions(secondPage)
    await secondPage.connect()
    await secondPage.send('Page.enable')
    await secondPage.send('Runtime.enable')
    await secondPage.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installAccountFixture.toString() + ')(' + JSON.stringify(SCOPES) + ')' })
    await secondPage.send('Page.navigate', { url: origin })
    await waitForEvaluation(secondPage, 'document.readyState === "complete" && document.body.innerText.includes("Account Image")', 30_000)
    await click(secondPage, 'item.getAttribute("aria-label") === "Text" && item.offsetParent != null')
    await secondPage.evaluate('(() => { const input = ' + input + '; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "cross-tab-a-pending"); input.dispatchEvent(new Event("input", { bubbles: true })); })()')
    await click(secondPage, 'item.getAttribute("aria-label") === "Generate" && item.offsetParent != null && !item.disabled')
    await waitForEvaluation(secondPage, state + '.textRequests.length === 1')
    await secondPage.evaluate(state + '.textRequests[0].emit("CROSS_TAB_A_PRIVATE")')
    await waitForEvaluation(secondPage, 'document.querySelector("[data-testid=text-result]")?.textContent.includes("CROSS_TAB_A_PRIVATE")')
    await isolated.evaluate(state + '.holdKeyChange = true')
    const keyChange = connectKey('key1')
    void keyChange.catch(() => {})
    try {
      await waitForEvaluation(isolated, 'typeof ' + state + '.releaseKeyChange === "function"')
      await waitForEvaluation(secondPage, state + '.textRequests[0].aborted && ' + state + '.textRequests[0].cancelled')
      assert.equal(await secondPage.evaluate('!document.querySelector("[data-testid=text-result]")?.textContent.includes("CROSS_TAB_A_PRIVATE")'), true, 'Another tab kept private text during a pending account change')
      assert.equal(await secondPage.evaluate(state + '.current'), 'a', 'Cancellation must happen before the new cookie is committed')
    } finally {
      await isolated.evaluate(state + '.holdKeyChange = false; ' + state + '.releaseKeyChange?.()')
      await keyChange
    }
    await waitForEvaluation(secondPage, state + '.meOwners.at(-1) === "key1"')
    await waitForEvaluation(secondPage, input + ' != null && ' + input + '.value === ""')
    await click(secondPage, 'item.getAttribute("aria-label") === "History" && item.offsetParent != null')
    await waitForEvaluation(secondPage, card('cloud:key-one-text') + ' != null')
    assert.equal(await secondPage.evaluate(card('cloud:account-a-text') + ' === null'), true, 'Cross-tab login kept A history visible')
    const notification = await isolated.evaluate('JSON.parse(localStorage.getItem("cinlan:auth-transition"))')
    assert.deepEqual(Object.keys(notification).sort(), ['id', 'phase'], 'Cross-tab messages must not contain identity data')
    assert.equal(await isolated.evaluate('AccountHistoryStorage.history.listStudioHistory(' + JSON.stringify(SCOPES.a) + ').then((rows) => rows.some((row) => row.prompt === "cross-tab-a-pending"))'), false, 'Cross-tab cancellation was stored as a successful result')
    await waitForEvaluation(isolated, card('cloud:key-one-text') + ' != null')
    assert.equal(await isolated.evaluate(card('cloud:account-a-text') + ' === null && ' + card('cloud:key-two-text') + ' === null'), true)
    await isolated.evaluate('Object.defineProperty(navigator, "locks", { value: undefined, configurable: true }); true')
    await connectKey('key2')
    await waitForEvaluation(isolated, card('cloud:key-two-text') + ' != null')
    await waitForEvaluation(secondPage, card('cloud:key-two-text') + ' != null')
    assert.equal(await secondPage.evaluate(card('cloud:key-one-text') + ' === null'), true, 'The no-Web-Locks fallback did not synchronize the other tab')
    await isolated.evaluate(state + '.current = "b"')
    await secondPage.evaluate('window.dispatchEvent(new Event("focus")); true')
    await waitForEvaluation(secondPage, state + '.meOwners.at(-1) === "b" && ' + card('cloud:account-b-text') + ' != null')
    assert.equal(await secondPage.evaluate(card('cloud:key-two-text') + ' === null'), true, 'Focus did not reconcile an externally changed cookie')
    assert.equal(await isolated.evaluate(card('cloud:key-one-text') + ' === null'), true, 'API keys sharing the public api-key id leaked histories')
    assert.equal(await isolated.evaluate('AccountHistoryStorage.history.countLegacyStudioHistory()'), 1, 'Account operations removed the unassigned archive')
    console.log('Account history browser regression passed: v1 archive/export, scoped CRUD/pruning, 2FA and key identity, late replies, logout UI, device images, cross-tab cancellation and focus, lock fallback')
  } finally {
    if (secondPage) {
      await secondPage.evaluate('window.__accountHistoryRegression?.restore(); true').catch(() => {})
      secondPage.close()
    }
    if (isolated) {
      await isolated.evaluate('window.__accountHistoryRegression?.restore(); true').catch(() => {})
      isolated.close()
    }
    try {
      if (browserContextId) await browserClient.send('Target.disposeBrowserContext', { browserContextId })
    } finally { browserClient.close() }
  }
}
