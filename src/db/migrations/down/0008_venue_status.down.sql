-- Reverses 0008_venue_status.sql. Run by hand or by `pnpm migrate down`, never at startup.
DROP TABLE IF EXISTS venue_order_pauses;
DROP TABLE IF EXISTS venue_opening_hours;
DROP TABLE IF EXISTS venue_settings;
