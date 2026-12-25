import { expect, test } from '@playwright/test'

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const ZONE = { id: 100, zone: 'example.com', description: 'primary', ttl: 3600 }
const RECORD = {
  id: 300,
  zid: 100,
  owner: 'www.example.com.',
  type: 'A',
  address: '10.0.0.1',
  ttl: 300,
}
const GROUPS = [
  { id: 1, name: 'Test', parent_gid: 0 },
  { id: 2, name: 'Child A', parent_gid: 1 },
  { id: 3, name: 'Child B', parent_gid: 1 },
]
const DELEGATED = {
  gid: 2,
  group_name: 'Child A',
  oid: 100,
  type: 'ZONE',
  delegated_by_id: 1,
  delegated_by_name: 'admin',
  perm_write: true,
  perm_delete: false,
  perm_delegate: false,
  zone_perm_add_records: true,
  zone_perm_delete_records: false,
}

async function setupApp(page, { delegate = true, delegation } = {}) {
  const sent = []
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
  await page.route(/\/api\/group(\?|$)/, (r) => json(r, { group: GROUPS }))
  await page.route(/\/api\/group\/\d+/, (r) => json(r, { group: [GROUPS[0]] }))
  await page.route(/\/api\/nameserver/, (r) => json(r, { nameserver: [] }))
  await page.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
  await page.route(/\/api\/user\/1$/, (r) => {
    const all = { create: true, write: true, delete: true, delegate }
    return json(r, { user: [{ id: 1, permissions: { zone: all, zonerecord: all } }] })
  })
  await page.route(/\/api\/zone\?/, (r) =>
    json(r, { zone: [ZONE], meta: { pagination: { total: 1, filtered: 1 } } }),
  )
  await page.route(/\/api\/zone\/100\/ns/, (r) => json(r, { ns: [] }))
  await page.route(/\/api\/zone_record\?/, (r) =>
    json(r, { zone_record: [RECORD], meta: { pagination: { total: 1, filtered: 1 } } }),
  )
  await page.route(/\/api\/delegation/, (r) => {
    const req = r.request()
    if (req.method() === 'GET') {
      if (delegation) return delegation(r)
      const type = new URL(req.url()).searchParams.get('type')
      return json(r, { delegation: type === 'ZONE' ? [DELEGATED] : [] })
    }
    sent.push({
      method: req.method(),
      url: req.url(),
      body: req.postDataJSON?.() ?? null,
    })
    return json(r, { delegation: [] }, req.method() === 'POST' ? 201 : 200)
  })
  await page.goto('/')
  await expect(page.locator('#zoneTable tbody tr.zone-row')).toHaveCount(1)
  return sent
}

test.describe('delegation', () => {
  test('lists a zone’s delegations and offers only the other groups', async ({
    page,
  }) => {
    await setupApp(page)
    await page.locator('#zoneTable .zone-delegate-btn').click()
    const pane = page.locator('#delegationPane')
    await expect(pane).toBeVisible()
    await expect(pane.locator('.modal-title')).toHaveText('Delegate example.com')

    const row = pane.locator('.nt-delegation-row')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Child A')
    await expect(row.locator('input[data-perm="perm_write"]')).toBeChecked()
    await expect(row.locator('input[data-perm="zone_perm_add_records"]')).toBeChecked()
    await expect(row.locator('input[data-perm="perm_delete"]')).not.toBeChecked()

    // its own group and Child A, already delegated, are not offered
    await expect(pane.locator('#delegationGroup option')).toHaveText(['Child B'])
  })

  test('delegates, changes and removes a delegation', async ({ page }) => {
    const sent = await setupApp(page)
    await page.locator('#zoneTable .zone-delegate-btn').click()
    const pane = page.locator('#delegationPane')
    await expect(pane.locator('.nt-delegation-row')).toHaveCount(1)

    await pane.locator('#delegationNewPerms input[data-perm="perm_write"]').check()
    await pane.locator('#delegationAddBtn').click()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0].method).toBe('POST')
    expect(sent[0].body).toEqual({
      gid: 3,
      oid: 100,
      type: 'ZONE',
      perm_write: true,
      perm_delete: false,
      perm_delegate: false,
      zone_perm_add_records: false,
      zone_perm_delete_records: false,
    })

    const row = pane.locator('.nt-delegation-row')
    await row.locator('input[data-perm="perm_delete"]').check()
    await row.locator('.nt-delegation-save').click()
    await expect.poll(() => sent.length).toBe(2)
    expect(sent[1].method).toBe('PUT')
    expect(sent[1].body).toMatchObject({
      gid: 2,
      oid: 100,
      type: 'ZONE',
      perm_delete: true,
    })

    page.once('dialog', (d) => d.accept())
    await row.locator('.nt-delegation-remove').click()
    await expect.poll(() => sent.length).toBe(3)
    expect(sent[2].method).toBe('DELETE')
    expect(new URL(sent[2].url).search).toBe('?gid=2&oid=100&type=ZONE')
  })

  test('delegates a record with the record permissions only', async ({ page }) => {
    await setupApp(page)
    await page.locator('#zoneTable tbody tr.zone-row td.zone-disclosure').click()
    await page.locator('#zoneRecordsComponent .zr-delegate-btn').click()
    const pane = page.locator('#delegationPane')
    await expect(pane.locator('.modal-title')).toHaveText('Delegate www.example.com. A')
    await expect(pane.locator('#delegationList')).toHaveText('Not delegated.')
    await expect(pane.locator('#delegationNewPerms input')).toHaveCount(3)
  })

  test('says why when the store keeps no delegations', async ({ page }) => {
    await setupApp(page, {
      delegation: (r) =>
        json(
          r,
          { delegation: [], meta: { msg: 'delegation is kept only on MySQL' } },
          501,
        ),
    })
    await page.locator('#zoneTable .zone-delegate-btn').click()
    await expect(page.locator('#delegationErrors')).toHaveText(
      'delegation is kept only on MySQL',
    )
    await expect(page.locator('#delegationAddBtn')).toBeDisabled()
  })

  test('offers no delegate button without the permission', async ({ page }) => {
    await setupApp(page, { delegate: false })
    await expect(page.locator('#zoneTable .zone-edit-btn')).toHaveCount(1)
    await expect(page.locator('#zoneTable .zone-delegate-btn')).toHaveCount(0)
  })
})
