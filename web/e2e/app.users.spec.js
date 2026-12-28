import { expect, test } from './coverage.js'

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

function makeStore() {
  return {
    puts: [],
    user: [
      {
        id: 1,
        gid: 1,
        username: 'alice',
        first_name: 'Alice',
        last_name: 'Adams',
        email: 'alice@example.com',
        permissions: {
          self_write: true,
          user: { create: true, write: true, delete: true },
        },
        deleted: false,
      },
      {
        id: 2,
        gid: 1,
        username: 'bob',
        first_name: 'Bob',
        last_name: 'Jones',
        email: 'bob@example.com',
        deleted: false,
      },
      {
        id: 3,
        gid: 1,
        username: 'carol',
        first_name: 'Carol',
        last_name: 'King',
        email: 'carol@example.com',
        deleted: false,
      },
    ],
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
  await page.route(/\/api\/zone\?/, (r) =>
    json(r, { zone: [], meta: { pagination: { total: 0, filtered: 0 } } }),
  )
  await page.route(/\/api\/user\/\d+$/, (r) => {
    const id = Number(
      r
        .request()
        .url()
        .match(/\/user\/(\d+)/)[1],
    )
    const rec = store.user.find((u) => u.id === id)
    const method = r.request().method()
    if (rec && method === 'DELETE') rec.deleted = true
    if (rec && method === 'PUT') {
      store.puts.push(r.request().postDataJSON())
      rec.deleted = false
    }
    return json(r, { user: rec && method !== 'DELETE' ? [rec] : [] })
  })
  await page.route(/\/api\/user(\?|$)/, (r) => {
    const wantDeleted = new URL(r.request().url()).searchParams.get('deleted') === 'true'
    const list = store.user.filter((u) => Boolean(u.deleted) === wantDeleted)
    return json(r, { user: list })
  })
}

async function openUsersTab(page) {
  await page.goto('/')
  await page.locator('#tab-users').click()
  await expect(page.locator('#userTable')).toBeVisible()
}

test.describe('user table', () => {
  test('lists users and filters via search', async ({ page }) => {
    await setupApp(page, makeStore())
    await openUsersTab(page)

    const rows = page.locator('#userTable tbody tr.user-row')
    await expect(rows).toHaveCount(3)

    await page.locator('#userTable input[type="search"]').fill('jones') // Bob Jones
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('bob')
  })

  test('delete shows an undo toast and restores', async ({ page }) => {
    await setupApp(page, makeStore())
    page.on('dialog', (d) => d.accept())
    await openUsersTab(page)

    const rows = page.locator('#userTable tbody tr.user-row')
    await rows.nth(1).locator('.user-delete-btn').click()
    await expect(rows).toHaveCount(2)

    const undo = page.locator('#userTable .nt-undo-btn')
    await expect(undo).toBeVisible()
    await undo.click()
    await expect(rows).toHaveCount(3)
    await expect(undo).toHaveCount(0)
  })

  test('edit button opens the offcanvas edit pane', async ({ page }) => {
    await setupApp(page, makeStore())
    await openUsersTab(page)

    await page
      .locator('#userTable tbody tr.user-row')
      .first()
      .locator('.user-edit-btn')
      .click()
    await expect(page.locator('#userEditPane')).toBeVisible()
    await expect(page.locator('#userEditUsername')).toHaveValue('alice')
  })

  test('a non-admin sends the current password with a new one', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    await openUsersTab(page)

    await page.locator('#userTable tr.user-row .user-edit-btn').nth(1).click()
    await page.locator('#userEditCurrentPassword').fill('old one')
    await page.locator('#userEditPassword').fill('new one')
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
    expect(store.puts).toEqual([
      {
        username: 'bob',
        first_name: 'Bob',
        last_name: 'Jones',
        email: 'bob@example.com',
        password: 'new one',
        current_password: 'old one',
      },
    ])
  })

  test('an admin is not asked for it, and stays an admin on save', async ({ page }) => {
    const store = makeStore()
    store.user[0].is_admin = true
    await setupApp(page, store)
    await openUsersTab(page)

    await page.locator('#profileMenu .dropdown-toggle').click()
    await page.locator('#profileMenuItem').click()
    await expect(page.locator('#userEditPane')).toBeVisible()
    await expect(page.locator('#userEditCurrentPassword')).toBeHidden()
    await expect(page.locator('#userEditIsAdmin')).toBeChecked()
    await page.locator('#userEditSaveBtn').click()
    await expect(page.locator('#userEditPane')).toBeHidden()
    expect(store.puts).toHaveLength(1)
    expect(store.puts[0]).not.toHaveProperty('is_admin')
  })

  test('shows why the api refused a password', async ({ page }) => {
    await setupApp(page, makeStore())
    await page.route(/\/api\/user\/2$/, (r) =>
      r.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 400,
          error: 'Bad Request',
          message: 'current password is required',
        }),
      }),
    )
    await openUsersTab(page)

    await page.locator('#userTable tr.user-row .user-edit-btn').nth(1).click()
    await page.locator('#userEditPassword').fill('new one')
    const dialog = page.waitForEvent('dialog')
    page.locator('#userEditSaveBtn').click()
    const shown = await dialog
    expect(shown.message()).toBe('current password is required')
    await shown.accept()
    await expect(page.locator('#userEditPane')).toBeVisible()
  })

  test('needs a username', async ({ page }) => {
    const store = makeStore()
    await setupApp(page, store)
    await openUsersTab(page)
    await page.locator('#userTable tr.user-row .user-edit-btn').nth(1).click()
    await page.locator('#userEditUsername').fill('  ')

    const dialog = page.waitForEvent('dialog')
    page.locator('#userEditSaveBtn').click()
    const shown = await dialog
    expect(shown.message()).toBe('Username is required.')
    await shown.accept()
    expect(store.puts).toEqual([])
    await expect(page.locator('#userEditPane')).toBeVisible()
  })

  test('checks a new password as it is typed, and hides the checks when cleared', async ({
    page,
  }) => {
    await setupApp(page, makeStore())
    await openUsersTab(page)
    await page.locator('#userTable tr.user-row .user-edit-btn').nth(1).click()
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
  async function setupBulk(page, store) {
    await setupApp(page, store)
    await page.route(/\/api\/group\?/, (r) =>
      json(r, {
        group: [
          { id: 1, name: 'Test', parent_gid: 0 },
          { id: 4, name: 'Support', parent_gid: 1 },
        ],
      }),
    )
    await page.route(/\/api\/user\/\d+$/, (r) => {
      const body = r.request().postDataJSON()
      if (!body?.gid) return r.fallback()
      const id = Number(
        r
          .request()
          .url()
          .match(/\/user\/(\d+)/)[1],
      )
      const rec = store.user.find((u) => u.id === id)
      rec.gid = body.gid
      return json(r, { user: [rec] })
    })
    await page.route(/\/api\/user\?/, (r) => {
      const wantDeleted =
        new URL(r.request().url()).searchParams.get('deleted') === 'true'
      const list = store.user.filter(
        (u) => u.gid === 1 && Boolean(u.deleted) === wantDeleted,
      )
      return json(r, { user: list })
    })
  }

  test('moves the selected users to another group', async ({ page }) => {
    const store = makeStore()
    await setupBulk(page, store)
    await openUsersTab(page)

    const table = page.locator('#userTable')
    await expect(table.locator('tr[data-user-id="1"] .nt-user-select')).toHaveCount(0)
    await table.locator('.nt-user-select-all').check()
    await expect(table.locator('.nt-user-bulk')).toContainText('2 users selected')

    await table.locator('.nt-user-move-to').selectOption({ label: 'Test / Support' })
    await table.locator('.nt-user-move-btn').click()
    await expect(table.locator('tbody tr.user-row')).toHaveCount(1)
    await expect(page.getByRole('status')).toContainText(
      'Moved 2 users to Test / Support',
    )
    expect(store.user.filter((u) => u.gid === 4).map((u) => u.username)).toEqual([
      'bob',
      'carol',
    ])
  })

  test('deletes the selected users, and undo brings them back', async ({ page }) => {
    await setupBulk(page, makeStore())
    page.on('dialog', (d) => d.accept())
    await openUsersTab(page)

    const table = page.locator('#userTable')
    const rows = table.locator('tbody tr.user-row')
    await table.locator('tr[data-user-id="2"] .nt-user-select').check()
    await table.locator('tr[data-user-id="3"] .nt-user-select').check()
    await table.locator('.nt-user-bulk-delete-btn').click()
    await expect(rows).toHaveCount(1)
    await expect(page.getByRole('status')).toContainText('Deleted 2 users')

    await table.locator('.nt-undo-btn').click()
    await expect(rows).toHaveCount(3)
  })
})
