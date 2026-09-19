import assert from 'node:assert/strict'

function installVideoRecoveryFixture() {
  const original = window.fetch
  const state = window.__videoRecoveryRegression = { polls: [], lists: [], complete: false }
  const jobs = [1, 2].map((index) => ({ id: 'job_video_recovery_' + index, mode: 'VIDEO', type: 'video', model: 'mock-video-two', prompt: 'Persistent video recovery ' + index, parameters: { count: index === 1 ? 4 : 1, duration: 8, aspect_ratio: '16:9' }, status: 'RUNNING', result_urls: [], attempt_count: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }))
  const json = (value) => Response.json(value)
  const empty = { page: 1, pageSize: 100, totalCount: 0, totalPages: 0, hasMore: false }
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href)
    if (url.pathname === '/api/v1/creative/config') return json({ enabled: true, database: 'postgresql', asset_storage: 'filesystem', planner_enabled: true, features: { image: true, text: true, video: true }, api_key_login_enabled: true, feature_status: Object.fromEntries(['image', 'text', 'video'].map((type) => [type, { configured: true, available: true, degraded: false, group_id: 7 }])) })
    if (url.pathname === '/api/v1/creative/jobs') {
      const query = Object.fromEntries(url.searchParams)
      state.lists.push(query)
      if (query.type !== 'video' || query.model !== 'mock-video-two') return json({ jobs: [], pagination: empty })
      const page = Number(query.page || 1)
      return json({ jobs: state.complete ? [] : jobs.slice(page - 1, page), pagination: { page, pageSize: 1, totalCount: 2, totalPages: 2, hasMore: !state.complete && page < 2 } })
    }
    if (url.pathname.startsWith('/api/v1/tasks/job_video_recovery_')) {
      state.polls.push(Object.fromEntries(url.searchParams))
      if (state.complete) {
        if (url.pathname.endsWith('_1')) throw new TypeError('Intentional restored multi-output polling failure')
        return json({ id: url.pathname.split('/').pop(), type: 'video', model: 'mock-video-two', status: 'COMPLETED', result_urls: ['data:video/mp4;base64,AAAAHGZ0eXBpc29tAAACAGlzb21pc28yYXZjMQ=='], credits_used: 0 })
      }
      return json({ id: url.pathname.split('/').pop(), type: 'video', model: 'mock-video-two', status: 'IN_PROGRESS', result_urls: [], credits_used: 0 })
    }
    if (url.pathname.startsWith('/api/v1/creative/jobs/job_video_recovery_')) {
      const id = url.pathname.split('/')[5]
      if (url.pathname.endsWith('/events')) return json({ events: [] })
      return json(jobs.find((job) => job.id === id) || jobs[0])
    }
    if (url.pathname === '/api/v1/generations') return json({ generations: [], pagination: { ...empty, workCount: 0 } })
    return original(input, init)
  }
}

export async function runVideoRecoveryBrowserRegression(client, { waitForEvaluation, click, selectModel }) {
  const { identifier } = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installVideoRecoveryFixture.toString() + ')()' })
  const busy = '[...document.querySelectorAll("button[aria-label=生成中]")].some((item) => item.offsetParent !== null)'
  try {
    await client.send('Page.reload')
    await waitForEvaluation(client, 'document.readyState === "complete" && [...document.querySelectorAll("button")].some((item) => item.getAttribute("aria-label") === "视频")', 30_000)
    await click(client, 'item.getAttribute("aria-label") === "视频"')
    await waitForEvaluation(client, 'document.body.innerText.includes("Mock Video Two") && document.body.innerText.includes("Persistent video recovery 2") && ' + busy)
    assert.equal(await client.evaluate('[...document.querySelectorAll(".creative-pending-card")].filter((item) => item.offsetParent !== null).length'), 5, 'Current model output limits truncated restored task slots')
    const pages = await client.evaluate('window.__videoRecoveryRegression.lists.filter((query) => query.active === "1" && query.type === "video" && query.model === "mock-video-two").map((query) => Number(query.page))')
    assert.ok(pages.includes(1) && pages.includes(2), 'Video recovery did not read all active pages')
    await waitForEvaluation(client, 'window.__videoRecoveryRegression.polls.length >= 2')
    assert.equal(await client.evaluate('window.__videoRecoveryRegression.polls.every((query) => query.type === "video" && query.model === "mock-video-two")'), true, 'Video polling lost its model or type')
    await selectModel(client, 'Mock Video Two', 'Mock Video One')
    await waitForEvaluation(client, '!' + '(' + busy + ')')
    await selectModel(client, 'Mock Video One', 'Mock Video Two')
    await waitForEvaluation(client, busy + ' && document.body.innerText.includes("Persistent video recovery 2")')
    await client.send('Page.reload')
    await waitForEvaluation(client, 'document.readyState === "complete" && [...document.querySelectorAll("button")].some((item) => item.getAttribute("aria-label") === "视频")', 30_000)
    await click(client, 'item.getAttribute("aria-label") === "视频"')
    await waitForEvaluation(client, busy + ' && document.body.innerText.includes("Persistent video recovery 2")')
    await client.evaluate('window.__videoRecoveryRegression.complete = true')
    await waitForEvaluation(client, '!' + '(' + busy + ') && [...document.querySelectorAll("[data-testid=generation-notice]")].some((item) => item.offsetParent !== null && item.getAttribute("role") === "alert")', 20_000)
    console.log('Video recovery browser regression passed: pagination, routing, model switching, reload, historical output counts and complete poll-failure recovery')
  } finally {
    await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    await client.send('Page.reload')
    await waitForEvaluation(client, 'document.readyState === "complete" && [...document.querySelectorAll("button")].some((item) => item.getAttribute("aria-label") === "图片")', 30_000)
    await click(client, 'item.getAttribute("aria-label") === "视频"')
    await waitForEvaluation(client, 'document.body.innerText.includes("Mock Video Two")')
  }
}
