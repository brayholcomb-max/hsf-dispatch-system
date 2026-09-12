-- 5.0H.81 Stage A — ROUTE TRUTH ON THE PHONE'S READINESS RECEIPT
--
-- On 2026-09-12 both of the driver's phones reported READY all morning while no
-- route existed anywhere. The verdict answers "can this phone run a route"
-- (app cached, storage kept, identity intact). Whether the phone HOLDS a route
-- for the day is a separate fact, and the Operator could not tell "phone fine,
-- route missing" from "phone broken". Two columns, both nullable, so a receipt
-- from an older build still records.
ALTER TABLE device_readiness ADD COLUMN route_ready INTEGER;
ALTER TABLE device_readiness ADD COLUMN route_on_server TEXT;
