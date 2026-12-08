// Shared shapes and status helpers. Imported by both the panel and the worker, so it must stay
// free of Node and of `orca` runtime imports.

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export type RepoContext = {
  /** `owner/name`, or null when no GitHub repo could be resolved. */
  repo: string | null
  branch: string | null
  /** How the repo was found: the `repo` setting, the focused workspace's git remote, or nothing. */
  source: 'setting' | 'workspace' | 'none'
  workspaceName?: string
  error?: string
}

export type Run = {
  id: number
  name: string
  title: string
  workflowId: number
  runNumber: number
  attempt: number
  status: string
  conclusion: string | null
  branch: string
  event: string
  actor: string
  sha: string
  url: string
  createdAt: number
  startedAt: number
  updatedAt: number
}

export type WorkflowStats = {
  id: number
  name: string
  path: string
  state: string
  url: string
  total: number
  passed: number
  failed: number
  /** 0–100, of completed runs that passed; null when none completed. */
  successRate: number | null
  /** Median wall time of completed runs, in seconds. */
  medianSeconds: number | null
  /** Newest first, at most 12. */
  recent: { id: number; status: string; conclusion: string | null; branch: string }[]
  lastRunAt: number | null
}

export type Step = {
  number: number
  name: string
  status: string
  conclusion: string | null
  startedAt: number | null
  completedAt: number | null
}

export type Job = {
  id: number
  name: string
  status: string
  conclusion: string | null
  startedAt: number | null
  completedAt: number | null
  url: string
  runner: string | null
  steps: Step[]
}

export type RunDetail = { run: Run; jobs: Job[] }

/** Every answer carries `error` instead of throwing, so the panel can show GitHub's message. */
export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

const RUNNING = new Set(['in_progress', 'queued', 'waiting', 'pending', 'requested'])

export function isActive(status: string): boolean {
  return RUNNING.has(status)
}

/** One word for a run, job or step: what a person would say about it. */
export function stateOf(status: string, conclusion: string | null): string {
  if (status === 'queued' || status === 'waiting' || status === 'pending' || status === 'requested')
    return 'queued'
  if (status === 'in_progress') return 'running'
  switch (conclusion) {
    case 'success':
      return 'passed'
    case 'failure':
    case 'startup_failure':
      return 'failed'
    case 'timed_out':
      return 'timed out'
    case 'cancelled':
      return 'cancelled'
    case 'skipped':
      return 'skipped'
    case 'action_required':
      return 'needs action'
    case 'neutral':
      return 'neutral'
    case 'stale':
      return 'stale'
    default:
      return conclusion ?? status
  }
}

export function toneOf(status: string, conclusion: string | null): Tone {
  const state = stateOf(status, conclusion)
  if (state === 'passed') return 'success'
  if (state === 'failed' || state === 'timed out') return 'danger'
  if (state === 'running' || state === 'queued' || state === 'needs action') return 'warning'
  return 'neutral'
}

/** A one-character glyph so tables read at a glance even without colour. */
export function glyphOf(status: string, conclusion: string | null): string {
  const state = stateOf(status, conclusion)
  if (state === 'passed') return '✓'
  if (state === 'failed' || state === 'timed out') return '✗'
  if (state === 'running') return '●'
  if (state === 'queued') return '○'
  if (state === 'cancelled') return '⊘'
  if (state === 'skipped') return '–'
  return '•'
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0)
    return '—'
  const s = Math.round(seconds)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rem = s % 60
  if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

/** Longest gap between start and `updated_at` still trusted as the run's duration. */
const MAX_TRUSTED_SECONDS = 24 * 3600

/**
 * The runs list has no completion time, so this uses `updated_at`, which GitHub keeps bumping
 * after a run ends (log and artifact expiry, for example). A gap over a day is drift, not
 * runtime, so it reads as unknown. The run detail uses its jobs' real times instead.
 */
export function runSeconds(run: Pick<Run, 'status' | 'startedAt' | 'updatedAt'>): number | null {
  if (isActive(run.status) || !run.startedAt || !run.updatedAt) return null
  const seconds = (run.updatedAt - run.startedAt) / 1000
  return seconds >= 0 && seconds <= MAX_TRUSTED_SECONDS ? seconds : null
}

/** Wall time from the first job's start to the last job's end; null while any job runs. */
export function jobsSeconds(jobs: { startedAt: number | null; completedAt: number | null }[]): number | null {
  const timed = jobs.filter((j) => j.startedAt)
  if (!timed.length || timed.some((j) => !j.completedAt)) return null
  const start = Math.min(...timed.map((j) => j.startedAt as number))
  const end = Math.max(...timed.map((j) => j.completedAt as number))
  return Math.max(0, (end - start) / 1000)
}

export function spanSeconds(start: number | null, end: number | null): number | null {
  if (!start || !end) return null
  return Math.max(0, (end - start) / 1000)
}

/** Parses `owner/name` out of any GitHub remote URL form; null for other hosts. */
export function parseGitHubRemote(url: string): string | null {
  const trimmed = url.trim()
  const m =
    /^(?:git@|ssh:\/\/git@)github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed) ??
    /^(?:https?|git):\/\/(?:[^@/\s]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      trimmed
    )
  return m ? `${m[1]}/${m[2]}` : null
}

export function isRepoSlug(value: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.trim())
}
