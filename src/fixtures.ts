// Sample data the worker serves when storage holds `fixture: true` (used by `orca plugin check`
// and the tests), so the panel can be previewed without reaching GitHub.
import type { Job, Run, RunDetail, WorkflowStats } from './model'
import { buildStats } from './github'

const NOW = Date.UTC(2026, 11, 8, 15, 0, 0)
const min = 60_000

function run(
  i: number,
  wf: [number, string],
  status: string,
  conclusion: string | null,
  branch: string,
  ageMin: number,
  durMin: number
): Run {
  const createdAt = NOW - ageMin * min
  return {
    id: 1000 + i,
    name: wf[1],
    title: ['Fix flaky login test', 'Bump deps', 'Add workflow panel', 'Refactor API client'][i % 4],
    workflowId: wf[0],
    runNumber: 400 - i,
    attempt: 1,
    status,
    conclusion,
    branch,
    event: i % 3 ? 'push' : 'pull_request',
    actor: 'octocat',
    sha: `abc${i}def0123456789`,
    url: `https://github.com/acme/app/actions/runs/${1000 + i}`,
    createdAt,
    startedAt: createdAt,
    updatedAt: status === 'completed' ? createdAt + durMin * min : NOW
  }
}

const CI: [number, string] = [1, 'CI']
const DEPLOY: [number, string] = [2, 'Deploy']
const LINT: [number, string] = [3, 'Lint']

export const fixtureRuns: Run[] = [
  run(0, CI, 'in_progress', null, 'main', 3, 0),
  run(1, LINT, 'completed', 'success', 'main', 4, 1),
  run(2, CI, 'completed', 'failure', 'feature/panel', 35, 7),
  run(3, DEPLOY, 'completed', 'success', 'main', 60, 4),
  run(4, CI, 'completed', 'success', 'main', 90, 6),
  run(5, LINT, 'completed', 'success', 'feature/panel', 120, 1),
  run(6, CI, 'completed', 'cancelled', 'main', 180, 2),
  run(7, DEPLOY, 'completed', 'failure', 'main', 240, 3),
  run(8, CI, 'completed', 'success', 'main', 300, 5),
  run(9, CI, 'queued', null, 'feature/panel', 1, 0)
]

export const fixtureWorkflows: WorkflowStats[] = buildStats(
  [
    { id: 1, name: 'CI', path: '.github/workflows/ci.yml', state: 'active', html_url: 'https://github.com/acme/app/actions/workflows/ci.yml' },
    { id: 2, name: 'Deploy', path: '.github/workflows/deploy.yml', state: 'active', html_url: 'https://github.com/acme/app/actions/workflows/deploy.yml' },
    { id: 3, name: 'Lint', path: '.github/workflows/lint.yml', state: 'active', html_url: 'https://github.com/acme/app/actions/workflows/lint.yml' }
  ],
  fixtureRuns
)

function job(id: number, name: string, conclusion: string | null, startMin: number, durMin: number, steps: [string, string | null][]): Job {
  const startedAt = NOW - 40 * min + startMin * min
  const completedAt = conclusion ? startedAt + durMin * min : null
  const per = (durMin * min) / steps.length
  return {
    id,
    name,
    status: conclusion ? 'completed' : 'in_progress',
    conclusion,
    startedAt,
    completedAt,
    url: `https://github.com/acme/app/actions/runs/1002/job/${id}`,
    runner: 'ubuntu-latest',
    steps: steps.map(([n, c], i) => ({
      number: i + 1,
      name: n,
      status: c ? 'completed' : i === steps.findIndex(([, x]) => !x) ? 'in_progress' : 'queued',
      conclusion: c,
      startedAt: c ? startedAt + i * per : null,
      completedAt: c ? startedAt + (i + 1) * per : null
    }))
  }
}

export function fixtureDetail(runId: number): RunDetail {
  const r = fixtureRuns.find((x) => x.id === runId) ?? fixtureRuns[2]
  return {
    run: r,
    jobs: [
      job(1, 'build', 'success', 0, 3, [['Set up job', 'success'], ['Checkout', 'success'], ['Install', 'success'], ['Build', 'success']]),
      job(2, 'test (node 20)', 'failure', 3, 4, [['Set up job', 'success'], ['Install', 'success'], ['Test', 'failure'], ['Upload coverage', 'skipped']]),
      job(3, 'test (node 22)', 'success', 3, 3, [['Set up job', 'success'], ['Install', 'success'], ['Test', 'success']]),
      job(4, 'e2e', 'skipped', 7, 0, [['Set up job', 'skipped']])
    ]
  }
}
