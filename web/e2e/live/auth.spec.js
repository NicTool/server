import { BASE, expect, login, test } from './fixtures.js'

const token = async (page) =>
  (await page.context().cookies()).find((c) => c.name === 'nt-token')?.value

/** Whether the API still honours `value` as a session. */
async function honoured(page, value) {
  const res = await page.request.get(`${BASE}/api/session`, {
    headers: { Authorization: `Bearer ${value}` },
  })
  return res.ok()
}

const loginAs = (tenant) => `${tenant.user.username}@${tenant.group.name}`

// The navbar is a sibling of #loggedInMain rather than a child, so nothing about
// showing the login form hides it on its own.
test.describe('logged out', () => {
  test.use({ loggedIn: false })

  test('shows the login form, and asks for no zones, nameservers or users', async ({
    page,
  }) => {
    const asked = []
    page.on('request', (r) => asked.push(new URL(r.url()).pathname))
    await page.goto('/')

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#mainTabs')).toBeHidden()
    await expect(page.locator('#profileMenu')).toBeHidden()
    await expect(page.locator('#logout_button')).toBeHidden()
    expect(asked.filter((p) => /^\/api\/(zone|nameserver|user)\b/.test(p))).toEqual([])
  })

  for (const [what, stale] of [
    ['a forged token', async () => 'not-a-token'],
    [
      'the token of an ended session',
      async (tenant) => {
        const session = await login(
          tenant.user.username,
          tenant.group.name,
          tenant.password,
        )
        const res = await fetch(`${BASE}/api/session`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${session.token}` },
        })
        expect(res.ok).toBe(true)
        return session.token
      },
    ],
  ]) {
    test(`${what} falls back to the login form and is dropped`, async ({
      page,
      tenant,
    }) => {
      const value = await stale(tenant)
      await page.context().addCookies([{ name: 'nt-token', value, url: BASE }])
      await page.goto('/')

      await expect(page.locator('#login_div')).toBeVisible()
      await expect(page.locator('#mainTabs')).toBeHidden()
      await expect(page.locator('#profileMenu')).toBeHidden()
      expect(await token(page)).toBeUndefined()
    })
  }

  test('the login form signs in and keeps a working token', async ({ page, tenant }) => {
    await page.goto('/')
    const posted = page
      .waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/session'))
      .then((r) => r.postDataJSON())
    await page.locator('#username').fill(` ${loginAs(tenant)} `)
    await page.locator('#password').fill(tenant.password)
    await page.locator('#login_form_submit').click()

    await expect(page.locator('#mainTabs')).toBeVisible()
    await expect(page.locator('#profileMenu')).toBeVisible()
    await expect(page.locator('#login_div')).toBeHidden()
    expect(await posted).toEqual({ username: loginAs(tenant), password: tenant.password })
    expect(await honoured(page, await token(page))).toBe(true)
  })

  test('a refused login says why, and keeps no token', async ({ page, tenant }) => {
    await page.goto('/')
    await page.locator('#username').fill(loginAs(tenant))
    await page.locator('#password').fill('Wrong-password#42')
    await page.locator('#login_form_submit').click()

    await expect(page.locator('#loginErrors')).toHaveText('Invalid authentication')
    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#login_form_submit')).toBeEnabled()
    expect(await token(page)).toBeUndefined()
  })
})

test.describe('session', () => {
  test('a stored token opens the tabs and the profile menu', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('#login_div')).toBeHidden()
    await expect(page.locator('#mainTabs')).toBeVisible()
    await expect(page.locator('#profileMenu')).toBeVisible()
  })

  test('logout ends the session and shows the login form', async ({ page, tenant }) => {
    // Its own session, so ending it leaves the tenant's for the fixtures.
    const session = await login(tenant.user.username, tenant.group.name, tenant.password)
    await page.context().clearCookies({ name: 'nt-token' })
    await page
      .context()
      .addCookies([{ name: 'nt-token', value: session.token, url: BASE }])
    await page.goto('/')
    await expect(page.locator('#mainTabs')).toBeVisible()

    await page.locator('#profileMenu .dropdown-toggle').click()
    await page.locator('#logout_button').click()

    await expect(page.locator('#login_div')).toBeVisible()
    await expect(page.locator('#mainTabs')).toBeHidden()
    expect(await token(page)).toBeUndefined()
    expect(await honoured(page, session.token)).toBe(false)
  })
})
