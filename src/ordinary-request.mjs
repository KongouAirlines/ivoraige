// SPDX-License-Identifier: MIT
// An ID can be known before a POST without exposing its input or reserving
// new storage. Use a namespace separate from the kernel's UUID suffixes.
export const ordinaryTaskId = (requestId, docId) => (docId || 'import') + '.text-' + requestId
