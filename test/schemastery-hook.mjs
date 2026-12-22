/**
 * Test-only module resolution hook: `@deepseek-ai/schemastery` is a shared DSH
 * runtime package that the plugin declares as a peer dependency and never
 * vendors into its own `node_modules` (a second copy would break the Host's
 * schema identity checks). Plain `node --test` outside DSH therefore needs a
 * copy to resolve. Resolution order:
 *
 *   1. normal Node resolution (a DSH checkout, or an npm-installed copy);
 *   2. `$DSH_1024_SCHEMASTERY` — path to a schemastery `lib/index.mjs`;
 *   3. the sibling dev scratch copy under `dsh-plugin-work/testdeps`.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SPECIFIER = '@deepseek-ai/schemastery'

const FALLBACKS = [
  process.env.DSH_1024_SCHEMASTERY,
  new URL('../../dsh-plugin-work/testdeps/node_modules/@deepseek-ai/schemastery/lib/index.mjs', import.meta.url).href,
].filter((candidate) => typeof candidate === 'string' && candidate !== '')

/** @param {string} candidate */
function toUrl(candidate) {
  return candidate.startsWith('file:') ? candidate : pathToFileURL(candidate).href
}

/** @param {string} candidate */
function exists(candidate) {
  try {
    return existsSync(candidate.startsWith('file:') ? fileURLToPath(candidate) : candidate)
  } catch {
    return false
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== SPECIFIER) return nextResolve(specifier, context)
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      const fallback = FALLBACKS.map(toUrl).find(exists)
      if (fallback === undefined) {
        throw new Error(
          `test/schemastery-hook.mjs: cannot resolve ${SPECIFIER}. Install it or point `
          + `DSH_1024_SCHEMASTERY at a schemastery lib/index.mjs. (${error instanceof Error ? error.message : String(error)})`,
        )
      }
      return { url: fallback, shortCircuit: true }
    }
  },
})
