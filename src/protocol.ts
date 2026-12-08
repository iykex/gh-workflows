// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { RepoContext, Result, Run, RunDetail, WorkflowStats } from './model'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Which repo and branch the panel should show: the `repo` setting or the focused workspace. */
    'gh.context': { output: RepoContext }
    /** Recent runs, newest first; `branch` and `workflowId` narrow them. */
    'gh.runs': {
      input: { repo: string; branch?: string | null; workflowId?: number | null; limit?: number }
      output: Result<Run[]>
    }
    /** Every workflow with pass rate, median duration and its last runs. */
    'gh.workflows': { input: { repo: string }; output: Result<WorkflowStats[]> }
    /** One run with its jobs and steps. */
    'gh.run': { input: { repo: string; runId: number }; output: Result<RunDetail> }
    /** Re-run a run (all jobs, or only the failed ones), or cancel it. */
    'gh.action': {
      input: { repo: string; runId: number; action: 'rerun' | 'rerun-failed' | 'cancel' }
      output: Result<null>
    }
  }
  interface PluginPanelEvents {
    /** The worker's poll saw runs change for this repo/branch: the panel refetches. */
    'gh.changed': { repo: string; branch: string | null }
  }
}
