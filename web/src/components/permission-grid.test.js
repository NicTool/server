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

await import('./permission-grid.js')

async function mount(props) {
  const el = document.createElement('nt-permission-grid')
  Object.assign(el, props)
  document.body.appendChild(el)
  await el.updateComplete
  return el
}

const box = (el, field) => el.querySelector(`[data-field="${field}"]`)

test('shows the value, and disables what the editor does not hold', async () => {
  const el = await mount({ value: { zone_write: true }, held: { zone_create: true } })
  assert.equal(el.querySelectorAll('input').length, 18)
  assert.equal(box(el, 'zone_write').checked, true)
  assert.equal(box(el, 'zone_write').disabled, true)
  assert.match(box(el, 'zone_write').title, /don't have this permission/)
  assert.equal(box(el, 'zone_create').checked, false)
  assert.equal(box(el, 'zone_create').disabled, false)
})

test('emits the new value on a change', async () => {
  const el = await mount({ value: { zone_write: true } })
  const values = []
  el.addEventListener('permissions-change', (e) => values.push(e.detail.value))
  box(el, 'zone_create').click()
  assert.deepEqual(values, [{ zone_write: true, zone_create: true }])
})

test('readonly disables everything', async () => {
  const el = await mount({ readonly: true })
  assert.equal(el.querySelectorAll('input:not(:disabled)').length, 0)
})
