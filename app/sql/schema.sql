-- Dijalankan otomatis oleh src/db.js saat aplikasi start.
-- RDS memakai Public access No, jadi file ini tidak bisa dijalankan dari laptop.
-- Disimpan di sini sebagai dokumentasi struktur tabel.

CREATE TABLE IF NOT EXISTS tickets (
  ticketId    CHAR(36)     NOT NULL,
  ticketNo    INT UNSIGNED NOT NULL AUTO_INCREMENT,  -- nomor urut yang tampil di UI (#1, #2, ...)
  title       VARCHAR(255) NOT NULL,
  description TEXT         NULL,
  priority    ENUM('low','medium','high')         NOT NULL DEFAULT 'medium',
  status      ENUM('open','in_progress','closed') NOT NULL DEFAULT 'open',
  createdAt   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (ticketId),
  UNIQUE KEY uq_ticketNo (ticketNo)
);
