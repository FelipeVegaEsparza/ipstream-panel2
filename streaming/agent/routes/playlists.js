// =====================================================
// Routes — Playlists (CRUD + activate + entries + reorder)
// =====================================================

import { pool } from '../lib/db.js'
import { logger } from '../lib/logger.js'
import { regenerateM3u, applyScriptIfNeeded, queuePlaylistTransitions, markResumePending, setPlaylistRepeat, preparePlaylistSwitch } from '../lib/liquidsoap.js'
import { deleteJingleFile } from '../lib/files.js'
import crypto from 'crypto'

function uuid() {
  return crypto.randomUUID()
}

const MAX_NAME = 100
const MAX_DESCRIPTION = 1000

export default async function playlistRoutes(app) {
  /**
   * GET /api/streams/:clientId/playlists
   * Lista todas las playlists del cliente (con track count).
   */
  app.get('/api/streams/:clientId/playlists', async (request, reply) => {
    const { clientId } = request.params
    const [rows] = await pool.query(
      `SELECT p.id, p.name, p.description, p.isActive, p.shuffle, p.\`repeat\`, p.trackCount,
              p.totalDuration, p.alwaysStartFromTop, p.createdAt, p.updatedAt,
              (SELECT COUNT(*) FROM playlist_entries pe WHERE pe.playlistId = p.id) AS entryCount
       FROM playlists p
       WHERE p.clientId = ?
       ORDER BY p.isActive DESC, p.updatedAt DESC`,
      [clientId]
    )
    return { count: rows.length, playlists: rows }
  })

  /**
   * GET /api/streams/:clientId/playlists/:id
   * Detalle de una playlist con sus entries.
   */
  app.get('/api/streams/:clientId/playlists/:id', async (request, reply) => {
    const { clientId, id } = request.params
    const [plRows] = await pool.query(
      `SELECT p.*, c.name AS clientName,
              ij.id AS introId, ij.title AS introTitle, ij.duration AS introDuration,
              ij.fileName AS introFileName,
              oj.id AS outroId, oj.title AS outroTitle, oj.duration AS outroDuration,
              oj.fileName AS outroFileName
       FROM playlists p
       JOIN clients c ON c.id = p.clientId
       LEFT JOIN jingles ij ON ij.id = p.introJingleId AND ij.kind = 'playlist_intro'
       LEFT JOIN jingles oj ON oj.id = p.outroJingleId AND oj.kind = 'playlist_outro'
       WHERE p.id = ? AND p.clientId = ?`,
      [id, clientId]
    )
    if (plRows.length === 0) return reply.code(404).send({ error: 'not_found' })
    const playlist = plRows[0]
    playlist.introJingle = playlist.introId
      ? {
          id: playlist.introId,
          title: playlist.introTitle,
          duration: playlist.introDuration,
          fileName: playlist.introFileName,
        }
      : null
    playlist.outroJingle = playlist.outroId
      ? {
          id: playlist.outroId,
          title: playlist.outroTitle,
          duration: playlist.outroDuration,
          fileName: playlist.outroFileName,
        }
      : null
    delete playlist.introId
    delete playlist.introTitle
    delete playlist.introDuration
    delete playlist.introFileName
    delete playlist.outroId
    delete playlist.outroTitle
    delete playlist.outroDuration
    delete playlist.outroFileName

    const [entries] = await pool.query(
      `SELECT pe.id AS entryId, pe.\`order\`, pe.createdAt,
              t.id AS trackId, t.capsuleId, t.title, t.artist, t.album, t.duration, t.fileName, t.coverUrl
       FROM playlist_entries pe
       JOIN tracks t ON t.id = pe.trackId
       WHERE pe.playlistId = ?
       ORDER BY pe.\`order\` ASC`,
      [id]
    )

    return { ...playlist, entries }
  })

  /**
   * POST /api/streams/:clientId/playlists
   * Crea una nueva playlist (vacía).
   */
  app.post('/api/streams/:clientId/playlists', async (request, reply) => {
    const { clientId } = request.params
    const { name, description, repeat } = request.body || {}

    if (typeof name !== 'string' || name.length === 0) {
      return reply.code(400).send({ error: 'name_required' })
    }

    // Verificar que el cliente tiene un RadioStream
    const [rsRows] = await pool.query(`SELECT id FROM radio_streams WHERE clientId = ?`, [clientId])
    if (rsRows.length === 0) return reply.code(404).send({ error: 'radio_stream_not_found' })
    const radioStreamId = rsRows[0].id

    const playlistId = 'pl_' + uuid().slice(0, 8)
    await pool.query(
      `INSERT INTO playlists (id, clientId, radioStreamId, name, description, isActive, shuffle, \`repeat\`, trackCount, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, 0, NOW(), NOW())`,
      [
        playlistId, clientId, radioStreamId,
        name.slice(0, MAX_NAME),
        (description || null)?.toString().slice(0, MAX_DESCRIPTION),
        0,                         // el modo aleatorio en vivo se retiró
        repeat === false ? 0 : 1,  // default true
      ]
    )

    await pool.query(
      `INSERT INTO streaming_audit_logs (id, clientId, action, payload, createdAt)
       VALUES (?, ?, 'playlist_create', ?, NOW())`,
      [uuid(), clientId, JSON.stringify({ playlistId, name })]
    )

    logger.info({ clientId, playlistId, name }, 'Playlist creada')
    return { ok: true, playlistId, name }
  })

  /**
   * PATCH /api/streams/:clientId/playlists/:id
   * Edita nombre/descripcion/repeat.
   */
  app.patch('/api/streams/:clientId/playlists/:id', async (request, reply) => {
    const { clientId, id } = request.params
    const { name, description, repeat, alwaysStartFromTop, introJingleId, outroJingleId } = request.body || {}

    // Guardar el repeat anterior: si la playlist está activa y el valor cambia,
    // hay que descartar el request prefetched de la fuente que se activará.
    let previousRepeat = null
    if (typeof repeat === 'boolean') {
      const [oldRows] = await pool.query(
        'SELECT `repeat` FROM playlists WHERE id = ? AND clientId = ? LIMIT 1',
        [id, clientId]
      )
      previousRepeat = oldRows[0]?.repeat == null ? true : Boolean(oldRows[0].repeat)
    }

    const sets = []
    const params = []
    if (typeof name === 'string' && name.length > 0) { sets.push('name = ?'); params.push(name.slice(0, MAX_NAME)) }
    if (typeof description === 'string' || description === null) {
      sets.push('description = ?')
      params.push(description ? description.slice(0, MAX_DESCRIPTION) : null)
    }
    // El modo aleatorio en vivo se retiró: cualquier edición deja la playlist
    // en orden normal y el orden real vive en playlist_entries.
    sets.push('shuffle = 0')
    if (typeof repeat === 'boolean') { sets.push('`repeat` = ?'); params.push(repeat ? 1 : 0) }
    if (typeof alwaysStartFromTop === 'boolean') {
      sets.push('alwaysStartFromTop = ?')
      params.push(alwaysStartFromTop ? 1 : 0)
    }

    async function validateAudio(kind, value) {
      if (value === null) return null
      if (typeof value !== 'string' || value.length === 0) {
        return { error: 'id_invalido' }
      }
      const [rows] = await pool.query(
        'SELECT id FROM jingles WHERE id = ? AND clientId = ? AND kind = ? LIMIT 1',
        [value, clientId, kind]
      )
      return rows.length > 0 ? value : { error: 'audio_no_encontrado' }
    }

    if (introJingleId !== undefined) {
      const valid = await validateAudio('playlist_intro', introJingleId)
      if (valid && typeof valid === 'object') return reply.code(400).send({ error: valid.error })
      sets.push('introJingleId = ?')
      params.push(valid)
    }
    if (outroJingleId !== undefined) {
      const valid = await validateAudio('playlist_outro', outroJingleId)
      if (valid && typeof valid === 'object') return reply.code(400).send({ error: valid.error })
      sets.push('outroJingleId = ?')
      params.push(valid)
    }
    if (sets.length === 0) {
      return reply.code(400).send({ error: 'no_fields' })
    }
    sets.push('updatedAt = NOW()')
    params.push(id, clientId)

    const [result] = await pool.query(
      `UPDATE playlists SET ${sets.join(', ')} WHERE id = ? AND clientId = ?`,
      params
    )
    if (result.affectedRows === 0) {
      return reply.code(404).send({ error: 'not_found' })
    }

    // Si la playlist está activa, aplicar el repeat en caliente. Reiniciar el
    // stream cortaría el tema en curso, así que el cambio se hace por telnet.
    if (typeof repeat === 'boolean') {
      try {
        const [isActiveRows] = await pool.query(
          `SELECT isActive FROM playlists WHERE id = ?`, [id]
        )
        if (isActiveRows[0]?.isActive) {
          if (previousRepeat !== repeat) {
            await preparePlaylistSwitch(clientId, repeat)
            await regenerateM3u(clientId)
          }
          await setPlaylistRepeat(clientId, repeat)
        }
      } catch (err) {
        logger.warn({ err, clientId, playlistId: id }, 'No se pudo aplicar el repeat al stream')
      }
    }
    return { ok: true }
  })

  /**
   * DELETE /api/streams/:clientId/playlists/:id
   * Elimina playlist y sus entries. Si era la activa, desactiva.
   */
  app.delete('/api/streams/:clientId/playlists/:id', async (request, reply) => {
    const { clientId, id } = request.params

    const [plRows] = await pool.query(
      `SELECT id, isActive, introJingleId, outroJingleId
       FROM playlists WHERE id = ? AND clientId = ?`, [id, clientId]
    )
    if (plRows.length === 0) return reply.code(404).send({ error: 'not_found' })
    const wasActive = plRows[0].isActive
    const audioIds = [plRows[0].introJingleId, plRows[0].outroJingleId].filter(Boolean)

    await pool.query(`DELETE FROM playlists WHERE id = ?`, [id])

    // Borrar el audio propio de la playlist si ya no lo usa otra.
    for (const audioId of audioIds) {
      const [refs] = await pool.query(
        'SELECT id FROM playlists WHERE introJingleId = ? OR outroJingleId = ? LIMIT 1',
        [audioId, audioId]
      )
      if (refs.length > 0) continue
      const [jRows] = await pool.query(
        `SELECT id, fileName FROM jingles WHERE id = ? AND clientId = ? AND kind IN ('playlist_intro', 'playlist_outro') LIMIT 1`,
        [audioId, clientId]
      )
      const jingle = jRows[0]
      if (!jingle) continue
      await pool.query('DELETE FROM jingles WHERE id = ?', [jingle.id])
      try { await deleteJingleFile(clientId, jingle.fileName) } catch {}
    }

    if (wasActive) {
      try { await regenerateM3u(clientId) } catch {}
    }

    await pool.query(
      `INSERT INTO streaming_audit_logs (id, clientId, action, payload, createdAt)
       VALUES (?, ?, 'playlist_delete', ?, NOW())`,
      [uuid(), clientId, JSON.stringify({ playlistId: id, wasActive })]
    )

    logger.info({ clientId, playlistId: id, wasActive }, 'Playlist eliminada')
    return { ok: true }
  })

  /**
   * POST /api/streams/:clientId/playlists/:id/activate
   * Marca la playlist como activa (desactiva las demás del mismo cliente).
   * Regenera el m3u.
   */
  app.post('/api/streams/:clientId/playlists/:id/activate', async (request, reply) => {
    const { clientId, id } = request.params
    let activationTransition = null
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()

      const [plRows] = await conn.query(
        `SELECT id, isActive, introJingleId, \`repeat\` FROM playlists WHERE id = ? AND clientId = ? FOR UPDATE`, [id, clientId]
      )
      if (plRows.length === 0) {
        await conn.rollback()
        return reply.code(404).send({ error: 'not_found' })
      }
      const [previousRows] = await conn.query(
        `SELECT id, outroJingleId, \`repeat\` FROM playlists WHERE clientId = ? AND isActive = 1 LIMIT 1`,
        [clientId]
      )
      activationTransition = {
        previousId: previousRows[0]?.id || null,
        previousOutroId: previousRows[0]?.outroJingleId || null,
        previousRepeat: previousRows[0]?.repeat == null ? true : Boolean(previousRows[0].repeat),
        nextId: id,
        nextIntroId: plRows[0].introJingleId || null,
        nextRepeat: plRows[0].repeat == null ? true : Boolean(plRows[0].repeat),
      }

      // Desactivar todas las del cliente
      await conn.query(`UPDATE playlists SET isActive = 0, updatedAt = NOW() WHERE clientId = ?`, [clientId])
      // Activar la seleccionada
      await conn.query(`UPDATE playlists SET isActive = 1, updatedAt = NOW() WHERE id = ?`, [id])

      await conn.commit()
    } catch (err) {
      await conn.rollback()
      throw err
    } finally {
      conn.release()
    }

    // Regenerar m3u y aplicar el repeat. Si ya había una playlist activa no se
    // reinicia Liquidsoap (cortaría el tema en curso): el m3u se recarga en
    // caliente y el repeat se aplica por telnet. Sin playlist previa no hay
    // música sonando, así que es seguro reescribir el script y reiniciar.
    // Si la playlist ya había sonado, retoma por el tema siguiente.
    await markResumePending(clientId)
    if (!activationTransition?.previousId) {
      try {
        await applyScriptIfNeeded(clientId)
      } catch (err) {
        logger.warn({ err, clientId }, 'No se pudo aplicar el script (no es crítico)')
        await regenerateM3u(clientId).catch(() => undefined)
      }
    } else {
      try {
        await regenerateM3u(clientId, {
          prepareSwitchTo:
            activationTransition.previousRepeat !== activationTransition.nextRepeat
              ? activationTransition.nextRepeat
              : null,
        })
      } catch (err) {
        logger.warn({ err, clientId }, 'No se pudo regenerar el m3u al activar la playlist')
      }
      await setPlaylistRepeat(clientId, activationTransition.nextRepeat)
    }

    // Intro/cierre: si se cambia de playlist, encolar cierre de la anterior
    // e intro de la nueva. La cola se reproduce una sola vez.
    if (activationTransition && activationTransition.previousId && activationTransition.previousId !== id) {
      await queuePlaylistTransitions(clientId, [
        activationTransition.previousOutroId,
        activationTransition.nextIntroId,
      ])
    } else if (activationTransition && !activationTransition.previousId && activationTransition.nextIntroId) {
      await queuePlaylistTransitions(clientId, [activationTransition.nextIntroId])
    }

    await pool.query(
      `INSERT INTO streaming_audit_logs (id, clientId, action, payload, createdAt)
       VALUES (?, ?, 'playlist_activate', ?, NOW())`,
      [uuid(), clientId, JSON.stringify({ playlistId: id })]
    )

    logger.info({ clientId, playlistId: id }, 'Playlist activada')
    return { ok: true }
  })

  /**
   * POST /api/streams/:clientId/playlists/:id/tracks
   * Agrega un track a la playlist (al final).
   * Body: { trackId }
   */
  app.post('/api/streams/:clientId/playlists/:id/tracks', async (request, reply) => {
    const { clientId, id } = request.params
    const { trackId } = request.body || {}
    if (!trackId) return reply.code(400).send({ error: 'trackId_required' })

    // Verificar que la playlist y el track pertenecen al cliente
    const [plRows] = await pool.query(
      `SELECT id FROM playlists WHERE id = ? AND clientId = ?`, [id, clientId]
    )
    if (plRows.length === 0) return reply.code(404).send({ error: 'playlist_not_found' })

    const [trRows] = await pool.query(
      `SELECT id FROM tracks WHERE id = ? AND clientId = ?`, [trackId, clientId]
    )
    if (trRows.length === 0) return reply.code(404).send({ error: 'track_not_found' })

    // Verificar que no esté ya en la playlist
    const [existing] = await pool.query(
      `SELECT id FROM playlist_entries WHERE playlistId = ? AND trackId = ?`, [id, trackId]
    )
    if (existing.length > 0) return reply.code(409).send({ error: 'already_in_playlist' })

    // Siguiente order
    const [maxRows] = await pool.query(
      `SELECT COALESCE(MAX(\`order\`), 0) AS maxOrder FROM playlist_entries WHERE playlistId = ?`,
      [id]
    )
    const nextOrder = maxRows[0].maxOrder + 1

    const entryId = 'pe_' + uuid().slice(0, 8)
    await pool.query(
      `INSERT INTO playlist_entries (id, playlistId, trackId, \`order\`, createdAt)
       VALUES (?, ?, ?, ?, NOW())`,
      [entryId, id, trackId, nextOrder]
    )
    await updatePlaylistStats(id)

    // Si la playlist está activa, regenerar m3u
    const [activeRows] = await pool.query(
      `SELECT isActive FROM playlists WHERE id = ?`, [id]
    )
    if (activeRows[0]?.isActive) {
      await regenerateM3u(clientId)
    }
    return { ok: true, entryId, order: nextOrder }
  })

  /**
   * POST /api/streams/:clientId/playlists/:id/tracks/bulk
   * Agrega multiples tracks a la playlist.
   * Body: { trackIds }
   */
  app.post('/api/streams/:clientId/playlists/:id/tracks/bulk', async (request, reply) => {
    const { clientId, id } = request.params
    const { trackIds } = request.body || {}
    if (!Array.isArray(trackIds) || trackIds.length === 0) {
      return reply.code(400).send({ error: 'trackIds_required' })
    }

    const [plRows] = await pool.query(
      `SELECT id FROM playlists WHERE id = ? AND clientId = ?`, [id, clientId]
    )
    if (plRows.length === 0) return reply.code(404).send({ error: 'playlist_not_found' })

    const results = { added: 0, skipped: 0, errors: [] }

    for (const trackId of trackIds) {
      try {
        const [trRows] = await pool.query(
          `SELECT id FROM tracks WHERE id = ? AND clientId = ?`, [trackId, clientId]
        )
        if (trRows.length === 0) {
          results.errors.push({ trackId, reason: 'not_found' })
          continue
        }

        const [existing] = await pool.query(
          `SELECT id FROM playlist_entries WHERE playlistId = ? AND trackId = ?`, [id, trackId]
        )
        if (existing.length > 0) {
          results.skipped++
          continue
        }

        const [maxRows] = await pool.query(
          `SELECT COALESCE(MAX(\`order\`), 0) AS maxOrder FROM playlist_entries WHERE playlistId = ?`,
          [id]
        )
        const nextOrder = maxRows[0].maxOrder + 1
        const entryId = 'pe_' + uuid().slice(0, 8)

        await pool.query(
          `INSERT INTO playlist_entries (id, playlistId, trackId, \`order\`, createdAt)
           VALUES (?, ?, ?, ?, NOW())`,
          [entryId, id, trackId, nextOrder]
        )
        results.added++
      } catch (err) {
        results.errors.push({ trackId, reason: err.message })
      }
    }

    await updatePlaylistStats(id)

    const [activeRows] = await pool.query(
      `SELECT isActive FROM playlists WHERE id = ?`, [id]
    )
    if (activeRows[0]?.isActive) {
      await regenerateM3u(clientId)
    }

    return { ok: true, ...results }
  })

  /**
   * DELETE /api/streams/:clientId/playlists/:id/tracks/:trackId
   * Quita un track de la playlist.
   */
  app.delete('/api/streams/:clientId/playlists/:id/tracks/:trackId', async (request, reply) => {
    const { clientId, id, trackId } = request.params

    const [result] = await pool.query(
      `DELETE pe FROM playlist_entries pe
       JOIN playlists p ON p.id = pe.playlistId
       WHERE pe.playlistId = ? AND pe.trackId = ? AND p.clientId = ?`,
      [id, trackId, clientId]
    )
    if (result.affectedRows === 0) return reply.code(404).send({ error: 'not_found' })

    await updatePlaylistStats(id)

    const [activeRows] = await pool.query(`SELECT isActive FROM playlists WHERE id = ?`, [id])
    if (activeRows[0]?.isActive) {
      await regenerateM3u(clientId)
    }
    return { ok: true }
  })

  /**
   * POST /api/streams/:clientId/playlists/:id/reorder
   * Reordena tracks. Body: { trackIds: ['trk_1', 'trk_2', ...] } (nuevo orden)
   */
  app.post('/api/streams/:clientId/playlists/:id/reorder', async (request, reply) => {
    const { clientId, id } = request.params
    const { trackIds } = request.body || {}
    if (!Array.isArray(trackIds) || trackIds.length === 0) {
      return reply.code(400).send({ error: 'trackIds_required', message: 'Envía trackIds como array' })
    }

    // Verificar que la playlist es del cliente
    const [plRows] = await pool.query(
      `SELECT id FROM playlists WHERE id = ? AND clientId = ?`, [id, clientId]
    )
    if (plRows.length === 0) return reply.code(404).send({ error: 'not_found' })

    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      for (let i = 0; i < trackIds.length; i++) {
        await conn.query(
          `UPDATE playlist_entries SET \`order\` = ? WHERE playlistId = ? AND trackId = ?`,
          [i + 1, id, trackIds[i]]
        )
      }
      await conn.commit()
    } catch (err) {
      await conn.rollback()
      throw err
    } finally {
      conn.release()
    }

    const [activeRows] = await pool.query(`SELECT isActive FROM playlists WHERE id = ?`, [id])
    if (activeRows[0]?.isActive) {
      await regenerateM3u(clientId)
    }
    return { ok: true }
  })
}

/**
 * Recalcula trackCount y totalDuration de una playlist.
 */
async function updatePlaylistStats(playlistId) {
  await pool.query(
    `UPDATE playlists p
     SET trackCount = (SELECT COUNT(*) FROM playlist_entries WHERE playlistId = p.id),
         totalDuration = (SELECT COALESCE(SUM(t.duration), 0) FROM playlist_entries pe JOIN tracks t ON t.id = pe.trackId WHERE pe.playlistId = p.id),
         updatedAt = NOW()
     WHERE p.id = ?`,
    [playlistId]
  )
}
