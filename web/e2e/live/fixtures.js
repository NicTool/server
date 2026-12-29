import { request } from '@playwright/test'

import { test as base, expect } from '../coverage.js'

export const BASE = 'http://127.0.0.1:5176'
export const USER_PASSWORD = 'Live-user#Passw0rd42'
export const ADMIN = {
  username: 'admin',
  email: 'admin@example.com',
  password: 'Live-e2e#Passw0rd',
}

let made = 0
/** A name no other test, worker or run on this server has used. */
export const unique = (prefix) =>
  `${prefix}-${process.pid.toString(36)}-${Date.now().toString(36)}-${(made++).toString(36)}`

async function ok(response, what) {
  if (response.ok()) return response.json()
  throw new Error(`${what}: ${response.status()} ${await response.text()}`)
}

const PERMISSIONS = Object.fromEntries(
  [
    'group_write',
    'group_create',
    'group_delete',
    'zone_write',
    'zone_create',
    'zone_delegate',
    'zone_delete',
    'zonerecord_write',
    'zonerecord_create',
    'zonerecord_delegate',
    'zonerecord_delete',
    'user_write',
    'user_create',
    'user_delete',
    'nameserver_write',
    'nameserver_create',
    'nameserver_delete',
    'self_write',
  ].map((field) => [field, true]),
)

/** A session for `username@group`, as the login form would get it. */
export async function login(username, groupName, password) {
  const ctx = await request.newContext({ baseURL: BASE })
  const body = await ok(
    await ctx.post('/api/session', {
      data: { username: `${username}@${groupName}`, password },
    }),
    'POST /api/session',
  )
  await ctx.dispose()
  return { token: body.session.token, user: body.user, group: body.group }
}

async function rootSession() {
  const ctx = await request.newContext({ baseURL: BASE })
  const setup = await ctx.post('/api/setup', { data: ADMIN })
  // Every worker races to create the first admin; the losers get 409.
  if (!setup.ok() && setup.status() !== 409) await ok(setup, 'POST /api/setup')
  await ctx.dispose()
  return login(ADMIN.username, 'NicTool', ADMIN.password)
}

/** Puts the page in `session`'s shoes, in place of the tenant's. */
export async function actAs(page, session) {
  await page.context().clearCookies({ name: 'nt-token' })
  await page.context().addCookies([{ name: 'nt-token', value: session.token, url: BASE }])
}

const apiContext = (session) =>
  request.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { Authorization: `Bearer ${session.token}` },
  })

/** Seeds the store through the real API, as the admin. */
function client(ctx, session) {
  const create = async (entity, payload) =>
    (
      await ok(await ctx.post(`/api/${entity}`, { data: payload }), `POST /api/${entity}`)
    )[entity][0]

  return {
    ctx,
    zone: (fields = {}) =>
      create('zone', {
        gid: session.group.id,
        zone: `${unique('zone')}.example.com`,
        mailaddr: 'hostmaster.example.com.',
        description: '',
        serial: 2026010100,
        refresh: 16384,
        retry: 900,
        expire: 1048576,
        minimum: 2560,
        ttl: 3600,
        nameservers: [],
        ...fields,
      }),
    record: (zone, fields = {}) =>
      create('zone_record', {
        zid: zone.id,
        owner: `${unique('host')}.${zone.zone}.`,
        ttl: 300,
        type: 'A',
        address: '192.0.2.10',
        ...fields,
      }),
    nameserver: (fields = {}) =>
      create('nameserver', {
        gid: session.group.id,
        name: `${unique('ns')}.example.com.`,
        address: '192.0.2.53',
        ttl: 3600,
        type: 'bind',
        ...fields,
      }),
    group: (fields = {}) =>
      create('group', { name: unique('group'), parent_gid: session.group.id, ...fields }),
    user: (fields = {}) =>
      create('user', {
        gid: session.group.id,
        username: unique('user'),
        email: `${unique('user')}@example.com`,
        first_name: 'Live',
        last_name: 'Tester',
        password: USER_PASSWORD,
        ...fields,
      }),
    get: async (path) => ok(await ctx.get(`/api/${path}`), `GET /api/${path}`),
  }
}

export const test = base.extend({
  root: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const session = await rootSession()
      const ctx = await apiContext(session)
      await use(client(ctx, session))
      await ctx.dispose()
    },
    { scope: 'worker' },
  ],

  // Every test runs as its own user, in its own group under the root, with
  // every permission. Workers share the server; the UI lists the user's
  // group, so no test sees another's zones, nameservers or users.
  tenant: async ({ root }, use) => {
    const group = await root.group({ name: unique('tenant'), ...PERMISSIONS })
    const password = 'Live-tenant#Passw0rd42'
    const user = await root.user({ gid: group.id, username: unique('tenant'), password })
    const session = await login(user.username, group.name, password)
    const ctx = await apiContext(session)
    await use({ session, password, user, group, api: client(ctx, session) })
    await ctx.dispose()
  },

  api: async ({ tenant }, use) => use(tenant.api),

  loggedIn: [true, { option: true }],
  page: async ({ page, loggedIn, tenant }, use) => {
    if (loggedIn) {
      await page
        .context()
        .addCookies([{ name: 'nt-token', value: tenant.session.token, url: BASE }])
    }
    await use(page)
  },
})

export { expect }
