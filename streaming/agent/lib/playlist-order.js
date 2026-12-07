// =====================================================
// Orden de reproducción de una playlist
// =====================================================
// Helpers puros para reanudar una playlist por donde quedó: rotar la lista
// para que arranque después del último tema reproducido y anotar cada entrada
// con su identidad para que Liquidsoap la reporte en `on_track`.

/**
 * Rota `entries` para que el primer elemento sea el siguiente a `trackId`
 * (dando la vuelta al final). Devuelve `null` si no se puede reanudar (lista
 * vacía o el tema ya no existe).
 */
export function rotateAfterTrack(entries, trackId) {
  if (!Array.isArray(entries) || entries.length === 0) return null
  if (!trackId) return null
  const index = entries.findIndex((entry) => entry.trackId === trackId)
  if (index < 0) return null
  const start = (index + 1) % entries.length
  if (start === 0) return entries.slice()
  return entries.slice(start).concat(entries.slice(0, start))
}

/**
 * URI del m3u para un tema de la playlist. `annotate:` agrega metadata al
 * request sin cambiar el título/artista que se muestra en Icecast.
 */
export function annotatedTrackUri(trackId, playlistId, filePath) {
  return `annotate:track_id="${trackId}",playlist_id="${playlistId}":${filePath}`
}
