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
process.env.RADIO_SILENCE_FALLBACK_SECONDS = '10'
process.env.RADIO_SILENCE_THRESHOLD_DB = '-50'

const { generateLiquidsoapScript } = await import('../lib/script-generator.js')

function baseArgs(overrides = {}) {
  return {
    clientId: 'client-1',
    clientName: 'Cliente',
    icecastMount: 'radio_test',
    sourcePassword: 'source',
    telnetPort: 12340,
    harborPassword: 'live',
    bitrate: 192,
    playlistM3uPath: '/tmp/playlist.m3u',
    ...overrides,
  }
}

test('incluye la cola de transiciones antes de announcements y la música', () => {
  const script = generateLiquidsoapScript(baseArgs())
  assert.match(script, /transitions = request\.queue\(id="transitions"\)/)
  assert.match(script, /autodj = fallback\(track_sensitive=true, \[transitions, announcements,/)
})

test('el script legacy envuelve el harbor con blank.detect y callback de silencio', () => {
  const script = generateLiquidsoapScript(baseArgs())
  assert.match(script, /live = blank\.detect\(max_blank=10\.0, threshold=-50\.0, live\)/)
  assert.match(script, /live\.on_blank\(synchronous=false, fun \(\) ->/)
  assert.match(script, /\/harbor\/silence\?dj=%2Flive&slot=live/)
  assert.match(script, /fallback\(track_sensitive=false, \[live, autodj\]\)/)
})

test('el script multi-DJ envuelve cada slot', () => {
  const script = generateLiquidsoapScript(baseArgs({
    djs: [
      { mount: '/dj1', password: 'p1', priority: 1, role: 'owner', isActive: true },
      { mount: '/dj2', password: 'p2', priority: 1, role: 'guest', isActive: true },
    ],
  }))
  assert.match(script, /dj0 = blank\.detect\(max_blank=10\.0, threshold=-50\.0, dj0\)/)
  assert.match(script, /dj1 = blank\.detect\(max_blank=10\.0, threshold=-50\.0, dj1\)/)
  assert.match(script, /\/harbor\/silence\?dj=%2Fdj1&slot=dj0/)
  assert.match(script, /\/harbor\/silence\?dj=%2Fdj2&slot=dj1/)
  assert.match(script, /fallback\(track_sensitive=false, \[owner_djs, guest_djs, autodj\]\)/)
})

test('aplica ganancia estática ReplayGain a música y jingles', () => {
  const script = generateLiquidsoapScript(baseArgs({
    aiPresenterEvery: 3,
    aiIntrosM3uPath: '/tmp/ai-intros.m3u',
    jinglePlayEvery: 5,
    jinglePlayCount: 1,
    jinglesM3uPath: '/tmp/jingles.m3u',
  }))
  const normalizers = script.match(/normalize_track_gain\(/g) || []
  assert.equal(normalizers.length, 3, `esperaba 3 normalize_track_gain (música loop, música sin loop y jingles), hay ${normalizers.length}`)
  assert.doesNotMatch(script, /lufs=true/)
  assert.match(script, /announcements = request\.queue\(id="announcements"\)/)
  assert.match(script, /radio = limit\(fallback\(/)
  assert.match(script, /settings\.normalize_track_gain_metadata := "replaygain_track_gain"/)
})

test('aplica el repeat en caliente sin reiniciar Liquidsoap', () => {
  const withRepeat = generateLiquidsoapScript(baseArgs({ repeat: true }))
  const withoutRepeat = generateLiquidsoapScript(baseArgs({ repeat: false }))

  assert.match(withRepeat, /music_repeat = ref\(true\)/)
  assert.match(withoutRepeat, /music_repeat = ref\(false\)/)

  // Dos fuentes sobre el mismo m3u: una en loop y otra de una sola pasada.
  assert.match(withRepeat, /id="radio_test-music"[\s\S]*?loop=true/)
  assert.match(withRepeat, /id="radio_test-music-once"[\s\S]*?loop=false/)
  assert.match(withRepeat, /switch\(\s*track_sensitive=true,[\s\S]*?\(\{music_repeat\(\)\}[\s\S]*?\(\{not music_repeat\(\)\}/)

  // El agente alterna las fuentes por telnet en vez de reiniciar el proceso.
  assert.match(withRepeat, /server\.register\(\s*namespace="client-1-music"/)
  assert.match(withRepeat, /"repeat",\s*fun \(s\) -> begin\s*music_repeat := \(s == "true"\)/)
})

test('reporta track_id y playlist_id en on_track para reanudar playlists', () => {
  const script = generateLiquidsoapScript(baseArgs())
  assert.match(script, /autodj\.on_track\(fun \(m\) ->/)
  assert.match(script, /begin[\s\S]*list\.assoc\(default="", "track_id", m\)[\s\S]*end/)
  assert.ok(script.includes('list.assoc(default="", "track_id", m)'))
  assert.ok(script.includes('list.assoc(default="", "playlist_id", m)'))
  assert.ok(script.includes('track-started?track=#{trackId}&playlist=#{playlistId}'))
})

test('no escapa $ en contraseñas (Liquidsoap lo trata como literal)', () => {
  const script = generateLiquidsoapScript(baseArgs({
    harborPassword: '$Sarakata1976',
    sourcePassword: '$fuente2026',
  }))
  assert.ok(script.includes('password="$Sarakata1976"'))
  assert.ok(script.includes('password="$fuente2026"'))
  assert.ok(!script.includes('\\$Sarakata1976'))
  assert.ok(!script.includes('\\$fuente2026'))
})

test('escapa backslash y comilla en contraseñas', () => {
  const script = generateLiquidsoapScript(baseArgs({
    harborPassword: 'a\\b"c',
  }))
  assert.ok(script.includes('password="a\\\\b\\"c"'))
})

test('neutraliza #{ en nombres para no interpolar en Liquidsoap', () => {
  const script = generateLiquidsoapScript(baseArgs({ clientName: 'Radio #{x}' }))
  assert.ok(script.includes('name="Radio #x}"'))
  assert.ok(!script.includes('#{x}'))
})
