import React, { useCallback, useState } from 'react'
import { api, query } from './client.mjs'
import { useLocale } from './interface-locale.jsx'
import { Button, ErrorBox, status, useRemote } from './ui.jsx'
import { workflowCopy } from './project-workflow-copy.mjs'
import { WorkflowEditor } from './project-workflow-editor.jsx'
import { WorkflowRunDetails, WorkflowRunForm } from './project-workflow-runs.jsx'
import { builtInWorkflowTemplates, hasWorkflowOperation, projectWorkflowPath } from './project-workflow-state.mjs'
import './project-workflow.css'

const noop = () => {}
const enc = encodeURIComponent
const emptyList = Object.freeze([])
const emptyCapability = Object.freeze({ capabilities: emptyList, templates: emptyList })

function SavedWorkflow({ projectId, workflowId, revisionId, documents, capabilities, metadata, epoch, localRefresh, captureRouteVisit,
  onWorkspaceDirtyChange, onSaved, onRun }) {
  const t = workflowCopy(useLocale())
  const [tick, setTick] = useState(0)
  const [dirty, setDirty] = useState(false)
  const updateDirty = useCallback(value => { setDirty(value); onWorkspaceDirtyChange(value) }, [onWorkspaceDirtyChange])
  const route = `/projects/${enc(projectId)}/workflows/${enc(workflowId)}${revisionId ? query({ revisionId }) : ''}`
  const loaded = useRemote(() => api(route).then(response => response.workflow), [route, epoch, localRefresh, tick])
  const workflow = loaded.value
  if (!workflow) return <section className="workflow-inspector">
    <ErrorBox message={loaded.error} onRetry={() => setTick(value => value + 1)} />
    {!loaded.error && <p role="status">{t(loaded.loading ? 'Loading workflow…' : 'Workflow definition is not available.')}</p>}
  </section>
  return <div className="workflow-inspector">
    <ErrorBox message={loaded.error} onRetry={() => setTick(value => value + 1)} />
    <WorkflowEditor projectId={projectId} saved={workflow} capabilities={metadata.capabilities} templates={metadata.templates ?? emptyList}
      canSave={!revisionId && hasWorkflowOperation(capabilities, 'save')} historical={Boolean(revisionId)} captureRouteVisit={captureRouteVisit} onDirtyChange={updateDirty}
      onSaved={updated => { if (updated.id === workflowId) loaded.setValue(updated); onSaved(updated) }} />
    <WorkflowRunForm key={workflow.revision?.id ?? workflow.latestRevisionId} projectId={projectId} workflow={workflow}
      documents={documents} capabilities={capabilities} dirty={dirty}
      captureRouteVisit={captureRouteVisit} onRun={onRun} />
  </div>
}

export function ProjectWorkflows({ projectId, selection, capabilities, documents, epoch, interactive = true, captureRouteVisit,
  onWorkspaceDirtyChange = noop }) {
  const locale = useLocale()
  const t = workflowCopy(locale)
  const [tick, setTick] = useState(0)
  const project = `/projects/${enc(projectId)}`
  const list = useRemote(() => api(project + '/workflows'), [project, epoch, tick])
  const hasMetadata = hasWorkflowOperation(capabilities, 'capabilities')
  const catalog = useRemote(() => hasMetadata ? api(project + '/workflow-capabilities') : Promise.resolve(emptyCapability),
    [project, hasMetadata, epoch])
  const data = catalog.value ?? emptyCapability
  const metadata = {
    ...data, templates: [...builtInWorkflowTemplates(data.capabilities), ...(data.templates ?? [])],
  }
  const refresh = useCallback(() => setTick(value => value + 1), [])
  const runId = selection.runId
  const workflowId = selection.workflowId
  const editing = !runId && (workflowId || selection.create)
  return <section className="project-section project-workflows" aria-label={t('Workflows')}>
    <div className="workflow-step-head">
      <h2 className="project-section-title">{t('Workflows')}</h2>
      <Button type="button" variant="quiet" onClick={refresh}>{locale.t('Refresh')}</Button>
    </div>
    <ErrorBox message={list.error} onRetry={refresh} />
    {list.loading && !list.value && !list.error && <p role="status">{t('Loading workflows…')}</p>}
    <div className="workflow-layout">
      <aside className="workflow-library">
        <section aria-label={t('Saved workflows')}>
          <h3>{t('Saved workflows')}</h3>
          {hasWorkflowOperation(capabilities, 'save') && <a data-ui="secondary"
            href={`#${projectWorkflowPath(projectId, { create: true })}`}
            aria-current={selection.create && !runId && !workflowId ? 'page' : undefined}>{t('New workflow')}</a>}
          {list.value?.workflows?.length > 0 ? <ul>
            {list.value.workflows.map(workflow => <li key={workflow.id}>
              <a data-ui="document" href={`#${projectWorkflowPath(projectId, { workflowId: workflow.id })}`}
                aria-current={!runId && workflow.id === workflowId ? 'page' : undefined}>
                <strong>{workflow.name}</strong>
                {workflow.updatedAt && <time dateTime={workflow.updatedAt}>{locale.date(workflow.updatedAt)}</time>}
              </a>
            </li>)}
          </ul> : Boolean(list.value) && <p className="muted">{t('No saved workflows yet.')}</p>}
        </section>
        {hasWorkflowOperation(capabilities, 'run') && <section aria-label={t('Run history')}>
          <h3>{t('Run history')}</h3>
          {list.value?.runs?.length > 0 ? <ul>
            {list.value.runs.map(run => <li key={run.id}>
              <a data-ui="document" href={`#${projectWorkflowPath(projectId, { runId: run.id })}`}
                aria-current={run.id === runId ? 'page' : undefined}>
                <strong>{run.name ?? list.value.workflows?.find(workflow => workflow.id === run.workflowId)?.name ?? run.id}</strong>
                <span>{status(run.state)}{run.updatedAt && <> · <time dateTime={run.updatedAt}>{locale.date(run.updatedAt)}</time></>}</span>
              </a>
            </li>)}
          </ul> : Boolean(list.value) && <p className="muted">{t('No workflow runs yet.')}</p>}
        </section>}
      </aside>
      {editing && catalog.error && <ErrorBox message={catalog.error} />}
      {!runId && workflowId && hasWorkflowOperation(capabilities, 'read') &&
        <SavedWorkflow key={JSON.stringify([workflowId, selection.revisionId])} projectId={projectId}
          workflowId={workflowId} revisionId={selection.revisionId} documents={documents}
          capabilities={capabilities} metadata={metadata} epoch={epoch} localRefresh={tick} captureRouteVisit={captureRouteVisit}
          onWorkspaceDirtyChange={onWorkspaceDirtyChange} onSaved={refresh} onRun={refresh} />}
      {!runId && !workflowId && selection.create && hasWorkflowOperation(capabilities, 'save') &&
        <WorkflowEditor key="create" projectId={projectId} templates={metadata.templates ?? emptyList}
          capabilities={metadata.capabilities ?? emptyList} canSave captureRouteVisit={captureRouteVisit}
          onDirtyChange={onWorkspaceDirtyChange} onSaved={refresh} />}
      {runId && hasWorkflowOperation(capabilities, 'run') &&
        <WorkflowRunDetails key={runId} projectId={projectId} runId={runId} documents={documents}
          capabilities={capabilities} epoch={`${epoch}:${tick}`} onUpdate={refresh} visible={interactive} />}
    </div>
  </section>
}
