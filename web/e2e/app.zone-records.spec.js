import { expect, test } from './coverage.js'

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

test.describe('zone records modal', () => {
  test('opens a paginated modal instead of expanding inline', async ({ page }) => {
    const errors = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await setupApp(page, makeStore())

    await page.goto('/')
    // No inline records table exists anymore.
    await openRecordsModal(page)
    await expect(page.locator('#zone_100_table')).toHaveCount(0)

    const rows = page.locator('#zoneRecordsComponent tbody tr.zone-record-row')
    await expect(rows).toHaveCount(50) // page size
    await expect(
      page.locator('#zoneRecordsComponent tbody tr.zone-record-soa'),
    ).toHaveCount(1)
    await expect(page.getByText('Page 1 of 3')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('paginates to the next page', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)

    const first = page.locator('#zoneRecordsComponent tbody tr.zone-record-row').first()
    await expect(first).toContainText('h000')
    await page.getByRole('button', { name: 'Next ›' }).click()
    await expect(page.getByText('Page 2 of 3')).toBeVisible()
    await expect(first).toContainText('h050')
  })

  test('searches server-side and narrows the result', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)

    await page.locator('#zoneRecordsComponent input[type="search"]').fill('h05')
    // h050..h059 → 10 matches, single page, synthetic rows hidden while searching
    await expect(
      page.locator('#zoneRecordsComponent tbody tr.zone-record-row'),
    ).toHaveCount(10)
    await expect(
      page.locator('#zoneRecordsComponent tbody tr.zone-record-soa'),
    ).toHaveCount(0)
  })

  test('deletes a record in place without a full-table flash', async ({ page }) => {
    const store = makeStore()
    let deleteCalls = 0
    await setupApp(page, store)
    page.on('dialog', (d) => d.accept()) // confirm-deletes is on by default
    page.on('request', (r) => {
      if (r.method() === 'DELETE' && /\/zone_record\/\d+/.test(r.url())) deleteCalls++
    })
    await page.goto('/')
    await openRecordsModal(page)

    const rows = page.locator('#zoneRecordsComponent tbody tr.zone-record-row')
    await expect(rows.first()).toContainText('h000')

    await rows.first().locator('.zr-delete-btn').click()

    // h000 gone; the table stays mounted (same modal), first row is now h001.
    await expect(rows.first()).toContainText('h001')
    expect(deleteCalls).toBe(1)
    expect(store.records.find((r) => r.id === 300).deleted).toBe(true)
  })

  test('shows an undo toast after delete and restores the record', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    page.on('dialog', (d) => d.accept())
    await page.goto('/')
    await openRecordsModal(page)

    const rows = page.locator('#zoneRecordsComponent tbody tr.zone-record-row')
    await expect(rows.first()).toContainText('h000')
    await rows.first().locator('.zr-delete-btn').click()

    // Undo toast appears; the row is gone from the view.
    const undo = page.locator('#zoneRecordsComponent .nt-undo-btn')
    await expect(undo).toBeVisible()
    await expect(rows.first()).toContainText('h001')

    // Undo restores it and dismisses the toast.
    await undo.click()
    await expect(rows.first()).toContainText('h000')
    await expect(undo).toHaveCount(0)
    expect(store.records.find((r) => r.id === 300).deleted).toBe(false)
  })

  test('Deleted toggle reveals soft-deleted rows and Restore brings them back', async ({
    page,
  }) => {
    const store = makeStore()
    await setupApp(page, store)
    page.on('dialog', (d) => d.accept())
    await page.goto('/')
    await openRecordsModal(page)

    const rows = page.locator('#zoneRecordsComponent tbody tr.zone-record-row')
    await rows.first().locator('.zr-delete-btn').click()
    await expect(rows.first()).toContainText('h001') // h000 soft-deleted, gone from active

    // Show deleted → only h000, with a Restore action (no delete button).
    await page.locator('#zoneRecordsComponent .nt-show-deleted').check()
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('h000')
    const restore = page.locator('#zoneRecordsComponent .zr-restore-btn')
    await expect(restore).toBeVisible()

    // Restore empties the deleted view; toggling back shows h000 live again.
    await restore.click()
    await expect(rows).toHaveCount(0)
    expect(store.records.find((r) => r.id === 300).deleted).toBe(false)
    await page.locator('#zoneRecordsComponent .nt-show-deleted').uncheck()
    await expect(rows.first()).toContainText('h000')
  })

  test('clicking a record row opens the edit modal', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)

    await page
      .locator('#zoneRecordsComponent tbody tr.zone-record-row td')
      .first()
      .click()
    await expect(page.locator('#zrEditModal')).toBeVisible()
  })

  test('shows a validation error as text, never as markup', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)
    await page
      .locator('#zoneRecordsComponent tbody tr.zone-record-row td')
      .first()
      .click()

    const owner = page.locator('#zrEditOwner')
    await owner.fill('<img src=x id=injected>')
    await owner.press('End')
    await expect(page.locator('#zrEditOwnerHelp')).toContainText(
      '<img src=x id=injected>',
    )
    await expect(page.locator('#injected')).toHaveCount(0)
  })

  test("takes a NAPTR record's service as text (RFC 3403)", async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)
    await page
      .locator('#zoneRecordsComponent tbody tr.zone-record-row td')
      .first()
      .click()

    await page.selectOption('#zrEditType', 'NAPTR')
    const service = page.locator('#zrEditservice')
    await expect(service).toHaveAttribute('type', 'text')
    await service.fill('E2U+sip')
    await expect(service).toHaveValue('E2U+sip')
    await expect(page.locator('#zrEditorder')).toHaveAttribute('type', 'number')
  })
})

test.describe('zone record modal saves', () => {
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

  test('create posts the record and refreshes the table', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    const posts = await capture(page, store, 'POST', /\/api\/zone_record$/)
    await page.goto('/')
    await openRecordsModal(page)

    await page.getByRole('button', { name: '+ Add record' }).click()
    await expect(page.locator('#zrEditModalLabel')).toHaveText('Create Resource Record')
    await expect(page.locator('#zrDeleteButton')).toBeHidden()
    await expect(page.locator('#zrEditType')).toHaveValue('A')
    await expect(page.locator('#zrEditaddress')).toHaveAttribute('placeholder', /\d+\./)

    await page.selectOption('#zrEditType', 'MX')
    await expect(page.locator('#zrEditTypeRFCs')).toContainText('7505')
    await expect(page.locator('#zrEditaddress')).toHaveCount(0)
    await page.locator('#zrEditOwner').fill('mail')
    await page.locator('#zrEditTtl').fill('300')
    await page.locator('#zrEditDescription').fill(' backup MX ')
    await page.locator('#zrEditpreference').fill('10')
    await page.locator('#zrEditexchange').fill('mx.example.net.')
    await page.locator('#zrSaveButton').click()

    await expect(page.locator('#zrEditModal')).toBeHidden()
    expect(posts.map((p) => p.body)).toEqual([
      {
        zid: 100,
        owner: 'mail.example.com.',
        type: 'MX',
        ttl: 300,
        description: 'backup MX',
        preference: 10,
        exchange: 'mx.example.net.',
      },
    ])
    await expect(page.locator('#zoneRecordsComponent')).toContainText('of 121 entries')
  })

  test('edit puts the record with its current values', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    const puts = await capture(page, store, 'PUT', /\/api\/zone_record\/300$/)
    await page.goto('/')
    await openRecordsModal(page)

    await openFirst(page)
    await expect(page.locator('#zrEditModalLabel')).toHaveText('Edit Resource Record')
    await expect(page.locator('#zrEditaddress')).toHaveValue('10.0.0.0')
    await page.locator('#zrEditaddress').fill('192.0.2.9')
    await page.locator('#zrSaveButton').click()

    await expect(page.locator('#zrEditModal')).toBeHidden()
    expect(puts).toHaveLength(1)
    expect(puts[0].body).toMatchObject({
      zid: 100,
      owner: 'h000.example.com.',
      type: 'A',
      ttl: 300,
      address: '192.0.2.9',
    })
    await expect(rows(page).first()).toContainText('192.0.2.9')
  })

  test('a valid edit keeps the field hint, so Save stays put on blur', async ({
    page,
  }) => {
    const store = makeStore()
    await setupApp(page, store)
    await page.goto('/')
    await openRecordsModal(page)

    await openFirst(page)
    const address = page.locator('#zrEditaddress')
    const save = page.locator('#zrSaveButton')
    await address.fill('192.0.2.9')
    await page.waitForFunction(() => globalThis.document.getAnimations().length === 0)
    const before = await save.boundingBox()
    await address.blur()

    await expect(address).toHaveClass(/is-valid/)
    await expect(page.locator('#zrEditAddressHelp')).toHaveText(/^e\.g\. /)
    expect(await save.boundingBox()).toEqual(before)
  })

  test('delete removes the record and closes the modal', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    const deletes = await capture(page, store, 'DELETE', /\/api\/zone_record\/300$/)
    await page.goto('/')
    await openRecordsModal(page)

    await openFirst(page)
    await page.locator('#zrDeleteButton').click()

    await expect(page.locator('#zrEditModal')).toBeHidden()
    expect(deletes.map((d) => new URL(d.url).pathname)).toEqual(['/api/zone_record/300'])
    await expect(rows(page).first()).toContainText('h001')
  })

  test("a refused save shows the API's message and stays open", async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    await capture(page, store, 'PUT', /\/api\/zone_record\/300$/, {
      error: 'Bad Request',
      message: 'address must be a valid IPv4 address',
    })
    const alerts = []
    page.on('dialog', (d) => {
      alerts.push(d.message())
      d.accept()
    })
    await page.goto('/')
    await openRecordsModal(page)

    await openFirst(page)
    await page.locator('#zrSaveButton').click()
    await expect.poll(() => alerts).toEqual(['address must be a valid IPv4 address'])
    await expect(page.locator('#zrEditModal')).toBeVisible()
    await expect(page.locator('#zrSaveButton')).toBeEnabled()
  })

  test('marks an rdata field valid or invalid as it is typed', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)
    await openFirst(page)

    const address = page.locator('#zrEditaddress')
    await address.fill('10.0.0')
    await address.press('End')
    await expect(address).toHaveClass(/is-invalid/)
    await expect(page.locator('#zrEditAddressHelp')).not.toBeEmpty()
    await address.fill('192.0.2.1')
    await address.press('End')
    await expect(address).toHaveClass(/is-valid/)
    await expect(page.locator('#zrEditAddressHelp')).toHaveText(/^e\.g\. /)
  })

  test('clearing the TTL says the zone TTL applies', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)
    await openFirst(page)

    const ttl = page.locator('#zrEditTtl')
    await ttl.click()
    await ttl.fill('5')
    await ttl.press('End')
    await ttl.press('Backspace')
    await expect(ttl).toHaveValue('')
    await expect(ttl).not.toHaveClass(/is-(in)?valid/)
    await expect(page.locator('#zrEditTtlHelp')).toHaveText(
      'Blank inherits the zone TTL.',
    )
  })

  test('reopening the editor attaches its field listeners once', async ({ page }) => {
    await page.addInitScript(() => {
      globalThis.listenerCount = {}
      const add = EventTarget.prototype.addEventListener
      EventTarget.prototype.addEventListener = function (type, ...rest) {
        if (this.id) {
          const key = `${this.id}:${type}`
          globalThis.listenerCount[key] = (globalThis.listenerCount[key] ?? 0) + 1
        }
        return add.call(this, type, ...rest)
      }
    })
    await setupApp(page, makeStore())
    await page.goto('/')
    await openRecordsModal(page)

    for (const i of [0, 1, 2]) {
      await rows(page).nth(i).locator('td').first().click()
      await expect(page.locator('#zrEditModal')).toBeVisible()
      await page.locator('#zrEditModal [data-bs-dismiss="modal"]').first().click()
      await expect(page.locator('#zrEditModal')).toBeHidden()
    }
    const counts = await page.evaluate(() => globalThis.listenerCount)
    for (const key of ['zrEditOwner:keyup', 'zrEditTtl:keyup', 'zrEditType:change']) {
      expect(counts[key], key).toBe(1)
    }

    await rows(page).nth(1).locator('td').first().click()
    await page.selectOption('#zrEditType', 'MX')
    await expect(page.locator('#zrEditexchange')).toBeVisible()
    await page.locator('#zrEditOwner').fill('h001')
    await page.locator('#zrEditOwner').press('End')
    await expect(page.locator('#zrEditOwner')).toHaveClass(/is-valid/)
  })

  test('a refused create or delete shows why, and a lost request says so', async ({
    page,
  }) => {
    const store = makeStore()
    await setupApp(page, store)
    await capture(page, store, 'POST', /\/api\/zone_record$/, {
      error: 'Conflict',
      message: 'that record exists',
    })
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

    await page.getByRole('button', { name: '+ Add record' }).click()
    await page.locator('#zrEditOwner').fill('www')
    await page.locator('#zrEditaddress').fill('192.0.2.1')
    await page.locator('#zrSaveButton').click()
    await expect.poll(() => alerts).toEqual(['that record exists'])
    await expect(page.locator('#zrEditModal')).toBeVisible()
    await page.locator('#zrEditModal [data-bs-dismiss="modal"]').first().click()
    await expect(page.locator('#zrEditModal')).toBeHidden()

    await openFirst(page)
    await page.locator('#zrDeleteButton').click()
    await expect.poll(() => alerts.at(-1)).toBe('not permitted')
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
