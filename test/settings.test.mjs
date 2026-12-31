import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

import z from '@deepseek-ai/schemastery'

import { Config, apply } from '../index.js'
import { ConfigError, assertReady, resolveConfig, unwrapConfig } from '../src/config.js'
import { createTools } from '../src/tools.js'
import { createFakeMtSso, sseFrame, startServer } from './helpers.mjs'

const PACKAGE_META = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const PACKAGE_NAME = PACKAGE_META.name

// ---------------------------------------------------------------- host side

test('Config declares every field volatile and keeps apiKey a Host-only secret', () => {
  assert.equal(Config.type, 'object')
  assert.deepEqual(Object.keys(Config.dict).sort(), [
    'apiKey', 'baseUrl', 'channelKey', 'includeReasoning', 'includeThinking', 'timeoutMs', 'useSsoAuthCredential',
  ])
  for (const [key, field] of Object.entries(Config.dict)) {
    assert.equal(field.meta.volatile, true, `${key} must be volatile so 【设置】 can edit it live`)
  }
  // apiKey: secret role, no default — a default '' would be redacted as "set".
  assert.equal(Config.dict.apiKey.meta.role, 'secret')
  assert.equal(Config.dict.apiKey.meta.default, undefined)
  assert.equal(Config.dict.useSsoAuthCredential.meta.role, undefined)

  // Value constraints live on the schema, so a bad value is rejected before it
  // can be persisted into the profile patch and fail the next plugin load.
  assert.throws(() => Config({ timeoutMs: 0 }))
  assert.throws(() => Config({ baseUrl: 'ftp://example.com' }))
  assert.equal(Config.dict.timeoutMs.meta.default, 300000)
  assert.equal(Config.dict.baseUrl.meta.default, 'https://1024.sankuai.com')
  assert.equal(Config.dict.conversationId, undefined)

  // What the Host does: resolve the schema, then simplify() the parsed value back into the patch.
  const [resolved] = z.resolve({}, Config)
  assert.equal(resolved.apiKey.get(), undefined)
  assert.equal(resolved.baseUrl.get(), 'https://1024.sankuai.com')
  assert.equal(resolved.channelKey.get(), 'openapi')
  assert.equal(resolved.timeoutMs.get(), 300000)
  assert.equal(resolved.useSsoAuthCredential.get(), false)

  const [filled] = z.resolve({ apiKey: 'rmk_k', useSsoAuthCredential: true }, Config)
  assert.equal(filled.apiKey.get(), 'rmk_k')
  assert.deepEqual(Config.simplify({ apiKey: 'rmk_k', useSsoAuthCredential: true }), { apiKey: 'rmk_k', useSsoAuthCredential: true })

  // DSH's settings service rebuilds the form schema from toJSON(); it must survive the round trip.
  const rebuilt = new z(Config.toJSON())
  assert.equal(rebuilt.dict.apiKey.meta.role, 'secret')
  assert.equal(rebuilt.dict.timeoutMs.meta.volatile, true)
})

test('unwrapConfig reads volatile references and resolveConfig reports the settings page', () => {
  let apiKey
  const refs = {
    baseUrl: { get: () => 'https://1024.sankuai.com' },
    apiKey: { get: () => apiKey },
    timeoutMs: { get: () => 9000 },
  }
  assert.equal(unwrapConfig(refs).apiKey, undefined)
  apiKey = 'rmk_live'
  assert.equal(resolveConfig(refs).apiKey, 'rmk_live')
  assert.equal(resolveConfig(refs).timeoutMs, 9000)

  // plain objects keep working (unit tests, manual calls)
  assert.equal(resolveConfig({ apiKey: 'rmk_plain' }).apiKey, 'rmk_plain')

  assert.throws(() => assertReady(resolveConfig({})), /设置/)
  assert.throws(() => assertReady(resolveConfig({})), /灵猫/)
  assert.throws(() => resolveConfig({ timeoutMs: 0 }), ConfigError)
})

test('a tool keeps reading the live config: saving credentials takes effect without re-registering', async (t) => {
  /** @type {string | undefined} */
  let seenKey
  const server = await startServer((req, res) => {
    seenKey = req.headers['x-api-key']
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8' })
    res.write(sseFrame({ type: 'meta', conversationId: 'conv-9', traceId: 't-9', model: 'smart-1024' }))
    res.write(sseFrame({ type: 'delta', content: 'pong' }))
    res.write(sseFrame({ type: 'done', conversationId: 'conv-9', messageId: 'm-9', model: 'smart-1024' }))
    res.write('data: [DONE]\n\n')
    res.end()
  })
  t.after(() => server.close())

  // Mutable volatile references, the shape cordis hands `apply()`.
  const live = { baseUrl: server.baseUrl, apiKey: undefined, timeoutMs: 5000 }
  const refs = Object.fromEntries(Object.keys(live).map((key) => [key, { get: () => live[key] }]))

  /** @type {any[]} */
  const registered = []
  /** @type {string[]} */
  const warnings = []
  apply({
    mtSso: createFakeMtSso(),
    tools: { register: (definition) => registered.push(definition) },
    logger: { info() {}, warn: (message) => warnings.push(message) },
  }, refs)
  assert.equal(registered.length, 2)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /设置/)
  assert.match(warnings[0], /apiKey is empty/)
  assert.match(warnings[0], /美团 SSO/)
  assert.match(warnings[0], new RegExp(`v${PACKAGE_META.version.replace(/\./g, '\\.')} by ${PACKAGE_META.author}`))

  const [tool] = registered
  await assert.rejects(tool.execute({ message: 'ping' }, {}), /配置未完成/)

  // The settings page writes into the same references; the next call picks them up.
  live.apiKey = 'rmk_saved_from_settings'
  const value = await tool.execute({ message: 'ping' }, {})
  assert.equal(seenKey, 'rmk_saved_from_settings')
  assert.equal(value.content, 'pong')
})

test('createTools accepts a config reader as well as a plain config', () => {
  const [plain] = createTools(resolveConfig({ apiKey: 'rmk_x', timeoutMs: 4321 }), { getMtSso: () => createFakeMtSso() })
  assert.equal(plain.name, 'ask_nexaudit_agent')
  assert.equal(plain.timeoutMs, undefined)

  const read = () => resolveConfig({ apiKey: 'rmk_x', timeoutMs: 777 })
  const [reader] = createTools(read, { getMtSso: () => createFakeMtSso() })
  assert.equal(reader.name, 'ask_nexaudit_agent')
  assert.equal(reader.timeoutMs, undefined)
})

test('package name stays consistent across package.json and cordis.patch.yml', async () => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const match = patch.match(/^\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/m)
  assert.ok(match, 'cordis.patch.yml must declare the plugin row name')
  assert.equal(match[1], PACKAGE_NAME)
})

test('package.json is the single source for version; author is annotated across docs and metadata', async () => {
  assert.equal(PACKAGE_META.author, 'Sun977')
  assert.match(PACKAGE_META.version, /^\d+\.\d+\.\d+$/)

  const [readme, detail, client, zhMeta, enMeta] = await Promise.all([
    readFile(new URL('../README.md', import.meta.url), 'utf8'),
    readFile(new URL('../docs/DETAIL.md', import.meta.url), 'utf8'),
    readFile(new URL('../client/client.js', import.meta.url), 'utf8'),
    readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'),
    readFile(new URL('../locale/en.json', import.meta.url), 'utf8'),
  ])
  for (const doc of [readme, detail]) {
    assert.ok(doc.includes(PACKAGE_META.author), 'doc must mention the package author')
  }
  for (const locale of [JSON.parse(zhMeta).meta, JSON.parse(enMeta).meta]) {
    assert.ok(locale.description.includes(PACKAGE_META.author), 'locale description must mention the author')
  }
  // The version lives in package.json only; docs, locales and the client bundle must not hardcode it.
  for (const [label, source] of [['README.md', readme], ['DETAIL.md', detail], ['client.js', client], ['zh.json', zhMeta], ['en.json', enMeta]]) {
    assert.ok(!source.includes(PACKAGE_META.version), `${label} must not hardcode package version ${PACKAGE_META.version}`)
  }
})

// -------------------------------------------------------------- client side

/** @param {Record<string, unknown>} [overrides] */
function fakePrimitives(overrides = {}) {
  const createSnapshotStore = (initial) => {
    const listeners = new Set()
    const store = {
      value: initial,
      getSnapshot() { return store.value },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      set(next) { store.value = next; for (const fn of listeners) fn() },
    }
    return store
  }

  // Mirrors the contract of @deepseek-ai/dsh-client-ui-primitives' SettingsFormModel:
  // staged edits, path ops on save, blank secret drafts write nothing.
  class SettingsFormModel {
    constructor(scope, specs, secrets = []) {
      this.scope = scope
      this.specs = new Map(specs.map((spec) => [spec.field, spec]))
      this.secrets = new Map(secrets.map((spec) => [spec.field, spec]))
      this.staged = new Map()
      this.listeners = new Set()
      this.store = undefined
      this.unsubscribe = scope.subscribe(() => this.publish())
    }
    bind(project) {
      this.store = createSnapshotStore(project())
      this.listeners.add(() => this.store.set(project()))
      return this.store
    }
    shell() {
      const snapshot = this.scope.getSnapshot()
      const plan = this.plan()
      return {
        available: snapshot.status === 'ready',
        writable: snapshot.writable,
        dirty: plan.length > 0,
        invalid: plan.some((item) => item.run === undefined && item.op === undefined),
        saving: false,
        failed: false,
      }
    }
    field(field) {
      const staged = this.staged.get(field)
      if (this.secrets.has(field)) return { text: staged?.text ?? '', overridden: false, invalid: false }
      const spec = this.specs.get(field)
      const snapshot = this.scope.getSnapshot()
      if (staged === undefined) {
        const user = snapshot.user
        return {
          text: spec.format(snapshot.value?.[field]),
          overridden: user !== undefined && Object.hasOwn(user, field),
          invalid: false,
        }
      }
      const write = staged.clear ? { kind: 'clear' } : spec.parse(staged.text)
      return { text: staged.text, overridden: write?.kind === 'set', invalid: write === undefined }
    }
    actions() {
      return {
        edit: (field, text) => { this.staged.set(field, { text, clear: false }); this.publish() },
        resetField: (field) => { this.staged.set(field, { text: '', clear: true }); this.publish() },
        save: () => { void this.save() },
        discard: () => { this.staged.clear(); this.publish() },
      }
    }
    async save() {
      const plan = this.plan()
      if (plan.length === 0 || plan.some((item) => item.run === undefined && item.op === undefined)) return
      const ops = plan.flatMap((item) => item.op === undefined ? [] : [item.op])
      const revision = this.scope.getSnapshot().revision
      let landed = ops.length === 0 || await this.scope.mutate(ops, revision)
      for (const item of plan) if (item.run) landed = await item.run() && landed
      if (landed) this.staged.clear()
      this.publish()
    }
    plan() {
      const plan = []
      const snapshot = this.scope.getSnapshot()
      for (const [field, staged] of this.staged) {
        const secret = this.secrets.get(field)
        if (secret !== undefined) {
          const value = staged.text.trim()
          if (value !== '') plan.push({ field, run: () => secret.write(value) })
          continue
        }
        const spec = this.specs.get(field)
        if (staged.clear) { plan.push({ field, op: { op: 'unset', path: [field] } }); continue }
        if (staged.text === spec.format(snapshot.value?.[field])) continue
        const write = spec.parse(staged.text)
        if (write === undefined) plan.push({ field })
        else if (write.kind === 'clear') plan.push({ field, op: { op: 'unset', path: [field] } })
        else plan.push({ field, op: { op: 'set', path: [field], value: write.value } })
      }
      return plan
    }
    publish() { for (const fn of this.listeners) fn() }
    dispose() { this.unsubscribe(); this.listeners.clear() }
  }

  const settingsTextField = (field) => ({
    field,
    format: (value) => typeof value === 'string' ? value : '',
    parse: (text) => text.trim() === '' ? { kind: 'clear' } : { kind: 'set', value: text.trim() },
  })
  const settingsNumberField = (field) => ({
    field,
    format: (value) => typeof value === 'number' ? String(value) : '',
    parse: (text) => {
      if (text.trim() === '') return { kind: 'clear' }
      const parsed = Number(text)
      return Number.isFinite(parsed) ? { kind: 'set', value: parsed } : undefined
    },
  })

  function SettingsForm() {}
  function SettingsValueField() {}
  function SettingsSecretField() {}

  return {
    SettingsFormModel, settingsTextField, settingsNumberField,
    SettingsForm, SettingsValueField, SettingsSecretField,
    ...overrides,
  }
}

/** Load the bundle once; its factory can be called repeatedly with different primitives. */
async function loadBundle() {
  const source = await readFile(new URL('../client/client.js', import.meta.url), 'utf8')
  /** @type {any[]} */
  const registrations = []
  /** @type {string[]} */
  const warnings = []
  const sandbox = {
    window: { __ModuleLoader__: { load: (registration) => registrations.push(registration) } },
    console: { warn: (message) => warnings.push(String(message)), log() {}, error() {} },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client/client.js' })
  assert.equal(registrations.length, 1)
  return { registration: registrations[0], warnings }
}

function instantiate(registration, primitives) {
  const fakeReact = {
    createElement(type, props, ...children) {
      return { type: typeof type === 'string' ? type : (type.name || String(type)), props: props ?? {}, children }
    },
  }
  const exports = registration.factory((specifier) => {
    if (specifier === 'react') return fakeReact
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives' || specifier === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`unexpected require(${JSON.stringify(specifier)})`)
  })
  return { exports }
}

function fakeClientContext({ secrets = [{ path: ['apiKey'], set: true }] } = {}) {
  /** @type {{ ops: any[], revision: any }[]} */
  const mutations = []
  const registrations = []
  const dictionaries = new Map()
  const describeListeners = new Set()
  let describeSnapshot = {
    status: 'ready',
    view: {
      namespaces: [{
        ns: 'NexAudit-CatPawStudio',
        value: { baseUrl: 'https://1024.sankuai.com', useSsoAuthCredential: false, channelKey: 'openapi', timeoutMs: 300000, conversationId: '' },
        base: {},
        user: {},
        writable: true,
        revision: 3,
        secrets,
      }],
      writable: true,
      hasDocument: false,
    },
    error: null,
  }
  const scopeListeners = new Set()
  const scopeSnapshot = {
    status: 'ready',
    value: { baseUrl: 'https://1024.sankuai.com', useSsoAuthCredential: false, channelKey: 'openapi', timeoutMs: 300000, conversationId: '' },
    base: { baseUrl: 'https://1024.sankuai.com', useSsoAuthCredential: false, channelKey: 'openapi', timeoutMs: 300000, conversationId: '' },
    user: {},
    revision: 3,
    writable: true,
  }
  const scope = {
    getSnapshot: () => scopeSnapshot,
    subscribe(fn) { scopeListeners.add(fn); return () => scopeListeners.delete(fn) },
    async mutate(ops, revision) {
      // The wire carries copied JSON, not live objects from another realm.
      mutations.push({ ops: JSON.parse(JSON.stringify(ops)), revision })
      return true
    },
  }
  const ctx = {
    effect(fn) { return fn() },
    locale: {
      register(ns, dicts) { dictionaries.set(ns, dicts); return () => {} },
      bind(ns) {
        return (key) => {
          const dicts = dictionaries.get(ns)
          if (dicts === undefined) throw new Error(`unknown locale namespace ${ns}`)
          const value = dicts.zh[key]
          if (value === undefined) throw new Error(`missing locale key ${key}`)
          return value
        }
      },
    },
    configForms: {
      get: () => scope,
      describe: () => ({
        getSnapshot: () => describeSnapshot,
        subscribe(fn) { describeListeners.add(fn); return () => describeListeners.delete(fn) },
        ensure: async () => {},
        acceptView: () => {},
      }),
      whileServed(namespaces, register) {
        assert.deepEqual([...namespaces], ['NexAudit-CatPawStudio'])
        const off = register(new Set(describeSnapshot.view.namespaces.map((row) => row.ns)))
        return () => { if (typeof off === 'function') off() }
      },
    },
    slots: {
      inject(slot, fn) { return fn() },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
  }
  return {
    ctx, mutations, registrations, dictionaries,
    setSecret(configured) {
      describeSnapshot = {
        ...describeSnapshot,
        view: {
          ...describeSnapshot.view,
          namespaces: describeSnapshot.view.namespaces.map((row) => ({
            ...row,
            secrets: [{ path: ['apiKey'], set: configured }],
          })),
        },
      }
      for (const fn of describeListeners) fn()
    },
  }
}

test('client bundle registers under the package name and mounts the settings page', async () => {
  const { registration } = await loadBundle()
  // The bundle's load id must equal the manifest package name (and the
  // cordis.patch.yml row name checked above); renaming touches all three.
  assert.equal(registration.id, PACKAGE_NAME)
  assert.equal(typeof registration.factory, 'function')

  const { exports } = instantiate(registration, fakePrimitives())
  assert.equal(exports.name, 'NexAudit-CatPawStudio')
  assert.deepEqual([...exports.inject], ['slots', 'locale', 'configForms', 'sidebarRight', 'sidebarRightTabs'])
  assert.equal(typeof exports.apply, 'function')

  const world = fakeClientContext()
  exports.apply(world.ctx)

  // dictionaries registered with both zh and en, same key set
  assert.equal(world.dictionaries.size, 1)
  const dicts = world.dictionaries.get('settings.NexAudit-CatPawStudio')
  assert.ok(dicts?.zh && dicts?.en)
  assert.deepEqual(Object.keys(dicts.zh).sort(), Object.keys(dicts.en).sort())

  assert.equal(world.registrations.length, 2)
  const { options, component } = world.registrations[0]
  assert.equal(options.name, 'settings.section')
  assert.equal(options.id, 'NexAudit-CatPawStudio')
  assert.equal(options.locale, 'settings.NexAudit-CatPawStudio')
  assert.equal(typeof options.order, 'number')
  assert.equal(options.label(), '灵猫设置')
  assert.equal(typeof component, 'function')
  const iconRegistration = world.registrations.find((entry) => entry.options.name === 'settings.section.icon')
  assert.ok(iconRegistration)
  assert.equal(iconRegistration.options.id, 'NexAudit-CatPawStudio')
  assert.equal(typeof iconRegistration.component, 'function')
})

test('client form stages edits, writes apiKey through a path op, and keeps it on blank drafts', async () => {
  const { registration } = await loadBundle()
  const { exports } = instantiate(registration, fakePrimitives())
  const world = fakeClientContext()
  exports.apply(world.ctx)
  const face = world.registrations[0].options.inject()
  const store = face.hooks.gatewaySettings

  assert.equal(store.getSnapshot().apiKeyConfigured, true)
  assert.equal(store.getSnapshot().available, true)
  assert.equal(store.getSnapshot().writable, true)
  assert.equal(store.getSnapshot().dirty, false)

  // ordinary fields + a new key: one document mutation, then the secret write
  face.edit('useSsoAuthCredential', 'true')
  face.edit('timeoutMs', '120000')
  face.edit('apiKey', '  rmk_new_key  ')
  assert.equal(store.getSnapshot().dirty, true)
  assert.equal(store.getSnapshot().apiKey.text, '  rmk_new_key  ')
  face.save()
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(world.mutations.length, 2)
  assert.deepEqual(world.mutations[0].ops, [
    { op: 'set', path: ['useSsoAuthCredential'], value: true },
    { op: 'set', path: ['timeoutMs'], value: 120000 },
  ])
  assert.equal(world.mutations[0].revision, 3)
  assert.deepEqual(world.mutations[1].ops, [{ op: 'set', path: ['apiKey'], value: 'rmk_new_key' }])

  // blank apiKey draft: saving an ordinary field never touches the stored key
  world.mutations.length = 0
  face.edit('baseUrl', 'https://1024.inf.test.sankuai.com')
  face.save()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(world.mutations.length, 1)
  assert.deepEqual(world.mutations[0].ops, [
    { op: 'set', path: ['baseUrl'], value: 'https://1024.inf.test.sankuai.com' },
  ])

  // channelKey and conversationId are no longer editable settings fields.
  assert.equal(store.getSnapshot().channelKey, undefined)
  assert.equal(store.getSnapshot().conversationId, undefined)

  // the configured badge follows the Host describe mirror
  world.setSecret(false)
  assert.equal(store.getSnapshot().apiKeyConfigured, false)
})

test('boolean switches stage text and save real booleans', async () => {
  const { registration } = await loadBundle()
  const { exports } = instantiate(registration, fakePrimitives())
  const world = fakeClientContext()
  exports.apply(world.ctx)
  const face = world.registrations[0].options.inject()
  const store = face.hooks.gatewaySettings

  assert.equal(store.getSnapshot().includeReasoning.text, 'false')
  assert.equal(store.getSnapshot().includeThinking.text, 'false')
  assert.equal(store.getSnapshot().useSsoAuthCredential.text, 'false')

  face.edit('includeReasoning', 'true')
  face.edit('includeThinking', 'true')
  face.edit('useSsoAuthCredential', 'true')
  assert.equal(store.getSnapshot().includeReasoning.overridden, true)
  face.save()
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(world.mutations[0].ops, [
    { op: 'set', path: ['includeReasoning'], value: true },
    { op: 'set', path: ['includeThinking'], value: true },
    { op: 'set', path: ['useSsoAuthCredential'], value: true },
  ])
})

test('the page renders the form with a secret field, the editable fields, and the configured badge', async () => {
  const { registration } = await loadBundle()
  const { exports } = instantiate(registration, fakePrimitives())
  const world = fakeClientContext({ secrets: [{ path: ['apiKey'], set: false }] })
  exports.apply(world.ctx)
  const { component, options } = world.registrations[0]
  const face = options.inject()
  const t = world.ctx.locale.bind('settings.NexAudit-CatPawStudio')
  const tree = component({
    t,
    ...face,
    useGatewaySettings: (selector) => selector(face.hooks.gatewaySettings.getSnapshot()),
  })

  /** @type {{ type: string, props: any }[]} */
  const nodes = []
  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    nodes.push(node)
    walk(node.children)
  }
  walk(tree)

  const byType = (type) => nodes.filter((node) => node.type === type)
  assert.equal(byType('SettingsForm').length, 1)
  assert.equal(byType('SettingsValueField').length, 3)
  assert.deepEqual(byType('SettingsValueField').map((node) => node.props.id), [
    'plugin-config-1024-baseUrl',
    'plugin-config-1024-channelKey',
    'plugin-config-1024-timeoutMs',
  ])
  const channelField = byType('SettingsValueField').find((node) => node.props.id === 'plugin-config-1024-channelKey')
  assert.equal(channelField.props.text, 'openapi')
  assert.equal(channelField.props.disabled, true)

  // The API key sits directly below BaseUrl, before the remaining fields.
  const formChildren = byType('SettingsForm')[0].children
  assert.ok(Array.isArray(formChildren))
  const baseIndex = formChildren.findIndex((node) => node.type === 'SettingsValueField' && node.props.id === 'plugin-config-1024-baseUrl')
  const secretIndex = formChildren.findIndex((node) => node.type === 'SettingsSecretField' && node.props.id === 'plugin-config-1024-apiKey')
  const channelIndex = formChildren.findIndex((node) => node.type === 'SettingsValueField' && node.props.id === 'plugin-config-1024-channelKey')
  assert.equal(baseIndex, 1)
  assert.equal(secretIndex, baseIndex + 1)
  assert.ok(secretIndex < channelIndex)
  assert.equal(formChildren[baseIndex].props.label, 'BaseUrl')

  // The two boolean switches render as checkboxes, so every volatile schema
  // field is visible in the settings page.
  const toggles = byType('ToggleField')
  assert.deepEqual(toggles.map((node) => node.props.id), [
    'plugin-config-1024-includeReasoning',
    'plugin-config-1024-includeThinking',
    'plugin-config-1024-useSsoAuthCredential',
  ])
  assert.equal(toggles[0].props.text, 'false')
  assert.match(toggles[0].props.label, /includeReasoning/)
  assert.ok(toggles[0].props.hint.length > 0)

  const secret = byType('SettingsSecretField')
  assert.equal(secret.length, 1)
  assert.equal(secret[0].props.configured, false)
  assert.equal(secret[0].props.stateLabel, '未配置')
  assert.equal(typeof secret[0].props.onEdit, 'function')

  const form = byType('SettingsForm')[0]
  assert.equal(form.props.labels.save, '保存')
  assert.ok(form.props.labels.unavailable.length > 0)
  assert.equal(form.props.state.available, true)
  assert.equal(typeof form.props.onSave, 'function')
  assert.equal(typeof form.props.onDiscard, 'function')
})

test('client bundle skips the page cleanly when the Host lacks a primitive', async () => {
  const { registration, warnings } = await loadBundle()
  const primitives = fakePrimitives()
  delete primitives.SettingsSecretField
  const { exports } = instantiate(registration, primitives)
  const world = fakeClientContext()
  exports.apply(world.ctx)
  assert.equal(world.registrations.length, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /SettingsSecretField/)
})

test('client registers the native chat tab type, guide entry and tab body when sidebar services exist', async () => {
  const { registration } = await loadBundle()
  const { exports } = instantiate(registration, fakePrimitives())
  const world = fakeClientContext()
  const tabTypes = []
  const opened = []
  world.ctx.sidebarRightTabs = {
    register(options) { tabTypes.push(options); return () => {} },
  }
  world.ctx.sidebarRight = {
    openTab(kind, options) { opened.push({ kind, options }) },
  }
  exports.apply(world.ctx)
  assert.equal(tabTypes.length, 1)
  assert.equal(tabTypes[0].id, '@local/NexAudit-CatPawStudio/chat')
  assert.equal(tabTypes[0].kind, 'nexaudit-chat')
  const names = world.registrations.map((entry) => entry.options.name)
  assert.ok(names.includes('sidebar.right.tab.guide.entry'))
  assert.ok(names.includes('sidebar.right.pane.tab'))
  const guide = world.registrations.find((entry) => entry.options.name === 'sidebar.right.tab.guide.entry')
  const face = guide.options.inject()
  face.openChat({ replaceTab: 'tab-1' })
  assert.deepEqual(opened, [{ kind: 'nexaudit-chat', options: { replaceTab: 'tab-1' } }])
})
