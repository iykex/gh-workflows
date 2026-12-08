// `orca plugin check` renders the panel once per scenario with the worker on a fresh host.
// `fixture: true` makes the worker serve sample data instead of calling GitHub.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  sample: { storage: { fixture: true } },
  noRepo: { results: { 'workspace.readContext': null } }
})
