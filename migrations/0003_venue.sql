-- Venue data owned by bp-venue. Staff ids point to identity and carry no foreign key.
CREATE TABLE venues (
  id         CHAR(36)     NOT NULL,
  name       VARCHAR(120) NOT NULL,
  created_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE venue_settings (
  venue_id                    CHAR(36)    NOT NULL,
  demo_mode                   TINYINT(1)  NOT NULL DEFAULT 1,
  accepting_orders            TINYINT(1)  NOT NULL DEFAULT 1,
  min_prep_minutes            SMALLINT    NOT NULL DEFAULT 20,
  last_order_before_close_min SMALLINT    NOT NULL DEFAULT 30,
  slot_minutes                SMALLINT    NOT NULL DEFAULT 15,
  max_orders_per_slot         SMALLINT    NOT NULL DEFAULT 4,
  auto_soldout_at_zero        TINYINT(1)  NOT NULL DEFAULT 1,
  pay_at_pickup_enabled       TINYINT(1)  NOT NULL DEFAULT 1,
  online_payment_enabled      TINYINT(1)  NOT NULL DEFAULT 0,
  console_sound               TINYINT(1)  NOT NULL DEFAULT 1,
  updated_by                  CHAR(36)    NULL,
  updated_at                  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (venue_id),
  CONSTRAINT fk_venue_settings_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE opening_hours (
  id         CHAR(36)   NOT NULL,
  venue_id   CHAR(36)   NOT NULL,
  weekday    SMALLINT   NOT NULL,
  opens_at   TIME       NULL,
  closes_at  TIME       NULL,
  is_open    TINYINT(1) NOT NULL DEFAULT 1,
  applies_to VARCHAR(8) NOT NULL DEFAULT 'venue',
  PRIMARY KEY (id),
  UNIQUE KEY uq_opening_hours (venue_id, weekday, applies_to),
  CONSTRAINT fk_opening_hours_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE order_pauses (
  id             CHAR(36)     NOT NULL,
  venue_id       CHAR(36)     NOT NULL,
  paused_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resume_at      DATETIME(3)  NULL,
  reason         TEXT         NULL,
  paused_by      CHAR(36)     NOT NULL,
  paused_by_name VARCHAR(120) NOT NULL,
  ended_at       DATETIME(3)  NULL,
  ended_by       CHAR(36)     NULL,
  PRIMARY KEY (id),
  KEY idx_order_pauses_open (venue_id, ended_at),
  CONSTRAINT fk_order_pauses_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
