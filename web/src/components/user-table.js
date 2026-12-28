import { html, nothing } from 'lit'
import { live } from 'lit/directives/live.js'

import { NtTableBase } from './table-base.js'
import { may } from '../lib/permissions.js'
import { filterRows, sortRows } from '../lib/table-client.js'

const FIELDS = ['username', 'first_name', 'last_name', 'email']

const fullName = (u) => `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim()

const plural = (n) => `${n} user${n === 1 ? '' : 's'}`

/** Each group labeled with its path from the topmost group the user can see. */
export function groupChoices(groups) {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const path = (g, seen = new Set()) => {
    const parent = byId.get(g.parent_gid)
    if (!parent || seen.has(parent.id)) return g.name
    seen.add(g.id)
    return `${path(parent, seen)} / ${g.name}`
  }
  return groups
    .map((g) => ({ id: g.id, label: path(g) }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * <nt-user-table .gid=${gid} .token=${jwt}>
 *
 * Client-side sortable/searchable user table (small set, no server pagination).
 * Emits `user-edit` / `user-create` for the app's offcanvas pane. Selected
 * users can be moved to another group or deleted together.
 */
export class UserTable extends NtTableBase {
  static properties = {
    gid: { attribute: false },
    selfId: { attribute: false },
    _selected: { state: true },
    _groups: { state: true },
    _moveTo: { state: true },
    _bulkBusy: { state: true },
  }

  constructor() {
    super()
    this.gid = null
    this.selfId = null
    this._sortBy = 'username'
    this._entityPath = '/user'
    this._permissionType = 'user'
    this._selected = new Set()
    this._groups = null
    this._moveTo = ''
    this._bulkBusy = false
  }

  willUpdate(changed) {
    if (this.gid != null && changed.has('gid')) this._load()
  }

  async _load() {
    this._loading = true
    this._error = ''
    try {
      const params = new URLSearchParams()
      if (this.gid) params.set('gid', `${this.gid}`)
      if (this._showDeleted) params.set('deleted', 'true')
      const data = await this._api(`/user?${params.toString()}`)
      this._rows = data?.user ?? []
      this._selected = new Set()
    } catch {
      this._error = 'Failed to load users'
      this._rows = []
    } finally {
      this._loading = false
    }
  }

  _mayEdit(user) {
    return user.id === this.selfId
      ? may(this.permissions, 'self_write')
      : this._may('write')
  }

  _mayDelete(user) {
    return user.id !== this.selfId && this._may('delete')
  }

  _maySelect(user) {
    return (
      user.deleted !== true &&
      user.id !== this.selfId &&
      (this._may('write') || this._may('delete'))
    )
  }

  _itemLabel(user) {
    return user.username
  }

  _confirmDeleteText(user) {
    return `Delete user ${user.username}?`
  }

  _onRowClick(e, user) {
    if (e.target.closest('button, .nt-user-select-cell')) return
    this._emit('user-edit', { user })
  }

  _view() {
    return sortRows(
      filterRows(this._rows, this._search, FIELDS),
      this._sortBy,
      this._sortDir,
    )
  }

  _chosen(view = this._view()) {
    return view.filter((u) => this._selected.has(u.id))
  }

  _setSelected(users, on) {
    const next = new Set(this._selected)
    for (const u of users) {
      if (on) next.add(u.id)
      else next.delete(u.id)
    }
    this._selected = next
    if (next.size > 0 && this._may('write')) this._loadGroups()
  }

  async _loadGroups() {
    if (this._groups) return
    this._groups = []
    try {
      const data = await this._api('/group?deleted=false')
      this._groups = groupChoices(data?.group ?? [])
    } catch {
      this._groups = null
      this._error = 'Failed to load groups'
    }
  }

  /** One request per user; the API checks each. Returns the users refused. */
  async _eachUser(users, request) {
    const refused = []
    for (const u of users) {
      try {
        await this._api(`/user/${u.id}`, request)
      } catch (err) {
        refused.push({ user: u, message: err.message })
      }
    }
    return refused
  }

  _refusedText(verb, users, refused) {
    const why = refused.map((r) => `${r.user.username}: ${r.message}`).join('; ')
    return `${verb} ${users.length - refused.length} of ${plural(users.length)}. ${why}`
  }

  async _moveChosen() {
    const users = this._chosen()
    const gid = Number(this._moveTo)
    if (!users.length || !gid) return
    const target = this._groups?.find((g) => g.id === gid)?.label ?? `group ${gid}`
    this._bulkBusy = true
    this._error = ''
    try {
      const refused = await this._eachUser(users, {
        method: 'PUT',
        body: JSON.stringify({ gid }),
      })
      await this._load()
      this._selected = new Set(refused.map((r) => r.user.id))
      if (refused.length) this._error = this._refusedText('Moved', users, refused)
      else this._showNotice(`Moved ${plural(users.length)} to ${target}`, null)
      this._moveTo = ''
    } finally {
      this._bulkBusy = false
    }
  }

  async _deleteChosen() {
    const users = this._chosen()
    if (!users.length) return
    if (this.confirmDeletes && !window.confirm(`Delete ${plural(users.length)}?`)) return
    this._bulkBusy = true
    this._error = ''
    try {
      const refused = await this._eachUser(users, { method: 'DELETE' })
      const deleted = users.filter((u) => !refused.some((r) => r.user === u))
      const gone = new Set(deleted.map((u) => u.id))
      this._rows = this._rows.filter((r) => !gone.has(r.id))
      this._setSelected(deleted, false)
      if (refused.length) this._error = this._refusedText('Deleted', users, refused)
      if (deleted.length) this._showNotice(`Deleted ${plural(deleted.length)}`, deleted)
    } finally {
      this._bulkBusy = false
    }
  }

  async _undoDelete(item) {
    if (!Array.isArray(item)) return super._undoDelete(item)
    this._dismissNotice()
    const refused = await this._eachUser(item, {
      method: 'PUT',
      body: JSON.stringify({ deleted: false }),
    })
    await this._load()
    if (refused.length) this._error = this._refusedText('Restored', item, refused)
  }

  _renderBulkBar(view) {
    const chosen = this._chosen(view)
    if (!chosen.length) return nothing
    const busy = this._bulkBusy
    return html`
      <div class="d-flex align-items-center gap-2 mb-2 nt-user-bulk">
        <span class="small">${plural(chosen.length)} selected</span>
        ${
          this._may('write')
            ? html`<select
                  class="form-select form-select-sm nt-user-move-to"
                  style="max-width: 16rem"
                  aria-label="Move to group"
                  .value=${live(this._moveTo)}
                  @change=${(e) => (this._moveTo = e.target.value)}
                >
                  <option value="">Move to group…</option>
                  ${(this._groups ?? [])
                    .filter((g) => g.id !== Number(this.gid))
                    .map((g) => html`<option value=${g.id}>${g.label}</option>`)}
                </select>
                <button
                  type="button"
                  class="btn btn-sm btn-outline-primary nt-user-move-btn"
                  ?disabled=${busy || !this._moveTo}
                  @click=${this._moveChosen}
                >
                  Move
                </button>`
            : nothing
        }
        ${
          this._may('delete')
            ? html`<button
                type="button"
                class="btn btn-sm btn-outline-danger nt-user-bulk-delete-btn"
                ?disabled=${busy}
                @click=${this._deleteChosen}
              >
                Delete
              </button>`
            : nothing
        }
        <button
          type="button"
          class="btn btn-sm btn-link text-body-secondary nt-user-clear-btn"
          @click=${() => (this._selected = new Set())}
        >
          Clear
        </button>
      </div>
    `
  }

  render() {
    const view = this._view()
    const selectable = view.filter((u) => this._maySelect(u))
    const selecting = !this._showDeleted && (this._may('write') || this._may('delete'))
    const chosen = this._chosen(view).length
    return html`
      <div class="d-flex align-items-center gap-2 mb-2">
        <input
          type="search"
          class="form-control form-control-sm"
          style="max-width: 20rem"
          placeholder="Search users…"
          .value=${live(this._search)}
          @input=${(e) => (this._search = e.target.value)}
        />
        ${
          this._may('create')
            ? html`<button
                type="button"
                class="btn btn-sm btn-outline-secondary"
                @click=${() => this._emit('user-create', {})}
              >
                + Create
              </button>`
            : nothing
        }
        <div class="form-check form-switch mb-0 ms-1">
          <input
            class="form-check-input nt-show-deleted"
            type="checkbox"
            role="switch"
            id="nt-user-show-deleted"
            .checked=${live(this._showDeleted)}
            @change=${this._toggleShowDeleted}
          />
          <label
            class="form-check-label small text-body-secondary"
            for="nt-user-show-deleted"
          >
            Deleted
          </label>
        </div>
        <span class="ms-auto small text-body-secondary">
          ${this._loading ? 'Loading…' : `${view.length} user${view.length === 1 ? '' : 's'}`}
        </span>
      </div>

      ${this._error ? html`<div class="alert alert-danger py-1 px-2 small">${this._error}</div>` : nothing}
      ${this._renderBulkBar(view)} ${this._renderNotice()}

      <table class="table table-sm table-striped table-hover align-middle mb-0">
        <thead>
          <tr>
            ${
              selecting
                ? html`<th style="width: 2rem">
                    <input
                      class="form-check-input nt-user-select-all"
                      type="checkbox"
                      aria-label="Select all users"
                      ?disabled=${selectable.length === 0}
                      .checked=${live(selectable.length > 0 && chosen === selectable.length)}
                      .indeterminate=${chosen > 0 && chosen < selectable.length}
                      @change=${(e) => this._setSelected(selectable, e.target.checked)}
                    />
                  </th>`
                : nothing
            }
            ${this._sortableTh('Username', 'username')}
            ${this._sortableTh('Name', 'first_name')}
            ${this._sortableTh('Email', 'email')}
            <th class="text-center" style="width: 5rem">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${view.map((u) => this._renderRow(u, selecting))}
          ${
            !this._loading && view.length === 0
              ? html`<tr>
                  <td
                    colspan=${selecting ? 5 : 4}
                    class="text-center text-body-secondary py-3"
                  >
                    ${this._search ? 'No users match your search.' : 'No users.'}
                  </td>
                </tr>`
              : nothing
          }
        </tbody>
      </table>
    `
  }

  _renderRow(user, selecting) {
    const deleted = user.deleted === true
    const editable = !deleted && this._mayEdit(user)
    return html`
      <tr
        class="user-row ${deleted ? 'text-body-secondary' : ''} ${this._deletingId === user.id ? 'opacity-50' : ''}"
        data-user-id=${user.id}
        style=${editable ? 'cursor: pointer' : ''}
        @click=${editable ? (e) => this._onRowClick(e, user) : undefined}
      >
        ${
          selecting
            ? html`<td class="nt-user-select-cell">
                ${
                  this._maySelect(user)
                    ? html`<input
                        class="form-check-input nt-user-select"
                        type="checkbox"
                        aria-label="Select ${user.username}"
                        .checked=${live(this._selected.has(user.id))}
                        @change=${(e) => this._setSelected([user], e.target.checked)}
                      />`
                    : nothing
                }
              </td>`
            : nothing
        }
        <td class="user-username">${user.username ?? ''}</td>
        <td>${fullName(user)}</td>
        <td>${user.email ?? ''}</td>
        <td class="text-center text-nowrap">
          ${
            deleted
              ? this._may('delete')
                ? html`<button
                    type="button"
                    class="btn btn-sm btn-link text-success p-0 user-restore-btn"
                    title="Restore user"
                    @click=${() => this._restoreRecord(user)}
                  >
                    ↩ Restore
                  </button>`
                : nothing
              : html`${
                  editable
                    ? html`<button
                        type="button"
                        class="btn btn-sm btn-link text-body-secondary p-0 me-2 user-edit-btn"
                        title="Edit user"
                        @click=${() => this._emit('user-edit', { user })}
                      >
                        ✎
                      </button>`
                    : nothing
                }
                ${
                  this._mayDelete(user)
                    ? html`<button
                        type="button"
                        class="btn btn-sm btn-link text-body-secondary p-0 user-delete-btn"
                        title="Delete user"
                        ?disabled=${this._deletingId === user.id}
                        @click=${() => this._deleteRecord(user)}
                      >
                        🗑
                      </button>`
                    : nothing
                }`
          }
        </td>
      </tr>
    `
  }
}

customElements.define('nt-user-table', UserTable)
