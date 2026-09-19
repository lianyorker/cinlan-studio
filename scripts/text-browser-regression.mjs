import assert from 'node:assert/strict'

function installTextFixture(prefix, ownerScope) {
  const originalFetch = window.fetch
  const encoder = new TextEncoder()
  const state = window.__cinlanTextRegression = {
    prefix,
    mode: 'stream',
    requests: [],
    input: () => [...document.querySelectorAll('textarea')].find((node) => node.offsetParent !== null),
    latest: () => state.requests.at(-1),
    emit(text) {
      const request = state.latest()
      request.controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'))
    },
    finish() {
      // Keep the connection open: the client must settle on DONE and cancel its reader.
      state.latest().controller.enqueue(encoder.encode('data: [DONE]\n\n'))
    },
    async history(remove = false) {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('cinlan-studio-history', 2)
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('items')) request.result.createObjectStore('items', { keyPath: 'id' })
          if (!request.result.objectStoreNames.contains('owned-items')) request.result.createObjectStore('owned-items', { keyPath: ['ownerScope', 'id'] }).createIndex('ownerScope', 'ownerScope')
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        const records = await new Promise((resolve, reject) => {
          const request = db.transaction('owned-items', 'readonly').objectStore('owned-items').index('ownerScope').getAll(ownerScope)
          request.onsuccess = () => resolve(request.result.filter((item) => item.type === 'text' && item.prompt.startsWith(prefix)))
          request.onerror = () => reject(request.error)
        })
        if (remove && records.length) {
          await new Promise((resolve, reject) => {
            const transaction = db.transaction('owned-items', 'readwrite')
            for (const record of records) transaction.objectStore('owned-items').delete([ownerScope, record.id])
            transaction.oncomplete = () => resolve()
            transaction.onerror = () => reject(transaction.error)
            transaction.onabort = () => reject(transaction.error)
          })
          window.dispatchEvent(new Event('cinlan:local-history-changed'))
        }
        return records
      } finally { db.close() }
    },
    async restore() {
      window.fetch = originalFetch
      for (const request of state.requests) {
        if (request.controller && !request.cancelled) {
          try { request.controller.error(new DOMException('Text regression finished', 'AbortError')) } catch {}
        }
        request.removeAbort?.()
      }
      await state.history(true)
    },
  }
  window.fetch = async (input, init) => {
    const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href).pathname
    if (path !== '/api/v1/generate/text') return originalFetch.call(window, input, init)
    const body = JSON.parse(init?.body || '{}')
    const request = { prompt: body.prompt, model: body.model, mode: state.mode, cancelled: false, aborted: false }
    state.requests.push(request)
    if (state.mode === 'failure') {
      return new Response(JSON.stringify({ message: 'Text regression upstream failure' }), { status: 502, headers: { 'Content-Type': 'application/json' } })
    }
    const signal = init?.signal
    const aborted = () => { request.aborted = true }
    signal?.addEventListener('abort', aborted, { once: true })
    request.removeAbort = () => signal?.removeEventListener('abort', aborted)
    const stream = new ReadableStream({
      start(controller) { request.controller = controller },
      cancel() { request.cancelled = true; request.removeAbort() },
    })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  }
}

/** Call on the visible text surface after selecting Mock Text Two. All text requests stay in the browser. */
export async function runTextBrowserRegression(client, { waitForEvaluation, click, selectModel: _selectModel }) {
  const fixture = 'window.__cinlanTextRegression'
  const prefix = 'text-browser-regression-' + Date.now() + '-'
  const repeatPrompt = prefix + 'repeat'
  const failedPrompt = prefix + 'failure'
  const cancelPrompt = prefix + 'cancel'
  const editPrompt = prefix + 'edit'
  const nextDraft = prefix + 'next draft'
  const visibleInput = '[...document.querySelectorAll("textarea")].find((node) => node.offsetParent !== null)'
  const generate = 'item.offsetParent !== null && ["生成", "Generate"].includes(item.getAttribute("aria-label")) && !item.disabled'
  const canGenerate = '[...document.querySelectorAll("button")].some((item) => ' + generate + ')'
  const cancel = 'item.offsetParent !== null && ["取消", "Cancel"].includes(item.getAttribute("aria-label")) && !item.disabled'
  const hasCancel = '[...document.querySelectorAll("button")].some((item) => ' + cancel + ')'
  const output = 'document.querySelector("[data-testid=text-result]")?.textContent?.trim()'
  const originalDraft = await client.evaluate(visibleInput + '?.value')
  assert.equal(typeof originalDraft, 'string', 'The text surface must be visible before its regression runs')
  assert.equal(await client.evaluate('localStorage.getItem("cinlan-model-text")'), 'mock-text-two')
  const fill = async (value) => {
    await client.evaluate('(() => { const input = ' + visibleInput + '; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ' + JSON.stringify(value) + '); input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
    await waitForEvaluation(client, visibleInput + '?.value === ' + JSON.stringify(value))
  }
  const submit = async (prompt, mode) => {
    await client.evaluate(fixture + '.mode = ' + JSON.stringify(mode))
    await fill(prompt)
    await waitForEvaluation(client, canGenerate)
    await click(client, generate)
    await waitForEvaluation(client, fixture + '.latest()?.prompt === ' + JSON.stringify(prompt))
  }
  const history = () => client.evaluate(fixture + '.history()')
  try {
    const ownerScope = await client.evaluate('fetch("/api/v1/me").then((response) => response.json()).then((me) => me.history_scope)')
    assert.match(ownerScope, /^history_v1_[a-f0-9]{64}$/)
    await client.evaluate('(' + installTextFixture.toString() + ')(' + JSON.stringify(prefix) + ', ' + JSON.stringify(ownerScope) + ')')
    await submit(repeatPrompt, 'stream')
    await waitForEvaluation(client, hasCancel)
    for (let count = 1; count <= 3; count++) {
      await client.evaluate(fixture + '.emit("哈")')
      await waitForEvaluation(client, output + ' === ' + JSON.stringify('哈'.repeat(count)))
    }
    await client.evaluate(fixture + '.finish()')
    await waitForEvaluation(client, '!' + '(' + hasCancel + ') && ' + visibleInput + '?.value === ""')
    await waitForEvaluation(client, fixture + '.history().then((rows) => rows.some((row) => row.prompt === ' + JSON.stringify(repeatPrompt) + '))')
    const repeated = (await history()).find((row) => row.prompt === repeatPrompt)
    assert.equal(repeated.textResult, '哈哈哈', 'Repeated Chinese deltas were corrupted in saved history')
    assert.equal(repeated.status, 'COMPLETED')
    assert.equal(repeated.model, 'Mock Text Two')
    assert.equal(await client.evaluate(output), '哈哈哈', 'The visible repeated-token result differs from history')
    assert.equal(await client.evaluate(fixture + '.latest().cancelled'), true, 'DONE did not release an open response body')

    await submit(failedPrompt, 'failure')
    await waitForEvaluation(client, 'document.querySelector("[data-testid=text-notice]")?.getAttribute("role") === "alert" && ' + canGenerate)
    assert.equal(await client.evaluate(visibleInput + '.value'), failedPrompt, 'A failed text request discarded its retry draft')
    assert.equal((await history()).some((row) => row.prompt === failedPrompt), false, 'A failed request was saved as successful text')

    await submit(cancelPrompt, 'pending')
    await waitForEvaluation(client, hasCancel)
    await click(client, cancel)
    await waitForEvaluation(client, canGenerate + ' && ' + fixture + '.latest().cancelled && ' + fixture + '.latest().aborted')
    assert.equal(await client.evaluate(visibleInput + '.value'), cancelPrompt, 'Cancelling a pending body discarded its draft')
    assert.equal((await history()).some((row) => row.prompt === cancelPrompt), false, 'Cancelling created a false successful history entry')

    await submit(editPrompt, 'stream')
    await waitForEvaluation(client, hasCancel)
    await fill(nextDraft)
    await client.evaluate(fixture + '.emit("编辑期间的回答")')
    await waitForEvaluation(client, output + ' === "编辑期间的回答"')
    await client.evaluate(fixture + '.finish()')
    await waitForEvaluation(client, canGenerate + ' && !document.querySelector("[data-testid=text-streaming-cursor]")')
    await waitForEvaluation(client, fixture + '.history().then((rows) => rows.some((row) => row.prompt === ' + JSON.stringify(editPrompt) + '))')
    assert.equal(await client.evaluate(visibleInput + '.value'), nextDraft, 'Finishing a request erased a newer draft')
    const rows = await history()
    assert.deepEqual(rows.map((row) => row.prompt).sort(), [repeatPrompt, editPrompt].sort(), 'Only completed requests should be persisted')
    assert.equal(rows.find((row) => row.prompt === editPrompt).textResult, '编辑期间的回答')
    assert.equal(await client.evaluate(fixture + '.requests.length'), 4, 'The UI sent an unexpected additional text request')
    assert.equal(await client.evaluate(fixture + '.requests.every((request) => request.model === "mock-text-two")'), true)
    console.log('Text browser regression passed: repeated deltas and history, failure draft, pending-body cancellation, newer draft preservation')
  } finally {
    if (await client.evaluate(hasCancel).catch(() => false)) await click(client, cancel).catch(() => {})
    try {
      await client.evaluate('(async () => { const state = ' + fixture + '; if (state) { await state.restore(); delete window.__cinlanTextRegression; } return true; })()')
    } finally {
      await fill(originalDraft)
    }
  }
}
