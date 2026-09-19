import assert from 'node:assert/strict'

export async function runImageDraftBrowserRegression(client, { waitForEvaluation, click, png }) {
  const prefix = 'image-draft-regression-' + Date.now() + '-'
  const input = '[...document.querySelectorAll("textarea")].find((item) => item.offsetParent !== null)'
  const fill = async (value) => {
    await client.evaluate('(() => { const input = ' + input + '; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ' + JSON.stringify(value) + '); input.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
    await waitForEvaluation(client, input + '.value === ' + JSON.stringify(value))
  }
  const generate = 'item.getAttribute("aria-label") === "生成" && item.offsetParent !== null && !item.disabled'
  const originalDraft = await client.evaluate(input + '.value')
  await client.evaluate('(() => { const original = window.fetch; const state = window.__imageDraftRegression = { original, mode: "fail", requests: [], prefix: ' + JSON.stringify(prefix) + ', png: ' + JSON.stringify(png) + ' }; window.fetch = async (url, init) => { const path = new URL(typeof url === "string" ? url : url.url, location.href).pathname; if (path !== "/api/v1/generate/image") return original(url, init); const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init.body); state.requests.push(body); if (state.mode === "fail") return Response.json({ message: "Intentional draft failure" }, { status: 502 }); return new Promise((resolve) => { state.release = () => resolve(Response.json({ id: state.prefix + state.requests.length, status: "COMPLETED", result_url: "data:image/png;base64," + state.png })); }); }; return true; })()')
  try {
    const oversized = prefix + '长'.repeat(8001)
    await fill(oversized)
    assert.equal(await client.evaluate(input + '.value.length'), oversized.length, 'Oversized input was silently truncated')
    assert.equal(await client.evaluate(input + '.getAttribute("aria-invalid")'), 'true')
    await client.evaluate(input + '.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))')
    assert.equal(await client.evaluate('window.__imageDraftRegression.requests.length'), 0, 'Oversized input was submitted')

    const originalPrompt = prefix + '长'.repeat(3000)
    await fill(originalPrompt)
    await client.evaluate('(() => { const bytes = Uint8Array.from(atob(' + JSON.stringify(png) + '), (char) => char.charCodeAt(0)); const transfer = new DataTransfer(); transfer.items.add(new File([bytes], "draft.png", { type: "image/png" })); ' + input + '.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer })); return true; })()')
    await waitForEvaluation(client, 'document.querySelectorAll("[data-testid=reference-image-preview]").length === 1')
    await click(client, generate)
    await waitForEvaluation(client, 'document.querySelector("[data-testid=generation-notice]")?.getAttribute("role") === "alert" && [...document.querySelectorAll("button")].some((item) => ' + generate + ')')
    assert.equal(await client.evaluate(input + '.value'), originalPrompt, 'Failed image submission discarded its draft')
    assert.equal(await client.evaluate('window.__imageDraftRegression.requests[0].prompt'), originalPrompt, 'Long image prompt was truncated in the request')
    assert.equal(await client.evaluate('document.querySelectorAll("[data-testid=reference-image-preview]").length'), 1, 'Failed submission discarded references required for retry')

    await client.evaluate('window.__imageDraftRegression.mode = "success"')
    await click(client, generate)
    await waitForEvaluation(client, 'typeof window.__imageDraftRegression.release === "function"')
    const newDraft = prefix + 'next draft'
    await fill(newDraft)
    await client.evaluate('window.__imageDraftRegression.release(); true')
    await waitForEvaluation(client, '[...document.querySelectorAll("button")].some((item) => ' + generate + ')')
    assert.equal(await client.evaluate(input + '.value'), newDraft, 'Completed generation erased a newer draft')
    await client.evaluate('window.__imageDraftRegression.release = null')
    await click(client, generate)
    await waitForEvaluation(client, 'typeof window.__imageDraftRegression.release === "function"')
    await client.evaluate('window.__imageDraftRegression.release(); true')
    await waitForEvaluation(client, input + '.value === ""')
    console.log('Image draft browser regression passed: full input, length feedback, failed draft and reference retention, newer draft preservation')
  } finally {
    await client.evaluate('(async () => { const state = window.__imageDraftRegression; state.release?.(); window.fetch = state.original; const db = await new Promise((resolve, reject) => { const request = indexedDB.open("cinlan-studio-history", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); try { if (db.objectStoreNames.contains("owned-items")) await new Promise((resolve, reject) => { const tx = db.transaction("owned-items", "readwrite"); const cursor = tx.objectStore("owned-items").openCursor(); cursor.onsuccess = () => { const row = cursor.result; if (!row) return; if (row.value.prompt?.startsWith(state.prefix)) row.delete(); row.continue(); }; tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); }); } finally { db.close(); } delete window.__imageDraftRegression; window.dispatchEvent(new Event("cinlan:local-history-changed")); return true; })()')
    await fill(originalDraft)
  }
}
