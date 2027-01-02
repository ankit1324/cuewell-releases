/*
 * Cuewell account page: sign in with an emailed 6-digit code, see your
 * credits, and buy a pack through Cuewell's UPI checkout.
 *
 * Talks only to the Supabase project in ../cloud-config.js:
 *   POST /auth/v1/otp, /auth/v1/verify, /auth/v1/token?grant_type=refresh_token, /auth/v1/logout
 *   GET  /functions/v1/account   -> { email, credits, promo_credits, promo_expires_at, payments_enabled,
 *                                     packs: [{ id, credits, amount_paise }] }
 *        ?purchase=<id> adds purchase: { id, status: pending | paid | closed, credits }, or null;
 *        for an Interview Pass credits is 0 and pass is true
 *        passes: the Interview Passes on sale, [{ id, questions, hours, start_within_days, amount_paise }]
 *        pass: the user's own, running or else waiting: { status: active | waiting, questions_left,
 *              questions_total, hours, ends_at, start_by, more_waiting }, or null
 *   POST /functions/v1/account {action:'redeem', code} -> { granted, credits, promo_credits, promo_expires_at }
 *   POST /functions/v1/checkout  -> { url, purchase_id } (a UPI checkout page), or 503
 *        { error: { type: 'payments_disabled' } } while buying is switched off
 * `credits` is everything spendable now; `promo_credits` is the part of it
 * that expires, at `promo_expires_at` (null when there are none). An older
 * server sends neither: no promo credits. passes and pass are left out by an older server, and
 * when they could not be read: the page then goes on showing the last ones it got, if any. `credits` never counts the questions of a pass.
 *
 * The session (tokens, expiry, email) lives in localStorage, the same as the
 * Supabase JS client keeps it. Every remote value is written with textContent.
 *
 * Asking for a code needs a "confirm you're human" check first: a Cloudflare
 * Turnstile widget (site key from ../cloud-config.js) above Send code, and
 * one above Resend code. Its token goes with the request as
 * gotrue_meta_security.captcha_token. A token works once, so the widget is
 * reset after every attempt and the button waits for the next token. With
 * no site key there is no widget and codes are sent as before.
 */
(function (root) {
  'use strict';

  var SESSION_KEY = 'cuewell.cloud.session';
  var CHECKOUT_KEY = 'cuewell.cloud.checkout'; // the checkout started here: its purchase id, or the credits before it
  var RESEND_AFTER_S = 60; // matches the server's per-address limit (auth.email.max_frequency)
  var REFRESH_EARLY_MS = 60 * 1000;
  var RETRY_REFRESH_MS = 30 * 1000;
  var POLL_EVERY_MS = 3000;
  var POLL_FOR_MS = 60 * 1000;
  var REQUEST_TIMEOUT_MS = 20 * 1000;
  var PACK_ID = /^[a-z0-9_-]{1,32}$/;
  var PURCHASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var PURCHASE_STATUSES = ['pending', 'paid', 'closed'];
  var PASS_STATUSES = ['active', 'waiting'];
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // Cuewell's own UPI checkout (YouPI-PG): the new host and the earlier one, no hosts under them.
  var UPI_CHECKOUT_HOSTS = ['upi.cuewell.online', 'upi.chaudharyankit.in'];
  var PAYMENTS_OFF = 'Buying credits is coming soon. Your free credits work in the app now.';
  // promo_expires_at: an ISO 8601 date and time with its time zone, as Postgres writes a
  // timestamptz ("2026-12-28T13:00:00.123456+00:00").
  var ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
  var DAY_MS = 24 * 60 * 60 * 1000;

  /* ---------- Pure helpers (unit-tested) ---------- */

  // Payment pages must be https on one of Cuewell's UPI checkout hosts exactly.
  function isCheckoutUrl(value) {
    if (typeof value !== 'string' || value.length > 2048) return false;
    var url;
    try { url = new URL(value); } catch (_) { return false; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    var host = url.hostname.toLowerCase();
    return UPI_CHECKOUT_HOSTS.indexOf(host) !== -1;
  }

  // The first six digits of whatever was typed or pasted ("123 456", "Code: 123456").
  function codeDigits(text) {
    return String(text || '').replace(/\D+/g, '').slice(0, 6);
  }

  // "For security purposes, you can only request this after 42 seconds." -> 42
  function waitSeconds(message) {
    var m = /after (\d{1,4}) seconds?/i.exec(String(message || ''));
    return m ? Number(m[1]) : 0;
  }

  function isCount(n, allowZero) {
    return typeof n === 'number' && Number.isInteger(n) && n <= 100000000 && (allowZero ? n >= 0 : n > 0);
  }

  function validPack(p) {
    return !!p && typeof p.id === 'string' && PACK_ID.test(p.id) && isCount(p.credits) && isCount(p.amount_paise);
  }

  function validAccount(data) {
    if (!data || typeof data !== 'object' || !isCount(data.credits, true)) return null;
    var packs = Array.isArray(data.packs) ? data.packs.filter(validPack).slice(0, 6) : [];
    var passes = Array.isArray(data.passes) ? data.passes.filter(validPassOffer).slice(0, 6) : [];
    var promo = promoPart(data);
    return {
      email: typeof data.email === 'string' ? data.email.slice(0, 254) : '',
      credits: data.credits,
      promo_credits: promo.promo_credits,
      promo_expires_at: promo.promo_expires_at,
      // Buying is on only when the server says so; a missing field means off.
      payments_enabled: data.payments_enabled === true,
      packs: packs.map(function (p) { return { id: p.id, credits: p.credits, amount_paise: p.amount_paise }; }),
      passes: passes.map(function (p) {
        return { id: p.id, questions: p.questions, hours: p.hours, start_within_days: p.start_within_days, amount_paise: p.amount_paise };
      }),
      pass: ownPass(data.pass)
    };
  }

  // An Interview Pass on sale.
  function validPassOffer(p) {
    return !!p && typeof p.id === 'string' && PACK_ID.test(p.id) && isCount(p.questions) && isCount(p.hours) &&
      isCount(p.start_within_days) && isCount(p.amount_paise);
  }

  // The user's own pass in an account response, or null when there is none or it is malformed.
  function ownPass(p) {
    if (!p || typeof p !== 'object' || PASS_STATUSES.indexOf(p.status) === -1) return null;
    if (!isCount(p.questions_left, true) || !isCount(p.questions_total) || !isCount(p.hours)) return null;
    var ends = timeOf(p.ends_at) !== null ? p.ends_at : null;
    if (p.status === 'active' && !ends) return null;
    return {
      status: p.status,
      questions_left: p.questions_left,
      questions_total: p.questions_total,
      hours: p.hours,
      ends_at: ends,
      start_by: timeOf(p.start_by) !== null ? p.start_by : null,
      more_waiting: isCount(p.more_waiting) ? p.more_waiting : 0
    };
  }

  // The time an ISO timestamp stands for, in ms since 1970, or null for anything else.
  function timeOf(value) {
    if (typeof value !== 'string' || value.length > 64 || !ISO_TIME.test(value)) return null;
    var time = Date.parse(value);
    return isFinite(time) ? time : null;
  }

  // The promo part of an account or redeem answer: { promo_credits, promo_expires_at }. An older
  // server sends neither, which is no promo credits; so is a bad value, or a count without its expiry.
  function promoPart(data) {
    var count = data && isCount(data.promo_credits, true) ? data.promo_credits : 0;
    var expires = data && timeOf(data.promo_expires_at) !== null ? data.promo_expires_at : null;
    return count > 0 && expires ? { promo_credits: count, promo_expires_at: expires } : { promo_credits: 0, promo_expires_at: null };
  }

  // The promo credits to show for an account at `now` (ms): { count, time }, never more than its
  // credits; null when there are none or they have expired.
  function activePromo(data, now) {
    if (!data || !isCount(data.credits, true) || !isCount(data.promo_credits, true)) return null;
    var count = Math.min(data.promo_credits, data.credits);
    var time = timeOf(data.promo_expires_at);
    return count > 0 && time !== null && time > now ? { count: count, time: time } : null;
  }

  function formatTime(time, locale, options) {
    var format;
    try {
      format = new Intl.DateTimeFormat(locale, options);
    } catch (_) {
      // A locale Intl does not take: the browser's.
      format = new Intl.DateTimeFormat(undefined, options);
    }
    return format.format(time);
  }

  // The local calendar day of `time` as a day count, so two times compare by date.
  function localDay(time) {
    var d = new Date(time);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
  }

  // When promo credits expire, after "expire": "on 28 Dec 2026", or "today at 6:30 PM" /
  // "tomorrow at 6:30 PM" within 24 hours. In `locale`, the browser's by default.
  function expiryWords(time, now, locale) {
    var days = localDay(time) - localDay(now);
    if (time - now < DAY_MS && (days === 0 || days === 1)) {
      return (days === 0 ? 'today' : 'tomorrow') + ' at ' + formatTime(time, locale, { hour: 'numeric', minute: '2-digit' });
    }
    return 'on ' + formatTime(time, locale, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // The line under Credits left: "Includes 100 promo credits that expire on 28 Dec 2026", or ''
  // when there are none.
  function promoLine(data, now, locale) {
    var promo = activePromo(data, now);
    if (!promo) return '';
    return 'Includes ' + promo.count.toLocaleString('en-IN') +
      (promo.count === 1 ? ' promo credit that expires ' : ' promo credits that expire ') + expiryWords(promo.time, now, locale);
  }

  function counted(n, one, many) {
    return n.toLocaleString('en-IN') + ' ' + (n === 1 ? one : many);
  }

  // When a running pass ends, after "until": "6:40 PM today", "6:40 PM tomorrow" or
  // "6:40 PM on 28 Dec 2026".
  function untilWords(time, now, locale) {
    var days = localDay(time) - localDay(now);
    return formatTime(time, locale, { hour: 'numeric', minute: '2-digit' }) + ' ' +
      (days === 0 ? 'today' : days === 1 ? 'tomorrow' : 'on ' + formatTime(time, locale, { day: 'numeric', month: 'short', year: 'numeric' }));
  }

  // The user's own pass in words: { left, detail }.
  function passWords(pass, now, locale) {
    var detail;
    if (pass.status === 'active') {
      detail = 'Running until ' + untilWords(timeOf(pass.ends_at), now, locale) + '. Your credits stay untouched until then.';
    } else {
      detail = 'Waiting. It starts by itself with your first question and then runs ' + counted(pass.hours, 'hour', 'hours') + '.' +
        (pass.start_by ? ' Start it by ' + formatTime(timeOf(pass.start_by), locale, { day: 'numeric', month: 'short', year: 'numeric' }) + ', or it is lost.' : '');
    }
    if (pass.more_waiting) detail += ' ' + counted(pass.more_waiting, 'more pass is', 'more passes are') + ' waiting.';
    return { left: counted(pass.questions_left, 'question', 'questions') + ' left', detail: detail };
  }

  // After a paid pass. `pass` is the user's own pass in the same response.
  function passPaidMessage(pass) {
    var next = 'Your Interview Pass is ready. It starts by itself with your first question.';
    if (pass && pass.more_waiting) next = 'Your new Interview Pass waits its turn: one runs at a time.';
    else if (pass && pass.status === 'active') next = 'Your Interview Pass is running.';
    return 'Payment received. ' + next;
  }

  // The credits that never expire in an account or redeem answer: credits minus promo credits.
  function lastingCredits(data) {
    return Math.max(0, data.credits - promoPart(data).promo_credits);
  }

  // After a redeem: "Added 100 credits. They expire on 28 Dec 2026." when the code's credits went
  // to the promo credits, else "Added 100 credits." as for credits that never expire, and when
  // `before` (the account shown before it) is not known. A code whose credits never expire adds
  // them to the credits that never expire. Spending takes promo credits first, so comparing those
  // tells the two apart even when the page has been open a while.
  function redeemMessage(data, before, now, locale) {
    var granted = Number((data && data.granted) || 0);
    var plain = 'Added ' + granted.toLocaleString('en-IN') + ' credits.';
    var promo = activePromo(Object.assign({ credits: data && data.credits }, promoPart(data)), now);
    if (!promo || !before || !isCount(before.credits, true)) return plain;
    if (lastingCredits(data) - lastingCredits(before) >= granted) return plain;
    return 'Added ' + granted.toLocaleString('en-IN') + (granted === 1 ? ' credit. It expires ' : ' credits. They expire ') +
      expiryWords(promo.time, now, locale) + '.';
  }

  // A purchase id (a UUID, lower-cased), or null for anything else.
  function purchaseId(value) {
    return typeof value === 'string' && PURCHASE_ID.test(value) ? value.toLowerCase() : null;
  }

  // The purchase in an account response read with ?purchase=: undefined when the
  // response has no purchase field (a server from before purchases were tracked, so
  // the balance is watched instead), null when the server does not know it or sent
  // something malformed, else { id, status, credits }, with pass: true for an Interview Pass
  // (which adds no credits).
  function purchaseState(body) {
    if (!body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, 'purchase')) return undefined;
    var p = body.purchase;
    var id = p && typeof p === 'object' ? purchaseId(p.id) : null;
    if (!id || PURCHASE_STATUSES.indexOf(p.status) === -1) return null;
    if (p.pass === true) return { id: id, status: p.status, credits: 0, pass: true };
    // A paid purchase names the credits it added; without them it is not confirmed.
    if (p.status === 'paid' && !isCount(p.credits)) return null;
    return { id: id, status: p.status, credits: isCount(p.credits) ? p.credits : 0 };
  }

  // A friendly message for an error from Supabase Auth. `step` is 'send', 'verify' or 'refresh'.
  function authError(status, body, step) {
    var code = body && (body.error_code || body.code || body.error);
    var msg = body && (body.msg || body.message || body.error_description) || '';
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

  // The body of POST /auth/v1/otp; the human-check token only when there is one.
  function otpBody(email, captchaToken) {
    var body = { email: email, create_user: true };
    if (typeof captchaToken === 'string' && captchaToken) body.gotrue_meta_security = { captcha_token: captchaToken };
    return body;
  }

  // A friendly message for a failed checkout, of an Interview Pass when `isPass`.
  function checkoutError(status, body, isPass) {
    var type = body && body.error && body.error.type;
    if (status === 0) return 'Can’t reach Cuewell right now. Check your connection and try again.';
    if (status === 503 && type === 'payments_disabled') return PAYMENTS_OFF;
    if (status === 429) return 'You’ve started several checkouts in a short time. Wait a few minutes and try again.';
    if (status === 502) return 'Payments aren’t available yet. Please try again later.';
    if (status === 400 && type === 'unknown_pack' && isPass) return 'The Interview Pass is not on sale right now. Press Refresh to see what is.';
    if (status === 400 && type === 'unknown_pack') return 'That pack is no longer on sale. Press Refresh to see the current packs.';
    if (status === 400 && isPass && /promo/.test(type)) return 'Discount codes are for credit packs only. Clear the promo code box to buy the pass.';
    if (status === 400 && type === 'invalid_promo') return 'That discount code isn’t valid. Clear the promo code box to pay the full price.';
    if (status === 400 && type === 'promo_wrong_pack') return 'That discount code is for a different pack.';
    if (status === 400 && type === 'promo_used') return 'That discount code has already been used. Clear the promo code box to pay the full price.';
    return 'Couldn’t start the checkout. Try again in a minute.';
  }

  var api = {
    isCheckoutUrl: isCheckoutUrl,
    codeDigits: codeDigits,
    waitSeconds: waitSeconds,
    validAccount: validAccount,
    promoPart: promoPart,
    promoLine: promoLine,
    redeemMessage: redeemMessage,
    passWords: passWords,
    passPaidMessage: passPaidMessage,
    purchaseId: purchaseId,
    purchaseState: purchaseState,
    authError: authError,
    otpBody: otpBody,
    checkoutError: checkoutError,
    PAYMENTS_OFF: PAYMENTS_OFF
  };
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }

  /* ---------- Page ---------- */

  var doc = root.document;
  var cloud = root.CUEWELL_CLOUD;

  function $(sel) { return doc.querySelector(sel); }
  function $$(sel, scope) { return Array.prototype.slice.call((scope || doc).querySelectorAll(sel)); }

  var el = {
    title: $('#acct-title'),
    label: $('[data-card-label]'),
    message: $('[data-message]'),
    notice: $('[data-notice]'),
    noticeText: $('[data-notice-text]'),
    emailForm: $('[data-step="email"]'),
    emailInput: $('#acct-email'),
    agree: $('[data-agree]'),
    send: $('[data-send]'),
    codeForm: $('[data-step="code"]'),
    codeInput: $('#acct-code'),
    verify: $('[data-verify]'),
    sentTo: $('[data-sent-to]'),
    resend: $('[data-resend]'),
    changeEmail: $('[data-change-email]'),
    signed: $('[data-step="account"]'),
    email: $('[data-email]'),
    credits: $('[data-credits]'),
    promoCredits: $('[data-promo-credits]'),
    freeHint: $('[data-free-hint]'),
    refresh: $('[data-refresh]'),
    signOut: $('[data-sign-out]'),
    emailCaptcha: $('[data-captcha="email"]'),
    emailCaptchaStatus: $('[data-captcha-status="email"]'),
    emailCaptchaRetry: $('[data-captcha-retry="email"]'),
    codeCaptcha: $('[data-captcha="code"]'),
    codeCaptchaStatus: $('[data-captcha-status="code"]'),
    codeCaptchaRetry: $('[data-captcha-retry="code"]'),
    ownPass: $('[data-own-pass]'),
    ownPassLeft: $('[data-own-pass-left]'),
    ownPassDetail: $('[data-own-pass-detail]'),
    passes: $('[data-passes]'),
    packs: $('[data-packs]'),
    buyTitle: $('#acct-buy-title'),
    paymentsOff: $('[data-payments-off]'),
    promoForm: $('[data-promo]'),
    promoInput: $('#acct-promo'),
    promoButton: $('[data-promo-redeem]'),
    promoStatus: $('[data-promo-status]'),
    accountLinks: $$('[data-account-link]')
  };
  if (!cloud || !el.emailForm || !el.codeForm || !el.signed || typeof root.fetch !== 'function') return;

  /* ---------- Storage: every access can throw (private mode, blocked storage) ---------- */

  function readJson(key) {
    try {
      var raw = root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }
  function writeJson(key, value) {
    try { root.localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
  }
  function removeKey(key) {
    try { root.localStorage.removeItem(key); } catch (_) {}
  }

  /* ---------- Network ---------- */

  // Resolves to { status, ok, data }; status 0 means the request never got an answer.
  function request(path, opts) {
    opts = opts || {};
    var headers = { apikey: cloud.anonKey };
    if (opts.token) headers.authorization = 'Bearer ' + opts.token;
    if (opts.body) headers['content-type'] = 'application/json';
    var init = {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
      keepalive: !!opts.keepalive
    };
    if (root.AbortSignal && AbortSignal.timeout) init.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    // Never rejects: a timeout or a dropped connection, also while the body
    // is read, comes back as status 0 so no button or timer is left stuck.
    return root.fetch(cloud.url + path, init).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) {}
        return { status: res.status, ok: res.ok, data: data };
      });
    }).catch(function () {
      return { status: 0, ok: false, data: null };
    });
  }

  /* ---------- Session ---------- */

  var session = null;
  var refreshTimer = null;
  var refreshing = null;

  function cleanSession(s) {
    if (!s || typeof s !== 'object') return null;
    if (typeof s.access_token !== 'string' || typeof s.refresh_token !== 'string') return null;
    if (typeof s.expires_at !== 'number' || s.url !== cloud.url) return null;
    return {
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_at: s.expires_at,
      email: typeof s.email === 'string' ? s.email : '',
      url: s.url
    };
  }

  // Supabase Auth's token response -> our session. expires_at is in seconds there, ms here.
  function sessionFrom(data, email) {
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
      url: cloud.url
    });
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

  // Resolves to 'ok', 'retry' (network or server trouble: keep the session)
  // or 'invalid' (the refresh token is no longer accepted).
  function refreshSession() {
    if (refreshing) return refreshing;
    if (!session) return Promise.resolve('invalid');
    // Another tab may have refreshed already, which retires our refresh token.
    // Sending a retired one makes Supabase revoke the whole session, so always
    // take the stored one, and refresh with it if it is about to expire too.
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
      var next = res.ok ? sessionFrom(res.data, current.email) : null;
      if (next) {
        setSession(next);
        return 'ok';
      }
      if (res.ok || res.status === 0 || res.status === 429 || res.status >= 500) return 'retry';
      // Rejected: another tab may have rotated the token in the meantime.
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

  // Takes a session another tab stored after ours (a refreshed token).
  function syncFromStorage() {
    var stored = cleanSession(readJson(SESSION_KEY));
    if (session && stored && stored.refresh_token !== session.refresh_token) {
      session = stored;
      return true;
    }
    return false;
  }

  // A request as the signed-in user. Refreshes the token when it is about to
  // expire, and once more on a 401; a second 401 signs out.
  function authed(path, opts) {
    opts = opts || {};
    if (!session) return Promise.resolve({ status: 401, ok: false, data: null, signedOut: true });

    function send() {
      return request(path, { method: opts.method, body: opts.body, token: session.access_token });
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

  function signOut(message) {
    var old = session;
    setSession(null);
    removeKey(CHECKOUT_KEY);
    stopPolling();
    baseline = null;
    purchase = null;
    purchaseClosed = false;
    watchPending = false;
    if (old) {
      // Best effort: ends this browser's session on the server too. scope=local
      // keeps the Cuewell app (and other devices) signed in.
      request('/auth/v1/logout?scope=local', { method: 'POST', token: old.access_token, keepalive: true });
    }
    account = null;
    clearAgreement();
    showEmailStep();
    say(message || 'You’re signed out.');
    focus(el.emailInput);
  }

  /* ---------- UI helpers ---------- */

  function say(text, isError) {
    el.message.textContent = text || '';
    el.message.classList.toggle('is-error', !!(text && isError));
  }

  function notice(text, kind) {
    el.notice.hidden = !text;
    el.noticeText.textContent = text || '';
    el.notice.classList.toggle('is-done', kind === 'done');
    el.notice.classList.toggle('is-warn', kind === 'warn');
  }

  // Disables a button and shows `label` while its request runs. Buttons with
  // an icon keep it: only their [data-btn-label] text changes.
  function busy(button, on, label) {
    if (!button) return;
    var text = button.querySelector('[data-btn-label]') || button;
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

  function focus(node) {
    if (node && node.focus) node.focus({ preventScroll: false });
  }

  function show(step) {
    el.emailForm.hidden = step !== 'email';
    el.codeForm.hidden = step !== 'code';
    el.signed.hidden = step !== 'account';
    if (step === 'email') emailCheck.mount();
    if (step === 'code') codeCheck.mount();
    if (step === 'account') {
      emailCheck.unmount();
      codeCheck.unmount();
    }
    el.label.textContent = step === 'account' ? 'Signed in' : step === 'code' ? 'Check your email' : 'Sign in';
    el.accountLinks.forEach(function (a) { a.textContent = step === 'account' ? 'Account' : 'Sign in'; });
  }

  // Whoever signs in next in this tab has not agreed to the terms yet.
  function clearAgreement() {
    if (el.agree) el.agree.checked = false;
  }

  function showEmailStep() {
    stopResendTimer();
    el.codeInput.value = '';
    show('email');
  }

  function rupees(paise, decimals) {
    var d = decimals == null ? (paise % 100 ? 2 : 0) : decimals;
    return '\u20B9' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function packName(id) {
    var words = id.replace(/[_-]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  function span(cls, text) {
    var s = doc.createElement('span');
    s.className = cls;
    s.textContent = text;
    return s;
  }

  /* ---------- Human check (Cloudflare Turnstile) ---------- */

  var siteKey = (root.CUEWELL_TURNSTILE && root.CUEWELL_TURNSTILE.siteKey) || '';
  var CHECK_WAIT = 'Checking that you’re human…';
  var CHECK_FAILED = 'The human check didn’t work. Choose Try again.';
  var CHECK_MISSING = 'The human check couldn’t load. Check your connection, allow challenges.cloudflare.com if a blocker stops it, then reload this page.';

  // One widget in `box`. `status` shows its progress, `retry` restarts it.
  // onChange runs whenever the token comes or goes.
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
      var ts = root.turnstile;
      if (!ts || typeof ts.render !== 'function') {
        check.failed = true;
        render();
        return;
      }
      try {
        check.id = ts.render(box, {
          sitekey: siteKey,
          // Shown only when Cloudflare wants a click.
          appearance: 'interaction-only',
          'response-field': false,
          'refresh-expired': 'auto',
          callback: setToken,
          'expired-callback': function () { setToken(''); },
          'timeout-callback': function () { setToken(''); },
          'error-callback': function () {
            check.failed = true;
            setToken('');
            return true; // handled: the message says what to do
          }
        });
      } catch (_) {
        check.id = null;
        check.failed = true;
      }
      if (check.id === undefined) check.id = null;
      render();
    };
    // A fresh token: Turnstile runs again.
    check.reset = function () {
      check.token = '';
      check.failed = false;
      if (check.id !== null) {
        try { root.turnstile.reset(check.id); } catch (_) {}
      } else {
        check.mount();
      }
      render();
    };
    // The token, once: later sends wait for a new one.
    check.take = function () {
      var token = check.token;
      check.token = '';
      render();
      return token;
    };
    check.unmount = function () {
      if (check.id !== null) {
        try { root.turnstile.remove(check.id); } catch (_) {}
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

  // Send code and Resend code wait for a token (and Resend for its timer).
  function renderSendButtons() {
    if (el.send.getAttribute('aria-busy') !== 'true') el.send.disabled = !emailCheck.ready();
    if (el.resend.getAttribute('aria-busy') !== 'true' && !resendTimer) el.resend.disabled = !codeCheck.ready();
  }

  /* ---------- Step 1 and 2: email, then code ---------- */

  var pendingEmail = '';
  var resendTimer = null;
  var verifying = false;

  function stopResendTimer() {
    clearInterval(resendTimer);
    resendTimer = null;
  }

  function startResendTimer(seconds) {
    stopResendTimer();
    var left = seconds;
    function tick() {
      if (left <= 0) {
        stopResendTimer();
        el.resend.textContent = 'Resend code';
        renderSendButtons();
        return;
      }
      el.resend.disabled = true;
      el.resend.textContent = 'Resend code in ' + left + ' s';
      left -= 1;
    }
    tick();
    resendTimer = setInterval(tick, 1000);
  }

  function sendCode(email, isResend) {
    var button = isResend ? el.resend : el.send;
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
      // A token works once: get a new one for the next try, sent or not.
      if (captchaToken) check.reset();
      renderSendButtons();
      if (res.ok) {
        pendingEmail = email;
        el.sentTo.textContent = email;
        if (!isResend) el.codeInput.value = '';
        show('code');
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
    var code = codeDigits(el.codeInput.value);
    el.codeInput.value = code;
    if (code.length !== 6) {
      say('Enter the 6 digits from the email.', true);
      focus(el.codeInput);
      return;
    }
    if (verifying) return;
    verifying = true;
    busy(el.verify, true, 'Signing in…');
    say('');
    request('/auth/v1/verify', { method: 'POST', body: { email: pendingEmail, token: code, type: 'email' } }).then(function (res) {
      verifying = false;
      busy(el.verify, false);
      var next = res.ok ? sessionFrom(res.data, pendingEmail) : null;
      if (!next) {
        say(res.ok ? 'Something went wrong. Try again in a minute.' : authError(res.status, res.data, 'verify'), true);
        el.codeInput.select();
        focus(el.codeInput);
        return;
      }
      stopResendTimer();
      setSession(next);
      showAccount({ fresh: true });
    });
  }

  el.emailForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var email = el.emailInput.value.trim();
    if (!EMAIL.test(email) || email.length > 254) {
      say('Enter your email address, like name@example.com.', true);
      focus(el.emailInput);
      return;
    }
    el.emailInput.value = email;
    if (el.agree && !el.agree.checked) {
      say('To sign in, tick the box to agree to the Terms of use and the Privacy policy.', true);
      focus(el.agree);
      return;
    }
    sendCode(email, false);
  });

  el.codeForm.addEventListener('submit', function (e) {
    e.preventDefault();
    verifyCode();
  });

  // Digits only. A full code, typed or pasted, signs in right away.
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

  el.resend.addEventListener('click', function () {
    if (pendingEmail) sendCode(pendingEmail, true);
  });

  el.changeEmail.addEventListener('click', function () {
    showEmailStep();
    say('');
    el.emailInput.value = pendingEmail;
    focus(el.emailInput);
  });

  /* ---------- Step 3: signed in ---------- */

  var account = null;
  var promoTimer = null;

  // "Includes 100 promo credits that expire on 28 Dec 2026" under Credits left, while there are some.
  // As they expire, the account is read again: the credits left are fewer then.
  function showPromo(data) {
    clearTimeout(promoTimer);
    var promo = activePromo(data, Date.now());
    if (promo) {
      promoTimer = setTimeout(function () {
        if (session && !el.signed.hidden) loadAccount();
      }, Math.min(promo.time - Date.now() + 1000, 0x7fffffff));
    }
    if (!el.promoCredits) return;
    var text = data ? promoLine(data, Date.now()) : '';
    el.promoCredits.textContent = text;
    el.promoCredits.hidden = !text;
  }

  // Why a new account has 0 credits: the free ones are added by the app, not here.
  function showFreeHint(data) {
    if (el.freeHint) el.freeHint.hidden = !data || data.credits > 0 || !!data.pass;
  }

  // The user's own Interview Pass, waiting or running, above the credits' buttons.
  function showOwnPass(data) {
    if (!el.ownPass) return;
    var words = data && data.pass ? passWords(data.pass, Date.now()) : null;
    el.ownPass.hidden = !words;
    el.ownPassLeft.textContent = words ? words.left : '';
    el.ownPassDetail.textContent = words ? words.detail : '';
  }

  // The Interview Passes on sale, above the packs. Nothing at all while there are none.
  function renderPasses(data, canBuy) {
    if (!el.passes) return;
    while (el.passes.firstChild) el.passes.removeChild(el.passes.firstChild);
    data.passes.forEach(function (pass) {
      var li = doc.createElement('li');
      li.className = 'acct-pass';
      li.appendChild(span('pack-name', 'Interview Pass'));
      li.appendChild(span('pack-price', rupees(pass.amount_paise)));
      li.appendChild(span('pack-credits', counted(pass.questions, 'question', 'questions') + ' in ' + counted(pass.hours, 'hour', 'hours')));
      var points = doc.createElement('ul');
      points.className = 'plan-points';
      [
        'The ' + counted(pass.hours, 'hour starts', 'hours start') + ' by themselves with your first question.',
        'Ask it within ' + counted(pass.start_within_days, 'day', 'days') + ' of buying: a pass not started by then is lost.',
        'Every answer is one question: typed, spoken or screenshot.',
        'Your credits stay untouched while the pass runs.'
      ].forEach(function (text) {
        var point = doc.createElement('li');
        point.textContent = text;
        points.appendChild(point);
      });
      li.appendChild(points);
      if (data.pass) {
        var turn = doc.createElement('p');
        turn.className = 'acct-pass-turn';
        turn.textContent = 'You already have a pass. Another one waits its turn: it starts with your first question once the current one is over. You have ' +
          counted(pass.start_within_days, 'day', 'days') + ' from buying to start it, and always at least 7 days after the current one ends.';
        li.appendChild(turn);
      }
      if (canBuy) {
        var button = doc.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--primary acct-pass-buy';
        button.textContent = (data.pass ? 'Buy another for ' : 'Buy for ') + rupees(pass.amount_paise);
        button.setAttribute('aria-label', (data.pass ? 'Buy another' : 'Buy the') + ' Interview Pass for ' + rupees(pass.amount_paise));
        button.disabled = checkoutInFlight;
        button.addEventListener('click', function () { buy(pass, button, true); });
        li.appendChild(button);
      }
      el.passes.appendChild(li);
    });
    el.passes.hidden = !data.passes.length;
  }

  function renderAccount(data) {
    account = data;
    el.email.textContent = data.email || (session && session.email) || '';
    el.credits.textContent = data.credits.toLocaleString('en-IN');
    showPromo(data);
    showFreeHint(data);
    showOwnPass(data);
    var canBuy = data.payments_enabled;
    if (el.buyTitle) {
      el.buyTitle.textContent = data.passes.length
        ? (canBuy ? 'Buy a pass or credits' : 'Pass and credit packs')
        : (canBuy ? 'Buy credits' : 'Credit packs');
    }
    if (el.paymentsOff) el.paymentsOff.hidden = canBuy || !(data.packs.length || data.passes.length);
    renderPasses(data, canBuy);
    while (el.packs.firstChild) el.packs.removeChild(el.packs.firstChild);
    data.packs.forEach(function (pack) {
      var li = doc.createElement('li');
      // While buying is off a pack is a plain card: its price, no Buy action.
      var card = doc.createElement(canBuy ? 'button' : 'div');
      card.className = canBuy ? 'acct-pack' : 'acct-pack acct-pack--soon';
      card.appendChild(span('pack-name', packName(pack.id)));
      card.appendChild(span('pack-price', rupees(pack.amount_paise)));
      card.appendChild(span('pack-credits', pack.credits.toLocaleString('en-IN') + ' credits'));
      card.appendChild(span('pack-per', rupees(Math.round(pack.amount_paise / pack.credits), 2) + ' a question'));
      if (canBuy) {
        card.type = 'button';
        card.setAttribute('aria-label', 'Buy ' + pack.credits + ' credits for ' + rupees(pack.amount_paise));
        card.disabled = checkoutInFlight;
        card.addEventListener('click', function () { buy(pack, card); });
      }
      li.appendChild(card);
      el.packs.appendChild(li);
    });
    if (!data.packs.length) {
      var none = doc.createElement('li');
      none.className = 'acct-none';
      none.textContent = 'No packs are on sale right now.';
      el.packs.appendChild(none);
    }
  }

  // Loads the account. Resolves to the account, or null (the message says why).
  function loadAccount() {
    var path = '/functions/v1/account';
    // While a purchase is watched (or about to be), ask for its status too.
    var id = purchase || (watchPending ? savedCheckout().purchaseId : null);
    if (id) path += '?purchase=' + encodeURIComponent(id);
    return authed(path).then(function (res) {
      if (res.signedOut) return null;
      var data = res.ok ? validAccount(res.data) : null;
      if (data) {
        // Left out when they could not be read: a paid pass does not vanish from the page.
        if (account && account.email === data.email && res.data.passes === undefined && res.data.pass === undefined) {
          data.passes = account.passes;
          data.pass = account.pass;
        }
        renderAccount(data);
        var state = res.ok ? purchaseState(res.data) : undefined;
        if (watchPending) {
          watchPending = false;
          startPaymentWatch(data, state);
        } else {
          checkPayment(data, state);
        }
        return data;
      }
      say(res.status === 0
        ? 'Can’t reach Cuewell right now. Check your connection and press Refresh.'
        : 'Couldn’t load your account. Press Refresh to try again.', true);
      return null;
    });
  }

  function showAccount(opts) {
    show('account');
    el.email.textContent = session.email;
    if (!account) {
      el.credits.textContent = '–';
      showPromo(null);
      showFreeHint(null);
      showOwnPass(null);
    }
    busy(el.refresh, true, 'Loading…');
    return loadAccount().then(function (data) {
      busy(el.refresh, false);
      if (data && opts && opts.fresh) {
        say('You’re signed in.');
        focus(el.title);
      }
      return data;
    });
  }

  el.refresh.addEventListener('click', function () {
    say('');
    busy(el.refresh, true, 'Refreshing…');
    loadAccount().then(function (data) {
      busy(el.refresh, false);
      if (data) say('Updated.');
    });
  });

  el.signOut.addEventListener('click', function () { signOut(); });

  // Promo codes: POST account {action:'redeem', code}. The server checks the code and its
  // limits; refusals come back as a plain message, shown as text.
  var PROMO_CODE = /^[A-Za-z0-9_-]{3,32}$/;
  var promoInFlight = false;
  function promoSay(text, isError) {
    if (!el.promoStatus) return;
    el.promoStatus.textContent = text;
    el.promoStatus.classList.toggle('is-error', !!isError);
  }
  if (el.promoForm) {
    el.promoForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (promoInFlight) return;
      var code = String(el.promoInput.value || '').trim();
      if (!PROMO_CODE.test(code)) {
        promoSay('Enter a code with 3 to 32 letters, numbers, - or _.', true);
        return;
      }
      promoInFlight = true;
      busy(el.promoButton, true, 'Redeeming…');
      authed('/functions/v1/account', { method: 'POST', body: { action: 'redeem', code: code } }).then(function (res) {
        promoInFlight = false;
        busy(el.promoButton, false);
        if (res.signedOut) return;
        var data = res.data || {};
        if (res.ok && typeof data.credits === 'number') {
          el.promoInput.value = '';
          // Says when the added credits expire, if they do; compared with the account shown before.
          promoSay(redeemMessage(data, account, Date.now()), false);
          if (account) renderAccount(Object.assign({}, account, { credits: data.credits }, promoPart(data)));
          return;
        }
        var msg = data.error && typeof data.error.message === 'string' && data.error.message.length <= 200
          ? data.error.message : 'That did not work. Try again.';
        promoSay(msg, true);
      });
    });
  }

  function setPacksDisabled(on) {
    $$('button.acct-pack', el.packs).forEach(function (b) { b.disabled = on; });
    if (el.passes) $$('button', el.passes).forEach(function (b) { b.disabled = on; });
  }

  var checkoutInFlight = false;

  // Starts the checkout of a credit pack, or of an Interview Pass when `isPass`.
  function buy(pack, button, isPass) {
    if (!session || checkoutInFlight) return;
    checkoutInFlight = true;
    setPacksDisabled(true);
    button.setAttribute('aria-busy', 'true');
    say('Opening the payment page…');
    if (account) writeJson(CHECKOUT_KEY, { credits: account.credits, pass: isPass ? true : undefined, at: Date.now(), url: cloud.url });
    var body = { pack_id: pack.id };
    // A code left in the promo box is sent as a discount code. If it is not one, the checkout
    // fails with a message rather than quietly charging the full price.
    var code = el.promoInput ? String(el.promoInput.value || '').trim() : '';
    if (code) body.promo_code = code;
    authed('/functions/v1/checkout', { method: 'POST', body: body }).then(function (res) {
      var url = res.ok && res.data && res.data.url;
      // With its purchase id, the watch on return confirms this purchase only, not any
      // rise in the balance (a promo, a refund). Without one it watches the balance.
      var id = res.ok && res.data ? purchaseId(res.data.purchase_id) : null;
      if (id) {
        var saved = readJson(CHECKOUT_KEY) || { at: Date.now(), url: cloud.url };
        saved.purchase_id = id;
        writeJson(CHECKOUT_KEY, saved);
      }
      if (url && isCheckoutUrl(url)) {
        root.location.assign(url);
        // This checkout replaces any watch still running (a closed purchase is watched
        // quietly for a while), so the Back button starts a watch for this one.
        endWatch();
        return;
      }
      checkoutInFlight = false;
      button.removeAttribute('aria-busy');
      setPacksDisabled(false);
      if (res.signedOut) return;
      removeKey(CHECKOUT_KEY);
      var off = res.status === 503 && res.data && res.data.error && res.data.error.type === 'payments_disabled';
      if (off && account) {
        // Buying was switched off since the page loaded: show the packs without Buy.
        account.payments_enabled = false;
        renderAccount(account);
        // The note above the packs now says why; move focus there so it is read out.
        say('');
        focus(el.paymentsOff);
        return;
      }
      say(res.ok ? 'Couldn’t start the checkout. Try again in a minute.' : checkoutError(res.status, res.data, isPass), true);
    });
  }

  /* ---------- Back from the payment page ---------- */

  // The UPI checkout sends the buyer back with no parameters. A checkout started here in the last
  // 10 minutes (its page lasts 5) is watched once signed in: "Payment received" once it is paid
  // (within a minute), or a calm note explaining that confirmation can take a few minutes.
  // With a purchase id from checkout and a server that reports it, the purchase itself is
  // watched; otherwise (an older server) a rise in the balance counts as the payment.
  function recentCheckout() {
    var saved = readJson(CHECKOUT_KEY);
    return !!(saved && typeof saved.at === 'number' && Date.now() - saved.at < 10 * 60 * 1000);
  }
  var watchPending = recentCheckout();
  var baseline = null; // credits before the payment (balance watch)
  var purchase = null; // the purchase id being watched (purchase watch)
  // The watched purchase was reported closed. An expired or cancelled payment page can still
  // turn paid when a late payment arrives, so the watch goes on quietly until it times out.
  var purchaseClosed = false;
  var pollTimer = null;
  var pollUntil = 0;

  // The checkout saved here for this Cuewell server in the last day: { credits, purchaseId },
  // each null when missing or malformed, and whether it was for an Interview Pass.
  function savedCheckout() {
    var saved = readJson(CHECKOUT_KEY);
    var recent = !!saved && saved.url === cloud.url && typeof saved.at === 'number' &&
      Date.now() - saved.at < 24 * 60 * 60 * 1000;
    return {
      credits: recent && isCount(saved.credits, true) ? saved.credits : null,
      purchaseId: recent ? purchaseId(saved.purchase_id) : null,
      isPass: recent && saved.pass === true
    };
  }

  function watching() {
    return baseline !== null || purchase !== null;
  }

  function endWatch() {
    stopPolling();
    baseline = null;
    purchase = null;
    purchaseClosed = false;
  }

  function cleanUrl() {
    try { root.history.replaceState(root.history.state, '', root.location.pathname + root.location.hash); } catch (_) {}
  }

  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  // `confirmed` is true only for a paid purchase. A rise in the balance alone (the legacy
  // watch) can be a promo code, free credits or an adjustment, so it claims no payment.
  function paymentArrived(added, data, confirmed) {
    endWatch();
    removeKey(CHECKOUT_KEY);
    notice((confirmed ? 'Payment received. ' : '') + added.toLocaleString('en-IN') + ' credits added; you now have ' +
      data.credits.toLocaleString('en-IN') + '.', 'done');
    cleanUrl();
  }

  function passArrived(data) {
    endWatch();
    removeKey(CHECKOUT_KEY);
    notice(passPaidMessage(data.pass), 'done');
    cleanUrl();
  }

  // The purchase watch: ends it and returns true once the purchase is paid. Closed shows its
  // note once and keeps watching (a late payment can still turn it paid). The saved checkout
  // stays until the watch ends, so a reload meanwhile goes on watching the same purchase.
  // Pending, unknown (null) or another purchase keeps watching.
  function checkPurchase(data, state) {
    if (!state || state.id !== purchase) return false;
    if (state.status === 'paid') {
      if (state.pass) passArrived(data);
      else paymentArrived(state.credits, data, true);
      return true;
    }
    if (state.status === 'closed' && !purchaseClosed) {
      purchaseClosed = true;
      notice('The payment page closed without a payment, so no ' + (state.pass ? 'pass was' : 'credits were') + ' added.');
      cleanUrl();
    }
    return false;
  }

  // Called with every fresh account load while a payment is pending. `state` is
  // purchaseState() of the response.
  function checkPayment(data, state) {
    if (purchase !== null) {
      checkPurchase(data, state);
      return;
    }
    if (baseline === null) return;
    if (data.credits > baseline) paymentArrived(data.credits - baseline, data, false);
  }

  function poll() {
    if (!session || !watching()) return;
    if (Date.now() >= pollUntil) {
      var closed = purchaseClosed;
      var isPass = savedCheckout().isPass;
      endWatch();
      // A closed purchase keeps its note: the page said no payment was made. Its watch is
      // over, so a reload no longer watches it.
      if (closed) {
        removeKey(CHECKOUT_KEY);
        return;
      }
      notice('If you paid, we’re still confirming it. ' + (isPass ? 'Your pass usually arrives' : 'Credits usually arrive') +
        ' within a few minutes — this page updates when you reload it. If ' + (isPass ? 'it hasn’t' : 'they haven’t') + ' arrived in 30 minutes, email ankitdx245@gmail.com with your UPI reference (UTR) from your payment app.');
      return;
    }
    pollTimer = setTimeout(function () {
      loadAccount().then(function () { if (watching()) poll(); });
    }, POLL_EVERY_MS);
  }

  // `first` is the account just loaded and `state` its purchaseState().
  function startPaymentWatch(first, state) {
    var saved = savedCheckout();
    if (saved.purchaseId && state !== undefined) {
      purchase = saved.purchaseId;
      baseline = null;
      if (checkPurchase(first, state)) return;
    } else {
      purchase = null;
      baseline = saved.credits !== null ? saved.credits : first ? first.credits : null;
      if (baseline === null) return;
      if (first && first.credits > baseline) {
        paymentArrived(first.credits - baseline, first, false);
        return;
      }
    }
    pollUntil = Date.now() + POLL_FOR_MS;
    poll();
  }

  /* ---------- Start ---------- */

  function onStorage(e) {
    if (e.key !== SESSION_KEY) return;
    var next = cleanSession(readJson(SESSION_KEY));
    if (!next && session) {
      // Signed out in another tab.
      session = null;
      clearTimeout(refreshTimer);
      endWatch();
      watchPending = false;
      account = null;
      clearAgreement();
      showEmailStep();
      say('You signed out in another tab.');
    } else if (next && (!session || next.refresh_token !== session.refresh_token)) {
      var wasSignedOut = !session;
      session = next;
      scheduleRefresh();
      if (wasSignedOut) showAccount();
    }
  }

  // Back from the payment page through the back button (bfcache), or a tab that slept:
  // take any newer session, re-enable Buy and reload the account. A page restored from the
  // back-forward cache never ran the load-time check for the checkout started just before,
  // so a recent one is watched now, as a fresh load would.
  function onPageShow(e) {
    if (!e.persisted) return;
    checkoutInFlight = false;
    say('');
    if (!watching() && recentCheckout()) watchPending = true;
    resume();
  }
  function onVisible() {
    if (doc.visibilityState === 'visible') resume();
  }
  function resume() {
    var stored = cleanSession(readJson(SESSION_KEY));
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
    if (!el.signed.hidden) loadAccount();
  }

  function init() {
    if (root.top !== root.self) {
      // Never run inside someone else's frame (no clicking Buy through an overlay).
      say('Open this page directly: cuewell.online/account/', true);
      return;
    }
    root.addEventListener('storage', onStorage);
    root.addEventListener('pageshow', onPageShow);
    doc.addEventListener('visibilitychange', onVisible);

    session = cleanSession(readJson(SESSION_KEY));
    if (!session) {
      removeKey(SESSION_KEY);
      show('email');
      return;
    }
    scheduleRefresh();
    showAccount();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(this);
