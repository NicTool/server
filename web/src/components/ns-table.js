import { html, nothing } from 'lit'
import { live } from 'lit/directives/live.js'

import { NtTableBase } from './table-base.js'
import { filterRows, sortRows } from '../lib/table-client.js'

const FIELDS = ['name', 'description', 'address', 'address6', 'export.type']

const NO_RUNTIME = { running: new Map(), failures: [] }

const nameKey = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/\.$/, '')

/**
 * <nt-ns-table .gid=${gid} .token=${jwt}>
 *
 * Client-side sortable/searchable nameserver table (the set is small, so no
 * server pagination). Emits `ns-edit` / `ns-create` for the app's offcanvas pane.
 *
 * Rows come from the API; whether each one is actually running comes from the
 * supervisor, over /nt/nameservers/status on the server itself.
 */
export class NsTable extends NtTableBase {
  static properties = {
    gid: { attribute: false },
    _runtime: { state: true },
  }

  constructor() {
    super()
    this.gid = null
    this._sortBy = 'name'
    this._entityPath = '/nameserver'
    this._permissionType = 'nameserver'
    this._runtime = NO_RUNTIME
  }

  willUpdate(changed) {
    if (this.gid != null && changed.has('gid')) this._load()
  }

  async _load() {
    this._loading = true
    this._error = ''
    const runtime = this._loadRuntime()
    try {
      const params = new URLSearchParams()
      if (this.gid) params.set('gid', `${this.gid}`)
      if (this._showDeleted) params.set('deleted', 'true')
      const data = await this._api(`/nameserver?${params.toString()}`)
      this._rows = data?.nameserver ?? []
    } catch {
      this._error = 'Failed to load nameservers'
      this._rows = []
    } finally {
      await runtime
      this._loading = false
    }
  }

  /**
   * Not on `apiBase`: the supervisor runs inside this server, not the API — but
   * the endpoint is gated on the same token, which the server checks with the
   * API. A remote or stopped API still leaves the table usable, so this never
   * sets `_error`: no runtime answer just means no badges.
   */
  async _loadRuntime() {
    try {
      const res = await fetch('/nt/nameservers/status', {
        headers: {
          Accept: 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
      })
      if (!res.ok) {
        this._runtime = NO_RUNTIME
        return
      }
      const data = await res.json()
      this._runtime = {
        running: new Map(
          (data?.nameservers ?? []).map((status) => [nameKey(status.name), status]),
        ),
        failures: data?.failures ?? [],
      }
    } catch {
      this._runtime = NO_RUNTIME
    }
  }

  _itemLabel(ns) {
    return ns.name
  }

  _confirmDeleteText(ns) {
    return `Delete nameserver ${ns.name}?`
  }

  _onRowClick(e, ns) {
    if (e.target.closest('button')) return
    this._emit('ns-edit', { ns })
  }

  render() {
    const view = sortRows(
      filterRows(this._rows, this._search, FIELDS),
      this._sortBy,
      this._sortDir,
    )
    return html`
      <div class="d-flex align-items-center gap-2 mb-2">
        <input
          type="search"
          class="form-control form-control-sm"
          style="max-width: 20rem"
          placeholder="Search nameservers…"
          .value=${live(this._search)}
          @input=${(e) => (this._search = e.target.value)}
        />
        ${
          this._may('create')
            ? html`<button
                type="button"
                class="btn btn-sm btn-outline-secondary"
                @click=${() => this._emit('ns-create', {})}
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
            id="nt-ns-show-deleted"
            .checked=${live(this._showDeleted)}
            @change=${this._toggleShowDeleted}
          />
          <label
            class="form-check-label small text-body-secondary"
            for="nt-ns-show-deleted"
          >
            Deleted
          </label>
        </div>
        <span class="ms-auto small text-body-secondary">
          ${this._loading ? 'Loading…' : `${view.length} nameserver${view.length === 1 ? '' : 's'}`}
        </span>
      </div>

      ${this._error ? html`<div class="alert alert-danger py-1 px-2 small">${this._error}</div>` : nothing}
      ${this._renderUnlistedFailures()} ${this._renderNotice()}

      <table class="table table-sm table-striped table-hover align-middle mb-0">
        <thead>
          <tr>
            ${this._sortableTh('Name', 'name')}
            ${this._sortableTh('Description', 'description')}
            ${this._sortableTh('IPv4', 'address', 'text-end')}
            ${this._sortableTh('IPv6', 'address6', 'text-end')}
            ${this._sortableTh('Format', 'export.type', 'text-center')}
            <th class="text-center" style="width: 6rem">Status</th>
            <th class="text-center" style="width: 5rem">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${view.map((ns) => this._renderRow(ns))}
          ${
            !this._loading && view.length === 0
              ? html`<tr>
                  <td colspan="7" class="text-center text-body-secondary py-3">
                    ${this._search ? 'No nameservers match your search.' : 'No nameservers.'}
                  </td>
                </tr>`
              : nothing
          }
        </tbody>
      </table>
    `
  }

  _failureFor(name) {
    const key = nameKey(name)
    return this._runtime.failures.find((f) => nameKey(f.name) === key) ?? null
  }

  _renderStatus(ns) {
    const failure = this._failureFor(ns.name)
    if (failure)
      return html`<span
        class="badge text-bg-danger ns-status-failed"
        title=${failure.message}
        >failed</span
      >`

    const status = this._runtime.running.get(nameKey(ns.name))
    if (!status) return html`<span class="text-body-secondary">—</span>`
    return html`<span
      class="badge text-bg-success ns-status-running"
      title=${
        status.lastPublish ? `Last published ${status.lastPublish}` : 'Not published yet'
      }
      >running</span
    >`
  }

  /**
   * A nameserver that fails before the supervisor can name it, or one whose
   * record the current group cannot see, has no row to hang a badge on. Say so
   * outright rather than dropping it.
   */
  _renderUnlistedFailures() {
    const listed = new Set(this._rows.map((ns) => nameKey(ns.name)))
    const unlisted = this._runtime.failures.filter((f) => !listed.has(nameKey(f.name)))
    if (unlisted.length === 0) return nothing
    return html`
      <div class="alert alert-danger py-1 px-2 small ns-failures">
        ${unlisted.map((f) => html`<div>${f.name ?? 'nameserver'}: ${f.message}</div>`)}
      </div>
    `
  }

  _renderRow(ns) {
    const deleted = ns.deleted === true
    const editable = !deleted && this._may('write')
    const missingDot = ns.name && !ns.name.endsWith('.')
    return html`
      <tr
        class="ns-row ${deleted ? 'text-body-secondary' : ''} ${this._deletingId === ns.id ? 'opacity-50' : ''}"
        data-ns-id=${ns.id}
        style=${editable ? 'cursor: pointer' : ''}
        @click=${editable ? (e) => this._onRowClick(e, ns) : undefined}
      >
        <td>
          ${ns.name ?? ''}${
            missingDot
              ? html`<span
                  class="badge text-bg-warning ms-1"
                  title="Name is missing a trailing dot"
                  >!</span
                >`
              : nothing
          }
        </td>
        <td>${ns.description ?? ''}</td>
        <td class="text-end">${ns.address ?? ''}</td>
        <td class="text-end">${ns.address6 ?? ''}</td>
        <td class="text-center">${ns.export?.type ?? ''}</td>
        <td class="text-center">${this._renderStatus(ns)}</td>
        <td class="text-center text-nowrap">
          ${
            deleted
              ? this._may('delete')
                ? html`<button
                    type="button"
                    class="btn btn-sm btn-link text-success p-0 ns-restore-btn"
                    title="Restore nameserver"
                    @click=${() => this._restoreRecord(ns)}
                  >
                    ↩ Restore
                  </button>`
                : nothing
              : html`${
                  editable
                    ? html`<button
                        type="button"
                        class="btn btn-sm btn-link text-body-secondary p-0 me-2 ns-edit-btn"
                        title="Edit nameserver"
                        @click=${() => this._emit('ns-edit', { ns })}
                      >
                        ✎
                      </button>`
                    : nothing
                }
                ${
                  this._may('delete')
                    ? html`<button
                        type="button"
                        class="btn btn-sm btn-link text-body-secondary p-0 ns-delete-btn"
                        title="Delete nameserver"
                        ?disabled=${this._deletingId === ns.id}
                        @click=${() => this._deleteRecord(ns)}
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

customElements.define('nt-ns-table', NsTable)
