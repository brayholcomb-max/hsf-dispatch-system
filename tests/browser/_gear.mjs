/* WHAT A DRIVER BRINGS, FOR THE SUITES THAT ARE ABOUT SOMETHING ELSE (Driver 4.20.10 / v76).
 *
 * Since 4.20.10 the YOU BRING notice is a check-off: setup cannot continue, Practice cannot begin and
 * READY FOR TOMORROW cannot say YOU'RE READY until a driver has ticked his own wheelbarrow, his own
 * tie-down strap and a leaf blower or broom. A suite that pairs a phone and walks on to Home, to
 * Practice or to READY must say so too, or it stops at the gate it did not know about.
 *
 *   await tickGear(chrome)            // write the record the app writes when all three are ticked
 *   await tickGear(chrome, { render: true })   // ...and redraw the current screen
 *
 * This writes the SAME record the three boxes write (hsf_driver_gear_v1), for whoever the phone is
 * paired as right now, dated today. It is a shortcut for suites that are not about the boxes; the
 * suites that ARE (driver-gear-checkoff, driver-required-gear) tap the real checkboxes. */
export const GEAR_KEY = 'hsf_driver_gear_v1';

export const GEAR_RECORD_EXPR = `(function(){
  var id = '';
  try { var st = HSF.shared.status(); id = st && st.paired && st.driver && st.driver.id ? String(st.driver.id) : ''; } catch (e) {}
  var t = window.HSFBusinessDate ? HSFBusinessDate.today() : new Date().toISOString().slice(0, 10);
  localStorage.setItem(${JSON.stringify(GEAR_KEY)}, JSON.stringify({ driver: id, items: { barrow: true, strap: true, blower: true }, on: t, 'for': t, setup: true }));
  return 1; })()`;

/* `target` is anything with .eval(expr): the shared Chrome client. */
export async function tickGear(target, opts = {}) {
  await target.eval(GEAR_RECORD_EXPR);
  if (opts.render) await target.eval(`(function(){ if (window.HSFApp && HSFApp.render) HSFApp.render(); return 1; })()`);
  return true;
}

/* The same, as page code, for suites that build their localStorage in one eval. */
export const TICK_GEAR_JS = GEAR_RECORD_EXPR;
