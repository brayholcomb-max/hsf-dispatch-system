/* The CDP client shared by every browser suite.

   Extracted in 5.0H.5 so the mobile measurement and the flow tests drive the
   same browser the same way. No dependencies: Chrome speaks this protocol over
   a WebSocket, so these suites run without a Playwright install.

   ART (the artifact directory) is passed in rather than assumed, so each suite
   keeps its own screenshots. */

import { spawn } from 'node:child_process';
import { writeFileSync, existsSync, rmSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { sleepClock, sleptMsSince } from '../../scripts/machine-sleep.mjs';
import { join } from 'node:path';

/* ---------------------------------------------------------------------------
   A minimal CDP client. No dependencies: Chrome speaks this over a WebSocket.
   --------------------------------------------------------------------------- */
export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium'
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

export class Chrome {
  constructor(proc, ws, art) { this.proc = proc; this.ws = ws; this.art = art; this.id = 0; this.pending = new Map();
    this.listeners = new Map(); this.history = []; this.diag = { events: [], exited: null, wsClosed: null }; }

  /* CDP EVENTS, for a helper that needs to see what the page really did (gate-reliability-2:
     tests/browser/_dev-proxy.mjs watches the Network domain). Returns the way to stop listening. */
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => { const s = this.listeners.get(method); if (s) s.delete(fn); };
  }

  static async launch(art) {
    const bin = findChrome();
    if (!bin) return null;

    /* THE PROFILE GOES OUTSIDE THE REPO, AND IS DELETED ON CLOSE.

       It used to live in artifacts/. A Chrome profile holds localStorage, and
       this suite enrols Operator devices — so every run left a real device token
       sitting in the working tree. The deliverables builder's secret scan caught
       nineteen of them and refused to write the bundle, which is the guard doing
       exactly its job. A browser profile is not an artifact worth keeping. */
    installReaper();
    /* A SHARD'S BROWSERS CARRY ITS TAG (gate-shards-1). In a sharded round several gate processes
       run side by side, and each one reaps and counts the harness browsers it finds. Untagged, shard
       2's sweep would SIGKILL shard 1's Chrome mid-suite. `hsf-chrome-s2-…` still starts with the
       harness signature, so a serial round's sweep (and every machine-wide check) still sees it;
       only a shard narrows its own sweep to its tag. Unset (every serial round) the profile is named
       exactly as before. */
    const tag = /^s[1-9]\d?$/.test(process.env.HSF_CHROME_TAG || '') ? process.env.HSF_CHROME_TAG + '-' : '';
    /* A DEVELOPMENT RUN BESIDE A GATE (books-rhythm-1, schedule-calendar-1): HSF_CHROME_PROFILE_PREFIX (or HSF_CHROME_PREFIX)
       names this run's browsers something other than the harness signature (e.g. "hsf-books-"), so a release gate on the
       same Mac never counts them as its own leaked browsers, and its sweep never kills them. Unset, unchanged. */
    const want = process.env.HSF_CHROME_PROFILE_PREFIX || process.env.HSF_CHROME_PREFIX || '';
    const prefix = /^hsf-[a-z0-9]+-$/.test(want) && want !== 'hsf-chrome-' ? want : 'hsf-chrome-';
    const profile = mkdtempSync(join(tmpdir(), prefix + tag));
    /* A CHEAPER BROWSER, NOT A WEAKER TEST (5.0H.66).
     *
     * Every flag here removes something a headless test browser has no use for.
     * None of them touches layout, script, storage or the network, so nothing a
     * suite asserts on is affected — the same DOM is measured, on the same
     * engine, at the same viewport.
     *
     * They exist because the browser phase runs twenty-seven Chromes in a row
     * on a Mac that is also running the owner's own work, and a round that runs
     * out of headroom kills test processes with zero recorded failures. That
     * reads as a product failure and is not one. Making the harness cost less
     * is the honest fix; loosening what it checks would not be. */
    const proc = spawn(bin, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      /* Chrome sizes several caches from total system RAM, which on this
         machine means it reserves far more than a test page needs. */
      '--disable-dev-shm-usage',
      '--js-flags=--max-old-space-size=256',
      /* Background machinery a test page never uses: crash reporting, metrics,
         extensions, the component updater, translation, the renderer backgrounding
         timer that would throttle a page we are actively measuring. */
      '--disable-extensions', '--disable-background-networking',
      '--disable-component-update', '--disable-client-side-phishing-detection',
      '--disable-sync', '--disable-translate', '--metrics-recording-only',
      '--no-pings', '--mute-audio',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--disable-breakpad',
      /* SITE ISOLATION SPAWNS A PROCESS PER ORIGIN, which is a security feature
         for a real browser with a real user in it. This one loads one origin —
         the local dev server — under our control, in a throwaway profile, with
         no credentials and no second site to be isolated from. Turning it off
         collapses several hundred megabytes of renderer processes and changes
         nothing any suite can observe. */
      '--disable-features=IsolateOrigins,site-per-process,Translate,BackForwardCache',
      '--renderer-process-limit=2',
      /* THE OS PICKS THE PORT, AND THIS BROWSER SAYS WHICH ONE IT GOT (gate-reliability-2).

         This was `9222 + Math.floor(Math.random() * 500)`, never checked. When a second harness
         Chrome drew a port another one already held (another suite, a worktree's run, or the
         previous suite's browser still exiting), the new Chrome could not bind it and carried on
         without a debugger, and /json/list on that port was answered by THE OTHER CHROME. The
         suite then drove a stranger's page: sheets "did not open", the page scrolled to the top on
         its own, and when the other browser closed, every call ended "Runtime.evaluate timed out".
         Reproduced on purpose with two launches forced onto one port (GATE_RELIABILITY_2.md).

         Port 0 lets the OS hand out a free port, and Chrome writes the one it bound into
         DevToolsActivePort inside ITS OWN profile, so this can only ever connect to the browser
         it just started. */
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      'about:blank'
    ], { stdio: 'ignore' });

    /* Wait for THIS browser's debugger to come up. */
    let target = null, port = null;
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (proc.exitCode !== null) break;
      try {
        if (!port) {
          const first = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
          if (/^\d+$/.test(first)) port = Number(first);
        }
        if (!port) continue;
        const list = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json());
        target = (list || []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) break;
      } catch { /* not up yet */ }
    }
    if (!target) { try { proc.kill(); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} return null; }

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
      setTimeout(rej, 10000);
    });
    const c = new Chrome(proc, ws, art);
    c.profile = profile;
    c.port = port;
    /* NO SUITE CAN LEAK A BROWSER, HOWEVER IT ENDS (5.0H.65).

       Four suites — csp-does-not-break-the-app, date-truth,
       driver-survives-saturday and operator-open-pin-work — call
       `process.exit()` without ever calling `close()`. A spawned child is not
       killed when its parent exits, so every gate round orphaned four headless
       Chromes, each holding a couple of hundred megabytes. After a few rounds
       the machine had no headroom left and the dev server started being killed
       mid-suite — which is exactly what blocked the 5.0H.64 release, five
       rounds in a row, on a different suite each time.

       Fixing it in the four suites would leave the fifth one somebody writes
       next year. Registering the child here means the leak cannot be
       reintroduced by forgetting. */
    LIVE.add(c);
    /* A BROWSER THAT IS GONE IS NOT A SLOW ONE (gate-reliability-2). Without these, a call to a
       Chrome that had exited, or whose connection had closed, waited out its whole budget and
       said "timed out", which reads as a slow page. Now it fails at once and says what happened. */
    proc.on('exit', (code, sig) => { c.diag.exited = { code, sig, at: Date.now() }; c.failAll('this suite\'s Chrome exited (' + (sig || code) + ')'); });
    ws.addEventListener('close', () => { c.diag.wsClosed = Date.now(); c.failAll('the DevTools connection to this suite\'s Chrome closed'); });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method && DIAG_EVENTS.has(msg.method)) {
        c.diag.events.push({ m: msg.method, at: Date.now(), p: JSON.stringify(msg.params || {}).slice(0, 200) });
        if (c.diag.events.length > 20) c.diag.events.shift();
      }
      if (msg.id) { const h = c.history.find((x) => x.id === msg.id); if (h) { h.ms = Date.now() - h.at; h.done = msg.error ? 'error' : 'ok'; } }
      if (msg.method && c.listeners.has(msg.method)) {
        for (const fn of c.listeners.get(msg.method)) { try { fn(msg.params || {}); } catch { /* a listener never breaks the client */ } }
      }
      if (msg.id && c.pending.has(msg.id)) {
        const { resolve, reject } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
    await c.send('Page.enable');
    await c.send('Runtime.enable');
    /* Only so a renderer crash arrives as an event (Inspector.targetCrashed) for the diagnosis below. */
    await c.send('Inspector.enable').catch(() => {});
    /* A SET-UP PHONE HAS ANSWERED THE LOCATION QUESTION (weekend-1 gate 11/14). live-track-1 asks a driver whose phone
       has never answered (permission PROMPT) with one full screen on every open, which is right for a real phone and
       covered every Driver screen in suites written before it, whose drivers had long since allowed it. So every test
       browser starts with location allowed, the way a driver's phone is; HSF_TEST_LOCATION_PROMPT=1 keeps Chrome's
       default (never asked) for a suite that tests the ask itself. */
    if (process.env.HSF_TEST_LOCATION_PROMPT !== '1') {
      await c.send('Browser.grantPermissions', { permissions: ['geolocation'] }).catch(() => {});
    }
    /* A SLOW SERVER, ON PURPOSE (gate a17baa5e). HSF_TEST_LATENCY_MS adds that much latency to every request this browser
       makes, the way a loaded gate machine answers. Off unless set; a suite that passes with it set does not depend on
       how fast the server is. */
    const latency = Number(process.env.HSF_TEST_LATENCY_MS || 0);
    if (latency > 0) {
      await c.send('Network.enable');
      await c.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 });
    }
    return c;
  }

  /* Thirty seconds is right for everything a test does. Rendering a review
     document of twenty phone-height screenshots to PDF is not one of those
     things, so the budget is a parameter rather than a constant somebody has
     to raise for everybody. */
  send(method, params = {}, budgetMs = 30000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      if (this.diag.exited || this.diag.wsClosed || this.ws.readyState !== 1) {
        reject(new Error(method + ' not sent: ' + (this.diag.exited ? 'this suite\'s Chrome exited' : 'the DevTools connection is closed')));
        return;
      }
      this.pending.set(id, { resolve, reject, method });
      const clock = sleepClock();
      this.history.push({ id, method, at: Date.now(), ms: null, done: null,
        what: method === 'Runtime.evaluate' ? String(params.expression || '').replace(/\s+/g, ' ').slice(0, 70) : '' });
      if (this.history.length > 12) this.history.shift();
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        /* WHY IT TIMED OUT, ON THE RECORD (gate-reliability-2). "Runtime.evaluate timed out" alone
           could not say whether the page was busy, the renderer had crashed, or the browser was
           someone else's. The line below says which process, whether it is alive, the crash and
           navigation events, and the last calls with how long each took. The verdict is unchanged:
           the call still fails, after exactly the budget it was given. */
        const now = Date.now(), slept = sleptMsSince(clock);
        console.log('CDP-DIAG ' + method + ' timed out after ' + budgetMs + ' ms' +
          (slept > 2000 ? ' (HARNESS_MACHINE_SLEPT: the Mac was asleep ~' + Math.round(slept / 1000) + ' s of it)' : '') +
          '; chrome pid ' + this.proc.pid +
          ' port ' + this.port + (this.diag.exited ? ' EXITED ' + JSON.stringify(this.diag.exited) : ' alive') +
          '; events ' + JSON.stringify(this.diag.events.slice(-4)) + '; last calls: ' +
          this.history.slice(-6).map((h) => h.method + (h.what ? '[' + h.what + ']' : '') + ' ' + (h.done || 'PENDING') + ' ' +
            (h.ms !== null ? h.ms : now - h.at) + 'ms').join(' | '));
        reject(new Error(method + ' timed out'));
      }, budgetMs);
    });
  }

  failAll(why) {
    for (const [id, p] of this.pending) { this.pending.delete(id); p.reject(new Error(p.method + ' failed: ' + why)); }
  }

  async goto(url) {
    await this.send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 1200));
    /* THE OPERATOR IS UP BEFORE A SUITE TOUCHES IT (gate 3acf793c, a17baa5e). Suites waited a fixed 1.5-2.5 s and then
       filled in the enrolment card in one shot; on a loaded machine the page was not there yet, nothing was enrolled and
       every later screen said "This device is locked". After a navigation to the Operator this waits (up to 45 s) for
       one of the things the app shows first: the enrolment card, the name card, or its tabs (there is no PIN card
       since Operator 5.0H.134). */
    if (/\/operator\/?(?:[?#]|$|index\.html)/.test(String(url))) await this.waitForOperator('entry', 45000);
  }

  /* 'entry': the enrolment card, the name card or the tabs are showing. 'open': the tabs are showing (enrolled). Returns whether it happened; never throws, so a suite that means to test a failure still runs. */
  async waitForOperator(what = 'open', ms = 60000) {
    const cond = what === 'entry'
      ? `['enrollCard','nameCard','tabs'].some(function (id) { var e = document.getElementById(id); return e && !e.hidden; })`
      : `(function () { var e = document.getElementById('tabs'); return !!e && !e.hidden; })()`;
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { if (await this.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true; } catch { /* navigating */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }

  /* OPEN ONE DAY'S WORKSPACE BY ITS DATE: the plan page's "Open the day" (a day-naming go-routes), not whichever
     stage-go TODAY shows first, which since operator-redesign-1 can be another day's step (a MONEY close). Waits for
     the day's date field; taps once more if TODAY's own first paint put TODAY back. */
  async openOperatorDay(date, ms = 20000) {
    const tap = () => this.eval(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.hidden = true;
      b.setAttribute('data-act', 'go-routes'); b.setAttribute('data-date', ${JSON.stringify(date)});
      (document.getElementById('main') || document.body).appendChild(b); b.click(); return 1; })()`);
    const has = async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        if (await this.eval(`!!document.getElementById('routeDate')`).catch(() => false)) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    };
    await tap();
    if (!(await has())) { await tap(); if (!(await has())) return false; }
    await this.eval(`(function(){ var d = document.getElementById('routeDate'); if (d && d.value !== ${JSON.stringify(date)}) {
      d.value = ${JSON.stringify(date)}; d.dispatchEvent(new Event('change', { bubbles: true })); } return 1; })()`);
    return true;
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' +
      JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || ''));
    return r.result && r.result.value;
  }

  /* REAL KEYSTROKES, NOT input.value = '...' (5.0H.12, finding A).

     Assigning `.value` and dispatching an `input` event does not focus the
     field, does not move the caret and does not tell the page a person is
     typing. 5.0H.11's driver-name flow did exactly that and passed against a
     feature that was broken for every real driver, because the product's own
     guard (`renderIfIdle` returns early when an INPUT is focused) never fired.

     `Input.insertText` and `Input.dispatchKeyEvent` go through the browser's
     real input pipeline against whatever is genuinely focused, so a test using
     them cannot pass unless a person typing would see the same thing. */
  async focus(selector) {
    await this.eval(`(function(){ var e=document.querySelector(${JSON.stringify(selector)});
      if (e) { e.focus(); e.click(); } return !!e; })()`);
    return this.eval(`document.activeElement && document.activeElement.id`);
  }

  async typeText(text) {
    for (const ch of String(text)) {
      /* keyDown carrying `text` ALREADY inserts the character; sending a
         `char` event as well types everything twice ("CCaasseeyy"). keyDown
         with no text, then char, then keyUp is the sequence a real keyboard
         produces exactly once. */
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch });
      await this.send('Input.dispatchKeyEvent', { type: 'char', text: ch, key: ch });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  async pressKey(key, code, keyCode) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code: code || key, windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key, code: code || key, windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode });
    await new Promise((r) => setTimeout(r, 250));
  }

  /* Backspace over the whole field, the way a person corrects a typo.

     The caret has to be at the END for backspace to remove anything — a field
     focused programmatically can leave it at position 0, which is how a "2"
     typed over a "1" came out as "21". Select all first, so the next keystroke
     replaces the contents the way it does on a phone. */
  async clearField(times = 40) {
    await this.eval(`(function(){
      var e = document.activeElement;
      if (e && e.setSelectionRange && typeof e.value === 'string') {
        try { e.setSelectionRange(e.value.length, e.value.length); } catch (err) {}
      }
      return 1; })()`);
    for (let i = 0; i < times; i++) await this.pressKey('Backspace', 'Backspace', 8);
  }

  /* Paste, which is neither typing nor assignment — it is its own event. */
  async pasteText(text) {
    await this.send('Input.insertText', { text: String(text) });
    await new Promise((r) => setTimeout(r, 300));
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 200));
  }

  async clearViewport() {
    await this.send('Emulation.clearDeviceMetricsOverride', {});
    await new Promise((r) => setTimeout(r, 200));
  }

  async screenshot(name) {
    try {
      const r = await this.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(this.art, name + '.png'), Buffer.from(r.data, 'base64'));
      return name + '.png';
    } catch { return null; }
  }

  /* THE REVIEW PACK (5.0H.48B, Part 9).

     Chrome already speaks this, so a PDF of the visual states needs no library
     and no install — the same reason this file talks CDP rather than driving
     Playwright. printBackground is on because the states being reviewed are
     told apart by colour: a red panel and a quiet one look identical in ink. */
  async printPdf(htmlPath, outPath) {
    await this.goto('file://' + htmlPath);
    await new Promise((r) => setTimeout(r, 1500));
    /* The page shrinks its own screenshots to JPEG before printing — see the
       script in the review document. Waiting for that is what keeps the PDF
       under fifteen megabytes; without it Chrome embeds twenty full-size PNGs
       and the file is unusable as a review pack. */
    for (let i = 0; i < 60; i++) {
      const done = await this.eval('window.__hsfShrunk === true');
      if (done === true || done === 'true') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const r = await this.send('Page.printToPDF', {
      printBackground: true, preferCSSPageSize: true,
      marginTop: 0.3, marginBottom: 0.3, marginLeft: 0.3, marginRight: 0.3
    }, 240000);
    writeFileSync(outPath, Buffer.from(r.data, 'base64'));
    return outPath;
  }

  close() {
    LIVE.delete(this);
    try { this.ws.close(); } catch {}
    try { this.proc.kill(); } catch {}
    try { rmSync(this.profile, { recursive: true, force: true }); } catch {}
  }
}

/* Events worth keeping for a timeout's diagnosis (they are rare; nothing else is stored). */
const DIAG_EVENTS = new Set(['Inspector.targetCrashed', 'Inspector.detached', 'Page.javascriptDialogOpening',
  'Runtime.executionContextsCleared']);
/* Every browser this process started and has not closed. */
const LIVE = new Set();

/* `process.on('exit')` may only do synchronous work, which is all this needs:
   killing a pid and removing a directory are both sync. It runs after an
   ordinary return, after `process.exit()`, and after an uncaught throw — the
   three ways a suite actually ends. */
let reaperInstalled = false;
function installReaper() {
  if (reaperInstalled) return;
  reaperInstalled = true;
  const reap = () => {
    for (const c of LIVE) {
      try { c.proc.kill('SIGKILL'); } catch { /* already gone */ }
      try { rmSync(c.profile, { recursive: true, force: true }); } catch { /* fine */ }
    }
    LIVE.clear();
  };
  process.on('exit', reap);
  /* A killed gate must not leave orphans behind either. */
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => { reap(); process.exit(130); });
  }
}
