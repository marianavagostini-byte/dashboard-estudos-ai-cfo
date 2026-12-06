import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// Regressão de importData: a Promise deve resolver em sucesso, rejeitar em erro ou
// abortamento e nunca ficar pendente. Usa apenas um IndexedDB fictício em memória.

async function transpile(path, replacements = []) {
  let source = await readFile(new URL(path, import.meta.url), 'utf8')
  for (const [specifier, url] of replacements) {
    source = source.replaceAll(`from '${specifier}'`, `from '${url}'`)
  }
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
}

const studyDataUrl = await transpile('../src/studyData.ts')
const studyCatalogUrl = await transpile('../src/studyCatalog.ts')
const learningRoadmapUrl = await transpile('../src/learningRoadmap.ts', [['./studyData', studyDataUrl]])
const studySessionUrl = await transpile('../src/studySession.ts', [
  ['./studyData', studyDataUrl],
  ['./learningRoadmap', learningRoadmapUrl],
])
const topicSessionUrl = await transpile('../src/studyTopicSession.ts', [['./studyCatalog', studyCatalogUrl]])
const catalogProgressUrl = await transpile('../src/catalogProgress.ts', [
  ['./studyData', studyDataUrl],
  ['./studyCatalog', studyCatalogUrl],
])
const databaseUrl = await transpile('../src/studyDatabase.ts', [
  ['./studyData', studyDataUrl],
  ['./catalogProgress', catalogProgressUrl],
  ['./learningRoadmap', learningRoadmapUrl],
  ['./studyCatalog', studyCatalogUrl],
  ['./studyTopicSession', topicSessionUrl],
  ['./studySession', studySessionUrl],
])
const { importData, applyIfUnchanged, dbResetDatabase, seedInitialRoadmap } = await import(databaseUrl)
const { previewBackupImport, validateBackup, initialTopics } = await import(studyDataUrl)

const timestamp = '2026-01-01T12:00:00.000Z'
const laterTimestamp = '2026-02-01T12:00:00.000Z'

function fictitiousRecord(id, overrides = {}) {
  return {
    id,
    type: 'topic',
    title: `Registro fictício ${id}`,
    data: { status: 'Em estudo' },
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  }
}

function backupWith(records, reviewIntervalDays = 7) {
  return { app: 'Dashboard-Estudos', version: 1, exportedAt: timestamp, records, settings: { reviewIntervalDays } }
}

/**
 * IndexedDB fictício que segue a semântica relevante do real: a transação só
 * conclui depois que todas as requisições terminam, `abort()` desfaz as
 * gravações e dispara somente `abort` (nunca `complete`), e o erro de uma
 * transação abortada explicitamente é `null`.
 */
function createFakeIndexedDb(initialRecords = [], { failRead = false, failCommit = false, throwOnWrite = undefined } = {}) {
  const stores = {
    records: new Map(initialRecords.map((item) => [item.id, structuredClone(item)])),
    settings: new Map([['app', { key: 'app', value: { reviewIntervalDays: 3 } }]]),
  }
  const keyPaths = { records: 'id', settings: 'key' }
  const events = []

  const database = {
    objectStoreNames: { contains: (name) => name in stores },
    close() {},
    transaction(storeNames, mode = 'readonly') {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames]
      const snapshot = Object.fromEntries(Object.entries(stores).map(([name, values]) => [name, new Map(values)]))
      let pending = 0
      let finished = false

      const rollback = () => {
        for (const [name, values] of Object.entries(snapshot)) {
          stores[name].clear()
          for (const [key, value] of values) stores[name].set(key, value)
        }
      }

      const transaction = {
        error: null,
        oncomplete: null,
        onabort: null,
        onerror: null,
        abort() {
          if (finished) throw new Error('InvalidStateError: a transação já terminou.')
          finished = true
          rollback()
          events.push('abort')
          queueMicrotask(() => transaction.onabort?.({ target: transaction }))
        },
        objectStore(name) {
          assert.ok(names.includes(name), `Store ${name} must belong to this transaction`)
          const values = stores[name]
          const request = (run, { fail = false } = {}) => {
            if (finished) throw new Error('TransactionInactiveError: a transação não está ativa.')
            pending += 1
            const result = { result: undefined, error: null, onsuccess: null, onerror: null }
            queueMicrotask(() => {
              pending -= 1
              if (finished) return
              if (fail) {
                result.error = new Error('Falha fictícia ao ler os registros.')
                result.onerror?.({ target: result })
              } else {
                result.result = run()
                result.onsuccess?.({ target: result })
              }
              scheduleCompletion()
            })
            return result
          }
          const write = (item, { allowExisting }) => {
            if (throwOnWrite && mode === 'readwrite' && throwOnWrite(name, item)) {
              throw new Error(`DataError fictício ao gravar ${item[keyPaths[name]]}.`)
            }
            const key = item[keyPaths[name]]
            return request(() => {
              if (!allowExisting && values.has(key)) throw new Error(`Chave duplicada fictícia: ${key}`)
              values.set(key, structuredClone(item))
              return key
            })
          }
          return {
            getAll: () => request(() => [...values.values()].map((item) => structuredClone(item)), { fail: failRead }),
            index(indexName) {
              assert.equal(name, 'records')
              assert.equal(indexName, 'type')
              return {
                getAll: (value) => request(
                  () => [...values.values()].filter((item) => item.type === value).map((item) => structuredClone(item)),
                  { fail: failRead },
                ),
              }
            },
            get: (key) => request(() => structuredClone(values.get(key))),
            add: (item) => write(item, { allowExisting: false }),
            put: (item) => write(item, { allowExisting: true }),
            clear: () => request(() => values.clear()),
          }
        },
      }

      const scheduleCompletion = () => {
        setTimeout(() => {
          if (finished || pending > 0) return
          finished = true
          if (failCommit && mode === 'readwrite') {
            rollback()
            transaction.error = new Error('Falha fictícia ao confirmar a transação.')
            events.push('abort')
            transaction.onabort?.({ target: transaction })
            return
          }
          events.push('complete')
          transaction.oncomplete?.({ target: transaction })
        }, 0)
      }
      queueMicrotask(scheduleCompletion)
      return transaction
    },
  }

  return {
    stores,
    events,
    indexedDB: {
      open() {
        const request = { result: database, error: null, onsuccess: null, onerror: null, onupgradeneeded: null }
        queueMicrotask(() => request.onsuccess?.({ target: request }))
        return request
      },
    },
  }
}

/** Falha o teste se a Promise não terminar em até `ms` milissegundos. */
async function settleWithin(promise, ms = 2000) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`A Promise ficou pendente por mais de ${ms} ms.`)), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function withFakeIndexedDb(fixture, run) {
  const original = globalThis.indexedDB
  globalThis.indexedDB = fixture.indexedDB
  dbResetDatabase()
  try {
    await run()
  } finally {
    dbResetDatabase()
    if (original === undefined) delete globalThis.indexedDB
    else globalThis.indexedDB = original
  }
}

function recordIds(fixture) {
  return [...fixture.stores.records.keys()].sort()
}

test('seedInitialRoadmap cria tópicos no banco vazio e é idempotente', async () => {
  const fixture = createFakeIndexedDb()
  await withFakeIndexedDb(fixture, async () => {
    await settleWithin(seedInitialRoadmap())
    await settleWithin(seedInitialRoadmap())
    assert.equal(fixture.stores.records.size, initialTopics.length)
    assert.ok([...fixture.stores.records.values()].every(({ type }) => type === 'topic'))
    assert.deepEqual(fixture.events, ['complete', 'complete'])
  })
})

test('seedInitialRoadmap preserva registros existentes ao criar tópicos padrão', async () => {
  const existingReport = fictitiousRecord('gemini-report:synthetic', { type: 'session' })
  const fixture = createFakeIndexedDb([existingReport])
  await withFakeIndexedDb(fixture, async () => {
    await settleWithin(seedInitialRoadmap())
    assert.equal(fixture.stores.records.size, initialTopics.length + 1)
    assert.deepEqual(fixture.stores.records.get(existingReport.id), existingReport)
  })
})

test('seedInitialRoadmap preserva registros e adiciona topicos em banco preenchido', async () => {
  const topic = { ...initialTopics[0], id: 'topic-duplicate-a', createdAt: timestamp, updatedAt: timestamp }
  const duplicate = { ...topic, id: 'topic-duplicate-b' }
  const fixture = createFakeIndexedDb([topic, duplicate])

  await withFakeIndexedDb(fixture, async () => {
    await settleWithin(seedInitialRoadmap())

    assert.deepEqual(fixture.stores.records.get('topic-duplicate-a'), topic)
    assert.deepEqual(fixture.stores.records.get('topic-duplicate-b'), duplicate)

    const recordTitles = [...fixture.stores.records.values()].map((r) => r.title)

    for (const title of initialTopics.map((t) => t.title)) {
      const expectedCount = title === initialTopics[0].title ? 2 : 1
      assert.equal(
        recordTitles.filter((recordTitle) => recordTitle === title).length,
        expectedCount,
        `Quantidade incorreta para o topico: ${title}`,
      )
    }

    assert.deepEqual(fixture.events, ['complete'])
  })
})

test('seedInitialRoadmap adiciona topicos faltantes em banco parcialmente preenchido', async () => {
  const partialTopics = initialTopics.slice(0, 5).map((topic, i) => ({
    ...topic,
    id: `partial-${i}`,
    createdAt: timestamp,
    updatedAt: timestamp,
  }))

  const fixture = createFakeIndexedDb(partialTopics)

  await withFakeIndexedDb(fixture, async () => {
    await settleWithin(seedInitialRoadmap())

    const allRecords = [...fixture.stores.records.values()]
    const allTitles = allRecords.map((r) => r.title)

    for (const title of initialTopics.map((t) => t.title)) {
      assert.equal(
        allTitles.filter((recordTitle) => recordTitle === title).length,
        1,
        `Quantidade incorreta para o topico: ${title}`,
      )
    }

    for (let i = 0; i < 5; i++) {
      assert.deepEqual(fixture.stores.records.get(`partial-${i}`), partialTopics[i])
    }

    assert.deepEqual(fixture.events, ['complete'])
  })
})
test('seedInitialRoadmap rejeita falha da transação e desfaz gravações parciais', async () => {
  const fixture = createFakeIndexedDb([], { failCommit: true })
  await withFakeIndexedDb(fixture, async () => {
    await assert.rejects(
      settleWithin(seedInitialRoadmap()),
      /Falha fictícia ao confirmar a transação/,
    )
    assert.deepEqual(fixture.events, ['abort'])
    assert.equal(fixture.stores.records.size, 0)
  })
})

test('importData merge resolve após a conclusão da transação e mantém as regras de conflito', async () => {
  const existingOld = fictitiousRecord('local-antigo')
  const existingKept = fictitiousRecord('local-mantido', { updatedAt: laterTimestamp })
  const fixture = createFakeIndexedDb([existingOld, existingKept])
  await withFakeIndexedDb(fixture, async () => {
    const result = await settleWithin(importData(backupWith([
      fictitiousRecord('local-antigo', { title: 'Versão importada mais recente', updatedAt: laterTimestamp }),
      fictitiousRecord('local-mantido', { title: 'Versão importada mais antiga' }),
      fictitiousRecord('novo'),
    ]), 'merge'))

    assert.deepEqual(result, { imported: 2, ignored: 1 })
    assert.deepEqual(fixture.events, ['complete'], 'a Promise só deve resolver depois de complete')
    assert.equal(fixture.stores.records.get('local-antigo').title, 'Versão importada mais recente')
    assert.equal(fixture.stores.records.get('local-mantido').title, existingKept.title)
    assert.ok(fixture.stores.records.has('novo'))
    assert.deepEqual(fixture.stores.settings.get('app').value, { reviewIntervalDays: 3 }, 'merge não altera configurações')
  })
})

test('importData replace substitui registros e configurações e resolve com a contagem', async () => {
  const fixture = createFakeIndexedDb([fictitiousRecord('local')])
  await withFakeIndexedDb(fixture, async () => {
    const result = await settleWithin(importData(backupWith([fictitiousRecord('a'), fictitiousRecord('b')], 14), 'replace'))

    assert.deepEqual(result, { imported: 2, ignored: 0 })
    assert.deepEqual(fixture.events, ['complete'])
    assert.deepEqual(recordIds(fixture), ['a', 'b'])
    assert.deepEqual(fixture.stores.settings.get('app').value, { reviewIntervalDays: 14 })
  })
})

test('importData rejeita quando a transação é abortada pelo banco e preserva os dados locais', async () => {
  for (const mode of ['replace', 'merge']) {
    const fixture = createFakeIndexedDb([fictitiousRecord('local')], { failCommit: true })
    await withFakeIndexedDb(fixture, async () => {
      await assert.rejects(
        settleWithin(importData(backupWith([fictitiousRecord('importado')]), mode)),
        /Falha fictícia ao confirmar a transação/,
        `modo ${mode}`,
      )
      assert.deepEqual(fixture.events, ['abort'])
      assert.deepEqual(recordIds(fixture), ['local'])
      assert.deepEqual(fixture.stores.settings.get('app').value, { reviewIntervalDays: 3 })
    })
  }
})

test('importData merge rejeita com o erro da leitura e não grava nada quando getAll falha', async () => {
  const fixture = createFakeIndexedDb([fictitiousRecord('local')], { failRead: true })
  await withFakeIndexedDb(fixture, async () => {
    await assert.rejects(
      settleWithin(importData(backupWith([fictitiousRecord('importado')]), 'merge')),
      /Falha fictícia ao ler os registros/,
    )
    assert.deepEqual(fixture.events, ['abort'])
    assert.deepEqual(recordIds(fixture), ['local'])
  })
})

test('importData replace aborta, rejeita e desfaz a limpeza quando uma gravação falha', async () => {
  const fixture = createFakeIndexedDb([fictitiousRecord('local')], {
    throwOnWrite: (store, item) => store === 'records' && item.id === 'b',
  })
  await withFakeIndexedDb(fixture, async () => {
    await assert.rejects(
      settleWithin(importData(backupWith([fictitiousRecord('a'), fictitiousRecord('b')], 14), 'replace')),
      /DataError fictício ao gravar b/,
    )
    assert.deepEqual(fixture.events, ['abort'])
    assert.deepEqual(recordIds(fixture), ['local'], 'a limpeza e as gravações parciais devem ser desfeitas')
    assert.deepEqual(fixture.stores.settings.get('app').value, { reviewIntervalDays: 3 })
  })
})

test('importData merge aborta e rejeita quando uma gravação falha durante a mesclagem', async () => {
  const fixture = createFakeIndexedDb([fictitiousRecord('local')], {
    throwOnWrite: (store, item) => store === 'records' && item.id === 'falha',
  })
  await withFakeIndexedDb(fixture, async () => {
    await assert.rejects(
      settleWithin(importData(backupWith([fictitiousRecord('ok'), fictitiousRecord('falha')]), 'merge')),
      /DataError fictício ao gravar falha/,
    )
    assert.deepEqual(fixture.events, ['abort'])
    assert.deepEqual(recordIds(fixture), ['local'], 'nenhum registro parcial deve permanecer')
  })
})

test('importData continua rejeitando backup vazio na substituição sem abrir transação', async () => {
  const fixture = createFakeIndexedDb([fictitiousRecord('local')])
  await withFakeIndexedDb(fixture, async () => {
    await assert.rejects(settleWithin(importData(backupWith([]), 'replace')), /não contém registros/)
    assert.deepEqual(fixture.events, [])
    assert.deepEqual(recordIds(fixture), ['local'])
  })
})

function stageRecord(id, stageId, overrides = {}) {
  return fictitiousRecord(id, {
    type: 'roadmapStage',
    data: { moduleId: 'modulo-ficticio', stageId, status: 'Em andamento' },
    ...overrides,
  })
}

test('A2/A6: prévia e gravação da mesclagem coincidem, com datas comparadas por instante e não por texto', async () => {
  const local = [
    fictitiousRecord('mais-antigo-local'),
    fictitiousRecord('mais-recente-local', { updatedAt: laterTimestamp }),
    fictitiousRecord('empate'),
    fictitiousRecord('fuso-mais-recente'), // 12:00Z local
    fictitiousRecord('fuso-mais-antigo'), // 12:00Z local
    stageRecord('etapa-local', 'etapa-ficticia'),
  ]
  const incoming = [
    fictitiousRecord('mais-antigo-local', { title: 'importado', updatedAt: laterTimestamp }), // substitui
    fictitiousRecord('mais-recente-local', { title: 'importado' }), // ignora: local é mais recente
    fictitiousRecord('empate', { title: 'importado' }), // ignora: empate mantém o local
    // 10:00-03:00 = 13:00Z, mais recente; como texto pareceria mais antigo.
    fictitiousRecord('fuso-mais-recente', { title: 'importado', updatedAt: '2026-01-01T10:00:00-03:00' }),
    // 14:00+03:00 = 11:00Z, mais antigo; como texto pareceria mais recente.
    fictitiousRecord('fuso-mais-antigo', { title: 'importado', updatedAt: '2026-01-01T14:00:00+03:00' }),
    // Mesma etapa, ID diferente e mais recente: nunca duplica nem sobrescreve a etapa de outro registro.
    stageRecord('etapa-importada', 'etapa-ficticia', { title: 'importado', updatedAt: laterTimestamp }),
    fictitiousRecord('novo', { title: 'importado' }), // adiciona
  ]
  const backup = backupWith(incoming)
  const preview = previewBackupImport(validateBackup(backup), local, 'merge')
  assert.equal(preview.imported, 3)
  assert.equal(preview.updated, 2)
  assert.equal(preview.ignored, 4)
  assert.equal(preview.removed, 0)

  const fixture = createFakeIndexedDb(local)
  await withFakeIndexedDb(fixture, async () => {
    const result = await settleWithin(importData(backup, 'merge'))
    assert.deepEqual(result, { imported: preview.imported, ignored: preview.ignored }, 'a gravação deve coincidir com a prévia')
  })

  const titles = Object.fromEntries([...fixture.stores.records.values()].map((record) => [record.id, record.title]))
  const written = Object.entries(titles).filter(([, title]) => title === 'importado').map(([id]) => id).sort()
  assert.deepEqual(written, ['fuso-mais-recente', 'mais-antigo-local', 'novo'])
  assert.equal(fixture.stores.records.size, local.length + 1, 'somente o registro novo é acrescentado')
  assert.ok(!fixture.stores.records.has('etapa-importada'), 'a etapa já pertence a outro registro local')
  assert.equal(fixture.stores.records.get('fuso-mais-recente').updatedAt, '2026-01-01T13:00:00.000Z', 'datas externas são gravadas em UTC ISO')
})

test('A2/A6: a prévia da mesclagem informa substituições e não promete ignorar registros que serão gravados', () => {
  const local = [fictitiousRecord('compartilhado')]
  const backup = backupWith([
    fictitiousRecord('compartilhado', { updatedAt: laterTimestamp }),
  ])
  const validatedBackup = validateBackup(backup)
  const newer = previewBackupImport(validatedBackup, local, 'merge')
assert.equal(newer.imported, 1)
  assert.equal(newer.updated, 1)
  assert.equal(newer.ignored, 0)
  assert.ok(newer.warnings.some((warning) => warning.includes('serão substituídos')))
  assert.ok(!newer.warnings.some((warning) => warning.includes('ignorados')))

  const older = previewBackupImport(validateBackup(backupWith([
    fictitiousRecord('compartilhado', { updatedAt: '2025-12-31T23:59:59.000Z' }),
  ])), local, 'merge')
  assert.deepEqual([older.imported, older.updated, older.ignored], [0, 0, 1])
  assert.ok(!older.warnings.some((warning) => warning.includes('serão substituídos')))

  const replace = previewBackupImport(validateBackup(backupWith([fictitiousRecord('compartilhado')])), local, 'replace')
  assert.equal(replace.updated, 0, 'updated só se aplica à mesclagem')
})

test('importData merge não sobrescreve relatório, confirmação ou reparo v3 imutável', async () => {
  const ids = [
    'gemini-report:00000000-0000-4000-8000-000000000001',
    'topic-completion:web.javascript.basico:00000000-0000-4000-8000-000000000002',
    'topic-completion-repair:00000000-0000-4000-8000-000000000003',
  ]
  const local = ids.map((id) => fictitiousRecord(id, {
    type: 'session',
    data: { kind: 'registroV3', value: 'local' },
  }))
  const incoming = local.map((record) => ({
    ...record,
    title: 'Backup alterado',
    data: { ...record.data, value: 'backup' },
    updatedAt: laterTimestamp,
  }))
  const fixture = createFakeIndexedDb(local)
  await withFakeIndexedDb(fixture, async () => {
    const preview = previewBackupImport(validateBackup(backupWith(incoming)), local, 'merge')
    assert.deepEqual([preview.imported, preview.updated, preview.ignored], [0, 0, ids.length])
    assert.deepEqual(await settleWithin(importData(backupWith(incoming), 'merge')), { imported: 0, ignored: ids.length })
  })
  for (const record of local) assert.deepEqual(fixture.stores.records.get(record.id), record)
})

test('sincronização não aplica sobre registros locais v3 imutáveis uma versão remota divergente', async () => {
  const local = fictitiousRecord('topic-completion:web.javascript.basico:00000000-0000-4000-8000-000000000004', {
    type: 'session',
    data: { kind: 'topicCompletion', value: 'local' },
  })
  const remote = { ...local, data: { ...local.data, value: 'remoto' }, updatedAt: laterTimestamp }
  const fixture = createFakeIndexedDb([local])
  await withFakeIndexedDb(fixture, async () => {
    await assert.rejects(
      applyIfUnchanged([{ record: remote, expected: JSON.stringify(local) }], JSON.stringify),
      /registro v3 imutável.*foi preservado/,
    )
  })
  assert.deepEqual(fixture.stores.records.get(local.id), local)
  assert.ok(fixture.events.includes('abort'))
  assert.ok(!fixture.events.includes('complete'))
})
