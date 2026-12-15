import { canonicalDirectory, defaultDataDirectory } from '../src/data-directory.mjs'
import { shellKey } from '../src/host-notification.mjs'

// Only a session hint. Owner authentication still happens over the local transport.
export async function shellDomain(directory = defaultDataDirectory(), expectedKey) {
  if (typeof directory !== 'string' || !directory) throw new Error('Select a data directory.')
  const dataDir = await canonicalDirectory(directory)
  const key = shellKey(dataDir)
  if (expectedKey !== undefined && key !== expectedKey)
    throw new Error('The selected data directory changed. Open a new window.')
  return { dataDir, key }
}
