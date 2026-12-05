/*
 * Cuewell credits: the Supabase project the website talks to, in one place.
 * index.html (live pack prices) and account/ (sign-in, credits, checkout)
 * both read window.CUEWELL_CLOUD from here.
 *
 * The anon key is public by design. It only names the project; row-level
 * security on the server decides what it can read (the active packs, and a
 * signed-in user's own account).
 *
 * Local testing only: when the page is served from localhost, 127.0.0.1 or
 * [::1], ?cloud=<url>&anon=<anon key> points it at another project on this
 * computer, for example the local Supabase stack:
 *   /account/?cloud=http://127.0.0.1:55321&anon=<local anon key>
 * The choice is kept for the tab (sessionStorage); ?cloud=off drops it.
 * The pages' Content-Security-Policy still allows only the production URL in
 * connect-src, so a local test also needs a server that adds the local URL
 * there. On any other host, overrides are ignored.
 *
 * The "confirm you're human" check (Cloudflare Turnstile) before a sign-in
 * code is sent uses TURNSTILE_SITE_KEY below: account/ and verify/ (the page
 * the Cuewell app opens) read it as window.CUEWELL_TURNSTILE.siteKey. It is
 * public, like the anon key. Empty turns the check off. On localhost only,
 * ?turnstile=<site key> swaps in another key for that page load, for example
 * one of Cloudflare's test keys.
 */
(function (root) {
  'use strict';

  var PRODUCTION = Object.freeze({
    url: 'https://cduxtfixdbhckroekjsl.supabase.co',
    anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNkdXh0Zml4ZGJoY2tyb2VranNsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5MzUxODksImV4cCI6MjExMTUxMTE4OX0.LtPMXtdr1zmqRYzTJJyrFBhTzTvv6ViMZAznH02tmVM',
    override: false
  });

  // Cloudflare Turnstile site key. For now Cloudflare's always-pass test
  // key; the real key replaces it. Keep it the same as cloud.turnstileSiteKey
  // in src/core/config.js.
  var TURNSTILE_SITE_KEY = '0x4AAAAAAGZak7Kdq2t8KrLf';
  var SITE_KEY = /^[0-9A-Za-z_-]{8,128}$/;

  var OVERRIDE_KEY = 'cuewell.cloud.override';
  var LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
  var ANON_KEY = /^[A-Za-z0-9._-]{20,2048}$/;

  function isLocalHost(hostname) {
    return LOCAL_HOSTS.indexOf(String(hostname || '').toLowerCase()) !== -1;
  }

  // An override must point at this computer too, so a crafted localhost link
  // cannot send a developer's sign-in to someone else's server.
  function cleanOverride(value) {
    if (!value || typeof value !== 'object') return null;
    if (typeof value.anonKey !== 'string' || !ANON_KEY.test(value.anonKey)) return null;
    var url;
    try { url = new URL(String(value.url)); } catch (_) { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!isLocalHost(url.hostname) || url.username || url.password) return null;
    return Object.freeze({ url: url.origin, anonKey: value.anonKey, override: true });
  }

  function resolve(location, storage) {
    if (!location || !isLocalHost(location.hostname)) return PRODUCTION;
    var params;
    try { params = new URLSearchParams(location.search || ''); } catch (_) { return PRODUCTION; }

    if (params.get('cloud') === 'off') {
      try { storage.removeItem(OVERRIDE_KEY); } catch (_) {}
      return PRODUCTION;
    }
    if (params.has('cloud')) {
      var fresh = cleanOverride({ url: params.get('cloud'), anonKey: params.get('anon') });
      if (fresh) {
        try { storage.setItem(OVERRIDE_KEY, JSON.stringify({ url: fresh.url, anonKey: fresh.anonKey })); } catch (_) {}
      }
      return fresh || PRODUCTION;
    }
    var saved = null;
    try { saved = JSON.parse(storage.getItem(OVERRIDE_KEY)); } catch (_) {}
    return cleanOverride(saved) || PRODUCTION;
  }

  // { siteKey }: '' when the check is off.
  function turnstile(location) {
    var key = TURNSTILE_SITE_KEY;
    if (location && isLocalHost(location.hostname)) {
      var wanted = null;
      try { wanted = new URLSearchParams(location.search || '').get('turnstile'); } catch (_) {}
      if (wanted && SITE_KEY.test(wanted)) key = wanted;
    }
    return Object.freeze({ siteKey: SITE_KEY.test(key) ? key : '' });
  }

  var api = {
    PRODUCTION: PRODUCTION,
    OVERRIDE_KEY: OVERRIDE_KEY,
    TURNSTILE_SITE_KEY: TURNSTILE_SITE_KEY,
    resolve: resolve,
    turnstile: turnstile,
    isLocalHost: isLocalHost
  };
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }

  var storage = null;
  try { storage = root.sessionStorage; } catch (_) {}
  root.CUEWELL_CLOUD = resolve(root.location, storage);
  root.CUEWELL_TURNSTILE = turnstile(root.location);
})(this);
