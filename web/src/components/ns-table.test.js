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

const { NsTable } = await import('./ns-table.js')

function ns(id, name, extra = {}) {
  return {
    id,
    name,
    description: '',
    address: `10.0.0.${id}`,
    export: { type: 'bind' },
    ...extra,
  }
}

function stubFetch(store, runtime = null) {
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method ?? 'GET', headers: opts.headers })
    if (url === '/nt/nameservers/status') {
      if (runtime === 401) return { ok: false, status: 401, json: async () => ({}) }
      return { ok: true, json: async () => runtime ?? { nameservers: [], failures: [] } }
    }
    const m = url.match(/\/nameserver\/(\d+)/)
    if (m && opts.method === 'DELETE') {
      const r = store.nameserver.find((x) => x.id === Number(m[1]))
      if (r) r.deleted = true
      return { ok: true, json: async () => ({ nameserver: [] }) }
    }
    if (m && opts.method === 'PUT') {
      const r = store.nameserver.find((x) => x.id === Number(m[1]))
      if (r) r.deleted = false
      return { ok: true, json: async () => ({ nameserver: r ? [r] : [] }) }
    }
    if (url.includes('/nameserver?')) {
      const wantDeleted = new URL(url, 'http://x').searchParams.get('deleted') === 'true'
      const list = store.nameserver.filter((n) => Boolean(n.deleted) === wantDeleted)
      return { ok: true, json: async () => ({ nameserver: list }) }
    }
    return { ok: true, json: async () => ({}) }
  }
  return calls
}

async function mount(store) {
  const el = new NsTable()
  document.body.appendChild(el)
  el.gid = 5
  await el._load()
  await el.updateComplete
  return el
}

const names = (el) =>
  [...el.querySelectorAll('tbody tr.ns-row td:first-child')].map((td) =>
    td.textContent.trim(),
  )

test('loads, sorts by name, and filters via search', async () => {
  stubFetch({
    nameserver: [
      ns(2, 'ns2.example.com.'),
      ns(1, 'ns1.example.com.'),
      ns(3, 'apex.example.net.'),
    ],
  })
  const el = await mount()

  assert.deepEqual(names(el), [
    'apex.example.net.',
    'ns1.example.com.',
    'ns2.example.com.',
  ])

  el._sortByColumn('name') // flip to desc
  await el.updateComplete
  assert.deepEqual(names(el), [
    'ns2.example.com.',
    'ns1.example.com.',
    'apex.example.net.',
  ])

  el._search = 'ns2'
  await el.updateComplete
  assert.deepEqual(names(el), ['ns2.example.com.'])
})

test('flags a name missing its trailing dot', async () => {
  stubFetch({ nameserver: [ns(1, 'ns1.example.com')] }) // no trailing dot
  const el = await mount()
  assert.ok(
    el.querySelector('tbody tr.ns-row .badge.text-bg-warning'),
    'warning badge shown',
  )
})

test('badges what the supervisor reports, and lists failures with no row', async () => {
  stubFetch(
    { nameserver: [ns(1, 'ns1.example.com.'), ns(2, 'ns2.example.com.')] },
    {
      nameservers: [
        {
          name: 'ns1.example.com.',
          state: 'running',
          lastPublish: '2026-08-01T00:00:00.000Z',
        },
      ],
      failures: [
        {
          name: 'ns2.example.com.',
          phase: 'start',
          message: 'DNSSEC: dnssec-keygen not found',
          count: 1,
        },
        {
          name: 'ghost.example.org.',
          phase: 'start',
          message: 'Unknown nameserver type: "nonesuch"',
          count: 1,
        },
      ],
    },
  )
  const el = await mount()
  const rows = [...el.querySelectorAll('tbody tr.ns-row')]

  const running = rows[0].querySelector('.ns-status-running')
  assert.ok(running, 'ns1 shows as running')
  assert.match(running.getAttribute('title'), /Last published 2026-08-01/)

  const failed = rows[1].querySelector('.ns-status-failed')
  assert.equal(failed.getAttribute('title'), 'DNSSEC: dnssec-keygen not found')

  const unlisted = el.querySelector('.ns-failures')
  assert.match(unlisted.textContent, /ghost\.example\.org\./)
  assert.doesNotMatch(
    unlisted.textContent,
    /ns2\.example\.com\./,
    'the one with a row is badged there, not repeated here',
  )
})

test('sends the bearer token, and renders plainly when refused', async () => {
  const calls = stubFetch({ nameserver: [ns(1, 'ns1.example.com.')] }, 401)
  const el = new NsTable()
  el.token = 'jwt-abc'
  document.body.appendChild(el)
  el.gid = 5
  await el._load()
  await el.updateComplete

  const status = calls.find((c) => c.url === '/nt/nameservers/status')
  assert.equal(status.headers?.Authorization, 'Bearer jwt-abc')
  assert.equal(el.querySelectorAll('tbody tr.ns-row').length, 1, 'the table still works')
  assert.equal(el.querySelector('.ns-status-running'), null)
  assert.equal(el.querySelector('.ns-failures'), null)
})

test('a nameserver the supervisor knows nothing about is neither running nor failed', async () => {
  stubFetch({ nameserver: [ns(1, 'remote.example.com.')] })
  const el = await mount()
  const row = el.querySelector('tbody tr.ns-row')
  assert.equal(row.querySelector('.ns-status-running'), null)
  assert.equal(row.querySelector('.ns-status-failed'), null)
  assert.equal(el.querySelector('.ns-failures'), null)
})

test('delete shows an undo toast and undo restores', async () => {
  const store = { nameserver: [ns(1, 'ns1.example.com.'), ns(2, 'ns2.example.com.')] }
  const calls = stubFetch(store)
  const el = await mount()
  assert.equal(el.querySelectorAll('tbody tr.ns-row').length, 2)

  await el._deleteRecord(store.nameserver[0])
  await el.updateComplete
  assert.equal(el.querySelectorAll('tbody tr.ns-row').length, 1)
  assert.match(el._notice.text, /Deleted ns1/)

  await el._undoDelete(el._notice.item)
  await el.updateComplete
  assert.ok(calls.some((c) => c.method === 'PUT' && /\/nameserver\/1/.test(c.url)))
  assert.equal(el.querySelectorAll('tbody tr.ns-row').length, 2)
})

test('show-deleted lists deleted rows with Restore, restore brings them back', async () => {
  const store = {
    nameserver: [ns(1, 'ns1.example.com.'), ns(2, 'old.example.com.', { deleted: true })],
  }
  const calls = stubFetch(store)
  const el = await mount()
  assert.equal(el.querySelectorAll('tbody tr.ns-row').length, 1)

  el._showDeleted = true
  await el._load()
  await el.updateComplete
  assert.equal(el.querySelectorAll('tbody tr.ns-row').length, 1)
  assert.ok(el.querySelector('.ns-restore-btn'))
  assert.equal(el.querySelector('.ns-delete-btn'), null)
  assert.ok(calls.some((c) => /deleted=true/.test(c.url)))

  await el._restoreRecord(store.nameserver[1])
  await el.updateComplete
  assert.equal(store.nameserver[1].deleted, false)
  assert.match(el._notice.text, /Restored/)
  assert.equal(el.querySelector('.nt-undo-btn'), null)
})

test('row click and edit button emit ns-edit; create button emits ns-create', async () => {
  stubFetch({ nameserver: [ns(1, 'ns1.example.com.')] })
  const el = await mount()
  const edits = []
  const creates = []
  el.addEventListener('ns-edit', (e) => edits.push(e.detail))
  el.addEventListener('ns-create', () => creates.push(true))

  el.querySelector('tbody tr.ns-row td').click()
  assert.equal(edits.length, 1)
  assert.equal(edits[0].ns.id, 1)

  el.querySelector('.ns-edit-btn').click()
  assert.equal(edits.length, 2)

  el.querySelector('button.btn-outline-secondary').click() // + Create
  assert.equal(creates.length, 1)
})

test('waits for a group before it loads', async () => {
  const calls = stubFetch({ nameserver: [ns(1, 'ns1.example.com.')] })
  const el = new NsTable()
  document.body.appendChild(el)
  await el.updateComplete
  assert.equal(calls.filter((c) => c.url.includes('/nameserver?')).length, 0)

  el.gid = 5
  await el.updateComplete
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match(calls.find((c) => c.url.includes('/nameserver?')).url, /gid=5/)
})
