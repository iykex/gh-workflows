// The plugin's worker: answers the panel, and (because the plugin has a status bar item) keeps
// running while the plugin is enabled, polling the focused workspace's latest run.
import type { OrcaWorkerApi } from 'orca/worker'
import { fixtureDetail, fixtureRuns, fixtureWorkflows } from './fixtures'
import {
  friendlyError,
  listRuns,
  remoteRepo,
  resolveGh,
  runAction,
  runDetail,
  workflowStats
} from './github'
import type { RepoContext, Result, Run } from './model'
import { glyphOf, isActive, isRepoSlug, parseGitHubRemote, stateOf, toneOf } from './model'

const STATUS_ITEM = 'ci-status'

let timer: ReturnType<typeof setInterval> | undefined

type Settings = {
  repo: string
  ghPath: string
  refreshSeconds: number
  notify: boolean
}

async function readSettings(orca: OrcaWorkerApi): Promise<Settings> {
  const all = (await orca.settings.get().catch(() => ({}))) as Record<string, unknown>
  const num = Number(all.refreshSeconds)
  return {
    repo: typeof all.repo === 'string' ? all.repo : '',
    ghPath: typeof all.ghPath === 'string' ? all.ghPath : '',
    refreshSeconds: Number.isFinite(num) && num >= 15 ? num : 60,
    notify: all.notify !== false
  }
}

async function fixtureMode(orca: OrcaWorkerApi): Promise<boolean> {
  return (await orca.storage.get('fixture').catch(() => null)) === true
}

async function attempt<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true as const, data: await fn() }
  } catch (error) {
    return { ok: false, error: friendlyError(error) }
  }
}

/** Workspace id -> `owner/name` (or null), so the poll doesn't run git every time. */
const repoCache = new Map<string, string | null>()

export async function resolveContext(orca: OrcaWorkerApi): Promise<RepoContext> {
  if (await fixtureMode(orca)) return { repo: 'acme/app', branch: 'main', source: 'workspace', workspaceName: 'app' }
  const settings = await readSettings(orca)
  const ctx = await orca.host.call('workspace.readContext').catch(() => null)
  const branch = ctx?.branch ? ctx.branch.replace(/^refs\/heads\//, '') : null
  if (settings.repo.trim()) {
    if (!isRepoSlug(settings.repo))
      return { repo: null, branch, source: 'setting', error: `The repo setting "${settings.repo}" is not owner/name.` }
    return { repo: settings.repo.trim(), branch, source: 'setting', workspaceName: ctx?.displayName }
  }
  if (!ctx?.workspaceId)
    return { repo: null, branch: null, source: 'none', error: 'Focus a workspace, or set a repo in Settings → Plugins → GitHub Workflows.' }

  let repo = repoCache.get(ctx.workspaceId)
  if (repo === undefined) {
    const list = await orca.host.call('workspace.list').catch(() => null)
    const ws = list?.workspaces.find((w) => w.id === ctx.workspaceId)
    if (ws && ws.hostId && ws.hostId !== 'local')
      return { repo: null, branch, source: 'none', workspaceName: ctx.displayName, error: 'This workspace is on a remote host; set the repo in Settings to watch it.' }
    const remote = ws ? await remoteRepo(ws.path) : null
    repo = remote ? parseGitHubRemote(remote) : null
    repoCache.set(ctx.workspaceId, repo)
  }
  if (!repo)
    return { repo: null, branch, source: 'none', workspaceName: ctx.displayName, error: `"${ctx.displayName}" has no GitHub origin remote.` }
  return { repo, branch, source: 'workspace', workspaceName: ctx.displayName }
}

async function setStatus(orca: OrcaWorkerApi, params: Record<string, unknown>): Promise<void> {
  await orca.host.call('statusBar.update', { id: STATUS_ITEM, ...params } as never).catch(() => {})
}

export default function activate(orca: OrcaWorkerApi): void {
  const gh = async () => resolveGh((await readSettings(orca)).ghPath)

  // Orca accepts only plain JSON: drop fields left undefined.
  orca.panels.handle('gh.context', async () => JSON.parse(JSON.stringify(await resolveContext(orca))))

  orca.panels.handle('gh.runs', async ({ repo, branch, workflowId, limit }) => {
    if (await fixtureMode(orca))
      return { ok: true as const, data: fixtureRuns.filter((r) => (!branch || r.branch === branch) && (!workflowId || r.workflowId === workflowId)) }
    return attempt(async () => listRuns(await gh(), repo, { branch, workflowId, limit }))
  })

  orca.panels.handle('gh.workflows', async ({ repo }) => {
    if (await fixtureMode(orca)) return { ok: true as const, data: fixtureWorkflows }
    return attempt(async () => workflowStats(await gh(), repo))
  })

  orca.panels.handle('gh.run', async ({ repo, runId }) => {
    if (await fixtureMode(orca)) return { ok: true as const, data: fixtureDetail(runId) }
    return attempt(async () => runDetail(await gh(), repo, runId))
  })

  orca.panels.handle('gh.action', async ({ repo, runId, action }) => {
    if (await fixtureMode(orca)) return { ok: true as const, data: null }
    const result = await attempt(async () => runAction(await gh(), repo, runId, action))
    if (result.ok) setTimeout(() => void poll(), 3000)
    return result.ok ? { ok: true as const, data: null } : result
  })

  orca.commands.register('gh-workflows.refresh', async () => {
    await poll()
    return 'Refreshed GitHub workflow status.'
  })

  // ---- Status bar poll ---------------------------------------------------------------------
  let lastKey = ''
  let lastSignature = ''
  let lastStates = new Map<number, string>()
  let polling = false

  async function poll(): Promise<void> {
    if (polling) return
    polling = true
    try {
      const ctx = await resolveContext(orca)
      if (!ctx.repo) {
        await setStatus(orca, { text: 'Actions: no repo', icon: 'activity', tone: 'neutral', tooltip: ctx.error ?? 'No GitHub repo', visible: true })
        lastSignature = ''
        return
      }
      const key = `${ctx.repo}@${ctx.branch ?? ''}`
      const runs: Run[] = (await fixtureMode(orca))
        ? fixtureRuns.filter((r) => r.branch === ctx.branch)
        : await listRuns(await gh(), ctx.repo, { branch: ctx.branch, limit: 10 })

      await updateStatusBar(ctx, runs)

      const signature = runs.map((r) => `${r.id}:${r.status}:${r.conclusion}`).join(',')
      if (key === lastKey && signature !== lastSignature) {
        orca.panels.post('gh.changed', { repo: ctx.repo, branch: ctx.branch })
        await notifyFinished(ctx, runs)
      }
      lastKey = key
      lastSignature = signature
      lastStates = new Map(runs.map((r) => [r.id, r.status]))
    } catch (error) {
      await setStatus(orca, { text: 'Actions: error', icon: 'warning', tone: 'warning', tooltip: friendlyError(error), visible: true })
    } finally {
      polling = false
    }
  }

  async function updateStatusBar(ctx: RepoContext, runs: Run[]): Promise<void> {
    if (!runs.length) {
      await setStatus(orca, { text: `${ctx.branch ?? ctx.repo}: no runs`, icon: 'activity', tone: 'neutral', tooltip: `${ctx.repo} — no workflow runs on ${ctx.branch ?? 'any branch'}`, visible: true })
      return
    }
    // The newest run of each workflow on this branch decides the branch's health.
    const latest = new Map<number, Run>()
    for (const r of runs) if (!latest.has(r.workflowId)) latest.set(r.workflowId, r)
    const heads = [...latest.values()]
    const running = heads.filter((r) => isActive(r.status)).length
    const failing = heads.filter((r) => toneOf(r.status, r.conclusion) === 'danger')
    const tone = failing.length ? 'danger' : running ? 'warning' : 'success'
    const icon = failing.length ? 'error' : running ? 'play' : 'check'
    const label = failing.length ? `${failing.length} failing` : running ? `${running} running` : 'passing'
    const tooltip = [`${ctx.repo} @ ${ctx.branch ?? '—'}`, ...heads.map((r) => `${glyphOf(r.status, r.conclusion)} ${r.name}: ${stateOf(r.status, r.conclusion)}`)].join('\n')
    await setStatus(orca, { text: `CI ${label}`, icon, tone, tooltip: tooltip.slice(0, 900), visible: true })
  }

  async function notifyFinished(ctx: RepoContext, runs: Run[]): Promise<void> {
    if (!(await readSettings(orca)).notify) return
    for (const r of runs) {
      const before = lastStates.get(r.id)
      if (before && isActive(before) && !isActive(r.status)) {
        const state = stateOf(r.status, r.conclusion)
        await orca.host
          .call('notifications.show', { title: `${r.name} ${state}`, body: `${ctx.repo} @ ${r.branch} — ${r.title}`.slice(0, 200) })
          .catch(() => {})
      }
    }
  }

  async function schedule(): Promise<void> {
    if (timer) clearInterval(timer)
    const { refreshSeconds } = await readSettings(orca)
    timer = setInterval(() => void poll(), refreshSeconds * 1000)
  }

  orca.events.on('workspace.changed', () => void poll())
  orca.settings.onDidChange(() => {
    repoCache.clear()
    void schedule()
    void poll()
  })

  void schedule()
  void poll()
}

export function deactivate(): void {
  if (timer) clearInterval(timer)
  timer = undefined
  repoCache.clear()
}
