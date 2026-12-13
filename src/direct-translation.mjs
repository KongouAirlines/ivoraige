// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ivoraige contributors; see LICENSE for the full notice.

import { KernelError } from './errors.mjs'
import { pageCursor } from './protocol.mjs'

export const preservationReasons = ['not-needed', 'request-envelope', 'context-echo', 'placeholder-mismatch', 'model-failure']
export const isFallback = checkpoint => !!checkpoint.reason && checkpoint.reason !== 'not-needed'

function invalidResult(taskId) {
  throw new KernelError('PRECONDITION_FAILED', 'Incomplete or inconsistent direct translation', { taskId })
}

// Retries form an immutable chain. Each child replaces exactly its parent's
// failed checkpoints. Successful text remains owned by its originating task.
export function directIndex(record, task) {
  const byId = new Map(record.tasks.map(item => [item.id, item]))
  const chain = new Set()
  for (let current = task; ; current = byId.get(current.retryFailedFrom)) {
    if (!current || chain.has(current) || current.mode !== 'direct' || current.state !== 'succeeded' ||
        current.docId !== record.document.id || current.targetLang !== task.targetLang ||
        current.unitIds.length !== current.checkpoints.length) invalidResult(task.id)
    chain.add(current)
    if (!current.retryFailedFrom) break
  }
  const entries = new Map()
  let expected = record.units.filter(unit => unit.translatable).map(unit => unit.id)
  for (const run of [...chain].reverse()) {
    if (expected.length !== run.unitIds.length) invalidResult(run.id)
    for (const [i, checkpoint] of run.checkpoints.entries()) {
      if (expected[i] !== checkpoint.unitId || run.unitIds[i] !== checkpoint.unitId) invalidResult(run.id)
      entries.set(checkpoint.unitId, { checkpoint, taskId: run.id })
    }
    expected = run.checkpoints.filter(isFallback).map(item => item.unitId)
  }
  const coverage = { total: record.units.length, translated: 0, unchanged: 0, failed: 0, excluded: 0, empty: 0 }
  const failures = []
  for (const [index, unit] of record.units.entries()) {
    if (!unit.translatable) {
      if (unit.sourceText.trim()) coverage.excluded++
      else coverage.empty++
      continue
    }
    const { checkpoint } = entries.get(unit.id)
    if (checkpoint.revisionId) coverage.translated++
    else if (checkpoint.reason === 'not-needed') coverage.unchanged++
    else {
      coverage.failed++
      failures.push(index)
    }
  }
  return { entries, coverage, failures }
}

export function failurePages(index, firstIndex, limit = 100) {
  if (!index.failures.length) return {}
  const cursor = position => pageCursor(Math.floor(position / limit) * limit)
  const next = index.failures.find(position => position >= firstIndex + limit)
  return { firstFailureCursor: cursor(index.failures[0]), ...(next === undefined ? {} : { nextFailureCursor: cursor(next) }) }
}
