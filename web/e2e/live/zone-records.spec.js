import { expect, test, unique } from './fixtures.js'

const rows = (page) => page.locator('#zoneRecordsComponent tbody tr.zone-record-row')
const openFirst = (page) => rows(page).first().locator('td').first().click()
const searchBox = (page) => page.locator('#zoneRecordsComponent input[type="search"]')

const alertsOf = (page) => {
  const alerts = []
  page.on('dialog', (d) => {
    alerts.push(d.message())
    d.accept()
  })
  return alerts
}

/** A zone with `n` A records h000..h(n-1), opened in the records modal. */
async function openZone(page, api, n = 0) {
  const zone = await api.zone()
  const records = []
  for (let i = 0; i < n; i++) {
    records.push(
      await api.record(zone, {
        owner: `h${String(i).padStart(3, '0')}.${zone.zone}.`,
        address: `10.0.${i >> 8}.${i & 255}`,
      }),
    )
  }
  await page.goto('/')
  await expect(page.locator('#zoneTable tbody tr.zone-row')).toHaveCount(1)
  await page.locator('#zoneTable tbody tr.zone-row td.zone-disclosure').click()
  await expect(page.locator('#zoneRecordsModal')).toBeVisible()
  return { zone, records }
}

const record = async (api, id, deleted = false) =>
  (await api.get(`zone_record/${id}?deleted=${deleted}`)).zone_record[0]

test.describe('zone records modal', () => {
  test('opens a paginated modal, a page at a time', async ({ page, api }) => {
    const errors = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await openZone(page, api, 120)

    await expect(rows(page)).toHaveCount(50)
    await expect(
      page.locator('#zoneRecordsComponent tbody tr.zone-record-soa'),
    ).toHaveCount(1)
    await expect(page.getByText('Page 1 of 3')).toBeVisible()
    await expect(rows(page).first()).toContainText('h000')

    await page.getByRole('button', { name: 'Next ›' }).click()
    await expect(page.getByText('Page 2 of 3')).toBeVisible()
    await expect(rows(page).first()).toContainText('h050')
    expect(errors).toEqual([])
  })

  test('searches server-side and narrows the result', async ({ page, api }) => {
    await openZone(page, api, 60)
    await searchBox(page).fill('h05')
    await expect(rows(page)).toHaveCount(10)
    await expect(
      page.locator('#zoneRecordsComponent tbody tr.zone-record-soa'),
    ).toHaveCount(0)
  })

  test('deletes a record in place, and undo restores it', async ({ page, api }) => {
    const { records } = await openZone(page, api, 3)
    page.on('dialog', (d) => d.accept())

    await expect(rows(page).first()).toContainText('h000')
    await rows(page).first().locator('.zr-delete-btn').click()
    await expect(rows(page).first()).toContainText('h001')
    expect(await record(api, records[0].id, true)).toMatchObject({ deleted: true })

    const undo = page.locator('#zoneRecordsComponent .nt-undo-btn')
    await undo.click()
    await expect(rows(page).first()).toContainText('h000')
    await expect(undo).toHaveCount(0)
    expect((await record(api, records[0].id))?.owner).toBe(records[0].owner)
  })

  test('Deleted toggle reveals soft-deleted rows and Restore brings them back', async ({
    page,
    api,
  }) => {
    const { records } = await openZone(page, api, 3)
    page.on('dialog', (d) => d.accept())

    await rows(page).first().locator('.zr-delete-btn').click()
    await expect(rows(page).first()).toContainText('h001')

    await page.locator('#zoneRecordsComponent .nt-show-deleted').check()
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText('h000')

    await page.locator('#zoneRecordsComponent .zr-restore-btn').click()
    await expect(rows(page)).toHaveCount(0)
    expect((await record(api, records[0].id))?.owner).toBe(records[0].owner)
    await page.locator('#zoneRecordsComponent .nt-show-deleted').uncheck()
    await expect(rows(page).first()).toContainText('h000')
  })

  test('shows a validation error as text, never as markup', async ({ page, api }) => {
    await openZone(page, api, 1)
    await openFirst(page)
    await expect(page.locator('#zrEditModal')).toBeVisible()

    const owner = page.locator('#zrEditOwner')
    await owner.fill('<img src=x id=injected>')
    await owner.press('End')
    await expect(page.locator('#zrEditOwnerHelp')).toContainText(
      '<img src=x id=injected>',
    )
    await expect(page.locator('#injected')).toHaveCount(0)
  })

  test("takes a NAPTR record's service as text (RFC 3403)", async ({ page, api }) => {
    await openZone(page, api, 1)
    await openFirst(page)

    await page.selectOption('#zrEditType', 'NAPTR')
    const service = page.locator('#zrEditservice')
    await expect(service).toHaveAttribute('type', 'text')
    await service.fill('E2U+sip')
    await expect(service).toHaveValue('E2U+sip')
    await expect(page.locator('#zrEditorder')).toHaveAttribute('type', 'number')
  })
})

test.describe('zone record editor', () => {
  test('create stores the record and refreshes the table', async ({ page, api }) => {
    const { zone } = await openZone(page, api, 2)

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
    await expect(page.locator('#zoneRecordsComponent')).toContainText('of 3 entries')
    const [mx] = (await api.get(`zone_record?zid=${zone.id}&search=mail`)).zone_record
    expect(mx).toMatchObject({
      zid: zone.id,
      owner: `mail.${zone.zone}.`,
      type: 'MX',
      ttl: 300,
      description: 'backup MX',
      preference: 10,
      exchange: 'mx.example.net.',
    })
  })

  test('edit stores the record with one Save', async ({ page, api }) => {
    const { records } = await openZone(page, api, 1)
    const puts = []
    page.on('request', (r) => r.method() === 'PUT' && puts.push(r.url()))

    await openFirst(page)
    await expect(page.locator('#zrEditModalLabel')).toHaveText('Edit Resource Record')
    const address = page.locator('#zrEditaddress')
    await expect(address).toHaveValue('10.0.0.0')
    await address.fill('192.0.2.9')
    await page.locator('#zrSaveButton').click()

    await expect(page.locator('#zrEditModal')).toBeHidden()
    expect(puts).toHaveLength(1)
    await expect(rows(page).first()).toContainText('192.0.2.9')
    expect(await record(api, records[0].id)).toMatchObject({
      owner: records[0].owner,
      type: 'A',
      ttl: 300,
      address: '192.0.2.9',
    })
  })

  test('a valid edit keeps the field hint, so Save stays put on blur', async ({
    page,
    api,
  }) => {
    await openZone(page, api, 1)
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

  test('delete removes the record and closes the editor', async ({ page, api }) => {
    const { records } = await openZone(page, api, 2)
    await openFirst(page)
    await page.locator('#zrDeleteButton').click()

    await expect(page.locator('#zrEditModal')).toBeHidden()
    await expect(rows(page).first()).toContainText('h001')
    expect(await record(api, records[0].id, true)).toMatchObject({ deleted: true })
  })

  test("a refused save shows the API's message and stays open", async ({ page, api }) => {
    const { zone, records } = await openZone(page, api, 1)
    await api.record(zone, {
      owner: `alias.${zone.zone}.`,
      type: 'CNAME',
      cname: 'elsewhere.example.',
    })
    const alerts = alertsOf(page)

    await openFirst(page)
    await page.locator('#zrEditOwner').fill('alias')
    await page.locator('#zrSaveButton').click()
    await expect.poll(() => alerts.length).toBe(1)
    expect(alerts[0]).toMatch(/is a CNAME, so it can't hold A records/)
    await expect(page.locator('#zrEditModal')).toBeVisible()
    await expect(page.locator('#zrSaveButton')).toBeEnabled()
    expect((await record(api, records[0].id)).owner).toBe(records[0].owner)
  })

  test("a refused create shows the API's message and stays open", async ({
    page,
    api,
  }) => {
    const { zone } = await openZone(page, api, 1)
    const alerts = alertsOf(page)

    await page.getByRole('button', { name: '+ Add record' }).click()
    await page.locator('#zrEditOwner').fill('h000')
    await page.locator('#zrEditaddress').fill('10.0.0.0')
    await page.locator('#zrSaveButton').click()
    await expect.poll(() => alerts.length).toBe(1)
    expect(alerts[0]).toMatch(/exists|already/)
    await expect(page.locator('#zrEditModal')).toBeVisible()
    expect((await api.get(`zone_record?zid=${zone.id}`)).zone_record).toHaveLength(1)
  })

  test('marks an rdata field valid or invalid as it is typed', async ({ page, api }) => {
    await openZone(page, api, 1)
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

  test('clearing the TTL says the zone TTL applies', async ({ page, api }) => {
    await openZone(page, api, 1)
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

  test('reopening the editor attaches its field listeners once', async ({
    page,
    api,
  }) => {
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
    await openZone(page, api, 3)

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
    await page.locator('#zrEditOwner').fill(unique('mx'))
    await page.locator('#zrEditOwner').press('End')
    await expect(page.locator('#zrEditOwner')).toHaveClass(/is-valid/)
  })
})
