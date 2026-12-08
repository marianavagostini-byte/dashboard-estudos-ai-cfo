import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// Simula computador e iPhone sincronizando por um servidor em memória que
// reproduz supabase/schema.sql (push_study_records: revisão por registro,
// servidor como árbitro, desempate determinístico por updatedAt e md5).

const source = await readFile(new URL('../src/syncEngine.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const studyDataSource = await readFile(new URL('../src/studyData.ts', import.meta.url), 'utf8')
const { outputText: studyDataOutput } = ts.transpileModule(studyDataSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const studyDataUrl = `data:text/javascript;base64,${Buffer.from(studyDataOutput).toString('base64')}`
const syncModule = outputText.replace("from './studyData'", `from '${studyDataUrl}'`)
const { runSync, recordSignature, stableStringify, parseServerTimestamp } = await import(`data:text/javascript;base64,${Buffer.from(syncModule).toString('base64')}`)

const validate = (input) => {
  if (!input || typeof input.id !== 'string' || Number.isNaN(Date.parse(input.updatedAt))) throw new Error('inválido')
  return structuredClone(input)
}
const md5 = (record) => createHash('md5').update(stableStringify(record)).digest('hex')

function createServer() {
  const rows = new Map()
  let clock = Date.parse('2026-11-17T12:00:00.000Z')
  const serverNow = () => new Date((clock += 1000)).toISOString().replace('Z', '123+00:00')
  return {
    rows,
    forUser(userId) {
      return {
        async pull(since) {
          return [...rows.values()]
            .filter((row) => row.userId === userId && (!since || parseServerTimestamp(row.serverUpdatedAt) > Date.parse(since)))
            .sort((a, b) => parseServerTimestamp(a.serverUpdatedAt) - parseServerTimestamp(b.serverUpdatedAt))
            .map(({ record, rev, serverUpdatedAt }) => ({ record: structuredClone(record), rev, serverUpdatedAt }))
        },
        async push(items) {
          return items.map(({ record, baseRev }) => {
            const key = `${userId}:${record.id}`
            const current = rows.get(key)
            if (!current) {
              rows.set(key, { userId, record: structuredClone(record), rev: 1, serverUpdatedAt: serverNow() })
              return { id: record.id, accepted: true, rev: 1, record: structuredClone(record) }
            }
            let wins
            if (stableStringify(current.record) === stableStringify(record)) wins = false
            else if (baseRev === current.rev) wins = true
            else {
              const incoming = Date.parse(record.updatedAt)
              const stored = Date.parse(current.record.updatedAt)
              wins = incoming !== stored ? incoming > stored : md5(record) > md5(current.record)
            }
            if (wins) {
              rows.set(key, { userId, record: structuredClone(record), rev: current.rev + 1, serverUpdatedAt: serverNow() })
              return { id: record.id, accepted: true, rev: current.rev + 1, record: structuredClone(record) }
            }
            return { id: record.id, accepted: false, rev: current.rev, record: structuredClone(current.record) }
          })
        },
      }
    },
  }
}

function createDevice(initial = []) {
  const records = new Map(initial.map((record) => [record.id, structuredClone(record)]))
  let state
  return {
    records,
    store: {
      async listRecords() { return [...records.values()].map((record) => structuredClone(record)) },
      async applyIfUnchanged(items) {
        const outcomes = new Map()
        for (const { record, expected } of items) {
          const current = records.get(record.id)
          if ((current ? recordSignature(current) : null) === expected) {
            records.set(record.id, structuredClone(record))
            outcomes.set(record.id, 'applied')
          } else outcomes.set(record.id, 'changed')
        }
        return outcomes
      },
      async loadSyncState() { return state && structuredClone(state) },
      async saveSyncState(next) { state = structuredClone(next) },
    },
  }
}

const stage = (id, status, updatedAt, extra = {}) => ({
  id: `roadmap-stage:${id}`, type: 'roadmapStage', title: id,
  data: { stageId: id, status, ...extra }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt,
})
const sync = (device, server, user = 'u1', options = {}) => runSync(device.store, server.forUser(user), user, validate, options)
const snapshot = (device) => stableStringify([...device.records.values()].sort((a, b) => a.id.localeCompare(b.id)))
const serverSnapshot = (server, user = 'u1') => stableStringify([...server.rows.values()].filter((row) => row.userId === user).map((row) => row.record).sort((a, b) => a.id.localeCompare(b.id)))
async function settle(server, devices, rounds = 3) {
  for (let round = 0; round < rounds; round += 1) for (const device of devices) await sync(device, server)
}
function assertConverged(server, devices) {
  const expected = serverSnapshot(server)
  for (const device of devices) assert.equal(snapshot(device), expected)
}

test('alteração no computador aparece no iPhone e vice-versa, sem duplicar', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Concluído', '2026-11-10T10:00:00.000Z')])
  const iphone = createDevice()
  assert.deepEqual(await sync(computer, server), { pulled: 0, pushed: 1, rejected: 0, held: [] })
  assert.deepEqual(await sync(iphone, server), { pulled: 1, pushed: 0, rejected: 0, held: [] })
  assert.equal(iphone.records.get('roadmap-stage:a').data.status, 'Concluído')

  iphone.records.set('roadmap-stage:b', stage('b', 'Em andamento', '2026-11-17T11:00:00.000Z'))
  assert.equal((await sync(iphone, server)).pushed, 1)
  assert.equal((await sync(computer, server)).pulled, 1)
  assert.equal(computer.records.get('roadmap-stage:b').data.status, 'Em andamento')
  assert.equal(server.rows.size, 2)
  assert.deepEqual(await sync(computer, server), { pulled: 0, pushed: 0, rejected: 0, held: [] }) // incremental
  assertConverged(server, [computer, iphone])
})

test('sincronização não envia alteração posterior de registro v3 imutável já sincronizado', async () => {
  const server = createServer()
  const report = {
    id: 'gemini-report:00000000-0000-4000-8000-000000000001',
    type: 'session', title: 'Relatório', data: { kind: 'studyReportV3', value: 'original' },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const device = createDevice([report])
  await sync(device, server)
  const serverRecord = structuredClone(server.rows.get(`u1:${report.id}`).record)
  device.records.set(report.id, {
    ...report,
    data: { ...report.data, value: 'alterado' },
    updatedAt: '2026-02-01T00:00:00.000Z',
  })

  await assert.rejects(sync(device, server), /registro v3 imutável.*nenhuma alteração foi enviada/)
  assert.deepEqual(server.rows.get(`u1:${report.id}`).record, serverRecord)
})

test('sincronização bloqueia conflito de ID v3 já visto no servidor mesmo sem assinatura local anterior', async () => {
  const server = createServer()
  const canonical = {
    id: 'topic-completion:web.javascript.basico:00000000-0000-4000-8000-000000000002',
    type: 'session', title: 'Confirmação', data: { kind: 'topicCompletionConfirmation', value: 'original' },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const originalDevice = createDevice([canonical])
  await sync(originalDevice, server)
  const conflict = createDevice([{
    ...canonical,
    data: { ...canonical.data, value: 'divergente' },
    updatedAt: '2026-02-01T00:00:00.000Z',
  }])

  await assert.rejects(sync(conflict, server), /registro v3 imutável.*nenhuma alteração foi enviada/)
  assert.deepEqual(server.rows.get(`u1:${canonical.id}`).record, canonical)
})

test('registro v3 sem sessão: timestamp local vazio equivale ao epoch já sincronizado, sem sobrescrever', async () => {
  const server = createServer()
  const epoch = new Date(0).toISOString()
  const canonical = {
    id: 'gemini-report:00000000-0000-4000-8000-000000000003',
    type: 'session', title: 'Relatório de estudo — ',
    data: { kind: 'studyReportV3', value: 'original', date: '' },
    createdAt: epoch, updatedAt: epoch,
  }
  await sync(createDevice([canonical]), server)
  const local = { ...canonical, createdAt: '', updatedAt: '' }
  const device = createDevice([local])

  assert.equal(recordSignature(local), recordSignature(canonical))
  assert.deepEqual(await sync(device, server), { pulled: 0, pushed: 0, rejected: 0, held: [] })
  assert.deepEqual(device.records.get(local.id), local, 'registro local imutável não foi sobrescrito')
  assert.deepEqual(server.rows.get(`u1:${local.id}`).record, canonical, 'registro remoto não foi alterado')
  // Qualquer diferença real de conteúdo continua bloqueando.
  device.records.set(local.id, { ...local, data: { ...local.data, value: 'divergente' } })
  await assert.rejects(sync(device, server), /registro v3 imutável.*nenhuma alteração foi enviada/)
})

test('conflito concorrente: a edição com updatedAt mais recente prevalece nos dois dispositivos', async () => {
  const server = createServer()
  const base = stage('a', 'Não iniciado', '2026-11-10T10:00:00.000Z')
  const computer = createDevice([base])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  iphone.records.set(base.id, stage('a', 'Concluído', '2026-11-17T12:00:00.000Z'))
  computer.records.set(base.id, stage('a', 'Treinando', '2026-11-17T11:00:00.000Z'))
  await sync(iphone, server)
  await sync(computer, server) // concorrente e mais antiga: servidor recusa e devolve a canônica
  assert.equal(computer.records.get(base.id).data.status, 'Concluído')
  await settle(server, [computer, iphone])
  assertConverged(server, [computer, iphone])
})

test('mesmo updatedAt com conteúdos diferentes: os dois aparelhos terminam com a mesma versão', async () => {
  const server = createServer()
  const base = stage('a', 'Não iniciado', '2026-11-10T10:00:00.000Z')
  const computer = createDevice([base])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  const same = '2026-11-17T12:00:00.000Z'
  computer.records.set(base.id, stage('a', 'Treinando', same))
  iphone.records.set(base.id, stage('a', 'Concluído', same))
  await sync(computer, server)
  await sync(iphone, server)
  await settle(server, [computer, iphone])
  assertConverged(server, [computer, iphone])
  const winner = md5(stage('a', 'Treinando', same)) > md5(stage('a', 'Concluído', same)) ? 'Treinando' : 'Concluído'
  assert.equal(iphone.records.get(base.id).data.status, winner) // desempate determinístico

  // Ordem inversa de envio gera o mesmo vencedor.
  const server2 = createServer()
  const c2 = createDevice([base])
  const i2 = createDevice()
  await settle(server2, [c2, i2], 1)
  c2.records.set(base.id, stage('a', 'Treinando', same))
  i2.records.set(base.id, stage('a', 'Concluído', same))
  await sync(i2, server2)
  await sync(c2, server2)
  await settle(server2, [c2, i2])
  assert.equal(c2.records.get(base.id).data.status, winner)
  assertConverged(server2, [c2, i2])
})

test('alterações simultâneas em dispositivos distintos convergem', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Não iniciado', '2026-11-10T10:00:00.000Z'), stage('b', 'Não iniciado', '2026-11-10T10:00:00.000Z')])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  computer.records.set('roadmap-stage:a', stage('a', 'Concluído', '2026-11-17T12:00:01.000Z'))
  computer.records.set('roadmap-stage:b', stage('b', 'Treinando', '2026-11-17T12:00:00.000Z'))
  iphone.records.set('roadmap-stage:a', stage('a', 'Treinando', '2026-11-17T12:00:00.000Z'))
  iphone.records.set('roadmap-stage:c', stage('c', 'Em andamento', '2026-11-17T12:00:00.000Z'))
  await Promise.all([sync(computer, server), sync(iphone, server)])
  await settle(server, [computer, iphone])
  assertConverged(server, [computer, iphone])
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Concluído')
  assert.equal(iphone.records.get('roadmap-stage:b').data.status, 'Treinando')
  assert.equal(computer.records.get('roadmap-stage:c').data.status, 'Em andamento')
})

test('relógio adiantado ou atrasado não impede edições sequenciais', async () => {
  const server = createServer()
  const computer = createDevice()
  const iphone = createDevice()
  // Computador com relógio 1 dia adiantado.
  computer.records.set('roadmap-stage:a', stage('a', 'Treinando', '2026-11-18T12:00:00.000Z'))
  await sync(computer, server)
  await sync(iphone, server)
  // Depois, o iPhone (relógio correto, timestamp menor) altera o mesmo registro.
  // Como o timestamp é menor que o já sincronizado, é tratado como restauração:
  // fica retido (sem perda) até confirmação explícita.
  iphone.records.set('roadmap-stage:a', stage('a', 'Concluído', '2026-11-17T12:05:00.000Z'))
  assert.deepEqual((await sync(iphone, server)).held, ['roadmap-stage:a'])
  assert.equal(server.rows.get('u1:roadmap-stage:a').record.data.status, 'Treinando')
  await sync(iphone, server, 'u1', { restoreDecision: 'propagate' })
  await settle(server, [computer, iphone])
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Concluído')
  assertConverged(server, [computer, iphone])

  // Relógio atrasado em edição concorrente: o resultado é determinístico e converge.
  // (timestamp menor que o já sincronizado -> retido até decisão; nada se perde)
  computer.records.set('roadmap-stage:a', stage('a', 'Em andamento', '2026-11-16T00:00:00.000Z'))
  iphone.records.set('roadmap-stage:a', stage('a', 'Treinando', '2026-11-17T13:00:00.000Z'))
  assert.deepEqual((await sync(computer, server)).held, ['roadmap-stage:a'])
  await sync(iphone, server)
  await sync(computer, server, 'u1', { restoreDecision: 'discard' })
  await settle(server, [computer, iphone])
  assertConverged(server, [computer, iphone])
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Treinando')
})

test('dispositivo novo baixa antes de enviar e não perde registros locais mais novos', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Concluído', '2026-11-10T10:00:00.000Z'), stage('c', 'Treinando', '2026-11-10T10:00:00.000Z')])
  await sync(computer, server)
  const iphone = createDevice([stage('c', 'Concluído', '2026-11-12T10:00:00.000Z')])
  assert.deepEqual(await sync(iphone, server), { pulled: 1, pushed: 1, rejected: 0, held: [] })
  await sync(computer, server)
  assert.equal(computer.records.get('roadmap-stage:c').data.status, 'Concluído')
  assert.equal(computer.records.size, 2)
  assertConverged(server, [computer, iphone])
})

test('restauração de backup antigo fica retida: não substitui a nuvem nem o outro aparelho sem confirmação', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z'), stage('b', 'Treinando', '2026-11-17T10:00:00.000Z')])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  // iPhone restaura backup antigo de 'a'; e edita 'b' normalmente.
  iphone.records.set('roadmap-stage:a', stage('a', 'Não iniciado', '2026-11-01T10:00:00.000Z'))
  iphone.records.set('roadmap-stage:b', stage('b', 'Concluído', '2026-11-17T11:00:00.000Z'))
  for (let round = 0; round < 3; round += 1) {
    assert.deepEqual((await sync(iphone, server)).held, ['roadmap-stage:a'])
    await sync(computer, server)
  }
  assert.equal(server.rows.get('u1:roadmap-stage:a').record.data.status, 'Concluído') // nuvem intacta
  assert.equal(server.rows.get('u1:roadmap-stage:a').rev, 1)
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Concluído') // outro aparelho intacto
  assert.equal(iphone.records.get('roadmap-stage:a').data.status, 'Não iniciado') // restauração preservada localmente
  assert.equal(computer.records.get('roadmap-stage:b').data.status, 'Concluído') // edições normais seguem
})

test('restauração confirmada (enviar) propaga para a nuvem e para o outro aparelho', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  // A nuvem avançou depois do último contato do iPhone.
  computer.records.set('roadmap-stage:a', stage('a', 'Treinando', '2026-11-17T12:00:00.000Z'))
  await sync(computer, server)
  iphone.records.set('roadmap-stage:a', stage('a', 'Não iniciado', '2026-11-01T10:00:00.000Z'))
  assert.deepEqual((await sync(iphone, server)).held, ['roadmap-stage:a'])
  assert.equal(server.rows.get('u1:roadmap-stage:a').record.data.status, 'Treinando')
  const result = await sync(iphone, server, 'u1', { restoreDecision: 'propagate' })
  assert.deepEqual(result.held, [])
  await settle(server, [computer, iphone])
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Não iniciado')
  assertConverged(server, [computer, iphone])
})

test('restauração descartada (manter nuvem) volta à versão sincronizada nos dois aparelhos', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  iphone.records.set('roadmap-stage:a', stage('a', 'Não iniciado', '2026-11-01T10:00:00.000Z'))
  await sync(iphone, server)
  await sync(iphone, server, 'u1', { restoreDecision: 'discard' })
  assert.equal(iphone.records.get('roadmap-stage:a').data.status, 'Concluído')
  await settle(server, [computer, iphone])
  assertConverged(server, [computer, iphone])
  assert.equal(server.rows.get('u1:roadmap-stage:a').rev, 1)
})

test('aparelho novo com dados locais mais antigos não é tratado como restauração', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')])
  await sync(computer, server)
  const iphone = createDevice([stage('a', 'Não iniciado', '2026-11-01T10:00:00.000Z')])
  assert.deepEqual((await sync(iphone, server)).held, [])
  assert.equal(iphone.records.get('roadmap-stage:a').data.status, 'Concluído')
  assertConverged(server, [computer, iphone])
})

test('troca de conta: nada é enviado nem baixado sem confirmação; registros locais preservados', async () => {
  const server = createServer()
  await server.forUser('u2').push([{ record: stage('z', 'Concluído', '2026-11-17T09:00:00.000Z'), baseRev: 0 }])
  const device = createDevice([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')])
  await sync(device, server, 'u1')
  device.records.set('roadmap-stage:b', stage('b', 'Treinando', '2026-11-17T11:00:00.000Z')) // edição pendente de u1
  const before = snapshot(device)

  for (let round = 0; round < 3; round += 1) {
    const result = await sync(device, server, 'u2')
    assert.equal(result.blocked, 'accountMismatch')
    assert.equal(result.pushed + result.pulled, 0)
  }
  assert.equal(serverSnapshot(server, 'u2'), stableStringify([stage('z', 'Concluído', '2026-11-17T09:00:00.000Z')])) // u2 não recebeu nada
  assert.equal(snapshot(device), before) // aparelho não recebeu dados de u2 e nada foi apagado
  assert.equal(serverSnapshot(server, 'u1'), stableStringify([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')]))

  // Voltando para a conta original, a sincronização continua normalmente.
  assert.equal((await sync(device, server, 'u1')).pushed, 1)
})

test('troca de conta com confirmação explícita mescla e passa a bloquear a conta anterior', async () => {
  const server = createServer()
  await server.forUser('u2').push([{ record: stage('z', 'Concluído', '2026-11-17T09:00:00.000Z'), baseRev: 0 }])
  const device = createDevice([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')])
  await sync(device, server, 'u1')
  const result = await sync(device, server, 'u2', { allowAccountMerge: true })
  assert.equal(result.blocked, undefined)
  assert.equal(device.records.size, 2)
  assert.equal(serverSnapshot(server, 'u2'), snapshot(device))
  assert.equal((await sync(device, server, 'u1')).blocked, 'accountMismatch')
  assert.equal(serverSnapshot(server, 'u1'), stableStringify([stage('a', 'Concluído', '2026-11-17T10:00:00.000Z')]))
})

test('falha de rede no envio não marca nada como sincronizado; próxima tentativa reenvia', async () => {
  const server = createServer()
  const device = createDevice([stage('a', 'Concluído', '2026-11-10T10:00:00.000Z')])
  const remote = server.forUser('u1')
  await assert.rejects(runSync(device.store, { pull: remote.pull, push: async () => { throw new Error('Failed to fetch') } }, 'u1', validate), /Failed to fetch/)
  assert.equal(server.rows.size, 0)
  assert.equal((await sync(device, server)).pushed, 1)
  assert.equal(server.rows.size, 1)
})

test('resposta perdida após o servidor gravar: nova tentativa não duplica e confirma a versão', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Não iniciado', '2026-11-10T10:00:00.000Z')])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  computer.records.set('roadmap-stage:a', stage('a', 'Concluído', '2026-11-17T12:00:00.000Z'))
  computer.records.set('roadmap-stage:b', stage('b', 'Treinando', '2026-11-17T12:00:00.000Z'))
  const remote = server.forUser('u1')
  const lostResponse = { pull: remote.pull, push: async (items) => { await remote.push(items); throw new Error('conexão interrompida') } }
  await assert.rejects(runSync(computer.store, lostResponse, 'u1', validate))
  const revBefore = server.rows.get('u1:roadmap-stage:a').rev
  await settle(server, [computer, iphone])
  assert.equal(server.rows.get('u1:roadmap-stage:a').rev, revBefore) // retry idempotente
  assert.equal(server.rows.size, 2)
  assertConverged(server, [computer, iphone])
})

test('edição local feita durante o envio não é sobrescrita nem marcada como sincronizada', async () => {
  const server = createServer()
  const computer = createDevice([stage('a', 'Não iniciado', '2026-11-10T10:00:00.000Z')])
  const iphone = createDevice()
  await settle(server, [computer, iphone], 1)
  iphone.records.set('roadmap-stage:a', stage('a', 'Concluído', '2026-11-17T12:00:00.000Z'))
  await sync(iphone, server)
  computer.records.set('roadmap-stage:a', stage('a', 'Treinando', '2026-11-17T11:00:00.000Z'))
  const remote = server.forUser('u1')
  const editing = {
    pull: async () => [], // não vê a mudança do iPhone antes de enviar
    push: async (items) => {
      const results = await remote.push(items)
      computer.records.set('roadmap-stage:a', stage('a', 'Em andamento', '2026-11-17T12:30:00.000Z'))
      return results
    },
  }
  await runSync(computer.store, editing, 'u1', validate)
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Em andamento') // edição preservada
  await settle(server, [computer, iphone])
  assertConverged(server, [computer, iphone])
  assert.equal(iphone.records.get('roadmap-stage:a').data.status, 'Em andamento')
})

test('convergência após muitas sincronizações aleatórias com falhas', async () => {
  let seed = 42
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const statuses = ['Não iniciado', 'Em andamento', 'Treinando', 'Concluído']
  for (let scenario = 0; scenario < 20; scenario += 1) {
    const server = createServer()
    const devices = [createDevice(), createDevice(), createDevice()]
    for (let step = 0; step < 60; step += 1) {
      const device = devices[Math.floor(random() * devices.length)]
      const action = random()
      if (action < 0.5) {
        const id = ['a', 'b', 'c'][Math.floor(random() * 3)]
        // relógios divergentes e timestamps repetidos de propósito
        const time = Date.parse('2026-11-17T12:00:00.000Z') + Math.floor(random() * 5) * 60_000
        device.records.set(`roadmap-stage:${id}`, stage(id, statuses[Math.floor(random() * 4)], new Date(time).toISOString(), { note: String(step) }))
      } else if (action < 0.85) {
        await sync(device, server)
      } else {
        const remote = server.forUser('u1')
        const flaky = { pull: remote.pull, push: async (items) => { if (random() < 0.5) await remote.push(items); throw new Error('falha') } }
        await runSync(device.store, flaky, 'u1', validate).catch(() => {})
      }
    }
    for (let round = 0; round < 3; round += 1) {
      for (const device of devices) {
        const { held } = await sync(device, server)
        if (held.length > 0) await sync(device, server, 'u1', { restoreDecision: round % 2 === 0 ? 'propagate' : 'discard' })
      }
    }
    await settle(server, devices, 2)
    assertConverged(server, devices)
  }
})

test('registros remotos inválidos são ignorados; outra conta só recebe após confirmação', async () => {
  const server = createServer()
  const device = createDevice()
  const bad = { pull: async () => [{ record: { id: 1 }, rev: 1, serverUpdatedAt: '2026-11-17 12:00:00.123456+00' }], push: async () => [] }
  assert.equal((await runSync(device.store, bad, 'u1', validate)).rejected, 1)
  assert.equal(device.records.size, 0)
  device.records.set('roadmap-stage:a', stage('a', 'Concluído', '2026-11-10T10:00:00.000Z'))
  await sync(device, server, 'u1')
  assert.equal((await sync(device, server, 'u2')).blocked, 'accountMismatch')
  assert.equal((await sync(device, server, 'u2', { allowAccountMerge: true })).pushed, 1)
  assert.equal(server.rows.size, 2)
})
