/* /api/operator/price — what would this cost?

   Exists so the order sheet can show the real number as the operator changes a
   package, a service, or a custom piece count, BEFORE anything is saved. The
   alternative is a form that shows a stale price until you commit, which is how
   an operator ends up quoting a customer the wrong figure.

   Reads the ACTIVE standards, the same ones an approval would stamp.

     GET ?package=SOPHOMORE&service=DUMPED&custom_pieces=&override= */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { dollarStringFromCents, centsFromDollarString, overrideCentsFromInput } from '../../_lib/db.mjs';
import { getActiveStandards, priceStop, forWood, normalizeWoodType } from '../../_lib/standards.mjs';
import { woodContext } from '../../_lib/wood-type.mjs';
import { juniorEquivalent } from '../../_lib/optimizer/adapter.mjs';
import { normalizeItems, priceItems, itemsJuniorEquivalents, itemsSummary } from '../../_lib/order-items.mjs';
import { customerTotalView, PRICE_ORDER_COLUMNS } from '../../_lib/price-truth.mjs';
import { pendingFeeCents, woodLabel } from '../../_lib/customer-total.mjs';

/* POST — the same question for a WHOLE SET of package lines.

   The GET above answers for one package, which is all the order sheet could
   ask before ADD ANOTHER PACKAGE existed. A mixed order's price is not the sum
   of GETs: the service adjustment applies ONCE to the additive base, not once
   per line, so a browser that added up single-package answers would quote the
   customer a different number from the one an approval stamps.

   So the sheet posts the lines and gets back the canonical answer from the
   same priceItems() the write path uses. Nothing is saved by this call. */
/* WHICH WOOD THE PREVIEW PRICES WITH (wood-type-1): the one the sheet says, else the order's (its own,
   else its day's), else the day's, else the default — the answer the save and the approval will use. */
async function previewWood(db, said, orderId, date) {
  const w = normalizeWoodType(said);
  if (w) return w;
  const wood = await woodContext(db);
  if (orderId) {
    const o = await db.prepare(`SELECT wood_type, planned_date, requested_date FROM orders WHERE id = ?`)
      .bind(String(orderId)).first().catch(() => null);
    if (o) return wood.of(o);
  }
  return wood.dayWood(date ? String(date) : null);
}

export const onRequestPost = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  if (!Array.isArray(body.items)) return badRequest('items[] is required');

  /* An uncounted CUSTOM line prices as quantity TBD rather than refusing the whole sheet: the
     answer says so (`quantity_tbd`), and the sheet shows TBD instead of the $0 that line adds. */
  const n = normalizeItems(body.items, { unmeasuredCustom: true });
  if (n.error) return badRequest(n.error);
  const quantityTbd = n.items.some((i) => i.package === 'CUSTOM' && i.custom_pieces === null);

  /* The preview reads the field exactly as the save will: a string is dollars, a number is cents
     (overrideCentsFromInput, livefix-2). A preview that disagreed with the save is how $3.27 got approved. */
  const parsedOverride = overrideCentsFromInput(body.amount_override_cents);
  if (parsedOverride.error) {
    return badRequest(parsedOverride.message, { field: 'amount_override_cents', reason: parsedOverride.error });
  }
  const override = parsedOverride.cents;

  const std = await getActiveStandards(db);
  const woodType = await previewWood(db, body.wood_type, body.order_id, body.date);
  const wstd = forWood(std, woodType);
  const priced = priceItems(std, n.items, {
    service: body.service, amountOverrideCents: override, atDoorDump: false, woodType
  });

  /* The canonical per-line numbers, dressed for display. Built FROM
     priced.lines rather than re-derived, so the sheet can never show a subtotal
     the pricer did not produce — and spread after `...priced` so it is this
     enriched version that survives, not the bare one. */
  const lines = priced.lines.map((l) => ({
    ...l,
    each_display: l.unit_cents === null || l.unit_cents === undefined
      ? '' : dollarStringFromCents(l.unit_cents),
    line_display: l.line_cents === null || l.line_cents === undefined
      ? '' : dollarStringFromCents(l.line_cents),
    junior_equivalent: Math.round(juniorEquivalent(l.package, wstd, l.custom_pieces) * 1000) / 1000
  }));

  /* AN EXISTING ORDER'S SHEET ASKS WITH ITS ID (fee-total-display-1): the answer then also carries what the
     customer pays for these lines, the accepted long-distance fee included, from price-truth's one rule. The
     header of the order sheet prints that, never the wood alone. Nothing is saved. */
  let customerTotal = null;
  if (body.order_id) {
    const order = await db.prepare(`SELECT o.id, o.package, o.custom_pieces, ${PRICE_ORDER_COLUMNS} FROM orders o WHERE o.id = ?`)
      .bind(String(body.order_id)).first().catch(() => null);
    if (order && priced.amount_due_cents !== null && priced.amount_due_cents !== undefined && !quantityTbd) {
      customerTotal = customerTotalView(order, { product: priced.amount_due_cents,
        pendingFeeCents: await pendingFeeCents(db, order), label: woodLabel(n.items, order.package) });
    }
  }

  return ok({
    standards_rev: std.rev,
    items: n.items,
    summary: itemsSummary(n.items),
    customer_total: customerTotal,
    ...priced,
    lines,
    amount_due_display: priced.amount_due_cents === null || priced.amount_due_cents === undefined
      ? '' : dollarStringFromCents(priced.amount_due_cents),
    junior_equivalents: Math.round(itemsJuniorEquivalents(std, n.items, woodType) * 1000) / 1000,
    quantity_tbd: quantityTbd,
    basis: override !== null ? 'EXPLICIT OVERRIDE'
      : 'ADDITIVE across ' + n.items.length + ' package line' + (n.items.length === 1 ? '' : 's') +
        ' at standards revision ' + std.rev
  });
});

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const pkg = String(url.searchParams.get('package') || '').toUpperCase().trim();
  const service = String(url.searchParams.get('service') || '').toUpperCase().trim();
  const piecesRaw = url.searchParams.get('custom_pieces');
  const overrideRaw = url.searchParams.get('override');

  if (!pkg) return badRequest('package is required');

  const customPieces = piecesRaw === null || piecesRaw === '' ? null : Math.round(Number(piecesRaw));
  if (customPieces !== null && !Number.isFinite(customPieces)) return badRequest('custom_pieces must be a number');

  let override = null;
  if (overrideRaw !== null && overrideRaw !== '') {
    override = /[.$]/.test(overrideRaw) ? centsFromDollarString(overrideRaw) : Math.round(Number(overrideRaw));
    if (!Number.isFinite(override)) return badRequest('override must be an amount');
  }

  const std = await getActiveStandards(db);
  const woodType = await previewWood(db, url.searchParams.get('wood_type'), url.searchParams.get('order_id'),
    url.searchParams.get('date'));
  const priced = priceStop(std, {
    pkg, service, customPieces, amountOverrideCents: override, atDoorDump: false, woodType
  });

  return ok({
    standards_rev: std.rev,
    package: pkg, service: service || null, custom_pieces: customPieces,
    ...priced,
    amount_due_display: priced.amount_due_cents === null || priced.amount_due_cents === undefined
      ? '' : dollarStringFromCents(priced.amount_due_cents),
    junior_equivalent: Math.round(juniorEquivalent(pkg, forWood(std, woodType), customPieces) * 1000) / 1000,
    /* Said plainly, because "why is it that number" is the question this
       endpoint exists to answer. */
    basis: override !== null ? 'EXPLICIT OVERRIDE'
      : (pkg === 'CUSTOM' ? 'CUSTOM FORMULA at standards revision ' + std.rev
        : 'STANDARDS revision ' + std.rev)
  });
});
