import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FIELDS,
  describe,
  flatten,
  groupPermissionPayload,
  may,
  refusedFields,
  userPermissionPayload,
} from './permissions.js'

const flat = (...fields) => ({
  ...flatten(),
  ...Object.fromEntries(fields.map((field) => [field, true])),
})

test('flatten turns the nested permissions into the 18 fields', () => {
  const value = flatten({ self_write: true, zone: { create: true, write: false } })
  assert.equal(FIELDS.length, 18)
  assert.deepEqual(Object.keys(value), FIELDS)
  assert.deepEqual(value, flat('self_write', 'zone_create'))
})

test('may needs the permission, and leaves it to the API when unknown', () => {
  assert.equal(may(flat('zone_write'), 'zone_write'), true)
  assert.equal(may(flat('zone_write'), 'zone_delete'), false)
  assert.equal(may({}, 'zone_write'), false)
  assert.equal(may(null, 'zone_write'), true)
})

test('refusedFields names grants and removals the editor lacks', () => {
  const held = flat('zone_write')
  const before = flat('zone_delete')
  assert.deepEqual(refusedFields(before, flat('zone_delete', 'zone_write'), held), [])
  assert.deepEqual(refusedFields(before, flat('zone_write'), held), ['zone_delete'])
  assert.deepEqual(refusedFields(before, flat('zone_write'), null), [])
})

test('describe reads as an action', () => {
  assert.equal(describe('zonerecord_write'), 'edit zone records')
  assert.equal(describe('self_write'), 'edit their own profile')
})

test('a group payload holds only what changed', () => {
  assert.deepEqual(
    groupPermissionPayload(flat('zone_write'), flat('zone_write', 'zone_create')),
    { zone_create: true },
  )
})

test('a user payload', async (t) => {
  const own = (...fields) => ({ inherit: false, permissions: flat(...fields) })
  const inherited = (...fields) => ({ inherit: true, permissions: flat(...fields) })

  await t.test('is empty while they keep the group permissions', () => {
    assert.deepEqual(userPermissionPayload(undefined, inherited('zone_write')), {})
    assert.deepEqual(
      userPermissionPayload(inherited('zone_write'), inherited('zone_write')),
      {},
    )
  })

  await t.test('sends every field for the first permissions of their own', () => {
    const expected = { inherit_group_permissions: false, ...flat('zone_write') }
    assert.deepEqual(userPermissionPayload(undefined, own('zone_write')), expected)
    assert.deepEqual(
      userPermissionPayload(inherited('zone_write'), own('zone_write')),
      expected,
    )
  })

  await t.test('sends only changes after that', () => {
    assert.deepEqual(userPermissionPayload(own('zone_write'), own()), {
      zone_write: false,
    })
  })

  await t.test('returns them to the group', () => {
    assert.deepEqual(userPermissionPayload(own('zone_write'), inherited()), {
      inherit_group_permissions: true,
    })
  })
})
