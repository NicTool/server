import { expect, test, unique } from './fixtures.js'

const rows = (page) => page.locator('#nsTable tbody tr.ns-row')

async function openTab(page, count) {
  await page.goto('/')
  await page.locator('#tab-nameservers').click()
  await expect(page.locator('#nsTable')).toBeVisible()
  if (count !== undefined) await expect(rows(page)).toHaveCount(count)
}

const openCreate = async (page) => {
  await page.locator('#nsTable').getByRole('button', { name: '+ Create' }).click()
  await expect(page.locator('#nsEditPane')).toBeVisible()
}

/** Fill the always-required fields so a test can focus on one thing. */
async function fillBasics(page, name = `${unique('ns')}.example.com.`) {
  await page.fill('#nsEditName', name)
  await page.fill('#nsEditAddress', '192.0.2.1')
  return name
}

/** The nameserver the form saved, as the API stored it. */
async function savedAs(api, tenant, name) {
  await expect
    .poll(async () =>
      (await api.get(`nameserver?gid=${tenant.group.id}`)).nameserver.some(
        (n) => n.name === name,
      ),
    )
    .toBe(true)
  const { id } = (await api.get(`nameserver?gid=${tenant.group.id}`)).nameserver.find(
    (n) => n.name === name,
  )
  return (await api.get(`nameserver/${id}`)).nameserver[0]
}

test.describe('nameserver table', () => {
  test('lists nameservers and filters via search', async ({ page, api }) => {
    const made = []
    for (let i = 0; i < 3; i++) made.push(await api.nameserver())
    await openTab(page, 3)

    await page.locator('#nsTable input[type="search"]').fill(made[1].name.slice(0, -1))
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText(made[1].name)
  })

  test('delete shows an undo toast, and undo restores it', async ({
    page,
    api,
    tenant,
  }) => {
    for (let i = 0; i < 3; i++) await api.nameserver()
    page.on('dialog', (d) => d.accept())
    await openTab(page, 3)

    await rows(page).first().locator('.ns-delete-btn').click()
    await expect(rows(page)).toHaveCount(2)
    expect((await api.get(`nameserver?gid=${tenant.group.id}`)).nameserver).toHaveLength(
      2,
    )

    const undo = page.locator('#nsTable .nt-undo-btn')
    await undo.click()
    await expect(rows(page)).toHaveCount(3)
    await expect(undo).toHaveCount(0)
    expect((await api.get(`nameserver?gid=${tenant.group.id}`)).nameserver).toHaveLength(
      3,
    )
  })

  test('Deleted toggle reveals deleted rows with Restore', async ({ page, api }) => {
    const [gone] = [
      await api.nameserver(),
      await api.nameserver(),
      await api.nameserver(),
    ]
    expect((await api.ctx.delete(`/api/nameserver/${gone.id}`)).ok()).toBe(true)
    await openTab(page, 2)

    await page.locator('#nsTable .nt-show-deleted').check()
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText(gone.name)
    await expect(
      page.locator('#nsTable .zr-restore-btn, #nsTable .ns-restore-btn'),
    ).toBeVisible()
  })

  test("a nameserver still serving a zone isn't deleted", async ({
    page,
    api,
    tenant,
  }) => {
    const ns = await api.nameserver()
    await api.zone({ nameservers: [ns.id] })
    page.on('dialog', (d) => d.accept())
    await openTab(page, 1)

    await rows(page).first().locator('.ns-delete-btn').click()
    await expect(page.locator('#nsTable')).toContainText('Delete failed')
    await expect(rows(page)).toHaveCount(1)
    expect((await api.get(`nameserver?gid=${tenant.group.id}`)).nameserver).toHaveLength(
      1,
    )
  })

  test('edit button opens the edit pane with the stored values', async ({
    page,
    api,
  }) => {
    const ns = await api.nameserver()
    await openTab(page, 1)
    await rows(page).first().locator('.ns-edit-btn').click()
    await expect(page.locator('#nsEditPane')).toBeVisible()
    await expect(page.locator('#nsEditName')).toHaveValue(ns.name)
  })
})

test.describe('nameserver form', () => {
  test('offers every type, and only publishers that type can read', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)

    expect(await page.locator('#nsEditType option').allTextContents()).toHaveLength(8)
    const publishers = () =>
      page
        .locator('#nsEditPublisher option')
        .evaluateAll((els) => els.map((e) => e.value))

    await page.selectOption('#nsEditType', 'maradns')
    expect(await publishers()).toContain('maradns')
    expect(await publishers()).not.toContain('rfc1035')

    await page.selectOption('#nsEditType', 'coredns')
    expect(await publishers()).toEqual(['rfc1035', 'coredns-redis', 'none'])
  })

  test('switching type replaces a publisher the new type cannot use', async ({
    page,
  }) => {
    await openTab(page, 0)
    await openCreate(page)

    await page.selectOption('#nsEditType', 'coredns')
    await page.selectOption('#nsEditPublisher', 'coredns-redis')
    await expect(page.locator('#nsEditPublisher')).toHaveValue('coredns-redis')
    await page.selectOption('#nsEditType', 'bind')
    await expect(page.locator('#nsEditPublisher')).toHaveValue('rfc1035')
  })

  test('shows only the fields the chosen publisher needs', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)

    await expect(page.locator('[data-field="path"]')).toBeVisible()
    await expect(page.locator('[data-field="address"]')).toBeHidden()
    await expect(page.locator('[data-field="dsn"]')).toBeHidden()

    await page.selectOption('#nsEditType', 'coredns')
    await page.selectOption('#nsEditPublisher', 'coredns-redis')
    await expect(page.locator('[data-field="address"]')).toBeVisible()
    await expect(page.locator('[data-field="path"]')).toBeHidden()

    await page.selectOption('#nsEditType', 'powerdns')
    await page.selectOption('#nsEditPublisher', 'powerdns-db')
    await expect(page.locator('[data-field="dsn"]')).toBeVisible()
    await expect(page.locator('[data-field="domainType"]')).toBeVisible()
  })

  test('native asks for listen sockets and nothing else', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)
    await page.selectOption('#nsEditType', 'native')

    await expect(page.locator('#nsEditListenSection')).toBeVisible()
    await expect(page.locator('#nsEditListenBody tr')).toHaveCount(1)
    await expect(page.locator('#nsEditPublisher')).toHaveValue('memory')
    await expect(page.locator('[data-field="path"]')).toBeHidden()

    await page.locator('#nsEditAddListen').click()
    await expect(page.locator('#nsEditListenBody tr')).toHaveCount(2)
    await page.locator('#nsEditListenBody tr').first().getByRole('button').click()
    await expect(page.locator('#nsEditListenBody tr')).toHaveCount(1)
  })

  test('blocks saving until the required fields are there', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)

    await expect(page.locator('#nsEditSaveBtn')).toBeDisabled()
    await expect(page.locator('#nsEditErrors')).toContainText('Name is required')
    await page.fill('#nsEditName', 'ns1.example.com')
    await expect(page.locator('#nsEditErrors')).toContainText('ending in a dot')

    await fillBasics(page)
    await page.fill('#nsPubPath', '/etc/bind/zones')
    await expect(page.locator('#nsEditSaveBtn')).toBeEnabled()
    await expect(page.locator('#nsEditErrors')).toBeHidden()
  })

  test('requires a remote for rsync and a target for AXFR', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)
    await fillBasics(page)
    await page.fill('#nsPubPath', '/etc/bind/zones')

    await page.selectOption('#nsEditTransport', 'rsync')
    await expect(page.locator('#nsEditErrors')).toContainText('rsync needs a remote')
    await page.fill('#nsTrRemote', 'bind@ns1:/etc/bind/zones')
    await expect(page.locator('#nsEditSaveBtn')).toBeEnabled()

    await page.selectOption('#nsEditTransport', 'axfr')
    await expect(page.locator('#nsEditErrors')).toContainText('notify target')
    await page.fill('#nsTrNotify', '192.0.2.53')
    await expect(page.locator('#nsEditSaveBtn')).toBeEnabled()
  })

  test('signs bind zone files here, and stores the policy', async ({
    page,
    api,
    tenant,
  }) => {
    await openTab(page, 0)
    await openCreate(page)
    const name = await fillBasics(page)
    await page.fill('#nsPubPath', '/etc/bind/zones')

    await expect(page.locator('#nsEditDnssec')).toBeEnabled()
    await page.locator('#nsEditDnssec').check()
    await expect(page.locator('#nsEditDnssecHelp')).toContainText('dnssec-signzone')
    await expect(page.locator('#nsDsAlgorithm')).toBeVisible()
    await expect(page.locator('[data-dnssec="keyset"]')).toBeVisible()

    await page.fill('#nsDsKeyset', '/var/lib/nictool/dnssec')
    await page.selectOption('#nsDsAlgorithm', 'ED25519')
    await page.locator('#nsDsNsec3').check()
    await page.locator('#nsEditSaveBtn').click()

    expect((await savedAs(api, tenant, name)).dnssec).toEqual({
      enabled: true,
      nsec3: true,
      algorithm: 'ED25519',
      keyset: '/var/lib/nictool/dnssec',
    })
  })

  test('leaves knot to sign for itself, with no key directory to fill in', async ({
    page,
  }) => {
    await openTab(page, 0)
    await openCreate(page)
    await fillBasics(page)
    await page.selectOption('#nsEditType', 'knot')
    await page.fill('#nsPubPath', '/etc/knot/zones')

    await page.locator('#nsEditDnssec').check()
    await expect(page.locator('#nsEditDnssecHelp')).toContainText('signs its own zones')
    await expect(page.locator('[data-dnssec="keyset"]')).toBeHidden()
    await expect(page.locator('#nsEditSaveBtn')).toBeEnabled()
  })

  test('cannot enable DNSSEC on a type that has none', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)
    await fillBasics(page)

    for (const type of ['djbdns', 'maradns']) {
      await page.selectOption('#nsEditType', type)
      await expect(page.locator('#nsEditDnssec')).toBeDisabled()
      await expect(page.locator('#nsEditDnssecHelp')).toContainText('Not available')
    }
  })

  test('cannot sign a publisher that writes no zone files', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)
    await fillBasics(page)

    await page.selectOption('#nsEditType', 'coredns')
    await page.fill('#nsPubPath', '/etc/coredns/zones')
    await page.locator('#nsEditDnssec').check()
    await expect(page.locator('#nsEditDnssec')).toBeChecked()

    await page.selectOption('#nsEditPublisher', 'coredns-redis')
    await expect(page.locator('#nsEditDnssec')).toBeDisabled()
    await expect(page.locator('#nsEditDnssecHelp')).toContainText('only zone files')
  })

  test('warns that PowerDNS at NATIVE has no transfer to trigger', async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)
    await fillBasics(page)

    await page.selectOption('#nsEditType', 'powerdns')
    await page.selectOption('#nsEditPublisher', 'powerdns-db')
    await page.fill('#nsPubDsn', 'mysql://u:p@127.0.0.1/pdns')
    await page.selectOption('#nsEditTransport', 'axfr')
    await page.fill('#nsTrNotify', '192.0.2.53')

    await expect(page.locator('#nsEditWarnings')).toContainText(
      'NATIVE does not replicate',
    )
    await page.selectOption('#nsPubDomainType', 'MASTER')
    await expect(page.locator('#nsEditWarnings')).toBeHidden()
  })

  test('a pull nameserver publishes nothing and sends nothing', async ({
    page,
    api,
    tenant,
  }) => {
    await openTab(page, 0)
    await openCreate(page)
    const name = await fillBasics(page)

    await page.selectOption('#nsEditPublisher', 'none')
    await expect(page.locator('#nsEditTransport')).toHaveValue('pull')
    await expect(page.locator('[data-field="path"]')).toBeHidden()
    await expect(page.locator('[data-field="pullSource"]')).toBeVisible()

    await page.fill('#nsTrPullSource', 'fetchzone from cron')
    await page.locator('#nsEditSaveBtn').click()

    const saved = await savedAs(api, tenant, name)
    expect(saved.publisher).toEqual({ type: 'none' })
    expect(saved.transport).toMatchObject({ type: 'pull', source: 'fetchzone from cron' })
  })

  test('saves the full runtime config, which lists, and closes the pane', async ({
    page,
    api,
    tenant,
  }) => {
    await openTab(page, 0)
    await openCreate(page)
    const name = await fillBasics(page)

    await page.selectOption('#nsEditType', 'bind')
    await page.fill('#nsPubPath', '/etc/bind/zones')
    await page.selectOption('#nsEditTransport', 'axfr')
    await page.fill('#nsTrNotify', '192.0.2.53, 192.0.2.54:5353')
    await page.fill('#nsTrInterval', '600')
    await page.locator('#nsEditSaveBtn').click()

    await expect(page.locator('#nsEditPane')).toBeHidden()
    await expect(page.locator('#nsTable')).toContainText(name)
    const saved = await savedAs(api, tenant, name)
    expect(saved).toMatchObject({ type: 'bind', gid: tenant.group.id })
    expect(saved.publisher).toEqual({ type: 'rfc1035', path: '/etc/bind/zones' })
    expect(saved.transport).toMatchObject({
      type: 'axfr',
      notify: ['192.0.2.53', '192.0.2.54:5353'],
      interval: 600,
    })
  })

  test('reopens a stored record with its settings intact', async ({ page, api }) => {
    const ns = await api.nameserver({
      type: 'coredns',
      publisher: { type: 'coredns-redis', address: 'redis.internal:6379' },
      transport: { type: 'rsync', remote: 'x@y:/z', interval: 120 },
    })
    await openTab(page, 1)
    await page.locator('#nsTable').locator('.ns-edit-btn').first().click()

    await expect(page.locator('#nsEditPane')).toBeVisible()
    await expect(page.locator('#nsEditName')).toHaveValue(ns.name)
    await expect(page.locator('#nsEditType')).toHaveValue('coredns')
    await expect(page.locator('#nsEditPublisher')).toHaveValue('coredns-redis')
    await expect(page.locator('#nsPubAddress')).toHaveValue('redis.internal:6379')
    await expect(page.locator('#nsEditTransport')).toHaveValue('rsync')
    await expect(page.locator('#nsTrInterval')).toHaveValue('120')
  })

  test("a refused save shows the API's message in the pane", async ({ page }) => {
    await openTab(page, 0)
    await openCreate(page)
    await fillBasics(page)
    await page.selectOption('#nsEditType', 'bind')
    await page.fill('#nsPubPath', '/etc/bind/zones')
    await page.fill('#nsEditDescription', 'x'.repeat(300))

    await page.locator('#nsEditSaveBtn').click()
    await expect(page.locator('#nsEditErrors')).toBeVisible()
    await expect(page.locator('#nsEditErrors')).toContainText('"description"')
    await expect(page.locator('#nsEditPane')).toBeVisible()
    await expect(page.locator('#nsEditSaveBtn')).toBeEnabled()
  })
})
