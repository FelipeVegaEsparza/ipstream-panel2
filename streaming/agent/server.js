// =====================================================
// IPStream Streaming Agent — server entry
// Bootstrap Fastify + health check + auth + DB ping.
// =====================================================

import Fastify from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import websocket from '@fastify/websocket'
import { config } from './lib/config.js'
import { logger } from './lib/logger.js'
import { buildAuthHook } from './lib/auth.js'
import { dbHealthCheck, pool } from './lib/db.js'
import streamRoutes from './routes/streams.js'
import websocketRoutes from './routes/ws.js'
import libraryRoutes from './routes/library.js'
import playlistRoutes from './routes/playlists.js'
import jingleRoutes from './routes/jingles.js'
import aiIntroRoutes from './routes/ai-intros.js'
import specialRoutes from './routes/specials.js'
import newsCapsuleRoutes from './routes/news-capsules.js'
import scheduleRoutes, { startScheduleCron } from './routes/schedule.js'
import folderRoutes from './routes/folders.js'
import monitorRoutes from './routes/monitor.js'
import videoRoutes from './routes/video.js'
import playoutRoutes from './routes/playout.js'
import tvRoutes from './routes/tv.js'
import videoScheduleRoutes, { startVideoScheduleCron } from './routes/video-schedule.js'
import migrationRoutes from './routes/migration.js'
import analyticsRoutes from './routes/analytics.js'
import liveRoutes from './routes/live.js'
import { deployIcecastConfig } from './lib/icecast-config.js'
import { startDjWatcher, stopDjWatcher } from './lib/dj-watcher.js'
import { rebuildAllDjState } from './lib/dj-state.js'
import { autoStartStreams } from './lib/liquidsoap.js'
import { autoStartVideoStreams, execCmd, ENCODER_CONTAINER } from './lib/video-encoder.js'
import { recoverVideoNormalizations } from './lib/video-normalize-queue.js'
import { startRetentionCron, stopRetentionCron } from './lib/retention.js'
import { startAiAnnouncementScheduler } from './lib/ai-announcement-scheduler.js'
import { startStreamSupervisor, stopStreamSupervisor } from './lib/stream-supervisor.js'
import { startHistoryCron, stopHistoryCron } from './lib/track-history.js'
import { startAnalyticsCrons, stopAnalyticsCrons } from './lib/analytics/index.js'
import { startSpecialScheduleCron, stopSpecialScheduleCron } from './lib/special-schedule-cron.js'
import { startNewsCapsuleScheduler } from './lib/news-capsule-scheduler.js'
import { startSessionSweep, stopSessionSweep, stopAllSessions, endSession } from './lib/live-sessions.js'
import { reconcileOrphanBridges } from './lib/live-bridge.js'

const MAX_VIDEO_UPLOAD_BYTES = config.video.maxUploadMb * 1024 * 1024

const app = Fastify({
  logger,
  trustProxy: true,
  disableRequestLogging: false,
  ignoreTrailingSlash: true,   // auth-source pueda llegar con/sin trailing slash
  bodyLimit: MAX_VIDEO_UPLOAD_BYTES,
})

// Errores de multipart (archivo supera el límite): responder 413 con mensaje claro.
app.setErrorHandler((err, _req, reply) => {
  if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_FILES_LIMIT') {
    return reply.code(413).send({
      statusCode: 413,
      code: 'file_too_large',
      error: 'Payload Too Large',
      message: `El archivo supera el máximo permitido (${config.video.maxUploadMb} MB)`,
    })
  }
  if (err.statusCode) {
    return reply.code(err.statusCode).send({
      statusCode: err.statusCode,
      error: err.name || 'Error',
      message: err.message,
    })
  }
  logger.error({ err }, 'Unhandled request error')
  return reply.code(500).send({ statusCode: 500, error: 'Internal Server Error', message: err.message })
})

// CORS: en producción solo orígenes explícitos; en dev se permite todo si no se configura.
let corsOrigin = true
if (config.corsAllowedOrigins.length > 0) {
  corsOrigin = config.corsAllowedOrigins
} else if (config.nodeEnv === 'production') {
  logger.warn('CORS_ALLOWED_ORIGINS no está configurado. En producción esto bloqueará peticiones CORS.')
  corsOrigin = false
}
await app.register(cors, { origin: corsOrigin, credentials: true })

// Rate limiting global
await app.register(rateLimit, {
  global: true,
  max: 200,
  timeWindow: '1 minute',
  allowList: (req) => {
    const url = req.url.split('?')[0]
    // Eximir health y callbacks internos de Liquidsoap
    return url === '/health' || url === '/healthz' || url.startsWith('/api/streams/auth-source')
  },
})

// Parser para form-urlencoded (Icecast auth-http-source envía este formato)
// Usamos regex para cubrir charset y otras variantes
app.addContentTypeParser(/^application\/x-www-form-urlencoded/, { parseAs: 'string' }, (_req, body, done) => {
  done(null, body)
})

// WHIP envía el SDP como application/sdp (texto plano).
app.addContentTypeParser('application/sdp', { parseAs: 'string' }, (_req, body, done) => {
  done(null, body)
})

// Multipart (upload de MP3s y videos de TV)
await app.register(multipart, {
  limits: { fileSize: MAX_VIDEO_UPLOAD_BYTES },
  attachFieldsToBuffer: false,
})

// WebSocket
await app.register(websocket, {
  options: {
    maxPayload: 1048576,
    // La consola web ofrece el token de sesión como subprotocolo.
    handleProtocols: (protocols) => protocols.values().next().value,
  },
})

// Hook de auth (aplica a todo excepto /health y auth-source POST)
app.addHook('onRequest', buildAuthHook(config.agentToken, config.harborCallbackSecret))

// Health check
app.get('/health', async (request, reply) => {
  const checks = { agent: 'ok', db: 'unknown', icecast: 'unknown' }
  try {
    await dbHealthCheck()
    checks.db = 'ok'
  } catch (err) {
    checks.db = `error: ${err.message}`
  }
  try {
    const res = await fetch(`http://${config.ice.host}:${config.ice.port}/status-json.xsl`, {
      signal: AbortSignal.timeout(3000),
    })
    checks.icecast = res.ok ? 'ok' : `error: ${res.status}`
  } catch (err) {
    checks.icecast = `error: ${err.message}`
  }
  const allOk = Object.values(checks).every((v) => v === 'ok')
  reply.code(allOk ? 200 : 503).send({
    status: allOk ? 'ok' : 'degraded',
    service: 'ipstream-streaming-agent',
    version: '0.1.0',
    // SHA del commit del código que corre este nodo (build-arg AGENT_BUILD).
    // null en nodos viejos que todavía no se actualizaron.
    build: process.env.AGENT_BUILD || null,
    checks,
    timestamp: new Date().toISOString(),
  })
})

// Root
app.get('/', async () => ({
  service: 'ipstream-streaming-agent',
  version: '0.1.0',
  build: process.env.AGENT_BUILD || null,
  endpoints: {
    health: 'GET /health',
    listStreams: 'GET /api/streams',
    getStream: 'GET /api/streams/:clientId',
    streamStatus: 'GET /api/streams/:clientId/status',
    nowPlaying: 'GET /api/streams/:clientId/now-playing',
    startStream: 'POST /api/streams/:clientId/start',
    stopStream: 'POST /api/streams/:clientId/stop',
    restartStream: 'POST /api/streams/:clientId/restart',
    regenerateM3u: 'POST /api/streams/:clientId/regenerate-m3u',
    icecastStatus: 'GET /api/icecast/status',
    authSource: 'POST /api/streams/auth-source',
    authSourceDiag: 'GET /api/streams/auth-source/diag',
    liveStatus: 'WS /ws/streams/:clientId',
    listLibrary: 'GET /api/streams/:clientId/library',
    uploadTrack: 'POST /api/streams/:clientId/library/upload',
    updateTrack: 'PATCH /api/streams/:clientId/library/:trackId',
    deleteTrack: 'DELETE /api/streams/:clientId/library/:trackId',
    listPlaylists: 'GET /api/streams/:clientId/playlists',
    getPlaylist: 'GET /api/streams/:clientId/playlists/:id',
    createPlaylist: 'POST /api/streams/:clientId/playlists',
    updatePlaylist: 'PATCH /api/streams/:clientId/playlists/:id',
    deletePlaylist: 'DELETE /api/streams/:clientId/playlists/:id',
    activatePlaylist: 'POST /api/streams/:clientId/playlists/:id/activate',
    addTrackToPlaylist: 'POST /api/streams/:clientId/playlists/:id/tracks',
    removeTrackFromPlaylist: 'DELETE /api/streams/:clientId/playlists/:id/tracks/:trackId',
    reorderPlaylist: 'POST /api/streams/:clientId/playlists/:id/reorder',
    listJingles: 'GET /api/streams/:clientId/jingles',
    uploadJingle: 'POST /api/streams/:clientId/jingles/upload',
    updateJingle: 'PATCH /api/streams/:clientId/jingles/:jingleId',
    deleteJingle: 'DELETE /api/streams/:clientId/jingles/:jingleId',
    getJingleCover: 'GET /api/streams/:clientId/jingles/:jingleId/cover',
    uploadJingleCover: 'POST /api/streams/:clientId/jingles/:jingleId/cover',
    deleteJingleCover: 'DELETE /api/streams/:clientId/jingles/:jingleId/cover',
    getJingleConfig: 'GET /api/streams/:clientId/jingles/config',
    updateJingleConfig: 'PATCH /api/streams/:clientId/jingles/config',
    listSchedule: 'GET /api/streams/:clientId/schedule',
    createSchedule: 'POST /api/streams/:clientId/schedule',
    updateSchedule: 'PATCH /api/streams/:clientId/schedule/:id',
    deleteSchedule: 'DELETE /api/streams/:clientId/schedule/:id',
    currentSchedule: 'GET /api/streams/:clientId/schedule/current',
    // Video (Televisión)
    videoStatus: 'GET /api/video/:clientId/status',
    videoStart: 'POST /api/video/:clientId/start',
    videoStop: 'POST /api/video/:clientId/stop',
    videoShuffle: 'POST /api/video/:clientId/shuffle',
    videoTracks: 'GET /api/video/:clientId/tracks',
    videoUpload: 'POST /api/video/:clientId/tracks/upload',
    videoDeleteTrack: 'DELETE /api/video/:clientId/tracks/:trackId',
    videoPlaylists: 'GET /api/video/:clientId/playlists',
    videoCreatePlaylist: 'POST /api/video/:clientId/playlists',
    videoPlaylistEntries: 'GET /api/video/:clientId/playlists/:playlistId/entries',
    videoAddToPlaylist: 'POST /api/video/:clientId/playlists/:playlistId/entries',
    videoRemoveEntry: 'DELETE /api/video/:clientId/playlists/:playlistId/entries/:entryId',
    videoReorderEntries: 'PUT /api/video/:clientId/playlists/:playlistId/entries/reorder',
    videoFolders: 'GET /api/video/:clientId/folders',
    videoStorage: 'GET /api/video/:clientId/storage',
    videoHistory: 'GET /api/video/:clientId/history',
    videoDjStatus: 'GET /api/video/dj-status/:clientId',
    videoEncoders: 'GET /api/video/encoders',
    videoHooksPublish: 'POST /api/video/hooks/on-publish',
    videoHooksUnpublish: 'POST /api/video/hooks/on-unpublish',
  },
}))

// Auto-migración: asegurar tablas que el agente necesita
try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jingles (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      radioStreamId VARCHAR(191) NOT NULL,
      title VARCHAR(191) NOT NULL,
      artist VARCHAR(191),
      duration DOUBLE NOT NULL,
      fileName VARCHAR(191) NOT NULL,
      filePath VARCHAR(191) NOT NULL,
      fileSize INT NOT NULL,
      coverUrl VARCHAR(191),
      mimeType VARCHAR(191) NOT NULL DEFAULT 'audio/mpeg',
      uploadedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updatedAt DATETIME(3) NOT NULL,
      INDEX idx_jingles_client (clientId),
      INDEX idx_jingles_radio (radioStreamId)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla jingles asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla jingles')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS playlist_schedules (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      radioStreamId VARCHAR(191) NOT NULL,
      playlistId VARCHAR(191) NOT NULL,
      dayOfWeek INT NOT NULL,
      startTime VARCHAR(191) NOT NULL,
      endTime VARCHAR(191) NOT NULL,
      isActive BOOLEAN NOT NULL DEFAULT true,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updatedAt DATETIME(3) NOT NULL,
      INDEX idx_client_day (clientId, dayOfWeek, isActive),
      INDEX idx_radio_day (radioStreamId, dayOfWeek, isActive),
      CONSTRAINT fk_ps_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_ps_radio FOREIGN KEY (radioStreamId) REFERENCES radio_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla playlist_schedules asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla playlist_schedules')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS streaming_audit_logs (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      action VARCHAR(191) NOT NULL,
      payload JSON,
      ipAddress VARCHAR(45),
      userAgent VARCHAR(500),
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_audit_client_date (clientId, createdAt),
      INDEX idx_audit_action (action),
      CONSTRAINT fk_audit_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla streaming_audit_logs asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla streaming_audit_logs')
}

// Asegurar columnas de jingles en radio_streams
try {
  await pool.query(`ALTER TABLE radio_streams ADD COLUMN IF NOT EXISTS jinglePlayEvery INT NOT NULL DEFAULT 5`)
  await pool.query(`ALTER TABLE radio_streams ADD COLUMN IF NOT EXISTS jinglePlayCount INT NOT NULL DEFAULT 1`)
  logger.info('Columnas jingle en radio_streams aseguradas')
} catch (err) {
  logger.info({ err: err.message }, 'Columnas jingle en radio_streams (ya existían o ignorado)')
}

try {
  await pool.query(`ALTER TABLE radio_streams ADD COLUMN IF NOT EXISTS autoStart BOOLEAN NOT NULL DEFAULT false`)
  logger.info('Columna autoStart en radio_streams asegurada')
} catch (err) {
  logger.info({ err: err.message }, 'Columna autoStart en radio_streams (ya existía o ignorado)')
}

// autoRestart: el supervisor reinicia el stream solo si murió por caída.
// stopStream lo pone en 0 (parada intencional) y startStream/restartStream en 1.
try {
  await pool.query(`ALTER TABLE radio_streams ADD COLUMN IF NOT EXISTS autoRestart BOOLEAN NOT NULL DEFAULT true`)
  logger.info('Columna autoRestart en radio_streams asegurada')
} catch (err) {
  logger.info({ err: err.message }, 'Columna autoRestart en radio_streams (ya existía o ignorado)')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS radio_djs (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      name VARCHAR(100) NOT NULL,
      mount VARCHAR(10) NOT NULL,
      priority INT NOT NULL DEFAULT 1,
      passwordEnc TEXT,
      role VARCHAR(10) NOT NULL DEFAULT 'guest',
      isActive BOOLEAN NOT NULL DEFAULT true,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updatedAt DATETIME(3) NOT NULL,
      INDEX idx_radiodj_client (clientId),
      UNIQUE INDEX idx_radiodj_client_mount (clientId, mount),
      CONSTRAINT fk_radiodj_client FOREIGN KEY (clientId) REFERENCES radio_streams(clientId) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla radio_djs asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla radio_djs')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS play_history (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      radioStreamId VARCHAR(191) NOT NULL,
      title VARCHAR(191),
      artist VARCHAR(191),
      type VARCHAR(20) NOT NULL DEFAULT 'autodj',
      playedAt DATETIME(3) NOT NULL,
      INDEX idx_ph_client_time (clientId, playedAt DESC),
      INDEX idx_ph_radio_time (radioStreamId, playedAt DESC),
      CONSTRAINT fk_ph_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_ph_radio FOREIGN KEY (radioStreamId) REFERENCES radio_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla play_history asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla play_history')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dj_sessions (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      radioStreamId VARCHAR(191) NOT NULL,
      djId VARCHAR(191) NOT NULL,
      mount VARCHAR(10) NOT NULL,
      role VARCHAR(10) NOT NULL,
      ipAddress VARCHAR(45),
      startedAt DATETIME(3) NOT NULL,
      endedAt DATETIME(3),
      durationSeconds INT,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_djs_client_started (clientId, startedAt DESC),
      INDEX idx_djs_radio_started (radioStreamId, startedAt DESC),
      INDEX idx_djs_dj (djId),
      CONSTRAINT fk_djs_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_djs_radio FOREIGN KEY (radioStreamId) REFERENCES radio_streams(id) ON DELETE CASCADE,
      CONSTRAINT fk_djs_dj FOREIGN KEY (djId) REFERENCES radio_djs(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla dj_sessions asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla dj_sessions')
}

// Analytics (analytics-redesign): muestreo de audiencia y sesiones
try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS listener_samples (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      radioStreamId VARCHAR(191) NOT NULL,
      listeners INT NOT NULL,
      peak INT NOT NULL,
      online BOOLEAN NOT NULL DEFAULT false,
      bitrate INT,
      title VARCHAR(191),
      artist VARCHAR(191),
      timestamp DATETIME(3) NOT NULL,
      INDEX idx_ls_client_time (clientId, timestamp),
      INDEX idx_ls_radio_time (radioStreamId, timestamp),
      CONSTRAINT fk_ls_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_ls_radio FOREIGN KEY (radioStreamId) REFERENCES radio_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla listener_samples asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla listener_samples')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS viewer_samples (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      videoStreamId VARCHAR(191) NOT NULL,
      viewers INT NOT NULL,
      online BOOLEAN NOT NULL DEFAULT false,
      timestamp DATETIME(3) NOT NULL,
      INDEX idx_vs_client_time (clientId, timestamp),
      INDEX idx_vs_video_time (videoStreamId, timestamp),
      CONSTRAINT fk_vs_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_vs_video FOREIGN KEY (videoStreamId) REFERENCES video_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla viewer_samples asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla viewer_samples')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS listener_sessions (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      radioStreamId VARCHAR(191) NOT NULL,
      ip VARCHAR(45),
      country VARCHAR(2),
      city VARCHAR(128),
      device VARCHAR(20),
      browser VARCHAR(40),
      userAgent VARCHAR(500),
      bytes BIGINT NOT NULL DEFAULT 0,
      startedAt DATETIME(3) NOT NULL,
      durationSeconds INT NOT NULL DEFAULT 0,
      signature VARCHAR(64) NOT NULL,
      UNIQUE KEY uq_lsess_signature (signature),
      INDEX idx_lsess_client_start (clientId, startedAt),
      INDEX idx_lsess_radio_start (radioStreamId, startedAt),
      CONSTRAINT fk_lsess_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_lsess_radio FOREIGN KEY (radioStreamId) REFERENCES radio_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla listener_sessions asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla listener_sessions')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS viewer_sessions (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      videoStreamId VARCHAR(191) NOT NULL,
      ip VARCHAR(45),
      country VARCHAR(2),
      city VARCHAR(128),
      device VARCHAR(20),
      browser VARCHAR(40),
      userAgent VARCHAR(500),
      bytes BIGINT NOT NULL DEFAULT 0,
      startedAt DATETIME(3) NOT NULL,
      durationSeconds INT NOT NULL DEFAULT 0,
      signature VARCHAR(64) NOT NULL,
      UNIQUE KEY uq_vsess_signature (signature),
      INDEX idx_vsess_client_start (clientId, startedAt),
      INDEX idx_vsess_video_start (videoStreamId, startedAt),
      CONSTRAINT fk_vsess_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_vsess_video FOREIGN KEY (videoStreamId) REFERENCES video_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla viewer_sessions asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla viewer_sessions')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS metrics_hourly (
      clientId VARCHAR(191) NOT NULL,
      service VARCHAR(10) NOT NULL,
      bucketStartUtc DATETIME(3) NOT NULL,
      listenersAvg DOUBLE NOT NULL DEFAULT 0,
      listenersMax INT NOT NULL DEFAULT 0,
      listenerMinutes DOUBLE NOT NULL DEFAULT 0,
      sessions INT NOT NULL DEFAULT 0,
      airtimeSeconds INT NOT NULL DEFAULT 0,
      uniqueListeners INT NOT NULL DEFAULT 0,
      PRIMARY KEY (clientId, service, bucketStartUtc),
      INDEX idx_mh_client_bucket (clientId, bucketStartUtc)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla metrics_hourly asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla metrics_hourly')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS metrics_daily (
      clientId VARCHAR(191) NOT NULL,
      service VARCHAR(10) NOT NULL,
      dayLocal DATE NOT NULL,
      tz VARCHAR(64) NOT NULL,
      listenersAvg DOUBLE NOT NULL DEFAULT 0,
      listenersMax INT NOT NULL DEFAULT 0,
      listenerMinutes DOUBLE NOT NULL DEFAULT 0,
      sessions INT NOT NULL DEFAULT 0,
      airtimeSeconds INT NOT NULL DEFAULT 0,
      uniqueListeners INT NOT NULL DEFAULT 0,
      PRIMARY KEY (clientId, service, dayLocal),
      INDEX idx_md_client_day (clientId, dayLocal)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla metrics_daily asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla metrics_daily')
}

// Video tables
try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_streams (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL UNIQUE,
      status VARCHAR(20) NOT NULL DEFAULT 'off',
      mode VARCHAR(20) NOT NULL DEFAULT 'playlist',
      shuffle BOOLEAN NOT NULL DEFAULT false,
      \`repeat\` BOOLEAN NOT NULL DEFAULT true,
      autoStart BOOLEAN NOT NULL DEFAULT true,
      storageQuotaMB INT,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updatedAt DATETIME(3) NOT NULL,
      INDEX idx_video_client (clientId),
      CONSTRAINT fk_video_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla video_streams asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla video_streams')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_tracks (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      videoStreamId VARCHAR(191) NOT NULL,
      title VARCHAR(191) NOT NULL,
      filename VARCHAR(255) NOT NULL,
      filepath VARCHAR(512) NOT NULL,
      hlsPath VARCHAR(512),
      filesize BIGINT NOT NULL DEFAULT 0,
      duration DOUBLE NOT NULL DEFAULT 0,
      thumbnail VARCHAR(255),
      width INT,
      height INT,
      codec VARCHAR(31),
      status VARCHAR(20) NOT NULL DEFAULT 'ready',
      processingError TEXT,
      folderId VARCHAR(191),
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_vt_client (clientId),
      INDEX idx_vt_stream (videoStreamId),
      INDEX idx_vt_folder (folderId),
      CONSTRAINT fk_vt_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_vt_stream FOREIGN KEY (videoStreamId) REFERENCES video_streams(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla video_tracks asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla video_tracks')
}

// Migración idempotente: estado de procesamiento de video_tracks.
// Soporta subidas grandes con normalización en background (pending → processing → ready/error).
try {
  const [cols] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'video_tracks'
       AND COLUMN_NAME IN ('status', 'processingError', 'hlsPath')`
  )
  const existing = new Set((cols || []).map((c) => c.COLUMN_NAME))
  if (!existing.has('status')) {
    await pool.query(`ALTER TABLE video_tracks ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'ready' AFTER codec`)
    logger.info('Columna video_tracks.status agregada')
  }
  if (!existing.has('processingError')) {
    await pool.query(`ALTER TABLE video_tracks ADD COLUMN processingError TEXT NULL AFTER status`)
    logger.info('Columna video_tracks.processingError agregada')
  }
  if (!existing.has('hlsPath')) {
    await pool.query(`ALTER TABLE video_tracks ADD COLUMN hlsPath VARCHAR(512) NULL AFTER filepath`)
    logger.info('Columna video_tracks.hlsPath agregada')
  }
} catch (err) {
  logger.error({ err: err.message }, 'Error migrando columnas de estado en video_tracks')
}

// Columna renditions (JSON): ladder ABR por track. Null = single-rendition legado.
try {
  const [cols] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'video_tracks' AND COLUMN_NAME = 'renditions'`
  )
  if (cols.length === 0) {
    await pool.query(`ALTER TABLE video_tracks ADD COLUMN renditions JSON NULL AFTER hlsPath`)
    logger.info('Columna video_tracks.renditions agregada')
  }
} catch (err) {
  logger.error({ err: err.message }, 'Error migrando columna renditions en video_tracks')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_playlists (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      name VARCHAR(191) NOT NULL,
      shuffle BOOLEAN NOT NULL DEFAULT false,
      \`repeat\` BOOLEAN NOT NULL DEFAULT true,
      isActive BOOLEAN NOT NULL DEFAULT false,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updatedAt DATETIME(3) NOT NULL,
      INDEX idx_vp_client (clientId),
      INDEX idx_vp_active (clientId, isActive),
      CONSTRAINT fk_vp_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla video_playlists asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla video_playlists')
}

try {
  const [cols] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'video_playlists' AND COLUMN_NAME = 'isActive'`
  )
  if (cols.length === 0) {
    await pool.query(`ALTER TABLE video_playlists ADD COLUMN isActive BOOLEAN NOT NULL DEFAULT false`)
    logger.info('Columna isActive en video_playlists asegurada')
  } else {
    logger.info('Columna isActive en video_playlists (ya existía)')
  }
} catch (err) {
  logger.info({ err: err.message }, 'Columna isActive en video_playlists (ya existía o ignorado)')
}

// Columna timezone en clients: el agente la lee para evaluar la parrilla en
// la zona del cliente. Prisma la crea en su migración, pero el agente no
// depende del orden de migración de Prisma.
try {
  const [tzCols] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'clients' AND COLUMN_NAME = 'timezone'`
  )
  if (tzCols.length === 0) {
    await pool.query(`ALTER TABLE clients ADD COLUMN timezone VARCHAR(191) NOT NULL DEFAULT 'UTC'`)
    logger.info('Columna timezone en clients asegurada')
  } else {
    logger.info('Columna timezone en clients (ya existía)')
  }
} catch (err) {
  logger.info({ err: err.message }, 'Columna timezone en clients (ya existía o ignorado)')
}

// Columna currentTrackStartedAt en radio_streams: la actualiza liquidsoap
// (callback on_track → /track-started) cuando arranca cada track del AutoDJ.
// Sirve para derivar elapsed = ahora - currentTrackStartedAt en now-playing.
try {
  const [startedCols] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'radio_streams' AND COLUMN_NAME = 'currentTrackStartedAt'`
  )
  if (startedCols.length === 0) {
    await pool.query(`ALTER TABLE radio_streams ADD COLUMN currentTrackStartedAt DATETIME(3) NULL`)
    logger.info('Columna currentTrackStartedAt en radio_streams asegurada')
  } else {
    logger.info('Columna currentTrackStartedAt en radio_streams (ya existía)')
  }
} catch (err) {
  logger.info({ err: err.message }, 'Columna currentTrackStartedAt en radio_streams (ya existía o ignorado)')
}

// Columnas de reanudación de playlist: el agente las usa para rotar el m3u
// cuando una playlist vuelve después de una franja o un reinicio. Prisma las
// crea en el panel, pero el agente no debe depender del orden de despliegue.
for (const [column, definition] of [
  ['lastPlayedTrackId', 'VARCHAR(191) NULL'],
  ['resumePending', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['resumeUpdatedAt', 'DATETIME NULL'],
  ['alwaysStartFromTop', 'TINYINT(1) NOT NULL DEFAULT 0'],
]) {
  try {
    const [cols] = await pool.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'playlists' AND COLUMN_NAME = ?`,
      [column]
    )
    if (cols.length === 0) {
      await pool.query(`ALTER TABLE playlists ADD COLUMN ${column} ${definition}`)
      logger.info({ column }, 'Columna de reanudación en playlists asegurada')
    } else {
      logger.info({ column }, 'Columna de reanudación en playlists (ya existía)')
    }
  } catch (err) {
    logger.info({ column, err: err.message }, 'Columna de reanudación en playlists (ya existía o ignorado)')
  }
}

// Columna origin en dj_sessions: distingue DJs externos (harbor) de la consola
// web (webrtc/websocket). Prisma la crea, pero el agente no depende del orden.
try {
  const [originCols] = await pool.query(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dj_sessions' AND COLUMN_NAME = 'origin'`
  )
  if (originCols.length === 0) {
    await pool.query(`ALTER TABLE dj_sessions ADD COLUMN origin VARCHAR(20) NOT NULL DEFAULT 'harbor'`)
    logger.info('Columna origin en dj_sessions asegurada')
  } else {
    logger.info('Columna origin en dj_sessions (ya existía)')
  }
} catch (err) {
  logger.info({ err: err.message }, 'Columna origin en dj_sessions (ya existía o ignorado)')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_playlist_entries (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      playlistId VARCHAR(191) NOT NULL,
      trackId VARCHAR(191) NOT NULL,
      position INT NOT NULL,
      INDEX idx_vpe_playlist (playlistId, position),
      INDEX idx_vpe_track (trackId),
      CONSTRAINT fk_vpe_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_vpe_playlist FOREIGN KEY (playlistId) REFERENCES video_playlists(id) ON DELETE CASCADE,
      CONSTRAINT fk_vpe_track FOREIGN KEY (trackId) REFERENCES video_tracks(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla video_playlist_entries asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla video_playlist_entries')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_play_history (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      streamId VARCHAR(191) NOT NULL,
      trackId VARCHAR(191),
      trackType VARCHAR(20) NOT NULL DEFAULT 'music',
      title VARCHAR(191) NOT NULL,
      artist VARCHAR(191),
      thumbnail VARCHAR(255),
      playedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_vph_client (clientId, streamId, playedAt),
      CONSTRAINT fk_vph_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla video_play_history asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla video_play_history')
}

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS video_playlist_schedules (
      id VARCHAR(191) NOT NULL PRIMARY KEY,
      clientId VARCHAR(191) NOT NULL,
      videoStreamId VARCHAR(191) NOT NULL,
      playlistId VARCHAR(191) NOT NULL,
      dayOfWeek INT NOT NULL,
      startTime VARCHAR(191) NOT NULL,
      endTime VARCHAR(191) NOT NULL,
      isActive BOOLEAN NOT NULL DEFAULT true,
      createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updatedAt DATETIME(3) NOT NULL,
      INDEX idx_vps_client_day (clientId, dayOfWeek, isActive),
      INDEX idx_vps_stream_day (videoStreamId, dayOfWeek, isActive),
      CONSTRAINT fk_vps_client FOREIGN KEY (clientId) REFERENCES clients(id) ON DELETE CASCADE,
      CONSTRAINT fk_vps_stream FOREIGN KEY (videoStreamId) REFERENCES video_streams(id) ON DELETE CASCADE,
      CONSTRAINT fk_vps_playlist FOREIGN KEY (playlistId) REFERENCES video_playlists(id) ON DELETE CASCADE
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
  `)
  logger.info('Tabla video_playlist_schedules asegurada')
} catch (err) {
  logger.error({ err: err.message }, 'Error creando tabla video_playlist_schedules')
}

// Migración: sanitizar filenames con espacios en video_tracks
try {
  const [tracksWithSpaces] = await pool.query(
    `SELECT id, filename, filepath FROM video_tracks WHERE filename LIKE '% %' OR filepath LIKE '% %'`
  )
  for (const track of tracksWithSpaces || []) {
    const newFilename = track.filename.replace(/[^a-zA-Z0-9._-]/g, '_')
    const newFilepath = track.filepath.replace(/[^a-zA-Z0-9\/._-]/g, '_')
    const oldContainerPath = `/var/lib/video/${track.filepath}`
    const newContainerPath = `/var/lib/video/${newFilepath}`
    try {
      await execCmd(`docker exec ${ENCODER_CONTAINER} sh -c 'if [ -f "${oldContainerPath}" ]; then cp "${oldContainerPath}" "${newContainerPath}" && rm "${oldContainerPath}"; fi'`)
      await pool.query(
        `UPDATE video_tracks SET filename = ?, filepath = ? WHERE id = ?`,
        [newFilename, newFilepath, track.id]
      )
      logger.info({ id: track.id, old: track.filepath, new: newFilepath }, 'Migrated video track filename')
    } catch (e) {
      logger.warn({ id: track.id, err: e.message }, 'Failed to migrate video track filename')
    }
  }
} catch (err) {
  logger.warn({ err: err.message }, 'Error en migración de filenames video_tracks (no crítico)')
}

// Rutas
await app.register(streamRoutes)
await app.register(videoRoutes)
await app.register(playoutRoutes)
await app.register(tvRoutes)
await app.register(videoScheduleRoutes)
await app.register(websocketRoutes)
await app.register(libraryRoutes)
await app.register(playlistRoutes)
await app.register(jingleRoutes)
await app.register(aiIntroRoutes)
await app.register(specialRoutes)
await app.register(newsCapsuleRoutes)
await app.register(scheduleRoutes)
await app.register(monitorRoutes)
  await app.register(folderRoutes)
await app.register(migrationRoutes)
await app.register(analyticsRoutes)
await app.register(liveRoutes)

  // Reconstruir estado DJ desde Liquidsoap antes de iniciar watchers
  // (solo streams running tienen puerto telnet activo).
  try {
    await rebuildAllDjState()
    logger.info('Rebuild DJ state completado')
  } catch (err) {
    logger.warn({ err: err.message }, 'Rebuild DJ state falló (no crítico)')
  }

  // Iniciar crons
  startScheduleCron()
  startVideoScheduleCron()
  startDjWatcher()
  startRetentionCron()
startAiAnnouncementScheduler()
  startStreamSupervisor()
  startHistoryCron()
  startAnalyticsCrons()
  startSpecialScheduleCron()
  startNewsCapsuleScheduler()
  startSessionSweep((session) => endSession(session))
  await reconcileOrphanBridges()

  // Reencolar normalizaciones de video interrumpidas por un reinicio
  await recoverVideoNormalizations()

// Graceful shutdown
const shutdown = async (signal) => {
  logger.info({ signal }, 'Shutdown signal recibido')
  try {
    stopDjWatcher()
    stopRetentionCron()
    stopStreamSupervisor()
    stopHistoryCron()
    stopAnalyticsCrons()
    stopSpecialScheduleCron()
    stopSessionSweep()
    await stopAllSessions()
    await app.close()
    await pool.end()
    logger.info('Cleanup completo. Saliendo.')
    process.exit(0)
  } catch (err) {
    logger.error({ err }, 'Error durante shutdown')
    process.exit(1)
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

// Start
try {
  await app.listen({ port: config.port, host: config.host })
  logger.info(`Streaming agent escuchando en http://${config.host}:${config.port}`)
  // Deploy icecast config con per-client passwords
  deployIcecastConfig().then((r) => {
    logger.info({ ok: r.ok }, 'Deploy icecast config en startup')
  }).catch((err) => {
    logger.warn({ err: err.message }, 'Deploy icecast config en startup falló (no crítico)')
  })

  // Auto-start streams de radio
  autoStartStreams().then(async (result) => {
    logger.info({ started: result.started, failed: result.failed }, 'Auto-start radio streams completado')
    // Reconstruir estado DJ ahora que los streams running tienen telnet activo
    try {
      await rebuildAllDjState()
      logger.info('Rebuild DJ state post-auto-start completado')
    } catch (err) {
      logger.warn({ err: err.message }, 'Rebuild DJ state post-auto-start falló')
    }
  }).catch((err) => {
    logger.warn({ err: err.message }, 'Auto-start radio streams falló')
  })

  // Auto-start streams de televisión
  autoStartVideoStreams().then(() => {
    logger.info('Auto-start video streams completado')
  }).catch((err) => {
    logger.warn({ err: err.message }, 'Auto-start video streams falló')
  })
} catch (err) {
  logger.fatal({ err }, 'No se pudo arrancar el agent')
  process.exit(1)
}
