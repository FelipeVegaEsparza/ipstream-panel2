// =====================================================
// Self server — identidad del agente en streaming_servers
// =====================================================
// Resuelve el id del servidor que corre ESTE agente comparando el
// STREAMING_AGENT_TOKEN local con el tokenEnc descifrado de la tabla
// compartida streaming_servers. Se usa para que cada agente supervise y
// reporte SOLO sus propios streams (multi-servidor).
//
// Un fallo NO se cachea: durante el aprovisionamiento la fila del servidor
// puede no existir o estar inactiva todavía. Antes se marcaba `resolved`
// antes de intentar, así que un agente que arrancaba un segundo antes de
// que el panel activara la fila quedaba "sin identidad" hasta reiniciarse
// (el monitor mostraba 0 oyentes porque scopeaba `serverId IS NULL`).
// Si no se puede resolver (config legacy sin fila), devuelve null y los
// callers caen al comportamiento previo (streams sin serverId).

import { logger } from './logger.js'
import { pool } from './db.js'
import { decrypt, isEncrypted } from './encryption.js'
import { config } from './config.js'

const RETRY_MS = 60_000

let selfServerId = null
let lastAttemptAt = 0

export async function resolveSelfServerId() {
  if (selfServerId) return selfServerId
  const now = Date.now()
  if (now - lastAttemptAt < RETRY_MS) return null
  lastAttemptAt = now

  try {
    // Sin filtro isActive: mientras el nodo se aprovisiona la fila puede
    // estar todavía inactiva. El token es la identidad real del agente.
    const [rows] = await pool.query(
      `SELECT id, tokenEnc FROM streaming_servers`
    )
    for (const row of rows) {
      if (row.tokenEnc && isEncrypted(row.tokenEnc)) {
        try {
          if (decrypt(row.tokenEnc) === config.agentToken) {
            selfServerId = row.id
            logger.info({ serverId: selfServerId }, 'Self server: serverId local resuelto')
            return selfServerId
          }
        } catch {
          // fila con token ilegible: ignorar
        }
      }
    }
    logger.warn('Self server: no se pudo resolver serverId local (se reintenta)')
  } catch (err) {
    logger.error({ err: err.message }, 'Self server: error resolviendo serverId local')
  }
  return selfServerId
}
