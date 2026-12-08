import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { setExec } from './github'

const run = (id: number, status: string, conclusion: string | null) => ({
  id, name: 'CI', display_title: 'msg', workflow_id: 7, run_number: id, status, conclusion,
  head_branch: 'main', event: 'push', actor: { login: 'me' }, head_sha: 'abcdef1234',
  html_url: `https://github.com/acme/app/actions/runs/${id}`,
  created_at: '2026-12-08T10:00:00Z', run_started_at: '2026-12-08T10:00:00Z', updated_at: '2026-12-08T10:05:00Z'
})

test('resolves the repo from the workspace remote and lists runs through gh', async () => {
  const calls: string[][] = []
  setExec(async (file, args) => {
    calls.push([file, ...args])
    if (file === 'git') return 'git@github.com:acme/app.git\n'
    return JSON.stringify({ workflow_runs: [run(2, 'completed', 'failure'), run(1, 'completed', 'success')] })
  })
  const host = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'app', terminals: [] },
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'app', path: '/src/app', branch: 'main', hostId: 'local' }], truncated: false }
    }
  })
  const worker = await mountWorker(main, { host, events: ['workspace.changed'] })
  const ctx = await worker.request('gh.context')
  assert.equal(ctx.repo, 'acme/app')
  assert.equal(ctx.branch, 'main')

  const runs = await worker.request('gh.runs', { repo: 'acme/app', branch: 'main', limit: 5 })
  assert.ok(runs.ok)
  if (runs.ok) {
    assert.equal(runs.data.length, 2)
    assert.equal(runs.data[0].conclusion, 'failure')
  }
  assert.ok(calls.some((c) => c.includes('repos/acme/app/actions/runs?per_page=5&branch=main')))
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reports gh errors as a message instead of throwing', async () => {
  setExec(async () => { throw new Error('gh: To get started with GitHub CLI, please run:  gh auth login') })
  const worker = await mountWorker(main, { host: mockHost({ settings: { repo: 'acme/app' } }), events: ['workspace.changed'] })
  const answer = await worker.request('gh.workflows', { repo: 'acme/app' })
  assert.equal(answer.ok, false)
  if (!answer.ok) assert.match(answer.error, /gh auth login/)
  await worker.deactivate()
})
