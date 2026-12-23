-- What Google Business has of the hours of the venue. synced_hash is the last body Google accepted.
CREATE TABLE google_listings (
  venue_id    CHAR(36)     NOT NULL,
  synced_hash CHAR(64)     NULL,
  synced_at   DATETIME(3)  NULL,
  failures    SMALLINT     NOT NULL DEFAULT 0,
  retry_at    DATETIME(3)  NULL,
  last_error  VARCHAR(100) NULL,
  PRIMARY KEY (venue_id),
  CONSTRAINT fk_google_listings_venue FOREIGN KEY (venue_id) REFERENCES venues (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
