// =====================================================
// Liquidsoap Telnet client
// Conecta al puerto telnet de un proceso Liquidsoap para
// consultar estado de harbor inputs y ejecutar acciones.
// =====================================================

import net from 'net'
import { logger } from './logger.js'
import { config } from './config.js'

const DEFAULT_TIMEOUT_MS = 5000
const END_MARKER = 'END\n'
const END_MARKER_CRLF = 'END\r\n'

function sendCommand(host, port, command, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket()
    let buffer = ''
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`Telnet timeout (${timeoutMs}ms) para ${host}:${port}`))
    }, timeoutMs)

    socket.on('data', (data) => {
      buffer += data.toString('utf8')
      // Liquidsoap telnet responde con el resultado seguido de "END".
      // LS 2.4.x envía CRLF, por eso aceptamos tanto END\n como END\r\n.
      if (buffer.endsWith(END_MARKER) || buffer.endsWith(END_MARKER_CRLF)) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.end()
        // Remover el eco del comando y el END final
        const lines = buffer.split('\n')
        // La primera línea suele ser el eco del comando; filtrarla
        const responseLines = lines.filter((line) => {
          if (line.trim() === command.trim()) return false
          if (line.trim() === 'END') return false
          return line.trim() !== ''
        })
        resolve(responseLines.join('\n').trim())
      }
    })

    socket.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })

    socket.on('close', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Si no vimos END, devolvemos lo que haya en el buffer
      resolve(buffer.trim())
    })

    socket.connect(port, host, () => {
      socket.write(`${command}\n`)
    })
  })
}

/**
 * Ejecuta un comando telnet contra Liquidsoap.
 * @param {number} port
 * @param {string} command
 */
export async function telnetCommand(port, command) {
  const host = config.liquidsoap.host === 'localhost' ? '127.0.0.1' : config.liquidsoap.host
  return sendCommand(host, port, command)
}

/**
 * Relee el `.m3u` en una de las fuentes de música que genera el script:
 * `<icecastMount>-music` (loop) si `repeat` es true, o
 * `<icecastMount>-music-once` (una pasada) si es false.
 *
 * Ojo: los IDs de las fuentes usan el mount de Icecast (p. ej.
 * `radio_b50e79bc59d7-music`), no el clientId. El comando de `repeat` sí usa
 * el clientId (`<clientId>-music.repeat`).
 *
 * No lanza si la fuente no existe (scripts viejos): devuelve el resultado
 * para que el llamador decida qué loguear.
 */
export async function reloadMusicSource(port, icecastMount, repeat, { telnet = telnetCommand } = {}) {
  const source = `${icecastMount}-${repeat ? 'music' : 'music-once'}`
  try {
    const response = String((await telnet(port, `${source}.reload`)) ?? '')
    const rejectedByLiquidsoap = /unknown command/i.test(response) || /^ERROR/i.test(response)
    return {
      source,
      applied: !rejectedByLiquidsoap,
      error: rejectedByLiquidsoap ? response.trim() : null,
    }
  } catch (err) {
    return {
      source,
      applied: false,
      error: String(err?.message || err),
    }
  }
}

/**
 * Relee el `.m3u` en las dos fuentes de música.
 *
 * `reload_mode="watch"` del script solo recarga la fuente que está activa.
 * La inactiva conserva la cola que cargó la última vez que sonó, así que al
 * alternar `repeat` (por ejemplo al entrar a una franja de la parrilla) podía
 * empezar a reproducir la playlist anterior. Releer ambas deja las dos colas
 * alineadas con el archivo recién escrito.
 */
export async function reloadMusicSources(port, icecastMount, deps = {}) {
  return Promise.all([
    reloadMusicSource(port, icecastMount, true, deps),
    reloadMusicSource(port, icecastMount, false, deps),
  ])
}

/**
 * Descarta el request preparado en una fuente de música.
 *
 * `reload(empty_queue=true)` limpia la cola, pero no el request que
 * Liquidsoap ya dejó prefetched. Esa entrada puede ser de la playlist
 * anterior y, al activar la fuente, suena antes que el m3u nuevo. Correr
 * `skip` sobre la fuente inactiva antes de reescribir el m3u descarta ese
 * request viejo.
 */
export async function skipMusicSource(port, icecastMount, repeat, { telnet = telnetCommand } = {}) {
  const source = `${icecastMount}-${repeat ? 'music' : 'music-once'}`
  try {
    const response = String((await telnet(port, `${source}.skip`)) ?? '')
    const rejectedByLiquidsoap = /unknown command/i.test(response) || /^ERROR/i.test(response)
    return {
      source,
      applied: !rejectedByLiquidsoap,
      error: rejectedByLiquidsoap ? response.trim() : null,
    }
  } catch (err) {
    return {
      source,
      applied: false,
      error: String(err?.message || err),
    }
  }
}

/**
 * Verifica si una variable de source está activa (ready).
 * NOTA: en Liquidsoap 2.4.x el método source.is_ready() NO está expuesto
 * por telnet. Este helper queda para versiones antiguas / compatibilidad;
 * el watcher principal usa isAnyHarborSourceConnected().
 * @param {number} port
 * @param {string} sourceName
 */
export async function isSourceReady(port, sourceName) {
  try {
    const res = await telnetCommand(port, `${sourceName}.is_ready`)
    return res.trim() === 'true'
  } catch (err) {
    logger.debug({ port, sourceName, err: err.message }, 'isSourceReady falló (esperado en LS 2.4.x)')
    return null
  }
}

/**
 * Liquidsoap 2.4.x no expone source.is_ready() por telnet. En cambio,
 * input.harbor.status devuelve una línea por cada fuente conectada
 * ("source client connected from <ip>"). Usamos eso como proxy de
 * "hay al menos un DJ conectado".
 * @param {number} port
 * @returns {Promise<boolean|null>}
 */
export async function isAnyHarborSourceConnected(port) {
  try {
    const res = await telnetCommand(port, 'input.harbor.status')
    // Ejemplos:
    //   - "source client connected from 201.187.111.162"
    //   - "No source connected"
    return /connected from/i.test(res)
  } catch (err) {
    logger.warn({ port, err: err.message }, 'isAnyHarborSourceConnected falló')
    return null
  }
}

/**
 * Detiene un harbor input (kick DJ).
 * @param {number} port
 * @param {string} sourceName
 */
export async function stopHarborInput(port, sourceName) {
  try {
    await telnetCommand(port, `${sourceName}.stop`)
    return true
  } catch (err) {
    logger.warn({ port, sourceName, err: err.message }, 'stopHarborInput falló')
    return false
  }
}

/**
 * Lista los harbor inputs conectados para un array de slots.
 * @param {number} port
 * @param {{ mount: string, sourceName: string }[]} slots
 * @returns {Promise<string[]>} mounts conectados
 */
export async function listActiveHarborMounts(port, slots) {
  const active = []
  for (const slot of slots) {
    try {
      const ready = await isSourceReady(port, slot.sourceName)
      if (ready) active.push(slot.mount)
    } catch (err) {
      logger.warn({ port, slot }, 'listActiveHarborMounts: error en slot')
    }
  }
  return active
}
