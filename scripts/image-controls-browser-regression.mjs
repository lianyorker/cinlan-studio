import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export async function runImageControlsBrowserRegression(client, { waitForEvaluation, click }) {
  async function open(label) {
    await client.evaluate(`(() => {
      const button = document.querySelector('button[aria-label="${label}"]');
      let scroller = button.parentElement;
      while (scroller && getComputedStyle(scroller).overflowX !== 'auto') scroller = scroller.parentElement;
      if (scroller) scroller.scrollLeft += button.getBoundingClientRect().left - scroller.getBoundingClientRect().left - (scroller.clientWidth - button.offsetWidth) / 2;
      return true;
    })()`)
    await click(client, `item.getAttribute('aria-label') === '${label}'`)
    await waitForEvaluation(client, `document.querySelector('[role="listbox"][aria-label="${label}"]') !== null`)
  }
  async function select(label, option) {
    await open(label)
    await click(client, `item.getAttribute('role') === 'option' && item.textContent.includes('${option}')`)
    await waitForEvaluation(client, `document.querySelector('[role="listbox"][aria-label="${label}"]') === null`)
  }
  const { identifier } = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path === '/api/v1/creative/config') return Response.json({ enabled: true, database: 'postgresql', asset_storage: 'filesystem',
        planner_enabled: localStorage.getItem('__cinlan_controls_planner_disabled') !== '1', features: { image: true, text: true, video: true },
        feature_status: Object.fromEntries(['image', 'text', 'video'].map((type) => [type, { configured: true, available: true, degraded: false, group_id: 7 }])), api_key_login_enabled: true });
      if (path === '/api/v1/creative/jobs') return Response.json({ jobs: [], pagination: { page: 1, pageSize: 100, totalCount: 0, totalPages: 0, hasMore: false } });
      return originalFetch(input, init);
    };
  })()` })
  try {
    await client.send('Page.reload')
    await waitForEvaluation(client, `document.querySelector('button[aria-label="Quality"]')?.textContent.includes('High') && document.querySelector('button[aria-label="Planning"]')?.textContent.includes('Deep')`, 30_000)
    await select('Quality', 'Low')
    await waitForEvaluation(client, `document.querySelector('button[aria-label="Quality"]')?.textContent.includes('Low')`)
    await select('Quality', 'High')
    await select('Planning', 'Direct')
    await waitForEvaluation(client, `document.querySelector('button[aria-label="Planning"]')?.textContent.includes('Direct')`)
    for (const viewport of [{ width: 1440, height: 900, mobile: false }, { width: 390, height: 844, mobile: true }]) {
      await client.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1 })
      await client.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await waitForEvaluation(client, `(() => {
        const sidebar = document.querySelector('aside');
        const transform = getComputedStyle(sidebar).transform;
        const x = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m41;
        return Math.abs(x - (matchMedia('(min-width: 768px)').matches ? 0 : -sidebar.offsetWidth)) < 0.1;
      })()`)
      await open('Planning')
      const geometry = await client.evaluate(`(() => {
        const menu = document.querySelector('[role="listbox"][aria-label="Planning"]').getBoundingClientRect();
        const prompt = document.querySelector('textarea').getBoundingClientRect();
        const trigger = document.querySelector('button[aria-label="Planning"]').getBoundingClientRect();
        return { noOverflow: document.documentElement.scrollWidth <= innerWidth, menuVisible: menu.left >= 0 && menu.right <= innerWidth && menu.top >= 0 && menu.bottom <= innerHeight,
          triggerVisible: trigger.left >= 0 && trigger.right <= innerWidth, promptVisible: prompt.left >= 0 && prompt.right <= innerWidth, qualityHigh: document.querySelector('button[aria-label="Quality"]').textContent.includes('High') };
      })()`)
      assert.deepEqual(geometry, { noOverflow: true, menuVisible: true, triggerVisible: true, promptVisible: true, qualityHigh: true }, JSON.stringify(viewport))
      const path = process.env[viewport.mobile ? 'CINLAN_CONTROLS_MOBILE_SCREENSHOT' : 'CINLAN_CONTROLS_DESKTOP_SCREENSHOT']
      if (path) {
        mkdirSync(dirname(path), { recursive: true })
        const screenshot = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
        writeFileSync(path, Buffer.from(screenshot.data, 'base64'))
      }
      await click(client, `item.getAttribute('role') === 'option' && item.textContent.includes('Deep')`)
      await waitForEvaluation(client, `document.querySelector('[role="listbox"][aria-label="Planning"]') === null`)
    }
    await client.evaluate(`localStorage.setItem('__cinlan_controls_planner_disabled', '1'); true`)
    await client.send('Page.reload')
    await waitForEvaluation(client, `document.querySelector('button[aria-label="Quality"]') !== null`, 30_000)
    assert.equal(await client.evaluate(`document.querySelector('button[aria-label="Planning"]') !== null`), false, 'Disabled planning must not expose an ineffective control')
    console.log('Image controls browser regression passed: default/manual high quality, direct/deep planning, disabled state, desktop/mobile geometry')
  } finally {
    await client.send('Emulation.clearDeviceMetricsOverride')
    await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    await client.evaluate(`localStorage.removeItem('__cinlan_controls_planner_disabled'); true`)
    await client.send('Page.reload')
    await waitForEvaluation(client, `document.querySelector('button[aria-label="Quality"]') !== null`, 30_000)
  }
}
