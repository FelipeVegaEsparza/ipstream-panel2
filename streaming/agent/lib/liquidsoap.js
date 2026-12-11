import { exec } from 'child_process'
import { promisify } from 'util'
import { writeFile, rename, unlink, access, mkdir, readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { config } from './config.js'
import { logger } from './logger.js'
import { generateLiquidsoapScript } from './script-generator.js'
import { pool } from './db.js'
import { decrypt, isEncrypted } from './encryption.js'
import { listAiIntroFiles, clientAiIntrosDir, specialAudioExists, specialAudioPath } from './files.js'
import { aiLayersEnabled, buildAiLayerLines } from './m3u-layers.js'
import { buildSpecialBlock, insertionPositions, isSpecialInWindow, todayInTimezone } from './special-schedule.js'
import { rotateAfterTrack, annotatedTrackUri } from './playlist-order.js'
import { telnetCommand, isAnyHarborSourceConnected, reloadMusicSource, reloadMusicSources, skipMusicSource } from './liquidsoap-telnet.js'

const execp = promisify(exec)

const LIQUIDSOAP_CONTAINER = config.liquidsoap.host
const LIQUIDSOAP_BIN = config.liquidsoap.bin
const SCRIPTS_DIR = config.liquidsoap.scriptsPath
const LIQUIDSOAP_MP3_DIR = config.library.path
const LIQUIDSOAP_LOG_PATH = config.liquidsoap.logPath

const CHECK_SCRIPT_PATH = join(SCRIPTS_DIR, '_check_proc.sh')
const PROCESS_CACHE_TTL_MS = 5000
const _processCache = new Map() // mount -> { ts, result }

/**
 * Escribe un archivo de forma atómica (temp + rename).
 *
 * `playlist.m3u` se reescribe en cada cambio de playlist/franja. Si se
 * escribe en sitio, Liquidsoap puede leerlo a medio escribir (truncado) y
 * quedarse con una lista vieja/incompleta; eso hacía que, al terminar una
 * franja, sonara una canción de la playlist anterior. Con rename, Liquidsoap
 * siempre ve un archivo completo.
 *
 * Solo se usa para `playlist.m3u`: el agente lo recarga explícitamente por
 * telnet. `ai-intros.m3u` y `jingles.m3u` dependen del watcher, así que se
 * siguen escribiendo en sitio.
 */
async function writeFileAtomic(path, content, options) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, content, options)
    await rename(tmp, path)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}

// Mutex por cliente para evitar que dos llamadas concurrentes a startStream
// (o start+restart) terminen spawnando dos procesos liquidsoap para el mismo
// mount. El primer caller ejecuta; los siguientes esperan el resultado.
const _startLocks = new Map() // clientId → Promise

export function getHarborPort(telnetPort) {
  return telnetPort + 10000
}

async function loadRadioStream(clientId) {
  const [rows] = await pool.query(
    `SELECT rs.*, c.name AS clientName
     FROM radio_streams rs
     JOIN clients c ON c.id = rs.clientId
     WHERE rs.clientId = ?`,
    [clientId]
  )
  if (rows.length === 0) throw new Error(`RadioStream no encontrado para clientId=${clientId}`)
  return rows[0]
}

async function writeScript(mount, content) {
  const path = join(SCRIPTS_DIR, `${mount}.liq`)
  // Permisos 0o644 (rw-r--r--): el contenedor liquidsoap corre como uid 100
  // (savonet) y necesita poder leer el script. Antes era 0o600 (rw solo para
  // owner streamagent uid 1001) y producia "Permission denied" al iniciar.
  await writeFile(path, content, { mode: 0o644 })
  logger.info({ path, bytes: content.length }, 'Script .liq escrito')
  return path
}

export async function isProcessRunning(mount, { bypassCache = false } = {}) {
  const now = Date.now()
  const cached = _processCache.get(mount)
  if (!bypassCache && cached && (now - cached.ts) < PROCESS_CACHE_TTL_MS) {
    return cached.result
  }

  try {
    await ensureCheckScript()
    // Usamos `sh` (POSIX) en vez de `bash`. La imagen savonet/liquidsoap:v2.4.5
    // solo instala curl+ca-certificates+tini, no bash, y `docker exec ... bash`
    // fallaba con exit code 127 silenciosamente. El script es POSIX-compatible.
    const { stdout } = await execp(
      `docker exec ${LIQUIDSOAP_CONTAINER} sh /etc/liquidsoap/scripts/_check_proc.sh '${mount}'`,
      { timeout: 10000, maxBuffer: 64 * 1024 }
    )
    const pid = parseInt(stdout.trim(), 10)
    const result = isNaN(pid) ? { running: false, pid: null } : { running: true, pid }
    _processCache.set(mount, { ts: now, result })
    return result
  } catch (err) {
    logger.warn({ err: err.message, mount }, 'isProcessRunning check failed')
    return { running: false, pid: null }
  }
}

let _checkScriptWritten = false
async function ensureCheckScript() {
  if (_checkScriptWritten) return
  const script = [
    '#!/bin/bash',
    'MOUNT="$1"',
    'for p in /proc/[0-9]*; do',
    '  if [ -r "$p/cmdline" ] 2>/dev/null; then',
    "    if tr '\\0' ' ' < \"$p/cmdline\" 2>/dev/null | grep -q \"liquidsoap /etc/liquidsoap/scripts/${MOUNT}.liq\"; then",
    '      basename "$p"',
    '      exit 0',
    '    fi',
    '  fi',
    'done',
    'exit 0',
    '',
  ].join('\n')
  await writeFile(CHECK_SCRIPT_PATH, script, { mode: 0o755 })
  _checkScriptWritten = true
  logger.info({ path: CHECK_SCRIPT_PATH }, 'Check script escrito')
}

export async function getRadioDjs(clientId) {
  const [rows] = await pool.query(
    `SELECT id, clientId, name, mount, priority, passwordEnc, role, isActive
     FROM radio_djs WHERE clientId = ? ORDER BY priority ASC`,
    [clientId]
  )
  const djs = []
  for (const row of rows) {
    let password = row.passwordEnc
    if (row.passwordEnc && isEncrypted(row.passwordEnc)) {
      try {
        password = decrypt(row.passwordEnc)
      } catch (err) {
        logger.warn({ clientId, dj: row.name, err: err.message }, 'Error descifrando password de DJ')
        password = null
      }
    }
    djs.push({
      id: row.id,
      name: row.name,
      mount: row.mount,
      priority: row.priority,
      password,
      passwordEnc: row.passwordEnc,
      role: row.role,
      isActive: !!row.isActive,
    })
  }
  return djs
}

export async function regenerateScript(clientId) {
  const rs = await loadRadioStream(clientId)
  const playlist = await getActivePlaylist(clientId)

  // Regenerar M3U primero para asegurar orden actualizado en DB
  await regenerateM3u(clientId)

  const m3uPath = playlist
    ? `/var/lib/radio/${clientId}/playlist.m3u`
    : null

  const jinglesM3uPath = `/var/lib/radio/${clientId}/jingles.m3u`
  const [jingleRows] = await pool.query(
    `SELECT COUNT(*) AS cnt FROM jingles WHERE clientId = ?`,
    [clientId]
  )
  const hasJingles = jingleRows[0]?.cnt > 0 && rs.jinglePlayEvery > 0

  let sourcePassword = config.ice.sourcePassword
  let harborPassword = config.ice.sourcePassword

  if (rs.sourcePasswordEnc && isEncrypted(rs.sourcePasswordEnc)) {
    try {
      sourcePassword = decrypt(rs.sourcePasswordEnc)
    } catch (err) {
      logger.warn({ clientId, err: err.message }, 'Error al descifrar sourcePasswordEnc, usando password compartido para source')
    }
  } else {
    logger.warn({ clientId }, 'Sin sourcePasswordEnc en DB, usando password compartido para source')
  }

  if (rs.livePasswordEnc && isEncrypted(rs.livePasswordEnc)) {
    try {
      harborPassword = decrypt(rs.livePasswordEnc)
    } catch (err) {
      logger.warn({ clientId, err: err.message }, 'Error al descifrar livePasswordEnc, usando password compartido para harbor')
    }
  } else {
    logger.warn({ clientId }, 'Sin livePasswordEnc en DB, usando password compartido para harbor')
  }

  // Load DJ slots from DB
  const djs = await getRadioDjs(clientId)

  const content = generateLiquidsoapScript({
    clientId,
    clientName: rs.clientName,
    icecastMount: rs.icecastMount,
    sourcePassword,
    telnetPort: rs.liquidsoapTelnetPort,
    harborPassword,
    bitrate: rs.bitrate,
    playlistM3uPath: m3uPath,
    mode: playlist ? 'playlist' : 'single',
    // El modo aleatorio en vivo se retiró: el orden real vive en
    // playlist_entries y se modifica con "Barajar orden".
    shuffle: false,
    repeat: playlist?.repeat ?? true,
    jinglePlayEvery: hasJingles ? rs.jinglePlayEvery : 0,
    jinglePlayCount: hasJingles ? rs.jinglePlayCount : 0,
    jinglesM3uPath: hasJingles ? jinglesM3uPath : null,
    agentToken: config.harborCallbackSecret,
    djs: djs.map(d => ({
      mount: d.mount,
      password: d.password,
      priority: d.priority,
      name: d.name,
      isActive: d.isActive,
    })),
  })

  const path = join(SCRIPTS_DIR, `${rs.icecastMount}.liq`)
  let current = null
  try {
    current = await readFile(path, 'utf8')
  } catch {
    // Primer arranque o script borrado: se escribe igual.
  }
  const changed = current !== content
  if (changed) {
    await writeScript(rs.icecastMount, content)
  } else {
    logger.debug({ path }, 'Script .liq sin cambios')
  }
  return { path, hasPlaylist: !!playlist, changed, mount: rs.icecastMount }
}

/**
 * Regenera el script y, si cambió, lo aplica reiniciando el stream.
 * Se usa al cambiar la playlist activa (parrilla horaria o activación manual)
 * para que `repeat`, los jingles y el modo de reproducción no queden con la
 * configuración de la playlist anterior. Si hay un DJ en vivo, no se reinicia
 * para no cortar la transmisión; el cambio se aplicará en el próximo reinicio.
 */
export async function applyScriptIfNeeded(clientId) {
  const result = await regenerateScript(clientId)
  if (!result.changed) {
    return { ...result, restarted: false }
  }

  const process = await isProcessRunning(result.mount, { bypassCache: true })
  if (!process.running) {
    return { ...result, restarted: false }
  }

  const [rows] = await pool.query(
    'SELECT liquidsoapTelnetPort FROM radio_streams WHERE clientId = ? LIMIT 1',
    [clientId]
  )
  const port = Number(rows[0]?.liquidsoapTelnetPort) || 0
  if (port) {
    const live = await isAnyHarborSourceConnected(port)
    if (live) {
      logger.warn(
        { clientId },
        'Script actualizado, pero hay un DJ en vivo; se aplicará al reiniciar el stream'
      )
      return { ...result, restarted: false, reason: 'dj_live' }
    }
  }

  await restartStream(clientId)
  logger.info({ clientId }, 'Script actualizado y stream reiniciado')
  return { ...result, restarted: true }
}

/**
 * Marca la playlist activa para que la próxima generación del m3u arranque
 * después del último tema reproducido. Se usa al activar una playlist (fin de
 * franja, programación, activación manual) y al arrancar el stream en frío, así
 * un reinicio también retoma en vez de volver al primer tema.
 */
export async function markResumePending(clientId) {
  await pool.query(
    `UPDATE playlists
        SET resumePending = 1
      WHERE clientId = ? AND isActive = 1
        AND alwaysStartFromTop = 0 AND lastPlayedTrackId IS NOT NULL`,
    [clientId]
  )
}

export async function startStream(clientId) {
  // Si ya hay un start en curso para este cliente, esperamos su resultado
  // y devolvemos lo mismo (o re-lanzamos su error).
  const prev = _startLocks.get(clientId)
  if (prev) {
    logger.info({ clientId }, 'startStream: ya hay un start en curso, esperando')
    return prev
  }

  // Timeout de seguridad: si algún docker exec se cuelga indefinidamente,
  // liberamos el lock para no bloquear futuros intentos de forma permanente.
  const START_TIMEOUT_MS = 120_000

  const runStart = async () => {
    const rs = await loadRadioStream(clientId)

    const status = await isProcessRunning(rs.icecastMount, { bypassCache: true })
    if (status.running) {
      throw new Error(`Stream ya está corriendo (PID ${status.pid}). Usa /restart para reiniciar.`)
    }

    // Arranque en frío: retomar la playlist activa por donde quedó (si tiene
    // cursor y no está configurada para empezar siempre desde el tema 1).
    await markResumePending(clientId)

    const { path, hasPlaylist } = await regenerateScript(clientId)
    if (!hasPlaylist) {
      logger.warn({ clientId }, 'Iniciando stream sin playlist activa')
    }

    // Escribir directo a un archivo de log dentro del contenedor.
// Antes redirigiamos a /proc/1/fd/1 (stdout de tini) pero liquidsoap
// corre como uid 1001 y tini como root -> Permission denied.
// El directorio /var/log/liquidsoap es world-writable (chmod 777
// desde deploy.sh) asi que liquidsoap puede escribir.
    const logFile = `${LIQUIDSOAP_LOG_PATH}/${rs.icecastMount}.log`
    // Asegurar que el log exista y sea escribible por liquidsoap (uid 100),
    // incluso si quedó con otro dueño/permisos (p.ej. 1001/644) de un
    // arranque anterior. Sin esto, el redirect del arranque fallaría y
    // liquidsoap moriría al instante.
    await execp(
      `docker exec -u root ${LIQUIDSOAP_CONTAINER} sh -c "touch '${logFile}' && chmod 666 '${logFile}'"`,
      { timeout: 8000 }
    ).catch(() => {})
    // nohup + & (background) + redireccion a archivo. Funciona
    // porque el archivo de log no tiene problemas de permisos.
    // umask 000: el redirect crea el log como 666 (world-writable) para que
    // liquidsoap (uid 100) pueda escribirlo SIEMPRE, aunque el archivo haya
    // quedado con otro dueño (p.ej. 1001) de un arranque anterior.
    const cmd = `docker exec -d ${LIQUIDSOAP_CONTAINER} sh -c 'umask 000; nohup ${LIQUIDSOAP_BIN} ${path} > ${logFile} 2>&1 &'`
    await execp(cmd, { timeout: 10000 })

    await new Promise((r) => setTimeout(r, 1500))
    // bypassCache: la linea 222 (isProcessRunning al inicio) cacheó running:false
    // y está dentro del TTL de 5s. Sin bypass leeríamos ese resultado stale y
    // reportaríamos "proceso no encontrado" aunque liquidsoap ya arrancó.
    const newStatus = await isProcessRunning(rs.icecastMount, { bypassCache: true })
    if (!newStatus.running) {
      throw new Error(`Liquidsoap arrancó pero no se encontró el proceso. Revisa /var/log/liquidsoap/${rs.icecastMount}.log`)
    }

    await pool.query(
      `UPDATE radio_streams
       SET liquidsoapRunning = 1,
           liquidsoapPid = ?,
           liquidsoapStartedAt = NOW(),
           status = 'autodj',
           autoRestart = 1,
           lastError = NULL,
           updatedAt = NOW()
       WHERE clientId = ?`,
      [newStatus.pid, clientId]
    )

    logger.info({ clientId, mount: rs.icecastMount, pid: newStatus.pid, hasPlaylist, harborPort: getHarborPort(rs.liquidsoapTelnetPort) }, 'Stream iniciado con harbor')
    return { pid: newStatus.pid, scriptPath: path, hasPlaylist }
  }

  const promise = runStart()
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`startStream timeout (${START_TIMEOUT_MS}ms) para clientId=${clientId}`)), START_TIMEOUT_MS)
  })

  const guarded = Promise.race([promise, timeoutPromise])

  _startLocks.set(clientId, guarded)
  try {
    return await guarded
  } finally {
    _startLocks.delete(clientId)
  }
}

export async function stopStream(clientId) {
  const rs = await loadRadioStream(clientId)
  const status = await isProcessRunning(rs.icecastMount, { bypassCache: true })

  if (!status.running) {
    logger.info({ clientId, mount: rs.icecastMount }, 'Stream ya estaba detenido')
    await pool.query(
      `UPDATE radio_streams SET liquidsoapRunning = 0, liquidsoapPid = NULL, status = 'off', autoRestart = 0, updatedAt = NOW() WHERE clientId = ?`,
      [clientId]
    )
    return { wasRunning: false }
  }

  await execp(
    // Mismo motivo: usar `sh` (POSIX) en lugar de `bash` (no instalado en el container).
    `docker exec ${LIQUIDSOAP_CONTAINER} sh -c "kill -TERM ${status.pid} 2>/dev/null; sleep 1; kill -KILL ${status.pid} 2>/dev/null || true"`,
    { timeout: 8000 }
  )

  await pool.query(
    `UPDATE radio_streams SET liquidsoapRunning = 0, liquidsoapPid = NULL, status = 'off', autoRestart = 0, updatedAt = NOW() WHERE clientId = ?`,
    [clientId]
  )

  logger.info({ clientId, mount: rs.icecastMount, pid: status.pid }, 'Stream detenido')
  return { wasRunning: true, killedPid: status.pid }
}

export async function restartStream(clientId) {
  await stopStream(clientId).catch(() => {})
  await new Promise((r) => setTimeout(r, 500))
  return startStream(clientId)
}

async function getActivePlaylist(clientId) {
  const [rows] = await pool.query(
    "SELECT id, name, shuffle, `repeat` FROM playlists WHERE clientId = ? AND isActive = 1 LIMIT 1",
    [clientId]
  )
  return rows[0] || null
}

export async function regenerateM3u(clientId, { prepareSwitchTo = null } = {}) {
  // Antes de reescribir el m3u, descartar el request prefetched de la fuente
  // que se va a activar. Si no, al cambiar `repeat` puede sonar la primera
  // canción de la playlist anterior (o la primera de la franja que termina).
  if (prepareSwitchTo !== null) {
    await preparePlaylistSwitch(clientId, prepareSwitchTo).catch((err) => {
      logger.warn({ err, clientId }, 'No se pudo preparar la fuente para el cambio de playlist')
    })
  }

  const [activeRows] = await pool.query(
    `SELECT id, lastPlayedTrackId, resumePending, alwaysStartFromTop
       FROM playlists WHERE clientId = ? AND isActive = 1 LIMIT 1`,
    [clientId]
  )

  const m3uPath = join(LIQUIDSOAP_MP3_DIR, clientId, 'playlist.m3u')
  const mp3Dir = join(LIQUIDSOAP_MP3_DIR, clientId, 'mp3')

  // Asegurar que el dir padre existe. Sin esto, clientes nuevos (que nunca
  // subieron tracks) rompen con ENOENT al primer start.
  await mkdir(dirname(m3uPath), { recursive: true })

  if (activeRows.length === 0) {
    await writeFileAtomic(m3uPath, '', { mode: 0o644 })
    logger.info({ clientId, m3uPath }, 'm3u vaciado (no hay playlist activa)')
    await reloadPlaylistSources(clientId).catch(() => undefined)
    return { active: false, trackCount: 0 }
  }

  const playlistId = activeRows[0].id
  const lastPlayedTrackId = activeRows[0].lastPlayedTrackId || null
  const resumePending = Boolean(activeRows[0].resumePending)
  const alwaysStartFromTop = Boolean(activeRows[0].alwaysStartFromTop)
  const [entries] = await pool.query(
    `SELECT t.id AS trackId, t.fileName, t.title, t.artist, t.duration FROM playlist_entries pe
     JOIN tracks t ON t.id = pe.trackId
     WHERE pe.playlistId = ?
     ORDER BY pe.\`order\` ASC`,
    [playlistId]
  )

  // Reanudar por donde quedó: si la playlist quedó marcada para retomar,
  // rotamos el orden para que el primer tema sea el siguiente al último
  // reproducido. Si no se puede (sin cursor o tema eliminado), se limpia la
  // marca y se arranca desde el principio.
  const rotatedEntries =
    resumePending && !alwaysStartFromTop
      ? rotateAfterTrack(entries, lastPlayedTrackId)
      : null
  if (resumePending && !rotatedEntries) {
    await pool.query('UPDATE playlists SET resumePending = 0 WHERE id = ?', [playlistId])
  }
  const orderedEntries = rotatedEntries || entries
  const [rsRows] = await pool.query(
    `SELECT rs.aiPresenterEnabled, rs.aiPresenterEvery,
            rs.capsuleAutoDjEnabled, rs.capsulePlayEvery, rs.capsulePlayCount,
            c.timezone
       FROM radio_streams rs
       JOIN clients c ON c.id = rs.clientId
       WHERE rs.clientId = ? LIMIT 1`,
    [clientId]
  )
  const rs = rsRows[0] || {}
  const playlistInfo = await getActivePlaylist(clientId)
  const layers = aiLayersEnabled(rs, Boolean(playlistInfo?.shuffle))
  // Set de locuciones de ESTA playlist. Si aún no tiene set propio, se usa el
  // set plano anterior (compatibilidad) para no perder las intros existentes.
  let aiIntroDir = clientAiIntrosDir(clientId, playlistId)
  let aiFiles = []
  if (layers.intros) {
    aiFiles = await listAiIntroFiles(clientId, { playlistId })
    if (aiFiles.length === 0) {
      aiFiles = await listAiIntroFiles(clientId)
      aiIntroDir = clientAiIntrosDir(clientId)
    }
  }
  // El nombre incluye el id del track destino (ia-0001-<id>.mp3). Así la
  // intro sigue al tema correcto aunque la playlist se reordene.
  const aiByTrack = new Map()
  for (const file of aiFiles) {
    const match = /^ia-\d+-([A-Za-z0-9_-]+)\.mp3$/i.exec(file)
    if (match && !aiByTrack.has(match[1])) aiByTrack.set(match[1], file)
  }

  // Especiales: bloques [intro][temas][cierre] insertados cada X temas normales.
  const specialBlocks = new Map() // posición (1-based) → líneas
  const specialsApplied = []
  const specialsSkipped = []
  const today = todayInTimezone(rs.timezone)
  const [specialRows] = await pool.query(
    `SELECT id, name, everyTracks, startDate, endDate
       FROM radio_specials WHERE clientId = ? AND active = 1`,
    [clientId]
  )
  for (const special of specialRows) {
    if (!isSpecialInWindow(special, today)) continue
    if (!specialAudioExists(clientId, special.id, 'intro') ||
        !specialAudioExists(clientId, special.id, 'closing')) {
      specialsSkipped.push({ id: special.id, name: special.name, reason: 'audio_missing' })
      continue
    }
    const positions = insertionPositions(special.everyTracks, entries.length)
    if (positions.length === 0) {
      specialsSkipped.push({ id: special.id, name: special.name, reason: 'playlist_too_short' })
      continue
    }
    const [specialTracks] = await pool.query(
      `SELECT t.id, t.fileName, t.title, t.artist, t.duration
         FROM radio_special_tracks rst
         JOIN tracks t ON t.id = rst.trackId
        WHERE rst.specialId = ?
        ORDER BY rst.order ASC`,
      [special.id]
    )
    const availableTracks = specialTracks.filter((track) => existsSync(join(mp3Dir, track.fileName)))
    if (availableTracks.length === 0) {
      specialsSkipped.push({ id: special.id, name: special.name, reason: 'tracks_missing' })
      continue
    }
    if (positions.some((position) => specialBlocks.has(position))) {
      specialsSkipped.push({ id: special.id, name: special.name, reason: 'collision' })
      continue
    }

    const blockLines = buildSpecialBlock({
      name: special.name,
      introPath: specialAudioPath(clientId, special.id, 'intro'),
      closingPath: specialAudioPath(clientId, special.id, 'closing'),
      tracks: availableTracks,
      mp3Dir,
    })

    for (const position of positions) specialBlocks.set(position, blockLines)
    specialsApplied.push({ id: special.id, name: special.name, positions })
  }

  const capsuleEvery = Number(rs.capsulePlayEvery) || 0
  const capsuleCount = Number(rs.capsulePlayCount) || 0
  const capsuleEnabled = Boolean(rs.capsuleAutoDjEnabled) && capsuleEvery > 0 && capsuleCount > 0
  let capsulePool = []
  if (capsuleEnabled) {
    const [capsuleRows] = await pool.query(
      `SELECT t.fileName, t.title, t.artist, t.duration
         FROM tracks t
         JOIN client_info_capsules cic ON cic.clientId = t.clientId AND cic.capsuleId = t.capsuleId
         JOIN info_capsules c ON c.id = t.capsuleId AND c.active = 1
        WHERE t.clientId = ? AND t.capsuleId IS NOT NULL
        ORDER BY cic.sortOrder ASC, t.uploadedAt ASC`,
      [clientId]
    )
    capsulePool = capsuleRows || []
  }
  let capsuleCursor = 0

  // Incluir #EXTINF con el título/artista para que liquidsoap propague la
  // metadata a Icecast (imprescindible cuando el MP3 no trae tags ID3).
  const lines = ['#EXTM3U']
  for (let index = 0; index < orderedEntries.length; index++) {
    const e = orderedEntries[index]
    lines.push(...buildAiLayerLines({
      trackId: e.trackId,
      introByTrack: aiByTrack,
      introDir: aiIntroDir,
    }))
    const label = e.artist ? `${e.artist} - ${e.title || ''}` : (e.title || '')
    const dur = e.duration ? Math.round(e.duration) : -1
    lines.push(`#EXTINF:${dur},${label}`)
    lines.push(
      annotatedTrackUri(e.trackId, playlistId, join(mp3Dir, e.fileName))
    )

    const specialBlock = specialBlocks.get(index + 1)
    if (specialBlock) lines.push(...specialBlock)

    if (capsuleEnabled && capsulePool.length > 0 && (index + 1) % capsuleEvery === 0) {
      for (let c = 0; c < capsuleCount; c++) {
        const capsule = capsulePool[capsuleCursor % capsulePool.length]
        capsuleCursor += 1
        const capLabel = capsule.artist
          ? `${capsule.artist} - ${capsule.title || ''}`
          : `Cápsula · ${capsule.title || ''}`
        const capDur = capsule.duration ? Math.round(capsule.duration) : -1
        lines.push(`#EXTINF:${capDur},${capLabel}`)
        lines.push(join(mp3Dir, capsule.fileName))
      }
    }
  }
  await writeFileAtomic(m3uPath, lines.join('\n') + '\n', { mode: 0o644 })
  logger.info(
    {
      clientId,
      m3uPath,
      trackCount: orderedEntries.length,
      resumed: Boolean(rotatedEntries),
      specialsApplied: specialsApplied.length,
      specialsSkipped: specialsSkipped.length,
    },
    'm3u regenerado'
  )
  // `reload_mode="watch"` solo actualiza la fuente activa. Forzamos la
  // recarga de ambas para que la fuente inactiva (la que se activará al
  // cambiar `repeat`) no siga con la cola de la playlist anterior.
  await reloadPlaylistSources(clientId).catch(() => undefined)
  return {
    active: true,
    trackCount: orderedEntries.length,
    resumed: Boolean(rotatedEntries),
    specialsApplied,
    specialsSkipped,
  }
}

/**
 * Relee el `.m3u` en las dos fuentes de música de Liquidsoap.
 *
 * Se llama después de regenerar el m3u. Si el stream está detenido no hace
 * nada (el próximo arranque carga el archivo desde cero).
 */
export async function reloadPlaylistSources(clientId) {
  const [rsRows] = await pool.query(
    'SELECT liquidsoapRunning, liquidsoapTelnetPort, icecastMount FROM radio_streams WHERE clientId = ? LIMIT 1',
    [clientId]
  )
  const rs = rsRows[0]
  if (!rs?.liquidsoapRunning || !rs?.liquidsoapTelnetPort || !rs?.icecastMount) {
    return { applied: false, reason: 'stream_stopped', sources: [] }
  }

  const sources = await reloadMusicSources(rs.liquidsoapTelnetPort, rs.icecastMount)
  for (const entry of sources) {
    if (!entry.applied) {
      logger.warn(
        { clientId, source: entry.source, err: entry.error },
        'No se pudo recargar la fuente de playlist en caliente'
      )
    }
  }
  if (sources.some((entry) => entry.applied)) {
    logger.info(
      { clientId, sources: sources.map((entry) => entry.source) },
      'Fuentes de playlist recargadas'
    )
  }
  return { applied: sources.some((entry) => entry.applied), sources }
}

/**
 * Prepara el cambio a una playlist con otro `repeat`: descarta el request
 * prefetched de la fuente que quedará activa. Debe llamarse antes de
 * reescribir el `.m3u`; `regenerateM3u` se encarga de hacerlo cuando recibe
 * `prepareSwitchTo`.
 */
export async function preparePlaylistSwitch(clientId, nextRepeat) {
  const [rsRows] = await pool.query(
    'SELECT liquidsoapRunning, liquidsoapTelnetPort, icecastMount FROM radio_streams WHERE clientId = ? LIMIT 1',
    [clientId]
  )
  const rs = rsRows[0]
  if (!rs?.liquidsoapRunning || !rs?.liquidsoapTelnetPort || !rs?.icecastMount) {
    return { applied: false, reason: 'stream_stopped' }
  }

  const result = await skipMusicSource(
    rs.liquidsoapTelnetPort,
    rs.icecastMount,
    Boolean(nextRepeat)
  )
  if (!result.applied) {
    logger.warn(
      { clientId, source: result.source, err: result.error },
      'No se pudo descartar el request prefetched de la fuente de playlist'
    )
  } else {
    logger.info(
      { clientId, source: result.source },
      'Fuente de playlist preparada para el cambio'
    )
  }
  return result
}

export async function regenerateAiIntrosM3u(clientId) {
  const files = await listAiIntroFiles(clientId)
  const m3uPath = join(LIQUIDSOAP_MP3_DIR, clientId, 'ai-intros.m3u')
  const dir = clientAiIntrosDir(clientId)
  await mkdir(dirname(m3uPath), { recursive: true })
  const lines = ['#EXTM3U']
  for (const fileName of files) {
    lines.push('#EXTINF:-1,Locutor IA')
    lines.push(join(dir, fileName))
  }
  await writeFile(m3uPath, lines.join('\n') + (files.length ? '\n' : ''), { mode: 0o644 })
  logger.info({ clientId, m3uPath, introCount: files.length }, 'ai-intros.m3u regenerado')
  return { introCount: files.length }
}

/**
 * Aplica el `repeat` de la playlist activa sin reiniciar Liquidsoap. El script
 * generado define `music_repeat` y expone el comando `<clientId>-music.repeat`,
 * que alterna entre la fuente en loop y la de una sola pasada. Reiniciar el
 * proceso cortaría el tema en curso, así que el cambio se hace en caliente.
 *
 * Devuelve `{ applied: false }` cuando el stream está detenido o el nodo aún
 * tiene un script viejo sin el comando; en ese caso se aplicará en el próximo
 * arranque/reinicio del stream.
 */
export async function setPlaylistRepeat(clientId, repeat) {
  const [rsRows] = await pool.query(
    'SELECT liquidsoapRunning, liquidsoapTelnetPort, icecastMount FROM radio_streams WHERE clientId = ? LIMIT 1',
    [clientId]
  )
  const rs = rsRows[0]
  if (!rs?.liquidsoapRunning || !rs?.liquidsoapTelnetPort || !rs?.icecastMount) {
    return { applied: false, reason: 'stream_stopped' }
  }

  const command = `${clientId}-music.repeat ${repeat ? 'true' : 'false'}`
  let response
  try {
    response = await telnetCommand(rs.liquidsoapTelnetPort, command)
  } catch (err) {
    logger.warn(
      { clientId, err: err.message },
      'No se pudo aplicar repeat por telnet; se aplicará en el próximo reinicio'
    )
    return { applied: false, reason: 'telnet_error' }
  }

  if (/unknown command/i.test(response) || /^ERROR/i.test(response)) {
    logger.warn(
      { clientId, response },
      'El script del nodo no expone el comando repeat; se aplicará al actualizar/reiniciar'
    )
    return { applied: false, reason: 'command_unavailable' }
  }

  // La fuente que queda activa tras el switch debe releer el m3u actual. La
  // inactiva puede conservar la cola de la playlist anterior (ver
  // reloadMusicSources), así que la recargamos antes del próximo límite de tema.
  const reloaded = await reloadMusicSource(rs.liquidsoapTelnetPort, rs.icecastMount, Boolean(repeat))
  if (!reloaded.applied) {
    logger.warn(
      { clientId, source: reloaded.source, err: reloaded.error },
      'No se pudo recargar la fuente de música al cambiar repeat'
    )
  }

  logger.info({ clientId, repeat: Boolean(repeat) }, 'Repeat de la playlist aplicado en caliente')
  return { applied: true, repeat: Boolean(repeat) }
}

/**
 * Encola audios de transición (cierre de la playlist anterior + intro de la
 * nueva) en la cola `transitions` de Liquidsoap. Los items se reproducen una
 * sola vez, antes de la música de la playlist activa.
 */
export async function queuePlaylistTransitions(clientId, jingleIds = []) {
  const ids = (jingleIds || []).filter(Boolean)
  if (ids.length === 0) return { queued: 0 }

  const [rsRows] = await pool.query(
    'SELECT liquidsoapRunning, liquidsoapTelnetPort FROM radio_streams WHERE clientId = ? LIMIT 1',
    [clientId]
  )
  const rs = rsRows[0]
  if (!rs?.liquidsoapRunning || !rs?.liquidsoapTelnetPort) {
    return { queued: 0, reason: 'stream_stopped' }
  }

  const placeholders = ids.map(() => '?').join(', ')
  const [rows] = await pool.query(
    `SELECT id, fileName FROM jingles WHERE clientId = ? AND id IN (${placeholders})`,
    [clientId, ...ids]
  )
  const byId = new Map(rows.map((row) => [row.id, row]))
  const dir = join(LIQUIDSOAP_MP3_DIR, clientId, 'jingles')

  let queued = 0
  for (const id of ids) {
    const jingle = byId.get(id)
    if (!jingle?.fileName) continue
    const filePath = join(dir, jingle.fileName)
    if (!existsSync(filePath)) {
      logger.warn({ clientId, jingleId: id, filePath }, 'Transición: audio no encontrado')
      continue
    }
    try {
      await telnetCommand(rs.liquidsoapTelnetPort, `transitions.push file://${filePath}`)
      queued += 1
    } catch (err) {
      // Compatibilidad con scripts anteriores a la cola `transitions`.
      try {
        await telnetCommand(rs.liquidsoapTelnetPort, `announcements.push file://${filePath}`)
        queued += 1
      } catch (fallbackErr) {
        logger.warn(
          { clientId, jingleId: id, err: err.message, fallbackErr: fallbackErr.message },
          'No se pudo encolar la transición'
        )
      }
    }
  }
  return { queued }
}

export async function regenerateJinglesM3u(clientId) {
  const [rows] = await pool.query(
    `SELECT fileName, title, artist, duration FROM jingles WHERE clientId = ? AND kind = 'jingle' ORDER BY uploadedAt ASC`,
    [clientId]
  )

  const m3uPath = join(LIQUIDSOAP_MP3_DIR, clientId, 'jingles.m3u')
  const jinglesDir = join(LIQUIDSOAP_MP3_DIR, clientId, 'jingles')

  // Igual que en regenerateM3u: el dir padre puede no existir.
  await mkdir(dirname(m3uPath), { recursive: true })

  const lines = ['#EXTM3U']
  for (const r of rows) {
    const label = r.artist ? `${r.artist} - ${r.title || ''}` : (r.title || '')
    const dur = r.duration ? Math.round(r.duration) : -1
    lines.push(`#EXTINF:${dur},${label}`)
    lines.push(join(jinglesDir, r.fileName))
  }
  await writeFile(m3uPath, lines.join('\n') + '\n', { mode: 0o644 })
  logger.info({ clientId, m3uPath, jingleCount: rows.length }, 'jingles.m3u regenerado')
  return { jingleCount: rows.length }
}

/**
 * Auto-start: inicia todos los streams marcados con autoStart = true
 * que no estén ya corriendo. Se llama al arrancar el agente.
 */
export async function autoStartStreams() {
  const [rows] = await pool.query(
    `SELECT clientId FROM radio_streams WHERE autoStart = 1 AND enabled = 1`
  )

  logger.info({ count: rows.length }, 'autoStartStreams: streams a iniciar')
  const started = []
  const failed = []

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    // Escalonar inicios para evitar thundering herd
    if (i > 0) {
      await new Promise((r) => setTimeout(r, 2000))
    }
    try {
      const rs = await loadRadioStream(row.clientId)
      const status = await isProcessRunning(rs.icecastMount)
      if (status.running) {
        // Ya corriendo: regenerar script y reiniciar para asegurar versión actualizada
        await restartStream(row.clientId)
        started.push({ clientId: row.clientId, restarted: true })
        logger.info({ clientId: row.clientId, pid: status.pid }, 'autoStartStreams: reiniciado para refrescar script')
      } else {
        const result = await startStream(row.clientId)
        started.push({ clientId: row.clientId, pid: result.pid })
        logger.info({ clientId: row.clientId, pid: result.pid }, 'autoStartStreams: iniciado')
      }
    } catch (err) {
      failed.push({ clientId: row.clientId, error: err.message })
      logger.warn({ clientId: row.clientId, err: err.message }, 'autoStartStreams: falló')
    }
  }

  return { started, failed }
}
