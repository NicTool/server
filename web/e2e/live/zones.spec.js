import { expect, test, unique } from './fixtures.js'

const table = (page) => page.locator('#zoneTable')
const rows = (page) => page.locator('#zoneTable tbody tr.zone-row')
const names = (page) => page.locator('#zoneTable tbody tr.zone-row td.zone-name-toggle')
const search = (page) => page.locator('#zoneTable input[type="search"]')
const openFilters = (page) => page.locator('#zoneTable .nt-zone-filters-toggle').click()
const openCreate = (page) =>
  page.locator('#zoneTable button.btn-outline-secondary', { hasText: '+ Create' }).click()

const alertsOf = (page) => {
  const alerts = []
  page.on('dialog', (d) => {
    alerts.push(d.message())
    d.accept()
  })
  return alerts
}

async function open(page, count) {
  await page.goto('/')
  await expect(table(page)).toBeVisible()
  if (count !== undefined) await expect(rows(page)).toHaveCount(count)
}

async function zones(api, n, fields = () => ({})) {
  const tag = unique('t')
  const made = []
  for (let i = 0; i < n; i++) {
    made.push(
      await api.zone({
        zone: `z${String(i).padStart(3, '0')}.${tag}.example.com`,
        ...fields(i),
      }),
    )
  }
  return made
}

const stored = async (api, id, deleted = false) =>
  (await api.get(`zone/${id}?deleted=${deleted}`)).zone[0]

test.describe('zone table', () => {
  test('lists a page of zones with a pager, and pages on', async ({ page, api }) => {
    const made = await zones(api, 120)
    await open(page, 50)
    await expect(page.getByText('Page 1 of 3')).toBeVisible()
    await expect(page.getByText('Showing 1 to 50 of 120 entries')).toBeVisible()
    await expect(names(page).first()).toHaveText(made[0].zone)

    await page.getByRole('button', { name: 'Next ›' }).click()
    await expect(page.getByText('Page 2 of 3')).toBeVisible()
    await expect(names(page).first()).toHaveText(made[50].zone)
  })

  test('searches server-side, with a filtered-from-total summary', async ({
    page,
    api,
  }) => {
    await zones(api, 20)
    await open(page, 20)
    await search(page).fill('z01')
    await expect(page.getByText('Showing 1 to 10 of 10 entries')).toBeVisible()
    await expect(page.getByText('(filtered from 20 total entries)')).toBeVisible()

    await search(page).fill('nope')
    await expect(table(page)).toContainText('No zones match your search.')
  })

  test('clicking a zone opens its records modal', async ({ page, api }) => {
    await zones(api, 1)
    await open(page, 1)
    await names(page).first().click()
    await expect(page.locator('#zoneRecordsModal')).toBeVisible()
  })

  test('delete shows an undo toast, and undo restores the zone', async ({
    page,
    api,
  }) => {
    const [first] = await zones(api, 3)
    await open(page, 3)
    page.on('dialog', (d) => d.accept())

    await rows(page).first().locator('.zone-delete-btn').click()
    await expect(rows(page)).toHaveCount(2)
    expect(await stored(api, first.id, true)).toMatchObject({ deleted: true })

    await table(page).locator('.nt-undo-btn').click()
    await expect(rows(page)).toHaveCount(3)
    expect((await stored(api, first.id))?.zone).toBe(first.zone)
  })

  test('sorting by description asks the server, then reverses', async ({ page, api }) => {
    await zones(api, 3, (i) => ({ description: ['bravo', 'alpha', 'charlie'][i] }))
    await open(page, 3)
    const header = page.locator('#zoneTable th', { hasText: 'Description' })
    const descriptions = () =>
      rows(page).evaluateAll((trs) => trs.map((tr) => tr.innerText))

    await header.click()
    await expect(header).toHaveAttribute('aria-sort', 'ascending')
    await expect
      .poll(async () =>
        (await descriptions()).map((t) => t.match(/alpha|bravo|charlie/)[0]),
      )
      .toEqual(['alpha', 'bravo', 'charlie'])
    await header.click()
    await expect(header).toHaveAttribute('aria-sort', 'descending')
    await expect
      .poll(async () =>
        (await descriptions()).map((t) => t.match(/alpha|bravo|charlie/)[0]),
      )
      .toEqual(['charlie', 'bravo', 'alpha'])
  })
})

test.describe('zone modals', () => {
  test('create stores the zone, with defaults for the times left blank', async ({
    page,
    api,
    tenant,
  }) => {
    await open(page, 0)
    const name = `${unique('new')}.example.com`

    await openCreate(page)
    await page.locator('#zoneCreateZone').click()
    await page.keyboard.type(`${name}.`)
    await page.locator('#zoneCreateDescription').click()
    await expect(page.locator('#zoneCreateMailaddr')).toHaveValue(`hostmaster.${name}`)
    await page.keyboard.type('  launch  ')
    await page.locator('#zoneCreateTtl').fill('1h')
    await page.locator('#zoneCreateSaveButton').click()

    await expect(page.locator('#zoneCreateModal')).toBeHidden()
    await expect(rows(page)).toHaveCount(1)
    const [zone] = (await api.get(`zone?gid=${tenant.group.id}`)).zone
    expect(zone).toMatchObject({
      zone: name,
      gid: tenant.group.id,
      ttl: 3600,
      minimum: 2560,
      refresh: 16384,
      retry: 900,
      expire: 1048576,
      description: 'launch',
      mailaddr: `hostmaster.${name}`,
    })
    expect(String(zone.serial)).toMatch(/^\d{8}01$/)
  })

  test('create needs a zone name', async ({ page, api, tenant }) => {
    await open(page, 0)
    const alerts = alertsOf(page)
    await openCreate(page)
    await page.locator('#zoneCreateSaveButton').click()
    await expect.poll(() => alerts).toEqual(['Zone name is required.'])
    await expect(page.locator('#zoneCreateModal')).toBeVisible()
    expect((await api.get(`zone?gid=${tenant.group.id}`)).zone).toEqual([])
  })

  test("create shows the API's refusal of a taken name and stays open", async ({
    page,
    api,
  }) => {
    const [taken] = await zones(api, 1)
    await open(page, 1)
    const alerts = alertsOf(page)

    await openCreate(page)
    await page.locator('#zoneCreateZone').fill(taken.zone)
    await page.locator('#zoneCreateSaveButton').click()
    await expect.poll(() => alerts.length).toBe(1)
    expect(alerts[0]).toMatch(/already exists/)
    await expect(page.locator('#zoneCreateModal')).toBeVisible()
    await expect(page.locator('#zoneCreateSaveButton')).toBeEnabled()
  })

  test('edit stores the text fields and only the times given', async ({ page, api }) => {
    const [zone] = await zones(api, 1, () => ({ description: 'before', ttl: 3600 }))
    await open(page, 1)

    await rows(page).first().locator('.zone-edit-btn').click()
    await expect(page.locator('#zoneEditName')).toHaveValue(zone.zone)
    await expect(page.locator('#zoneEditTtlDisplay')).toHaveText('1h')
    await page.locator('#zoneEditDescription').fill('renamed')
    await page.locator('#zoneEditTtl').fill('2h')
    await expect(page.locator('#zoneEditTtlDisplay')).toHaveText('2h')
    await page.locator('#zoneEditSaveButton').click()

    await expect(page.locator('#zoneEditModal')).toBeHidden()
    await expect(rows(page).first()).toContainText('renamed')
    expect(await stored(api, zone.id)).toMatchObject({
      description: 'renamed',
      ttl: 7200,
      refresh: zone.refresh,
      retry: zone.retry,
      expire: zone.expire,
      minimum: zone.minimum,
    })
  })

  test('a time field shows what it parses to, becomes seconds on blur, and resets', async ({
    page,
  }) => {
    await open(page, 0)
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

test.describe('zone table filters', () => {
  test('the filters panel stays open across a reload', async ({ page }) => {
    await open(page, 0)
    const toggle = page.locator('#zoneTable .nt-zone-filters-toggle')
    await expect(page.locator('#zoneTable .nt-zone-filters')).toHaveCount(0)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')

    await page.reload()
    await expect(page.locator('#zoneTable .nt-zone-filters')).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  test('Subgroups lists subgroup zones, and is remembered', async ({ page, api }) => {
    const [own] = await zones(api, 1)
    const sub = await api.group()
    const theirs = await api.zone({ gid: sub.id })
    await open(page, 1)

    await openFilters(page)
    await page.locator('#zoneTable .nt-subgroups').check()
    await expect(rows(page)).toHaveCount(2)
    await expect(table(page)).toContainText(theirs.zone)

    await page.reload()
    await expect(rows(page)).toHaveCount(2)
    await expect(page.locator('#zoneTable .nt-subgroups')).toBeChecked()
    await expect(table(page)).toContainText(own.zone)
  })

  test('Deleted lists deleted zones, and Restore brings one back', async ({
    page,
    api,
  }) => {
    const [, gone] = await zones(api, 3)
    expect((await api.ctx.delete(`/api/zone/${gone.id}`)).ok()).toBe(true)
    await open(page, 2)

    await openFilters(page)
    await page.locator('#zoneTable .nt-show-deleted').check()
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText(gone.zone)
    await expect(rows(page).first().locator('.zone-edit-btn')).toHaveCount(0)

    await rows(page).first().locator('.zone-restore-btn').click()
    await expect(table(page)).toContainText(`Restored zone ${gone.zone}`)
    await expect(table(page)).toContainText('No zones.')
    expect((await stored(api, gone.id))?.zone).toBe(gone.zone)

    await page.locator('#zoneTable .nt-show-deleted').uncheck()
    await expect(rows(page)).toHaveCount(3)
  })

  test('In zones searches records across zones and opens the zone of a hit', async ({
    page,
    api,
  }) => {
    const [a, b] = await zones(api, 2)
    const tag = unique('spf')
    await api.record(a, { owner: `${tag}.${a.zone}.`, type: 'TXT', data: 'v=spf1 -all' })
    await api.record(b, { owner: `${tag}.${b.zone}.`, type: 'TXT', data: 'v=spf1 -all' })
    await api.record(b, { owner: `www.${b.zone}.`, type: 'A', address: '192.0.2.80' })
    await open(page, 2)

    await openFilters(page)
    await page.locator('#zoneTable .nt-in-zones').check()
    await expect(search(page)).toHaveAttribute(
      'placeholder',
      'Search records in all zones…',
    )
    await search(page).fill(tag)

    const hits = page.locator('#zoneTable tr.zone-record-hit')
    await expect(hits).toHaveCount(2)
    await expect(hits.filter({ hasText: a.zone }).first()).toContainText('TXT')
    await hits.filter({ hasText: b.zone }).first().locator('td').first().click()
    await expect(page.locator('#zoneRecordsModal')).toBeVisible()
    await expect(page.locator('#zoneRecordsModal')).toContainText(`www.${b.zone}`)
  })

  test('In zones with no hits says so', async ({ page, api }) => {
    await zones(api, 1)
    await open(page, 1)
    await openFilters(page)
    await page.locator('#zoneTable .nt-in-zones').check()
    await search(page).fill(unique('nothing'))
    await expect(table(page)).toContainText('No records match your search.')
  })
})
