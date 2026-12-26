/*
 * The human check the Cuewell app opens before it asks for a sign-in code.
 *
 * The app opens /verify/?state=<16 to 64 base64url characters> in a window
 * of its own. This page runs a Cloudflare Turnstile widget (site key from
 * ../cloud-config.js) and, once it passes, goes to
 *   /verify/done/#token=<urlencoded token>&state=<state>
 * where the app reads the token and the state from the address and closes
 * the window. The state is the app's own value, echoed so the app knows the
 * answer is for its window. Nothing else leaves the page: it makes no
 * requests of its own and has no analytics.
 */
(function (root) {
  'use strict';

  var STATE = /^[A-Za-z0-9_-]{16,64}$/;
  var TOKEN = /^[\x21-\x7E]{1,2048}$/;
  var MESSAGES = {
    badLink: 'This verification link is not valid. Close this window and choose Send code in Cuewell again.',
    framed: 'Open this page from the Cuewell app.',
    off: 'Verification is not available right now. Close this window and try again later.',
    missing: 'The check couldn’t load. Check your connection, allow challenges.cloudflare.com if a blocker stops it, then choose Try again.',
    failed: 'The check didn’t work. Choose Try again.',
    expired: 'The check expired. Choose Try again.',
    done: 'Done. Returning to Cuewell…'
  };

  // The state from ?state=, or '' when it is missing, repeated or malformed.
  function readState(search) {
    var params;
    try { params = new URLSearchParams(search || ''); } catch (_) { return ''; }
    var all = params.getAll('state');
    return all.length === 1 && STATE.test(all[0]) ? all[0] : '';
  }

  function isToken(value) {
    return typeof value === 'string' && TOKEN.test(value);
  }

  // Where the page goes once the check passes: done/ under this page's
  // folder (/verify/done/ on the website), the path the app expects.
  function doneUrl(token, state, pagePath) {
    var dir = typeof pagePath === 'string' && pagePath.charAt(0) === '/' ? pagePath.replace(/[^/]*$/, '') : '/verify/';
    return dir + 'done/#token=' + encodeURIComponent(token) + '&state=' + encodeURIComponent(state);
  }

  var api = { readState: readState, isToken: isToken, doneUrl: doneUrl, MESSAGES: MESSAGES };
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }

  /* ---------- Page ---------- */

  var doc = root.document;
  // The system draws a dragged link or text in a window of its own, which a
  // screen share shows: nothing is dragged, as in the app's own pages.
  doc.addEventListener('dragstart', function (event) { event.preventDefault(); }, true);
  var el = {
    box: doc.querySelector('[data-captcha]'),
    message: doc.querySelector('[data-message]'),
    retry: doc.querySelector('[data-retry]')
  };
  if (!el.box || !el.message || !el.retry) return;

  var widget = null;
  var finished = false;

  function say(text, isError) {
    el.message.textContent = text || '';
    el.message.classList.toggle('is-error', !!(text && isError));
  }

  function offerRetry(text) {
    say(text, true);
    el.retry.hidden = false;
  }

  function init() {
    if (root.top !== root.self) {
      say(MESSAGES.framed, true);
      return;
    }
    var state = readState(root.location.search);
    if (!state) {
      say(MESSAGES.badLink, true);
      return;
    }
    var siteKey = root.CUEWELL_TURNSTILE && root.CUEWELL_TURNSTILE.siteKey;
    if (!siteKey) {
      say(MESSAGES.off, true);
      return;
    }

    function render() {
      var ts = root.turnstile;
      if (!ts || typeof ts.render !== 'function') {
        offerRetry(MESSAGES.missing);
        return;
      }
      try {
        widget = ts.render(el.box, {
          sitekey: siteKey,
          appearance: 'always',
          'response-field': false,
          // The token is used right away; an expired check asks for a retry.
          'refresh-expired': 'manual',
          callback: function (token) {
            if (finished) return;
            if (!isToken(token)) {
              offerRetry(MESSAGES.failed);
              return;
            }
            finished = true;
            el.retry.hidden = true;
            say(MESSAGES.done);
            root.location.replace(doneUrl(token, state, root.location.pathname));
          },
          'error-callback': function () {
            offerRetry(MESSAGES.failed);
            return true; // handled: the message says what to do
          },
          'expired-callback': function () { offerRetry(MESSAGES.expired); },
          'timeout-callback': function () { offerRetry(MESSAGES.expired); }
        });
      } catch (_) {
        widget = null;
        offerRetry(MESSAGES.failed);
      }
    }

    el.retry.addEventListener('click', function () {
      if (finished) return;
      el.retry.hidden = true;
      say('');
      if (widget === null || widget === undefined) {
        // The script never loaded: load the page again.
        if (!root.turnstile) {
          root.location.reload();
          return;
        }
        render();
        return;
      }
      try { root.turnstile.reset(widget); } catch (_) { offerRetry(MESSAGES.failed); }
    });

    render();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(this);
