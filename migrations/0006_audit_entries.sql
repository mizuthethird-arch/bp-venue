CREATE TABLE audit_entries (
  id          CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id    CHAR(36)     NOT NULL,
  actor_id    CHAR(36)     NOT NULL,
  action      VARCHAR(60)  NOT NULL,
  entity      VARCHAR(30)  NOT NULL,
  entity_id   CHAR(36)     NOT NULL,
  data        JSON         NOT NULL,
  request_id  VARCHAR(64)  NOT NULL,
  created_at  DATETIME(3)  NOT NULL,
  INDEX audit_entries_venue_time (venue_id, created_at)
);
