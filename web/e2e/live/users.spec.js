import { actAs, expect, login, test, USER_PASSWORD } from './fixtures.js'

const table = (page) => page.locator('#userTable')
const rows = (page) => page.locator('#userTable tbody tr.user-row')
const rowOf = (page, user) => page.locator(`#userTable tr[data-user-id="${user.id}"]`)

async function openTab(page, count) {
  await page.goto('/')
  await page.locator('#tab-users').click()
  await expect(table(page)).toBeVisible()
  if (count !== undefined) await expect(rows(page)).toHaveCount(count)
}

/** Two users beside the tenant, who is listed first. */
async function seed(api) {
  return [
    await api.user({ first_name: 'Bob', last_name: 'Jones' }),
    await api.user({ first_name: 'Carol', last_name: 'King' }),
  ]
}

const stored = async (api, id, deleted = false) =>
  (await api.get(`user/${id}?deleted=${deleted}`)).user[0]

test.describe('user table', () => {
  test('lists users and filters via search', async ({ page, api }) => {
    const [bob] = await seed(api)
    await openTab(page, 3)
    await page.locator('#userTable input[type="search"]').fill('jones')
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText(bob.username)
  })

  test('delete shows an undo toast, and undo restores the user', async ({
    page,
    api,
  }) => {
    const [bob] = await seed(api)
    page.on('dialog', (d) => d.accept())
    await openTab(page, 3)

    await rowOf(page, bob).locator('.user-delete-btn').click()
    await expect(rows(page)).toHaveCount(2)
    expect(await stored(api, bob.id, true)).toMatchObject({ deleted: true })

    const undo = page.locator('#userTable .nt-undo-btn')
    await undo.click()
    await expect(rows(page)).toHaveCount(3)
    await expect(undo).toHaveCount(0)
    expect((await stored(api, bob.id))?.username).toBe(bob.username)
  })

  test('edit button opens the edit pane with the stored values', async ({
    page,
    tenant,
  }) => {
    await openTab(page, 1)
    await rows(page).first().locator('.user-edit-btn').click()
    await expect(page.locator('#userEditPane')).toBeVisible()
    await expect(page.locator('#userEditUsername')).toHaveValue(tenant.user.username)
  })

  test("a non-admin changes another's password with theirs", async ({
    page,
    api,
    tenant,
  }) => {
    const [bob] = await seed(api)
    await openTab(page, 3)

    await rowOf(page, bob).locator('.user-edit-btn').click()
    await page.locator('#userEditCurrentPassword').fill(USER_PASSWORD)
    await page.locator('#userEditPassword').fill('XYzw47!?qr')
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()

    const session = await login(bob.username, tenant.group.name, 'XYzw47!?qr')
    expect(session.user.id).toBe(bob.id)
  })

  test('shows why the API refused a password', async ({ page, api }) => {
    const [bob] = await seed(api)
    await openTab(page, 3)

    await rowOf(page, bob).locator('.user-edit-btn').click()
    await page.locator('#userEditPassword').fill('XYzw47!?qr')
    const dialog = page.waitForEvent('dialog')
    page.locator('#userEditSaveBtn').click()
    const shown = await dialog
    expect(shown.message()).toBe('current password is required')
    await shown.accept()
    await expect(page.locator('#userEditPane')).toBeVisible()

    await page.locator('#userEditCurrentPassword').fill('not-the-password')
    const wrong = page.waitForEvent('dialog')
    page.locator('#userEditSaveBtn').click()
    expect((await wrong).message()).toBe('current password is incorrect')
    await (await wrong).accept()
  })

  test('an admin is not asked for it, and stays an admin on save', async ({
    page,
    root,
    tenant,
  }) => {
    const admin = await root.user({ gid: tenant.group.id, is_admin: true })
    await actAs(page, await login(admin.username, tenant.group.name, USER_PASSWORD))
    await openTab(page)

    await page.locator('#profileMenu .dropdown-toggle').click()
    await page.locator('#profileMenuItem').click()
    await expect(page.locator('#userEditPane')).toBeVisible()
    await expect(page.locator('#userEditCurrentPassword')).toBeHidden()
    await expect(page.locator('#userEditIsAdmin')).toBeChecked()
    await page.locator('#userEditFirstName').fill('Renamed')
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()

    expect(await stored(root, admin.id)).toMatchObject({
      first_name: 'Renamed',
      is_admin: true,
    })
  })

  test('needs a username', async ({ page, api }) => {
    const [bob] = await seed(api)
    await openTab(page, 3)
    await rowOf(page, bob).locator('.user-edit-btn').click()
    await page.locator('#userEditUsername').fill('  ')

    const dialog = page.waitForEvent('dialog')
    page.locator('#userEditSaveBtn').click()
    const shown = await dialog
    expect(shown.message()).toBe('Username is required.')
    await shown.accept()
    await expect(page.locator('#userEditPane')).toBeVisible()
    expect((await stored(api, bob.id)).username).toBe(bob.username)
  })

  test('checks a new password as it is typed, and hides the checks when cleared', async ({
    page,
    api,
  }) => {
    const [bob] = await seed(api)
    await openTab(page, 3)
    await rowOf(page, bob).locator('.user-edit-btn').click()
    const hints = page.locator('#userPasswordHints')
    const password = page.locator('#userEditPassword')
    await expect(hints).toBeHidden()

    await password.fill('Password1')
    await expect(hints).toBeVisible()
    await expect(page.locator('#pwHintLength')).toHaveText('✓ At least 8 characters')
    await expect(page.locator('#pwHintLength')).toHaveClass('text-success')
    await expect(page.locator('#pwHintUpper')).toHaveText('✗ 2 uppercase letters')
    await expect(page.locator('#pwHintBanned')).toHaveClass('text-danger')

    await password.fill('XYzw47!?qr')
    for (const id of ['Length', 'Upper', 'Lower', 'Number', 'Special', 'Banned']) {
      await expect(page.locator(`#pwHint${id}`)).toHaveClass('text-success')
    }
    await password.fill('')
    await expect(hints).toBeHidden()
  })
})

test.describe('several users at once', () => {
  test('moves the selected users to another group', async ({ page, api, tenant }) => {
    const seeded = await seed(api)
    const support = await api.group({ name: `Support ${tenant.group.name}` })
    await openTab(page, 3)

    await expect(rowOf(page, tenant.user).locator('.nt-user-select')).toHaveCount(0)
    await table(page).locator('.nt-user-select-all').check()
    await expect(table(page).locator('.nt-user-bulk')).toContainText('2 users selected')

    await table(page)
      .locator('.nt-user-move-to')
      .selectOption({ label: `${tenant.group.name} / ${support.name}` })
    await table(page).locator('.nt-user-move-btn').click()
    await expect(rows(page)).toHaveCount(1)
    await expect(page.getByRole('status')).toContainText(
      `Moved 2 users to ${tenant.group.name} / ${support.name}`,
    )
    const moved = (await api.get(`user?gid=${support.id}`)).user.map((u) => u.id)
    expect(moved.sort()).toEqual(seeded.map((u) => u.id).sort())
  })

  test('deletes the selected users, and undo brings them back', async ({ page, api }) => {
    const seeded = await seed(api)
    page.on('dialog', (d) => d.accept())
    await openTab(page, 3)

    for (const user of seeded) await rowOf(page, user).locator('.nt-user-select').check()
    await table(page).locator('.nt-user-bulk-delete-btn').click()
    await expect(rows(page)).toHaveCount(1)
    await expect(page.getByRole('status')).toContainText('Deleted 2 users')
    for (const user of seeded)
      expect(await stored(api, user.id, true)).toMatchObject({ deleted: true })

    await table(page).locator('.nt-undo-btn').click()
    await expect(rows(page)).toHaveCount(3)
    for (const user of seeded) expect((await stored(api, user.id))?.id).toBe(user.id)
  })
})
