import { config } from './config.js'

// Defensa en profundidad: tope absoluto de DJs por radio. Si Plan.maxDjs se
// configura a un valor absurdo, este cap evita generar un .liq patológico.
// 50 DJs simultáneos cubre el 99% de casos reales.
export const HARD_DJS_LIMIT = 50

// Paths derivados de env vars (con defaults) en lugar de hardcoded.
const LIQUIDSOAP_LOG_PATH = config.liquidsoap.logPath || '/var/log/liquidsoap'
const LIQUIDSOAP_LIBRARY_PATH = config.library.path || '/var/lib/radio'

export function generateLiquidsoapScript({
  clientId,
  clientName,
  icecastMount,
  sourcePassword,
  telnetPort,
  harborPassword,
  bitrate = 128,
  playlistM3uPath,
  mode = 'playlist',
  shuffle = false,
  repeat = true,
  jinglePlayEvery = 0,
  jinglePlayCount = 1,
  jinglesM3uPath = null,
  newsQueueEnabled = true,
  aiPresenterEvery = 0,
  aiIntrosM3uPath = null,
  agentToken = '',
  djs = [],              // [{ mount: '/dj1', password: '...', priority: 1 }]
}) {
  const safeMount = sanitizeForLiquidsoap(icecastMount)
  const safeName = sanitizeForLiquidsoap(clientName)
  const safePwd = sanitizeForLiquidsoap(sourcePassword)
  const safeClient = sanitizeForLiquidsoap(clientId)
  const safeHarborPwd = sanitizeForLiquidsoap(harborPassword || sourcePassword)
  const m3u = playlistM3uPath || `${LIQUIDSOAP_LIBRARY_PATH}/${safeClient}/playlist.m3u`

  const harborPort = telnetPort + 10000

  const hasJingles = jinglePlayEvery > 0 && jinglesM3uPath
  const hasAi = aiPresenterEvery > 0 && aiIntrosM3uPath && !shuffle
  const hasNews = Boolean(newsQueueEnabled)

  // La música y los jingles llevan una ganancia estática ReplayGain por
  // track. Las locuciones son TTS ya normalizado y no pasan por AGC.
  const level = (source) => `normalize_track_gain(
    ${source}
  )`

  const playlistMode = shuffle ? 'randomize' : 'normal'

  let sourceBlock
  if (mode !== 'playlist') {
    sourceBlock = 'blank()'
  } else {
    // Dos fuentes sobre el mismo m3u (con y sin loop) y un `switch` que elige
    // según `music_repeat`. El agente cambia ese ref por telnet al activar una
    // playlist, así el `repeat` se aplica sin reiniciar Liquidsoap (un reinicio
    // cortaría el tema en curso).
    const musicLoopSource = level(`playlist(
    id="${safeMount}-music",
    "${m3u}",
    mode="${playlistMode}",
    reload_mode="watch",
    loop=true
  )`)
    const musicOnceSource = level(`playlist(
    id="${safeMount}-music-once",
    "${m3u}",
    mode="${playlistMode}",
    reload_mode="watch",
    loop=false
  )`)
    const musicSource = `switch(
    track_sensitive=true,
    [
      ({music_repeat()}, ${musicLoopSource}),
      ({not music_repeat()}, ${musicOnceSource})
    ]
  )`
    // La fuente IA se intercala cada N temas de música. Los jingles van en
    // una capa exterior separada, así no alteran el contador del presentador.
    let baseSource = musicSource
    if (hasAi) {
      const aiSource = `playlist(
    id="${safeMount}-ai",
    "${aiIntrosM3uPath}",
    mode="normal",
    reload_mode="watch",
    loop=true
  )`
      baseSource = `rotate(
    weights=[${aiPresenterEvery}, 1],
    [
      ${musicSource},
      ${aiSource}
    ]
  )`
    }
    if (hasNews) {
      baseSource = `fallback(track_sensitive=true, [news_queue, ${baseSource}])`
    }
    if (hasJingles) {
      const jingleMode = shuffle ? 'random' : 'normal'
      const jingleSource = level(`playlist(
    id="${safeMount}-jingles",
    "${jinglesM3uPath}",
    mode="${jingleMode}",
    reload_mode="watch",
    loop=true
  )`)
      baseSource = `rotate(
    weights=[${jinglePlayEvery}, ${jinglePlayCount}],
    [
      ${baseSource},
      ${jingleSource}
    ]
  )`
    }
    sourceBlock = `mksafe(${baseSource})`
  }

  const agentHost = config.ice.host === 'localhost' ? 'localhost' : 'agent'
  const agentBase = `http://${agentHost}:4000`
  // El token de callback se inyecta como string literal en el .liq.
  // El archivo .liq solo es legible por el usuario liquidsoap/root.
  const safeCallbackToken = sanitizeForLiquidsoap(agentToken || '')

  // Los callbacks usan http.post nativo dentro de thread.run en vez de
  // system("curl ... &"). `system()`/process.run delega en Process_handler y
  // disparaba Sys_error("Bad file descriptor") dentro de la cola Duppy de
  // Liquidsoap 2.4.5, provocando PANIC y la muerte del proceso. http.post no
  // usa subproceso; thread.run evita bloquear el clock y on_error contiene
  // cualquier fallo de red (agente caído) sin tumbar Liquidsoap.
  function agentCallback(url) {
    return `thread.run(fun () -> ignore(http.post("${url}", headers=[("X-Harbor-Token", "${safeCallbackToken}")], timeout=3.0)), on_error=fun (_) -> ())`
  }

  function harborCallbackCmd(action, djMount, slotName) {
    const url = `${agentBase}/api/streams/${safeClient}/harbor/${action}?dj=${encodeURIComponent(djMount)}&slot=${encodeURIComponent(slotName)}`
    return agentCallback(url)
  }

  // Cuando la fuente en vivo queda en silencio, el agente la corta y el
  // fallback de Liquidsoap vuelve al AutoDJ. No se reproduce silencio.
  const silenceSeconds = Number(config.live.silenceFallbackSeconds) || 10
  const silenceThreshold = Number(config.live.silenceThresholdDb) || -50

  function silenceCallbackCmd(djMount, slotName) {
    const url = `${agentBase}/api/streams/${safeClient}/harbor/silence?dj=${encodeURIComponent(djMount)}&slot=${encodeURIComponent(slotName)}`
    return agentCallback(url)
  }

  function wrapWithSilenceDetector(sourceName, djMount, slotName) {
    return `${sourceName} = blank.detect(max_blank=${silenceSeconds}.0, threshold=${silenceThreshold}.0, ${sourceName})
${sourceName}.on_blank(synchronous=false, fun () -> ${silenceCallbackCmd(djMount, slotName)})`
  }

  // Notifica al agente cada vez que el AutoDJ arranca un track (on_track).
  // El agente guarda currentTrackStartedAt → elapsed en /now-playing y, si el
  // request trae `track_id` (entradas anotadas del m3u), actualiza el cursor de
  // reanudación de la playlist. Los jingles/locuciones/especiales no traen
  // `track_id`, pero igual resetean currentTrackStartedAt.
  function trackStartCmd() {
    const url = `${agentBase}/api/streams/${safeClient}/track-started`
    return `thread.run(fun () ->
  begin
    let trackId = list.assoc(default="", "track_id", m)
    let playlistId = list.assoc(default="", "playlist_id", m)
    ignore(http.post("${url}?track=#{trackId}&playlist=#{playlistId}", headers=[("X-Harbor-Token", "${safeCallbackToken}")], timeout=3.0))
  end
, on_error=fun (_) -> ())`
  }

  // DJs sorted by priority (1 = highest) within each role
  const ROLE_ORDER = { owner: 0, host: 1, guest: 2 }
  const activeDjs = [...djs]
    .filter(d => d.isActive !== false)
    .sort((a, b) => {
      const roleDiff = (ROLE_ORDER[a.role] ?? 2) - (ROLE_ORDER[b.role] ?? 2)
      if (roleDiff !== 0) return roleDiff
      return (a.priority ?? 1) - (b.priority ?? 1)
    })

  // Defensa contra Plan.maxDjs absurdo. Ver HARD_DJS_LIMIT arriba.
  if (activeDjs.length > HARD_DJS_LIMIT) {
    throw new Error(
      `DJs activos (${activeDjs.length}) exceden el tope absoluto (${HARD_DJS_LIMIT}). ` +
      `Revisar Plan.maxDjs del cliente ${safeClient}.`
    )
  }

  let harborInputs = ''
  let fallbackSources = []

  if (activeDjs.length === 0) {
    // Single DJ slot (legacy) using harborPassword
    harborInputs = `
live = input.harbor("/live",
  port=${harborPort},
  password="${safeHarborPwd}",
  on_connect=fun (_) -> ${harborCallbackCmd('connected', '/live', 'live')},
  on_disconnect=fun () -> ${harborCallbackCmd('disconnected', '/live', 'live')}
)
${wrapWithSilenceDetector('live', '/live', 'live')}`
    fallbackSources = ['live']
  } else {
    // Multiple DJ slots — generate one input.harbor per DJ, grouped by role
    const slotsByRole = {}
    for (const dj of activeDjs) {
      const role = dj.role || 'guest'
      if (!slotsByRole[role]) slotsByRole[role] = []
      slotsByRole[role].push(dj)
    }

    const slotDefinitions = []
    const slotsByGroup = {} // role -> [slotName, ...]
    const roleOrder = ['owner', 'host', 'guest']

    for (const role of roleOrder) {
      const roleDjs = slotsByRole[role]
      if (!roleDjs || roleDjs.length === 0) continue
      slotsByGroup[role] = []
      for (let i = 0; i < roleDjs.length; i++) {
        const dj = roleDjs[i]
        const globalIdx = slotDefinitions.length
        const djMount = sanitizeForLiquidsoap(dj.mount || `/dj${globalIdx + 1}`)
        const djPwd = sanitizeForLiquidsoap(dj.password || safeHarborPwd)
        const slotName = `dj${globalIdx}`
        slotsByGroup[role].push(slotName)
        slotDefinitions.push(`${slotName} = input.harbor("${djMount}",
  port=${harborPort},
  password="${djPwd}",
  on_connect=fun (_) -> ${harborCallbackCmd('connected', djMount, slotName)},
  on_disconnect=fun () -> ${harborCallbackCmd('disconnected', djMount, slotName)}
)
${wrapWithSilenceDetector(slotName, djMount, slotName)}`)
      }
    }

    const groupDefinitions = []
    for (const role of roleOrder) {
      const groupSlots = slotsByGroup[role]
      if (!groupSlots || groupSlots.length === 0) continue
      const groupName = `${role}_djs`
      fallbackSources.push(groupName)
      groupDefinitions.push(`${groupName} = fallback(track_sensitive=false, [${groupSlots.join(', ')}])`)
    }

    harborInputs = '\n' + slotDefinitions.join('\n\n') + '\n\n' + groupDefinitions.join('\n')
  }

  // fallback: role groups (owner > host > guest), then autodj
  fallbackSources.push('autodj')
  const fallbackList = fallbackSources.join(', ')
  const newsQueueDefinition = mode === 'playlist' && hasNews
    ? 'news_queue = request.queue(id="news-queue")\n'
    : ''
  // `music_repeat` controla cuál de las dos fuentes de música suena. Arranca
  // con el `repeat` de la playlist activa y el agente lo cambia por telnet.
  const repeatRefDefinition = mode === 'playlist'
    ? `music_repeat = ref(${repeat ? 'true' : 'false'})\n`
    : ''
  // Comando telnet para aplicar el repeat sin reiniciar el proceso.
  const repeatCommand = mode === 'playlist' ? `
# Permite activar/desactivar el repeat de la playlist activa sin reiniciar
# Liquidsoap (reiniciar cortaría el tema en curso). El agente lo invoca al
# cambiar de franja o al activar otra playlist.
server.register(
  namespace="${safeClient}-music",
  description="Activa (true) o desactiva (false) el repeat de la música",
  "repeat",
  fun (s) -> begin
    music_repeat := (s == "true")
    "OK"
  end
)` : ''

  return `# =====================================================
# Auto-generated for client ${safeClient} (mount: ${safeMount})
# =====================================================

settings.log.file.path.set("${LIQUIDSOAP_LOG_PATH}/${safeMount}.log")
settings.log.file.set(true)
settings.log.stdout.set(true)
settings.log.level.set(3)

# Excluir tags ID3 problematicos que pueden romper el stream title.
# Si un tag tiene encoding invalido (ej geob con URL larga), liquidsoap
# descarta el bloque entero de metadata, incluyendo title/artist, y
# Icecast nunca actualiza el stream title.
# NOTA: en Liquidsoap 2.4.5, settings.request.metadata_decoders.recode.exclude
# es una function getter, no un objeto Set. Hay que pasar un array completo
# con .set([...]) y no .add() individual.
settings.request.metadata_decoders.recode.exclude.set(["geob", "TXXX", "WXXX", "USLT"])

settings.server.telnet.set(true)
settings.server.telnet.port.set(${telnetPort})
# Liquidsoap 2.4.x: settings.server.telnet.bind_addr (singular, string).
# El plural bind_addrs NO existe en settings.server.telnet (solo en harbor).
settings.server.telnet.bind_addr.set("0.0.0.0")

settings.harbor.bind_addrs := ["0.0.0.0"]

# ReplayGain por track: normalize_track_gain lee replaygain_track_gain
# (por defecto busca liq_normalize_track_gain, que no escribimos).
settings.normalize_track_gain_metadata := "replaygain_track_gain"

${repeatRefDefinition}${newsQueueDefinition}transitions = request.queue(id="transitions")
announcements = request.queue(id="announcements")
autodj = fallback(track_sensitive=true, [transitions, announcements, ${sourceBlock}])
${harborInputs}

radio = limit(fallback(track_sensitive=false, [${fallbackList}]))
${mode === 'playlist' ? `
# Notificar al agente cada vez que el AutoDJ arranca un track, para
# derivar elapsed (tiempo transcurrido del tema) en /now-playing.
# Se aplica sobre autodj: cuando un DJ está en vivo, autodj no emite
# y no se resetea el timestamp.
autodj.on_track(fun (m) -> ${trackStartCmd()}, synchronous=false)` : ''}
${repeatCommand}
output.icecast(
  %mp3(bitrate=${bitrate}),
  host="${config.ice.host}",
  port=${config.ice.port},
  user="source",
  password="${safePwd}",
  mount="/${safeMount}",
  name="${safeName}",
  genre="Various",
  description="AutoDJ stream for ${safeName}",
  public=true,
  radio
)
`
}

function sanitizeForLiquidsoap(s) {
  if (typeof s !== 'string') return ''
  // Liquidsoap 2.x usa `#{...}` para interpolar: `$` es literal y un `\$`
  // queda con el backslash (rompía contraseñas/URLs que contienen `$`).
  // Solo escapamos backslash y comilla; neutralizamos `#{` para que un
  // nombre/password no pueda inyectar código en el script.
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/#\{/g, '#')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 100)
}
