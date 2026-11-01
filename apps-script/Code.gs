/**
 * HSF OPERATIONS BRIDGE — order intake and the review sheet.
 *
 * READ-ONLY, and the manifest says so honestly: this project declares
 * spreadsheets.readonly and every function in it only reads. The optional
 * operations-backup mirror WRITES a spreadsheet, so it lives in its own project
 * with its own scope rather than quietly upgrading this one to read-write.
 * See apps-script/optional-mirror/README.md.
 *
 * Reads both order sheets on a timer and posts anything new to the HSF backend.
 *
 * WHY A TIMER AND NOT onEdit / onChange:
 * Google's own documentation is explicit that installable triggers do NOT fire
 * for rows written by scripts or by the Sheets API. Website form submissions and
 * API writes are exactly that. An onEdit-based bridge would appear to work when
 * you type a row by hand and then silently miss every real customer order — the
 * worst possible failure. A one-minute clock trigger has no such blind spot.
 *
 * WHAT THIS SCRIPT WILL NEVER DO:
 *   - modify a row
 *   - delete a row
 *   - reorder or sort a sheet
 * The sheets are HSF's fallback record. This script only ever reads them.
 *
 * SAFETY:
 *   - the last row it processed is remembered per sheet, so it catches up after
 *     any outage instead of losing the rows that arrived meanwhile
 *   - the backend is idempotent on (spreadsheet, sheet, row), so re-sending is
 *     harmless and a crash mid-batch costs nothing
 *   - the shared secret lives in Script Properties, never in a cell
 */

/** ---- CONFIGURATION ---------------------------------------------------- */

var HSF_ENDPOINT = 'https://sop-20i.pages.dev/api/intake/bridge';
var HSF_REVIEW_ENDPOINT = 'https://sop-20i.pages.dev/api/reviews/bridge';

var SOURCES = [
  {
    id: 'SOURCE_A',
    label: 'CURRENT WEBSITE',
    spreadsheetId: '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx',
    sheetName: 'Orders'
  },
  {
    id: 'SOURCE_B',
    label: 'BACKUP FORM',
    spreadsheetId: '1PLACEHOLDERgoogleId0xxxxxxxxxxxxxxxxxxxxxxx',
    sheetName: 'Form Responses 1'
  }
];

/**
 * The master review sheet. Handled separately from the order sources because it
 * behaves differently: rows are EDITED as the owner works out who a reviewer
 * was, so this one re-sends rows it has already seen when their contents
 * change. The backend updates the evidence rather than creating a second
 * review.
 */
var REVIEW_SOURCE = {
  id: 'REVIEW_SOURCE',
  label: 'REVIEWED CUSTOMERS',
  spreadsheetId: '1PLACEHOLDERgoogleId2xxxxxxxxxxxxxxxxxxxxxxx',
  sheetName: 'Reviewed Customers'
};

/** How many rows to send in one request. Keeps a catch-up after a long outage
 *  from timing out the script. */
var BATCH_LIMIT = 50;

/** ---- SETUP (run these once, by hand) ---------------------------------- */

/**
 * ONE FUNCTION THE OWNER RUNS. THE ONLY ONE.
 *
 * The setup used to be: find setUpSecret in a dropdown, run it, delete the
 * secret you just pasted, find testConnection, run it, read the log, find
 * installTrigger, run it. Seven steps across three functions, in a dropdown
 * that is genuinely awkward on a laptop trackpad, where picking the wrong entry
 * does nothing visible and picking the right one looks identical.
 *
 * It is also the FIRST function in this file, which matters: the Apps Script
 * editor defaults its Run selection to whatever is defined first. So the
 * default action is now the correct action, and setup is: open the project,
 * press Run, read one line.
 *
 * It checks before it installs. A trigger that polls with a bad credential
 * fails silently once a minute forever, and the whole point of checking first
 * is that nobody finds out about that a week later.
 */
function setUpHsfBridge() {
  var out = [];

  var secret = PropertiesService.getScriptProperties().getProperty('HSF_BRIDGE_SECRET');
  if (!secret) {
    Logger.log('NOT READY — no bridge secret stored.\n\n' +
      'Add it in Project Settings > Script Properties:\n' +
      '  Property: HSF_BRIDGE_SECRET\n' +
      '  Value:    the value from HSF_BRIDGE_SECRET.txt\n\n' +
      'Then run this again.');
    return;
  }

  /* The real POST path, with an empty batch: writes nothing, creates no order,
     and proves HSF accepts this script's credential. */
  var probe = UrlFetchApp.fetch(HSF_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({
      source_id: SOURCES[0].id,
      spreadsheet_id: SOURCES[0].spreadsheetId,
      sheet_name: SOURCES[0].sheetName,
      rows: []
    }),
    muteHttpExceptions: true
  });
  var code = probe.getResponseCode();
  if (code === 401) {
    Logger.log('NOT READY — HSF refused this script\u2019s secret.\n\n' +
      'The value in Project Settings > Script Properties does not match the one ' +
      'the live site expects. Fix it, then run this again.\n\n' +
      'The trigger was NOT installed. That is deliberate: a poller with a bad ' +
      'secret fails silently once a minute and nobody notices for a week.');
    return;
  }
  if (code < 200 || code >= 300) {
    Logger.log('NOT READY — HSF answered ' + code + ':\n' +
      probe.getContentText().slice(0, 300) + '\n\nThe trigger was NOT installed.');
    return;
  }
  out.push('Secret accepted by HSF.');

  /* Every sheet this script is supposed to read, checked by name so a sharing
     problem is reported here rather than as a silent empty poll later. */
  for (var i = 0; i < SOURCES.length; i++) {
    try {
      var meta = spreadsheetTabs(SOURCES[i].spreadsheetId, SOURCES[i].label);
      var found = meta.tabs.indexOf(SOURCES[i].sheetName) !== -1;
      out.push(found
        ? '  ' + SOURCES[i].label + ': readable ("' + meta.title + '")'
        : '  ' + SOURCES[i].label + ': OPENED "' + meta.title + '" BUT IT HAS NO TAB ' +
          'NAMED "' + SOURCES[i].sheetName + '". Tabs it does have: ' + meta.tabs.join(', '));
    } catch (e) {
      out.push('  ' + SOURCES[i].label + ': CANNOT READ IT — ' + e.message);
    }
  }

  installTrigger();
  var mine = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'pollAllSources';
  });
  out.push('Poll triggers installed: ' + mine.length + ' (expected exactly 1).');

  out.push('');
  out.push('READY. Orders will start arriving within a minute.');
  Logger.log(out.join('\n'));
}


/**
 * Store the bridge secret. Run this ONCE from the editor, then DELETE the
 * secret from the function body and save again so it is not in the source.
 */
function setUpSecret() {
  var secret = 'PASTE_THE_BRIDGE_SECRET_HERE';
  if (secret.indexOf('PASTE_') === 0) {
    throw new Error('Put the real bridge secret in setUpSecret() before running it.');
  }
  PropertiesService.getScriptProperties().setProperty('HSF_BRIDGE_SECRET', secret);
  Logger.log('Secret stored. Now remove it from the function body and save.');
}

/** Create the one-minute trigger. Safe to run twice: it clears its own first. */
function installTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === 'pollAllSources') {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }
  ScriptApp.newTrigger('pollAllSources').timeBased().everyMinutes(1).create();
  Logger.log('Trigger installed: pollAllSources every minute.');
}

/** ---- THE POLLER ------------------------------------------------------- */

function pollAllSources() {
  for (var i = 0; i < SOURCES.length; i++) {
    try {
      pollSource(SOURCES[i]);
    } catch (err) {
      /* One broken sheet must not stop the other. */
      Logger.log('Source ' + SOURCES[i].id + ' failed: ' + err);
    }
  }
  /* Reviews last, and in its own try: this is customer-relationship work, and
     a problem with it must never delay or break order intake. */
  try {
    pollReviewSource();
  } catch (err) {
    Logger.log('Review source failed: ' + err);
  }
}

/**
 * The review sheet, which is edited rather than only appended.
 *
 * We cannot just track "last row" here — a row from March can gain a phone
 * number in August, and that is exactly the information that makes a
 * thank-you possible. So this sends a rolling window of recent rows every
 * time, and the backend decides what actually changed. Cheap, and it means a
 * late edit is never missed.
 */
function pollReviewSource() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('HSF_BRIDGE_SECRET');
  if (!secret) throw new Error('No bridge secret stored. Run setUpSecret() first.');

  var grid = readSheetGrid(REVIEW_SOURCE.spreadsheetId, REVIEW_SOURCE.sheetName,
    REVIEW_SOURCE.label || 'Reviewed Customers');
  var lastRow = grid.lastRow;
  var lastCol = grid.lastCol;

  /* A ONE-POLL IDENTITY, so several HTTP chunks are still one sheet read.

     The backend cannot detect two rows for the same reviewer if it only ever
     sees fifty at a time — which is exactly what happened before: duplicates in
     different chunks were never compared and the second overwrote the first. So
     every chunk carries the same poll_id and the same MANIFEST: one
     "name|date" string per row for the WHOLE read. About thirty bytes a row, so
     a five-hundred-row sheet adds fifteen kilobytes to each request, and any
     single chunk can independently work out the full duplicate set with no
     staging table and no extra database writes. */
  var pollId = Utilities.getUuid();

  /* An empty or header-only sheet is a perfectly normal state, and it must
     still produce a completed poll — otherwise the source would read STALLED
     the whole time the owner simply had no reviews yet. */
  if (lastRow < 2 || lastCol < 1) {
    postReviewChunk(secret, {
      poll_id: pollId, chunk_index: 0, chunk_count: 1, total_rows: 0,
      manifest: [], rows: [], poll_complete: true,
      poll_totals: { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                     rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 }
    });
    Logger.log('Reviews: sheet is empty; recorded a completed poll.');
    return;
  }

  var headers = grid.rows[0];

  /* THE COMPLETE USED RANGE, not a rolling window.

     This used to read only the last 500 rows. A row from March that gains a
     phone number in August is the whole reason this sync exists — and once the
     sheet passed 500 rows, March fell off the end and no one was told. The
     entire range is read now, and if it is ever too large to send in one run
     the overflow is REPORTED so the source shows as unhealthy. Silence would
     mean the owner never learns that some reviews stopped syncing. */
  var HARD_CEILING = 5000;
  var totalDataRows = lastRow - 1;
  var overflow = Math.max(0, totalDataRows - HARD_CEILING);
  var readFrom = 2;
  var readCount = Math.min(totalDataRows, HARD_CEILING);
  var values = grid.rows.slice(readFrom - 1, readFrom - 1 + readCount);

  /* THE HEADER CONTRACT — a copy of REVIEWER_HEADER_VARIANTS in
     functions/_lib/review-lineage.mjs, because Apps Script cannot import it.
     tests/backend/review-identity-contract keeps the two lists identical, so a
     variant added on one side without the other fails the build.

     5.0H.5 hardcoded 'Google Reviewer Name' here while the server matched
     variants loosely. Rename the column and the server kept importing rows —
     but THIS builder found nothing, sent an empty manifest, and duplicate
     detection silently turned off while every light stayed green. Now: the
     columns are resolved by the same variants, and if the name or date column
     cannot be found the run THROWS. A failed run writes no heartbeat, so the
     source shows stale in Operator — loud, not silently blind. */
  var HEADER_VARIANTS = {
    name: ['google reviewer', 'reviewer name', 'reviewer'],
    /* IDENTITY IS BUILT FROM THE CONFIRMATION DATE, NEVER FROM A REVIEW DATE (P5C, 2026-09-20).
       HSF asks the owner to add a "Review Date" column, because it currently holds no real
       review dates at all. The bare 'date' needle below matches any header containing the word
       and takes the FIRST one in column order — so on a sheet where "Review Date" sits to the
       left of "Review Confirmed Date", THIS builder would key identity on one column while the
       server keyed it on another, and every poll would be refused as inconsistent. The
       exclusion list is what stops that, and it is part of the contract the identity suite
       checks against functions/_lib/review-lineage.mjs. */
    date: ['confirmed date', 'review confirmed', 'date confirmed', 'date'],
    dateExclude: ['review date', 'date of review', 'reviewed on', 'create time', 'createtime'],
    id:   ['review id', 'google review id', 'review_id'],
    url:  ['review link', 'review url', 'permalink']
  };
  function findHeader(needles, exclude) {
    for (var h = 0; h < headers.length; h++) {
      var low = String(headers[h] || '').toLowerCase();
      var barred = false;
      for (var x = 0; exclude && x < exclude.length; x++) {
        if (low.indexOf(exclude[x]) !== -1) { barred = true; break; }
      }
      if (barred) continue;
      for (var n = 0; n < needles.length; n++) {
        if (low.indexOf(needles[n]) !== -1) return String(headers[h]);
      }
    }
    return null;
  }
  var nameHeader = findHeader(HEADER_VARIANTS.name);
  /* An explicit confirmation header wins wherever it sits; a bare "Date" is only the fallback.
     Column ORDER must never decide what a row's identity is. */
  var dateHeader = findHeader(['confirmed date', 'review confirmed', 'date confirmed'],
                              HEADER_VARIANTS.dateExclude) ||
                   findHeader(['date'], HEADER_VARIANTS.dateExclude);
  var idHeader = findHeader(HEADER_VARIANTS.id);
  var urlHeader = findHeader(HEADER_VARIANTS.url);
  if (!nameHeader || !dateHeader) {
    throw new Error('Reviewed Customers sheet is missing a recognizable ' +
      (!nameHeader ? 'reviewer-name' : 'confirmed-date') + ' column. Headers found: ' +
      headers.join(', ') + '. The poll was NOT sent — an empty duplicate manifest ' +
      'would silently disable duplicate detection. Fix the header, or extend the ' +
      'variant list here AND in functions/_lib/review-lineage.mjs.');
  }

  var rows = [];
  var manifest = [];
  for (var r = 0; r < values.length; r++) {
    var obj = {};
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      var key = String(headers[c] || ('col' + (c + 1)));
      obj[key] = cellToString(values[r][c]);
      if (String(obj[key]).trim() !== '') empty = false;
    }
    if (empty) continue;
    rows.push({ row_number: readFrom + r, values: obj });

    /* The manifest entry must be built exactly as the server builds it:
       lower-cased, whitespace-collapsed name, then "|", then the lower-cased
       confirmed date. A row with no reviewer name contributes nothing — it is a
       spacer, not a person, and it cannot collide with anyone. */
    var nm = String(obj[nameHeader] || '').trim().toLowerCase().replace(/\s+/g, ' ');
    var dt = String(obj[dateHeader] || '').trim().toLowerCase();
    if (nm) manifest.push(nm + '|' + dt);

    /* IMMUTABLE-IDENTITY CLAIMS ride in the same manifest as `id:` lines: the
       validated review id, or the token from a Google review permalink. Two
       rows anywhere in this read claiming the same review must both fail
       closed on the server, whichever chunks they land in. Validation mirrors
       validateSourceIdentity() server-side; an unvalidatable value claims
       nothing (the server still keeps the raw cell for a person to read). */
    var idClaim = null;
    var rawId = idHeader ? String(obj[idHeader] || '').trim() : '';
    if (rawId && /^[A-Za-z0-9_=-]{16,128}$/.test(rawId)) idClaim = rawId.toLowerCase();
    if (!idClaim && urlHeader) {
      var rawUrl = String(obj[urlHeader] || '').trim();
      var m = rawUrl.match(/\/reviews?\/([A-Za-z0-9_-]{8,})/i) ||
              rawUrl.match(/[?&]review(?:Id)?=([A-Za-z0-9_-]{8,})/i);
      if (m && /^https?:\/\/([a-z0-9-]+\.)*google\.com\//i.test(rawUrl)) idClaim = m[1].toLowerCase();
    }
    if (idClaim) manifest.push('id:' + idClaim);
  }

  if (!rows.length) {
    postReviewChunk(secret, {
      poll_id: pollId, chunk_index: 0, chunk_count: 1, total_rows: 0,
      manifest: [], rows: [], poll_complete: true, overflow_rows: overflow,
      poll_totals: { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                     rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 }
    });
    Logger.log('Reviews: no data rows; recorded a completed poll.');
    return;
  }

  var chunkCount = Math.ceil(rows.length / BATCH_LIMIT);

  /* Running totals for the WHOLE poll, accumulated from what the server
     actually reports for each chunk. The old heartbeat stored the final
     chunk's row count as if it were the poll's, which on a 500-row sheet
     recorded 50. */
  var totals = { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                 rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 };

  for (var i = 0; i < rows.length; i += BATCH_LIMIT) {
    var chunkIndex = Math.floor(i / BATCH_LIMIT);
    var chunk = rows.slice(i, i + BATCH_LIMIT);
    var isLast = chunkIndex === chunkCount - 1;

    var payload = {
      poll_id: pollId,
      chunk_index: chunkIndex,
      chunk_count: chunkCount,
      total_rows: rows.length,
      manifest: manifest,
      rows: chunk,
      poll_complete: isLast,
      overflow_rows: overflow
    };
    /* The final chunk carries what every earlier chunk reported, so the one
       heartbeat describes the whole read. */
    if (isLast) payload.poll_totals = totals;

    var data = postReviewChunk(secret, payload);

    /* A chunk that failed means this poll is INCOMPLETE. Throwing here stops
       the loop before the final chunk, so no heartbeat is written and the
       source correctly reads stale — instead of claiming a success that only
       covered part of the sheet. */
    if (!isLast && data) {
      totals.rows_seen += Number(data.received || 0);
      totals.rows_changed += Number(data.imported || 0) + Number(data.updated || 0);
      totals.rows_imported += Number(data.imported || 0);
      totals.rows_updated += Number(data.updated || 0);
      totals.rows_conflicted += Number(data.identity_conflicts || 0);
      totals.rows_skipped += Number(data.skipped || 0);
    }
  }

  if (overflow > 0) {
    Logger.log('Reviews: WARNING — ' + overflow + ' row(s) beyond the ' + HARD_CEILING +
      '-row ceiling were not read. The source is marked unhealthy in Operator.');
  }
  Logger.log('Reviews: sent ' + rows.length + ' row(s) in ' + chunkCount + ' chunk(s), poll ' + pollId);
}

/* One chunk, with the response parsed so the caller can accumulate real
   server-side counters rather than guessing at them. */
function postReviewChunk(secret, payload) {
  /* WHICH SHEET THIS CAME FROM, stamped here rather than at the call sites.
     The endpoint requires spreadsheet_id and rejects the chunk without it, and
     every caller was leaving it out — so the review poll failed 400 on every
     run, once a minute, while order intake beside it was perfectly healthy.
     Setting it in the one function that does the sending means a new caller
     cannot reintroduce the same omission. */
  var body = {};
  for (var k in payload) if (payload.hasOwnProperty(k)) body[k] = payload[k];
  body.spreadsheet_id = REVIEW_SOURCE.spreadsheetId;
  body.sheet_name = REVIEW_SOURCE.sheetName;

  var response = UrlFetchApp.fetch(HSF_REVIEW_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Review bridge returned ' + code + ': ' + response.getContentText().slice(0, 300));
  }
  try { return JSON.parse(response.getContentText()); } catch (e) { return null; }
}

/* SAYING "I AM HERE" EVEN WHEN THERE IS NOTHING TO SEND.

   `pollSource` used to return without contacting HSF in three cases: a sheet
   with only a header, no rows past the last one sent, and a batch of blank
   spacer rows. All three are the NORMAL state of a quiet Saturday morning.

   The consequence was that `last_poll_at` — the timestamp the Operator's whole
   intake-health display is built on — only ever moved when an order actually
   arrived. A correctly installed bridge polling an empty sheet looked exactly
   like a bridge that had never been installed: both null, forever. The screen
   would keep telling Harlan his orders were not reaching the app while they were
   arriving perfectly well, and nobody could tell the difference.

   It cost real time to find, because the only evidence was an absence.

   An empty POST is a few hundred bytes once a minute. The server records the
   heartbeat before it looks at any row (see functions/api/intake/bridge.js), so
   an empty batch is exactly the right shape for saying the poller is alive. */
function postToBridge(secret, source, rows) {
  var response = UrlFetchApp.fetch(HSF_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({
      source_id: source.id,
      spreadsheet_id: source.spreadsheetId,
      sheet_name: source.sheetName,
      rows: rows || []
    }),
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('HSF returned ' + code + ': ' + response.getContentText().slice(0, 200));
  }
  return response;
}

/** ---- READING THE SHEETS, WITHOUT WRITE ACCESS -------------------------- */

/**
 * WHY THIS DOES NOT USE SpreadsheetApp.
 *
 * SpreadsheetApp.openById() requires the full read-WRITE scope
 * https://www.googleapis.com/auth/spreadsheets. It has no read-only mode:
 * under spreadsheets.readonly Google refuses the call outright with
 * "Specified permissions are not sufficient to call SpreadsheetApp.openById".
 *
 * That left two options. Widen this project to read-write, or read the sheets
 * the way a read-only client is supposed to — the Sheets REST API, which does
 * accept spreadsheets.readonly. The first option is one line and it throws away
 * the guarantee the whole file is built on: these sheets are HSF's fallback
 * record of every order, and a script that CANNOT write to them cannot corrupt
 * them, no matter what bug it later grows. That guarantee is worth more than
 * the twenty lines below.
 *
 * The Sheets advanced service is that client. It reads happily under
 * spreadsheets.readonly, Apps Script enables it from the manifest without
 * anyone visiting the Cloud console, and this script remains unable to modify
 * a cell.
 */

/* Google's own sentence, dug out of whatever it threw, plus the reading of it
   that tells the owner what to actually do. An earlier version translated every
   403 into "share the sheet with this account", which was a guess; the real
   cause was the Sheets API being switched off, and confident wrong advice cost
   more time than no advice would have. So: interpret, but always quote. */
function sheetsFailure(what, e) {
  var said = (e && e.message) ? String(e.message) : String(e);
  if (said.indexOf('SERVICE_DISABLED') !== -1 || said.indexOf('has not been used in project') !== -1) {
    return new Error(what + ': the Google Sheets API is switched OFF for this script\u2019s ' +
      'Cloud project, so it cannot read any sheet at all. Google says: ' + said);
  }
  if (said.indexOf('Unable to parse range') !== -1) {
    return new Error(what + ': the spreadsheet opened, but it has no tab with that name.');
  }
  if (said.indexOf('not found') !== -1 || said.indexOf('404') !== -1) {
    return new Error(what + ': no spreadsheet exists with that ID. Check the ID in SOURCES. ' +
      'Google says: ' + said);
  }
  if (said.indexOf('PERMISSION_DENIED') !== -1 || said.indexOf('permission') !== -1 ||
      said.indexOf('403') !== -1) {
    return new Error(what + ': permission refused — usually this account has not been given ' +
      'view access to that spreadsheet. Google says: ' + said);
  }
  return new Error(what + ': ' + said);
}

/** The file's name and its tab names. Used by setup to tell "not shared with
    me" apart from "shared, but the tab was renamed" — which look identical
    from the outside and have completely different fixes. */
function spreadsheetTabs(spreadsheetId, what) {
  var meta;
  try {
    meta = Sheets.Spreadsheets.get(spreadsheetId,
      { fields: 'properties.title,sheets.properties.title' });
  } catch (e) { throw sheetsFailure(what, e); }
  var tabs = [];
  var list = meta.sheets || [];
  for (var i = 0; i < list.length; i++) tabs.push(list[i].properties.title);
  return { title: (meta.properties || {}).title || '', tabs: tabs };
}

/**
 * One tab's used range, as a rectangular array of rows.
 *
 * UNFORMATTED_VALUE matches what getValues() used to return for everything that
 * is not a date: a number stays a number, text stays text. Dates come back as
 * FORMATTED_STRING, because the alternative is a bare serial number that is
 * indistinguishable from an ordinary number once it reaches cellToString().
 */
function readSheetGrid(spreadsheetId, sheetName, what) {
  /* A tab name is quoted for A1 notation, and a literal apostrophe inside it is
     doubled — "Bray's Orders" is a legal tab name and an illegal range. */
  var range = "'" + String(sheetName).replace(/'/g, "''") + "'";
  var data;
  try {
    data = Sheets.Spreadsheets.Values.get(spreadsheetId, range, {
      majorDimension: 'ROWS',
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'FORMATTED_STRING'
    });
  } catch (e) { throw sheetsFailure(what, e); }

  /* The API trims trailing empties, so rows come back ragged and a short row
     would silently shift every column after it. Pad to the widest row: the
     result is the rectangle getRange().getValues() used to hand back. */
  var rows = data.values || [];
  var lastCol = 0;
  for (var i = 0; i < rows.length; i++) if (rows[i].length > lastCol) lastCol = rows[i].length;
  for (var j = 0; j < rows.length; j++) {
    for (var c = rows[j].length; c < lastCol; c++) rows[j][c] = '';
  }
  return { rows: rows, lastRow: rows.length, lastCol: lastCol };
}

/* A date cell, normalised to yyyy-MM-dd — the format the rest of HSF compares
   against. This is load-bearing: the backend stores requested_date verbatim and
   matches it with SQL equality, so "8/29/2026" and "2026-08-29" are two
   different days to it, and one of them never gets delivered.

   Only a cell that is ENTIRELY a date is converted, so a note reading
   "leave it by the garage" is untouched. The M/D/Y reading is the US sheet
   locale HSF's forms actually use; a sheet set to D/M/Y would need this
   changed, and would be wrong in the same way anywhere else in the business. */
var CELL_ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/;
var CELL_US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,].*)?$/;

function cellToString(cell) {
  if (cell === null || cell === undefined) return '';
  var s = String(cell);
  var m = CELL_ISO_DATE.exec(s);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = CELL_US_DATE.exec(s);
  if (m) {
    var mo = m[1].length === 1 ? '0' + m[1] : m[1];
    var d = m[2].length === 1 ? '0' + m[2] : m[2];
    return m[3] + '-' + mo + '-' + d;
  }
  return s;
}

/* A CELL THE SHEET COULD NOT EVALUATE IS SENT AS WHAT WAS TYPED (phone-plain-text-1, 2026-11-01).

   The website's order script appends each order the way a person types, so a phone typed
   "+1 (678) 5550107" was stored as a formula. It does not parse, the cell reads "#ERROR!", and that is all
   UNFORMATTED_VALUE returns: Anna's order arrived on 11/1 with "#ERROR! (Formula parse error.)" as her phone.
   The typed text is still in the cell, as its formula. So for the rare batch that has an error cell, the same
   rows are read once more with valueRenderOption FORMULA, and only the error cells take that text (a leading
   "=" dropped). HSF then reads "+1 (678) 5550107" as 6785550107 like any other phone.

   Still read-only: Values.get, the same scope. Anything going wrong here leaves the cells exactly as first read,
   and the server flags an error cell it receives, so the order is never held back by this step. */
var SHEET_ERROR_CELL = /^#(?:ERROR!|NAME\?|VALUE!|REF!|N\/A|DIV\/0!|NUM!|NULL!)/;

function typedTextForErrorCells(source, firstRow, values) {
  var hits = [];
  for (var r = 0; r < values.length; r++) {
    for (var c = 0; c < values[r].length; c++) {
      if (SHEET_ERROR_CELL.test(String(values[r][c] === null || values[r][c] === undefined ? '' : values[r][c]))) {
        hits.push([r, c]);
      }
    }
  }
  if (!hits.length) return values;
  try {
    var range = "'" + String(source.sheetName).replace(/'/g, "''") + "'!" + firstRow + ':' + (firstRow + values.length - 1);
    var typed = (Sheets.Spreadsheets.Values.get(source.spreadsheetId, range, {
      majorDimension: 'ROWS',
      valueRenderOption: 'FORMULA'
    }).values) || [];
    for (var h = 0; h < hits.length; h++) {
      var row = typed[hits[h][0]] || [];
      var f = row[hits[h][1]];
      if (typeof f === 'string' && f.replace(/^=/, '').trim() !== '' && !SHEET_ERROR_CELL.test(f)) {
        values[hits[h][0]][hits[h][1]] = f.replace(/^=/, '');
      }
    }
    Logger.log(source.id + ': ' + hits.length + ' error cell(s) re-read as typed text.');
  } catch (e) {
    Logger.log(source.id + ': could not re-read error cells (' + e + '); sent as read.');
  }
  return values;
}

function pollSource(source) {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('HSF_BRIDGE_SECRET');
  if (!secret) throw new Error('No bridge secret stored. Run setUpSecret() first.');

  var grid = readSheetGrid(source.spreadsheetId, source.sheetName, source.label);
  var lastRow = grid.lastRow;
  var lastCol = grid.lastCol;
  var stateKey = 'LAST_ROW_' + source.id;
  var lastSent = parseInt(props.getProperty(stateKey) || '1', 10);

  /* THE HISTORY LINE.
   *
   * Both of these sheets existed long before this bridge did. "Old Order to
   * Check" goes back to May. The first time a sheet is connected, every row
   * already sitting in it is HISTORY — a record of work that was done months
   * ago, not a queue of deliveries somebody has to arrange this Saturday.
   *
   * Without this, switching the bridge on did exactly what it is now stopped
   * from doing: it read the two sheets top to bottom and filed 175 finished
   * orders as NEW, each one asking Harlan to acknowledge a delivery from the
   * spring. The queue that is supposed to tell him what needs doing today
   * became the last thing he would want to open.
   *
   * So the first poll of a source draws a line under what is already there and
   * starts from the next row. It runs once, per source, ever: the marker is
   * remembered, so a later outage still catches up normally through lastSent —
   * this only ever fires on a sheet this script has genuinely never read.
   *
   * The history is not lost or altered. It is in the sheet, which is where it
   * has always been, and which this script cannot write to. */
  var baselineKey = 'HISTORY_BASELINE_' + source.id;
  if (props.getProperty(baselineKey) === null) {
    props.setProperty(baselineKey, String(lastRow));
    if (lastRow > lastSent) {
      props.setProperty(stateKey, String(lastRow));
      lastSent = lastRow;
    }
    Logger.log(source.label + ': first read — ' + Math.max(0, lastRow - 1) +
      ' existing rows treated as history. Importing from row ' + (lastRow + 1) + ' on.');
    postToBridge(secret, source, []);
    return;
  }
  /* A header-only sheet, and a sheet with nothing new, are the same thing to
     everyone downstream: a completed poll that found no orders. Both still
     report in, so a quiet week cannot be mistaken for a dead poller.

     THIS CHECK MUST STAY BELOW THE HISTORY LINE ABOVE. It used to sit at the
     top of the function, which meant a brand-new empty sheet returned before
     the line was ever drawn — so the line got drawn on the day the FIRST real
     customer arrived, and that customer was filed as history and never
     imported. An empty sheet is exactly the case where every row is new. */
  if (lastRow < 2 || lastCol < 1 || lastSent >= lastRow) {
    postToBridge(secret, source, []);                     // still alive
    return;
  }

  var headers = grid.rows[0];

  var firstNew = lastSent + 1;
  var count = Math.min(BATCH_LIMIT, lastRow - lastSent);
  /* rows[] is zero-based; spreadsheet row N is rows[N - 1]. */
  var values = typedTextForErrorCells(source, firstNew,
    grid.rows.slice(firstNew - 1, firstNew - 1 + count));

  var rows = [];
  for (var r = 0; r < values.length; r++) {
    var obj = {};
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      var key = String(headers[c] || ('col' + (c + 1)));
      obj[key] = cellToString(values[r][c]);
      if (String(obj[key]).trim() !== '') empty = false;
    }
    /* A blank spacer row still advances our position, but there is no point
       sending it. */
    if (!empty) {
      rows.push({ row_number: firstNew + r, values: obj });
    }
  }

  if (!rows.length) {
    props.setProperty(stateKey, String(firstNew + count - 1));
    postToBridge(secret, source, []);                     // still alive
    return;
  }

  var response = UrlFetchApp.fetch(HSF_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({
      source_id: source.id,
      spreadsheet_id: source.spreadsheetId,
      sheet_name: source.sheetName,
      rows: rows
    }),
    muteHttpExceptions: true
  });

  var code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    /* Do NOT advance the marker. The rows stay in the sheet and the next run
       tries again — which is the whole point of the design. */
    throw new Error('HSF returned ' + code + ': ' + response.getContentText().slice(0, 200));
  }

  props.setProperty(stateKey, String(firstNew + count - 1));
  Logger.log(source.id + ': sent rows ' + firstNew + '–' + (firstNew + count - 1));
}

/** ---- RECOVERY --------------------------------------------------------- */

/**
 * Forget where we got to and re-send everything. Safe: the backend is
 * idempotent per sheet row, so this cannot create duplicate orders. Use it
 * after restoring a backup or if you suspect rows were skipped.
 */
function resendEverything() {
  var props = PropertiesService.getScriptProperties();
  for (var i = 0; i < SOURCES.length; i++) {
    props.deleteProperty('LAST_ROW_' + SOURCES[i].id);
  }
  Logger.log('Position reset. The next run will re-send every row.');
}

/** Check the connection without sending anything. */
function testConnection() {
  /* THIS HAS TO TEST THE THING THAT ACTUALLY BREAKS.

     It used to GET the intake endpoint WITHOUT the secret. That returns 200 and
     the bridge's public configuration whether or not the stored secret is
     right — so the setup could look successful, the trigger get installed, and
     every poll from then on fail 401 once a minute, silently, forever. The one
     step most likely to be wrong was the one step not being checked.

     So the real POST path is exercised, with the stored secret and an empty
     batch. An empty batch writes nothing and creates no order; it proves only
     that HSF accepts this script's credentials. */
  var lines = [];

  var secret = PropertiesService.getScriptProperties().getProperty('HSF_BRIDGE_SECRET');
  if (!secret) {
    Logger.log('NOT READY — no secret stored yet. Run setUpSecret() first.');
    return;
  }

  var reach = UrlFetchApp.fetch(HSF_ENDPOINT, { method: 'get', muteHttpExceptions: true });
  lines.push(reach.getResponseCode() === 200
    ? 'HSF is reachable.'
    : 'CANNOT REACH HSF — got ' + reach.getResponseCode() + '. Check the endpoint URL.');

  /* The real thing: an authorised POST that writes nothing. */
  var probe = UrlFetchApp.fetch(HSF_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify({
      source_id: SOURCES[0].id,
      spreadsheet_id: SOURCES[0].spreadsheetId,
      sheet_name: SOURCES[0].sheetName,
      rows: []
    }),
    muteHttpExceptions: true
  });
  var code = probe.getResponseCode();
  if (code === 200) {
    lines.push('SECRET IS CORRECT — HSF accepted this script.');
  } else if (code === 401) {
    lines.push('SECRET IS WRONG — HSF refused it. Re-run setUpSecret() with the ' +
               'value from the HSF owner setup, then run this again. Do NOT ' +
               'install the trigger until this line says the secret is correct.');
  } else {
    lines.push('UNEXPECTED — HSF answered ' + code + ': ' + probe.getContentText());
  }

  var rev = UrlFetchApp.fetch(HSF_REVIEW_ENDPOINT, {
    method: 'get', headers: { Authorization: 'Bearer ' + secret }, muteHttpExceptions: true
  });
  lines.push('Review sheet bridge: ' + (rev.getResponseCode() === 200 ? 'ok' : rev.getResponseCode()));

  lines.push('');
  lines.push(code === 200
    ? 'READY. Next step: run installTrigger.'
    : 'NOT READY. Fix the line above before running installTrigger.');

  Logger.log(lines.join('\n'));
}
