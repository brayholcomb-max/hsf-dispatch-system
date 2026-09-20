/* /api/operator/money-by-driver — one card per driver, no arithmetic required.

   The existing MONEY screen answers "how much money is out there" in global
   buckets. The Operator's actual question at 6pm is smaller and more specific:
   *this driver is standing in front of me — what should they be handing over,
   what have they handed over, and what is still missing.*

   Two rules that decide everything here:

     THE FROZEN AMOUNT IS THE AMOUNT. Every completed stop is worth what its
     own snapshot said when the driver received it — the exact item lines and
     the standards revision of that morning. A later price change never
     rewrites what Saturday was worth, and a MIXED order is summed from its
     lines rather than re-derived from the legacy `package` projection, which
     for a mixed order means nothing at all.

     TIPS ARE THE DRIVER'S. They never enter an HSF total, an expected figure,
     or an outstanding balance. A tip appearing in "outstanding" would be the
     app asking a driver to hand over their own money.

     GET ?date=YYYY-MM-DD */

import { handler, ok, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { moneyByDriver } from '../../_lib/money-by-driver.mjs';

/* THE COMPUTATION MOVED TO `_lib/money-by-driver.mjs` (P1, 2026-09-20) so the prior-day review
   asks it the same question and gets the same answer. Nothing about the arithmetic changed. */
export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') || businessToday();
  return ok(await moneyByDriver(db, date));
});
