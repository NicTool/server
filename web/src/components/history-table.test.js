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

const { HistoryTable, entryRdata, when } = await import('./history-table.js')

function entries(count, extra = {}) {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    timestamp: 1767225600 + i,
    uid: 4,
    user: 'Ann Admin',
    action: 'modified',
    object: 'zone_record',
    title: `www${i}`,
    ...extra,
  }))
}

function stubFetch(respond) {
  const calls = []
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, headers: opts.headers })
    const { ok = true, body } = await respond(url)
    return { ok, json: async () => body }
  }
  return calls
}

async function mount(props) {
  const el = new HistoryTable()
  Object.assign(el, props)
  document.body.appendChild(el)
  await el.updateComplete
  await new Promise((resolve) => setTimeout(resolve, 0))
  await el.updateComplete
  return el
}

const cells = (row) => [...row.querySelectorAll('td')].map((td) => td.textContent.trim())

test('entryRdata shows a record the way the records table does', () => {
  assert.equal(
    entryRdata(
      { type: 'A', owner: 'www', ttl: 3600, address: '192.0.2.1' },
      'example.com',
    ),
    '192.0.2.1',
  )
  assert.equal(
    entryRdata(
      { type: 'MX', owner: '', ttl: 3600, exchange: 'mail.example.com.', preference: 10 },
      'example.com',
    ),
    '10 mail.example.com.',
  )
})

test("entryRdata falls back to the stored address when the type can't parse it", () => {
  assert.equal(
    entryRdata(
      { type: 'A', owner: 'www', ttl: 3600, address: 'not-an-ip' },
      'example.com',
    ),
    'not-an-ip',
  )
  assert.equal(entryRdata({ type: 'NOPE', owner: 'www' }, 'example.com'), '')
})

test('when renders a unix timestamp as local time', () => {
  assert.equal(when(0), new Date(0).toLocaleString())
})

test('loads a page of the log with the token and paging appended', async () => {
  const calls = stubFetch(() => ({
    body: { log: entries(1), meta: { pagination: { total: 1 } } },
  }))
  const el = await mount({ token: 'jwt', path: '/log?gid=2' })

  assert.equal(calls[0].url, '/api/log?gid=2&limit=25&offset=0')
  assert.equal(calls[0].headers.Authorization, 'Bearer jwt')
  assert.equal(el.querySelectorAll('.nt-history-row').length, 1)
  assert.equal(el.querySelector('.nt-history-newer'), null, 'one page needs no pager')
})

test('a global row names the object, its target and the details', async () => {
  stubFetch(() => ({
    body: {
      log: entries(1, {
        object: 'zone_record',
        title: 'www',
        target_name: 'Sales',
        description: 'delegated',
      }),
    },
  }))
  const el = await mount({ path: '/log' })

  const [whenCell, who, action, what, details] = cells(
    el.querySelector('.nt-history-row'),
  )
  assert.equal(whenCell, when(1767225600))
  assert.equal(who, 'Ann Admin')
  assert.equal(action, 'modified')
  assert.match(what, /^zone record\s+www → Sales$/)
  assert.equal(details, 'delegated')
})

test('a row without a user name shows the user id', async () => {
  stubFetch(() => ({ body: { log: entries(1, { user: undefined }) } }))
  const el = await mount({ path: '/log' })
  assert.equal(cells(el.querySelector('.nt-history-row'))[1], '#4')
})

test('a zone record row shows the name, type and value', async () => {
  stubFetch(() => ({
    body: {
      log: entries(1, { owner: 'www', type: 'A', ttl: 3600, address: '192.0.2.1' }),
    },
  }))
  const el = await mount({
    path: '/zone_record/log?zid=3',
    kind: 'zone_record',
    zone: 'example.com',
  })

  const headers = [...el.querySelectorAll('th')].map((th) => th.textContent.trim())
  assert.deepEqual(headers, ['When', 'Who', 'Action', 'Name', 'Type', 'Value'])
  assert.deepEqual(cells(el.querySelector('.nt-history-row')).slice(3), [
    'www',
    'A',
    '192.0.2.1',
  ])
})

test('pages older and newer through the log', async () => {
  const calls = stubFetch((url) => {
    const offset = Number(new URL(url, 'http://x').searchParams.get('offset'))
    return {
      body: { log: entries(offset ? 5 : 25), meta: { pagination: { total: 30 } } },
    }
  })
  const el = await mount({ path: '/log' })

  assert.equal(el.querySelector('.nt-history-newer').disabled, true)
  el.querySelector('.nt-history-older').click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await el.updateComplete
  assert.match(calls.at(-1).url, /offset=25$/)
  assert.match(el.textContent, /26–30 of 30/)
  assert.equal(el.querySelector('.nt-history-older').disabled, true)

  el.querySelector('.nt-history-newer').click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match(calls.at(-1).url, /offset=0$/)
})

test('refresh returns to the newest page', async () => {
  const calls = stubFetch(() => ({
    body: { log: entries(25), meta: { pagination: { total: 60 } } },
  }))
  const el = await mount({ path: '/log' })
  el._offset = 50
  await el.refresh()
  assert.match(calls.at(-1).url, /offset=0$/)
})

test("shows the API's error, then a generic one when the request fails", async () => {
  stubFetch(() => ({ ok: false, body: { meta: { msg: 'not permitted' } } }))
  let el = await mount({ path: '/log' })
  assert.equal(el.querySelector('.nt-history-error').textContent.trim(), 'not permitted')

  globalThis.fetch = async () => {
    throw new Error('offline')
  }
  el = await mount({ path: '/log' })
  assert.equal(
    el.querySelector('.nt-history-error').textContent.trim(),
    "The history couldn't be read.",
  )
})

test('says so when nothing is recorded, and loads nothing without a path', async () => {
  const calls = stubFetch(() => ({ body: { log: [] } }))
  let el = await mount({ path: '/log' })
  assert.equal(
    el.querySelector('.nt-history-empty').textContent.trim(),
    'No changes recorded.',
  )

  el = await mount({})
  await el.refresh()
  assert.equal(calls.length, 1)
})
