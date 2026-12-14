import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cacheNewtabPresentationSeed,
  clearStagedNewtabPresentationSeed,
  createNewtabPresentationSeed,
  parseNewtabPresentationSeed,
  readCachedNewtabPresentationSeed,
  readNewtabPresentationSeedFromUrl,
  readStagedNewtabPresentationSeed,
  selectNewtabPresentationSeed,
  stageNewtabPresentationSeed,
  stripNewtabPresentationSeedFromUrl,
  withNewtabPresentationSeed,
} from '../../src/shared/internal-pages/newtab-presentation-seed.ts'

function makeSeed(options: {
  profileId?: string
  colorHex?: string
  provider?: 'claude-code' | 'codex-bridge'
  model?: string
  modelLabel?: string
  intelligenceLevel?: 'low' | 'high'
  permissionMode?: 'ask' | 'auto-approve' | 'bypass'
  showSpeed?: boolean
} = {}) {
  return createNewtabPresentationSeed({
    profile: {
      id: options.profileId ?? 'default',
      colorId: 'blue',
      colorHex: options.colorHex ?? '#7DAFEF',
      offTheRecord: false,
    },
    runtime: {
      selection: {
        provider: options.provider ?? 'claude-code',
        model: options.model ?? 'claude-code/opus',
        intelligenceLevel: options.intelligenceLevel ?? 'high',
        speed: 'standard',
        agentExecutionMode: 'project',
        permissionMode: options.permissionMode ?? 'ask',
        chatMode: 'agent',
      },
      modelLabel: options.modelLabel ?? 'Opus',
      intelligenceLabel: 'High',
      intelligenceBars: 3,
      intelligenceTotalBars: 4,
      showIntelligence: true,
      showSpeed: options.showSpeed ?? false,
    },
  })
}

test('presentation seeds are deterministic and generation changes with visible inputs', () => {
  const first = makeSeed()
  const same = makeSeed()
  const changedProfile = makeSeed({ profileId: 'secondary' })
  const changedModel = makeSeed({ model: 'claude-code/sonnet' })
  const changedSpeedVisibility = makeSeed({ showSpeed: true })

  assert.equal(first.generation, same.generation)
  assert.notEqual(first.generation, changedProfile.generation)
  assert.notEqual(first.generation, changedModel.generation)
  assert.notEqual(first.generation, changedSpeedVisibility.generation)
})

test('presentation seed rides on the first navigation and is removed from the stable route', () => {
  const seed = makeSeed()
  const seededUrl = withNewtabPresentationSeed('radius://chat/?id=chat%3Aone', seed)

  assert.deepEqual(readNewtabPresentationSeedFromUrl(seededUrl), seed)
  assert.match(seededUrl, /radiusColorHex=%237DAFEF/)
  assert.match(seededUrl, /radiusOffTheRecord=0/)
  assert.equal(stripNewtabPresentationSeedFromUrl(seededUrl), 'radius://chat/?id=chat%3Aone')
})

test('cached presentation seeds remain profile-partition local and reject tampering', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
  const seed = makeSeed()
  cacheNewtabPresentationSeed(storage, seed)
  assert.deepEqual(readCachedNewtabPresentationSeed(storage), seed)

  const tampered = {
    ...seed,
    profile: { ...seed.profile, colorHex: '#EC9A7C' },
  }
  assert.equal(parseNewtabPresentationSeed(tampered), null)

  const legacyFixedBarSeed = structuredClone(seed) as Partial<typeof seed> & {
    runtime: Partial<typeof seed.runtime>
  }
  delete legacyFixedBarSeed.runtime.intelligenceTotalBars
  assert.equal(parseNewtabPresentationSeed(legacyFixedBarSeed), null)

  const legacyMissingSpeedSeed = structuredClone(seed) as Partial<typeof seed> & {
    runtime: Partial<typeof seed.runtime>
  }
  delete legacyMissingSpeedSeed.runtime.showSpeed
  assert.equal(parseNewtabPresentationSeed(legacyMissingSpeedSeed), null)
})

test('a short-lived staged seed bridges an immediate next-tab creation race', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  const seed = makeSeed({ permissionMode: 'auto-approve' })

  stageNewtabPresentationSeed(storage, seed, 1_000)
  assert.deepEqual(
    readStagedNewtabPresentationSeed(storage, {
      profileId: 'default',
      nowMs: 1_004,
    }),
    seed,
  )
  assert.equal(
    clearStagedNewtabPresentationSeed(storage, seed.generation),
    true,
  )
  assert.equal(readStagedNewtabPresentationSeed(storage, { nowMs: 1_005 }), null)
})

test('staged seeds expire and cannot cross profiles', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  const seed = makeSeed()

  stageNewtabPresentationSeed(storage, seed, 1_000)
  assert.equal(
    readStagedNewtabPresentationSeed(storage, {
      profileId: 'secondary',
      nowMs: 1_001,
    }),
    null,
  )

  stageNewtabPresentationSeed(storage, seed, 1_000)
  assert.equal(
    readStagedNewtabPresentationSeed(storage, { nowMs: 7_000 }),
    null,
  )
})

test('a staged seed wins when it carries a newer runtime selection than the URL', () => {
  const urlSeed = makeSeed({ model: 'claude-code/opus', modelLabel: 'Opus 5' })
  const stagedSeed = makeSeed({ model: 'claude-code/sonnet', modelLabel: 'Sonnet 5' })

  assert.deepEqual(
    selectNewtabPresentationSeed({ urlSeed, stagedSeed }),
    { seed: stagedSeed, source: 'staged' },
  )
})

test('the URL seed wins when staged runtime identity matches but presentation metadata is stale', () => {
  const urlSeed = makeSeed({
    provider: 'codex-bridge',
    model: 'codex-bridge/gpt-5.6-sol',
    modelLabel: 'GPT-5.6 Sol (Azure)',
  })
  const stagedSeed = makeSeed({
    provider: 'codex-bridge',
    model: 'codex-bridge/gpt-5.6-sol',
    modelLabel: 'GPT-5.6 Sol',
  })

  assert.deepEqual(
    selectNewtabPresentationSeed({ urlSeed, stagedSeed }),
    { seed: urlSeed, source: 'url' },
  )
})

test('staged and cached seeds remain fallbacks when no URL seed is available', () => {
  const stagedSeed = makeSeed({ model: 'claude-code/sonnet', modelLabel: 'Sonnet 5' })
  const cachedSeed = makeSeed({ model: 'claude-code/opus', modelLabel: 'Opus 5' })

  assert.deepEqual(
    selectNewtabPresentationSeed({ stagedSeed, cachedSeed }),
    { seed: stagedSeed, source: 'staged' },
  )
  assert.deepEqual(
    selectNewtabPresentationSeed({ cachedSeed }),
    { seed: cachedSeed, source: 'cache' },
  )
})

test('normal and private profile caches cannot read each other', () => {
  const normalValues = new Map<string, string>()
  const privateValues = new Map<string, string>()
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
  const normalSeed = makeSeed({ profileId: 'default' })
  const privateSeed = createNewtabPresentationSeed({
    ...makeSeed({ profileId: 'private' }),
    profile: {
      id: 'private',
      colorId: 'purple',
      colorHex: '#AC97E8',
      offTheRecord: true,
    },
  })

  cacheNewtabPresentationSeed(storage(normalValues), normalSeed)
  cacheNewtabPresentationSeed(storage(privateValues), privateSeed)

  assert.equal(readCachedNewtabPresentationSeed(storage(normalValues))?.profile.id, 'default')
  assert.equal(readCachedNewtabPresentationSeed(storage(privateValues))?.profile.id, 'private')
})

test('model icon identity survives seed transport and rejects markup as an icon name', () => {
  const seed = makeSeed()
  for (const modelIcon of ['openai', 'claude', 'cursor', 'gemini', 'zai'] as const) {
    const withIcon = createNewtabPresentationSeed({ ...seed, runtime: { ...seed.runtime, modelIcon } })
    assert.equal(readNewtabPresentationSeedFromUrl(withNewtabPresentationSeed('radius://chat/', withIcon))?.runtime.modelIcon, modelIcon)
    assert.notEqual(withIcon.generation, seed.generation)
  }
  assert.throws(() => createNewtabPresentationSeed({ ...seed, runtime: { ...seed.runtime, modelIcon: '<svg onload=bad>' as never } }))
})
