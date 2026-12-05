ALTER TABLE venues
  ADD COLUMN slug           VARCHAR(60)  NULL,
  ADD COLUMN legal_name     VARCHAR(120) NULL,
  ADD COLUMN tax_id         VARCHAR(20)  NULL,
  ADD COLUMN address_line   VARCHAR(200) NULL,
  ADD COLUMN postal_code    VARCHAR(12)  NULL,
  ADD COLUMN city           VARCHAR(80)  NULL,
  ADD COLUMN country        CHAR(2)      NOT NULL DEFAULT 'ES',
  ADD COLUMN lat            DECIMAL(9,6) NULL,
  ADD COLUMN lng            DECIMAL(9,6) NULL,
  ADD COLUMN phone_e164     VARCHAR(16)  NULL,
  ADD COLUMN maps_url       VARCHAR(500) NULL,
  ADD COLUMN instagram_url  VARCHAR(500) NULL,
  ADD COLUMN default_locale CHAR(2)      NOT NULL DEFAULT 'es',
  ADD COLUMN timezone       VARCHAR(40)  NOT NULL DEFAULT 'Europe/Madrid',
  ADD COLUMN updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3);

CREATE TABLE amenities (
  venue_id   CHAR(36)     NOT NULL,
  `key`      VARCHAR(20)  NOT NULL,
  value_text VARCHAR(200) NULL,
  sort       SMALLINT     NOT NULL,
  PRIMARY KEY (venue_id, `key`),
  CONSTRAINT fk_amenities_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE faqs (
  id           CHAR(36)   NOT NULL,
  venue_id     CHAR(36)   NOT NULL,
  locale       VARCHAR(5) NOT NULL,
  question     TEXT       NOT NULL,
  answer       TEXT       NOT NULL,
  sort         SMALLINT   NOT NULL,
  is_published TINYINT(1) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_faqs_order (venue_id, sort),
  CONSTRAINT fk_faqs_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE zones (
  id       CHAR(36)    NOT NULL,
  venue_id CHAR(36)    NOT NULL,
  name     VARCHAR(40) NOT NULL,
  sort     SMALLINT    NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_zones_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE tables (
  id        CHAR(36)    NOT NULL,
  venue_id  CHAR(36)    NOT NULL,
  zone_id   CHAR(36)    NULL,
  label     VARCHAR(20) NOT NULL,
  seats     SMALLINT    NULL,
  is_active TINYINT(1)  NOT NULL,
  sort      SMALLINT    NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_tables_venue FOREIGN KEY (venue_id) REFERENCES venues (id),
  CONSTRAINT fk_tables_zone FOREIGN KEY (zone_id) REFERENCES zones (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE demo_codes (
  id         CHAR(36)      NOT NULL,
  venue_id   CHAR(36)      NOT NULL,
  code_hash  VARBINARY(64) NOT NULL,
  label      VARCHAR(40)   NULL,
  max_uses   INT           NULL,
  uses       INT           NOT NULL DEFAULT 0,
  expires_at DATETIME(3)   NULL,
  created_at DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_demo_codes_hash (venue_id, code_hash),
  CONSTRAINT fk_demo_codes_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
