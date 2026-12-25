import { LitElement, html, nothing } from 'lit'
import * as RR from '@nictool/dns-resource-record'

import { getRdataPreview } from '../lib/format.js'

const PAGE_SIZE = 25

/** A record log entry's rdata as the zone records table shows it. */
export function entryRdata(entry, zone) {
  const name = entry.owner ?? ''
  const owner = name.endsWith('.') ? name : `${name ? `${name}.` : ''}${zone}.`
  try {
    const rr = new RR[entry.type]({ ...entry, owner })
    return rr
      .getRdataFields()
      .map((f) => rr.get(f))
      .join(' ')
  } catch {
    return entry.address ?? ''
  }
}

export const when = (timestamp) => new Date(timestamp * 1000).toLocaleString()

/**
 * <nt-history .token=${jwt} .path=${'/log?gid=2'} kind="global">
 *
 * A page of the API's change history, newest first. `path` is the log route
 * with its filters; `kind` is `global` or `zone_record` (which also takes
 * `.zone`, the zone's name, to show each record's value).
 */
export class HistoryTable extends LitElement {
  static properties = {
    token: { attribute: false },
    apiBase: { attribute: 'api-base' },
    path: { attribute: false },
    kind: {},
    zone: { attribute: false },
    _log: { state: true },
    _total: { state: true },
    _offset: { state: true },
    _error: { state: true },
    _loading: { state: true },
  }

  createRenderRoot() {
    return this
  }

  constructor() {
    super()
    this.token = null
    this.apiBase = '/api'
    this.path = null
    this.kind = 'global'
    this.zone = ''
    this._log = []
    this._total = 0
    this._offset = 0
    this._error = ''
    this._loading = false
  }

  willUpdate(changed) {
    if (changed.has('path') && this.path) {
      this._offset = 0
      this._load()
    }
  }

  /** Public: reload the newest page. */
  refresh() {
    this._offset = 0
    return this._load()
  }

  async _load() {
    if (!this.path) return
    this._loading = true
    const sep = this.path.includes('?') ? '&' : '?'
    try {
      const res = await fetch(
        `${this.apiBase}${this.path}${sep}limit=${PAGE_SIZE}&offset=${this._offset}`,
        {
          headers: {
            Accept: 'application/json',
            ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          },
        },
      )
      const body = await res.json()
      if (!res.ok) {
        this._error = body?.meta?.msg ?? body?.message ?? `The history couldn't be read.`
        this._log = []
        this._total = 0
        return
      }
      this._error = ''
      this._log = body.log ?? []
      this._total = body.meta?.pagination?.total ?? this._log.length
    } catch {
      this._error = `The history couldn't be read.`
    } finally {
      this._loading = false
    }
  }

  _page(step) {
    this._offset = Math.max(0, this._offset + step * PAGE_SIZE)
    this._load()
  }

  render() {
    if (this._error) {
      return html`<div class="alert alert-secondary nt-history-error">
        ${this._error}
      </div>`
    }
    if (!this._log.length) {
      return html`<div class="text-body-secondary small p-2 nt-history-empty">
        ${this._loading ? 'Loading…' : 'No changes recorded.'}
      </div>`
    }
    const record = this.kind === 'zone_record'
    return html`
      <table class="table table-sm table-striped align-middle mb-2 nt-history">
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>Action</th>
            ${
              record
                ? html`<th>Name</th>
                    <th>Type</th>
                    <th>Value</th>`
                : html`<th>What</th>
                    <th>Details</th>`
            }
          </tr>
        </thead>
        <tbody>
          ${this._log.map((entry) => (record ? this._recordRow(entry) : this._globalRow(entry)))}
        </tbody>
      </table>
      ${this._renderPager()}
    `
  }

  _cells(entry) {
    return html`<td class="small text-nowrap">${when(entry.timestamp)}</td>
      <td class="small">${entry.user ?? `#${entry.uid}`}</td>
      <td class="small">${entry.action}</td>`
  }

  _globalRow(entry) {
    const target = entry.target_name ? ` → ${entry.target_name}` : ''
    return html`<tr class="nt-history-row">
      ${this._cells(entry)}
      <td class="small">
        <span class="text-body-secondary">${entry.object?.replace('_', ' ')}</span>
        ${entry.title ?? ''}${target}
      </td>
      <td
        class="small text-truncate"
        style="max-width: 28rem"
        title=${entry.description ?? ''}
      >
        ${entry.description ?? ''}
      </td>
    </tr>`
  }

  _recordRow(entry) {
    const preview = getRdataPreview(entryRdata(entry, this.zone))
    return html`<tr class="nt-history-row">
      ${this._cells(entry)}
      <td class="small">${entry.owner ?? ''}</td>
      <td class="small">${entry.type ?? ''}</td>
      <td class="small text-truncate" style="max-width: 24rem" title=${preview.full}>
        ${preview.preview}
      </td>
    </tr>`
  }

  _renderPager() {
    const newer = this._offset > 0
    const older = this._offset + this._log.length < this._total
    if (!newer && !older) return nothing
    return html`<div class="d-flex justify-content-between align-items-center small">
      <button
        type="button"
        class="btn btn-sm btn-outline-secondary nt-history-newer"
        ?disabled=${!newer}
        @click=${() => this._page(-1)}
      >
        ← Newer
      </button>
      <span class="text-body-secondary">
        ${this._offset + 1}–${this._offset + this._log.length} of ${this._total}
      </span>
      <button
        type="button"
        class="btn btn-sm btn-outline-secondary nt-history-older"
        ?disabled=${!older}
        @click=${() => this._page(1)}
      >
        Older →
      </button>
    </div>`
  }
}

customElements.define('nt-history', HistoryTable)
