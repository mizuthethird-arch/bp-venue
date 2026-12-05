CREATE TABLE special_closures (
  id             CHAR(36)     NOT NULL,
  venue_id       CHAR(36)     NOT NULL,
  date           CHAR(10)     NOT NULL,
  closed_all_day TINYINT(1)   NOT NULL,
  opens_at       TIME         NULL,
  closes_at      TIME         NULL,
  note           VARCHAR(200) NULL,
  created_by     CHAR(36)     NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_special_closures (venue_id, date),
  CONSTRAINT fk_special_closures_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
