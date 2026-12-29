import { expect, test } from './coverage.js'

// Failures a live server can't produce on demand. Everything else about zones
// runs against the real API in live/zones.spec.js.

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

function makeStore(n = 120) {
  return {
    zones: Array.from({ length: n }, (_, i) => ({
      id: 300 + i,
      gid: 1,
      zone: `z${String(i).padStart(3, '0')}.example.com`,
      description: `zone ${i}`,
      ttl: 3600,
      mailaddr: 'hostmaster.example.com.',
      deleted: false,
    })),
  }
}

function zonePage(store, url) {
  const q = new URL(url).searchParams
  const wantDeleted = q.get('deleted') === 'true'
  const search = (q.get('search') ?? '').toLowerCase()
  const limit = Number(q.get('limit') ?? 50)
  const offset = Number(q.get('offset') ?? 0)
  const dir = q.get('sort_dir') === 'desc' ? -1 : 1
  const scoped = store.zones.filter((z) => Boolean(z.deleted) === wantDeleted)
  let list = scoped.filter((z) => !search || z.zone.toLowerCase().includes(search))
  list = [...list].sort((a, b) => (a.zone > b.zone ? dir : a.zone < b.zone ? -dir : 0))
  return {
    zone: list.slice(offset, offset + limit),
    meta: { pagination: { total: scoped.length, filtered: list.length, limit, offset } },
  }
}

async function setupApp(page, store) {
  await page
    .context()
    .addCookies([{ name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' }])
  await page.route('**/nt/config', (r) => json(r, {}))
  await page.route(/\/api\/session/, (r) =>
    json(r, { user: { id: 1, username: 'admin' }, group: { id: 1, name: 'Test' } }),
  )
  await page.route(/\/api\/group\?/, (r) => json(r, { group: [] }))
  await page.route(/\/api\/group\/\d+/, (r) =>
    json(r, { group: { id: 1, name: 'Test', parent_gid: 0 } }),
  )
  await page.route(/\/api\/nameserver/, (r) => json(r, { nameserver: [] }))
  await page.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
  await page.route(/\/api\/zone\/\d+\/ns/, (r) => json(r, { ns: [] }))
  await page.route(/\/api\/zone_record\?/, (r) =>
    json(r, {
      zone_record: [],
      meta: { pagination: { total: 0, filtered: 0, limit: 50, offset: 0 } },
    }),
  )
  await page.route(/\/api\/zone\/\d+$/, (r) => {
    const id = Number(
      r
        .request()
        .url()
        .match(/\/zone\/(\d+)/)[1],
    )
    const z = store.zones.find((x) => x.id === id)
    const method = r.request().method()
    if (z && method === 'DELETE') z.deleted = true
    if (z && method === 'PUT') z.deleted = false
    return json(r, { zone: z && method !== 'DELETE' ? [z] : [] })
  })
  await page.route(/\/api\/zone\?/, (r) => json(r, zonePage(store, r.request().url())))
  await page.goto('/')
  await expect(page.locator('#zoneTable')).toBeVisible()
}

test.describe('zone modals without the API', () => {
  const alertsOf = (page) => {
    const alerts = []
    page.on('dialog', (d) => {
      alerts.push(d.message())
      d.accept()
    })
    return alerts
  }

  test('create and edit say the request failed, and stay open', async ({ page }) => {
    await setupApp(page, makeStore(3))
    const alerts = alertsOf(page)
    await page.route(/\/api\/zone(\/\d+)?$/, (r) =>
      ['POST', 'PUT'].includes(r.request().method())
        ? r.abort('connectionrefused')
        : r.fallback(),
    )

    await page
      .locator('#zoneTable button.btn-outline-secondary', { hasText: '+ Create' })
      .click()
    await page.locator('#zoneCreateZone').fill('new.example.com')
    await page.locator('#zoneCreateSaveButton').click()
    await expect
      .poll(() => alerts)
      .toEqual(['Create failed due to a network or server error.'])
    await expect(page.locator('#zoneCreateModal')).toBeVisible()
    await page.locator('#zoneCreateModal [data-bs-dismiss="modal"]').first().click()
    await expect(page.locator('#zoneCreateModal')).toBeHidden()

    await page
      .locator('#zoneTable tbody tr.zone-row')
      .first()
      .locator('.zone-edit-btn')
      .click()
    await page.locator('#zoneEditSaveButton').click()
    await expect
      .poll(() => alerts.at(-1))
      .toBe('Update failed due to a network or server error.')
    await expect(page.locator('#zoneEditModal')).toBeVisible()
    await expect(page.locator('#zoneEditSaveButton')).toBeEnabled()
  })
})

test.describe('zone table without the API', () => {
  const table = (page) => page.locator('#zoneTable')
  const rows = (page) => page.locator('#zoneTable tbody tr.zone-row')
  const search = (page) => page.locator('#zoneTable input[type="search"]')
  const openFilters = (page) => page.locator('#zoneTable .nt-zone-filters-toggle').click()

  test('an error status shows as an error, though its body is JSON', async ({ page }) => {
    await setupApp(page, makeStore(3))
    await page.route(/\/api\/zone\?/, (r) =>
      r.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 500, message: 'db down' }),
      }),
    )
    await search(page).fill('z00')
    await expect(table(page)).toContainText('Failed to load zones')
  })

  test('a failed load or record search says which', async ({ page }) => {
    await setupApp(page, makeStore(3))
    await page.route(/\/api\/zone\?/, (r) => r.abort('connectionrefused'))
    await search(page).fill('z00')
    await expect(table(page)).toContainText('Failed to load zones')
    await expect(rows(page)).toHaveCount(0)

    await page.route(/\/api\/zone_record\?/, (r) => r.abort('connectionrefused'))
    await openFilters(page)
    await page.locator('#zoneTable .nt-in-zones').check()
    await expect(table(page)).toContainText('Failed to search records')
  })
})
