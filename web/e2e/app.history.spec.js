import { expect, test } from '@playwright/test'

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

const ZONE = { id: 100, zone: 'example.com', description: 'primary', ttl: 3600 }

const globalEntry = (i) => ({
  id: 1000 - i,
  uid: 1,
  user: 'admin',
  timestamp: 1767225600 - i * 60,
  action: 'modified',
  object: 'zone',
  object_id: 100,
  title: `change ${i}`,
  description: `changed ttl to ${i}`,
})

async function setupApp(page) {
  const requests = []
  await page
    .context()
    .addCookies([{ name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' }])
  await page.route('**/nt/config', (r) => json(r, {}))
  await page.route('**/nt/nameservers/status', (r) =>
    json(r, { nameservers: [], failures: [] }),
  )
  await page.route(/\/api\/session/, (r) =>
    json(r, { user: { id: 1, username: 'admin' }, group: { id: 1, name: 'Test' } }),
  )
  await page.route(/\/api\/group\?/, (r) => json(r, { group: [] }))
  await page.route(/\/api\/group\/\d+/, (r) =>
    json(r, { group: { id: 1, name: 'Test', parent_gid: 0 } }),
  )
  await page.route(/\/api\/nameserver/, (r) => json(r, { nameserver: [] }))
  await page.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
  await page.route(/\/api\/user\/1$/, (r) =>
    json(r, { user: [{ id: 1, permissions: {} }] }),
  )
  await page.route(/\/api\/zone\?/, (r) =>
    json(r, { zone: [ZONE], meta: { pagination: { total: 1, filtered: 1 } } }),
  )
  await page.route(/\/api\/zone\/100\/ns/, (r) => json(r, { ns: [] }))
  await page.route(/\/api\/zone_record\?/, (r) =>
    json(r, { zone_record: [], meta: { pagination: { total: 0, filtered: 0 } } }),
  )
  await page.route(/\/api\/log\?/, (r) => {
    requests.push(r.request().url())
    const offset = Number(new URL(r.request().url()).searchParams.get('offset'))
    const log = Array.from({ length: offset ? 5 : 25 }, (_, i) => globalEntry(offset + i))
    return json(r, { log, meta: { pagination: { total: 30, limit: 25, offset } } })
  })
  await page.route(/\/api\/log\/zone_record\?/, (r) => {
    requests.push(r.request().url())
    return json(r, {
      log: [
        {
          id: 7,
          uid: 1,
          user: 'admin',
          timestamp: 1767225600,
          action: 'added',
          zrid: 300,
          zid: 100,
          owner: 'www',
          type: 'A',
          address: '192.0.2.1',
          ttl: 300,
        },
      ],
      meta: { pagination: { total: 1, limit: 25, offset: 0 } },
    })
  })
  await page.goto('/')
  await expect(page.locator('#zoneTable tbody tr.zone-row')).toHaveCount(1)
  return requests
}

test.describe('history', () => {
  test('loads only when its tab is opened, a page at a time', async ({ page }) => {
    const requests = await setupApp(page)
    expect(requests).toEqual([])

    await page.locator('#tab-history').click()
    const rows = page.locator('#historyTable .nt-history-row')
    await expect(rows).toHaveCount(25)
    await expect(rows.first()).toContainText('change 0')
    await expect(rows.first()).toContainText('changed ttl to 0')
    expect(new URL(requests[0]).search).toBe(
      '?gid=1&include_subgroups=true&limit=25&offset=0',
    )

    await page.locator('#historyTable .nt-history-older').click()
    await expect(rows).toHaveCount(5)
    await expect(page.locator('#historyTable')).toContainText('26–30 of 30')
    await expect(page.locator('#historyTable .nt-history-older')).toBeDisabled()
  })

  test('shows a zone’s record changes in the records modal', async ({ page }) => {
    const requests = await setupApp(page)
    await page.locator('#zoneTable tbody tr.zone-row td.zone-disclosure').click()
    await expect(page.locator('#zoneHistoryWrap')).toBeHidden()

    await page.locator('#zoneHistoryBtn').click()
    const row = page.locator('#zoneHistory .nt-history-row')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('added')
    await expect(row).toContainText('www')
    await expect(row).toContainText('192.0.2.1')
    expect(requests.some((u) => /\/log\/zone_record\?zid=100&/.test(u))).toBe(true)

    await page.locator('#zoneHistoryBtn').click()
    await expect(page.locator('#zoneHistoryWrap')).toBeHidden()
  })
})
