// GitHub Actions for the focused workspace: recent runs, per-workflow health and a run's jobs.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Code,
  EmptyState,
  Heading,
  IconButton,
  KeyValue,
  on,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  shell,
  Skeleton,
  Stack,
  Switch,
  Tab,
  Table,
  Tabs,
  Text,
  Tree,
  type PanelContext,
  type TableRow,
  type TreeItem
} from 'orca'
import type { Job, RepoContext, Run, RunDetail, WorkflowStats } from './model'
import { formatDuration, glyphOf, isActive, jobsSeconds, runSeconds, spanSeconds, stateOf, toneOf } from './model'

type Loadable<T> = { state: 'idle' | 'loading' } | { state: 'ok'; data: T } | { state: 'error'; error: string }

const context = atom<RepoContext | null>(null)
const runs = atom<Loadable<Run[]>>({ state: 'idle' })
const workflows = atom<Loadable<WorkflowStats[]>>({ state: 'idle' })
const detail = atom<Loadable<RunDetail>>({ state: 'idle' })
const selectedRun = atom<number | null>(null)
const busy = atom<string | null>(null)
const notice = atom<{ tone: 'success' | 'danger'; text: string } | null>(null)

const tab = atom('tab', 'runs', { persist: 'plugin' })
const branchOnly = atom('branchOnly', false, { persist: 'plugin' })
const workflowFilter = atom('workflowFilter', 'all')

// ---- data -------------------------------------------------------------------------------------

async function loadContext(): Promise<void> {
  const ctx = await plugin.request('gh.context').catch((e: Error) => ({
    repo: null,
    branch: null,
    source: 'none' as const,
    error: e.message
  }))
  const before = read(context)
  set(context, ctx)
  if (before?.repo !== ctx.repo) {
    set(selectedRun, null)
    set(workflowFilter, 'all')
  }
  await Promise.all([loadRuns(), loadWorkflows()])
}

async function loadRuns(quiet = false): Promise<void> {
  const ctx = read(context)
  if (!ctx?.repo) return
  if (!quiet || read(runs).state !== 'ok') set(runs, { state: 'loading' })
  const filter = read(workflowFilter)
  const answer = await plugin
    .request('gh.runs', {
      repo: ctx.repo,
      branch: read(branchOnly) ? ctx.branch : null,
      workflowId: filter === 'all' ? null : Number(filter),
      limit: 40
    })
    .catch((e: Error) => ({ ok: false as const, error: e.message }))
  set(runs, answer.ok ? { state: 'ok', data: answer.data } : { state: 'error', error: answer.error })
}

async function loadWorkflows(quiet = false): Promise<void> {
  const ctx = read(context)
  if (!ctx?.repo) return
  if (!quiet || read(workflows).state !== 'ok') set(workflows, { state: 'loading' })
  const answer = await plugin
    .request('gh.workflows', { repo: ctx.repo }, { timeoutMs: 60_000 })
    .catch((e: Error) => ({ ok: false as const, error: e.message }))
  set(workflows, answer.ok ? { state: 'ok', data: answer.data } : { state: 'error', error: answer.error })
}

async function loadDetail(runId: number, quiet = false): Promise<void> {
  const ctx = read(context)
  if (!ctx?.repo) return
  if (!quiet) set(detail, { state: 'loading' })
  const answer = await plugin
    .request('gh.run', { repo: ctx.repo, runId })
    .catch((e: Error) => ({ ok: false as const, error: e.message }))
  if (read(selectedRun) !== runId) return
  set(detail, answer.ok ? { state: 'ok', data: answer.data } : { state: 'error', error: answer.error })
}

function openRun(runId: number): void {
  set(selectedRun, runId)
  set(notice, null)
  void loadDetail(runId)
}

function refreshAll(): void {
  const id = read(selectedRun)
  if (id !== null) void loadDetail(id)
  void loadContext()
}

async function act(runId: number, action: 'rerun' | 'rerun-failed' | 'cancel'): Promise<void> {
  const ctx = read(context)
  if (!ctx?.repo) return
  set(busy, action)
  const answer = await plugin
    .request('gh.action', { repo: ctx.repo, runId, action })
    .catch((e: Error) => ({ ok: false as const, error: e.message }))
  set(busy, null)
  const verb = action === 'cancel' ? 'Cancel requested' : action === 'rerun' ? 'Re-run started' : 'Failed jobs re-running'
  set(notice, answer.ok ? { tone: 'success', text: `${verb}.` } : { tone: 'danger', text: answer.error })
  if (answer.ok) {
    void loadDetail(runId, true)
    void loadRuns(true)
  }
}

function openUrl(url: string): void {
  void shell.openExternal(url).catch(() => {})
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('gh.changed', (payload) => {
      if (payload.repo !== read(context)?.repo) return
      void loadRuns(true)
      void loadWorkflows(true)
      const id = read(selectedRun)
      if (id !== null) void loadDetail(id, true)
    }),
    // Fires once on subscribe and whenever focus moves to another workspace.
    on('workspace.changed', () => void loadContext())
  )
  void loadContext()
}

// ---- views ------------------------------------------------------------------------------------

function StateBadge({ status, conclusion }: { status: string; conclusion: string | null }) {
  return (
    <Badge tone={toneOf(status, conclusion)}>
      {glyphOf(status, conclusion)} {stateOf(status, conclusion)}
    </Badge>
  )
}

function Summary({ list }: { list: Run[] }) {
  const passed = list.filter((r) => toneOf(r.status, r.conclusion) === 'success').length
  const failed = list.filter((r) => toneOf(r.status, r.conclusion) === 'danger').length
  const active = list.filter((r) => isActive(r.status)).length
  return (
    <Row gap="xs" wrap>
      <Badge tone={passed ? 'success' : 'neutral'}>{passed} passed</Badge>
      <Badge tone={failed ? 'danger' : 'neutral'}>{failed} failed</Badge>
      <Badge tone={active ? 'warning' : 'neutral'}>{active} active</Badge>
    </Row>
  )
}

function RunsTab() {
  const ctx = read(context)
  const data = read(runs)
  const wf = read(workflows)
  const options = [
    { value: 'all', label: 'All workflows' },
    ...(wf.state === 'ok' ? wf.data.map((w) => ({ value: String(w.id), label: w.name })) : [])
  ]
  const list = data.state === 'ok' ? data.data : []
  const rows: TableRow[] = list.map((r) => ({
    key: String(r.id),
    cells: {
      state: `${glyphOf(r.status, r.conclusion)} ${stateOf(r.status, r.conclusion)}`,
      workflow: r.name,
      title: r.title,
      branch: r.branch,
      when: { type: 'relative', at: r.createdAt, format: 'short' },
      took: isActive(r.status)
        ? { type: 'relative', at: r.startedAt, format: 'duration' }
        : formatDuration(runSeconds(r))
    }
  }))
  return (
    <Stack gap="sm">
      <Row gap="sm" wrap align="center">
        <Select
          label="Workflow"
          labelHidden
          value={read(workflowFilter)}
          options={options}
          onChange={(v) => {
            set(workflowFilter, v)
            void loadRuns()
          }}
        />
        <Switch
          label={ctx?.branch ? `Only ${ctx.branch}` : 'Current branch only'}
          checked={read(branchOnly)}
          disabled={!ctx?.branch}
          onChange={(v) => {
            set(branchOnly, v)
            void loadRuns()
          }}
        />
      </Row>
      {data.state === 'error' ? (
        <Callout tone="danger" title="Couldn't load runs" icon="error">
          <Text>{data.error}</Text>
        </Callout>
      ) : (
        <Stack gap="sm">
          {data.state === 'ok' && list.length > 0 && <Summary list={list} />}
          <Table
            label="Workflow runs"
            columns={[
              { key: 'state', label: 'Status', width: 'sm' },
              { key: 'workflow', label: 'Workflow', minWidth: 'sm' },
              { key: 'title', label: 'Commit', hideBelow: 'md' },
              { key: 'branch', label: 'Branch', hideBelow: 'md' },
              { key: 'when', label: 'When', width: 'sm', align: 'end' },
              { key: 'took', label: 'Took', width: 'xs', align: 'end', hideBelow: 'sm' }
            ]}
            rows={rows}
            loading={data.state === 'loading' || data.state === 'idle'}
            emptyText="No runs match."
            maxHeight="lg"
            selectionMode="single"
            onSelectionChange={({ keys }) => keys[0] && openRun(Number(keys[0]))}
            onRowAction={({ key }) => openRun(Number(key))}
          />
          <Text muted size="xs">
            Select a run to see its jobs and steps.
          </Text>
        </Stack>
      )}
    </Stack>
  )
}

/** The last runs as a strip of coloured marks, oldest on the left. */
function RunStrip({ recent }: { recent: WorkflowStats['recent'] }) {
  if (!recent.length) return <Text muted size="xs">No recent runs</Text>
  return (
    <Row gap="xs" wrap>
      {[...recent].reverse().map((r) => (
        <Badge tone={toneOf(r.status, r.conclusion)}>{glyphOf(r.status, r.conclusion)}</Badge>
      ))}
    </Row>
  )
}

function WorkflowsTab() {
  const data = read(workflows)
  if (data.state === 'error')
    return (
      <Callout tone="danger" title="Couldn't load workflows" icon="error">
        <Text>{data.error}</Text>
      </Callout>
    )
  if (data.state !== 'ok') return <Skeleton shape="block" lines={4} label="Loading workflows" />
  if (!data.data.length)
    return <EmptyState icon="activity" title="No workflows" description="This repo has no files in .github/workflows." />
  return (
    <Stack gap="sm">
      <Text muted size="xs">
        Health from the repo's last 100 runs across all branches.
      </Text>
      {data.data.map((w) => (
        <Card title={w.name} description={w.path}>
          <Stack gap="sm">
            <Row gap="xs" wrap align="center">
              <Badge tone={w.successRate === null ? 'neutral' : w.successRate >= 90 ? 'success' : w.successRate >= 70 ? 'warning' : 'danger'}>
                {w.successRate === null ? 'no data' : `${w.successRate}% pass`}
              </Badge>
              {w.state !== 'active' && <Badge tone="neutral">{w.state.replace(/_/g, ' ')}</Badge>}
              <Text muted size="xs">
                {w.total} runs · median {formatDuration(w.medianSeconds)}
                {w.lastRunAt ? ' · last ' : ''}
                {w.lastRunAt ? <RelativeTime at={w.lastRunAt} format="short" /> : ''}
              </Text>
            </Row>
            {w.successRate !== null && <Progress label={`${w.name} pass rate`} labelHidden value={w.successRate} />}
            <RunStrip recent={w.recent} />
            <Row gap="xs">
              <Button
                size="sm"
                variant="outline"
                icon="filter"
                onPress={() => {
                  set(workflowFilter, String(w.id))
                  set(tab, 'runs')
                  void loadRuns()
                }}
              >
                Show runs
              </Button>
              <Button size="sm" variant="ghost" icon="open-external" onPress={() => openUrl(w.url)}>
                GitHub
              </Button>
            </Row>
          </Stack>
        </Card>
      ))}
    </Stack>
  )
}

/** A Gantt-style bar per job: where it started and how long it ran, relative to the whole run. */
function Timeline({ jobs }: { jobs: Job[] }) {
  const timed = jobs.filter((j) => j.startedAt)
  if (!timed.length) return <Text muted size="xs">No job has started yet.</Text>
  const now = Date.now()
  const start = Math.min(...timed.map((j) => j.startedAt as number))
  const end = Math.max(...timed.map((j) => j.completedAt ?? now))
  const span = Math.max(end - start, 1)
  return (
    <Stack gap="xs">
      {timed.map((j) => {
        const offset = (((j.startedAt as number) - start) / span) * 100
        const width = Math.max((((j.completedAt ?? now) - (j.startedAt as number)) / span) * 100, 1.5)
        return (
          <Stack gap="none">
            <Row justify="between" gap="sm">
              <Text size="xs" truncate>
                {glyphOf(j.status, j.conclusion)} {j.name}
              </Text>
              <Text size="xs" muted>
                {j.completedAt ? formatDuration(spanSeconds(j.startedAt, j.completedAt)) : 'running'}
              </Text>
            </Row>
            <Box direction="row" width="100%" height={6} radius="full" background="muted">
              {offset > 0 && <Box width={`${Math.min(offset, 98.5)}%`} height={6} />}
              <Box width={`${Math.min(width, 100 - Math.min(offset, 98.5))}%`} height={6} radius="full" background={toneOf(j.status, j.conclusion) === 'neutral' ? 'accent' : toneOf(j.status, j.conclusion)} />
            </Box>
          </Stack>
        )
      })}
      <Row justify="between">
        <Text size="xs" muted>0s</Text>
        <Text size="xs" muted>{formatDuration(span / 1000)}</Text>
      </Row>
    </Stack>
  )
}

function jobTree(jobs: Job[]): TreeItem[] {
  return jobs.map((j) => ({
    key: `job-${j.id}`,
    label: `${glyphOf(j.status, j.conclusion)} ${j.name}`,
    description: j.completedAt ? formatDuration(spanSeconds(j.startedAt, j.completedAt)) : stateOf(j.status, j.conclusion),
    children: j.steps.map((s) => ({
      key: `step-${j.id}-${s.number}`,
      label: `${glyphOf(s.status, s.conclusion)} ${s.name}`,
      description: s.completedAt ? formatDuration(spanSeconds(s.startedAt, s.completedAt)) : stateOf(s.status, s.conclusion)
    }))
  }))
}

function DetailView() {
  const data = read(detail)
  const back = (
    <IconButton
      icon="collapse"
      label="Back to runs"
      tooltip="Back to runs"
      variant="ghost"
      onPress={() => {
        set(selectedRun, null)
        set(detail, { state: 'idle' })
        set(notice, null)
      }}
    />
  )
  if (data.state === 'error')
    return (
      <Stack gap="sm">
        <Row>{back}</Row>
        <Callout tone="danger" title="Couldn't load the run" icon="error">
          <Text>{data.error}</Text>
        </Callout>
      </Stack>
    )
  if (data.state !== 'ok')
    return (
      <Stack gap="sm">
        <Row>{back}</Row>
        <Skeleton shape="block" lines={6} label="Loading run" />
      </Stack>
    )
  const { run, jobs } = data.data
  const active = isActive(run.status)
  const failed = toneOf(run.status, run.conclusion) === 'danger'
  const msg = read(notice)
  const working = read(busy)
  return (
    <Stack gap="md">
      <Row gap="xs" align="center">
        {back}
        <Heading level={2}>
          {run.name} #{run.runNumber}
        </Heading>
        <StateBadge status={run.status} conclusion={run.conclusion} />
      </Row>
      <Text weight="medium">{run.title}</Text>
      {msg && (
        <Callout tone={msg.tone} icon={msg.tone === 'success' ? 'check' : 'error'}>
          <Text>{msg.text}</Text>
        </Callout>
      )}
      <Row gap="xs" wrap>
        <Button size="sm" icon="open-external" variant="outline" onPress={() => openUrl(run.url)}>
          Open on GitHub
        </Button>
        {!active && failed && (
          <Button size="sm" icon="refresh" tone="danger" disabled={working !== null} onPress={() => act(run.id, 'rerun-failed')}>
            Re-run failed
          </Button>
        )}
        {!active && (
          <Button size="sm" icon="refresh" variant="ghost" disabled={working !== null} onPress={() => act(run.id, 'rerun')}>
            Re-run all
          </Button>
        )}
        {active && (
          <Button size="sm" icon="stop" tone="danger" variant="outline" disabled={working !== null} onPress={() => act(run.id, 'cancel')}>
            Cancel
          </Button>
        )}
      </Row>
      <KeyValue
        items={[
          { label: 'Branch', value: run.branch, code: true },
          { label: 'Commit', value: run.sha.slice(0, 7), code: true },
          { label: 'Event', value: run.event },
          { label: 'Actor', value: run.actor },
          { label: 'Attempt', value: run.attempt },
          { label: 'Duration', value: active ? 'running' : formatDuration(jobsSeconds(jobs) ?? runSeconds(run)) }
        ]}
      />
      <Text muted size="xs">
        Started <RelativeTime at={run.startedAt} />
      </Text>
      <Heading level={3}>Timeline</Heading>
      <Timeline jobs={jobs} />
      <Heading level={3}>Jobs</Heading>
      {jobs.length ? (
        <Tree
          label="Jobs and steps"
          items={jobTree(jobs)}
          defaultExpanded={jobs.filter((j) => toneOf(j.status, j.conclusion) === 'danger' || isActive(j.status)).map((j) => `job-${j.id}`)}
          maxHeight="lg"
          onAction={({ key }) => {
            const job = jobs.find((j) => `job-${j.id}` === key)
            if (job) openUrl(job.url)
          }}
        />
      ) : (
        <Text muted>No jobs yet.</Text>
      )}
      <Text muted size="xs">
        Press Enter on a job to open its log on GitHub.
      </Text>
    </Stack>
  )
}

export default function Panel() {
  const ctx = read(context)
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="none">
          <Heading level={2}>GitHub Actions</Heading>
          {ctx?.repo ? (
            <Text muted size="xs" truncate>
              <Code>{ctx.repo}</Code>
              {ctx.branch ? ` @ ${ctx.branch}` : ''}
            </Text>
          ) : null}
        </Stack>
        <Row gap="xs">
          <IconButton icon="refresh" label="Refresh" tooltip="Refresh" variant="ghost" disabled={!ctx} onPress={refreshAll} />
          <IconButton
            icon="open-external"
            label="Open Actions on GitHub"
            tooltip="Open Actions on GitHub"
            variant="ghost"
            disabled={!ctx?.repo}
            onPress={() => ctx?.repo && openUrl(`https://github.com/${ctx.repo}/actions`)}
          />
        </Row>
      </Row>
      {ctx === null ? (
        <Skeleton shape="text" lines={3} label="Finding the repo" />
      ) : !ctx.repo ? (
        <EmptyState icon="activity" title="No GitHub repo" description={ctx.error ?? 'Focus a workspace that has a GitHub remote.'} />
      ) : read(selectedRun) !== null ? (
        <DetailView />
      ) : (
        <Tabs label="View" value={read(tab)} onChange={(v) => set(tab, v)}>
          <Tab value="runs" label="Runs" icon="play">
            <RunsTab />
          </Tab>
          <Tab value="workflows" label="Workflows" icon="bar-chart-3">
            <WorkflowsTab />
          </Tab>
        </Tabs>
      )}
    </Stack>
  )
}
