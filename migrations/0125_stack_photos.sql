-- 0125 — the stack photo saves itself to HSF (price-photo-1, Operator 5.0H.172.0 / Driver 4.39.0 / hsf-driver-v116,
-- 2026-11-09). 0122-0123 are wood-from-order-1's and 0124 is day-recovery-1's (both unshipped on this base).
--
-- Additive only: five nullable columns on photo_assets and one partial unique index. No UPDATE, no DROP, nothing rewritten.
--
-- Owner (Bray, 11/9): "make it so they can just press a button and it takes that photo... it saves automatically to the
-- app and doesn't even need to be sent to us." The after photo of the finished stack stayed on the driver's phone
-- (PHOTO event stored PHONE) until he texted it or tapped "I texted it", and 11 of the weekend's 20 stops had no photo the
-- owner saw. One tap now takes it; the phone keeps it in a queue that survives a reload and uploads it on its own,
-- retrying until HSF has it (POST /api/driver/stop-photos/:stopId), and the Operator shows each stop's photos.
--
-- photo_assets (0002) was built for exactly this ("completion photo gallery: bytes in R2, metadata in D1") and never had
-- a writer from the phone. The bytes go to the private R2 bucket HSF_PHOTOS (stack-photos/<stop id>/<32 hex>), never a
-- public URL; the Operator reads them through /api/operator/photos/:id.
--
--   photo_assets.client_photo_id   the id the phone made when the photo was taken; a retry of the same upload is the
--                                  same row (the partial unique index below), never a second photo
--   photo_assets.kind              STACK (the finished stack at a delivery). NULL on any older row
--   photo_assets.taken_at          when the driver took it (the phone's clock), beside uploaded_at (when HSF got it)
--   photo_assets.width / height    as the phone reported them after shrinking (NULL when unknown)
--
-- Retention: a stack photo is a delivery record, kept with the delivery like the payment and the count (privacy.html,
-- "How long HSF keeps it"). Nothing is hard-deleted.
--
-- Rollback: the columns and the index are ignored by older code; drop the index if it must go.

ALTER TABLE photo_assets ADD COLUMN client_photo_id TEXT;
ALTER TABLE photo_assets ADD COLUMN kind TEXT;
ALTER TABLE photo_assets ADD COLUMN taken_at TEXT;
ALTER TABLE photo_assets ADD COLUMN width INTEGER;
ALTER TABLE photo_assets ADD COLUMN height INTEGER;

-- Query: one photo per (stop, phone id) so a retried upload never stores twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_stop_client ON photo_assets (route_stop_id, client_photo_id)
  WHERE client_photo_id IS NOT NULL;
