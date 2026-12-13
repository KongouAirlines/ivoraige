// JSON uploads leave room for Base64. Only the import route accepts raw bytes.
export const resourcePolicy = Object.freeze({
  requestJsonBytes: 10 * 1024 * 1024,
  uploadFileBytes: 7 * 1024 * 1024,
  binaryImportBytes: 64 * 1024 * 1024,
})
