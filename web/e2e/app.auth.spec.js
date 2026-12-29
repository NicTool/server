import { expect, test } from './coverage.js'

// What a live server can't be made to do: be unreachable, or have no users yet.
// The rest of signing in and out runs in live/auth.spec.js.

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

test.describe('an unreachable server', () => {
  async function mockLoggedInApi(page) {
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\/setup/, (r) => json(r, { setup: { needed: false } }))
    await page.route(/\/api\/group\?/, (r) => json(r, { group: [] }))
    await page.route(/\/api\/group\/\d+/, (r) =>
      json(r, { group: { id: 1, name: 'Test', parent_gid: 0 } }),
    )
    await page.route(/\/api\/nameserver/, (r) => json(r, { nameserver: [] }))
    await page.route(/\/api\/user(\?|$)/, (r) => json(r, { user: [] }))
    await page.route(/\/api\/zone\?/, (r) =>
      json(r, {
        zone: [],
        meta: { pagination: { total: 0, filtered: 0, limit: 50, offset: 0 } },
      }),
    )
  }
  test('an unreachable server shows the login form with the reason', async ({ page }) => {
    await page
      .context()
      .addCookies([{ name: 'nt-token', value: 'kept', url: 'http://localhost:5175' }])
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\//, (r) => r.abort('connectionrefused'))

    await page.goto('/')

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#loginErrors')).toHaveText(/could not be reached/)
    const cookies = await page.context().cookies()
    expect(cookies.find((c) => c.name === 'nt-token')?.value).toBe('kept')
  })

  test('an unreachable API says so on the login form', async ({ page }) => {
    await mockLoggedInApi(page)
    await page.route(/\/api\/session/, (r) =>
      r.request().method() === 'POST' ? r.abort('connectionrefused') : r.fallback(),
    )

    await page.goto('/')
    await page.locator('#username').fill('admin')
    await page.locator('#password').fill('pass')
    await page.locator('#login_form_submit').click()

    await expect(page.locator('#loginErrors')).toHaveText(
      'Login failed: the server could not be reached.',
    )
  })
})

test.describe('first administrator', () => {
  const PASSWORD = 'Wh@tA-Decent#P6ssw0rd'

  async function emptyStore(page) {
    const sent = []
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\/setup$/, (r) => {
      if (r.request().method() === 'GET') return json(r, { setup: { needed: true } })
      sent.push(['setup', r.request().postDataJSON()])
      return json(r, {
        user: { id: 1, username: 'root' },
        group: { id: 1, name: 'NicTool' },
      })
    })
    await page.route(/\/api\/session$/, (r) => {
      if (r.request().method() === 'GET') return json(r, { error: true })
      sent.push(['session', r.request().postDataJSON()])
      return json(r, {
        session: { token: 'new-token' },
        user: { id: 1, username: 'root' },
        group: { id: 1, name: 'NicTool' },
      })
    })
    await page.route(/\/api\/(group|nameserver|user|zone)/, (r) =>
      json(r, { group: [], nameserver: [], user: [], zone: [] }),
    )
    await page.goto('/')
    return sent
  }

  async function fill(page, confirm = PASSWORD) {
    await page.locator('#setupUsername').fill('root')
    await page.locator('#setupEmail').fill('root@example.com')
    await page.locator('#setupPassword').fill(PASSWORD)
    await page.locator('#setupPasswordConfirm').fill(confirm)
    await page.locator('#setup_form_submit').click()
  }

  test('is offered in place of the login form while there are no users', async ({
    page,
  }) => {
    await emptyStore(page)
    await expect(page.locator('#setup_div')).toBeVisible()
    await expect(page.locator('#login_div')).toBeHidden()
  })

  test('is created, then logged in', async ({ page }) => {
    const sent = await emptyStore(page)
    await fill(page)
    await expect(page.locator('#mainTabs')).toBeVisible()
    await expect(page.locator('#setup_div')).toBeHidden()
    expect(sent).toEqual([
      ['setup', { username: 'root', email: 'root@example.com', password: PASSWORD }],
      ['session', { username: 'root@NicTool', password: PASSWORD }],
    ])
    const cookies = await page.context().cookies()
    expect(cookies.find((c) => c.name === 'nt-token')?.value).toBe('new-token')
  })

  test('needs the password twice', async ({ page }) => {
    const sent = await emptyStore(page)
    await fill(page, 'something else')
    await expect(page.locator('#setupErrors')).toHaveText("The passwords don't match.")
    expect(sent).toEqual([])
  })

  test('shows why the API refused', async ({ page }) => {
    await emptyStore(page)
    await page.route(/\/api\/setup$/, (r) =>
      r.request().method() === 'POST'
        ? json(r, { statusCode: 409, message: 'setup is done: users already exist' })
        : r.fallback(),
    )
    await fill(page)
    await expect(page.locator('#setupErrors')).toHaveText(
      'setup is done: users already exist',
    )
  })
})
