import test from 'node:test'
import assert from 'node:assert/strict'

// Config del agente: valores mínimos para poder importar los módulos.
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

const { bridgeExitDecision } = await import('../lib/live-bridge.js')

test('un rechazo de credenciales no se reintenta', () => {
  assert.equal(bridgeExitDecision({ stderr: 'HTTP error 401 Unauthorized', attempts: 0 }), 'auth')
  assert.equal(bridgeExitDecision({ stderr: 'HTTP 403 Forbidden', attempts: 2 }), 'auth')
})

test('un error transitorio se reintenta hasta el máximo', () => {
  assert.equal(bridgeExitDecision({ stderr: 'Connection reset by peer', attempts: 0 }), 'retry')
  assert.equal(bridgeExitDecision({ stderr: 'Connection reset by peer', attempts: 2 }), 'retry')
  assert.equal(bridgeExitDecision({ stderr: 'Connection reset by peer', attempts: 3 }), 'fail')
})
