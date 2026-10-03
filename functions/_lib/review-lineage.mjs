/* WHO A SHEET ROW IS, ACROSS EVERY EDIT THE OWNER WILL EVER MAKE.

   The "Reviewed Customers" sheet has no ID column. It is a human document: rows
   get sorted, inserted, deleted, and — the hard part — CORRECTED. A row starts
   as a bare Google display name and slowly gains a customer, a phone, a
   household, a date. Every field on it is mutable.

   Pass 5.0H.2 keyed identity on `sha256(reviewer_name | confirmed_date)`. That
   survived sorting, which was the bug it was written to fix. It did not survive
   the owner fixing a typo in the date, which forked one reviewer into two
   records — two matches, two bonuses, two chances to thank the same person for
   the same review.

   So identity here is a LINEAGE: an id minted once by the server and never
   changed, whatever the sheet later says. The sheet no longer holds identity;
   it holds EVIDENCE, and this module's whole job is deciding which existing
   lineage a row's evidence points at.

   THE LADDER, strongest first. Each rung is only taken when it resolves to
   exactly ONE lineage:

     1. an immutable source review id            — needs nothing else
     2. a decision an Operator already confirmed — never revisited automatically
     3. name AND date both match exactly         — nothing changed
     4. name matches, date differs, AND a full phone number or the related
        customer also matches                    — a corrected date
     5. date matches, name differs, AND a full phone number or the related
        customer also matches                    — a corrected name, flagged
     6. nothing matches                          — a genuinely new reviewer

   Anything else FAILS CLOSED, including a bare name match on a different date.
   That last one was rung 2 until 5.0H.4, and it was wrong: two Google accounts
   can share a display name, and folding them together moves a match, a
   thank-you and a $5 driver bonus from one real person to another with nothing
   about the result looking wrong afterwards.

   The cost of a guess here is thanking the wrong person or paying the wrong
   bonus. The cost of failing closed is a task on the Operator's screen. */

export function nameKey(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function dateKey(raw) {
  return String(raw || '').trim().toLowerCase();
}

/* Digits only, so "(555) 123-4567" and "5551234567" are one number. Anything
   under ten digits is treated as absent rather than as weak evidence — a
   four-digit fragment matching another four-digit fragment is not a person. */
export function phoneKey(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

export function customerKey(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export const LINEAGE = {
  MATCHED_SOURCE_ID: 'MATCHED_SOURCE_ID',
  MATCHED_EXACT: 'MATCHED_EXACT',
  MATCHED_OPERATOR_CONFIRMED: 'MATCHED_OPERATOR_CONFIRMED',
  MATCHED_DATE_CORRECTED: 'MATCHED_DATE_CORRECTED',
  MATCHED_NAME_CORRECTED: 'MATCHED_NAME_CORRECTED',
  NEW: 'NEW',
  AMBIGUOUS: 'AMBIGUOUS'
};

/* An immutable identifier from the source, if the sheet ever carries one.

   Google's own review id, or the canonical review permalink, are the only
   things on that sheet that cannot be retyped into meaning somebody else. The
   sheet does not have such a column today — `COLUMNS` in bridge.js shows what
   it does have — so this returns null for every real row right now. It is here
   because the moment a "Review ID" or "Review link" column is added, identity
   should stop being guesswork, and the code should already know what to do
   with it rather than needing this argument had again.

   Normalization: trimmed, lowercased, and for a URL reduced to the review
   identifier itself so that a link copied with tracking parameters is the same
   review as one copied without. */
export function sourceReviewKey(evidence) {
  const v = validateSourceIdentity(evidence);
  return v.key;
}

/* VALIDATED OR NOTHING.

   The 5.0H.5 version of this function fell back to `raw.toLowerCase()` when
   nothing matched — meaning ANY nonblank cell became a strong identity. Type
   "same as above" into a Review ID column twice and two strangers merge; paste
   a random URL and it out-ranks every other rung of the ladder. An identity
   that can be created by a typo is not an identity.

   What validates:
     * a bare review id: 16–128 chars of [A-Za-z0-9_=-], no spaces — the shape
       of Google's opaque review identifiers;
     * a Google review permalink: an http(s) URL whose host is google.com or a
       subdomain (or maps.app.goo.gl), carrying a review token of 8+ id-chars
       either in the path under /review(s)/ or as a ?review=/?reviewId= query
       parameter. Tracking parameters are irrelevant because the token, not the
       URL string, is the key.

   Anything else returns { key: null } with a reason. The raw value is PRESERVED
   on the row for a person to look at — it is evidence for a human, just not an
   identity for a machine. */
export function validateSourceIdentity(evidence) {
  const rawId = String((evidence && evidence.source_review_id) || '').trim();
  const rawUrl = String((evidence && evidence.review_url) || '').trim();

  if (rawId) {
    if (/^[A-Za-z0-9_=-]{16,128}$/.test(rawId)) {
      return { key: rawId.toLowerCase(), kind: 'ID', raw: rawId };
    }
    return { key: null, kind: 'INVALID_ID', raw: rawId,
      why: 'The Review ID column holds "' + rawId.slice(0, 40) + '", which is not shaped like ' +
        'a review identifier. It was kept for a person to look at, not used as identity.' };
  }

  if (rawUrl) {
    let url = null;
    try { url = new URL(rawUrl); } catch { /* not a URL */ }
    const host = url ? url.hostname.toLowerCase() : '';
    const googleHost = host === 'google.com' || host.endsWith('.google.com') ||
      host === 'maps.app.goo.gl' || host === 'goo.gl';
    if (url && (url.protocol === 'https:' || url.protocol === 'http:') && googleHost) {
      const fromPath = url.pathname.match(/\/reviews?\/([A-Za-z0-9_-]{8,})/i);
      const fromQuery = (url.search || '').match(/[?&]review(?:Id)?=([A-Za-z0-9_-]{8,})/i);
      const token = (fromPath && fromPath[1]) || (fromQuery && fromQuery[1]) || null;
      if (token) return { key: token.toLowerCase(), kind: 'URL', raw: rawUrl };
    }
    return { key: null, kind: 'INVALID_URL', raw: rawUrl,
      why: 'The Review link column holds "' + rawUrl.slice(0, 60) + '", which is not a ' +
        'parseable Google review permalink. It was kept for a person to look at, not used ' +
        'as identity.' };
  }

  return { key: null, kind: 'NONE', raw: '' };
}

/* THE HEADER CONTRACT, SHARED WITH THE APPS SCRIPT.

   The poller and the server must agree on which columns carry the two fields
   the duplicate manifest is built from. The variants here are the single
   source of truth: apps-script/Code.gs carries a copy of this exact list (it
   cannot import), and tests/backend/review-identity-contract keeps the two in
   sync by reading both files.

   A rename outside these variants must FAIL LOUDLY on both sides — the Apps
   Script refuses to build a manifest it knows is empty, and the server refuses
   rows it cannot find a reviewer name in — because a silently empty manifest
   turns off duplicate detection while everything looks green. */
export const REVIEWER_HEADER_VARIANTS = {
  name: ['google reviewer', 'reviewer name', 'reviewer'],
  /* THE DATE THAT FORMS IDENTITY IS THE CONFIRMATION DATE, and only that (P5C, 2026-09-20).
   *
   * A row's identity here is `reviewer name | confirmed date` — the two things that do not
   * change when the sheet is tidied. The needle list used to end in a bare 'date', which
   * matches ANY header containing the word, and `resolveReviewHeaders` takes the FIRST header
   * that matches in sheet order.
   *
   * P5C asks the owner to add a "Review Date" column, because HSF currently has no real review
   * dates at all. On a sheet where that column sits to the LEFT of "Review Confirmed Date",
   * the bare needle would have picked it — and every existing row's identity would have
   * silently changed. Lineage, matches, thank-yous and bonuses all hang off that identity, so
   * the cost of getting it wrong is somebody else's $5 and somebody else's match.
   *
   * `dateExclude` is what keeps a review date out of identity no matter where the owner puts
   * the column. */
  date: ['confirmed date', 'review confirmed', 'date confirmed', 'date'],
  dateExclude: ['review date', 'date of review', 'reviewed on', 'create time', 'createtime'],
  id:   ['review id', 'google review id', 'review_id'],
  url:  ['review link', 'review url', 'permalink']
};

export function resolveReviewHeaders(headerNames) {
  const lower = (headerNames || []).map((h) => String(h || '').toLowerCase().trim());
  const find = (needles, exclude) => {
    const i = lower.findIndex((h) =>
      needles.some((n) => h.indexOf(n) !== -1) &&
      !(exclude || []).some((n) => h.indexOf(n) !== -1));
    return i === -1 ? null : headerNames[i];
  };
  /* PREFER AN EXPLICIT CONFIRMATION HEADER over a bare "Date", whatever order the columns sit
     in. Sheet order must not decide what a row's identity is. */
  const findDate = () => {
    const explicit = find(['confirmed date', 'review confirmed', 'date confirmed'],
                          REVIEWER_HEADER_VARIANTS.dateExclude);
    return explicit || find(['date'], REVIEWER_HEADER_VARIANTS.dateExclude);
  };
  const out = {
    name: find(REVIEWER_HEADER_VARIANTS.name),
    date: findDate(),
    id: find(REVIEWER_HEADER_VARIANTS.id),
    url: find(REVIEWER_HEADER_VARIANTS.url)
  };
  out.missing = ['name', 'date'].filter((k) => !out[k]);
  return out;
}

/* Poll-wide immutable-identity claims. The manifest carries them as `id:<key>`
   lines beside the `name|date` lines, and any key claimed by more than one row
   in the same sheet read means the sheet holds two rows for one review — a
   data error a machine must not resolve by merging. */
export function duplicateSourceIds(manifest) {
  const counts = new Map();
  for (const raw of manifest || []) {
    const e = String(raw || '').trim().toLowerCase();
    if (!e.startsWith('id:')) continue;
    const k = e.slice(3);
    if (!k) continue;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const dupes = new Set();
  for (const [k, n] of counts) if (n > 1) dupes.add(k);
  return dupes;
}

/* Resolve one row's evidence against the lineages already on file.

   `existing` is every review_source_row for this sheet — passed in rather than
   queried here so the caller reads it once per poll instead of once per row,
   and so this function can be tested with no database at all.

   THE RULE THAT CHANGED IN 5.0H.4, AND WHY.

   The ladder used to treat "one existing row with this exact name, on a
   different date" as a corrected date, and folded the two into one lineage. The
   reasoning was that a Google account leaves one review per business and edits
   it — which is true of ONE account, and irrelevant, because two different
   accounts can share a display name. There is more than one Lyle Smith.

   Merging them is not a cosmetic error. It moves a match, a thank-you and a $5
   driver bonus from one real person to another, and nothing about the result
   looks wrong afterwards.

   So a NAME IS NEVER IDENTITY. A changed or cleared date is not evidence that
   the reviewer is the same person. Same-name rows are folded together only when
   something that is hard to be accidentally right about also agrees:

     * an immutable source review id, if the sheet ever has one; or
     * a full ten-digit phone number that matches; or
     * the related customer the OWNER typed in, matching exactly.

   Without one of those, both opportunities are preserved, neither is credited
   or thanked, and a person decides. */
export function resolveLineage(evidence, existing) {
  const nk = nameKey(evidence.reviewer_name);
  const dk = dateKey(evidence.confirmed_date);
  const pk = phoneKey(evidence.phone);
  const ck = customerKey(evidence.related_customer);
  const sk = sourceReviewKey(evidence);

  if (!nk && !sk) {
    return { decision: LINEAGE.AMBIGUOUS, lineage_id: null,
      why: 'The row has no reviewer name, so there is nothing to identify it by.' };
  }

  /* 1. AN IMMUTABLE SOURCE ID. The only rung that needs no corroboration,
        because it is the one field on the row that cannot be retyped into
        meaning a different person. */
  if (sk) {
    const bySource = existing.filter((r) => sourceReviewKey(r) === sk);
    if (bySource.length === 1) {
      return { decision: LINEAGE.MATCHED_SOURCE_ID,
        lineage_id: bySource[0].lineage_id || bySource[0].id, row: bySource[0] };
    }
    if (bySource.length > 1) {
      return { decision: LINEAGE.AMBIGUOUS, lineage_id: null,
        why: 'Two rows already on file carry that same review id. That should not be ' +
          'possible — check the sheet before anything is credited.' };
    }
  }

  /* 2. A HUMAN ALREADY DECIDED. An Operator who confirmed which reviewer a row
        belongs to has made a decision the poller must not quietly revisit. */
  const confirmed = existing.filter((r) =>
    r.lineage_confirmed_by && nameKey(r.reviewer_name) === nk && dateKey(r.confirmed_date) === dk);
  if (confirmed.length === 1) {
    return { decision: LINEAGE.MATCHED_OPERATOR_CONFIRMED,
      lineage_id: confirmed[0].lineage_id || confirmed[0].id, row: confirmed[0],
      why: 'Confirmed by ' + confirmed[0].lineage_confirmed_by + '. Automatic evidence ' +
        'cannot change it.' };
  }

  /* 3. NOTHING CHANGED. Name and date both match exactly — the ordinary case,
        and the one that costs nothing. */
  const exact = existing.filter((r) => nameKey(r.reviewer_name) === nk && dateKey(r.confirmed_date) === dk);
  if (exact.length === 1) {
    return { decision: LINEAGE.MATCHED_EXACT, lineage_id: exact[0].lineage_id || exact[0].id, row: exact[0] };
  }
  if (exact.length > 1) {
    return { decision: LINEAGE.AMBIGUOUS, lineage_id: null,
      why: exact.length + ' rows already on file have this exact name and date. ' +
        'Tell them apart in the sheet, or match them by hand.' };
  }

  /* 4. THE DATE WAS CORRECTED — but only if something else agrees.

        A full phone number or the customer the owner typed is evidence about a
        PERSON. A shared display name is not. */
  const byName = existing.filter((r) => nameKey(r.reviewer_name) === nk);
  if (byName.length) {
    const corroborated = byName.filter((r) => {
      const rp = phoneKey(r.phone), rc = customerKey(r.related_customer);
      return (pk && rp && rp === pk) || (ck && rc && rc === ck);
    });

    if (corroborated.length === 1) {
      return {
        decision: LINEAGE.MATCHED_DATE_CORRECTED,
        lineage_id: corroborated[0].lineage_id || corroborated[0].id, row: corroborated[0],
        why: 'The confirmed date changed from "' + (corroborated[0].confirmed_date || 'blank') +
          '" to "' + (evidence.confirmed_date || 'blank') + '", and the phone or customer on ' +
          'the row still matches. Treated as the same reviewer.'
      };
    }

    /* Same name, no corroboration. Two different people is a real possibility,
       and guessing wrong moves a bonus between them. */
    return {
      decision: LINEAGE.AMBIGUOUS, lineage_id: null,
      why: byName.length === 1
        ? 'Someone with this exact name is already on file, on a different date (' +
          (byName[0].confirmed_date || 'blank') + ' vs ' + (evidence.confirmed_date || 'blank') +
          '). That could be the same person after a date correction, or a different ' +
          'person with the same display name — two Google accounts can share one. ' +
          'Nothing was merged, credited or thanked. Add the phone or the customer to one ' +
          'of the rows, or match them by hand.'
        : byName.length + ' reviewers on file share this name. Which one this row is has ' +
          'to be a person\'s decision.'
    };
  }

  /* 5. THE NAME WAS CORRECTED. Accepted only with the date PLUS a full phone
        number or the customer — never a shared date alone, because a Saturday
        produces a dozen reviews. */
  if (dk && (pk || ck)) {
    const byOther = existing.filter((r) => {
      if (dateKey(r.confirmed_date) !== dk) return false;
      const rp = phoneKey(r.phone), rc = customerKey(r.related_customer);
      return (pk && rp === pk) || (ck && rc === ck);
    });
    if (byOther.length === 1) {
      return {
        decision: LINEAGE.MATCHED_NAME_CORRECTED,
        lineage_id: byOther[0].lineage_id || byOther[0].id, row: byOther[0],
        needs_review: true,
        why: 'The reviewer name changed from "' + (byOther[0].reviewer_name || 'blank') +
          '" to "' + evidence.reviewer_name + '", but the date and contact details still ' +
          'match. Kept as the same person — please confirm that is right.'
      };
    }
    if (byOther.length > 1) {
      return { decision: LINEAGE.AMBIGUOUS, lineage_id: null,
        why: 'This row could be any of ' + byOther.length + ' reviewers already on file. ' +
          'A shared address and surname can still be a different adult.' };
    }
  }

  return { decision: LINEAGE.NEW, lineage_id: null };
}

/* ---------------------------------------------------------------------------
   THE POLL MANIFEST — how duplicates are caught ACROSS chunks
   ---------------------------------------------------------------------------

   5.0H.2 detected duplicate identities with a Map built inside one request.
   Apps Script sends the sheet in 50-row chunks, and that Map was recreated on
   every chunk — so two rows for the same person in chunks 1 and 7 were never
   compared, and the second quietly overwrote the first. The claim "two rows
   claiming one identity are both refused" was true only within a chunk.

   The fix deliberately stores NOTHING. Apps Script reads the whole used range
   once and sends, with EVERY chunk, a manifest of `name|date` for all rows in
   the poll. That is roughly 30 bytes a row — 15KB for a 500-row sheet, which
   fits in a request with room to spare. Each chunk can then independently
   compute the same full-poll duplicate set, with no staging table, no
   cross-request state, and no extra writes.

   Two properties this buys, both of which matter more than the elegance:
     * the steady-state write budget is untouched — an unchanged row still costs
       nothing, and a completed poll still costs one heartbeat;
     * a chunk that arrives out of order, twice, or alone reaches exactly the
       same conclusion, so a retry is free. */

export function manifestEntry(reviewerName, confirmedDate) {
  return nameKey(reviewerName) + '|' + dateKey(confirmedDate);
}

/* Every entry that appears more than once in the whole poll. */
export function duplicateIdentities(manifest) {
  const counts = new Map();
  for (const raw of manifest || []) {
    const e = String(raw || '').trim().toLowerCase();
    if (!e || e.startsWith('|')) continue;          // no name: skipped, not duplicated
    counts.set(e, (counts.get(e) || 0) + 1);
  }
  const dupes = new Set();
  for (const [k, n] of counts) if (n > 1) dupes.add(k);
  return dupes;
}

/* A chunk carrying a row the manifest never mentioned means the manifest and
   the rows disagree — a truncated read, a sheet edited mid-poll, or a client
   that did not build the manifest from the same range. Any of those makes the
   duplicate check unsound, so the poll is refused rather than half-trusted. */
export function verifyChunkAgainstManifest(rows, manifestSet) {
  const missing = [];
  for (const row of rows || []) {
    const v = row && row.values ? row.values : {};
    /* Header-variant tolerant, like everything else that reads a row. The
       5.0H.5 version hardcoded 'Google Reviewer Name', so a sheet using any
       accepted variant failed THIS check while mapping fine everywhere else —
       the exact split-brain the shared contract exists to prevent. */
    const headers = resolveReviewHeaders(Object.keys(v));
    const name = (headers.name ? v[headers.name] : v.reviewer_name) ?? '';
    if (!nameKey(name)) continue;                    // spacer rows are fine
    const date = (headers.date ? v[headers.date] : v.confirmed_date) ?? '';
    const entry = manifestEntry(name, date);
    if (!manifestSet.has(entry)) missing.push(row.row_number ?? null);
  }
  return missing;
}

/* Every distinct entry in the manifest, so the server can check that the
   manifest itself covers the rows it claims to. */
export function manifestSet(manifest) {
  const s = new Set();
  for (const raw of manifest || []) {
    const e = String(raw || '').trim().toLowerCase();
    if (e) s.add(e);
  }
  return s;
}
