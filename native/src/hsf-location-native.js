/* THE NATIVE SIDE OF LOCATION SHARING (5.0H.50).
 *
 * This file runs INSIDE the native shell, on top of the same Driver web app
 * that runs in a browser. Its entire job is to install one global:
 *
 *     window.HSFLocationNative = { start, stop }
 *
 * `driver-location.mjs` looks for exactly that global. Finding it, it reports
 * the provider as NATIVE_BACKGROUND and the Operator says "including while the
 * phone is locked". Not finding it — which is what happens in any browser — it
 * falls back to `navigator.geolocation` and everything, all the way to the
 * words under the Operator's map, says "only while the app is open".
 *
 * THE DRIVER APP ITSELF IS UNCHANGED. There is no native rewrite, no framework,
 * no second implementation of a route screen to keep in step. The teenagers who
 * already know the app open the same app.
 *
 * WHY A NATIVE SHELL IS NECESSARY AT ALL — the finding this pass rests on:
 *
 *   A web page cannot track a truck. `watchPosition` delivers positions only
 *   while the page is alive; iOS suspends a backgrounded PWA in seconds and
 *   reclaims it under memory pressure, Android throttles background tabs hard,
 *   and no service worker on any platform can reach the Geolocation API at all
 *   (it is a Window API; there is no `self.navigator.geolocation` in a worker).
 *   Neither Background Sync nor Periodic Background Sync grants location, and
 *   both are Chromium-only. There is no combination of timers, wake locks or
 *   service-worker tricks that produces a locked-screen position on an iPhone.
 *
 *   Only an app with the OS background-location entitlement can do it:
 *   `UIBackgroundModes: location` on iOS, a foreground service typed `location`
 *   on Android. That is what this shell exists to obtain, and it is the only
 *   thing it adds.
 *
 * WHAT THE OS ACTUALLY GUARANTEES, stated plainly so nothing downstream
 * overclaims:
 *
 *   iOS      With "Always" permission and the location background mode, updates
 *            continue with the app backgrounded and the screen locked. If the
 *            user force-quits the app, iOS stops delivering until a significant
 *            location change relaunches it; a force-quit is not recoverable in
 *            the moment and the Operator will see the position go stale, which
 *            is exactly what it should see.
 *   Android  A foreground service with a persistent notification continues with
 *            the screen off. Aggressive battery managers on some vendor ROMs can
 *            still kill it; the notification and the staleness label are the
 *            defence, not a promise that it cannot happen.
 *
 * Both failure modes surface the same way in HSF: the dot ages, the map says
 * the update is delayed, and nobody is told a truck is somewhere it is not. */

import { BackgroundGeolocation } from '@capacitor-community/background-geolocation';
import { App } from '@capacitor/app';

let watcherId = null;

/* The words the OS shows in the Android notification and in the iOS permission
   prompt. A driver must never wonder why their phone says HSF is using
   location, so it says what it is for and when it stops. */
const BACKGROUND_MESSAGE =
  'Sharing your location with the Operator while your HSF route is active. ' +
  'This stops when you close out the route.';

async function start(options = {}) {
  const onPosition = typeof options.onPosition === 'function' ? options.onPosition : () => {};
  const onError = typeof options.onError === 'function' ? options.onError : () => {};
  const onPermission = typeof options.onPermission === 'function' ? options.onPermission : () => {};

  if (watcherId) return watcherId;

  try {
    watcherId = await BackgroundGeolocation.addWatcher(
      {
        backgroundMessage: BACKGROUND_MESSAGE,
        backgroundTitle: 'HSF route active',
        /* ASKED FOR ONCE, WHEN IT IS OBVIOUS WHY. The prompt appears the first
           time a driver leaves the barn on a real route, not at install. */
        requestPermissions: true,
        stale: false,
        /* The plugin's own movement filter. HSF's cadence policy still applies
           on top of this in driver-location.mjs; this only stops the OS waking
           the app for a truck that has not moved. */
        distanceFilter: 50
      },
      (location, error) => {
        if (error) {
          if (error.code === 'NOT_AUTHORIZED') {
            onPermission('DENIED');
            onError(new Error(
              'Location permission is off for the HSF Driver app. The Operator ' +
              'cannot see where you are until it is turned on.'));
            return;
          }
          onError(error);
          return;
        }
        if (!location) return;
        onPermission('GRANTED');
        /* HANDED BACK IN THE BROWSER'S OWN SHAPE, so that nothing downstream —
           not the queue, not the classifier, not the server — has to know
           whether this phone is running the app or a browser tab. */
        onPosition({
          timestamp: location.time || Date.now(),
          coords: {
            latitude: location.latitude,
            longitude: location.longitude,
            accuracy: location.accuracy,
            heading: location.bearing === undefined ? null : location.bearing,
            speed: location.speed === undefined ? null : location.speed
          }
        });
      }
    );
    return watcherId;
  } catch (err) {
    onError(err);
    return null;
  }
}

async function stop() {
  if (!watcherId) return;
  const id = watcherId;
  watcherId = null;
  try { await BackgroundGeolocation.removeWatcher({ id }); } catch { /* already gone */ }
}

/* THE FAIL-SAFE THAT MATTERS MOST (Part 27).
 *
 * If the web layer somehow never calls stop() — a crash mid-route, a bug in a
 * future edit — the OS watcher would keep running and HSF would keep collecting
 * location from someone who has finished work. The server closes an idle
 * session by itself, but a server-side timeout is a backstop, not consent. So
 * the shell also asks the server, whenever the app comes back to the front,
 * whether a session is still open, and shuts the watcher down if it is not. */
App.addListener('appStateChange', async ({ isActive }) => {
  if (!isActive || !watcherId) return;
  try {
    const shared = window.HSF && window.HSF.shared;
    const state = shared && shared.locationState ? shared.locationState() : null;
    if (state && state.sharing === false) await stop();
  } catch { /* never let a housekeeping check break the app */ }
});

window.HSFLocationNative = { start, stop, isNative: true };
