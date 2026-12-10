import test from 'node:test'
import assert from 'node:assert/strict'

process.env.STREAMING_AGENT_TOKEN = 'test-agent-token'
process.env.HARBOR_CALLBACK_SECRET = 'test-harbor-secret'
process.env.DB_USER = 'test'
process.env.DB_PASSWORD = 'test'
process.env.DB_DATABASE = 'test'
process.env.ICE_ADMIN_USER = 'admin'
process.env.ICE_ADMIN_PASSWORD = 'test'
process.env.ICE_SOURCE_PASSWORD = 'test'
process.env.ICE_RELAY_PASSWORD = 'test'
process.env.ICE_HOSTNAME = 'localhost'
process.env.HARBOR_PUBLIC_HOSTNAME = 'localhost'
process.env.LIVE_SESSION_SECRET = 'test-live-secret'

const { reloadMusicSources } = await import('../lib/liquidsoap-telnet.js')

test('recarga las dos fuentes de música del cliente (loop y una pasada)', async () => {
  const calls = []
  const telnet = async (port, command) => {
    calls.push([port, command])
    return 'OK'
  }

  const result = await reloadMusicSources(1234, 'client-1', { telnet })

  assert.deepEqual(calls, [
    [1234, 'client-1-music.reload'],
    [1234, 'client-1-music-once.reload'],
  ])
  assert.deepEqual(result, [
    { source: 'client-1-music', applied: true, error: null },
    { source: 'client-1-music-once', applied: true, error: null },
  ])
})

test('marca como no aplicada la fuente que Liquidsoap no conoce', async () => {
  const telnet = async (_port, command) => {
    if (command.includes('music-once')) return 'ERROR: unknown command'
    return 'OK'
  }

  const result = await reloadMusicSources(1234, 'client-1', { telnet })

  assert.equal(result[0].applied, true)
  assert.equal(result[1].applied, false)
  assert.match(result[1].error, /unknown command/)
})

test('no falla completo si una fuente rechaza la conexión', async () => {
  const telnet = async (_port, command) => {
    if (command.includes('music-once')) throw new Error('ECONNREFUSED')
    return 'OK'
  }

  const result = await reloadMusicSources(1234, 'client-1', { telnet })

  assert.equal(result[0].applied, true)
  assert.equal(result[1].applied, false)
  assert.match(result[1].error, /ECONNREFUSED/)
})
