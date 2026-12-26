/*
 * Shared Cuewell Cloud authentication, session lifecycle, Turnstile human-check,
 * and authenticated fetch helpers for browser pages (such as /admin/).
 *
 * Talks only to the Supabase project in cloud-config.js:
 *   POST /auth/v1/otp, /auth/v1/verify, /auth/v1/token?grant_type=refresh_token,
 *        /auth/v1/logout?scope=local
 * Pages may send other signed-in requests through authed() (the admin page's
 * second factor uses /auth/v1/user and /auth/v1/factors) and keep the session
 * that comes back with adoptSession().
 *
 * The session is kept in localStorage, or with `storage: 'session'` (the admin
 * page) in sessionStorage: only for that tab, gone when it closes.
 *
 * Every storage access is wrapped in try/catch so private browsing or
 * blocked storage never breaks the page.
 */
(function (root) {
  'use strict';

  var SESSION_KEY = 'cuewell.cloud.session';
  var RESEND_AFTER_S = 60;
  var REFRESH_EARLY_MS = 60 * 1000;
  var RETRY_REFRESH_MS = 30 * 1000;
  var REQUEST_TIMEOUT_MS = 20 * 1000;
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  /* ---------- Pure helpers ---------- */

  function codeDigits(text) {
    return String(text || '').replace(/\D+/g, '').slice(0, 6);
  }

  function waitSeconds(message) {
    var m = /after (\d{1,4}) seconds?/i.exec(String(message || ''));
    return m ? Number(m[1]) : 0;
  }

  function authError(status, body, step) {
    var code = body && (body.error_code || body.code || body.error);
    var msg = (body && (body.msg || body.message || body.error_description)) || '';
    code = typeof code === 'string' ? code : '';
    if (status === 0) return 'Can’t reach Cuewell right now. Check your connection and try again.';
    if (status === 429) {
      var wait = waitSeconds(msg);
      if (wait) return 'Please wait ' + wait + ' seconds before asking for another code.';
      if (code === 'over_email_send_rate_limit' || /email rate limit/i.test(msg)) {
        return 'We’ve sent too many sign-in emails in the last hour. Try again later.';
      }
      return 'Too many tries. Wait a few minutes and try again.';
    }
    if (step === 'verify' && (status === 400 || status === 401 || status === 403 || status === 422)) {
      return 'That code is wrong or has expired. Check the latest email, or send a new code.';
    }
    if (code === 'email_address_invalid' || code === 'validation_failed' || /invalid.*email|email.*invalid/i.test(msg)) {
      return 'That email address doesn’t look right. Check it and try again.';
    }
    if (step === 'send' && (code === 'captcha_failed' || /captcha/i.test(msg))) {
      return 'Verification failed. Please try again.';
    }
    if (code === 'signup_disabled' || code === 'email_provider_disabled' || code === 'otp_disabled') {
      return 'Sign-in is turned off right now. Try again later.';
    }
    if (status >= 500 && step === 'send') return 'We couldn’t send the email just now. Try again in a minute.';
    return 'Something went wrong. Try again in a minute.';
  }

  function otpBody(email, captchaToken) {
    var body = { email: email, create_user: true };
    if (typeof captchaToken === 'string' && captchaToken) {
      body.gotrue_meta_security = { captcha_token: captchaToken };
    }
    return body;
  }

  function cleanSession(s, cloudUrl) {
    if (!s || typeof s !== 'object') return null;
    if (typeof s.access_token !== 'string' || typeof s.refresh_token !== 'string') return null;
    if (typeof s.expires_at !== 'number' || s.url !== cloudUrl) return null;
    return {
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_at: s.expires_at,
      email: typeof s.email === 'string' ? s.email : '',
      url: s.url
    };
  }

  function sessionFrom(data, email, cloudUrl) {
    if (!data || typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string') return null;
    var expiresAt = typeof data.expires_at === 'number'
      ? data.expires_at * 1000
      : Date.now() + (typeof data.expires_in === 'number' ? data.expires_in : 3600) * 1000;
    var userEmail = data.user && typeof data.user.email === 'string' ? data.user.email : email;
    return cleanSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
      email: userEmail || '',
      url: cloudUrl
    }, cloudUrl);
  }

  /* ---------- Browser client factory ---------- */

  var CHECK_WAIT = 'Checking that you’re human…';
  var CHECK_FAILED = 'The human check didn’t work. Choose Try again.';
  var CHECK_MISSING = 'The human check couldn’t load. Check your connection, allow challenges.cloudflare.com if a blocker stops it, then reload this page.';

  function createAuthClient(opts) {
    opts = opts || {};
    var win = opts.window || root;
    var doc = win.document;
    var cloud = opts.cloud;
    var el = opts.elements || {};
    var storageName = opts.storage === 'session' ? 'sessionStorage' : 'localStorage';
    var siteKey = opts.turnstileSiteKey != null
      ? opts.turnstileSiteKey
      : ((win.CUEWELL_TURNSTILE && win.CUEWELL_TURNSTILE.siteKey) || '');

    var session = null;
    var refreshTimer = null;
    var refreshing = null;
    var pendingEmail = '';
    var resendTimer = null;
    var verifying = false;

    function readJson(key) {
      try {
        var raw = win[storageName].getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    }

    function writeJson(key, value) {
      try { win[storageName].setItem(key, JSON.stringify(value)); } catch (_) {}
    }

    function removeKey(key) {
      try { win[storageName].removeItem(key); } catch (_) {}
    }

    function say(text, isError) {
      if (!el.message) return;
      el.message.textContent = text || '';
      el.message.classList.toggle('is-error', !!(text && isError));
    }

    function focus(node) {
      if (node && node.focus) node.focus({ preventScroll: false });
    }

    function busy(button, on, label) {
      if (!button) return;
      var text = (button.querySelector && button.querySelector('[data-btn-label]')) || button;
      if (on) {
        button.dataset.label = button.dataset.label || text.textContent;
        text.textContent = label;
      } else if (button.dataset.label) {
        text.textContent = button.dataset.label;
        delete button.dataset.label;
      }
      button.disabled = !!on;
      button.setAttribute('aria-busy', on ? 'true' : 'false');
    }

    function request(path, reqOpts) {
      reqOpts = reqOpts || {};
      var headers = { apikey: cloud.anonKey };
      if (reqOpts.token) headers.authorization = 'Bearer ' + reqOpts.token;
      if (reqOpts.body) headers['content-type'] = 'application/json';
      var init = {
        method: reqOpts.method || 'GET',
        headers: headers,
        body: reqOpts.body ? JSON.stringify(reqOpts.body) : undefined,
        credentials: 'omit',
        cache: 'no-store',
        keepalive: !!reqOpts.keepalive
      };
      if (win.AbortSignal && win.AbortSignal.timeout) init.signal = win.AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      return win.fetch(cloud.url + path, init).then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (_) {}
          return { status: res.status, ok: res.ok, data: data };
        });
      }).catch(function () {
        return { status: 0, ok: false, data: null };
      });
    }

    function syncFromStorage() {
      var stored = cleanSession(readJson(SESSION_KEY), cloud.url);
      if (session && stored && stored.refresh_token !== session.refresh_token) {
        session = stored;
        return true;
      }
      return false;
    }

    function setSession(s) {
      session = s;
      if (s) writeJson(SESSION_KEY, s);
      else removeKey(SESSION_KEY);
      scheduleRefresh();
    }

    function scheduleRefresh(delay) {
      clearTimeout(refreshTimer);
      if (!session) return;
      var wait = delay != null ? delay : session.expires_at - REFRESH_EARLY_MS - Date.now();
      refreshTimer = setTimeout(function () {
        refreshSession().then(function (result) {
          if (result === 'retry') scheduleRefresh(RETRY_REFRESH_MS);
          else if (result === 'invalid') signOut('Your session ended. Sign in again.');
        });
      }, Math.min(Math.max(wait, 0), 0x7fffffff));
    }

    function refreshSession() {
      if (refreshing) return refreshing;
      if (!session) return Promise.resolve('invalid');
      if (syncFromStorage() && session.expires_at - Date.now() > REFRESH_EARLY_MS) {
        scheduleRefresh();
        return Promise.resolve('ok');
      }
      var current = session;
      refreshing = request('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        body: { refresh_token: current.refresh_token }
      }).then(function (res) {
        if (session !== current) return session ? 'ok' : 'invalid';
        var next = res.ok ? sessionFrom(res.data, current.email, cloud.url) : null;
        if (next) {
          setSession(next);
          return 'ok';
        }
        if (res.ok || res.status === 0 || res.status === 429 || res.status >= 500) return 'retry';
        return syncFromStorage() ? 'ok' : 'invalid';
      }).then(function (result) {
        refreshing = null;
        return result;
      }, function () {
        refreshing = null;
        return 'retry';
      });
      return refreshing;
    }

    function authed(path, reqOpts) {
      reqOpts = reqOpts || {};
      if (!session) return Promise.resolve({ status: 401, ok: false, data: null, signedOut: true });

      function send() {
        return request(path, { method: reqOpts.method, body: reqOpts.body, token: session.access_token });
      }
      function endSession() {
        signOut('Your session ended. Sign in again.');
        return { status: 401, ok: false, data: null, signedOut: true };
      }

      var ready = session.expires_at - Date.now() < REFRESH_EARLY_MS ? refreshSession() : Promise.resolve('ok');
      return ready.then(function (pre) {
        if (pre === 'invalid') return endSession();
        if (!session) return { status: 401, ok: false, data: null, signedOut: true };
        return send().then(function (res) {
          if (res.status !== 401) return res;
          return refreshSession().then(function (result) {
            if (result === 'retry') return { status: 0, ok: false, data: null };
            if (result !== 'ok' || !session) return endSession();
            return send().then(function (again) {
              return again.status === 401 ? endSession() : again;
            });
          });
        });
      });
    }

    function humanCheck(box, status, retry, onChange) {
      var check = { id: null, token: '', failed: false };

      function render() {
        if (status) {
          status.textContent = !siteKey || check.token ? '' : check.failed ? (check.id === null ? CHECK_MISSING : CHECK_FAILED) : CHECK_WAIT;
          status.classList.toggle('is-error', check.failed);
        }
        if (retry) retry.hidden = !check.failed || check.id === null;
        onChange();
      }
      function setToken(token) {
        check.token = typeof token === 'string' && token.length <= 2048 ? token : '';
        if (check.token) check.failed = false;
        render();
      }

      check.mount = function () {
        if (!siteKey || !box || check.id !== null) return;
        var ts = win.turnstile;
        if (!ts || typeof ts.render !== 'function') {
          check.failed = true;
          render();
          return;
        }
        try {
          check.id = ts.render(box, {
            sitekey: siteKey,
            appearance: 'interaction-only',
            'response-field': false,
            'refresh-expired': 'auto',
            callback: setToken,
            'expired-callback': function () { setToken(''); },
            'timeout-callback': function () { setToken(''); },
            'error-callback': function () {
              check.failed = true;
              setToken('');
              return true;
            }
          });
        } catch (_) {
          check.id = null;
          check.failed = true;
        }
        if (check.id === undefined) check.id = null;
        render();
      };
      check.reset = function () {
        check.token = '';
        check.failed = false;
        if (check.id !== null) {
          try { win.turnstile.reset(check.id); } catch (_) {}
        } else {
          check.mount();
        }
        render();
      };
      check.take = function () {
        var token = check.token;
        check.token = '';
        render();
        return token;
      };
      check.unmount = function () {
        if (check.id !== null) {
          try { win.turnstile.remove(check.id); } catch (_) {}
        }
        check.id = null;
        check.token = '';
        check.failed = false;
        render();
      };
      check.ready = function () { return !siteKey || !!check.token; };
      if (retry) retry.addEventListener('click', function () { check.reset(); });
      return check;
    }

    var emailCheck = humanCheck(el.emailCaptcha, el.emailCaptchaStatus, el.emailCaptchaRetry, renderSendButtons);
    var codeCheck = humanCheck(el.codeCaptcha, el.codeCaptchaStatus, el.codeCaptchaRetry, renderSendButtons);

    function renderSendButtons() {
      if (el.sendBtn && el.sendBtn.getAttribute('aria-busy') !== 'true') {
        el.sendBtn.disabled = !emailCheck.ready();
      }
      if (el.resendBtn && el.resendBtn.getAttribute('aria-busy') !== 'true' && !resendTimer) {
        el.resendBtn.disabled = !codeCheck.ready();
      }
    }

    function stopResendTimer() {
      clearInterval(resendTimer);
      resendTimer = null;
    }

    function startResendTimer(seconds) {
      stopResendTimer();
      var left = seconds;
      function tick() {
        if (!el.resendBtn) return;
        if (left <= 0) {
          stopResendTimer();
          el.resendBtn.textContent = 'Resend code';
          renderSendButtons();
          return;
        }
        el.resendBtn.disabled = true;
        el.resendBtn.textContent = 'Resend code in ' + left + ' s';
        left -= 1;
      }
      tick();
      resendTimer = setInterval(tick, 1000);
    }

    function updateAccountLinks(signedIn) {
      if (!el.accountLinks) return;
      el.accountLinks.forEach(function (a) { a.textContent = signedIn ? 'Account' : 'Sign in'; });
    }

    function showStep(step) {
      if (el.emailForm) el.emailForm.hidden = step !== 'email';
      if (el.codeForm) el.codeForm.hidden = step !== 'code';
      if (step === 'email') emailCheck.mount();
      if (step === 'code') codeCheck.mount();
      if (step === 'signed') {
        emailCheck.unmount();
        codeCheck.unmount();
      }
      updateAccountLinks(step === 'signed');
      if (opts.onShowStep) opts.onShowStep(step);
    }

    function showEmailStep() {
      stopResendTimer();
      if (el.codeInput) el.codeInput.value = '';
      showStep('email');
    }

    function sendCode(email, isResend) {
      var button = isResend ? el.resendBtn : el.sendBtn;
      var check = isResend ? codeCheck : emailCheck;
      if (!check.ready()) {
        say('Wait for the human check to finish, then try again.', true);
        return Promise.resolve();
      }
      var captchaToken = check.take();
      busy(button, true, 'Sending…');
      say('');
      return request('/auth/v1/otp', { method: 'POST', body: otpBody(email, captchaToken) }).then(function (res) {
        busy(button, false);
        if (captchaToken) check.reset();
        renderSendButtons();
        if (res.ok) {
          pendingEmail = email;
          if (el.sentTo) el.sentTo.textContent = email;
          if (!isResend && el.codeInput) el.codeInput.value = '';
          showStep('code');
          startResendTimer(RESEND_AFTER_S);
          say(isResend ? 'We sent a new code. Use the latest email.' : '');
          focus(el.codeInput);
          return;
        }
        var body = res.data || {};
        say(authError(res.status, body, 'send'), true);
        var wait = res.status === 429 ? waitSeconds(body.msg || body.message) : 0;
        if (isResend) startResendTimer(wait || RESEND_AFTER_S);
      });
    }

    function verifyCode() {
      if (!el.codeInput) return;
      var code = codeDigits(el.codeInput.value);
      el.codeInput.value = code;
      if (code.length !== 6) {
        say('Enter the 6 digits from the email.', true);
        focus(el.codeInput);
        return;
      }
      if (verifying) return;
      verifying = true;
      busy(el.verifyBtn, true, 'Signing in…');
      say('');
      request('/auth/v1/verify', {
        method: 'POST',
        body: { email: pendingEmail, token: code, type: 'email' }
      }).then(function (res) {
        verifying = false;
        busy(el.verifyBtn, false);
        var next = res.ok ? sessionFrom(res.data, pendingEmail, cloud.url) : null;
        if (!next) {
          say(res.ok ? 'Something went wrong. Try again in a minute.' : authError(res.status, res.data, 'verify'), true);
          if (el.codeInput.select) el.codeInput.select();
          focus(el.codeInput);
          return;
        }
        stopResendTimer();
        setSession(next);
        showStep('signed');
        if (opts.onSignedIn) opts.onSignedIn(next, { fresh: true });
      });
    }

    function signOut(message) {
      var old = session;
      setSession(null);
      if (old) {
        request('/auth/v1/logout?scope=local', { method: 'POST', token: old.access_token, keepalive: true });
      }
      showEmailStep();
      say(message || 'You’re signed out.');
      if (opts.onSignedOut) opts.onSignedOut(message);
      focus(el.emailInput);
    }

    function onStorage(e) {
      if (e.key !== SESSION_KEY) return;
      var next = cleanSession(readJson(SESSION_KEY), cloud.url);
      if (!next && session) {
        session = null;
        clearTimeout(refreshTimer);
        showEmailStep();
        say('You signed out in another tab.');
        if (opts.onSignedOut) opts.onSignedOut('You signed out in another tab.');
      } else if (next && (!session || next.refresh_token !== session.refresh_token)) {
        var wasSignedOut = !session;
        session = next;
        scheduleRefresh();
        if (wasSignedOut) {
          showStep('signed');
          if (opts.onSignedIn) opts.onSignedIn(next, { fresh: false });
        }
      }
    }

    function resume() {
      var stored = cleanSession(readJson(SESSION_KEY), cloud.url);
      if (!stored) {
        if (session) onStorage({ key: SESSION_KEY });
        return;
      }
      if (!session) {
        onStorage({ key: SESSION_KEY });
        return;
      }
      syncFromStorage();
      scheduleRefresh();
      if (opts.onResume) opts.onResume(session);
    }

    function bindEvents() {
      if (el.emailForm) {
        el.emailForm.addEventListener('submit', function (e) {
          e.preventDefault();
          var email = (el.emailInput && el.emailInput.value || '').trim();
          if (!EMAIL.test(email) || email.length > 254) {
            say('Enter your email address, like name@example.com.', true);
            focus(el.emailInput);
            return;
          }
          el.emailInput.value = email;
          sendCode(email, false);
        });
      }
      if (el.codeForm) {
        el.codeForm.addEventListener('submit', function (e) {
          e.preventDefault();
          verifyCode();
        });
      }
      if (el.codeInput) {
        el.codeInput.addEventListener('input', function () {
          var digits = codeDigits(el.codeInput.value);
          if (digits !== el.codeInput.value) el.codeInput.value = digits;
          if (digits.length === 6) verifyCode();
        });
        el.codeInput.addEventListener('paste', function (e) {
          var text = e.clipboardData && e.clipboardData.getData('text');
          if (text == null) return;
          e.preventDefault();
          el.codeInput.value = codeDigits(text);
          if (el.codeInput.value.length === 6) verifyCode();
        });
      }
      if (el.resendBtn) {
        el.resendBtn.addEventListener('click', function () {
          if (pendingEmail) sendCode(pendingEmail, true);
        });
      }
      if (el.changeEmailBtn) {
        el.changeEmailBtn.addEventListener('click', function () {
          showEmailStep();
          say('');
          if (el.emailInput) el.emailInput.value = pendingEmail;
          focus(el.emailInput);
        });
      }
      win.addEventListener('storage', onStorage);
      win.addEventListener('pageshow', function (e) {
        if (e && e.persisted) resume();
      });
      doc.addEventListener('visibilitychange', function () {
        if (doc.visibilityState === 'visible') resume();
      });
    }

    function init() {
      if (win.top !== win.self) {
        say(opts.frameMessage || 'Open this page directly in your browser.', true);
        return false;
      }
      bindEvents();
      session = cleanSession(readJson(SESSION_KEY), cloud.url);
      if (!session) {
        removeKey(SESSION_KEY);
        showStep('email');
        return false;
      }
      scheduleRefresh();
      showStep('signed');
      if (opts.onSignedIn) opts.onSignedIn(session, { fresh: false });
      return true;
    }

    return {
      init: init,
      request: request,
      authed: authed,
      signOut: signOut,
      say: say,
      busy: busy,
      focus: focus,
      getSession: function () { return session; },
      // Keeps a token response (such as the aal2 session from verifying a second
      // factor) as the session: stored and refreshed like one from sign-in.
      // Returns false, keeping the current session, when `data` is not one.
      adoptSession: function (data) {
        var next = sessionFrom(data, session ? session.email : '', cloud.url);
        if (!next) return false;
        setSession(next);
        return true;
      },
      unmountCaptchas: function () { emailCheck.unmount(); codeCheck.unmount(); }
    };
  }

  var api = {
    SESSION_KEY: SESSION_KEY,
    codeDigits: codeDigits,
    waitSeconds: waitSeconds,
    authError: authError,
    otpBody: otpBody,
    cleanSession: cleanSession,
    sessionFrom: sessionFrom,
    createAuthClient: createAuthClient
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }

  root.CUEWELL_AUTH = api;
})(this);
