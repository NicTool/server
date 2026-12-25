import { expect, test } from '@playwright/test'

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function setupApp(page, { permissions } = {}) {
  const groups = {
    1: { id: 1, name: 'Test', parent_gid: 0, permissions: { zone: { create: true } } },
    2: { id: 2, name: 'Child A', parent_gid: 1 },
  }
  const sent = []
  const children = (pid) => Object.values(groups).filter((g) => g.parent_gid === pid)

  await page
    .context()
    .addCookies([{ name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' }])
  await page.route('**/nt/config', (r) => json(r, {}))
  await page.route(/\/api\/session/, (r) =>
    json(r, { user: { id: 1, username: 'admin' }, group: { id: 1, name: 'Test' } }),
  )
  await page.route(/\/api\/user\/1$/, (r) =>
    json(r, {
      user: [
        {
          id: 1,
          permissions: permissions ?? {
            group: { create: true, write: true, delete: true },
            zone: { create: true },
          },
        },
      ],
    }),
  )
  await page.route(/\/api\/group\/(\d+)/, (r) => {
    const id = Number(
      r
        .request()
        .url()
        .match(/\/group\/(\d+)/)[1],
    )
    if (r.request().method() === 'DELETE') {
      sent.push({ method: 'DELETE', id })
      delete groups[id]
      return json(r, { group: [] })
    }
    return json(r, { group: groups[id] ? [groups[id]] : [] })
  })
  await page.route(/\/api\/group(\?|$)/, (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON()
      sent.push({ method: 'POST', body })
      groups[9] = { id: 9, name: body.name, parent_gid: body.parent_gid }
      return json(r, { group: [groups[9]] }, 201)
    }
    const pid = Number(new URL(r.request().url()).searchParams.get('parent_gid'))
    return json(r, { group: children(pid) })
  })
  await page.route(/\/api\/nameserver/, (r) => json(r, { nameserver: [] }))
  await page.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
  await page.route(/\/api\/zone\?/, (r) =>
    json(r, { zone: [], meta: { pagination: { total: 0, filtered: 0 } } }),
  )
  await page.goto('/')
  await expect(
    page.locator('#groupNav .nt-group-link').filter({ hasText: 'Child A' }),
  ).toBeVisible()
  return sent
}

test.describe('group administration', () => {
  test('creates a subgroup of the selected group', async ({ page }) => {
    const sent = await setupApp(page)
    await page.locator('#groupNav .nt-group-create-btn').click()
    const pane = page.locator('#groupEditPane')
    await expect(pane.locator('.modal-title')).toHaveText('New subgroup of Test')
    await expect(pane.locator('#groupEditDeleteBtn')).toBeHidden()

    await pane.locator('#groupEditName').fill('Child C')
    await pane.locator('#groupEditSaveBtn').click()
    await expect(pane).toBeHidden()
    // the parent's permissions the user can grant, as the grid started
    expect(sent[0]).toEqual({
      method: 'POST',
      body: { name: 'Child C', parent_gid: 1, zone_create: true },
    })
    await expect(
      page.locator('#groupNav .nt-group-link').filter({ hasText: 'Child C' }),
    ).toBeVisible()
  })

  test('deletes a group', async ({ page }) => {
    const sent = await setupApp(page)
    await page
      .locator('#groupNav .nt-group-row', { hasText: 'Child A' })
      .locator('.nt-group-edit-btn')
      .click()
    const pane = page.locator('#groupEditPane')
    await expect(pane.locator('.modal-title')).toHaveText('Edit Group')

    page.once('dialog', (d) => d.accept())
    await pane.locator('#groupEditDeleteBtn').click()
    await expect(pane).toBeHidden()
    expect(sent).toEqual([{ method: 'DELETE', id: 2 }])
    await expect(
      page.locator('#groupNav .nt-group-link').filter({ hasText: 'Child A' }),
    ).toHaveCount(0)
  })

  test('offers neither without the permissions', async ({ page }) => {
    await setupApp(page, { permissions: { group: { write: true } } })
    await expect(page.locator('#groupNav .nt-group-create-btn')).toHaveCount(0)
    await page
      .locator('#groupNav .nt-group-row', { hasText: 'Child A' })
      .locator('.nt-group-edit-btn')
      .click()
    await expect(page.locator('#groupEditPane .modal-title')).toHaveText('Edit Group')
    await expect(page.locator('#groupEditDeleteBtn')).toBeHidden()
  })
})
