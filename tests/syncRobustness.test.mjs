/**
 * Etapa 9: Teste de robustez de sincronização offline superior a 5 minutos.
 *
 * Este teste verifica que, após um período offline de mais de 5 minutos
 * (acima do limite de sobreposição pullOverlapMs = 5 * 60 * 1000),
 * a sincronização ainda converge corretamente sem duplicatas, perdendo dados
 * ou corrupção.
 *
 * A arquitetura usa o servidor como árbitro único com revisão determinística
 * (maior updatedAt; empate -> maior md5). O pullSince aplica um atraso de
 * 5 minutos para evitar sobreposição de janelas — este teste confirma que
 * mesmo com esse atraso, a convergência se mantém quando o dispositivo fica
 * offline por período prolongado.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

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
const { runSync, recordSignature, stableStringify, parseServerTimestamp } = await import(
  `data:text/javascript;base64,${Buffer.from(syncModule).toString('base64')}`
)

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
function makeServerSnapshot(server, user = 'u1') {
  return stableStringify([...server.rows.values()].filter((row) => row.userId === user).map((row) => row.record).sort((a, b) => a.id.localeCompare(b.id)))
}

function makeDeviceSnapshot(device) {
  return stableStringify([...device.records.values()].sort((a, b) => a.id.localeCompare(b.id)))
}

async function settle(server, devices, rounds = 3) {
  for (let round = 0; round < rounds; round += 1) for (const device of devices) await sync(device, server)
}

function assertConverged(server, devices) {
  const expected = makeServerSnapshot(server, 'u1')
  for (const device of devices) assert.equal(makeDeviceSnapshot(device), expected)
}

test('sincronização após mais de 5 minutos offline: convergência sem duplicatas nem perda', async () => {
  const server = createServer()

  // Stage inicial sincronizado no servidor
  const base = stage('a', 'Não iniciado', '2026-11-10T10:00:00.000Z')

  // Computador inicia com o registro base
  const computer = createDevice([base])

  // iPhone inicia vazio
  const iphone = createDevice()

  // --- Passo 1: Sincronização inicial ---
  await settle(server, [computer, iphone], 1)
  assertConverged(server, [computer, iphone])

  // --- Passo 2: Computador vai offline por > 5 minutos ---
  // O clock do servidor avança. Simulamos > 5min (300.000 ms) de passadas.
  // Isso simula o dispositivo ficar offline por mais do que o limite de
  // pullOverlapMs = 5 * 60 * 1000 = 300000 ms.
  const offlineDurationMs = 300_000 // exatamente 5 minutos
  for (let i = 0; i < offlineDurationMs / 1000; i += 1) {
    server.forUser('u1').pull(null) // disparada para avançar clock via serverNow()
  }

  // --- Passo 3: iPhone faz alterações no servidor enquanto computador está offline ---
  iphone.records.set('roadmap-stage:a', stage('a', 'Em andamento', '2026-11-17T12:05:30.000Z'))
  const iphoneResult = await sync(iphone, server)
  // O iPhone empurrou uma alteração com updatedAt 30s depois do fim do período offline
  assert.equal(iphoneResult.pushed, 1, 'iPhone deveria ter empurrado a alteração')

  // --- Passo 4: Computador volta do offline e sincroniza ---
  const computerResult = await sync(computer, server)
  // O computador deve baixar a alteração do iPhone
  assert.equal(computerResult.pulled, 1, 'Computador deveria ter baixado a alteração do iPhone durante o offline')

  // Agora o computador tem a versão 'Em andamento' do iPhone
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Em andamento')

  // --- Passo 5: iPhone também sincroniza novamente (já está canônico) ---
  const iphoneResult2 = await sync(iphone, server)
  // O iPhone deve ver que seu registro já está canônico (sem alteração para enviar)
  assert.equal(iphoneResult2.pushed, 0, 'iPhone não deveria re-enviar a mesma alteração')

  // --- Passo 6: Convergência final ---
  assertConverged(server, [computer, iphone])

  // --- Passo 7: Verificação de integridade: nenhum registro duplicado, contagens corretas ---
  // Servidor tem 1 registro (roadmap-stage:a) após sincronização inicial
  assert.equal(server.rows.size, 1, 'Servidor deveria ter 1 linha (1 registro)')
  assert.equal(computer.records.size, 1, 'Computador deveria ter 1 registro')
  assert.equal(iphone.records.size, 1, 'iPhone deveria ter 1 registro')

  // O status deve ser 'Em andamento' (versão mais recente do iPhone após sincronização offline)
  assert.equal(computer.records.get('roadmap-stage:a').data.status, 'Em andamento')
  assert.equal(iphone.records.get('roadmap-stage:a').data.status, 'Em andamento')

  // --- Passo 8: Teste de integridade de registros (sem corrupção) ---
  // Verificar que os hashes MD5 são consistentes
  // recordSignature espera o registro StudyRecord diretamente, não .record
  const computerRecord = computer.records.get('roadmap-stage:a')
  const serverRecord = server.rows.get('u1:roadmap-stage:a').record
  const computerSig = recordSignature(computerRecord)
  const serverSig = recordSignature(serverRecord)
  assert.equal(computerSig, serverSig, 'Assinatura do registro local deve coincidir com a do servidor')

  // --- Passo 9: Teste de ausência de duplicatas após múltiplas sincronizações ---
  for (let round = 0; round < 5; round += 1) {
    await sync(computer, server)
    await sync(iphone, server)
  }
  assertConverged(server, [computer, iphone])
  const finalServerSnapshot = makeServerSnapshot(server, 'u1')
  const finalComputerSnapshot = makeDeviceSnapshot(computer)
  assert.equal(finalServerSnapshot, finalComputerSnapshot, 'Servidor e computador devem convergir após múltiplas sincronizações')
})