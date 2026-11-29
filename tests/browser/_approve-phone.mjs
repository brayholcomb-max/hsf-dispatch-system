/* security-1 (owner 2026-11-29): a phone that taps a driver's name now WAITS until the Operator approves it.
   Browser suites that set a phone up by its name tap call this right after the tap: it finds that driver's
   PENDING request in the Operator queue and approves it, as the owner would from TODAY. Returns true when a
   request was approved. `api(path, {body})` is the suite's own admin-bearer fetch, returning {status, data}. */
export async function approvePhone(api, driverId, { tries = 20, waitMs = 500 } = {}) {
  for (let i = 0; i < tries; i++) {
    const q = await api('/api/operator/pair-requests');
    const d = q && q.data;
    const list = (d && d.data && d.data.driver_requests) || (d && d.driver_requests) || [];
    const mine = list.find((r) => r.driver_id === driverId && (!r.status || r.status === 'PENDING'));
    if (mine) {
      const yes = await api('/api/operator/pair-requests', { body: { request_id: mine.request_id, kind: 'DRIVER', action: 'APPROVE' } });
      return yes.status === 200;
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return false;
}
