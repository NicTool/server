import { actAs, expect, login, test, unique, USER_PASSWORD } from './fixtures.js'

const link = (page, group) =>
  page.locator('#groupNav .nt-group-link').filter({ hasText: group.name })
const row = (page, group) =>
  page.locator('#groupNav .nt-group-row', { hasText: group.name })

/** Two children under the tenant, the second with a child of its own. */
async function family(api) {
  const a = await api.group({ name: unique('Child A') })
  const b = await api.group({ name: unique('Child B') })
  const grandchild = await api.group({ name: unique('Grandchild'), parent_gid: b.id })
  return { a, b, grandchild }
}

const children = async (api, gid) =>
  (await api.get(`group?parent_gid=${gid}`)).group.map((g) => g.name)

test.describe('group sidebar', () => {
  test('shows the current group and auto-expands its children', async ({
    page,
    api,
    tenant,
  }) => {
    const { a, b } = await family(api)
    await page.goto('/')
    await expect(link(page, tenant.group)).toBeVisible()
    await expect(link(page, a)).toBeVisible()
    await expect(link(page, b)).toBeVisible()
    await expect(page.locator('#groupNav .nt-group-row.active')).toContainText(
      tenant.group.name,
    )
  })

  test('expands a branch, and one click switches to a group', async ({ page, api }) => {
    const { a, b, grandchild } = await family(api)
    const zone = await api.zone({ gid: a.id })
    await page.goto('/')

    await row(page, b).locator('.nt-group-caret').click()
    await expect(link(page, grandchild)).toBeVisible()

    await link(page, a).click()
    await expect(page.locator('#groupNav .nt-group-row.active')).toContainText(a.name)
    await expect(page.locator('#zoneTable tbody tr.zone-row')).toHaveCount(1)
    await expect(page.locator('#zoneTable')).toContainText(zone.zone)
  })

  test('collapses to just the selected group name', async ({ page, api, tenant }) => {
    await family(api)
    await page.goto('/')
    await expect(page.locator('#groupNav .nt-group-tree')).toBeVisible()

    await page.locator('#groupNav .nt-group-toggle').click()
    await expect(page.locator('#groupNav .nt-group-tree')).toHaveCount(0)
    await expect(page.locator('#groupNav')).toContainText(tenant.group.name)
  })
})

test.describe('group administration', () => {
  test('creates a subgroup of the selected group', async ({ page, api, tenant }) => {
    await page.goto('/')
    await page.locator('#groupNav .nt-group-create-btn').click()
    const pane = page.locator('#groupEditPane')
    await expect(pane.locator('.modal-title')).toHaveText(
      `New subgroup of ${tenant.group.name}`,
    )
    await expect(pane.locator('#groupEditDeleteBtn')).toBeHidden()

    const name = unique('Child C')
    await pane.locator('#groupEditName').fill(name)
    await pane.locator('#groupEditSaveBtn').click()
    await expect(pane).toBeHidden()
    await expect(link(page, { name })).toBeVisible()

    const [made] = (await api.get(`group?parent_gid=${tenant.group.id}`)).group
    expect(made.name).toBe(name)
    // The grid starts with every permission the parent can grant.
    expect(made.permissions.zone).toMatchObject({ create: true, write: true })
  })

  test('deletes a group', async ({ page, api, tenant }) => {
    const { a, b } = await family(api)
    await page.goto('/')
    await row(page, a).locator('.nt-group-edit-btn').click()
    const pane = page.locator('#groupEditPane')
    await expect(pane.locator('.modal-title')).toHaveText('Edit Group')

    page.once('dialog', (d) => d.accept())
    await pane.locator('#groupEditDeleteBtn').click()
    await expect(pane).toBeHidden()
    await expect(link(page, a)).toHaveCount(0)
    expect(await children(api, tenant.group.id)).toEqual([b.name])
  })

  test('offers neither without the permissions', async ({ page, root, tenant }) => {
    const limited = await root.group({
      name: unique('limited'),
      parent_gid: tenant.group.id,
      group_write: true,
    })
    const child = await root.group({ name: unique('Child A'), parent_gid: limited.id })
    const user = await root.user({ gid: limited.id })
    await actAs(page, await login(user.username, limited.name, USER_PASSWORD))
    await page.goto('/')

    await expect(link(page, child)).toBeVisible()
    await expect(page.locator('#groupNav .nt-group-create-btn')).toHaveCount(0)
    await row(page, child).locator('.nt-group-edit-btn').click()
    await expect(page.locator('#groupEditPane .modal-title')).toHaveText('Edit Group')
    await expect(page.locator('#groupEditDeleteBtn')).toBeHidden()
  })
})
