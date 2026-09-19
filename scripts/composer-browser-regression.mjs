import assert from 'node:assert/strict'

export async function runComposerBrowserRegression(client, { waitForEvaluation, click, selectModel, png }) {
  const previewCount = () => client.evaluate('document.querySelectorAll("[data-testid=reference-image-preview]").length')
  const paste = (count = 1, mixed = false, mime = 'image/png') => client.evaluate(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    if (${mixed}) transfer.items.add('clipboard text', 'text/plain');
    for (let index = 0; index < ${count}; index += 1) transfer.items.add(new File([bytes], 'clipboard-' + index + '.png', { type: ${JSON.stringify(mime)} }));
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer });
    document.querySelector('textarea').dispatchEvent(event);
    return event.defaultPrevented;
  })()`)

  await selectModel(client, 'Mock Sync Image', 'Gpt Image 2.5 Flare')
  assert.equal(await client.evaluate('document.querySelector("button[aria-label=添加附件]")?.disabled'), false, 'GPT alias lost its attachment button')
  assert.equal(await client.evaluate('document.querySelector("button[aria-label=质量]") !== null'), true, 'GPT alias lost its quality control')
  await client.evaluate(`(() => {
    window.__composerOriginalFetch = window.fetch;
    window.__composerUploads = 0;
    window.__composerGenerations = 0;
    window.__holdComposerUpload = false;
    window.fetch = async (input, init) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/upload') {
        window.__composerUploads += 1;
        if (window.__holdComposerUpload || window.__holdComposerUploadNumber === window.__composerUploads) await new Promise((resolve) => { window.__releaseComposerUpload = resolve; });
        const response = Response.json({ publicUrl: 'data:image/png;base64,${png}' });
        const json = response.json.bind(response);
        response.json = async () => { const data = await json(); window.__composerUploadBodies = (window.__composerUploadBodies || 0) + 1; return data; };
        return response;
      }
      if (window.__testTaskTimeout && path === '/api/v1/generate/image') return Response.json({ id: 'composer-hung-task', status: 'IN_PROGRESS' });
      if (window.__testTaskTimeout && path === '/api/v1/tasks/composer-hung-task') {
        window.__hungTaskPolls = (window.__hungTaskPolls || 0) + 1;
        if (window.__testTaskBodyTimeout) return new Response(new ReadableStream({ start(controller) { init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true }); } }), { headers: { 'Content-Type': 'application/json' } });
        return new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }); });
      }
      if (path.startsWith('/api/v1/generate/')) window.__composerGenerations += 1;
      return window.__composerOriginalFetch(input, init);
    };
    return true;
  })()`)
  try {
    // The file chooser and clipboard must use the same capability and validation path.
    await client.evaluate(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'chosen.png', { type: 'image/png' }));
      const input = document.querySelector('input[type=file][accept^="image/"]');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`)
    await waitForEvaluation(client, 'document.querySelectorAll("[data-testid=reference-image-preview]").length === 1')
    await selectModel(client, 'Gpt Image 2.5 Flare', 'Mock Sync Image')
    assert.equal(await previewCount(), 1, 'Switching compatible models discarded an uploaded reference')
    await selectModel(client, 'Mock Sync Image', 'Dall E 3')
    assert.equal(await previewCount(), 0, 'Unsupported model kept a reference it cannot submit')
    assert.equal(await client.evaluate('document.querySelector("button[aria-label=添加附件]")?.disabled'), true)
    await selectModel(client, 'Dall E 3', 'Gpt Image 2.5 Flare')

    await client.evaluate(`(() => {
      window.__holdComposerUpload = true;
      const input = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'keep draft while uploading');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    assert.equal(await paste(1, true), false, 'Mixed clipboard blocked native text insertion')
    await waitForEvaluation(client, 'typeof window.__releaseComposerUpload === "function"')
    assert.equal(await client.evaluate('document.querySelector("button[aria-label=生成]")?.disabled'), true, 'Submit stayed enabled during upload')
    await client.evaluate('document.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))')
    assert.equal(await client.evaluate('window.__composerGenerations'), 0, 'Enter submitted before reference upload completed')
    await selectModel(client, 'Gpt Image 2.5 Flare', 'Mock Sync Image')
    await client.evaluate('window.__holdComposerUpload = false; window.__releaseComposerUpload(); true')
    await waitForEvaluation(client, 'document.querySelector("button[aria-label=添加附件]")?.disabled === false')
    assert.equal(await previewCount(), 0, 'An upload from the old model polluted the new composer')

    await client.evaluate('window.__releaseComposerUpload = null; window.__expectedUploadBodies = (window.__composerUploadBodies || 0) + 3; window.__holdComposerUploadNumber = window.__composerUploads + 4; true')
    assert.equal(await paste(4), true)
    await waitForEvaluation(client, 'typeof window.__releaseComposerUpload === "function"')
    await waitForEvaluation(client, 'window.__composerUploadBodies === window.__expectedUploadBodies')
    const reservedUploads = await client.evaluate('window.__composerUploads')
    await paste(3)
    assert.equal(await client.evaluate('window.__composerUploads'), reservedUploads, 'Partially uploaded batches released capacity before their references were attached')
    await client.evaluate('window.__holdComposerUploadNumber = null; window.__releaseComposerUpload(); true')
    await waitForEvaluation(client, 'document.querySelectorAll("[data-testid=reference-image-preview]").length === 4')
    const uploads = await client.evaluate('window.__composerUploads')
    await paste()
    await waitForEvaluation(client, 'document.body.innerText.includes("最多支持 4 张参考图")')
    assert.equal(await client.evaluate('window.__composerUploads'), uploads, 'Overflow started an upload that would be discarded')
    for (let index = 0; index < 4; index += 1) await click(client, 'item.getAttribute("aria-label")?.startsWith("移除参考图")')
    await paste(1, false, 'image/gif')
    await waitForEvaluation(client, 'document.body.innerText.includes("PNG、JPEG 和 WebP")')
    assert.equal(await client.evaluate('window.__composerUploads'), uploads, 'Unsupported reference format was uploaded')
    await paste()
    await waitForEvaluation(client, 'document.querySelectorAll("[data-testid=reference-image-preview]").length === 1')
    await click(client, 'item.getAttribute("aria-label")?.startsWith("移除参考图")')
    await client.evaluate(`(() => {
      window.__testTaskTimeout = true;
      window.__originalSignalTimeout = AbortSignal.timeout;
      AbortSignal.timeout = () => window.__originalSignalTimeout(10);
      const input = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'hung task polling regression');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    await click(client, 'item.getAttribute("aria-label") === "生成" && item.offsetParent !== null && !item.disabled')
    await waitForEvaluation(client, 'window.__hungTaskPolls === 3 && document.querySelector("[data-testid=generation-notice]")?.getAttribute("role") === "alert"', 20_000)
    assert.equal(await client.evaluate('document.querySelector("button[aria-label=生成中]") === null'), true, 'A hung polling request left the composer busy forever')
    await client.evaluate(`(() => {
      window.__testTaskBodyTimeout = true;
      window.__hungTaskPolls = 0;
      const input = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'hung task response body regression');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    await click(client, 'item.getAttribute("aria-label") === "生成" && item.offsetParent !== null && !item.disabled')
    await waitForEvaluation(client, 'window.__hungTaskPolls === 3 && document.querySelector("[data-testid=generation-notice]")?.getAttribute("role") === "alert"', 20_000)
  } finally {
    await client.evaluate('window.__holdComposerUpload = false; window.__releaseComposerUpload?.(); if (window.__originalSignalTimeout) AbortSignal.timeout = window.__originalSignalTimeout; window.fetch = window.__composerOriginalFetch; true')
  }
  console.log('Composer browser regression passed')
}
