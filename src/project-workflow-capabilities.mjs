import { KernelError } from './errors.mjs'
import { digest } from './basis.mjs'

const parameter = (name, type, values) => ({ name, type, ...(values ? { values } : {}) })
const format = { ...parameter('format', 'enum', ['md', 'json']), options: ['md', 'json'], templateSafe: true }
const validFormat = p => ['md', 'json'].includes(p.format ?? 'md') || 'Select Markdown or structured JSON'
const version = (kind, id, value) => ({ type: kind, id, version: value })
const fail = (code, message) => { throw new KernelError(code, message) }

export function workflowAdapters(ctx) {
  const records = ctx.get('ivoraige.records')
  const tasks = ctx.get('ivoraige.tasks')
  const model = () => ctx.get('ivoraige.translationModel')
  const currentTerms = async projectId =>
    await ctx.get('ivoraige.projectTerms')?.freezeProject({ projectId }) ?? null
  const currentModel = params => model()?.freezeAdmission?.({ modelRef: params.modelRef }) ?? null
  function disclosedEndpoint(admission) {
    const raw = model()?.route?.(admission.provider)?.baseURL
    try {
      const url = new URL(raw)
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash)
        return url.href
    } catch {}
    fail('PRECONDITION_FAILED', 'The translation endpoint could not be verified; configure an explicit service address')
  }

  function document(projectId, id) {
    const record = records.record(id)
    if (record.document.projectId !== projectId)
      fail('NOT_FOUND', 'Document does not belong to this project')
    return record
  }
  function docVersion(record) {
    return digest({ source: record.sourceIR?.identity ?? record.fingerprint,
      binding: record.sourceBindingDigest ?? digest(record.sourceBinding), resources: record.resourceVersions ?? {} })
  }
  function checkDocument(projectId, ref) {
    const record = document(projectId, ref.id)
    if (ref.version !== docVersion(record)) fail('PRECONDITION_FAILED', 'Source changed since workflow admission')
    return record
  }
  function directResult(projectId, id) {
    const task = records.getProjectTask(projectId, id)
    if (task.kind !== 'translate' || task.mode !== 'direct' || task.state !== 'succeeded')
      fail('PRECONDITION_FAILED', 'A completed direct translation is required')
    const record = document(projectId, task.docId)
    return { task, record, ref: version('translation', task.id, digest({
      source: docVersion(record), completed: task.updatedAt, target: task.targetLang,
    })) }
  }
  function resultArtifact(projectId, task, expectedFormat) {
    const record = document(projectId, task.docId)
    const artifact = record.artifacts.find(item => item.format === expectedFormat &&
      item.taskId === task.id && task.artifacts?.some(output => output.id === item.id))
    if (!artifact) fail('PRECONDITION_FAILED', 'The export did not produce its expected artifact')
    return version('artifact', artifact.id, artifact.fileDigest ?? artifact.revisionSetHash)
  }
  function capabilities() {
    const canExport = Boolean(ctx.get('ivoraige.export'))
    return {
      sourceExport: { available: canExport, version: '1', effect: 'local', title: 'Export structured source',
        inputs: { document: 'document' }, outputs: { artifact: 'artifact' }, parameterFields: [format], validateParams: validFormat },
      directTranslate: { available: typeof model()?.freezeAdmission === 'function' && typeof ctx.get('llm')?.prepareCall === 'function', version: '1', effect: 'external',
        title: 'Direct translation', inputs: { document: 'document' }, outputs: { translation: 'translation' },
        parameterFields: [{ ...parameter('targetLang', 'language'), templateSafe: true }, parameter('modelRef', 'model')],
        validateParams: p => {
          let targetOK = false
          try { targetOK = typeof p.targetLang === 'string' && Intl.getCanonicalLocales(p.targetLang).length === 1 } catch {}
          const ref = p.modelRef
          const refOK = ref === undefined || (ref && typeof ref === 'object' && !Array.isArray(ref) &&
            Object.keys(ref).length === 2 && [ref.connectionId, ref.model].every(s => typeof s === 'string' && s.trim()))
          return (targetOK && refOK) || 'Choose a valid target language and service'
        } },
      directExport: { available: canExport, version: '1', effect: 'local', title: 'Export direct translation',
        inputs: { translation: 'translation' }, outputs: { artifact: 'artifact' }, parameterFields: [format], validateParams: validFormat },
      chooseOutput: { available: canExport, version: '1', effect: 'decision', title: 'Choose one result',
        inputs: { first: 'artifact', second: 'artifact' }, outputs: { artifact: 'artifact' } },
    }
  }

  return {
    capabilities,
    freezeInput(projectId, _name, ref) {
      if (ref.type === 'document') {
        const frozen = docVersion(document(projectId, ref.id))
        if (ref.version !== 'current' && ref.version !== frozen)
          fail('PRECONDITION_FAILED', 'Selected source no longer matches the project')
        return version(ref.type, ref.id, frozen)
      }
      if (ref.type === 'translation') {
        const frozen = directResult(projectId, ref.id).ref
        if (ref.version !== frozen.version) fail('PRECONDITION_FAILED', 'Translation reference no longer matches')
        return frozen
      }
      fail('INVALID_ARGUMENT', 'Select a supported existing project input')
    },
    async freezeCapability(projectId, step, _capability, execution) {
      if (step.operation !== 'directTranslate') return { implementation: step.capability.version }
      const admission = currentModel(step.params)
      if (!admission) fail('PRECONDITION_FAILED', 'Configure a translation service before running this workflow')
      const frozen = { implementation: step.capability.version, model: admission, endpoint: disclosedEndpoint(admission),
        terms: execution?.phase === 'dispatch' ? step.frozen.terms : await currentTerms(projectId) }
      if (execution?.phase === 'dispatch') {
        // The live route/provision still has to match; content resources
        // come from the already selected immutable versions, not current settings.
        if (!step.frozen.promptSelection)
          fail('PRECONDITION_FAILED', 'This draft run did not record its prompt; start a new run from the checked plan')
        frozen.promptSelection = step.frozen.promptSelection
      } else if (execution?.phase === 'admission') {
        const ref = execution.inputs[step.bindings.document?.input]
        if (!ref) fail('PRECONDITION_FAILED', 'Translation step requires an existing project document input')
        checkDocument(projectId, ref)
        const selection = await model().resolvePromptSelection({ docId: ref.id, pinned: admission })
        frozen.promptSelection = { docId: ref.id, selection: JSON.parse(JSON.stringify(selection)) }
      }
      return frozen
    },
    async dispatch(projectId, action, workflowAttempt) {
      const { operation, inputs, params, frozen } = action
      if (operation === 'sourceExport') {
        checkDocument(projectId, inputs.document)
        return tasks.exportDocument(inputs.document.id, { contentMode: 'source', workflowAttempt, outputs: [{ format: params.format ?? 'md' }] })
      }
      if (operation === 'directTranslate') {
        const record = checkDocument(projectId, inputs.document)
        if (record.document.language === params.targetLang) fail('INVALID_ARGUMENT', 'Choose a different target language')
        const ops = ctx.get('ivoraige.operations')
        return ops.withModelAdmission(() => tasks.submit(inputs.document.id, {
          targetLang: params.targetLang, mode: 'direct', modelRef: params.modelRef, workflowAttempt,
          expectedModelAdmission: frozen.model, workflowPromptSelection: frozen.promptSelection,
          workflowTermsSnapshot: frozen.terms,
        }))
      }
      if (operation === 'directExport') {
        const { task, ref } = directResult(projectId, inputs.translation.id)
        if (inputs.translation.version !== ref.version) fail('PRECONDITION_FAILED', 'Translation reference changed')
        return tasks.exportDocument(task.docId, { contentMode: 'direct-translation', targetLang: task.targetLang,
          translationTaskId: task.id, workflowAttempt, outputs: [{ format: params.format ?? 'md' }] })
      }
      fail('COMPONENT_MISSING', 'Workflow capability has no installed dispatch adapter')
    },
    result(projectId, step, task) {
      if (step.operation === 'directTranslate') return { translation: directResult(projectId, task.id).ref }
      if (['sourceExport', 'directExport'].includes(step.operation))
        return { artifact: resultArtifact(projectId, task, step.params.format ?? 'md') }
      fail('COMPONENT_MISSING', 'Workflow capability has no installed result adapter')
    },
  }
}
