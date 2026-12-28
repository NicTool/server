import * as RR from '@nictool/dns-resource-record'

import { Cookie } from './lib/cookie.js'
import {
  escapeHtml,
  fieldToId,
  formatZoneRecordTtl,
  getRdataPreview,
  parseInputValue,
  parseOptionalTtlValue,
} from './lib/format.js'
import {
  DNSSEC_ALGORITHMS,
  NS_TYPES,
  fieldsFor,
  fromRecord,
  publishersFor,
  reconcile,
  toPayload,
  transportsFor,
  validate,
} from './lib/ns-form.js'
import {
  FIELDS,
  describe,
  flatten,
  groupPermissionPayload,
  may,
  refusedFields,
  userPermissionPayload,
} from './lib/permissions.js'
import { parseHumanTime, secondsToHuman } from './lib/time.js'
import { normalizeOwnerForZone } from './lib/zone-name.js'
import './components/zone-records.js'
import './components/zone-table.js'
import './components/group-nav.js'
import './components/history-table.js'
import './components/ns-table.js'
import './components/permission-grid.js'
import './components/user-table.js'

const API_URI = '/api'
const CONFIRM_DELETES_COOKIE = 'nt-confirm-deletes'
let activeZoneRecordContext
let currentUser = null
// What the logged-in user may do, or null when it couldn't be read.
let held = null

function isConfirmDeletesEnabled() {
  // Default ON (confirm) when no cookie set; cookie "0" means skip confirms
  return Cookie.get(CONFIRM_DELETES_COOKIE) !== '0'
}

function initDangerousModeToggle() {
  const toggle = document.getElementById('dangerousModeToggle')
  if (!toggle || toggle.dataset.initialized === 'true') return

  toggle.checked = isConfirmDeletesEnabled()
  toggle.dataset.initialized = 'true'
  toggle.addEventListener('change', () => {
    Cookie.set(CONFIRM_DELETES_COOKIE, toggle.checked ? '1' : '0', { days: 365 })
  })
}

let currentGroupId = null
let rootGroupId = null
let zoneDefaults = {
  ttl: 86400,
  refresh: 16384,
  retry: 900,
  expire: 1048576,
  minimum: 2560,
}

function attachTimeField(inputId, displayId) {
  const input = document.getElementById(inputId)
  const display = document.getElementById(displayId)
  if (!input || !display) return
  if (input.dataset.timeAttached === 'true') {
    // Just update display for new value
    const parsed = parseHumanTime(input.value)
    display.textContent = parsed !== null ? secondsToHuman(parsed) : ''
    return
  }
  input.dataset.timeAttached = 'true'

  const update = () => {
    const parsed = parseHumanTime(input.value)
    display.textContent = parsed !== null ? secondsToHuman(parsed) : ''
  }

  input.addEventListener('blur', () => {
    const parsed = parseHumanTime(input.value)
    if (parsed !== null && !/^\d+$/.test(input.value.trim())) {
      input.value = String(parsed)
    }
    update()
  })
  input.addEventListener('input', update)
  update()
}

function setRRTypePlaceholders(type) {
  if (!RR[type]) return

  const rr = new RR[type](null)
  const canonical = rr.getCanonical()

  const ownerEl = document.getElementById('zrEditOwner')
  if (ownerEl && canonical.owner !== undefined) ownerEl.placeholder = canonical.owner

  for (const field of rr.getRdataFields()) {
    const val = canonical[field]
    if (val === undefined) continue
    const eid = `zrEdit${fieldToId(field)}`
    const el = document.getElementById(eid)
    if (el) {
      el.placeholder = String(val)
      const helpEl = document.getElementById(`zrEdit${rr.ucFirst(field)}Help`)
      if (helpEl && !helpEl.textContent) setHint(helpEl, `e.g. ${val}`)
    }
  }
}

function setZoneRecordModalMode(mode) {
  const title = document.getElementById('zrEditModalLabel')
  const deleteButton = document.getElementById('zrDeleteButton')
  const saveButton = document.getElementById('zrSaveButton')

  if (title)
    title.textContent =
      mode === 'create' ? 'Create Resource Record' : 'Edit Resource Record'
  const canDelete = mode !== 'create' && may(held, 'zonerecord_delete')
  if (deleteButton) deleteButton.style.display = canDelete ? '' : 'none'
  if (saveButton) saveButton.textContent = mode === 'create' ? 'Create' : 'Save'
}

function openCreateZoneRecordModal(zone) {
  const zoneFqdn = `${zone.zone}`.endsWith('.') ? zone.zone : `${zone.zone}.`
  const defaultType = zoneFqdn.endsWith('.arpa.') ? 'PTR' : 'A'
  const rrCtor = RR[defaultType]
  const rr = new rrCtor(null)
  const zr = { zid: zone.id, owner: '', type: defaultType, address: '' }

  activeZoneRecordContext = { zone, mode: 'create', rr }
  setZoneRecordModalMode('create')
  editZoneRecord(zone, zr, rr)
  setRRTypePlaceholders(defaultType)

  const modalEl = document.getElementById('zrEditModal')
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl)
  modal.show()
}

async function copyTextToClipboard(value) {
  const text = `${value ?? ''}`

  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'absolute'
    ta.style.left = '-9999px'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  }
}

const ajax = async (config) => {
  const request = await fetch(config.url, {
    method: config.method,
    mode: 'cors',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${Cookie.get('nt-token')}`,
      ...config.headers,
    },
    body: JSON.stringify(config.payload),
  })
  try {
    let response = await request.json()
    return response
  } catch (error) {
    console.error('Error with fetch:', error)
    // alert error;
  }
}

function onLoad() {
  console.log('onLoad')
  populateZrEditType()
  initZoneRecordModalActions()
  initZoneTable()
  initGroupNav()
  initZoneRecordsComponent()
  initDangerousModeToggle()
  initNsControls()
  initNsTable()
  initUserControls()
  initUserTable()
  initPermissionControls()
  initHistory()
  initDelegationControls()

  if (!Cookie.get('nt-token')) {
    console.log(`Cookie/token not found`)
    showLogin()
    return
  }

  ajax({
    method: 'GET',
    url: `${API_URI}/session`,
  })
    .then((response) => {
      console.log('GET /session response', response)
      console.log(response)
      if (response?.error) {
        switch (response.message) {
          case 'Token expired':
          case 'Token maximum age exceeded':
            Cookie.delete('nt-token')
            showLogin()
            break
          default:
            console.error(response.message)
            break
        }
      }
      if (response?.user?.id) onLoggedIn(response)
    })
    .catch((error) => {
      console.error('Error fetching session:', error)
    })
}

function switchGroup(gid, name) {
  currentGroupId = gid
  const groupNav = document.getElementById('groupNav')
  if (groupNav) groupNav.currentGid = gid
  showZones()
  showNameservers()
  showUsers()
  showHistory()
}

function initGroupNav() {
  const groupNav = document.getElementById('groupNav')
  if (!groupNav || groupNav.dataset.initialized === 'true') return
  groupNav.dataset.initialized = 'true'
  groupNav.addEventListener('group-select', (event) => {
    const { id, name } = event.detail
    if (id === currentGroupId) return
    switchGroup(id, name)
  })
  groupNav.addEventListener('group-edit', (event) => openGroupPane(event.detail.id))
  groupNav.addEventListener('group-create', (event) =>
    openNewGroupPane(event.detail.parentId),
  )
}

// The navbar lives outside #loggedInMain, so it has to be toggled explicitly —
// otherwise the tabs and the Profile/Logout menu sit above the login form.
function setNavVisible(visible) {
  for (const id of ['mainTabs', 'profileMenu']) {
    document.getElementById(id)?.classList.toggle('d-none', !visible)
  }
}

async function onLoggedIn(response) {
  document.getElementById('login_div').style.display = 'none'
  document.getElementById('loggedInMain').style.display = 'block'
  document.getElementById('loggedInMain').classList.add('show')
  setNavVisible(true)

  currentUser = response.user ?? null
  currentGroupId = response.group?.id ?? null
  rootGroupId = currentGroupId

  const groupNav = document.getElementById('groupNav')
  if (groupNav) {
    groupNav.token = Cookie.get('nt-token')
    groupNav.rootGid = currentGroupId
    groupNav.currentGid = currentGroupId
  }

  // Bearer, not bare: on a configured server the configurator routes are closed
  // to anyone without a session.
  fetch('/nt/config', {
    headers: { Authorization: `Bearer ${Cookie.get('nt-token')}` },
  })
    .then((r) => (r.ok ? r.json() : {}))
    .then((cfg) => {
      if (cfg?.zone) zoneDefaults = { ...zoneDefaults, ...cfg.zone }
      // Which store decides whether interval 0 is a working configuration.
      storeType = cfg?.store?.type ?? null
    })
    .catch(() => {})

  // first, so no table flashes buttons this user can't use
  await refreshCurrentUser()
  showNameservers()
  showZones()
  showUsers()
  showHistory()
}

function onLoggedOut() {
  document.getElementById('loggedInMain').style.display = 'none'
  document.getElementById('login_div').style.display = 'block'
  setNavVisible(false)
}

// A store with no users can't be logged into, so the API lets the first
// visitor create an admin instead.
async function showLogin() {
  const response = await ajax({ method: 'GET', url: `${API_URI}/setup` }).catch(
    () => null,
  )
  const form = response?.setup?.needed ? 'setup_div' : 'login_div'
  document.getElementById(form).style.display = 'block'
}

async function createFirstAdmin() {
  const value = (id) => document.getElementById(id).value
  const errors = document.getElementById('setupErrors')
  const username = value('setupUsername').trim()
  const password = value('setupPassword')
  if (password !== value('setupPasswordConfirm')) {
    errors.textContent = "The passwords don't match."
    return
  }

  const button = document.getElementById('setup_form_submit')
  button.disabled = true
  errors.textContent = ''
  try {
    const created = await ajax({
      method: 'POST',
      url: `${API_URI}/setup`,
      payload: { username, email: value('setupEmail').trim(), password },
    })
    if (!created?.user) {
      errors.textContent = created?.message ?? 'Creating the administrator failed.'
      return
    }

    document.getElementById('setup_div').style.display = 'none'
    const login = await ajax({
      method: 'POST',
      url: `${API_URI}/session`,
      payload: { username: `${username}@${created.group.name}`, password },
    })
    if (!login?.session) {
      document.getElementById('login_div').style.display = 'block'
      return
    }
    Cookie.set('nt-token', login.session.token, { days: 1 })
    onLoggedIn(login)
  } catch (err) {
    errors.textContent = err.message
  } finally {
    button.disabled = false
  }
}

const ZONE_SUBGROUPS_COOKIE = 'nt-zone-include-subgroups'

async function attemptLogin() {
  const username = document.getElementById('username').value.trim()
  const password = document.getElementById('password').value
  if (!username || !password) return

  const errors = document.getElementById('loginErrors')
  const button = document.getElementById('login_form_submit')
  button.disabled = true
  errors.textContent = ''
  try {
    const response = await ajax({
      method: 'POST',
      url: `${API_URI}/session`,
      payload: { username, password },
    })
    if (!response?.session) {
      errors.textContent = response?.message ?? 'Login failed.'
      return
    }
    Cookie.set('nt-token', response.session.token, { days: 1 })
    onLoggedIn(response)
  } catch {
    errors.textContent = 'Login failed: the server could not be reached.'
  } finally {
    button.disabled = false
  }
}

function attemptLogout() {
  console.log('attempting logout')
  ajax({
    method: 'DELETE',
    url: `${API_URI}/session`,
  })
    .then((response) => {
      // console.log('logout response', response);
      if (response) {
        Cookie.delete('nt-token')
        onLoggedOut()
      }
    })
    .catch((error) => {
      console.error('Error logging out:', error)
      // alert('Logout failed. Please try again.');
    })

  return false
}

function showNameservers() {
  const el = document.getElementById('nsTable')
  if (!el) return
  el.token = Cookie.get('nt-token')
  el.confirmDeletes = isConfirmDeletesEnabled()
  if (el.gid === currentGroupId) el.refresh()
  else el.gid = currentGroupId
}

function initNsTable() {
  const el = document.getElementById('nsTable')
  if (!el || el.dataset.initialized === 'true') return
  el.dataset.initialized = 'true'
  el.addEventListener('ns-create', () => openNsPane(null))
  el.addEventListener('ns-edit', (event) => openNsPane(event.detail.ns))
}

let activeNsContext = null
let nsForm = null

const nsEl = (id) => document.getElementById(id)

/** Which store the API is on, so the form can warn about event mode. */
let storeType = null

function openNsPane(ns) {
  activeNsContext = ns ? { mode: 'edit', ns } : { mode: 'create' }
  nsForm = fromRecord(ns)

  nsEl('nsEditPaneLabel').textContent = ns ? 'Edit Nameserver' : 'Create Nameserver'
  nsEl('nsEditSaveBtn').textContent = ns ? 'Save' : 'Create'

  fillSelect(nsEl('nsEditType'), NS_TYPES)
  renderNsForm()
  bootstrap.Modal.getOrCreateInstance(nsEl('nsEditPane')).show()
}

function fillSelect(select, options) {
  select.innerHTML = ''
  for (const opt of options) {
    const el = document.createElement('option')
    el.value = opt.value
    el.textContent = opt.label ?? opt.value
    select.appendChild(el)
  }
}

/**
 * Redraw from nsForm. Every change reconciles first, so a publisher the newly
 * chosen type cannot read is replaced rather than left selected — the
 * supervisor would refuse it at start(), long after the operator left.
 */
function renderNsForm() {
  nsForm = reconcile(nsForm)
  const fields = fieldsFor(nsForm)
  const nsType = NS_TYPES.find((t) => t.value === nsForm.type)

  nsEl('nsEditName').value = nsForm.name
  nsEl('nsEditTtl').value = nsForm.ttl
  nsEl('nsEditAddress').value = nsForm.address
  nsEl('nsEditAddress6').value = nsForm.address6
  nsEl('nsEditDescription').value = nsForm.description
  nsEl('nsEditDnssec').checked = Boolean(nsForm.dnssec?.enabled)
  if (!nsEl('nsDsAlgorithm').options.length) {
    fillSelect(
      nsEl('nsDsAlgorithm'),
      DNSSEC_ALGORITHMS.map((value) => ({ value })),
    )
  }
  nsEl('nsDsAlgorithm').value = nsForm.dnssec.algorithm
  nsEl('nsDsNsec3').checked = Boolean(nsForm.dnssec.nsec3)
  nsEl('nsDsKeyset').value = nsForm.dnssec.keyset

  nsEl('nsEditType').value = nsForm.type
  nsEl('nsEditTypeHelp').textContent =
    nsType.serves === 'in-process'
      ? 'Answers queries from this process.'
      : 'Runs elsewhere; NicTool produces what it reads.'

  fillSelect(nsEl('nsEditPublisher'), publishersFor(nsForm.type))
  nsEl('nsEditPublisher').value = nsForm.publisherType
  nsEl('nsEditPublisherHelp').textContent = fields.config
    ? `Writes zone files and ${fields.config}.`
    : ''

  fillSelect(nsEl('nsEditTransport'), transportsFor(nsForm.type))
  nsEl('nsEditTransport').value = nsForm.transportType
  nsEl('nsEditTransportHelp').textContent =
    nsForm.transportType === 'pull'
      ? 'NicTool sends nothing; this server collects on its own schedule.'
      : ''

  showFields('nsEditPublisherFields', fields.publisher)
  showFields('nsEditTransportFields', fields.transport)
  nsEl('nsPubConfigName').textContent = fields.config ?? 'the server config'

  nsEl('nsPubPath').value = nsForm.publisher.path
  nsEl('nsPubWriteConfig').checked = nsForm.publisher.writeConfig
  nsEl('nsPubCompile').checked = nsForm.publisher.compile
  nsEl('nsPubDsn').value = nsForm.publisher.dsn
  nsEl('nsPubDomainType').value = nsForm.publisher.domainType
  nsEl('nsPubAddress').value = nsForm.publisher.address
  nsEl('nsPubPassword').value = nsForm.publisher.password
  nsEl('nsPubKeyPrefix').value = nsForm.publisher.keyPrefix

  nsEl('nsTrRemote').value = nsForm.transport.remote
  nsEl('nsTrSshKey').value = nsForm.transport.sshKey
  nsEl('nsTrNotify').value = nsForm.transport.notify
  nsEl('nsTrTsigKey').value = nsForm.transport.tsigKey
  nsEl('nsTrPullSource').value = nsForm.transport.pullSource
  nsEl('nsTrInterval').value = nsForm.transport.interval
  nsEl('nsTrCooldown').value = nsForm.transport.cooldown

  nsEl('nsEditListenSection').classList.toggle('d-none', !fields.listen)
  if (fields.listen) renderListenRows()

  renderDnssec(fields.dnssec)

  renderNsMessages()
}

/**
 * DNSSEC looks different per nameserver type, so say which it is. bind/nsd/coredns are
 * signed here and need somewhere to keep keys; knot and powerdns sign for
 * themselves and manage their own, so a key directory would be a lie.
 */
function renderDnssec(dnssec) {
  const checkbox = nsEl('nsEditDnssec')
  checkbox.disabled = !dnssec.available
  if (!dnssec.available) checkbox.checked = false

  const on = dnssec.available && checkbox.checked
  nsEl('nsEditDnssecFields').classList.toggle('d-none', !on)
  for (const el of nsEl('nsEditDnssecFields').querySelectorAll(
    '[data-dnssec="keyset"]',
  )) {
    el.classList.toggle('d-none', dnssec.strategy !== 'signer')
  }

  nsEl('nsEditDnssecHelp').textContent = !dnssec.available
    ? `Not available: ${dnssec.reason}.`
    : dnssec.strategy === 'signer'
      ? 'Zone files are signed here with dnssec-signzone before delivery.'
      : 'This server signs its own zones; NicTool writes the policy into its config.'
}

function showFields(containerId, wanted) {
  for (const el of nsEl(containerId).querySelectorAll('[data-field]')) {
    el.classList.toggle('d-none', !wanted.includes(el.dataset.field))
  }
}

function renderListenRows() {
  const body = nsEl('nsEditListenBody')
  body.innerHTML = ''

  nsForm.listen.forEach((row, index) => {
    const tr = document.createElement('tr')

    const address = document.createElement('input')
    address.type = 'text'
    address.className = 'form-control form-control-sm'
    address.value = row.address
    address.placeholder = '127.0.0.1'
    address.addEventListener('input', () => {
      nsForm.listen[index].address = address.value
      renderNsMessages()
    })

    const port = document.createElement('input')
    port.type = 'number'
    port.className = 'form-control form-control-sm'
    port.value = row.port
    port.min = 1
    port.max = 65535
    port.addEventListener('input', () => {
      nsForm.listen[index].port = port.value
      renderNsMessages()
    })

    const proto = document.createElement('select')
    proto.className = 'form-select form-select-sm'
    for (const value of ['udp', 'tcp']) {
      const opt = document.createElement('option')
      opt.value = value
      opt.textContent = value
      if (row.proto === value) opt.selected = true
      proto.appendChild(opt)
    }
    proto.addEventListener('change', () => {
      nsForm.listen[index].proto = proto.value
    })

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'btn btn-sm btn-outline-danger'
    remove.textContent = '\u00d7'
    remove.title = 'Remove'
    remove.addEventListener('click', () => {
      nsForm.listen.splice(index, 1)
      renderListenRows()
      renderNsMessages()
    })

    for (const [child, cls] of [
      [address, ''],
      [port, ''],
      [proto, ''],
      [remove, 'text-end'],
    ]) {
      const td = document.createElement('td')
      if (cls) td.className = cls
      td.appendChild(child)
      tr.appendChild(td)
    }
    body.appendChild(tr)
  })
}

function renderNsMessages() {
  readNsForm()
  const { errors, warnings } = validate(nsForm, { storeType })

  const errorBox = nsEl('nsEditErrors')
  errorBox.classList.toggle('d-none', errors.length === 0)
  errorBox.replaceChildren(...errors.map(asListItem))

  const warnBox = nsEl('nsEditWarnings')
  warnBox.classList.toggle('d-none', warnings.length === 0)
  warnBox.replaceChildren(...warnings.map(asListItem))

  nsEl('nsEditSaveBtn').disabled = errors.length > 0
}

function asListItem(text) {
  const div = document.createElement('div')
  div.textContent = text
  return div
}

/** Pull the inputs back into nsForm, without redrawing. */
function readNsForm() {
  nsForm.name = nsEl('nsEditName').value
  nsForm.ttl = nsEl('nsEditTtl').value
  nsForm.address = nsEl('nsEditAddress').value
  nsForm.address6 = nsEl('nsEditAddress6').value
  nsForm.description = nsEl('nsEditDescription').value
  nsForm.dnssec = {
    enabled: nsEl('nsEditDnssec').checked,
    algorithm: nsEl('nsDsAlgorithm').value,
    nsec3: nsEl('nsDsNsec3').checked,
    keyset: nsEl('nsDsKeyset').value,
  }

  nsForm.publisher = {
    ...nsForm.publisher,
    path: nsEl('nsPubPath').value,
    writeConfig: nsEl('nsPubWriteConfig').checked,
    compile: nsEl('nsPubCompile').checked,
    dsn: nsEl('nsPubDsn').value,
    domainType: nsEl('nsPubDomainType').value,
    address: nsEl('nsPubAddress').value,
    password: nsEl('nsPubPassword').value,
    keyPrefix: nsEl('nsPubKeyPrefix').value,
  }
  nsForm.transport = {
    ...nsForm.transport,
    remote: nsEl('nsTrRemote').value,
    sshKey: nsEl('nsTrSshKey').value,
    notify: nsEl('nsTrNotify').value,
    tsigKey: nsEl('nsTrTsigKey').value,
    pullSource: nsEl('nsTrPullSource').value,
    interval: nsEl('nsTrInterval').value,
    cooldown: nsEl('nsTrCooldown').value,
  }
}

function initNsControls() {
  const saveBtn = nsEl('nsEditSaveBtn')
  if (!saveBtn || saveBtn.dataset.initialized === 'true') return
  saveBtn.dataset.initialized = 'true'

  // Changing any of these can change which fields apply, so they redraw.
  for (const id of ['nsEditType', 'nsEditPublisher', 'nsEditTransport']) {
    nsEl(id).addEventListener('change', () => {
      readNsForm()
      nsForm[
        { nsEditType: 'type', nsEditPublisher: 'publisherType' }[id] ?? 'transportType'
      ] = nsEl(id).value
      renderNsForm()
    })
  }

  // The rest only affect validity.
  for (const id of [
    'nsEditName',
    'nsEditTtl',
    'nsEditAddress',
    'nsPubPath',
    'nsPubDsn',
    'nsPubAddress',
    'nsTrRemote',
    'nsTrNotify',
    'nsTrTsigKey',
    'nsTrInterval',
  ]) {
    nsEl(id).addEventListener('input', renderNsMessages)
  }
  nsEl('nsEditDnssec').addEventListener('change', () => {
    readNsForm()
    renderNsForm()
  })
  for (const id of ['nsPubDomainType', 'nsDsAlgorithm', 'nsDsNsec3']) {
    nsEl(id).addEventListener('change', renderNsMessages)
  }
  nsEl('nsDsKeyset').addEventListener('input', renderNsMessages)

  nsEl('nsEditAddListen').addEventListener('click', () => {
    nsForm.listen.push({ address: '127.0.0.1', port: 53, proto: 'udp' })
    renderListenRows()
    renderNsMessages()
  })

  saveBtn.addEventListener('click', async () => {
    const ctx = activeNsContext
    if (!ctx) return

    readNsForm()
    const { errors } = validate(nsForm, { storeType })
    if (errors.length) return renderNsMessages()

    const payload = toPayload(nsForm)
    if (ctx.mode === 'create') payload.gid = currentGroupId

    const method = ctx.mode === 'create' ? 'POST' : 'PUT'
    const url =
      ctx.mode === 'create'
        ? `${API_URI}/nameserver`
        : `${API_URI}/nameserver/${ctx.ns.id}`

    saveBtn.disabled = true
    try {
      const response = await ajax({ method, url, payload })
      if (!response || response?.error) {
        const box = nsEl('nsEditErrors')
        box.classList.remove('d-none')
        box.replaceChildren(asListItem(response?.message ?? 'Save failed.'))
        return
      }
      bootstrap.Modal.getOrCreateInstance(nsEl('nsEditPane')).hide()
      showNameservers()
    } catch (err) {
      console.error('NS save failed:', err)
      const box = nsEl('nsEditErrors')
      box.classList.remove('d-none')
      box.replaceChildren(asListItem('Save failed due to a network error.'))
    } finally {
      saveBtn.disabled = false
    }
  })
}

function showUsers() {
  const el = document.getElementById('userTable')
  if (!el) return
  el.token = Cookie.get('nt-token')
  el.confirmDeletes = isConfirmDeletesEnabled()
  if (el.gid === currentGroupId) el.refresh()
  else el.gid = currentGroupId
}

function initUserTable() {
  const el = document.getElementById('userTable')
  if (!el || el.dataset.initialized === 'true') return
  el.dataset.initialized = 'true'
  el.addEventListener('user-create', () => editUser(null))
  el.addEventListener('user-edit', (event) => editUser(event.detail.user))
}

let activeUserContext = null

// The session holds the user as they logged in, and on mysql without is_admin.
async function refreshCurrentUser() {
  const user = await fetchUser(currentUser.id)
  if (user) currentUser = { ...currentUser, ...user }
  held = user ? flatten(user.permissions) : null

  for (const id of ['zoneTable', 'nsTable', 'userTable', 'zoneRecordsComponent']) {
    const el = document.getElementById(id)
    if (el) el.permissions = held
  }
  const userTable = document.getElementById('userTable')
  if (userTable) userTable.selfId = currentUser.id
  const groupNav = document.getElementById('groupNav')
  if (groupNav) {
    groupNav.canEdit = may(held, 'group_write')
    groupNav.canCreate = may(held, 'group_create')
  }
}

async function fetchUser(id) {
  const url = `${API_URI}/user/${id}`
  const response = await ajax({ method: 'GET', url }).catch(() => null)
  return response?.user?.[0]
}

async function fetchGroup(id) {
  const url = `${API_URI}/group/${id}`
  const response = await ajax({ method: 'GET', url }).catch(() => null)
  return [response?.group].flat()[0]
}

async function openProfile() {
  await refreshCurrentUser()
  openUserPane(currentUser, await fetchGroup(rootGroupId))
}

async function editUser(user) {
  const [fresh, group] = await Promise.all([
    user ? fetchUser(user.id) : null,
    fetchGroup(currentGroupId),
    refreshCurrentUser(),
  ])
  openUserPane(fresh ?? user, group)
}

function openUserPane(user, group) {
  activeUserContext = user ? { mode: 'edit', user } : { mode: 'create' }
  const isCreate = !user
  document.getElementById('userEditPaneLabel').textContent = isCreate
    ? 'Create User'
    : 'Edit User'
  document.getElementById('userEditUsername').value = user?.username ?? ''
  document.getElementById('userEditFirstName').value = user?.first_name ?? ''
  document.getElementById('userEditLastName').value = user?.last_name ?? ''
  document.getElementById('userEditEmail').value = user?.email ?? ''
  document.getElementById('userEditPassword').value = ''
  document.getElementById('userEditCurrentPassword').value = ''
  document
    .getElementById('userEditCurrentPasswordGroup')
    .classList.toggle('d-none', isCreate || currentUser?.is_admin === true)
  document.getElementById('userEditIsAdmin').checked = user?.is_admin ?? false
  document.getElementById('userEditSaveBtn').textContent = isCreate ? 'Create' : 'Save'

  const self = user?.id === currentUser?.id
  const editable = !self || may(held, 'self_write')
  for (const input of document.querySelectorAll('#userEditPane .form-floating input')) {
    input.disabled = !editable
  }
  document.getElementById('userEditIsAdmin').disabled = currentUser?.is_admin !== true
  const saveBtn = document.getElementById('userEditSaveBtn')
  saveBtn.disabled = false
  saveBtn.classList.toggle('d-none', !editable)
  showUserPermissions(user, group, self)
  bootstrap.Modal.getOrCreateInstance(document.getElementById('userEditPane')).show()
}

let userPermissions = null

function showUserPermissions(user, group, readonly) {
  const section = document.getElementById('userEditPermissionsGroup')
  section.classList.toggle('d-none', !group)
  userPermissions = null
  if (!group) return

  const fromGroup = flatten(group.permissions)
  const inherit = user?.inherit_group_permissions !== false
  const was = user && {
    inherit,
    permissions: inherit ? fromGroup : flatten(user.permissions),
  }
  userPermissions = {
    fromGroup,
    was,
    now: { inherit, permissions: was?.permissions ?? fromGroup },
    readonly,
  }
  renderUserPermissions()
}

function refusedByUser() {
  if (!userPermissions) return []
  const { was, now } = userPermissions
  return refusedFields(was?.permissions ?? flatten(), now.permissions, held)
}

function renderUserPermissions() {
  const { now, readonly } = userPermissions
  const inherit = document.getElementById('userEditInherit')
  inherit.checked = now.inherit
  inherit.disabled = readonly

  const grid = document.getElementById('userEditPermissions')
  grid.value = now.permissions
  grid.held = held
  grid.readonly = readonly || now.inherit

  const refused = refusedByUser()
  const warning = document.getElementById('userEditRefused')
  warning.classList.toggle('d-none', refused.length === 0)
  warning.textContent = `This changes permissions you don't have: ${refused.map(describe).join(', ')}.`
  document.getElementById('userEditSaveBtn').disabled = refused.length > 0
}

let activeGroup = null

async function openGroupPane(id) {
  await refreshCurrentUser()
  const [group, listed] = await Promise.all([
    fetchGroup(id),
    ajax({ method: 'GET', url: `${API_URI}/nameserver` }).catch(() => null),
  ])
  if (!group) {
    alert("Couldn't load that group.")
    return
  }

  const permissions = flatten(group.permissions)
  const usable = (group.permissions?.nameserver?.usable ?? []).map(Number)
  activeGroup = { id, parentId: group.parent_gid, name: group.name, permissions, usable }
  showGroupPane('Edit Group', permissions, listed?.nameserver, usable)
}

/** A new subgroup starts with what it can be given of its parent's permissions. */
async function openNewGroupPane(parentId) {
  await refreshCurrentUser()
  const [parent, listed] = await Promise.all([
    fetchGroup(parentId),
    ajax({ method: 'GET', url: `${API_URI}/nameserver` }).catch(() => null),
  ])
  const fromParent = flatten(parent?.permissions)
  const permissions = Object.fromEntries(
    FIELDS.map((field) => [field, fromParent[field] && may(held, field)]),
  )
  activeGroup = { id: null, parentId, name: '', permissions: flatten({}), usable: [] }
  showGroupPane(
    `New subgroup of ${parent?.name ?? `#${parentId}`}`,
    permissions,
    listed?.nameserver,
    [],
  )
}

function showGroupPane(title, permissions, nameservers, usable) {
  document.getElementById('groupEditPaneLabel').textContent = title
  document.getElementById('groupEditErrors').classList.add('d-none')
  document.getElementById('groupEditName').value = activeGroup.name
  document
    .getElementById('groupEditDeleteBtn')
    .classList.toggle('d-none', activeGroup.id === null || !may(held, 'group_delete'))
  const grid = document.getElementById('groupEditPermissions')
  grid.value = permissions
  grid.held = held
  renderUsableNameservers(nameservers, usable)
  bootstrap.Modal.getOrCreateInstance(document.getElementById('groupEditPane')).show()
}

function renderUsableNameservers(nameservers, usable) {
  const list = document.getElementById('groupEditNameservers')
  if (!nameservers) {
    list.textContent = "Couldn't load the nameservers."
    return
  }

  const unseen = usable.filter((id) => !nameservers.some((ns) => ns.id === id))
  const choices = [
    ...nameservers.toSorted((a, b) => a.name.localeCompare(b.name)),
    ...unseen.map((id) => ({ id, name: `#${id} (not visible to you)` })),
  ]
  if (choices.length === 0) list.textContent = 'No nameservers.'
  else {
    list.replaceChildren(
      ...choices.map((ns) => usableCheckbox(ns, usable.includes(ns.id))),
    )
  }
}

function usableCheckbox(ns, checked) {
  const label = document.createElement('label')
  label.className = 'form-check'
  const input = document.createElement('input')
  Object.assign(input, { type: 'checkbox', className: 'form-check-input', checked })
  input.dataset.nsId = ns.id
  label.append(input, ns.name)
  return label
}

function groupPayload() {
  const grid = document.getElementById('groupEditPermissions')
  const payload = groupPermissionPayload(activeGroup.permissions, grid.value)
  if (activeGroup.id === null) payload.parent_gid = activeGroup.parentId
  const name = document.getElementById('groupEditName').value.trim()
  if (name !== activeGroup.name) payload.name = name

  const boxes = [...document.querySelectorAll('#groupEditNameservers input')]
  const usable = boxes.filter((box) => box.checked).map((box) => Number(box.dataset.nsId))
  const same =
    usable.length === activeGroup.usable.length &&
    usable.every((id) => activeGroup.usable.includes(id))
  if (boxes.length > 0 && !same) payload.usable_ns = usable
  return payload
}

async function saveGroup() {
  const errors = document.getElementById('groupEditErrors')
  const saveBtn = document.getElementById('groupEditSaveBtn')
  const { id, parentId } = activeGroup
  saveBtn.disabled = true
  try {
    const response =
      id === null
        ? await ajax({ method: 'POST', url: `${API_URI}/group`, payload: groupPayload() })
        : await ajax({
            method: 'PUT',
            url: `${API_URI}/group/${id}`,
            payload: groupPayload(),
          })
    if (!response || response.error) {
      errors.textContent = response?.message ?? 'Save failed.'
      errors.classList.remove('d-none')
      return
    }
    bootstrap.Modal.getOrCreateInstance(document.getElementById('groupEditPane')).hide()
    const groupNav = document.getElementById('groupNav')
    if (id === null) groupNav?.refreshChildren(parentId)
    else groupNav?.refreshGroup(id)
    showUsers()
  } catch (err) {
    console.error('Group save failed:', err)
    errors.textContent = 'Save failed due to a network error.'
    errors.classList.remove('d-none')
  } finally {
    saveBtn.disabled = false
  }
}

function initPermissionControls() {
  const inherit = document.getElementById('userEditInherit')
  if (!inherit || inherit.dataset.initialized === 'true') return
  inherit.dataset.initialized = 'true'

  inherit.addEventListener('change', () => {
    const { now, fromGroup } = userPermissions
    now.inherit = inherit.checked
    if (now.inherit) now.permissions = fromGroup
    renderUserPermissions()
  })
  document
    .getElementById('userEditPermissions')
    .addEventListener('permissions-change', (event) => {
      userPermissions.now.permissions = event.detail.value
      renderUserPermissions()
    })
  document.getElementById('groupEditSaveBtn').addEventListener('click', saveGroup)
  document.getElementById('groupEditDeleteBtn').addEventListener('click', deleteGroup)
}

async function deleteGroup() {
  const { id, parentId, name } = activeGroup
  if (!confirm(`Delete group ${name}?`)) return
  const errors = document.getElementById('groupEditErrors')
  const response = await ajax({ method: 'DELETE', url: `${API_URI}/group/${id}` }).catch(
    () => null,
  )
  if (!response || response.error) {
    errors.textContent = response?.message ?? 'Delete failed.'
    errors.classList.remove('d-none')
    return
  }
  bootstrap.Modal.getOrCreateInstance(document.getElementById('groupEditPane')).hide()
  await document.getElementById('groupNav')?.refreshChildren(parentId)
  if (currentGroupId === id) switchGroup(parentId)
}

function initUserControls() {
  const pwField = document.getElementById('userEditPassword')
  const hintsEl = document.getElementById('userPasswordHints')
  if (pwField && hintsEl && !pwField.dataset.hintsInitialized) {
    pwField.dataset.hintsInitialized = 'true'
    const checkHint = (id, ok) => {
      const el = document.getElementById(id)
      if (!el) return
      el.className = ok ? 'text-success' : 'text-danger'
      el.textContent = `${ok ? '✓' : '✗'} ${el.dataset.msg}`
    }
    pwField.addEventListener('input', () => {
      const v = pwField.value
      if (!v) {
        hintsEl.classList.add('d-none')
        return
      }
      hintsEl.classList.remove('d-none')
      checkHint('pwHintLength', v.length >= 8)
      checkHint('pwHintUpper', (v.match(/[A-Z]/g) ?? []).length >= 2)
      checkHint('pwHintLower', (v.match(/[a-z]/g) ?? []).length >= 2)
      checkHint('pwHintNumber', (v.match(/[0-9]/g) ?? []).length >= 2)
      checkHint('pwHintSpecial', (v.match(/[^a-zA-Z0-9]/g) ?? []).length >= 2)
      const vl = v.toLowerCase()
      checkHint(
        'pwHintBanned',
        !['password', 'abc', '123', 'asdf'].some((s) => vl.includes(s)),
      )
    })
  }

  const saveBtn = document.getElementById('userEditSaveBtn')
  if (saveBtn && !saveBtn.dataset.initialized) {
    saveBtn.dataset.initialized = 'true'
    saveBtn.addEventListener('click', async () => {
      const ctx = activeUserContext
      if (!ctx) return

      const username = document.getElementById('userEditUsername').value.trim()
      if (!username) {
        alert('Username is required.')
        return
      }

      const payload = { username }
      const isAdmin = document.getElementById('userEditIsAdmin').checked
      if (isAdmin !== (ctx.user?.is_admin ?? false)) payload.is_admin = isAdmin
      const firstName = document.getElementById('userEditFirstName').value.trim()
      const lastName = document.getElementById('userEditLastName').value.trim()
      const email = document.getElementById('userEditEmail').value.trim()
      const password = document.getElementById('userEditPassword').value
      if (firstName) payload.first_name = firstName
      if (lastName) payload.last_name = lastName
      if (email) payload.email = email
      const currentPassword = document.getElementById('userEditCurrentPassword').value
      if (password) {
        payload.password = password
        if (currentPassword) payload.current_password = currentPassword
      }
      if (userPermissions && !userPermissions.readonly) {
        const { was, now } = userPermissions
        Object.assign(payload, userPermissionPayload(was, now))
      }
      if (ctx.mode === 'create') payload.gid = currentGroupId

      const method = ctx.mode === 'create' ? 'POST' : 'PUT'
      const url =
        ctx.mode === 'create' ? `${API_URI}/user` : `${API_URI}/user/${ctx.user.id}`

      saveBtn.disabled = true
      try {
        const response = await ajax({ method, url, payload })
        if (!response || response?.error) {
          alert(response?.message ?? 'Save failed. See console for details.')
          return
        }
        bootstrap.Modal.getOrCreateInstance(
          document.getElementById('userEditPane'),
        ).hide()
        showUsers()
      } catch (err) {
        console.error('User save failed:', err)
        alert('Save failed due to a network error.')
      } finally {
        saveBtn.disabled = false
      }
    })
  }
}

function showZones() {
  const el = document.getElementById('zoneTable')
  if (!el) return
  el.token = Cookie.get('nt-token')
  el.confirmDeletes = isConfirmDeletesEnabled()
  el.includeSubgroups = Cookie.get(ZONE_SUBGROUPS_COOKIE) === '1'
  if (el.gid === currentGroupId) el.refresh()
  else el.gid = currentGroupId
}

function refreshZones() {
  document.getElementById('zoneTable')?.refresh()
}

function initZoneTable() {
  const el = document.getElementById('zoneTable')
  if (!el || el.dataset.initialized === 'true') return
  el.dataset.initialized = 'true'
  el.addEventListener('zone-open-records', (e) => openZoneRecordsModal(e.detail.zone))
  el.addEventListener('zone-create', () => openCreateZoneModal())
  el.addEventListener('zone-edit', (e) => openEditZoneModal(e.detail.zone))
  el.addEventListener('zone-add-record', (e) => openCreateZoneRecordModal(e.detail.zone))
  el.addEventListener('zone-delegate', (e) =>
    openDelegationPane('ZONE', e.detail.zone.id, e.detail.zone.zone),
  )
  el.addEventListener('subgroups-change', (e) => {
    Cookie.set(ZONE_SUBGROUPS_COOKIE, e.detail.value ? '1' : '0', { days: 365 })
  })
}

function openZoneRecordsModal(zone) {
  const modalEl = document.getElementById('zoneRecordsModal')
  const component = document.getElementById('zoneRecordsComponent')
  if (!modalEl || !component) return

  const titleEl = document.getElementById('zoneRecordsModalLabel')
  if (titleEl) titleEl.textContent = `${zone.zone} — records`

  component.token = Cookie.get('nt-token')
  component.confirmDeletes = isConfirmDeletesEnabled()
  component.zone = zone
  showZoneHistory(zone, false)

  bootstrap.Modal.getOrCreateInstance(modalEl).show()
}

function refreshZoneRecordsComponent() {
  const component = document.getElementById('zoneRecordsComponent')
  if (component?.zone) component.refresh()
}

function initZoneRecordsComponent() {
  const component = document.getElementById('zoneRecordsComponent')
  if (!component || component.dataset.initialized === 'true') return
  component.dataset.initialized = 'true'

  component.addEventListener('zr-create', (event) => {
    openCreateZoneRecordModal(event.detail.zone)
  })

  component.addEventListener('zr-delegate', (event) => {
    const { zr } = event.detail
    openDelegationPane('ZONERECORD', zr.id, `${zr.owner} ${zr.type}`)
  })

  component.addEventListener('zr-edit', (event) => {
    const { zone, zr } = event.detail
    const rrCtor = RR[zr.type]
    const rr = rrCtor ? new rrCtor(null) : null
    activeZoneRecordContext = { zone, zr, mode: 'edit' }
    setZoneRecordModalMode('edit')
    editZoneRecord(zone, zr, rr)
    bootstrap.Modal.getOrCreateInstance(document.getElementById('zrEditModal')).show()
  })
}

function openCreateZoneModal() {
  const textFields = ['zoneCreateZone', 'zoneCreateDescription', 'zoneCreateMailaddr']
  for (const id of textFields) {
    const el = document.getElementById(id)
    if (el) el.value = ''
  }

  const timeFields = ['Ttl', 'Minimum', 'Refresh', 'Retry', 'Expire']
  const defaultKeys = {
    Ttl: 'ttl',
    Minimum: 'minimum',
    Refresh: 'refresh',
    Retry: 'retry',
    Expire: 'expire',
  }
  for (const f of timeFields) {
    const el = document.getElementById(`zoneCreate${f}`)
    if (el) {
      el.value = String(zoneDefaults[defaultKeys[f]] ?? '')
      const disp = document.getElementById(`zoneCreate${f}Display`)
      if (disp) disp.textContent = secondsToHuman(el.value)
    }
    attachTimeField(`zoneCreate${f}`, `zoneCreate${f}Display`)
  }

  const zoneInput = document.getElementById('zoneCreateZone')
  const mailaddrInput = document.getElementById('zoneCreateMailaddr')
  if (zoneInput && mailaddrInput && !zoneInput.dataset.blurInitialized) {
    zoneInput.dataset.blurInitialized = 'true'
    zoneInput.addEventListener('blur', () => {
      if (mailaddrInput.value.trim() !== '') return
      const z = zoneInput.value.trim().replace(/\.$/, '')
      if (z) mailaddrInput.value = `hostmaster.${z}`
    })
  }

  initZoneCreateActions()

  const modalEl = document.getElementById('zoneCreateModal')
  bootstrap.Modal.getOrCreateInstance(modalEl).show()
}

function initZoneCreateActions() {
  const saveButton = document.getElementById('zoneCreateSaveButton')
  if (!saveButton || saveButton.dataset.initialized === 'true') return
  saveButton.dataset.initialized = 'true'

  saveButton.addEventListener('click', async () => {
    const zone = document.getElementById('zoneCreateZone').value.trim()
    if (!zone) {
      alert('Zone name is required.')
      return
    }
    if (!currentGroupId) {
      alert('No active group. Please log in again.')
      return
    }

    const now = new Date()
    const serial = parseInt(
      `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}01`,
      10,
    )

    const parseTime = (id, fallback) => {
      const raw = document.getElementById(id)?.value ?? ''
      return parseHumanTime(raw) ?? fallback
    }

    const payload = {
      zone,
      gid: currentGroupId,
      serial,
      ttl: parseTime('zoneCreateTtl', zoneDefaults.ttl),
      minimum: parseTime('zoneCreateMinimum', zoneDefaults.minimum),
      refresh: parseTime('zoneCreateRefresh', zoneDefaults.refresh),
      retry: parseTime('zoneCreateRetry', zoneDefaults.retry),
      expire: parseTime('zoneCreateExpire', zoneDefaults.expire),
    }

    const description = document.getElementById('zoneCreateDescription').value.trim()
    if (description) payload.description = description
    const mailaddr = document.getElementById('zoneCreateMailaddr').value.trim()
    if (mailaddr) payload.mailaddr = mailaddr

    saveButton.disabled = true
    try {
      const response = await ajax({ method: 'POST', url: `${API_URI}/zone`, payload })
      if (!response || response?.error) {
        console.error('Create zone failed:', response, payload)
        alert(response?.message ?? 'Create failed. See console for details.')
        return
      }
      bootstrap.Modal.getOrCreateInstance(
        document.getElementById('zoneCreateModal'),
      ).hide()
      refreshZones()
    } catch (error) {
      console.error('Create zone request failed:', error)
      alert('Create failed due to a network or server error.')
    } finally {
      saveButton.disabled = false
    }
  })
}

let activeZoneContext = null

function openEditZoneModal(zone) {
  activeZoneContext = zone

  document.getElementById('zoneEditName').value = zone.zone ?? ''
  document.getElementById('zoneEditDescription').value = zone.description ?? ''
  document.getElementById('zoneEditMailaddr').value = zone.mailaddr ?? ''

  const timeFields = [
    ['zoneEditTtl', zone.ttl, 'zoneEditTtlDisplay'],
    ['zoneEditMinimum', zone.minimum, 'zoneEditMinimumDisplay'],
    ['zoneEditRefresh', zone.refresh, 'zoneEditRefreshDisplay'],
    ['zoneEditRetry', zone.retry, 'zoneEditRetryDisplay'],
    ['zoneEditExpire', zone.expire, 'zoneEditExpireDisplay'],
  ]
  for (const [inputId, val, displayId] of timeFields) {
    const el = document.getElementById(inputId)
    if (el) el.value = val != null ? String(val) : ''
    const disp = document.getElementById(displayId)
    if (disp) disp.textContent = val != null ? secondsToHuman(val) : ''
    attachTimeField(inputId, displayId)
  }

  initZoneModalActions()

  const modalEl = document.getElementById('zoneEditModal')
  bootstrap.Modal.getOrCreateInstance(modalEl).show()
}

function initZoneModalActions() {
  const saveButton = document.getElementById('zoneEditSaveButton')
  if (!saveButton || saveButton.dataset.initialized === 'true') return
  saveButton.dataset.initialized = 'true'

  saveButton.addEventListener('click', async () => {
    const zone = activeZoneContext
    if (!zone?.id) return

    const payload = {}
    const description = document.getElementById('zoneEditDescription').value
    const mailaddr = document.getElementById('zoneEditMailaddr').value

    payload.description = description
    payload.mailaddr = mailaddr

    for (const [key, inputId] of [
      ['ttl', 'zoneEditTtl'],
      ['minimum', 'zoneEditMinimum'],
      ['refresh', 'zoneEditRefresh'],
      ['retry', 'zoneEditRetry'],
      ['expire', 'zoneEditExpire'],
    ]) {
      const raw = document.getElementById(inputId)?.value ?? ''
      if (raw.trim() === '') continue
      const parsed = parseHumanTime(raw)
      if (parsed !== null) payload[key] = parsed
    }

    saveButton.disabled = true
    try {
      const response = await ajax({
        method: 'PUT',
        url: `${API_URI}/zone/${zone.id}`,
        payload,
      })

      if (!response || response?.error) {
        console.error('Update zone failed:', response)
        alert(response?.message ?? 'Update failed. See console for details.')
        return
      }

      bootstrap.Modal.getOrCreateInstance(document.getElementById('zoneEditModal')).hide()
      refreshZones()
    } catch (error) {
      console.error('Update zone request failed:', error)
      alert('Update failed due to a network or server error.')
    } finally {
      saveButton.disabled = false
    }
  })
}

function initZoneRecordModalActions() {
  const deleteButton = document.getElementById('zrDeleteButton')
  const saveButton = document.getElementById('zrSaveButton')
  if (!deleteButton || deleteButton.dataset.initialized === 'true') return

  deleteButton.dataset.initialized = 'true'
  deleteButton.addEventListener('click', async () => {
    const context = activeZoneRecordContext
    if (!context?.zr?.id || !context?.zone?.id) return

    deleteButton.disabled = true
    try {
      const response = await ajax({
        method: 'DELETE',
        url: `${API_URI}/zone_record/${context.zr.id}`,
      })

      if (!response || response?.error) {
        console.error('Delete zone record failed:', response)
        alert(response?.message ?? 'Delete failed. See console for details.')
        return
      }

      const modalEl = document.getElementById('zrEditModal')
      const modal = bootstrap.Modal.getOrCreateInstance(modalEl)
      modal.hide()

      refreshZoneRecordsComponent()
    } catch (error) {
      console.error('Delete zone record request failed:', error)
      alert('Delete failed due to a network or server error.')
    } finally {
      deleteButton.disabled = false
    }
  })

  if (!saveButton || saveButton.dataset.initialized === 'true') return
  saveButton.dataset.initialized = 'true'
  saveButton.addEventListener('click', async () => {
    const context = activeZoneRecordContext
    if (!context?.zone?.id) return

    const ownerRaw = document.getElementById('zrEditOwner')?.value ?? ''
    const type = document.getElementById('zrEditType')?.value ?? 'A'
    const ttlRaw = document.getElementById('zrEditTtl')?.value ?? ''
    const rrCtor = RR[type]
    if (!rrCtor) {
      alert(`Unsupported RR type: ${type}`)
      return
    }

    const rr = new rrCtor(null)
    const ttl = parseOptionalTtlValue(`${ttlRaw}`)
    const payload = {
      zid: context.zone.id,
      owner: normalizeOwnerForZone(ownerRaw, context.zone.zone),
      type,
    }

    if (ttl !== undefined) payload.ttl = ttl

    const desc = document.getElementById('zrEditDescription')?.value.trim() ?? ''
    if (desc) payload.description = desc

    for (const field of rr.getRdataFields()) {
      const input = document.getElementById(`zrEdit${fieldToId(field)}`)
      if (!input) continue
      payload[field] = parseInputValue(`${input.value ?? ''}`)
    }

    saveButton.disabled = true
    try {
      if (context.mode === 'create') {
        const response = await ajax({
          method: 'POST',
          url: `${API_URI}/zone_record`,
          payload,
        })

        if (!response || response?.error) {
          console.error('Create zone record failed:', response, payload)
          alert(response?.message ?? 'Create failed. See console for details.')
          return
        }
      } else {
        const response = await ajax({
          method: 'PUT',
          url: `${API_URI}/zone_record/${context.zr.id}`,
          payload,
        })

        if (!response || response?.error) {
          console.error('Update zone record failed:', response, payload)
          alert(response?.message ?? 'Update failed. See console for details.')
          return
        }
      }

      const modalEl = document.getElementById('zrEditModal')
      const modal = bootstrap.Modal.getOrCreateInstance(modalEl)
      modal.hide()
      refreshZoneRecordsComponent()
    } catch (error) {
      console.error('Zone record save request failed:', error)
      alert('Save failed due to a network or server error.')
    } finally {
      saveButton.disabled = false
    }
  })
}

// @nictool/dns-resource-record exports helper functions (classFor, applyMap, …)
// alongside the record classes. Skipping them by name meant every helper added
// later broke this loop — `new applyMap(null)` threw and took the page with it.
function isRecordClass(exported) {
  return typeof exported?.prototype?.getDescription === 'function'
}

function populateZrEditType() {
  const sel = document.getElementById('zrEditType')

  const groups = {
    'LESS COMMON': document.createElement('optgroup'),
    SECURITY: document.createElement('optgroup'),
    DNSSEC: document.createElement('optgroup'),
    DEPRECATED: document.createElement('optgroup'),
    OBSOLETE: document.createElement('optgroup'),
  }
  for (const [label, el] of Object.entries(groups)) el.label = label

  const tagToGroup = {
    security: 'SECURITY',
    dnssec: 'DNSSEC',
    deprecated: 'DEPRECATED',
    obsolete: 'OBSOLETE',
  }

  for (const rr in RR) {
    if (!isRecordClass(RR[rr])) continue
    if (rr === 'SOA') continue // SOA is defined by the zone itself
    const instance = new RR[rr](null)
    const option = document.createElement('option')
    option.value = rr
    option.innerHTML = `${rr}  -  ${instance.getDescription()}`

    const tags = instance.getTags()
    if (tags.includes('common')) {
      sel.appendChild(option)
    } else {
      const groupName = tags.map((t) => tagToGroup[t]).find(Boolean) ?? 'LESS COMMON'
      groups[groupName].appendChild(option)
    }
  }

  for (const el of Object.values(groups)) sel.appendChild(el)
}

function getRdataInput(field, value = '', rr, placeholder = ' ') {
  const eid = `zrEdit${fieldToId(field)}`

  let input = `<input type="text" class="form-control" id="${eid}" value="${escapeHtml(`${value ?? ''}`)}" placeholder="${escapeHtml(placeholder)}">`

  if (rr[`get${rr.ucFirst(field)}Options`]) {
    input = `<select class="form-select" id="${eid}">`
    for (const o of rr[`get${rr.ucFirst(field)}Options`]({ desc: true })) {
      input += `<option value="${escapeHtml(`${o[0]}`)}" ${value === o[0] ? 'selected' : ''}>${escapeHtml(`${o[0]}`)}${o[1] ? ` - ${escapeHtml(`${o[1]}`)}` : ''}</option>`
    }
    input += `</select>`
    // NAPTR flags are characters, not numeric (RFC 3403)
  } else if (!(rr.get('type') === 'NAPTR' && field === 'flags')) {
    switch (field) {
      case 'cert type':
      case 'hash algorithm':
      case 'flags':
      case 'key tag':
      case 'order':
      case 'original ttl':
      case 'port':
      case 'precedence':
      case 'preference':
      case 'priority':
      case 'protocol':
      case 'weight':
        input = `<input type="number" class="form-control" id="${eid}" value="${escapeHtml(`${value ?? ''}`)}" placeholder="${escapeHtml(placeholder)}">`
        break
    }
  }

  return `
    <div class="form-floating mb-3">${input}
        <label for="${eid}" class="form-label text-capitalize" style="">${escapeHtml(field)}</label>
        <div id="zrEdit${rr.ucFirst(field)}Help" class="form-text"></div>
    </div>`
}

const TTL_HELP = 'Blank inherits the zone TTL.'

function setHint(helpEl, hint) {
  helpEl.dataset.hint = hint
  helpEl.textContent = hint
}

// change fires on the blur of a click on Save, so a hint that vanished then
// would shift Save from under the pointer and lose the click.
function restoreHint(helpEl) {
  helpEl.textContent = helpEl.dataset.hint ?? ''
}

function changeRDataField(name, rr, event) {
  if (name === 'ttl' && `${event.target.value ?? ''}`.trim() === '') {
    rr.set('ttl', undefined)
    event.target.classList.remove('is-valid', 'is-invalid')
    restoreHint(document.getElementById('zrEditTtlHelp'))
    return
  }

  let value =
    event.target.type === 'number'
      ? parseInt(event.target.value, 10)
      : /^\d+$/.test(event.target.value)
        ? parseInt(event.target.value, 10)
        : event.target.value
  console.log(`${name} changed, value: ${value}`)
  const help = document.getElementById(`zrEdit${rr.ucFirst(name)}Help`)

  try {
    rr[`set${rr.ucFirst(name)}`](value)
    event.target.classList.add('is-valid')
    event.target.classList.remove('is-invalid')
    restoreHint(help)
  } catch (error) {
    // console.error(error);
    if (name === 'type') {
      event.target.classList.add('is-valid')
      event.target.classList.remove('is-invalid')
      return
    }
    event.target.classList.add('is-invalid')
    event.target.classList.remove('is-valid')
    help.textContent = error.message.split(/Example/)[0]
  }
}

function populateZrEditRdata(rr, zr) {
  let editData = document.getElementById('zrEditRdata')
  editData.innerHTML = ''

  const canonical = rr.getCanonical()
  for (const f of rr.getRdataFields()) {
    const ph = canonical[f] !== undefined ? String(canonical[f]) : ' '
    editData.innerHTML += getRdataInput(f, zr[f], rr, ph)
  }

  for (const f of rr.getRdataFields()) {
    const t = document.getElementById(`zrEdit${fieldToId(f)}`)
    if (!t) continue

    const helpEl = document.getElementById(`zrEdit${rr.ucFirst(f)}Help`)
    if (helpEl && !helpEl.textContent && canonical[f] !== undefined) {
      setHint(helpEl, `e.g. ${canonical[f]}`)
    }

    t.addEventListener('change', (event) => {
      changeRDataField(f, rr, event)
    })
    t.addEventListener('keyup', (event) => {
      changeRDataField(f, rr, event)
    })
  }
}

const rfcLinks = (rr) =>
  `RFCs: ${rr
    .getRFCs()
    .map((r) => `<a href="https://tools.ietf.org/html/rfc${r}" target="_blank">${r}</a>`)
    .join(', ')}`

// The modal is reused for every record, so its owner/TTL/type listeners are
// attached once and read the record being edited from here.
let zrEditor = null

function initZrEditorFields() {
  const owner = document.getElementById('zrEditOwner')
  if (owner.dataset.initialized === 'true') return
  owner.dataset.initialized = 'true'

  const validateOwner = (event) => {
    const normalized = normalizeOwnerForZone(event.target.value, zrEditor.zone.zone)
    const help = document.getElementById('zrEditOwnerHelp')
    try {
      zrEditor.rr.setOwner(normalized)
      event.target.classList.add('is-valid')
      event.target.classList.remove('is-invalid')
      help.textContent = ''
    } catch (error) {
      event.target.classList.add('is-invalid')
      event.target.classList.remove('is-valid')
      help.textContent = error.message.split(/Example/)[0]
    }
  }
  owner.addEventListener('change', validateOwner)
  owner.addEventListener('keyup', validateOwner)

  const ttl = document.getElementById('zrEditTtl')
  for (const name of ['change', 'keyup']) {
    ttl.addEventListener(name, (event) => changeRDataField('ttl', zrEditor.rr, event))
  }

  const type = document.getElementById('zrEditType')
  type.addEventListener('keyup', (event) => changeRDataField('type', zrEditor.rr, event))
  type.addEventListener('change', (event) => {
    changeRDataField('type', zrEditor.rr, event)
    const selected = event.target.selectedOptions[0].value
    zrEditor.rr = new RR[selected](null)
    populateZrEditRdata(zrEditor.rr, zrEditor.zr)
    setRRTypePlaceholders(selected)
    document.getElementById('zrEditTypeRFCs').innerHTML = rfcLinks(zrEditor.rr)
  })
}

function editZoneRecord(zone, zr, rr) {
  zrEditor = { zone, zr, rr }
  initZrEditorFields()

  const owner = document.getElementById('zrEditOwner')
  owner.classList.remove('is-valid', 'is-invalid')
  owner.value = zr.owner
  document.getElementById('zrEditOwnerZone').textContent = `.${zone.zone}.`

  const ttl = document.getElementById('zrEditTtl')
  ttl.classList.remove('is-valid', 'is-invalid')
  ttl.value = formatZoneRecordTtl(zr.ttl)
  setHint(document.getElementById('zrEditTtlHelp'), TTL_HELP)

  const type = document.getElementById('zrEditType')
  type.classList.remove('is-valid', 'is-invalid')
  document.getElementById('zrEditTypeRFCs').innerHTML = rfcLinks(rr)
  type.value = zr.type

  const descEl = document.getElementById('zrEditDescription')
  if (descEl) descEl.value = zr.description ?? ''

  populateZrEditRdata(rr, zr)
}

document.getElementById('setup_form').addEventListener('submit', (e) => {
  e.preventDefault()
  createFirstAdmin()
})

document.getElementById('login_form').addEventListener('submit', (e) => {
  e.preventDefault()
  attemptLogin()
})
document.getElementById('logout_button').addEventListener('click', (event) => {
  attemptLogout()
})
document.getElementById('profileMenuItem').addEventListener('click', (event) => {
  event.preventDefault()
  if (currentUser) openProfile()
})

onLoad()

// --- history ----------------------------------------------------------------

function showHistory() {
  const el = document.getElementById('historyTable')
  const shown = document.getElementById('history_div')?.classList.contains('active')
  if (!el || !shown || currentGroupId === null) return
  el.token = Cookie.get('nt-token')
  const path = `/log?gid=${currentGroupId}&include_subgroups=true`
  if (el.path === path) el.refresh()
  else el.path = path
}

let historyZone = null

function showZoneHistory(zone, open) {
  historyZone = zone
  document.getElementById('zoneHistoryWrap').classList.toggle('d-none', !open)
  document.getElementById('zoneHistoryBtn').setAttribute('aria-expanded', String(open))
  if (!open) return
  const el = document.getElementById('zoneHistory')
  el.token = Cookie.get('nt-token')
  el.zone = zone.zone
  const path = `/log/zone_record?zid=${zone.id}`
  if (el.path === path) el.refresh()
  else el.path = path
}

function initHistory() {
  const tab = document.getElementById('tab-history')
  if (!tab || tab.dataset.initialized === 'true') return
  tab.dataset.initialized = 'true'
  tab.addEventListener('shown.bs.tab', showHistory)
  document.getElementById('zoneHistoryBtn').addEventListener('click', () => {
    const open = document.getElementById('zoneHistoryWrap').classList.contains('d-none')
    if (historyZone) showZoneHistory(historyZone, open)
  })
}

// --- delegation ---------------------------------------------------------------

const DELEGATION_PERMS = [
  ['perm_write', 'Edit'],
  ['perm_delete', 'Delete'],
  ['perm_delegate', 'Delegate further'],
  ['zone_perm_add_records', 'Add records', 'ZONE'],
  ['zone_perm_delete_records', 'Delete records', 'ZONE'],
]

let activeDelegation = null

const delegationPerms = (type) =>
  DELEGATION_PERMS.filter(([, , only]) => !only || only === type)

async function call(method, url, payload) {
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${Cookie.get('nt-token')}`,
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    const body = await res.json().catch(() => ({}))
    return {
      ok: res.ok,
      body,
      error: body?.message ?? body?.meta?.msg ?? `${method} failed`,
    }
  } catch {
    return { ok: false, body: {}, error: 'The request failed due to a network error.' }
  }
}

function delegationError(message) {
  const el = document.getElementById('delegationErrors')
  el.textContent = message ?? ''
  el.classList.toggle('d-none', !message)
}

function permChecks(type, values, key) {
  const wrap = document.createElement('div')
  wrap.className = 'd-flex flex-wrap gap-3'
  for (const [field, text] of delegationPerms(type)) {
    const label = document.createElement('label')
    label.className = 'form-check form-check-inline m-0'
    const input = document.createElement('input')
    Object.assign(input, {
      type: 'checkbox',
      className: 'form-check-input',
      checked: values?.[field] === true,
    })
    input.dataset.perm = field
    input.dataset.key = key
    label.append(input, ` ${text}`)
    wrap.append(label)
  }
  return wrap
}

const permsFrom = (root) =>
  Object.fromEntries(
    [...root.querySelectorAll('input[data-perm]')].map((box) => [
      box.dataset.perm,
      box.checked,
    ]),
  )

function button(text, className, onClick) {
  const el = document.createElement('button')
  Object.assign(el, {
    type: 'button',
    className: `btn btn-sm ${className}`,
    textContent: text,
  })
  el.addEventListener('click', onClick)
  return el
}

async function openDelegationPane(type, oid, label) {
  activeDelegation = { type, oid }
  document.getElementById('delegationPaneLabel').textContent = `Delegate ${label}`
  delegationError(null)
  document
    .getElementById('delegationNewPerms')
    .replaceChildren(permChecks(type, {}, 'new'))
  bootstrap.Modal.getOrCreateInstance(document.getElementById('delegationPane')).show()
  await loadDelegations()
}

async function loadDelegations() {
  const { type, oid } = activeDelegation
  const list = document.getElementById('delegationList')
  list.textContent = 'Loading…'
  const [listed, groups] = await Promise.all([
    call('GET', `${API_URI}/delegation?type=${type}&oid=${oid}`),
    call('GET', `${API_URI}/group`),
  ])
  if (!listed.ok) {
    list.textContent = ''
    delegationError(listed.error)
    document.getElementById('delegationAddBtn').disabled = true
    return
  }

  const delegations = listed.body.delegation ?? []
  if (delegations.length === 0) list.textContent = 'Not delegated.'
  else list.replaceChildren(...delegations.map(delegationRow))

  const taken = new Set(delegations.map((d) => d.gid))
  const choices = (groups.body.group ?? [])
    .filter((g) => g.id !== rootGroupId && !taken.has(g.id))
    .toSorted((a, b) => a.name.localeCompare(b.name))
  const select = document.getElementById('delegationGroup')
  select.replaceChildren(
    ...(choices.length
      ? choices.map((g) => new Option(g.name, g.id))
      : [new Option('No other groups', '')]),
  )
  select.disabled = choices.length === 0
  document.getElementById('delegationAddBtn').disabled = choices.length === 0
}

function delegationRow(delegation) {
  const { type, oid } = activeDelegation
  const row = document.createElement('div')
  row.className =
    'd-flex flex-wrap align-items-center gap-2 border-bottom py-2 nt-delegation-row'
  row.dataset.gid = delegation.gid

  const name = document.createElement('div')
  name.className = 'fw-semibold me-2'
  name.style.minWidth = '10rem'
  name.textContent = delegation.group_name ?? `#${delegation.gid}`
  if (delegation.delegated_by_name) name.title = `by ${delegation.delegated_by_name}`

  const checks = permChecks(type, delegation, String(delegation.gid))
  const key = { gid: delegation.gid, oid, type }
  const save = button(
    'Save',
    'btn-outline-primary ms-auto nt-delegation-save',
    async () => {
      const res = await call('PUT', `${API_URI}/delegation`, {
        ...key,
        ...permsFrom(checks),
      })
      delegationError(res.ok ? null : res.error)
      if (res.ok) await loadDelegations()
    },
  )
  const remove = button('Remove', 'btn-outline-danger nt-delegation-remove', async () => {
    if (!confirm(`Remove the delegation to ${name.textContent}?`)) return
    const query = new URLSearchParams(key)
    const res = await call('DELETE', `${API_URI}/delegation?${query}`)
    delegationError(res.ok ? null : res.error)
    if (res.ok) await loadDelegations()
  })
  row.append(name, checks, save, remove)
  return row
}

async function addDelegation() {
  const { type, oid } = activeDelegation
  const gid = Number(document.getElementById('delegationGroup').value)
  if (!gid) return
  const perms = permsFrom(document.getElementById('delegationNewPerms'))
  const res = await call('POST', `${API_URI}/delegation`, { gid, oid, type, ...perms })
  delegationError(res.ok ? null : res.error)
  if (!res.ok) return
  document
    .getElementById('delegationNewPerms')
    .replaceChildren(permChecks(type, {}, 'new'))
  await loadDelegations()
}

function initDelegationControls() {
  const add = document.getElementById('delegationAddBtn')
  if (!add || add.dataset.initialized === 'true') return
  add.dataset.initialized = 'true'
  add.addEventListener('click', addDelegation)
}
