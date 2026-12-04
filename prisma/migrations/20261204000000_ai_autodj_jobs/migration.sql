-- Progreso de la generación manual de locuciones IA ("Aplicar al AutoDJ").
-- Como el panel corre en cluster, el trabajo avanza en segundo plano y el
-- estado se comparte por DB para que cualquier worker lo pueda consultar.

CREATE TABLE `ai_autodj_jobs` (
  `id` VARCHAR(191) NOT NULL,
  `clientId` VARCHAR(191) NOT NULL,
  `playlistId` VARCHAR(191) NOT NULL,
  `playlistName` VARCHAR(191) NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'running',
  `stage` VARCHAR(24) NOT NULL DEFAULT 'preparing',
  `total` INTEGER NOT NULL DEFAULT 0,
  `completed` INTEGER NOT NULL DEFAULT 0,
  `generated` INTEGER NOT NULL DEFAULT 0,
  `totalCharacters` INTEGER NOT NULL DEFAULT 0,
  `remaining` INTEGER NOT NULL DEFAULT 0,
  `message` TEXT NULL,
  `error` TEXT NULL,
  `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `finishedAt` DATETIME(3) NULL,

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `ai_autodj_jobs_clientId_startedAt_idx` ON `ai_autodj_jobs`(`clientId`, `startedAt`);
CREATE INDEX `ai_autodj_jobs_playlistId_status_idx` ON `ai_autodj_jobs`(`playlistId`, `status`);
