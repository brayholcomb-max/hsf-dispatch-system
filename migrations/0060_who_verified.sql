/* 5.0H.72 — WHO CHECKED THE MONEY, AND WHEN.
 * `payment_status` recorded a verified amount and a reconciliation status and
   never recorded WHO decided it. Reconciliation is Bray's job from this pass
   onward, and a verification with no name on it cannot be questioned, audited
   or trusted six months later.

   HISTORICAL ROWS STAY NULL ON PURPOSE. Nineteen stops carry a verified amount
   from before this column existed. Stamping a name on them now would be
   inventing evidence about who checked something, which is exactly the kind of
   tidy lie this repository refuses elsewhere. Unknown stays unknown. */
ALTER TABLE payment_status ADD COLUMN verified_by TEXT;
ALTER TABLE payment_status ADD COLUMN verified_at TEXT;
