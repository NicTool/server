import { expect, test } from './coverage.js'

const json = (route, body) =>
  route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })

// The navbar is a sibling of #loggedInMain rather than a child, so nothing about
// showing the login form hides it on its own.
test.describe('logged out', () => {
  test('shows the login form without the tabs or the profile menu', async ({ page }) => {
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.goto('/')

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#mainTabs')).toBeHidden()
    await expect(page.locator('#profileMenu')).toBeHidden()
    await expect(page.locator('#logout_button')).toBeHidden()
  })

  test('the logged-out page asks the API for no zones, nameservers or users', async ({
    page,
  }) => {
    const asked = []
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\//, (r) => {
      asked.push(new URL(r.request().url()).pathname)
      return json(r, {})
    })
    await page.goto('/')
    await expect(page.locator('#login_div')).toBeVisible()
    expect(asked.filter((p) => /^\/api\/(zone|nameserver|user)\b/.test(p))).toEqual([])
  })

  test('an expired token falls back to the login form, still without menus', async ({
    page,
  }) => {
    await page
      .context()
      .addCookies([{ name: 'nt-token', value: 'stale', url: 'http://localhost:5175' }])
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\/session/, (r) =>
      json(r, { error: true, message: 'Token expired' }),
    )

    await page.goto('/')

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#mainTabs')).toBeHidden()
    await expect(page.locator('#profileMenu')).toBeHidden()
  })

  test('any refused token falls back to the login form and is dropped', async ({
    page,
  }) => {
    await page
      .context()
      .addCookies([{ name: 'nt-token', value: 'revoked', url: 'http://localhost:5175' }])
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\/session/, (r) =>
      r.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Invalid token signature',
        }),
      }),
    )

    await page.goto('/')

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#mainTabs')).toBeHidden()
    const cookies = await page.context().cookies()
    expect(cookies.find((c) => c.name === 'nt-token')).toBeUndefined()
  })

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

  test('logging in reveals the tabs and the profile menu', async ({ page }) => {
    await page
      .context()
      .addCookies([
        { name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' },
      ])
    await page.route('**/nt/config', (r) => json(r, {}))
    await page.route(/\/api\/session/, (r) =>
      json(r, { user: { id: 1, username: 'admin' }, group: { id: 1, name: 'Test' } }),
    )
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

    await page.goto('/')

    await expect(page.locator('#login_div')).toBeHidden()
    await expect(page.locator('#mainTabs')).toBeVisible()
    await expect(page.locator('#profileMenu')).toBeVisible()
  })
})

test.describe('session', () => {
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
  const token = async (page) =>
    (await page.context().cookies()).find((c) => c.name === 'nt-token')?.value

  test('the login form posts the credentials and keeps the token', async ({ page }) => {
    await mockLoggedInApi(page)
    const posts = []
    await page.route(/\/api\/session/, (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      posts.push(r.request().postDataJSON())
      return json(r, {
        session: { token: 'fresh-token' },
        user: { id: 1, username: 'admin' },
        group: { id: 1, name: 'Test' },
      })
    })

    await page.goto('/')
    await page.locator('#username').fill(' admin ')
    await page.locator('#password').fill('s3cret pass')
    await page.locator('#login_form_submit').click()

    await expect(page.locator('#mainTabs')).toBeVisible()
    await expect(page.locator('#login_div')).toBeHidden()
    expect(posts).toEqual([{ username: 'admin', password: 's3cret pass' }])
    expect(await token(page)).toBe('fresh-token')
  })

  test("a refused login shows the API's message", async ({ page }) => {
    await mockLoggedInApi(page)
    await page.route(/\/api\/session/, (r) =>
      r.request().method() === 'POST'
        ? r.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Unauthorized', message: 'Invalid login' }),
          })
        : r.fallback(),
    )

    await page.goto('/')
    await page.locator('#username').fill('admin')
    await page.locator('#password').fill('wrong')
    await page.locator('#login_form_submit').click()

    await expect(page.locator('#loginErrors')).toHaveText('Invalid login')
    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#login_form_submit')).toBeEnabled()
    expect(await token(page)).toBeUndefined()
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

  test('logout ends the session and shows the login form', async ({ page }) => {
    await page
      .context()
      .addCookies([
        { name: 'nt-token', value: 'test-token', url: 'http://localhost:5175' },
      ])
    await mockLoggedInApi(page)
    const methods = []
    await page.route(/\/api\/session/, (r) => {
      methods.push(r.request().method())
      if (r.request().method() === 'DELETE') return json(r, {})
      return json(r, {
        user: { id: 1, username: 'admin' },
        group: { id: 1, name: 'Test' },
      })
    })

    await page.goto('/')
    await expect(page.locator('#mainTabs')).toBeVisible()
    await page.locator('#profileMenu .dropdown-toggle').click()
    await page.locator('#logout_button').click()

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#mainTabs')).toBeHidden()
    expect(methods).toEqual(['GET', 'DELETE'])
    expect(await token(page)).toBeUndefined()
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
