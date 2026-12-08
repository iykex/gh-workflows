// GitHub access for the worker, through the `gh` CLI so it reuses the person's own login.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Job, Run, RunDetail, WorkflowStats } from './model'
import { isActive, runSeconds } from './model'

export type Exec = (file: string, args: string[], cwd?: string) => Promise<string>

/** Runs a program and resolves with stdout; rejects with stderr's message. Swapped out in tests. */
export let exec: Exec = (file, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd,
        timeout: 20_000,
        maxBuffer: 16 * 1024 * 1024,
        // GUI apps on macOS start with a bare PATH; add the usual install locations.
        env: {
          ...process.env,
          PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
            .filter(Boolean)
            .join(':'),
          GH_PROMPT_DISABLED: '1',
          NO_COLOR: '1'
        }
      },
      (error, stdout, stderr) => {
        if (error) {
          const message = String(stderr || error.message)
            .trim()
            .split('\n')
            .slice(-3)
            .join(' ')
          reject(new Error(message || 'command failed'))
        } else resolve(String(stdout))
      }
    )
  })

export function setExec(next: Exec): void {
  exec = next
}

const GH_CANDIDATES = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']

export function resolveGh(configured: string): string {
  if (configured.trim()) return configured.trim()
  return GH_CANDIDATES.find((p) => existsSync(p)) ?? 'gh'
}

export async function ghApi<T>(
  gh: string,
  path: string,
  method: 'GET' | 'POST' = 'GET'
): Promise<T> {
  const args = ['api', '-H', 'Accept: application/vnd.github+json', '-X', method, path]
  const out = await exec(gh, args)
  return (out.trim() ? JSON.parse(out) : null) as T
}

const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0)
const msOrNull = (iso: string | null | undefined): number | null => (iso ? Date.parse(iso) || null : null)

type ApiRun = {
  id: number
  name: string | null
  display_title?: string
  workflow_id: number
  run_number: number
  run_attempt?: number
  status: string
  conclusion: string | null
  head_branch: string | null
  event: string
  actor?: { login: string } | null
  triggering_actor?: { login: string } | null
  head_sha: string
  html_url: string
  created_at: string
  run_started_at?: string
  updated_at: string
}

export function toRun(r: ApiRun): Run {
  return {
    id: r.id,
    name: r.name ?? 'workflow',
    title: r.display_title ?? r.name ?? '',
    workflowId: r.workflow_id,
    runNumber: r.run_number,
    attempt: r.run_attempt ?? 1,
    status: r.status,
    conclusion: r.conclusion,
    branch: r.head_branch ?? '',
    event: r.event,
    actor: r.triggering_actor?.login ?? r.actor?.login ?? '',
    sha: r.head_sha,
    url: r.html_url,
    createdAt: ms(r.created_at),
    startedAt: ms(r.run_started_at ?? r.created_at),
    updatedAt: ms(r.updated_at)
  }
}

export async function listRuns(
  gh: string,
  repo: string,
  opts: { branch?: string | null; workflowId?: number | null; limit?: number }
): Promise<Run[]> {
  const q = new URLSearchParams({ per_page: String(Math.min(Math.max(opts.limit ?? 30, 1), 100)) })
  if (opts.branch) q.set('branch', opts.branch)
  const base = opts.workflowId
    ? `repos/${repo}/actions/workflows/${opts.workflowId}/runs`
    : `repos/${repo}/actions/runs`
  const body = await ghApi<{ workflow_runs: ApiRun[] }>(gh, `${base}?${q}`)
  return (body?.workflow_runs ?? []).map(toRun)
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

type ApiWorkflow = { id: number; name: string; path: string; state: string; html_url: string }

export function buildStats(workflows: ApiWorkflow[], runs: Run[]): WorkflowStats[] {
  return workflows
    .map((w) => {
      const mine = runs.filter((r) => r.workflowId === w.id)
      const done = mine.filter((r) => !isActive(r.status) && r.conclusion !== 'skipped' && r.conclusion !== 'cancelled')
      const passed = done.filter((r) => r.conclusion === 'success').length
      const durations = mine.map(runSeconds).filter((s): s is number => s !== null)
      return {
        id: w.id,
        name: w.name,
        path: w.path,
        state: w.state,
        url: w.html_url,
        total: mine.length,
        passed,
        failed: done.length - passed,
        successRate: done.length ? Math.round((passed / done.length) * 100) : null,
        medianSeconds: median(durations),
        recent: mine.slice(0, 12).map((r) => ({
          id: r.id,
          status: r.status,
          conclusion: r.conclusion,
          branch: r.branch
        })),
        lastRunAt: mine[0]?.createdAt ?? null
      }
    })
    .sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0) || a.name.localeCompare(b.name))
}

export async function workflowStats(gh: string, repo: string): Promise<WorkflowStats[]> {
  const [wf, runs] = await Promise.all([
    ghApi<{ workflows: ApiWorkflow[] }>(gh, `repos/${repo}/actions/workflows?per_page=100`),
    listRuns(gh, repo, { limit: 100 })
  ])
  return buildStats(wf?.workflows ?? [], runs)
}

type ApiJob = {
  id: number
  name: string
  status: string
  conclusion: string | null
  started_at: string | null
  completed_at: string | null
  html_url: string
  runner_name?: string | null
  steps?: {
    number: number
    name: string
    status: string
    conclusion: string | null
    started_at?: string | null
    completed_at?: string | null
  }[]
}

export function toJob(j: ApiJob): Job {
  return {
    id: j.id,
    name: j.name,
    status: j.status,
    conclusion: j.conclusion,
    startedAt: msOrNull(j.started_at),
    completedAt: msOrNull(j.completed_at),
    url: j.html_url,
    runner: j.runner_name ?? null,
    steps: (j.steps ?? []).map((s) => ({
      number: s.number,
      name: s.name,
      status: s.status,
      conclusion: s.conclusion,
      startedAt: msOrNull(s.started_at),
      completedAt: msOrNull(s.completed_at)
    }))
  }
}

export async function runDetail(gh: string, repo: string, runId: number): Promise<RunDetail> {
  const [run, jobs] = await Promise.all([
    ghApi<ApiRun>(gh, `repos/${repo}/actions/runs/${runId}`),
    ghApi<{ jobs: ApiJob[] }>(gh, `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)
  ])
  return { run: toRun(run), jobs: (jobs?.jobs ?? []).map(toJob) }
}

export async function runAction(
  gh: string,
  repo: string,
  runId: number,
  action: 'rerun' | 'rerun-failed' | 'cancel'
): Promise<void> {
  const suffix = action === 'rerun' ? 'rerun' : action === 'rerun-failed' ? 'rerun-failed-jobs' : 'cancel'
  await ghApi(gh, `repos/${repo}/actions/runs/${runId}/${suffix}`, 'POST')
}

export async function remoteRepo(cwd: string): Promise<string | null> {
  try {
    return (await exec('git', ['remote', 'get-url', 'origin'], cwd)).trim() || null
  } catch {
    return null
  }
}

export function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/ENOENT/.test(message) || /not found/i.test(message) && /gh/.test(message))
    return 'GitHub CLI (gh) not found. Install it (brew install gh) or set its path in Settings.'
  if (/auth login|not logged|authentication/i.test(message))
    return 'gh is not signed in. Run `gh auth login` in a terminal.'
  if (/HTTP 404/.test(message)) return 'Not found on GitHub (check the repo name and your access).'
  if (/HTTP 403/.test(message) && /rate limit/i.test(message)) return 'GitHub rate limit reached; try again shortly.'
  return message
}
