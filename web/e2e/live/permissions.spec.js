import { actAs, expect, login, test, unique, USER_PASSWORD } from './fixtures.js'

const ALL = Object.fromEntries(
  ['group', 'user', 'zone', 'zonerecord', 'nameserver']
    .flatMap((t) => ['create', 'write', 'delete'].map((a) => `${t}_${a}`))
    .concat(['zone_delegate', 'zonerecord_delegate', 'self_write'])
    .map((f) => [f, true]),
)
const NONE = Object.fromEntries(Object.keys(ALL).map((f) => [f, false]))

/**
 * A group under the tenant that grants only zone writes, holding a zone, two
 * nameservers, a subgroup and another user, and the page signed in there as a
 * user who holds `mine` instead of the group's permissions.
 */
async function setup(page, root, tenant, mine) {
  const top = await root.group({
    name: unique('Top'),
    parent_gid: tenant.group.id,
    zone_write: true,
  })
  const inTop = (fields) => ({ gid: top.id, ...fields })
  const nameservers = [await root.nameserver(inTop()), await root.nameserver(inTop())]
  const hidden = await root.nameserver()
  const child = await root.group({
    name: unique('Child'),
    parent_gid: top.id,
    zone_write: true,
    usable_ns: [nameservers[0].id, hidden.id],
  })
  await root.zone(inTop())
  const me = await root.user(inTop({ inherit_group_permissions: false, ...mine }))
  const other = await root.user(inTop({ inherit_group_permissions: true }))
  await actAs(page, await login(me.username, top.name, USER_PASSWORD))
  await page.goto('/')
  await expect(page.locator('#zoneTable tr.zone-row')).toHaveCount(1)
  return { top, nameservers, hidden, child, me, other }
}

const field = (page, pane, name) => page.locator(`${pane} [data-field="${name}"]`)

/** The body of the next `method` request to `/api/<path>`, as the page sent it. */
const nextBody = (page, method, path) =>
  page
    .waitForRequest(
      (r) => r.method() === method && new URL(r.url()).pathname === `/api/${path}`,
    )
    .then((r) => r.postDataJSON())

const permissionsIn = (body) =>
  Object.keys(body).filter((k) => k in ALL || k === 'inherit_group_permissions')

async function editUser(page, user) {
  await page.locator('#tab-users').click()
  await page
    .locator(`tr.user-row[data-user-id="${user.id}"]`)
    .locator('.user-edit-btn')
    .click()
  await expect(page.locator('#userEditPane')).toBeVisible()
}

async function editChild(page) {
  await page.locator('.nt-group-edit-btn').click()
  await expect(page.locator('#groupEditPane')).toBeVisible()
}

const openProfile = async (page) => {
  await page.locator('#profileMenu .dropdown-toggle').click()
  await page.locator('#profileMenuItem').click()
}

test.describe('actions', () => {
  test('are hidden from a user with no permissions', async ({ page, root, tenant }) => {
    await setup(page, root, tenant, NONE)
    await expect(page.locator('#zoneTable button', { hasText: 'Create' })).toHaveCount(0)
    await expect(page.locator('.zone-edit-btn, .zone-delete-btn')).toHaveCount(0)
    await expect(page.locator('.nt-group-edit-btn')).toHaveCount(0)

    await page.locator('#tab-nameservers').click()
    await expect(page.locator('tr.ns-row')).toHaveCount(2)
    await expect(page.locator('.ns-edit-btn, .ns-delete-btn')).toHaveCount(0)

    await openProfile(page)
    await expect(page.locator('#userEditPane')).toBeVisible()
    await expect(page.locator('#userEditUsername')).toBeDisabled()
    await expect(page.locator('#userEditSaveBtn')).toBeHidden()
  })

  test('are shown to a user who has them', async ({ page, root, tenant }) => {
    await setup(page, root, tenant, ALL)
    await expect(page.locator('#zoneTable button', { hasText: 'Create' })).toBeVisible()
    await expect(page.locator('.zone-edit-btn')).toBeVisible()
    await expect(page.locator('.nt-group-edit-btn')).toHaveCount(1)
  })

  test("are shown when the user's permissions can't be read", async ({
    page,
    root,
    tenant,
  }) => {
    const { me } = await setup(page, root, tenant, NONE)
    await page.route(new RegExp(`/api/user/${me.id}$`), (r) =>
      r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }),
    )
    await page.reload()
    await expect(page.locator('.zone-edit-btn')).toBeVisible()
  })
})

test.describe('user permissions', () => {
  test('start from the group and are stored in full the first time', async ({
    page,
    root,
    tenant,
  }) => {
    const { other } = await setup(page, root, tenant, ALL)
    await editUser(page, other)
    await expect(page.locator('#userEditInherit')).toBeChecked()
    await expect(field(page, '#userEditPane', 'zone_write')).toBeChecked()
    await expect(field(page, '#userEditPane', 'zone_create')).toBeDisabled()

    await page.locator('#userEditInherit').uncheck()
    await field(page, '#userEditPane', 'zone_create').check()
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()

    const [stored] = (await root.get(`user/${other.id}`)).user
    expect(stored.inherit_group_permissions).toBe(false)
    expect(stored.permissions.zone).toMatchObject({
      create: true,
      write: true,
      delete: false,
    })
  })

  test('are left alone when nothing changed', async ({ page, root, tenant }) => {
    const { other } = await setup(page, root, tenant, ALL)
    await editUser(page, other)
    const sent = nextBody(page, 'PUT', `user/${other.id}`)
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
    expect(permissionsIn(await sent)).toEqual([])
  })

  test("can't go beyond the editor's", async ({ page, root, tenant }) => {
    const mine = {
      ...NONE,
      user_create: true,
      user_write: true,
      user_delete: true,
      zone_create: true,
    }
    const { top } = await setup(page, root, tenant, mine)
    const other = await root.user({
      gid: top.id,
      inherit_group_permissions: false,
      zone_delete: true,
    })
    await page.reload()
    await editUser(page, other)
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

  test("can't be changed on yourself", async ({ page, root, tenant }) => {
    const { me } = await setup(page, root, tenant, ALL)
    await openProfile(page)
    await expect(page.locator('#userEditInherit')).toBeDisabled()
    await expect(field(page, '#userEditPane', 'zone_create')).toBeDisabled()
    const sent = nextBody(page, 'PUT', `user/${me.id}`)
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
    expect(permissionsIn(await sent)).toEqual([])
  })
})

test.describe('group pane', () => {
  test('sends only what changed', async ({ page, root, tenant }) => {
    const { nameservers, hidden, child } = await setup(page, root, tenant, ALL)
    await editChild(page)
    const boxes = page.locator('#groupEditNameservers input')
    await expect(page.locator('#groupEditNameservers label')).toHaveText([
      ...nameservers.map((n) => n.name).sort(),
      `#${hidden.id} (not visible to you)`,
    ])
    await expect(boxes.nth(0)).toBeChecked()
    await expect(boxes.nth(1)).not.toBeChecked()
    await expect(boxes.nth(2)).toBeChecked()

    await boxes.nth(1).check()
    await field(page, '#groupEditPane', 'zone_delete').check()
    const sent = nextBody(page, 'PUT', `group/${child.id}`)
    await page.locator('#groupEditSaveBtn').click()
    await expect(page.locator('#groupEditPane')).toBeHidden()

    const usable = [...nameservers.map((n) => n.id), hidden.id].sort((a, b) => a - b)
    expect(await sent).toEqual({ zone_delete: true, usable_ns: usable })
    const [stored] = (await root.get(`group/${child.id}`)).group
    expect(stored.permissions.zone.delete).toBe(true)
    expect(
      stored.permissions.nameserver.usable.map(Number).sort((a, b) => a - b),
    ).toEqual(usable)
  })

  test('shows why the API refused', async ({ page, root, tenant }) => {
    const { top } = await setup(page, root, tenant, ALL)
    const taken = unique('Taken')
    await root.group({ name: taken, parent_gid: top.id })
    await page.reload()
    await page
      .locator('#groupNav .nt-group-row', { hasNotText: taken })
      .locator('.nt-group-edit-btn')
      .click()
    await page.locator('#groupEditName').fill(taken)
    await page.locator('#groupEditSaveBtn').click()
    await expect(page.locator('#groupEditErrors')).toContainText('already exists')
    await expect(page.locator('#groupEditPane')).toBeVisible()
  })

  test('keeps the usable nameservers when the list fails to load', async ({
    page,
    root,
    tenant,
  }) => {
    const { nameservers, hidden, child } = await setup(page, root, tenant, ALL)
    await page.route(/\/api\/nameserver$/, (r) => r.abort('connectionrefused'))
    await editChild(page)
    await expect(page.locator('#groupEditNameservers')).toHaveText(
      "Couldn't load the nameservers.",
    )
    const renamed = unique('Renamed')
    await page.locator('#groupEditName').fill(renamed)
    await page.locator('#groupEditSaveBtn').click()
    await expect(page.locator('#groupEditPane')).toBeHidden()

    const [stored] = (await root.get(`group/${child.id}`)).group
    expect(stored.name).toBe(renamed)
    expect(
      stored.permissions.nameserver.usable.map(Number).sort((a, b) => a - b),
    ).toEqual([nameservers[0].id, hidden.id].sort((a, b) => a - b))
  })
})
