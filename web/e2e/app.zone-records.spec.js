import { expect, test } from './coverage.js'

// Failures a live server can't produce on demand: a delete refused after the UI
// offered it, and requests that never arrive. Everything else about records runs
// against the real API in live/zone-records.spec.js.

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

const ZONE = {
  id: 100,
  zone: 'example.com',
  description: 'primary',
  ttl: 3600,
  mailaddr: 'hostmaster.example.com.',
  serial: 2026011900,
  refresh: 16384,
  retry: 900,
  expire: 1048576,
  minimum: 2560,
}

// Server-side pagination emulated in the mock: honor search/sort/limit/offset
// and report meta.pagination, so the component drives real page/search state.
function makeStore() {
  const records = Array.from({ length: 120 }, (_, i) => ({
    id: 300 + i,
    zid: 100,
    owner: `h${String(i).padStart(3, '0')}.example.com.`,
    type: 'A',
    address: `10.0.0.${i}`,
    ttl: 300,
  }))
  return { records }
}

function page(store, url) {
  const q = new URL(url).searchParams
  const search = (q.get('search') ?? '').toLowerCase()
  const limit = Number(q.get('limit') ?? 50)
  const offset = Number(q.get('offset') ?? 0)
  const dir = q.get('sort_dir') === 'desc' ? -1 : 1
  const wantDeleted = q.get('deleted') === 'true'
  let list = store.records.filter(
    (r) =>
      Boolean(r.deleted) === wantDeleted &&
      (!search || r.owner.toLowerCase().includes(search) || r.address.includes(search)),
  )
  list = [...list].sort((a, b) =>
    a.owner > b.owner ? dir : a.owner < b.owner ? -dir : 0,
  )
  return {
    zone_record: list.slice(offset, offset + limit),
    meta: {
      pagination: { total: store.records.length, filtered: list.length, limit, offset },
    },
  }
}

async function setupApp(page_, store) {
  await page_
    .context()
    .addCookies([{ name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' }])
  await page_.route('**/nt/config', (r) => json(r, {}))
  await page_.route('**/nt/nameservers/status', (r) =>
    json(r, { nameservers: [], failures: [] }),
  )
  await page_.route(/\/api\/session/, (r) =>
    json(r, { user: { id: 1, username: 'admin' }, group: { id: 1, name: 'Test' } }),
  )
  await page_.route(/\/api\/group\?/, (r) => json(r, { group: [] }))
  await page_.route(/\/api\/group\/\d+/, (r) =>
    json(r, { group: { id: 1, name: 'Test', parent_gid: 0 } }),
  )
  await page_.route(/\/api\/nameserver/, (r) => json(r, { nameserver: [] }))
  await page_.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
  await page_.route(/\/api\/user\/1$/, (r) => {
    const all = { create: true, write: true, delete: true }
    return json(r, { user: [{ id: 1, permissions: { zone: all, zonerecord: all } }] })
  })
  await page_.route(/\/api\/zone\?/, (r) =>
    json(r, { zone: [ZONE], meta: { pagination: { total: 1, filtered: 1 } } }),
  )
  await page_.route(/\/api\/zone\/100\/ns/, (r) => json(r, { ns: [] }))
  await page_.route(/\/api\/zone_record\/\d+$/, (r) => {
    const id = Number(
      r
        .request()
        .url()
        .match(/\/zone_record\/(\d+)/)[1],
    )
    const rec = store.records.find((x) => x.id === id)
    const method = r.request().method()
    if (rec && method === 'DELETE') rec.deleted = true
    if (rec && method === 'PUT') rec.deleted = false
    return json(r, { zone_record: rec && method !== 'DELETE' ? [rec] : [] })
  })
  await page_.route(/\/api\/zone_record\?/, (r) =>
    json(r, page(store, r.request().url())),
  )
}

async function openRecordsModal(page_) {
  await expect(page_.locator('#zoneTable tbody tr.zone-row')).toHaveCount(1)
  await page_.locator('#zoneTable tbody tr.zone-row td.zone-disclosure').click()
  await expect(page_.locator('#zoneRecordsModal')).toBeVisible()
}

test.describe('zone record editor without the API', () => {
  async function capture(page_, store, method, pattern, reply) {
    const bodies = []
    await page_.route(pattern, (r) => {
      if (r.request().method() !== method) return r.fallback()
      const body = r.request().postData() ? r.request().postDataJSON() : null
      bodies.push({ url: r.request().url(), body })
      if (reply) return json(r, reply)
      if (method === 'POST') store.records.unshift({ id: 999, ...body })
      if (method === 'DELETE') store.records = store.records.filter((x) => x.id !== 300)
      if (method === 'PUT') Object.assign(store.records[0], body)
      return json(r, { zone_record: [body] })
    })
    return bodies
  }

  const rows = (page_) => page_.locator('#zoneRecordsComponent tbody tr.zone-record-row')
  const openFirst = (page_) => rows(page_).first().locator('td').first().click()

  test('a refused delete shows why, and a lost request says so', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    await capture(page, store, 'DELETE', /\/api\/zone_record\/300$/, {
      error: 'Forbidden',
      message: 'not permitted',
    })
    const alerts = []
    page.on('dialog', (d) => {
      alerts.push(d.message())
      d.accept()
    })
    await page.goto('/')
    await openRecordsModal(page)

    await openFirst(page)
    await page.locator('#zrDeleteButton').click()
    await expect.poll(() => alerts).toEqual(['not permitted'])
    await expect(page.locator('#zrEditModal')).toBeVisible()
    await expect(page.locator('#zrDeleteButton')).toBeEnabled()

    await page.route(/\/api\/zone_record\/300$/, (r) =>
      ['PUT', 'DELETE'].includes(r.request().method())
        ? r.abort('connectionrefused')
        : r.fallback(),
    )
    await page.locator('#zrSaveButton').click()
    await expect
      .poll(() => alerts.at(-1))
      .toBe('Save failed due to a network or server error.')
    await page.locator('#zrDeleteButton').click()
    await expect
      .poll(() => alerts.at(-1))
      .toBe('Delete failed due to a network or server error.')
    await expect(page.locator('#zrEditModal')).toBeVisible()
  })
})
