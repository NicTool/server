import { expect, test } from '@playwright/test'

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const CRUD = { create: true, write: true, delete: true }
const ALL = {
  self_write: true,
  group: { ...CRUD },
  user: { ...CRUD },
  zone: { ...CRUD, delegate: true },
  zonerecord: { ...CRUD, delegate: true },
  nameserver: { ...CRUD, usable: [] },
}
const NONE = {}

const ns = (id, name) => ({ id, gid: 1, name, address: '10.0.0.1', type: 'bind' })
const ZONE = { id: 100, gid: 1, zone: 'example.com', ttl: 3600 }

function makeStore(mine) {
  return {
    sent: [],
    groups: [
      { id: 1, name: 'Top', parent_gid: 0, permissions: { zone: { write: true } } },
      {
        id: 2,
        name: 'Child',
        parent_gid: 1,
        permissions: { zone: { write: true }, nameserver: { usable: ['1', '9'] } },
      },
    ],
    users: [
      { id: 1, username: 'me', permissions: mine, inherit_group_permissions: false },
      {
        id: 2,
        username: 'other',
        permissions: { zone: { write: true } },
        inherit_group_permissions: true,
      },
    ],
    nameservers: [ns(1, 'ns1.example.com.'), ns(2, 'ns2.example.com.')],
  }
}

async function setupApp(page, store) {
  await page
    .context()
    .addCookies([{ name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' }])
  await page.route('**/nt/config', (r) => json(r, {}))
  await page.route('**/nt/nameservers/status', (r) => json(r, { nameservers: [] }))
  await page.route(/\/api\//, (r) => {
    const request = r.request()
    const url = new URL(request.url())
    const [, , type, id] = url.pathname.split('/')
    const method = request.method()
    if (method !== 'GET') store.sent.push([method, type, id, request.postDataJSON()])
    if (type === 'session') {
      return json(r, { user: { id: 1, username: 'me' }, group: { id: 1, name: 'Top' } })
    }
    if (type === 'group') {
      const parent = Number(url.searchParams.get('parent_gid'))
      return json(r, {
        group: store.groups.filter((g) =>
          id ? g.id === Number(id) : g.parent_gid === parent,
        ),
      })
    }
    if (type === 'user') {
      return json(r, { user: store.users.filter((u) => !id || u.id === Number(id)) })
    }
    if (type === 'nameserver') return json(r, { nameserver: store.nameservers })
    if (type === 'zone') {
      const pagination = { total: 1, filtered: 1 }
      return json(r, { zone: [ZONE], meta: { pagination } })
    }
    return json(r, {})
  })
  await page.goto('/')
  await expect(page.locator('#zoneTable tr.zone-row')).toHaveCount(1)
}

const field = (page, pane, name) => page.locator(`${pane} [data-field="${name}"]`)

async function editOther(page) {
  await page.locator('#tab-users').click()
  await page
    .locator('tr.user-row', { hasText: 'other' })
    .locator('.user-edit-btn')
    .click()
  await expect(page.locator('#userEditPane')).toBeVisible()
}

async function editChild(page) {
  await page.locator('.nt-group-edit-btn').click()
  await expect(page.locator('#groupEditPane')).toBeVisible()
}

test.describe('actions', () => {
  test('are hidden from a user with no permissions', async ({ page }) => {
    await setupApp(page, makeStore(NONE))
    await expect(page.locator('#zoneTable button', { hasText: 'Create' })).toHaveCount(0)
    await expect(page.locator('.zone-edit-btn, .zone-delete-btn')).toHaveCount(0)
    await expect(page.locator('.nt-group-edit-btn')).toHaveCount(0)

    await page.locator('#tab-nameservers').click()
    await expect(page.locator('tr.ns-row')).toHaveCount(2)
    await expect(page.locator('.ns-edit-btn, .ns-delete-btn')).toHaveCount(0)

    await page.locator('#profileMenu .dropdown-toggle').click()
    await page.locator('#profileMenuItem').click()
    await expect(page.locator('#userEditPane')).toBeVisible()
    await expect(page.locator('#userEditUsername')).toBeDisabled()
    await expect(page.locator('#userEditSaveBtn')).toBeHidden()
  })

  test('are shown to a user who has them', async ({ page }) => {
    await setupApp(page, makeStore(ALL))
    await expect(page.locator('#zoneTable button', { hasText: 'Create' })).toBeVisible()
    await expect(page.locator('.zone-edit-btn')).toBeVisible()
    await expect(page.locator('.nt-group-edit-btn')).toHaveCount(1)
  })

  test("are shown when the user's permissions can't be read", async ({ page }) => {
    await setupApp(page, makeStore(NONE))
    await page.route(/\/api\/user\/1$/, (r) => json(r, { error: 'x' }, 500))
    await page.reload()
    await expect(page.locator('.zone-edit-btn')).toBeVisible()
  })
})

test.describe('user permissions', () => {
  test('start from the group and are sent in full the first time', async ({ page }) => {
    const store = makeStore(ALL)
    await setupApp(page, store)
    await editOther(page)
    await expect(page.locator('#userEditInherit')).toBeChecked()
    await expect(field(page, '#userEditPane', 'zone_write')).toBeChecked()
    await expect(field(page, '#userEditPane', 'zone_create')).toBeDisabled()

    await page.locator('#userEditInherit').uncheck()
    await field(page, '#userEditPane', 'zone_create').check()
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()

    const [[method, type, id, payload]] = store.sent
    expect([method, type, id]).toEqual(['PUT', 'user', '2'])
    expect(payload).toMatchObject({
      inherit_group_permissions: false,
      zone_create: true,
      zone_write: true,
      zone_delete: false,
    })
  })

  test('are left alone when nothing changed', async ({ page }) => {
    const store = makeStore(ALL)
    await setupApp(page, store)
    await editOther(page)
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
    expect(store.sent[0][3]).toEqual({ username: 'other' })
  })

  test("can't go beyond the editor's", async ({ page }) => {
    const store = makeStore({ user: { ...CRUD }, zone: { create: true } })
    store.users[1].inherit_group_permissions = false
    store.users[1].permissions = { zone: { delete: true } }
    await setupApp(page, store)
    await editOther(page)
    await expect(field(page, '#userEditPane', 'zone_create')).toBeEnabled()
    await expect(field(page, '#userEditPane', 'zone_delete')).toBeDisabled()

    await page.locator('#userEditInherit').check()
    await expect(page.locator('#userEditRefused')).toContainText(
      "permissions you don't have: edit zones, delete zones",
    )
    await expect(page.locator('#userEditSaveBtn')).toBeDisabled()
    await page.locator('#userEditPane .btn-secondary').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
  })

  test("can't be changed on yourself", async ({ page }) => {
    const store = makeStore(ALL)
    await setupApp(page, store)
    await page.locator('#profileMenu .dropdown-toggle').click()
    await page.locator('#profileMenuItem').click()
    await expect(page.locator('#userEditInherit')).toBeDisabled()
    await expect(field(page, '#userEditPane', 'zone_create')).toBeDisabled()
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
    expect(store.sent[0][3]).toEqual({ username: 'me' })
  })
})

test.describe('group pane', () => {
  test('sends only what changed', async ({ page }) => {
    const store = makeStore(ALL)
    await setupApp(page, store)
    await editChild(page)
    const boxes = page.locator('#groupEditNameservers input')
    await expect(page.locator('#groupEditNameservers label')).toHaveText([
      'ns1.example.com.',
      'ns2.example.com.',
      '#9 (not visible to you)',
    ])
    await expect(boxes.nth(0)).toBeChecked()
    await expect(boxes.nth(1)).not.toBeChecked()
    await expect(boxes.nth(2)).toBeChecked()

    await boxes.nth(1).check()
    await field(page, '#groupEditPane', 'zone_delete').check()
    await page.locator('#groupEditSaveBtn').click()
    await expect(page.locator('#groupEditPane')).toBeHidden()
    expect(store.sent).toEqual([
      ['PUT', 'group', '2', { zone_delete: true, usable_ns: [1, 2, 9] }],
    ])
  })

  test('shows why the API refused', async ({ page }) => {
    await setupApp(page, makeStore(ALL))
    await editChild(page)
    await page.route(/\/api\/group\/2$/, (r) =>
      json(r, { error: 'Conflict', message: 'that name is taken' }, 409),
    )
    await page.locator('#groupEditName').fill('Taken')
    await page.locator('#groupEditSaveBtn').click()
    await expect(page.locator('#groupEditErrors')).toHaveText('that name is taken')
    await expect(page.locator('#groupEditPane')).toBeVisible()
  })

  test('keeps the usable nameservers when the list fails to load', async ({ page }) => {
    const store = makeStore(ALL)
    store.nameservers = undefined
    await setupApp(page, store)
    await editChild(page)
    await expect(page.locator('#groupEditNameservers')).toHaveText(
      "Couldn't load the nameservers.",
    )
    await page.locator('#groupEditName').fill('Renamed')
    await page.locator('#groupEditSaveBtn').click()
    await expect(page.locator('#groupEditPane')).toBeHidden()
    expect(store.sent[0][3]).toEqual({ name: 'Renamed' })
  })
})
