/* Any API path that no longer exists (5.0H.15, Gate 6).

   Three files used to sit here — one per retired endpoint — each naming the
   thing it replaced and repeating its vocabulary. That kept a deleted feature
   alive in the source as a set of tombstones with its name still on them, and
   the instruction was deletion.

   This is one generic handler instead. It knows nothing about what used to be
   at any path: it answers the same structured 404 for a retired endpoint, a
   typo, and a path from a build that never shipped. There is no per-path
   logic, no per-path copy, and nothing to keep in step with a feature list.

   It exists at all because an old cached phone deserves an answer. Cloudflare
   Pages answers an unrouted POST with 405 and an unrouted GET with the static
   shell, and a phone that gets either of those shows a spinner or a blank
   screen. UPDATE APP is the honest instruction: whatever this client is
   calling, its build is older than the server's.

   It reads nothing, writes nothing, touches no database and parses no body. */

const notFound = () => new Response(JSON.stringify({
  ok: false,
  error: {
    code: 'API_PATH_NOT_FOUND',
    message: 'That is not part of this app any more. Update the app and try again.'
  },
  what_to_do: 'UPDATE APP'
}), {
  status: 404,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

export const onRequest = notFound;
