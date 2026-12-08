import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { fixtureDetail, fixtureRuns, fixtureWorkflows } from './fixtures'

const host = () =>
  mockHost({
    requests: {
      'gh.context': () => ({ repo: 'acme/app', branch: 'main', source: 'workspace' as const }),
      'gh.runs': () => ({ ok: true as const, data: fixtureRuns }),
      'gh.workflows': () => ({ ok: true as const, data: fixtureWorkflows }),
      'gh.run': ({ runId }) => ({ ok: true as const, data: fixtureDetail(runId) }),
      'gh.action': () => ({ ok: true as const, data: null })
    }
  })

test('lists runs and opens a run with its jobs', async () => {
  const view = await mount(panel, { host: host() })
  assert.equal(view.rowsOf({ label: 'Workflow runs' }).length, fixtureRuns.length)
  await view.activateRow({ label: 'Workflow runs' }, '1002')
  assert.ok(view.find({ text: 'Re-run failed' }))
  assert.ok(view.summary().some((l) => l.startsWith('Tree "Jobs and steps"')))
  await view.press({ text: 'Re-run failed' })
  assert.ok(view.find({ text: 'Failed jobs re-running.' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows workflow health', async () => {
  const view = await mount(panel, { host: host() })
  await view.select({ label: 'View' }, 'workflows')
  assert.ok(view.find({ type: 'Card', label: 'Deploy' }) ?? view.findAll({ type: 'Card' }).length === 3, view.summary().join('\n'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('explains when there is no repo', async () => {
  const view = await mount(panel, {
    host: mockHost({ requests: { 'gh.context': () => ({ repo: null, branch: null, source: 'none' as const, error: 'No remote' }) } })
  })
  assert.ok(view.summary().some((l) => l.includes('No GitHub repo')), view.summary().join('\n'))
  await view.unmount()
})
