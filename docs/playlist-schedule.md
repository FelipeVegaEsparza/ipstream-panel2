# Parrilla horaria de playlists (Radio)

## Reglas

- Cada franja tiene una playlist, uno o varios **días de la semana**, hora de inicio y hora de fin.
- Los días se guardan en `playlist_schedules.daysOfWeek` como CSV (`1,2,3,4,5`). `dayOfWeek` conserva el primer día por compatibilidad con datos y consultas antiguas.
- La hora se evalúa en la **zona horaria del cliente** (`clients.timezone`).
- Si `endTime <= startTime`, la franja **cruza medianoche** y termina al día siguiente. Por ejemplo, miércoles `17:35 → 09:00` está activa el miércoles desde las 17:35 y el jueves hasta las 09:00. La interfaz lo muestra con `+1 día`.
- Para franjas multi-día con cruce de medianoche, la parte posterior a las 00:00 se evalúa usando el día anterior. Ejemplo: lunes a viernes `17:35 → 09:00` está activa el sábado de 00:00 a 09:00 (viene del viernes), pero no el domingo.

## Playlist de respaldo

Al iniciar una franja, el agente guarda en `radio_streams.scheduleFallbackPlaylistId` la playlist que estaba activa antes del cambio. Cuando ya no hay ninguna franja activa:

1. Restaura esa playlist de respaldo.
2. Limpia el campo.
3. Regenera el `.m3u` para que Liquidsoap la tome.
4. Registra `schedule_fallback` en `streaming_audit_logs`.

Si el panel se actualiza con una franja ya aplicada y el campo está vacío, el agente infiere el respaldo desde el último `schedule_switch` (`fromPlaylist`). Esto evita que la playlist programada siga sonando indefinidamente después de terminar la franja.

Si no hay respaldo, el agente no toca la playlist activa (comportamiento legado).

## Reanudación de playlists

Cuando una playlist se pausa (una franja programada, un reinicio del stream o del nodo) y vuelve, **retoma por el tema siguiente al último que sonó** en vez de arrancar desde el primero.

- Cada playlist guarda en `playlists.lastPlayedTrackId` el último tema que empezó a sonar. Lo actualiza el callback `on_track` de Liquidsoap (`/track-started`): cada entrada base del `.m3u` viaja anotada con `annotate:track_id="…",playlist_id="…"`.
- Al activar una playlist se marca `playlists.resumePending = 1`. La próxima generación del `.m3u` rota el orden para que el primer tema sea el siguiente a `lastPlayedTrackId` (dando la vuelta al final). La marca se limpia cuando el primer tema vuelve a sonar.
- Un **arranque en frío** (`startStream`) también marca `resumePending`, así reiniciar el stream o el agente retoma donde quedó.
- El switch **“Siempre empezar desde el tema 1”** (`playlists.alwaysStartFromTop`) desactiva la reanudación para esa playlist: siempre arranca por el primero, aunque venga de una pausa. Útil para programas que deben empezar siempre igual.
- Si el tema guardado ya no existe (se eliminó de la playlist), arranca desde el principio.
- Locuciones IA, jingles, especiales y cápsulas no llevan `track_id`, así que no mueven el cursor; la posición se mide solo por los temas base.
- Migración: `20261207000000_playlist_resume_position` (o `prisma db push`).

## Operación

- Al regenerar el `.m3u`, el agente recarga explícitamente las dos fuentes de música (`-music` y `-music-once`). `reload_mode="watch"` solo actualiza la fuente activa; sin esto la inactiva conservaría la cola de la playlist anterior al cambiar `repeat` y la franja sonaría con la música equivocada hasta reiniciar el stream.
- El `playlist.m3u` se escribe de forma atómica (archivo temporal + `rename`) y luego se recarga por telnet. Así Liquidsoap nunca lee un archivo truncado a mitad de escritura y no arranca una canción de la playlist anterior al cambiar de franja.
- El cron del agente revisa todas las radios cada **30 segundos**.
- La UI está en `/dashboard/streaming/schedule`; el modal permite seleccionar varios días con checkboxes.
- Cambios en `streaming/agent/*` requieren pulsar **“Actualizar nodo”** en cada nodo remoto después del deploy.
- La migración `20261119000000_schedule_multiday_fallback` agrega `daysOfWeek` y `scheduleFallbackPlaylistId`.
