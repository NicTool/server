import { LitElement, html, nothing } from 'lit'
import { live } from 'lit/directives/live.js'

import { RESOURCES, may } from '../lib/permissions.js'

const COLUMNS = [
  ['create', 'Create'],
  ['write', 'Edit'],
  ['delete', 'Delete'],
  ['delegate', 'Delegate'],
]

/**
 * <nt-permission-grid .value=${flat} .held=${flat}>
 *
 * Checkboxes for a user's or group's permissions. One the editor doesn't hold
 * is disabled, as the API refuses to change it. Emits `permissions-change`
 * ({ value }).
 */
export class PermissionGrid extends LitElement {
  static properties = {
    value: { attribute: false },
    held: { attribute: false },
    readonly: { type: Boolean },
  }

  createRenderRoot() {
    return this
  }

  constructor() {
    super()
    this.value = {}
    this.held = null
    this.readonly = false
  }

  _onChange(field, e) {
    this.value = { ...this.value, [field]: e.target.checked }
    this.dispatchEvent(
      new CustomEvent('permissions-change', {
        detail: { value: this.value },
        bubbles: true,
        composed: true,
      }),
    )
  }

  _checkbox(field, label) {
    const held = may(this.held, field)
    return html`<input
      class="form-check-input"
      type="checkbox"
      data-field=${field}
      aria-label=${label}
      title=${held ? nothing : "You don't have this permission, so you can't change it"}
      .checked=${live(this.value[field] === true)}
      ?disabled=${this.readonly || !held}
      @change=${(e) => this._onChange(field, e)}
    />`
  }

  render() {
    return html`
      <table class="table table-sm align-middle mb-2">
        <thead>
          <tr>
            <th></th>
            ${COLUMNS.map(([, label]) => html`<th class="text-center">${label}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${RESOURCES.map(
            ({ type, label, actions }) => html`
              <tr>
                <th class="fw-normal" scope="row">${label}</th>
                ${COLUMNS.map(
                  ([action, verb]) => html`
                    <td class="text-center">
                      ${
                        actions.includes(action)
                          ? this._checkbox(`${type}_${action}`, `${label}: ${verb}`)
                          : nothing
                      }
                    </td>
                  `,
                )}
              </tr>
            `,
          )}
        </tbody>
      </table>
      <label class="form-check-label">
        ${this._checkbox('self_write', 'Edit own profile and password')}
        <span class="ms-1">Edit own profile and password</span>
      </label>
    `
  }
}

customElements.define('nt-permission-grid', PermissionGrid)
