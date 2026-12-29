import { expect, test } from './coverage.js'

// What a live server over a JSON store can't show: a MySQL store's warning, and an
// API that can't be reached. The rest of the form runs in live/nameservers.spec.js.

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

let saved
let nameservers
let store

async function setup(page) {
  saved = null
  nameservers = []
  store = { type: 'json', path: '/var/lib/nictool' }

  await page
    .context()
    .addCookies([{ name: 'nt-token', value: 't', url: 'http://localhost:5175' }])
  await page.route('**/nt/config', (r) => json(r, { store }))
  await page.route(/\/api\/session/, (r) =>
    json(r, { user: { id: 1, username: 'admin' }, group: { id: 1, name: 'Test' } }),
  )
  await page.route(/\/api\/group\?/, (r) => json(r, { group: [] }))
  await page.route(/\/api\/group\/\d+/, (r) =>
    json(r, { group: { id: 1, name: 'Test', parent_gid: 0 } }),
  )
  await page.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
  await page.route(/\/api\/zone\?/, (r) =>
    json(r, {
      zone: [],
      meta: { pagination: { total: 0, filtered: 0, limit: 50, offset: 0 } },
    }),
  )
  await page.route(/\/api\/nameserver/, async (r) => {
    if (r.request().method() === 'GET') {
      return json(r, {
        nameserver: nameservers,
        meta: { pagination: { total: nameservers.length, filtered: nameservers.length } },
      })
    }
    saved = r.request().postDataJSON()
    return json(r, { nameserver: [{ id: 1, ...saved }] })
  })

  await page.goto('/')
  await page.locator('#tab-nameservers').click()
}

const openCreate = async (page) => {
  await page.locator('#nsTable').getByRole('button', { name: '+ Create' }).click()
  await expect(page.locator('#nsEditPane')).toBeVisible()
}

/** Fill the always-required fields so a test can focus on one thing. */
async function fillBasics(page) {
  await page.fill('#nsEditName', 'ns1.example.com.')
  await page.fill('#nsEditAddress', '192.0.2.1')
}

test.describe('nameserver form without a live server', () => {
  test('warns that interval 0 over MySQL publishes once', async ({ page }) => {
    await setup(page)
    store = { type: 'mysql', host: '127.0.0.1' }
    await page.reload()
    await page.locator('#tab-nameservers').click()
    await openCreate(page)
    await fillBasics(page)
    await page.fill('#nsPubPath', '/etc/bind/zones')

    await page.fill('#nsTrInterval', '0')
    await expect(page.locator('#nsEditWarnings')).toContainText('publish once at startup')

    await page.fill('#nsTrInterval', '300')
    await expect(page.locator('#nsEditWarnings')).toBeHidden()
  })

  test('a save that cannot reach the API says so', async ({ page }) => {
    await setup(page)
    await openCreate(page)
    await fillBasics(page)
    await page.selectOption('#nsEditType', 'bind')
    await page.fill('#nsPubPath', '/etc/bind/zones')
    await page.route(/\/api\/nameserver$/, (r) =>
      r.request().method() === 'POST' ? r.abort('connectionrefused') : r.fallback(),
    )

    await page.locator('#nsEditSaveBtn').click()
    await expect(page.locator('#nsEditErrors')).toHaveText(
      'Save failed due to a network error.',
    )
    await expect(page.locator('#nsEditSaveBtn')).toBeEnabled()
  })
})
