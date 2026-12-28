import MCR from 'monocart-coverage-reports'

import { coverageOptions } from './coverage.js'

export default function () {
  MCR(coverageOptions).cleanCache()
}
