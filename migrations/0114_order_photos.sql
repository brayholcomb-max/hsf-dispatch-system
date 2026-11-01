-- PHOTOS ON THE ORDER, FOR THE DRIVER (order-photos-1, Operator 5.0H.155.0 / Driver 4.29.0 / hsf-driver-v106).
--
-- Additive only: one new table and two indexes. No UPDATE, no DROP, nothing rewritten.
--
-- Owner (asked for a while): customers text photos of where to stack, the rack, the gate. Those lived only in Quo,
-- so the driver at the door never saw them. A photo is now attached to the ORDER (by the Operator, or by Claude
-- through the Operator API with a photo downloaded from Quo) and the driver sees it on the stop, next to the notes.
--
-- BYTES IN R2, METADATA HERE. The object lives in the private bucket bound as HSF_PHOTOS (production "hsf-photos",
-- preview "hsf-photos-review"); there is never a public URL. The Operator reads it through
-- /api/operator/orders/:id/photos/:photoId and a driver through /api/driver/order-photos/:photoId, which serves only
-- a photo of an order on that driver's own approved route.
--
-- READ LIVE, NEVER FROZEN. A route's operational_snapshot_json is what was approved and is never rewritten; a photo
-- is not planning content (it moves no load, time or price), so the route endpoint joins this table on order_id at
-- every download. A photo added after the route was approved reaches the phone on its next sync.
--
--   order_photos.object_key     the R2 key, server-made ("order-photos/<order id>/<32 hex>"), never from the client
--   order_photos.caption        optional, what the driver should take from it ("Stack between these two trees")
--   order_photos.content_type   sniffed from the bytes (image/jpeg | image/png | image/webp | image/gif)
--   order_photos.bytes          the stored size
--   order_photos.width/height   as the uploader reported them after resizing (NULL when unknown)
--   order_photos.source         OPERATOR_UPLOAD (the order sheet) | API (a script, e.g. a photo from Quo)
--   order_photos.created_by     the Operator identity that added it
--   order_photos.deleted_at/by  REMOVE: the photo leaves the order sheet and the driver's stop. The row and the
--                               object are kept (nothing is hard-deleted in HSF).
--
-- (quo-send-1 holds 0113; this one is 0114.)

CREATE TABLE IF NOT EXISTS order_photos (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders(id),
  object_key    TEXT NOT NULL,
  caption       TEXT,
  content_type  TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  width         INTEGER,
  height        INTEGER,
  source        TEXT NOT NULL DEFAULT 'OPERATOR_UPLOAD',
  created_at    TEXT NOT NULL,
  created_by    TEXT,
  deleted_at    TEXT,
  deleted_by    TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_photos_key ON order_photos (object_key);
-- Query: the photos of an order (the order sheet), and of every order on a route (the driver's download).
CREATE INDEX IF NOT EXISTS idx_order_photos_order ON order_photos (order_id, deleted_at, created_at);
