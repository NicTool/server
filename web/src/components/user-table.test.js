import assert from 'node:assert/strict'
import { test } from 'node:test'

import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
})
for (const k of [
  'window',
  'document',
  'HTMLElement',
  'customElements',
  'CustomEvent',
  'Element',
  'Node',
  'ShadowRoot',
  'MutationObserver',
  'Document',
  'CSSStyleSheet',
]) {
  globalThis[k] = dom.window[k]
}

const { UserTable, groupChoices } = await import('./user-table.js')

function user(id, username, extra = {}) {
  return {
    id,
    username,
    first_name: '',
    last_name: '',
    email: `${username}@example.com`,
    ...extra,
  }
}

function stubFetch(store) {
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method ?? 'GET' })
    const m = url.match(/\/user\/(\d+)/)
    if (m && opts.method === 'DELETE') {
      const r = store.user.find((x) => x.id === Number(m[1]))
      if (r) r.deleted = true
      return { ok: true, json: async () => ({ user: [] }) }
    }
    if (m && opts.method === 'PUT') {
      const r = store.user.find((x) => x.id === Number(m[1]))
      if (r) r.deleted = false
      return { ok: true, json: async () => ({ user: r ? [r] : [] }) }
    }
    if (url.includes('/user?')) {
      const wantDeleted = new URL(url, 'http://x').searchParams.get('deleted') === 'true'
      const list = store.user.filter((u) => Boolean(u.deleted) === wantDeleted)
      return { ok: true, json: async () => ({ user: list }) }
    }
    return { ok: true, json: async () => ({}) }
  }
  return calls
}

async function mount() {
  const el = new UserTable()
  document.body.appendChild(el)
  el.gid = 5
  await el._load()
  await el.updateComplete
  return el
}

const usernames = (el) =>
  [...el.querySelectorAll('tbody tr.user-row td.user-username')].map((td) =>
    td.textContent.trim(),
  )

test('loads, sorts by username, and filters via search', async () => {
  stubFetch({
    user: [
      user(2, 'bob', { first_name: 'Bob', last_name: 'Jones' }),
      user(1, 'alice', { first_name: 'Alice', last_name: 'Adams' }),
    ],
  })
  const el = await mount()
  assert.deepEqual(usernames(el), ['alice', 'bob'])

  el._sortByColumn('username') // flip to desc
  await el.updateComplete
  assert.deepEqual(usernames(el), ['bob', 'alice'])

  el._search = 'jones' // matches Bob's last name
  await el.updateComplete
  assert.deepEqual(usernames(el), ['bob'])
})

test('renders the combined name column', async () => {
  stubFetch({ user: [user(1, 'alice', { first_name: 'Alice', last_name: 'Adams' })] })
  const el = await mount()
  const name = el.querySelector('tbody tr.user-row td.user-username + td')
  assert.equal(name.textContent.trim(), 'Alice Adams')
})

test('delete shows an undo toast and undo restores', async () => {
  const store = { user: [user(1, 'alice'), user(2, 'bob')] }
  const calls = stubFetch(store)
  const el = await mount()
  assert.equal(el.querySelectorAll('tbody tr.user-row').length, 2)

  await el._deleteRecord(store.user[0])
  await el.updateComplete
  assert.equal(el.querySelectorAll('tbody tr.user-row').length, 1)
  assert.match(el._notice.text, /Deleted alice/)

  await el._undoDelete(el._notice.item)
  await el.updateComplete
  assert.ok(calls.some((c) => c.method === 'PUT' && /\/user\/1/.test(c.url)))
  assert.equal(el.querySelectorAll('tbody tr.user-row').length, 2)
})

test('show-deleted lists deleted rows with Restore', async () => {
  const store = { user: [user(1, 'alice'), user(2, 'old', { deleted: true })] }
  const calls = stubFetch(store)
  const el = await mount()
  assert.equal(el.querySelectorAll('tbody tr.user-row').length, 1)

  el._showDeleted = true
  await el._load()
  await el.updateComplete
  assert.ok(el.querySelector('.user-restore-btn'))
  assert.equal(el.querySelector('.user-delete-btn'), null)
  assert.ok(calls.some((c) => /deleted=true/.test(c.url)))

  await el._restoreRecord(store.user[1])
  await el.updateComplete
  assert.equal(store.user[1].deleted, false)
  assert.match(el._notice.text, /Restored/)
})

test('row click and edit button emit user-edit; create emits user-create', async () => {
  stubFetch({ user: [user(1, 'alice')] })
  const el = await mount()
  const edits = []
  const creates = []
  el.addEventListener('user-edit', (e) => edits.push(e.detail))
  el.addEventListener('user-create', () => creates.push(true))

  el.querySelector('tbody tr.user-row td.user-username').click()
  assert.equal(edits.length, 1)
  assert.equal(edits[0].user.id, 1)

  el.querySelector('.user-edit-btn').click()
  assert.equal(edits.length, 2)

  el.querySelector('button.btn-outline-secondary').click()
  assert.equal(creates.length, 1)
})

const buttons = (el) =>
  [...el.querySelectorAll('tbody tr.user-row')].map((row) =>
    ['edit', 'delete', 'restore'].filter((b) => row.querySelector(`.user-${b}-btn`)),
  )

test('offers only the actions the user may take', async () => {
  stubFetch({ user: [user(1, 'alice'), user(2, 'old', { deleted: true })] })
  const el = await mount()
  const show = async (permissions) => {
    el.permissions = permissions
    await el.updateComplete
    return buttons(el)
  }
  const create = () => el.querySelector('button.btn-outline-secondary')

  assert.deepEqual(await show({}), [[]])
  assert.equal(create(), null)
  assert.deepEqual(await show({ user_write: true }), [['edit']])
  assert.deepEqual(await show({ user_delete: true, user_create: true }), [['delete']])
  assert.ok(create())

  const edits = []
  el.addEventListener('user-edit', (e) => edits.push(e.detail))
  el.querySelector('tbody tr.user-row td.user-username').click()
  assert.equal(edits.length, 0)

  el._showDeleted = true
  await el._load()
  assert.deepEqual(await show({ user_write: true }), [[]])
  assert.deepEqual(await show({ user_delete: true }), [['restore']])
})

test('your own row needs self_write to edit and has no delete', async () => {
  stubFetch({ user: [user(1, 'alice'), user(2, 'bob')] })
  const el = await mount()
  el.selfId = 1
  el.permissions = { user_write: true, user_delete: true }
  await el.updateComplete
  assert.deepEqual(buttons(el), [[], ['edit', 'delete']])
  el.permissions = { self_write: true }
  await el.updateComplete
  assert.deepEqual(buttons(el), [['edit'], []])
})

test('waits for a group before it loads', async () => {
  const calls = stubFetch({ user: [user(1, 'alice')] })
  const el = new UserTable()
  document.body.appendChild(el)
  await el.updateComplete
  assert.equal(calls.filter((c) => c.url.includes('/user?')).length, 0)

  el.gid = 5
  await el.updateComplete
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match(calls.find((c) => c.url.includes('/user?')).url, /gid=5/)
})

test('groupChoices labels each group with its path, sorted', () => {
  const groups = [
    { id: 5, name: 'Acme', parent_gid: 1 },
    { id: 7, name: 'Web', parent_gid: 5 },
    { id: 6, name: 'Billing', parent_gid: 5 },
    { id: 9, name: 'Orphan', parent_gid: 42 },
  ]
  assert.deepEqual(groupChoices(groups), [
    { id: 5, label: 'Acme' },
    { id: 6, label: 'Acme / Billing' },
    { id: 7, label: 'Acme / Web' },
    { id: 9, label: 'Orphan' },
  ])
})

function stubBulk(store, refuse = {}) {
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : undefined
    calls.push({ url, method, body })
    const fail = (message) => ({
      ok: false,
      status: 403,
      json: async () => ({ message }),
    })
    if (url.includes('/group?')) {
      return { ok: true, json: async () => ({ group: store.group }) }
    }
    const m = url.match(/\/user\/(\d+)/)
    if (m) {
      const id = Number(m[1])
      if (refuse[id]) return fail(refuse[id])
      const r = store.user.find((x) => x.id === id)
      if (method === 'DELETE') r.deleted = true
      if (body?.gid) r.gid = body.gid
      if (body?.deleted === false) r.deleted = false
      return { ok: true, json: async () => ({ user: [r] }) }
    }
    const list = store.user.filter((u) => !u.deleted && u.gid === 5)
    return { ok: true, json: async () => ({ user: list }) }
  }
  return calls
}

const bulkStore = () => ({
  group: [
    { id: 5, name: 'Acme', parent_gid: 1 },
    { id: 6, name: 'Billing', parent_gid: 5 },
  ],
  user: [
    user(1, 'alice', { gid: 5 }),
    user(2, 'bob', { gid: 5 }),
    user(3, 'carol', { gid: 5 }),
  ],
})

async function select(el, ...ids) {
  for (const id of ids) {
    const box = el.querySelector(`tr[data-user-id="${id}"] .nt-user-select`)
    box.checked = true
    box.dispatchEvent(new window.Event('change'))
  }
  await el.updateComplete
  await new Promise((resolve) => setTimeout(resolve, 0))
  await el.updateComplete
}

test('only other, live users can be selected; select-all takes the rows in view', async () => {
  stubBulk(bulkStore())
  const el = await mount()
  el.selfId = 1
  await el.updateComplete
  assert.equal(el.querySelector('tr[data-user-id="1"] .nt-user-select'), null)
  assert.equal(el.querySelectorAll('.nt-user-select').length, 2)
  assert.equal(el.querySelector('.nt-user-bulk'), null)

  el._search = 'bob'
  await el.updateComplete
  const all = el.querySelector('.nt-user-select-all')
  all.checked = true
  all.dispatchEvent(new window.Event('change'))
  await el.updateComplete
  assert.deepEqual([...el._selected], [2])

  el._search = ''
  await el.updateComplete
  assert.match(el.querySelector('.nt-user-bulk').textContent, /1 user selected/)
  assert.equal(el.querySelector('.nt-user-select-all').indeterminate, true)
})

test('a checkbox click does not open the edit pane', async () => {
  stubBulk(bulkStore())
  const el = await mount()
  const edits = []
  el.addEventListener('user-edit', (e) => edits.push(e.detail))
  el.querySelector('tr[data-user-id="2"] .nt-user-select-cell').click()
  assert.equal(edits.length, 0)
})

test('moves the selected users to the chosen group', async () => {
  const store = bulkStore()
  const calls = stubBulk(store)
  const el = await mount()
  await select(el, 2, 3)

  const options = [...el.querySelectorAll('.nt-user-move-to option')].map(
    (o) => o.textContent,
  )
  assert.deepEqual(options, ['Move to group…', 'Acme / Billing'])

  el._moveTo = '6'
  await el._moveChosen()
  await el.updateComplete
  const puts = calls.filter((c) => c.method === 'PUT')
  assert.deepEqual(
    puts.map((c) => [c.url, c.body]),
    [
      ['/api/user/2', { gid: 6 }],
      ['/api/user/3', { gid: 6 }],
    ],
  )
  assert.deepEqual(usernames(el), ['alice'])
  assert.equal(el._notice.text, 'Moved 2 users to Acme / Billing')
  assert.equal(el._selected.size, 0)
})

test('says which users the API refused to move, and why', async () => {
  const store = bulkStore()
  stubBulk(store, { 2: "you can't move yourself" })
  const el = await mount()
  await select(el, 2, 3)
  el._moveTo = '6'
  await el._moveChosen()
  await el.updateComplete
  assert.equal(el._error, "Moved 1 of 2 users. bob: you can't move yourself")
  assert.deepEqual(usernames(el), ['alice', 'bob'])
  assert.deepEqual([...el._selected], [2])
})

test('deletes the selected users, and undo restores them all', async () => {
  const store = bulkStore()
  const calls = stubBulk(store)
  const el = await mount()
  await select(el, 1, 3)

  await el._deleteChosen()
  await el.updateComplete
  assert.deepEqual(usernames(el), ['bob'])
  assert.equal(el._notice.text, 'Deleted 2 users')
  assert.equal(el.querySelector('.nt-user-bulk'), null)

  await el._undoDelete(el._notice.item)
  await el.updateComplete
  const restores = calls.filter((c) => c.method === 'PUT' && c.body?.deleted === false)
  assert.equal(restores.length, 2)
  assert.deepEqual(usernames(el), ['alice', 'bob', 'carol'])
})

test('a refused delete keeps that user listed and selected', async () => {
  stubBulk(bulkStore(), { 3: 'not permitted' })
  const el = await mount()
  await select(el, 2, 3)
  await el._deleteChosen()
  await el.updateComplete
  assert.deepEqual(usernames(el), ['alice', 'carol'])
  assert.equal(el._error, 'Deleted 1 of 2 users. carol: not permitted')
  assert.deepEqual([...el._selected], [3])
})

test('the bulk bar offers only what the user may do', async () => {
  stubBulk(bulkStore())
  const el = await mount()
  el.permissions = { user_delete: true }
  await el.updateComplete
  await select(el, 2)
  assert.equal(el.querySelector('.nt-user-move-to'), null)
  assert.ok(el.querySelector('.nt-user-bulk-delete-btn'))

  el.permissions = { user_write: true }
  await el.updateComplete
  assert.ok(el.querySelector('.nt-user-move-to'))
  assert.equal(el.querySelector('.nt-user-bulk-delete-btn'), null)

  el.permissions = {}
  await el.updateComplete
  assert.equal(el.querySelector('.nt-user-select-all'), null)
  assert.equal(el.querySelector('.nt-user-select'), null)
})
