import assert from 'node:assert/strict'

export async function runImageDraftBrowserRegression(client, { waitForEvaluation, click, selectModel, png }) {
  const prefix = 'image-draft-regression-' + Date.now() + '-'
  const input = '[...document.querySelectorAll("textarea")].find((item) => item.offsetParent !== null)'
  const pending = 'document.querySelectorAll(".creative-pending-card").length'
  const references = 'document.querySelectorAll("[data-testid=reference-image-preview]").length'
  const state = 'window.__imageDraftRegression'
  const fill = async (value) => {
    await client.evaluate('(() => { const input = ' + input + '; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ' + JSON.stringify(value) + '); input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
    await waitForEvaluation(client, input + '.value === ' + JSON.stringify(value))
  }
  const generate = 'item.getAttribute("aria-label") === "生成" && item.offsetParent !== null && !item.disabled'
  const paste = async () => {
    await client.evaluate('(() => { const bytes = Uint8Array.from(atob(' + JSON.stringify(png) + '), (char) => char.charCodeAt(0)); const transfer = new DataTransfer(); transfer.items.add(new File([bytes], "draft.png", { type: "image/png" })); ' + input + '.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer })); return true; })()')
    await waitForEvaluation(client, references + ' === 1')
  }
  const waitForRequest = async (count) => {
    await waitForEvaluation(client, state + '.requests.length === ' + count)
    return count - 1
  }
  const release = (index, fail = false) => client.evaluate(state + '.requests[' + index + '].release(' + fail + '); true')
  const history = '(async () => { const db = await new Promise((resolve, reject) => { const request = indexedDB.open("cinlan-studio-history", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); try { return await new Promise((resolve, reject) => { const tx = db.transaction("owned-items", "readonly"); const request = tx.objectStore("owned-items").getAll(); tx.oncomplete = () => resolve(request.result); tx.onerror = () => reject(tx.error); }); } finally { db.close(); } })()'
  const waitForHistory = (prompt, status) => waitForEvaluation(client, history + '.then((records) => records.some((item) => item.prompt === ' + JSON.stringify(prompt) + ' && item.status === ' + JSON.stringify(status) + '))')
  const originalDraft = await client.evaluate(input + '.value')
  await client.evaluate('(() => { const original = window.fetch; const state = window.__imageDraftRegression = { original, requests: [], prefix: ' + JSON.stringify(prefix) + ', png: ' + JSON.stringify(png) + ' }; window.fetch = async (url, init) => { const path = new URL(typeof url === "string" ? url : url.url, location.href).pathname; if (path !== "/api/v1/generate/image") return original(url, init); const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body); const request = { body, id: state.prefix + state.requests.length, released: false, referenceCount: init.body instanceof FormData ? [...init.body.values()].filter((value) => value instanceof File).length : (body.imageUrls?.length || (body.imageUrl ? 1 : 0)) }; state.requests.push(request); return new Promise((resolve) => { request.release = (fail = false) => { if (request.released) return; request.released = true; resolve(fail ? Response.json({ message: "Intentional draft failure" }, { status: 502 }) : Response.json({ id: request.id, status: "COMPLETED", result_url: "data:image/png;base64," + state.png })); }; }); }; return true; })()')
  try {
    await fill('')
    const compact = await client.evaluate('(() => { const input = ' + input + '; const shell = input.closest(".composer-shell"); const counter = shell.querySelector("[data-testid=generation-prompt-length]"); const submit = shell.querySelector("button[aria-label=生成]"); const attachment = shell.querySelector("button[aria-label=添加附件]"); const rect = counter?.getBoundingClientRect(); const submitRect = submit?.getBoundingClientRect(); return { rows: input.rows, inputHeight: input.getBoundingClientRect().height, shellHeight: shell.getBoundingClientRect().height, counterVisible: !!rect && rect.width > 0 && rect.height > 0, sameToolbar: !!counter && counter.parentElement === submit?.parentElement && counter.parentElement.contains(attachment), centerDifference: rect && submitRect ? Math.abs((rect.top + rect.bottom - submitRect.top - submitRect.bottom) / 2) : null }; })()')
    assert.equal(compact.rows, 2, 'Empty composer no longer uses two rows')
    assert.ok(compact.inputHeight > 0 && compact.inputHeight <= 64, 'Empty prompt input grew beyond its compact height: ' + compact.inputHeight)
    assert.ok(compact.shellHeight > 0 && compact.shellHeight <= 128, 'Empty composer grew beyond its compact height: ' + compact.shellHeight)
    assert.equal(compact.counterVisible, true, 'Prompt counter is hidden')
    assert.equal(compact.sameToolbar, true, 'Prompt counter is outside the attachment/submit toolbar')
    assert.ok(compact.centerDifference !== null && compact.centerDifference <= 2, 'Prompt counter is not vertically aligned with the submit button')

    const oversized = prefix + '长'.repeat(8001)
    await fill(oversized)
    assert.equal(await client.evaluate(input + '.value.length'), oversized.length, 'Oversized input was silently truncated')
    assert.equal(await client.evaluate(input + '.getAttribute("aria-invalid")'), 'true')
    await client.evaluate(input + '.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))')
    assert.equal(await client.evaluate(state + '.requests.length'), 0, 'Oversized input was submitted')

    const originalPrompt = prefix + '长'.repeat(3000)
    await fill(originalPrompt)
    await paste()
    await click(client, generate)
    const failed = await waitForRequest(1)
    await waitForEvaluation(client, pending + ' === 1')
    assert.equal(await client.evaluate(input + '.value'), '', 'Accepted submission did not clear its prompt')
    assert.equal(await client.evaluate(references), 0, 'Accepted submission did not consume its reference')
    await release(failed, true)
    await waitForEvaluation(client, pending + ' === 0 && document.querySelector("[data-testid=generation-notice]")?.getAttribute("role") === "alert"')
    await waitForHistory(originalPrompt, 'FAILED')
    assert.equal(await client.evaluate(input + '.value'), originalPrompt, 'Latest untouched failed submission discarded its draft')
    assert.equal(await client.evaluate(state + '.requests[0].body.prompt'), originalPrompt, 'Long image prompt was truncated in the request')
    assert.equal(await client.evaluate(references), 1, 'Latest untouched failed submission discarded references required for retry')

    // A owns the restored reference; B must be submitted while A is still held.
    await click(client, generate)
    const batchA = await waitForRequest(2)
    await waitForEvaluation(client, pending + ' === 1')
    assert.equal(await client.evaluate(input + '.value'), '', 'Batch A did not clear its prompt immediately')
    assert.equal(await client.evaluate(references), 0, 'Batch A did not consume its reference immediately')
    assert.equal(await client.evaluate('document.querySelector("[data-testid=generation-notice][role=alert]")'), null, 'New submission kept the prior error banner')
    const batchBPrompt = prefix + 'batch B without references'
    await fill(batchBPrompt)
    assert.equal(await client.evaluate('[...document.querySelectorAll("button")].some((item) => ' + generate + ')'), true, 'An outstanding cloud batch blocked the next submission')
    const prevented = await client.evaluate('(() => { const input = ' + input + '; return [input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })), input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))]; })()')
    assert.deepEqual(prevented, [false, false], 'Enter did not prevent native newline insertion')
    const batchB = await waitForRequest(3)
    await waitForEvaluation(client, pending + ' === 2')
    assert.deepEqual(await client.evaluate(state + '.requests.slice(1).map((request) => ({ prompt: request.body.prompt, references: request.referenceCount, released: request.released }))'), [
      { prompt: originalPrompt, references: 1, released: false },
      { prompt: batchBPrompt, references: 0, released: false },
    ], 'Two simultaneous batches did not keep separate prompts and reference ownership')
    assert.equal(await client.evaluate(input + '.value'), '', 'Batch B did not clear its prompt immediately')
    assert.equal(await client.evaluate(references), 0, 'Batch B inherited a consumed reference')
    const newDraft = prefix + 'next draft'
    await fill(newDraft)
    await release(batchB)
    await waitForHistory(batchBPrompt, 'COMPLETED')
    await waitForEvaluation(client, pending + ' === 1')
    assert.equal(await client.evaluate(state + '.requests[' + batchA + '].released'), false, 'Batch A resolved before its explicit release')
    assert.equal(await client.evaluate(input + '.value'), newDraft, 'Batch B completion erased a newer draft')
    await release(batchA)
    await waitForHistory(originalPrompt, 'COMPLETED')
    await waitForEvaluation(client, pending + ' === 0')
    assert.equal(await client.evaluate(state + '.requests.length'), 3, 'Duplicate Enter in one tick submitted an extra request')
    assert.equal(await client.evaluate(input + '.value'), newDraft, 'Older batch A completion erased a newer draft')
    const completed = await client.evaluate(history + '.then((records) => records.filter((item) => [ ' + JSON.stringify(originalPrompt) + ', ' + JSON.stringify(batchBPrompt) + ' ].includes(item.prompt) && item.status === "COMPLETED").map((item) => ({ id: item.id, prompt: item.prompt, resultUrl: item.resultUrl })))')
    assert.equal(completed.length, 2, 'Out-of-order completion lost or duplicated saved history')
    assert.equal(new Set(completed.map((item) => item.id)).size, 2, 'Concurrent results reused a history ID')
    assert.ok(completed.every((item) => item.resultUrl === 'data:image/png;base64,' + png), 'Saved history lost a result URL')
    await waitForEvaluation(client, JSON.stringify(completed.map((item) => item.id)) + '.every((id) => [...document.querySelectorAll("[data-history-key]")].some((item) => item.getAttribute("data-history-key").includes(id) && item.querySelector("img")))')

    // Failure of an older submission must not restore its references into B's draft.
    const oldFailurePrompt = prefix + 'older failing A'
    await fill(oldFailurePrompt)
    await paste()
    await click(client, generate)
    const oldFailure = await waitForRequest(4)
    await waitForEvaluation(client, pending + ' === 1')
    const latestFailurePrompt = prefix + 'latest failing B'
    await fill(latestFailurePrompt)
    await click(client, generate)
    const latestFailure = await waitForRequest(5)
    await waitForEvaluation(client, pending + ' === 2')
    await release(latestFailure, true)
    await waitForHistory(latestFailurePrompt, 'FAILED')
    await waitForEvaluation(client, pending + ' === 1 && ' + input + '.value === ' + JSON.stringify(latestFailurePrompt))
    assert.equal(await client.evaluate(references), 0, 'Latest failed draft inherited an older reference')
    await release(oldFailure, true)
    await waitForHistory(oldFailurePrompt, 'FAILED')
    await waitForEvaluation(client, pending + ' === 0')
    assert.equal(await client.evaluate(input + '.value'), latestFailurePrompt, 'Older failed A overwrote the latest restored B draft')
    assert.equal(await client.evaluate(references), 0, 'Older failed A restored its consumed reference over B')

    await fill(prefix + 'pending failure')
    await click(client, generate)
    const editedFailure = await waitForRequest(6)
    await waitForEvaluation(client, pending + ' === 1')
    assert.equal(await client.evaluate(input + '.value'), '', 'Pending failure did not clear submitted text')
    const newerAfterFailure = prefix + 'keep my new draft after failure'
    await fill(newerAfterFailure)
    await release(editedFailure, true)
    await waitForHistory(prefix + 'pending failure', 'FAILED')
    await waitForEvaluation(client, pending + ' === 0 && document.querySelector("[data-testid=generation-notice]")?.getAttribute("role") === "alert"')
    assert.equal(await client.evaluate(input + '.value'), newerAfterFailure, 'Late failure overwrote a new draft')

    const switchedDraft = prefix + 'pending model switch'
    await fill(switchedDraft)
    await click(client, generate)
    const switched = await waitForRequest(7)
    await waitForEvaluation(client, pending + ' === 1')
    const sentModel = await client.evaluate(state + '.requests.at(-1).body.model')
    const sentLabel = sentModel === 'mock-sync-image' ? 'Mock Sync Image' : 'Gpt Image 2.5 Flare'
    const otherLabel = sentModel === 'mock-sync-image' ? 'Mock Async Image' : 'Mock Sync Image'
    await selectModel(client, sentLabel, otherLabel)
    await waitForEvaluation(client, input + '.value === ' + JSON.stringify(switchedDraft))
    await release(switched, true)
    await selectModel(client, otherLabel, sentLabel)
    assert.equal(await client.evaluate(input + '.value'), switchedDraft, 'Switching models discarded a pending draft before create failed')
    console.log('Image draft browser regression passed: concurrent batches, consumed references, out-of-order results/history, stale failures, duplicate Enter and compact composer')
  } finally {
    await client.evaluate('(() => { const state = window.__imageDraftRegression; state.requests.forEach((request) => request.release(true)); window.fetch = state.original; return true; })()')
    await waitForEvaluation(client, pending + ' === 0')
    await client.evaluate('(async () => { const state = window.__imageDraftRegression; const db = await new Promise((resolve, reject) => { const request = indexedDB.open("cinlan-studio-history", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); try { if (db.objectStoreNames.contains("owned-items")) await new Promise((resolve, reject) => { const tx = db.transaction("owned-items", "readwrite"); const cursor = tx.objectStore("owned-items").openCursor(); cursor.onsuccess = () => { const row = cursor.result; if (!row) return; if (row.value.prompt?.startsWith(state.prefix)) row.delete(); row.continue(); }; tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); }); } finally { db.close(); } delete window.__imageDraftRegression; window.dispatchEvent(new Event("cinlan:local-history-changed")); return true; })()')
    await fill(originalDraft)
  }
}
