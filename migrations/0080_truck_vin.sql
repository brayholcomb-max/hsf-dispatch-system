-- 0080 — A truck's VIN belongs to the truck asset (OS1, 2026-09-27).
--
-- A new driver's truck is identified by its VIN, not by the driver: a driver can have more than one
-- truck, and a truck can change hands. Nullable: most trucks on file were entered without one, and
-- a missing VIN is never guessed. Validity (17 characters, no I/O/Q, the North American check digit)
-- is checked on write in functions/_lib/trucks.mjs; screens show only the last six characters.
ALTER TABLE trucks ADD COLUMN vin TEXT;
CREATE INDEX IF NOT EXISTS idx_trucks_vin ON trucks (vin);
