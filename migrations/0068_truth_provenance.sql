/* 5.0H.81E P0 - PROVENANCE BESIDE THE FACT.
 *
 * past_deliveries.source
 *   How a hand-recorded delivery came to be known. MANUAL_CONFIRMED is a
 *   person saying it happened. It closes business truth and teaches nothing
 *   about time, position, counts or payment verification.
 *
 * learning_observations.provenance and capacity_observations.provenance
 *   APP_OBSERVED, MANUAL_CONFIRMED, INFERRED, QUARANTINED or PRACTICE. Learners
 *   decide eligibility from it. Existing rows read back as NULL, which every
 *   reader treats as APP_OBSERVED, because until now only the app wrote them.
 *
 * ADDITIVE ONLY. Three nullable columns.
 */
ALTER TABLE past_deliveries ADD COLUMN source TEXT;
ALTER TABLE learning_observations ADD COLUMN provenance TEXT;
ALTER TABLE capacity_observations ADD COLUMN provenance TEXT;
