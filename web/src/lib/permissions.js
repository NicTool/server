const CRUD = ['create', 'write', 'delete']
const VERBS = { create: 'create', write: 'edit', delete: 'delete', delegate: 'delegate' }

export const RESOURCES = [
  { type: 'group', label: 'Groups', actions: CRUD },
  { type: 'user', label: 'Users', actions: CRUD },
  { type: 'zone', label: 'Zones', actions: [...CRUD, 'delegate'] },
  { type: 'zonerecord', label: 'Zone records', actions: [...CRUD, 'delegate'] },
  { type: 'nameserver', label: 'Nameservers', actions: CRUD },
]

export const FIELDS = [
  ...RESOURCES.flatMap(({ type, actions }) =>
    actions.map((action) => `${type}_${action}`),
  ),
  'self_write',
]

/** The API's nested permissions as the flat fields it takes on a POST or PUT. */
export function flatten(permissions) {
  return Object.fromEntries(
    FIELDS.map((field) => {
      if (field === 'self_write') return [field, permissions?.self_write === true]
      const [type, action] = field.split('_')
      return [field, permissions?.[type]?.[action] === true]
    }),
  )
}

/** `held` is null when the user's permissions couldn't be read; the API then decides. */
export function may(held, field) {
  return held === null || held?.[field] === true
}

export function changedFields(before, after) {
  return FIELDS.filter((field) => before[field] !== after[field])
}

/** The changes the API would refuse, as nobody can change a permission they lack. */
export function refusedFields(before, after, held) {
  return changedFields(before, after).filter((field) => !may(held, field))
}

export function describe(field) {
  if (field === 'self_write') return 'edit their own profile'
  const [type, action] = field.split('_')
  return `${VERBS[action]} ${RESOURCES.find((r) => r.type === type).label.toLowerCase()}`
}

const pick = (values, fields) =>
  Object.fromEntries(fields.map((field) => [field, values[field]]))

export function groupPermissionPayload(before, after) {
  return pick(after, changedFields(before, after))
}

/** `was` and `now` are `{ inherit, permissions }`; a new user has no `was`. */
export function userPermissionPayload(was, now) {
  if (now.inherit) {
    return was && !was.inherit ? { inherit_group_permissions: true } : {}
  }
  // the first permissions of their own start from none, so send them all
  if (!was || was.inherit) {
    return { inherit_group_permissions: false, ...pick(now.permissions, FIELDS) }
  }
  return groupPermissionPayload(was.permissions, now.permissions)
}
