-- CreateTable
CREATE TABLE `userMigration` (
    `oldId` VARCHAR(255) NOT NULL,
    `keycloakId` VARCHAR(255) NOT NULL,
    `status` ENUM('started', 'comments_rekeyed', 'grading_rekeyed', 'done', 'conflict', 'reversed') NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `lastError` TEXT NULL,
    `startedAt` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updatedAt` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `userMigration_keycloakId_key`(`keycloakId`),
    INDEX `userMigration_status_idx`(`status`),
    PRIMARY KEY (`oldId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
