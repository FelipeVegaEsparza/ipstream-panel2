-- Reanudación de playlist: guardar el último tema reproducido y si la próxima
-- activación debe continuar desde el siguiente tema.
--
-- - lastPlayedTrackId: último tema que empezó a sonar en la playlist.
-- - resumePending: la próxima generación del m3u debe arrancar después de
--   lastPlayedTrackId (se limpia cuando el primer tema vuelve a sonar).
-- - resumeUpdatedAt: diagnóstico.
-- - alwaysStartFromTop: si está activo, la playlist siempre empieza por el
--   primer tema (no retoma).

ALTER TABLE `playlists`
  ADD COLUMN `lastPlayedTrackId` VARCHAR(191) NULL,
  ADD COLUMN `resumePending` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `resumeUpdatedAt` DATETIME NULL,
  ADD COLUMN `alwaysStartFromTop` TINYINT(1) NOT NULL DEFAULT 0;
