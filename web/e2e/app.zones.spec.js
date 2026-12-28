import { expect, test } from './coverage.js'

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

test.describe('zone table', () => {
  test('lists a page of zones with a pager', async ({ page }) => {
    await setupApp(page, makeStore(120))
    await expect(page.locator('#zoneTable tbody tr.zone-row')).toHaveCount(50)
    await expect(page.getByText('Page 1 of 3')).toBeVisible()
  })

  test('shows a filtered-from-total summary when searching', async ({ page }) => {
    await setupApp(page, makeStore(120))
    await expect(page.getByText('Showing 1 to 50 of 120 entries')).toBeVisible()

    await page.locator('#zoneTable input[type="search"]').fill('z05')
    await expect(page.getByText('Showing 1 to 10 of 10 entries')).toBeVisible()
    await expect(page.getByText('(filtered from 120 total entries)')).toBeVisible()
  })

  test('paginates to the next page', async ({ page }) => {
    await setupApp(page, makeStore(120))
    const first = page.locator('#zoneTable tbody tr.zone-row td.zone-name-toggle').first()
    await expect(first).toHaveText('z000.example.com')
    await page.getByRole('button', { name: 'Next ›' }).click()
    await expect(page.getByText('Page 2 of 3')).toBeVisible()
    await expect(first).toHaveText('z050.example.com')
  })

  test('clicking a zone opens its records modal', async ({ page }) => {
    await setupApp(page, makeStore(3))
    await page.locator('#zoneTable tbody tr.zone-row td.zone-name-toggle').first().click()
    await expect(page.locator('#zoneRecordsModal')).toBeVisible()
  })

  test('delete shows an undo toast and restores', async ({ page }) => {
    await setupApp(page, makeStore(3))
    page.on('dialog', (d) => d.accept())
    const rows = page.locator('#zoneTable tbody tr.zone-row')
    await rows.first().locator('.zone-delete-btn').click()
    await expect(rows).toHaveCount(2)
    const undo = page.locator('#zoneTable .nt-undo-btn')
    await expect(undo).toBeVisible()
    await undo.click()
    await expect(rows).toHaveCount(3)
  })

  test('create and edit open their modals', async ({ page }) => {
    await setupApp(page, makeStore(3))
    await page
      .locator('#zoneTable button.btn-outline-secondary', { hasText: '+ Create' })
      .click()
    await expect(page.locator('#zoneCreateModal')).toBeVisible()
    await page.locator('#zoneCreateModal [data-bs-dismiss="modal"]').first().click()
    await expect(page.locator('#zoneCreateModal')).toBeHidden()

    await page
      .locator('#zoneTable tbody tr.zone-row')
      .first()
      .locator('.zone-edit-btn')
      .click()
    await expect(page.locator('#zoneEditModal')).toBeVisible()
  })
})

test.describe('zone modals', () => {
  const openCreate = (page) =>
    page
      .locator('#zoneTable button.btn-outline-secondary', { hasText: '+ Create' })
      .click()

  async function captureZonePost(page, store, reply) {
    const bodies = []
    await page.route(/\/api\/zone$/, (r) => {
      const body = r.request().postDataJSON()
      bodies.push(body)
      if (reply) return json(r, reply)
      const zone = { id: 900, deleted: false, ...body }
      store.zones.push(zone)
      return json(r, { zone: [zone] })
    })
    return bodies
  }

  test('create posts the zone, with defaults for the times left blank', async ({
    page,
  }) => {
    const store = makeStore(3)
    await setupApp(page, store)
    const bodies = await captureZonePost(page, store)

    await openCreate(page)
    await page.locator('#zoneCreateZone').fill('new.example.com.')
    await page.locator('#zoneCreateZone').blur()
    await expect(page.locator('#zoneCreateMailaddr')).toHaveValue(
      'hostmaster.new.example.com',
    )
    await page.locator('#zoneCreateDescription').fill('  launch  ')
    await page.locator('#zoneCreateTtl').fill('1h')
    await page.locator('#zoneCreateSaveButton').click()

    await expect(page.locator('#zoneCreateModal')).toBeHidden()
    const [body] = bodies
    expect(body).toMatchObject({
      zone: 'new.example.com.',
      gid: 1,
      ttl: 3600,
      minimum: 2560,
      refresh: 16384,
      retry: 900,
      expire: 1048576,
      description: 'launch',
      mailaddr: 'hostmaster.new.example.com',
    })
    expect(String(body.serial)).toMatch(/^\d{8}01$/)
    await expect(page.locator('#zoneTable tbody tr.zone-row')).toHaveCount(4)
  })

  test('create needs a zone name', async ({ page }) => {
    const store = makeStore(3)
    await setupApp(page, store)
    const bodies = await captureZonePost(page, store)
    const alerts = []
    page.on('dialog', (d) => {
      alerts.push(d.message())
      d.accept()
    })

    await openCreate(page)
    await page.locator('#zoneCreateSaveButton').click()
    await expect.poll(() => alerts).toEqual(['Zone name is required.'])
    expect(bodies).toHaveLength(0)
    await expect(page.locator('#zoneCreateModal')).toBeVisible()
  })

  test("create shows the API's refusal and stays open", async ({ page }) => {
    const store = makeStore(3)
    await setupApp(page, store)
    await captureZonePost(page, store, {
      error: 'Bad Request',
      message: 'zone already exists',
    })
    const alerts = []
    page.on('dialog', (d) => {
      alerts.push(d.message())
      d.accept()
    })

    await openCreate(page)
    await page.locator('#zoneCreateZone').fill('z000.example.com')
    await page.locator('#zoneCreateSaveButton').click()
    await expect.poll(() => alerts).toEqual(['zone already exists'])
    await expect(page.locator('#zoneCreateModal')).toBeVisible()
    await expect(page.locator('#zoneCreateSaveButton')).toBeEnabled()
  })

  test('edit puts the text fields and only the times given', async ({ page }) => {
    const store = makeStore(3)
    await setupApp(page, store)
    const bodies = []
    await page.route(/\/api\/zone\/300$/, (r) => {
      if (r.request().method() !== 'PUT') return r.fallback()
      const body = r.request().postDataJSON()
      bodies.push(body)
      Object.assign(store.zones[0], body)
      return json(r, { zone: [store.zones[0]] })
    })

    await page
      .locator('#zoneTable tbody tr.zone-row')
      .first()
      .locator('.zone-edit-btn')
      .click()
    await expect(page.locator('#zoneEditName')).toHaveValue('z000.example.com')
    await expect(page.locator('#zoneEditTtlDisplay')).toHaveText('1h')
    await page.locator('#zoneEditDescription').fill('renamed')
    await page.locator('#zoneEditTtl').fill('2h')
    await expect(page.locator('#zoneEditTtlDisplay')).toHaveText('2h')
    await page.locator('#zoneEditSaveButton').click()

    await expect(page.locator('#zoneEditModal')).toBeHidden()
    expect(bodies).toEqual([
      { description: 'renamed', mailaddr: 'hostmaster.example.com.', ttl: 7200 },
    ])
    await expect(page.locator('#zoneTable tbody tr.zone-row').first()).toContainText(
      'renamed',
    )
  })

  test('a time field shows what it parses to, becomes seconds on blur, and resets', async ({
    page,
  }) => {
    await setupApp(page, makeStore(3))
    await openCreate(page)
    const ttl = page.locator('#zoneCreateTtl')
    const shown = page.locator('#zoneCreateTtlDisplay')

    await ttl.fill('1d')
    await expect(shown).toHaveText('1d')
    await ttl.fill('soon')
    await expect(shown).toHaveText('')
    await ttl.fill('2h')
    await ttl.blur()
    await expect(ttl).toHaveValue('7200')

    await page.locator('#zoneCreateModal [data-bs-dismiss="modal"]').first().click()
    await expect(page.locator('#zoneCreateModal')).toBeHidden()
    await openCreate(page)
    await expect(ttl).toHaveValue('86400')
    await expect(shown).toHaveText('1d')
  })
})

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

test.describe('zone table filters and search', () => {
  const table = (page) => page.locator('#zoneTable')
  const rows = (page) => page.locator('#zoneTable tbody tr.zone-row')
  const search = (page) => page.locator('#zoneTable input[type="search"]')
  const openFilters = (page) => page.locator('#zoneTable .nt-zone-filters-toggle').click()

  function zoneRequests(page) {
    const urls = []
    page.on('request', (r) => {
      if (/\/api\/zone\?/.test(r.url())) urls.push(new URL(r.url()).searchParams)
    })
    return urls
  }

  test('the filters panel stays open across a reload', async ({ page }) => {
    await setupApp(page, makeStore(3))
    const toggle = page.locator('#zoneTable .nt-zone-filters-toggle')
    await expect(page.locator('#zoneTable .nt-zone-filters')).toHaveCount(0)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('#zoneTable .nt-zone-filters')).toBeVisible()

    await page.reload()
    await expect(page.locator('#zoneTable .nt-zone-filters')).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  test('Subgroups asks for subgroup zones and is remembered', async ({ page }) => {
    await setupApp(page, makeStore(3))
    const urls = zoneRequests(page)
    await openFilters(page)
    await page.locator('#zoneTable .nt-subgroups').check()
    await expect.poll(() => urls.at(-1)?.get('include_subgroups')).toBe('true')

    urls.length = 0
    await page.reload()
    await expect(rows(page)).toHaveCount(3)
    expect(urls.map((u) => u.get('gid'))).toEqual(['1'])
    expect(urls[0].get('include_subgroups')).toBe('true')
    await expect(page.locator('#zoneTable .nt-subgroups')).toBeChecked()
  })

  test('Deleted lists deleted zones, and Restore brings one back', async ({ page }) => {
    const store = makeStore(3)
    store.zones[1].deleted = true
    await setupApp(page, store)
    const puts = []
    page.on('request', (r) => {
      if (r.method() === 'PUT') puts.push([new URL(r.url()).pathname, r.postDataJSON()])
    })

    await openFilters(page)
    await page.locator('#zoneTable .nt-show-deleted').check()
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText('z001.example.com')
    await expect(rows(page).first().locator('.zone-edit-btn')).toHaveCount(0)

    await rows(page).first().locator('.zone-restore-btn').click()
    await expect(table(page)).toContainText('Restored zone z001.example.com')
    await expect(table(page)).toContainText('No zones.')
    expect(puts).toEqual([['/api/zone/301', { deleted: false }]])

    await page.locator('#zoneTable .nt-show-deleted').uncheck()
    await expect(rows(page)).toHaveCount(3)
  })

  test('In zones searches records across zones and opens the zone of a hit', async ({
    page,
  }) => {
    const store = makeStore(3)
    await setupApp(page, store)
    const searches = []
    await page.route(/\/api\/zone_record\?/, (r) => {
      searches.push(new URL(r.request().url()).searchParams.get('search'))
      return json(r, {
        zone_record: [
          { id: 1, zid: 300, owner: 'z000.example.com.', type: 'TXT', ttl: 300 },
          { id: 2, zid: 999, owner: 'gone.example.org.', type: 'TXT', ttl: 300 },
        ],
        meta: { pagination: { total: 40, filtered: 2 } },
      })
    })

    await openFilters(page)
    await page.locator('#zoneTable .nt-in-zones').check()
    await expect(search(page)).toHaveAttribute(
      'placeholder',
      'Search records in all zones…',
    )
    await search(page).fill('spf')

    const hits = page.locator('#zoneTable tr.zone-record-hit')
    await expect(hits).toHaveCount(2)
    expect(searches).toEqual(['spf'])
    await expect(hits.nth(0).locator('td').first()).toHaveText('z000.example.com')
    await expect(hits.nth(1).locator('td').first()).toHaveText('#999')
    await expect(hits.nth(0)).toContainText('TXT')

    await hits.nth(1).locator('td').first().click()
    await expect(page.locator('#zoneRecordsModal')).toBeHidden()
    await hits.nth(0).locator('td').first().click()
    await expect(page.locator('#zoneRecordsModal')).toBeVisible()
  })

  test('In zones with no hits says so', async ({ page }) => {
    await setupApp(page, makeStore(3))
    await openFilters(page)
    await page.locator('#zoneTable .nt-in-zones').check()
    await search(page).fill('nothing')
    await expect(table(page)).toContainText('No records match your search.')
  })

  test('a zone search with no match says so', async ({ page }) => {
    await setupApp(page, makeStore(3))
    await search(page).fill('nope')
    await expect(table(page)).toContainText('No zones match your search.')
  })

  test('sorting by description asks the server, then reverses', async ({ page }) => {
    await setupApp(page, makeStore(3))
    const urls = zoneRequests(page)
    const header = page.locator('#zoneTable th', { hasText: 'Description' })

    await header.click()
    await expect(header).toHaveAttribute('aria-sort', 'ascending')
    await expect
      .poll(
        () => urls.at(-1) && [urls.at(-1).get('sort_by'), urls.at(-1).get('sort_dir')],
      )
      .toEqual(['description', 'asc'])
    await header.click()
    await expect(header).toHaveAttribute('aria-sort', 'descending')
    await expect.poll(() => urls.at(-1).get('sort_dir')).toBe('desc')
  })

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
