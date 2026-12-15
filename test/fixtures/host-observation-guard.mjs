// Fail the real CLI if the observation path ever reaches composition, a
// database API or a helper process. This runs in its own fresh Node instance.
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, next) {
    if (['node:sqlite', 'node:child_process'].includes(specifier) ||
        /\/(?:dsh|app|http|launch)\.mjs$/.test(specifier))
      throw new Error('Unexpected observation dependency: ' + specifier)
    return next(specifier, context)
  },
})
