/*
 * Cuewell Cloud admin dashboard.
 *
 * Talks only to the Supabase project in ../cloud-config.js via ../cloud-auth.js:
 *   GET  /functions/v1/admin?view=overview|settings|site|user|domains|packs|audit
 *   POST /functions/v1/admin  { action, ... }, including
 *        list_payment_events { limit } -> { events: [...] } (unresolved, newest first) and
 *        resolve_payment_event { id, note } -> { id, resolved_at, note } and
 *        update_pass { id, questions, hours, amount_paise, active } -> { passes: [...] } and
 *        update_site { site: { offer_on, offer_text, ... } } -> { site } (the public home page)
 * view=packs also sends `passes` (the Interview Pass) on a server that has them.
 *
 * When admin_require_mfa is on, an admin request from a session below aal2
 * gets 403 mfa_required. The page then asks for a code from an authenticator
 * app through Supabase Auth's TOTP API (the same calls supabase-js makes):
 *   GET  /auth/v1/user                         -> { factors: [{ id, factor_type, status }] }
 *   POST /auth/v1/factors                      { factor_type: 'totp', friendly_name }
 *        -> { id, totp: { qr_code (SVG), secret, uri } }
 *   POST /auth/v1/factors/{id}/challenge       -> { id }
 *   POST /auth/v1/factors/{id}/verify          { challenge_id, code } -> a session at aal2
 * and retries the request that failed.
 *
 * Every remote string is rendered with textContent only. No innerHTML anywhere.
 */
(function (root) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var REFRESH_MS = 60 * 1000;
  var NOT_ADMIN_MSG = "This account isn't an admin.";
  var MFA_NOT_ACCEPTED_MSG = 'Your second factor isn’t accepted for admin access. Ask another admin for help.';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

  var SETTINGS_SCHEMA = [
    { key: 'free_credits', label: 'Free sign-up credits', type: 'int', min: 0, max: 1000, step: 1, unit: 'credits', help: 'Credits granted to new accounts when claiming free credits.' },
    { key: 'free_grants_per_hour', label: 'Free grants per hour', type: 'int', min: 0, max: 100000, step: 1, unit: 'grants / hr', help: 'Global cap on free credit grants per hour.' },
    { key: 'free_grants_per_ip_per_day', label: 'Free grants per IP per day', type: 'int', min: 0, max: 1000, step: 1, unit: 'grants / IP / day', help: 'Maximum free credit claims allowed per IP address each day.' },
    { key: 'rate_per_minute', label: 'Rate limit per minute', type: 'int', min: 1, max: 10000, step: 1, unit: 'req / min', help: 'Maximum AI proxy requests per user per minute.' },
    { key: 'rate_per_day', label: 'Rate limit per day', type: 'int', min: 1, max: 1000000, step: 1, unit: 'req / day', help: 'Maximum AI proxy requests per user per day.' },
    { key: 'max_tokens', label: 'Max output tokens', type: 'int', min: 256, max: 32000, step: 1, unit: 'tokens', help: 'Upper bound on max_tokens sent to the AI model.' },
    { key: 'cost_base', label: 'Base question cost', type: 'int', min: 0, max: 100, step: 1, unit: 'credits', help: 'Base credits charged for each AI request.' },
    { key: 'cost_image', label: 'Screenshot extra cost', type: 'int', min: 0, max: 100, step: 1, unit: 'credits', help: 'Additional credits charged when a request includes images.' },
    { key: 'cost_long', label: 'Long input extra cost', type: 'int', min: 0, max: 100, step: 1, unit: 'credits', help: 'Additional credits charged when input text exceeds the long-input threshold.' },
    { key: 'long_input_chars', label: 'Long input threshold', type: 'int', min: 1000, max: 1000000, step: 1, unit: 'chars', help: 'Character count above which the long-input credit surcharge applies.' },
    { key: 'daily_spend_cap_usd', label: 'Daily spend cap (0 = no cap)', type: 'number', min: 0, max: 100000, step: 'any', unit: 'USD / day', help: 'Pauses AI proxy with 503 when daily estimated spend reaches this cap; 0 = no cap.' },
    { key: 'user_daily_spend_cap_usd', label: 'Daily spend cap per user (0 = no cap)', type: 'number', min: 0, max: 100000, step: 'any', unit: 'USD / user / day', help: 'Refuses one user\'s AI requests with 429 until tomorrow (UTC) once their own estimated spend today reaches this, so one account cannot use up the daily cap; 0 = no cap.' },
    { key: 'price_input_per_mtok_usd', label: 'Input token price', type: 'number', min: 0, max: 1000, step: 'any', unit: 'USD / 1M tokens', help: 'Estimated cost per million input tokens used for spend tracking.' },
    { key: 'price_output_per_mtok_usd', label: 'Output token price', type: 'number', min: 0, max: 1000, step: 'any', unit: 'USD / 1M tokens', help: 'Estimated cost per million output tokens used for spend tracking.' },
    { key: 'long_context_threshold_tokens', label: 'Long prompt threshold', type: 'int', min: 1000, max: 10000000, step: 1, unit: 'tokens', help: 'Prompts with more input tokens than this are tracked at the long prompt prices below.' },
    { key: 'price_input_long_per_mtok_usd', label: 'Input token price, long prompts', type: 'number', min: 0, max: 1000, step: 'any', unit: 'USD / 1M tokens', help: 'Estimated cost per million input tokens for prompts over the long prompt threshold.' },
    { key: 'price_output_long_per_mtok_usd', label: 'Output token price, long prompts', type: 'number', min: 0, max: 1000, step: 'any', unit: 'USD / 1M tokens', help: 'Estimated cost per million output tokens for prompts over the long prompt threshold.' },
    { key: 'admin_require_mfa', label: 'Require a second factor for admins', type: 'bool', unit: 'on / off', help: 'Admin requests need a code from an authenticator app.', note: 'Set up your authenticator app before turning this on.' },
    { key: 'proxy_enabled', label: 'AI proxy enabled', type: 'bool', unit: 'on / off', help: 'Master kill switch for the AI proxy endpoint.' }
  ];

  /* ---------- Pure helpers (unit-tested) ---------- */

  var numFmtIn = new Intl.NumberFormat('en-IN');

  // An offer that is on and not over: what the home page shows.
  function offerRunning(site, now) {
    return !!site && site.offer_on === true && Date.parse(site.offer_ends_at || '') > now;
  }

  // An ISO time as a datetime-local value in this browser's time zone, or ''.
  function localDateTime(iso) {
    var d = new Date(iso || NaN);
    if (isNaN(d)) return '';
    return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  // What to send for the home page form: { patch } with only the changes, or { error }.
  function sitePatch(saved, form, now) {
    var next = {
      offer_on: form.offer_on === true,
      offer_text: String(form.offer_text || '').trim(),
      offer_code: String(form.offer_code || '').trim().toUpperCase(),
      rounds_on: form.rounds_on === true,
      compare_on: form.compare_on === true,
      creators_on: form.creators_on === true
    };
    if (!/^[A-Z0-9_-]{0,32}$/.test(next.offer_code)) return { error: 'The code can have only letters, numbers, - and _.' };
    // The field has no seconds: an untouched time keeps the saved one.
    var ends = String(form.offer_ends_at || '');
    if (ends !== localDateTime(saved.offer_ends_at)) next.offer_ends_at = ends ? new Date(ends).toISOString() : null;
    if (next.offer_on) {
      if (!next.offer_text) return { error: 'Write the text of the offer first.' };
      var at = 'offer_ends_at' in next ? next.offer_ends_at : saved.offer_ends_at;
      if (!(Date.parse(at || '') > now)) return { error: 'Choose an end time in the future first.' };
    }
    var patch = {};
    Object.keys(next).forEach(function (key) { if (next[key] !== saved[key]) patch[key] = next[key]; });
    return { patch: patch };
  }

  function formatNumber(n) {
    return typeof n === 'number' && Number.isFinite(n) ? numFmtIn.format(n) : '–';
  }

  function formatInr(paise, decimals) {
    if (typeof paise !== 'number' || !Number.isFinite(paise)) return '–';
    var d = decimals == null ? (paise % 100 ? 2 : 0) : decimals;
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: d,
      maximumFractionDigits: d
    }).format(paise / 100);
  }

  function formatUsd(amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return '–';
    var d = amount > 0 && amount < 0.01 ? 4 : 2;
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: d,
      maximumFractionDigits: d
    }).format(amount);
  }

  function formatDate(iso) {
    if (!iso || typeof iso !== 'string') return '–';
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }

  // One bought pass of view=user in one line.
  function userPassLine(p) {
    var text = (p.pass_id || '–') + ', bought ' + formatDate(p.bought_at) + ': ' + (p.status || '–') + ', ' +
      formatNumber(p.questions_left) + ' of ' + formatNumber(p.questions_total) + ' questions left';
    if (p.status === 'waiting') return text + ', start by ' + formatDate(p.start_by);
    if (p.status === 'active') return text + ', ends ' + formatDate(p.ends_at);
    if (p.status !== 'over') return text;
    if (!p.started_at) return text + ', never started, start by ' + formatDate(p.start_by);
    return text + ', started ' + formatDate(p.started_at);
  }

  function normalizeDomain(input) {
    return String(input || '').trim().toLowerCase();
  }

  function isValidDomain(input) {
    var d = normalizeDomain(input);
    if (!d || d.length > 253) return false;
    var labels = d.split('.');
    if (labels.length < 2) return false;
    for (var i = 0; i < labels.length; i++) {
      if (!HOST_LABEL_RE.test(labels[i])) return false;
    }
    var tld = labels[labels.length - 1];
    if (tld.length < 2 || /^\d+$/.test(tld)) return false;
    return true;
  }

  function rupeesToPaise(input) {
    var raw = typeof input === 'string' ? input.trim() : String(input == null ? '' : input);
    if (!raw) return null;
    var num = Number(raw);
    if (!Number.isFinite(num)) return null;
    var paise = Math.round(num * 100);
    if (Math.abs(num * 100 - paise) > 1e-4) return null;
    if (paise < 100 || paise > 10000000) return null;
    return paise;
  }

  function parseSettingInput(spec, raw) {
    if (spec.type === 'bool') {
      return { ok: true, value: !!raw };
    }
    var trimmed = String(raw == null ? '' : raw).trim();
    if (!trimmed) return { ok: false, error: 'Value is required.' };
    var num = Number(trimmed);
    if (!Number.isFinite(num)) return { ok: false, error: 'Enter a valid number.' };
    if (spec.type === 'int' && !Number.isInteger(num)) {
      return { ok: false, error: 'Must be a whole number.' };
    }
    if (num < spec.min || num > spec.max) {
      return { ok: false, error: 'Must be between ' + formatNumber(spec.min) + ' and ' + formatNumber(spec.max) + '.' };
    }
    return { ok: true, value: num };
  }

  function changedSettings(original, candidate) {
    var diff = {};
    if (!original || !candidate) return diff;
    Object.keys(candidate).forEach(function (key) {
      if (original[key] !== candidate[key]) diff[key] = candidate[key];
    });
    return diff;
  }

  function extractFieldErrors(errBody, candidateKeys) {
    var out = {};
    if (!errBody || typeof errBody !== 'object') return out;
    var err = errBody.error && typeof errBody.error === 'object' ? errBody.error : errBody;
    var maps = [err.fields, err.details];
    maps.forEach(function (map) {
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        Object.keys(map).forEach(function (k) {
          if (typeof map[k] === 'string' && map[k]) out[k] = map[k];
        });
      }
    });
    var msg = typeof err.message === 'string' ? err.message : '';
    if (typeof err.field === 'string' && err.field && msg) {
      out[err.field] = msg;
    }
    if (!Object.keys(out).length && msg && Array.isArray(candidateKeys)) {
      candidateKeys.forEach(function (k) {
        if (new RegExp('\\b' + k + '\\b').test(msg)) out[k] = msg;
      });
    }
    return out;
  }

  function validateCreditAdjustment(deltaRaw, noteRaw) {
    var trimmedDelta = String(deltaRaw == null ? '' : deltaRaw).trim();
    if (!trimmedDelta) return { ok: false, error: 'Enter a credit delta.' };
    var delta = Number(trimmedDelta);
    if (!Number.isInteger(delta) || delta === 0 || delta < -100000 || delta > 100000) {
      return { ok: false, error: 'Delta must be a non-zero whole number between -100,000 and 100,000.' };
    }
    var note = String(noteRaw || '').trim();
    if (note.length < 1 || note.length > 200) {
      return { ok: false, error: 'Note must be between 1 and 200 characters.' };
    }
    return { ok: true, delta: delta, note: note };
  }

  // Whether an admin API error body is the 403 that asks for a second factor.
  function isMfaRequired(body) {
    if (!body || typeof body !== 'object') return false;
    var err = body.error && typeof body.error === 'object' ? body.error : {};
    return [err.type, err.code, body.error_code, body.code, body.error].indexOf('mfa_required') !== -1;
  }

  // The `aal` claim of an access token ('aal1', 'aal2'), or null. Decodes the
  // page's own stored token for display logic only; the signature is not checked.
  function tokenAal(token) {
    if (typeof token !== 'string' || typeof atob !== 'function') return null;
    var part = token.split('.')[1];
    if (!part || part.length > 16384) return null;
    try {
      var b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      var claims = JSON.parse(atob(b64 + '===='.slice(b64.length % 4 || 4)));
      return claims && typeof claims.aal === 'string' ? claims.aal : null;
    } catch (_) {
      return null;
    }
  }

  // The src for the enrollment QR code: an SVG data URL, or null. Supabase Auth
  // sends the QR code as SVG markup (supabase-js turns it into a data URL), so
  // markup is wrapped here; a data URL is taken only when it is an SVG image.
  function qrImageSrc(value) {
    if (typeof value !== 'string' || !value || value.length > 100000) return null;
    var src = /^\s*(<\?xml|<svg)/i.test(value)
      ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(value.trim())
      : value;
    return src.indexOf('data:image/svg+xml') === 0 ? src : null;
  }

  // "1 payment needs a look", "3 payments need a look"
  function paymentEventsLabel(count) {
    return formatNumber(count) + (count === 1 ? ' payment needs a look' : ' payments need a look');
  }

  function validateResolveNote(noteRaw) {
    var note = String(noteRaw || '').trim();
    if (note.length < 1 || note.length > 500) {
      return { ok: false, error: 'Note must be between 1 and 500 characters.' };
    }
    return { ok: true, note: note };
  }

  // A v4 UUID for the adjustment's idempotency key. randomUUID is missing outside secure
  // contexts and in older browsers, so build one from getRandomValues there. Returns ''
  // when the browser has neither, so the caller can refuse instead of sending a weak key.
  function newRequestId(cryptoObj) {
    var c = cryptoObj === undefined ? root.crypto : cryptoObj;
    if (!c) return '';
    if (typeof c.randomUUID === 'function') return c.randomUUID();
    if (typeof c.getRandomValues !== 'function') return '';
    var b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var hex = '';
    for (var i = 0; i < 16; i++) hex += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' +
      hex.slice(16, 20) + '-' + hex.slice(20);
  }

  var api = {
    newRequestId: newRequestId,
    SETTINGS_SCHEMA: SETTINGS_SCHEMA,
    NOT_ADMIN_MSG: NOT_ADMIN_MSG,
    formatNumber: formatNumber,
    formatInr: formatInr,
    formatUsd: formatUsd,
    formatDate: formatDate,
    userPassLine: userPassLine,
    normalizeDomain: normalizeDomain,
    isValidDomain: isValidDomain,
    rupeesToPaise: rupeesToPaise,
    parseSettingInput: parseSettingInput,
    changedSettings: changedSettings,
    offerRunning: offerRunning,
    localDateTime: localDateTime,
    sitePatch: sitePatch,
    extractFieldErrors: extractFieldErrors,
    validateCreditAdjustment: validateCreditAdjustment,
    isMfaRequired: isMfaRequired,
    tokenAal: tokenAal,
    qrImageSrc: qrImageSrc,
    paymentEventsLabel: paymentEventsLabel,
    validateResolveNote: validateResolveNote
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }

  /* ---------- Browser runtime ---------- */

  var doc = root.document;
  var cloud = root.CUEWELL_CLOUD;
  var authLib = root.CUEWELL_AUTH;

  function $(sel, scope) { return (scope || doc).querySelector(sel); }
  function $$(sel, scope) { return Array.prototype.slice.call((scope || doc).querySelectorAll(sel)); }

  var el = {
    authView: $('[data-view="auth"]'),
    forbiddenView: $('[data-view="forbidden"]'),
    forbiddenMsg: $('[data-forbidden-message]'),
    forbiddenSignOut: $('[data-forbidden-sign-out]'),
    mfaView: $('[data-view="mfa"]'),
    mfaTitle: $('[data-mfa-title]'),
    mfaSetup: $('[data-mfa-setup]'),
    mfaQr: $('[data-mfa-qr]'),
    mfaSecret: $('[data-mfa-secret]'),
    mfaForm: $('[data-mfa-form]'),
    mfaCode: $('[data-mfa-code]'),
    mfaVerify: $('[data-mfa-verify]'),
    mfaMsg: $('[data-mfa-msg]'),
    mfaRetry: $('[data-mfa-retry]'),
    mfaSignOut: $('[data-mfa-sign-out]'),
    dashboardView: $('[data-view="dashboard"]'),
    adminTitle: $('#admin-title'),
    adminSession: $('.admin-session'),
    adminEmail: $('[data-admin-email]'),
    adminSignOut: $('[data-admin-sign-out]'),
    adminStatus: $('[data-admin-status]'),

    cardLabel: $('[data-card-label]'),
    emailForm: $('[data-step="email"]'),
    emailInput: $('#admin-email'),
    sendBtn: $('[data-send]'),
    codeForm: $('[data-step="code"]'),
    codeInput: $('#admin-code'),
    verifyBtn: $('[data-verify]'),
    sentTo: $('[data-sent-to]'),
    resendBtn: $('[data-resend]'),
    changeEmailBtn: $('[data-change-email]'),
    emailCaptcha: $('[data-captcha="email"]'),
    emailCaptchaStatus: $('[data-captcha-status="email"]'),
    emailCaptchaRetry: $('[data-captcha-retry="email"]'),
    codeCaptcha: $('[data-captcha="code"]'),
    codeCaptchaStatus: $('[data-captcha-status="code"]'),
    codeCaptchaRetry: $('[data-captcha-retry="code"]'),
    message: $('[data-message]'),
    accountLinks: $$('[data-account-link]'),

    tabs: $$('[data-tab]'),
    panels: $$('[data-panel]'),

    overviewRefresh: $('[data-overview-refresh]'),
    overviewUpdated: $('[data-overview-updated]'),
    aiStatus: $('[data-ai-status]'),
    paymentsStatus: $('[data-payments-status]'),
    spendCapPill: $('[data-spend-cap-pill]'),
    spendCapBanner: $('[data-spend-cap-banner]'),
    spendCapState: $('[data-spend-cap-state]'),
    spendCapNumbers: $('[data-spend-cap-numbers]'),
    spendCapFill: $('[data-spend-cap-fill]'),
    statUsersTotal: $('[data-stat="users-total"]'),
    statSignupsToday: $('[data-stat="signups-today"]'),
    statQuestionsToday: $('[data-stat="questions-today"]'),
    statQuestionsWeek: $('[data-stat="questions-week"]'),
    statPromo: $('[data-stat="promo-outstanding"]'),
    statUnresolved: $('[data-stat="unresolved"]'),
    statUsersNew: $('[data-stat="users-new"]'),
    statUsersActive: $('[data-stat="users-active"]'),
    statCostToday: $('[data-stat="cost-today"]'),
    statTokensToday: $('[data-stat="tokens-today"]'),
    statCost30d: $('[data-stat="cost-30d"]'),
    statTokens30d: $('[data-stat="tokens-30d"]'),
    statCreditsOutstanding: $('[data-stat="credits-outstanding"]'),
    statPurchasesCount: $('[data-stat="purchases-count"]'),
    statPurchasesRevenue: $('[data-stat="purchases-revenue"]'),
    statPurchasesRevenueSub: $('[data-stat-sub="purchases-revenue"]'),
    statRefundedCard: $('[data-stat-card="refunded"]'),
    statRefunded: $('[data-stat="refunded"]'),
    paymentEventsBanner: $('[data-payment-events-banner]'),
    paymentEventsCount: $('[data-payment-events-count]'),
    paymentEventsOpen: $('[data-payment-events-open]'),
    paymentEvents: $('[data-payment-events]'),
    paymentEventsMsg: $('[data-payment-events-msg]'),
    paymentEventsClose: $('[data-payment-events-close]'),
    paymentEventsBody: $('[data-payment-events-body]'),
    chartSignups: $('[data-chart="signups"]'),
    chartSignupsTotal: $('[data-chart-total="signups"]'),
    chartQuestions: $('[data-chart="questions"]'),
    chartQuestionsTotal: $('[data-chart-total="questions"]'),
    chartGrants: $('[data-chart="grants"]'),
    chartGrantsTotal: $('[data-chart-total="grants"]'),
    topUsersBody: $('[data-top-users]'),

    killHeading: $('[data-kill-heading]'),
    killToggle: $('[data-kill-toggle]'),
    killConfirm: $('[data-kill-confirm]'),
    killConfirmText: $('[data-kill-confirm-text]'),
    killConfirmYes: $('[data-kill-confirm-yes]'),
    killConfirmCancel: $('[data-kill-confirm-cancel]'),
    siteForm: $('[data-site-form]'),
    siteInputs: $$('[data-site]'),
    siteSave: $('[data-site-save]'),
    siteReset: $('[data-site-reset]'),
    siteMsg: $('[data-site-msg]'),

    limitsForm: $('[data-limits-form]'),
    limitsFields: $('[data-limits-fields]'),
    limitsSave: $('[data-limits-save]'),
    limitsReset: $('[data-limits-reset]'),
    limitsMsg: $('[data-limits-msg]'),

    userSearchForm: $('[data-user-search-form]'),
    userSearchInput: $('[data-user-search-input]'),
    userSearchBtn: $('[data-user-search-btn]'),
    userMsg: $('[data-user-msg]'),
    userDetail: $('[data-user-detail]'),
    uEmail: $('[data-u="email"]'),
    uId: $('[data-u="user_id"]'),
    uStatus: $('[data-u="status"]'),
    uCredits: $('[data-u="credits"]'),
    uPromoCredits: $('[data-u="promo_credits"]'),
    uPromoExpiry: $('[data-u="promo_expires_at"]'),
    uCreated: $('[data-u="created_at"]'),
    uLastSignIn: $('[data-u="last_sign_in_at"]'),
    userBlockBtn: $('[data-user-block-btn]'),
    userBlockConfirm: $('[data-user-block-confirm]'),
    userBlockConfirmText: $('[data-user-block-confirm-text]'),
    userBlockYes: $('[data-user-block-yes]'),
    userBlockCancel: $('[data-user-block-cancel]'),
    adjustForm: $('[data-adjust-form]'),
    adjustDelta: $('[data-adjust-delta]'),
    adjustNote: $('[data-adjust-note]'),
    adjustPreviewBtn: $('[data-adjust-preview-btn]'),
    adjustConfirm: $('[data-adjust-confirm]'),
    adjustBefore: $('[data-adjust-before]'),
    adjustAfter: $('[data-adjust-after]'),
    adjustDeltaPreview: $('[data-adjust-delta-preview]'),
    adjustNotePreview: $('[data-adjust-note-preview]'),
    adjustYes: $('[data-adjust-yes]'),
    adjustCancel: $('[data-adjust-cancel]'),
    adjustMsg: $('[data-adjust-msg]'),
    uUsageCharged: $('[data-u="usage_charged"]'),
    uUsageRefunded: $('[data-u="usage_refunded"]'),
    uUsageCredits: $('[data-u="usage_credits"]'),
    uUsageInput: $('[data-u="usage_input"]'),
    uUsageOutput: $('[data-u="usage_output"]'),
    userPurchasesBody: $('[data-user-purchases]'),
    userPassesCard: $('[data-user-passes-card]'),
    userPasses: $('[data-user-passes]'),
    userLedgerBody: $('[data-user-ledger]'),

    domainForm: $('[data-domain-form]'),
    domainInput: $('[data-domain-input]'),
    domainAdd: $('[data-domain-add]'),
    domainMsg: $('[data-domain-msg]'),
    domainsCount: $('[data-domains-count]'),
    domainsList: $('[data-domains-list]'),

    packsRefresh: $('[data-packs-refresh]'),
    packsMsg: $('[data-packs-msg]'),
    packsList: $('[data-packs-list]'),
    passesSection: $('[data-passes-section]'),
    passesList: $('[data-passes-list]'),

    auditRefresh: $('[data-audit-refresh]'),
    auditMsg: $('[data-audit-msg]'),
    auditBody: $('[data-audit-body]')
  };

  if (!cloud || !authLib || !el.authView || !el.dashboardView || typeof root.fetch !== 'function') return;

  var state = {
    isAdmin: false,
    activeTab: 'overview',
    overviewTimer: null,
    lastOverviewAt: 0,
    loadedSettings: null,
    settingInputs: {},
    settingErrors: {},
    settingFields: {},
    view: 'auth',
    unresolvedPayments: null,
    currentUser: null,
    pendingAdjust: null,
    domains: [],
    packs: []
  };

  // This page used to keep the session in localStorage. One left there with a
  // second factor is an admin's: it is signed out and removed, once. Any other
  // is the website's own sign-in (account/account.js, the same key).
  function dropOldAdminSession() {
    var old = null;
    try { old = JSON.parse(root.localStorage.getItem(authLib.SESSION_KEY)); } catch (_) {}
    if (!old || old.url !== cloud.url || tokenAal(old.access_token) !== 'aal2') return;
    try { root.localStorage.removeItem(authLib.SESSION_KEY); } catch (_) {}
    function signOutOld(token) {
      auth.request('/auth/v1/logout?scope=local', { method: 'POST', token: token, keepalive: true });
    }
    if (old.expires_at > Date.now() + 60e3 || !old.refresh_token) return signOutOld(old.access_token);
    // An expired token cannot sign its session out: get a new one first.
    auth.request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: old.refresh_token } })
      .then(function (res) { if (res.ok && res.data && res.data.access_token) signOutOld(res.data.access_token); });
  }

  // The second-factor prompt: one at a time, shared by every request that hit
  // mfa_required. `factorId` is the TOTP factor the code is checked against.
  var mfa = { pending: null, resolve: null, factorId: null, returnTo: null, verifying: false };

  var auth = authLib.createAuthClient({
    window: root,
    cloud: cloud,
    // An admin's sign-in never outlives its tab.
    storage: 'session',
    elements: {
      emailForm: el.emailForm,
      emailInput: el.emailInput,
      sendBtn: el.sendBtn,
      codeForm: el.codeForm,
      codeInput: el.codeInput,
      verifyBtn: el.verifyBtn,
      sentTo: el.sentTo,
      resendBtn: el.resendBtn,
      changeEmailBtn: el.changeEmailBtn,
      emailCaptcha: el.emailCaptcha,
      emailCaptchaStatus: el.emailCaptchaStatus,
      emailCaptchaRetry: el.emailCaptchaRetry,
      codeCaptcha: el.codeCaptcha,
      codeCaptchaStatus: el.codeCaptchaStatus,
      codeCaptchaRetry: el.codeCaptchaRetry,
      message: el.message,
      accountLinks: el.accountLinks
    },
    frameMessage: 'Open this page directly in your browser.',
    onShowStep: function (step) {
      if (el.cardLabel) {
        el.cardLabel.textContent = step === 'code' ? 'Check your email' : 'Sign in';
      }
      if (step !== 'signed') {
        showView('auth');
      }
    },
    onSignedIn: function (session, opts) {
      if (el.adminEmail) el.adminEmail.textContent = session.email || '';
      enterAdmin(opts && opts.fresh);
    },
    onSignedOut: function () {
      resetDashboard();
      endMfa(false);
      showView('auth');
    },
    onResume: function () {
      // While the second-factor prompt is open, requests wait for it instead.
      if (state.isAdmin && state.activeTab === 'overview' && state.view !== 'mfa') {
        scheduleOverviewTimer();
        if (Date.now() - state.lastOverviewAt >= REFRESH_MS) {
          loadOverview({ silent: true });
        }
      }
    }
  });

  function clearNode(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function makeEl(tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function makeSvg(tag, attrs) {
    var node = doc.createElementNS ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });
    }
    return node;
  }

  function setStatus(target, text, isError) {
    if (!target) return;
    target.textContent = text || '';
    target.classList.toggle('is-error', !!(text && isError));
  }

  function showView(name) {
    state.view = name;
    el.authView.hidden = name !== 'auth';
    el.forbiddenView.hidden = name !== 'forbidden';
    el.dashboardView.hidden = name !== 'dashboard';
    el.adminSession.hidden = el.dashboardView.hidden;
    if (el.mfaView) el.mfaView.hidden = name !== 'mfa';
  }

  // Blocks the page with a notice: "not an admin", or the given text.
  function showForbidden(text) {
    stopOverviewTimer();
    resetDashboard();
    if (el.forbiddenMsg) el.forbiddenMsg.textContent = text || NOT_ADMIN_MSG;
    showView('forbidden');
  }

  // mfa_required that a code cannot fix (the session is already at aal2, or a
  // verified code did not help): show the server's reason instead of asking again.
  function showMfaNotAccepted(res) {
    if (mfa.pending) endMfa(false);
    showForbidden(apiErrorMessage(res, MFA_NOT_ACCEPTED_MSG));
  }

  function resetDashboard() {
    state.isAdmin = false;
    selectPanel('overview');
    state.loadedSettings = null;
    state.currentUser = null;
    state.pendingAdjust = null;
    state.domains = [];
    state.packs = [];
    stopOverviewTimer();
    if (el.adminEmail) el.adminEmail.textContent = '';
    setStatus(el.adminStatus, '');
    clearNode(el.chartSignups);
    clearNode(el.chartQuestions);
    clearNode(el.chartGrants);
    clearNode(el.topUsersBody);
    clearNode(el.userPurchasesBody);
    clearNode(el.userPasses);
    clearNode(el.userLedgerBody);
    clearNode(el.domainsList);
    clearNode(el.packsList);
    renderPasses(null);
    clearNode(el.auditBody);
    clearNode(el.paymentEventsBody);
    state.unresolvedPayments = null;
    if (el.paymentEventsBanner) el.paymentEventsBanner.hidden = true;
    if (el.paymentEvents) el.paymentEvents.hidden = true;
    if (el.userDetail) el.userDetail.hidden = true;
    if (el.killConfirm) el.killConfirm.hidden = true;
    if (el.userBlockConfirm) el.userBlockConfirm.hidden = true;
    if (el.adjustConfirm) el.adjustConfirm.hidden = true;
  }

  function apiErrorMessage(res, fallback) {
    if (res.status === 0) return 'Can’t reach Cuewell right now. Check your connection and try again.';
    var msg = res.data && res.data.error && res.data.error.message;
    return typeof msg === 'string' && msg ? msg : fallback;
  }

  // Sends an admin request. A 403 mfa_required asks for the second factor and,
  // once it is verified, sends the same request again; any other 403 means
  // this account is not an admin. `afterVerify` marks that retry: asking again
  // then would only loop, as would asking a session that is already at aal2.
  function adminSend(send, afterVerify) {
    var sentWith = currentToken();
    return send().then(function (res) {
      if (res.signedOut) return null;
      if (res.status === 403 && isMfaRequired(res.data)) {
        if (afterVerify || tokenAal(sentWith) === 'aal2') {
          showMfaNotAccepted(res);
          return null;
        }
        // Sent before a code was verified, answered after: the session that is
        // stored now may already be at aal2, so try it before asking again.
        if (!mfa.pending && currentToken() !== sentWith) return adminSend(send);
        return requireMfa().then(function (ok) { return ok ? adminSend(send, true) : null; });
      }
      if (res.status === 403) {
        showForbidden();
        return null;
      }
      return res;
    });
  }

  function currentToken() {
    var session = auth.getSession();
    return session ? session.access_token : null;
  }

  function adminGet(query) {
    return adminSend(function () { return auth.authed('/functions/v1/admin?' + query); });
  }

  function adminPost(body) {
    return adminSend(function () { return auth.authed('/functions/v1/admin', { method: 'POST', body: body }); });
  }

  /* ---------- Overview & SVG charts ---------- */

  function stopOverviewTimer() {
    clearInterval(state.overviewTimer);
    state.overviewTimer = null;
  }

  function scheduleOverviewTimer() {
    stopOverviewTimer();
    if (!state.isAdmin || state.activeTab !== 'overview' || state.view === 'mfa') return;
    if (doc.visibilityState && doc.visibilityState !== 'visible') return;
    state.overviewTimer = setInterval(function () {
      if (state.isAdmin && state.activeTab === 'overview' && doc.visibilityState === 'visible') {
        loadOverview({ silent: true });
      }
    }, REFRESH_MS);
  }

  var DAY_MS = 86400000;

  // The backend sends UTC calendar dates, possibly sparse or out of order.
  function dailyRows(rows, fields) {
    var days = new Map();
    var first = Infinity;
    var last = -Infinity;
    if (!Array.isArray(rows)) return [];
    rows.forEach(function (row) {
      if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(row.day)) return;
      var time = Date.parse(row.day + 'T00:00:00Z');
      if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== row.day) return;
      first = Math.min(first, time);
      last = Math.max(last, time);
      days.set(time, row);
    });
    var result = [];
    for (var t = first; t <= last; t += DAY_MS) {
      var source = days.get(t) || {};
      var point = { day: new Date(t).toISOString().slice(0, 10) };
      fields.forEach(function (field) {
        var n = Number(source[field]);
        point[field] = Number.isFinite(n) && n > 0 ? n : 0;
      });
      result.push(point);
    }
    return result;
  }

  function dailyTotals(rows, generatedAt) {
    var now = Date.parse(generatedAt);
    var end = Number.isFinite(now) ? Math.floor(now / DAY_MS) * DAY_MS
      : rows.length ? Date.parse(rows[rows.length - 1].day) : 0;
    var totals = { today: 0, week: 0 };
    rows.forEach(function (r) {
      var age = (end - Date.parse(r.day)) / DAY_MS;
      var count = r.count == null ? r.charged + r.refunded : r.count;
      if (age === 0) totals.today = count;
      if (age >= 0 && age < 7) totals.week += count;
    });
    return totals;
  }

  // A single tab stop per chart. Arrow keys also reach zero-height bars.
  function adjacentIndex(event, index, length) {
    if (event.key === 'Home') return 0;
    if (event.key === 'End') return length - 1;
    if (event.key === 'ArrowRight') return (index + 1) % length;
    if (event.key === 'ArrowLeft') return (index + length - 1) % length;
    return null;
  }

  function renderChart(box, rows, label, total, stacked) {
    var focusedDay = doc.activeElement && doc.activeElement.getAttribute('data-day');
    var restoreFocus = focusedDay && box.contains(doc.activeElement);
    clearNode(box);
    if (!rows.length) {
      box.appendChild(makeEl('p', 'admin-empty', 'No data yet.'));
      return;
    }
    var fields = stacked ? ['charged', 'refunded', 'credits'] : ['count'];
    var start = rows[0].day;
    var end = rows[rows.length - 1].day;
    var summary = label + ', ' + start + ' to ' + end + ': ' + total;
    var svg = makeSvg('svg', {
      viewBox: '0 0 360 156', class: 'admin-svg', role: 'group',
      'aria-label': summary + '. Use left and right arrows to explore days.'
    });
    var title = makeSvg('title');
    title.textContent = summary;
    svg.appendChild(title);
    var readout = makeEl('div', 'admin-readout');
    readout.setAttribute('data-readout', '');
    readout.hidden = true;
    box.appendChild(readout);

    var table = makeEl('table', 'sr-only');
    table.appendChild(makeEl('caption', '', label + ' per day'));
    var head = table.appendChild(doc.createElement('thead')).appendChild(doc.createElement('tr'));
    head.appendChild(makeEl('th', '', 'Day'));
    fields.forEach(function (key) {
      head.appendChild(makeEl('th', '', key === 'count' ? label : key[0].toUpperCase() + key.slice(1)));
    });
    var body = table.appendChild(doc.createElement('tbody'));

    var peak = rows.reduce(function (max, r) {
      return Math.max(max, stacked ? r.charged + r.refunded : r.count);
    }, 1);
    var axisMax = peak > 1 ? Math.ceil(peak / 2) * 2 : 1;
    var scale = 112 / axisMax;
    var slot = 314 / rows.length;
    var width = Math.min(slot * 0.74, 38);
    var points = [];
    var current = restoreFocus ? rows.findIndex(function (r) { return r.day === focusedDay; }) : -1;
    if (current < 0) current = rows.length - 1;
    var shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    var shortNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

    function tick(x, y, anchor, text) {
      var node = makeSvg('text', { x: x, y: y, 'text-anchor': anchor, class: 'chart-tick', 'aria-hidden': true });
      node.textContent = text;
      svg.appendChild(node);
    }
    [0, 0.5, 1].forEach(function (fraction) {
      var y = 124 - 112 * fraction;
      svg.appendChild(makeSvg('line', { x1: 42, x2: 356, y1: y, y2: y, class: 'chart-axis' }));
      if (Number.isInteger(axisMax * fraction)) tick(35, y + 4, 'end', shortNumber.format(axisMax * fraction));
    });

    rows.forEach(function (r, index) {
      var tr = body.appendChild(doc.createElement('tr'));
      tr.appendChild(makeEl('td', '', r.day));
      fields.forEach(function (field) { tr.appendChild(makeEl('td', '', formatNumber(r[field]))); });
      var text = r.day + ' · ' + (stacked
        ? formatNumber(r.charged) + ' charged · ' + formatNumber(r.refunded) + ' refunded · ' + formatNumber(r.credits) + ' credits'
        : formatNumber(r.count) + ' ' + label.toLowerCase());
      var point = makeSvg('g', {
        tabindex: current === index ? 0 : -1, 'data-day': r.day, role: 'img', 'aria-label': text
      });
      points.push(point);
      point.appendChild(makeSvg('title')).textContent = text;
      var left = 42 + index * slot;
      var y = 124;
      // A full-height target keeps small values and missing days inspectable.
      point.appendChild(makeSvg('rect', { x: left, y: 6, width: slot, height: 120, class: 'chart-target' }));
      function bar(value, cls) {
        var height = value * scale;
        y -= height;
        point.appendChild(makeSvg('rect', {
          x: left + (slot - width) / 2, y: y, width: width, height: height,
          rx: Math.min(1.5, height / 3), class: 'chart-bar' + cls
        }));
      }
      bar(stacked ? r.charged : r.count, '');
      if (stacked) bar(r.refunded, ' chart-refund');

      function show() {
        readout.textContent = text;
        readout.hidden = false;
      }
      function hide() {
        var active = doc.activeElement;
        if (active && box.contains(active)) readout.textContent = active.getAttribute('aria-label');
        else readout.hidden = true;
      }
      point.addEventListener('pointerenter', show);
      point.addEventListener('pointerleave', hide);
      point.addEventListener('focus', function () {
        points[current].setAttribute('tabindex', '-1');
        current = index;
        point.setAttribute('tabindex', '0');
        show();
      });
      point.addEventListener('blur', hide);
      point.addEventListener('keydown', function (event) {
        var next = adjacentIndex(event, index, rows.length);
        if (next === null) return;
        event.preventDefault();
        points[next].focus();
      });
      svg.appendChild(point);
      if (index === 0 || index === rows.length - 1 || (rows.length > 3 && index === Math.floor(rows.length / 2))) {
        var anchor = rows.length === 1 ? 'middle' : index === 0 ? 'start' : index === rows.length - 1 ? 'end' : 'middle';
        tick(anchor === 'start' ? 42 : anchor === 'end' ? 356 : left + slot / 2, 148, anchor, shortDay.format(new Date(r.day)));
      }
    });
    box.appendChild(svg);
    box.appendChild(table);
    if (restoreFocus) points[current].focus({ preventScroll: true });
  }

  function renderOverview(data) {
    if (!data || typeof data !== 'object') return;
    var users = data.users || {};
    var tokens = data.tokens || {};
    var cost = data.cost_usd || {};
    var purchases = data.purchases_30d || {};
    var cap = data.spend_cap || {};

    if (el.overviewUpdated) {
      el.overviewUpdated.textContent = data.generated_at ? 'Last updated ' + formatDate(data.generated_at) : '';
    }

    var aiOn = data.proxy_enabled === true;
    if (el.aiStatus) {
      el.aiStatus.textContent = aiOn ? 'AI: On' : 'AI: Off';
      el.aiStatus.classList.toggle('is-ok', aiOn);
      el.aiStatus.classList.toggle('is-alert', !aiOn);
    }

    var payOn = data.payments_enabled === true;
    if (el.paymentsStatus) {
      el.paymentsStatus.textContent = payOn ? 'Payments: On' : 'Payments: Off';
      el.paymentsStatus.classList.toggle('is-ok', payOn);
      el.paymentsStatus.classList.toggle('is-muted', !payOn);
    }

    var dailyCap = Number(cap.daily_usd) || 0;
    var todayUsd = cap.today_usd == null ? cost.today : Number(cap.today_usd);
    var tripped = cap.tripped === true;
    var capped = dailyCap > 0 && Number.isFinite(todayUsd);
    var pct = capped ? Math.round((todayUsd / dailyCap) * 1000) / 10 : 0;
    el.spendCapBanner.classList.toggle('is-tripped', tripped);
    el.spendCapPill.hidden = !tripped;
    el.spendCapPill.textContent = tripped ? 'Paused: daily cap reached' : '';
    el.spendCapNumbers.textContent = formatUsd(todayUsd);
    el.spendCapNumbers.appendChild(makeEl('small', '', dailyCap > 0 ? ' / ' + formatUsd(dailyCap) : ' · No cap'));
    el.spendCapState.textContent = tripped ? 'Paused: daily cap reached' : capped ? pct + '% of cap' : 'Daily spend';
    el.spendCapFill.hidden = !capped;
    el.spendCapFill.setAttribute('value', String(Math.max(0, Math.min(100, pct))));

    el.statUsersTotal.textContent = formatNumber(users.total);
    el.statUsersActive.textContent = formatNumber(users.active_7d);
    el.statCostToday.textContent = formatUsd(cost.today);
    el.statTokensToday.textContent = tokens.today
      ? formatNumber(tokens.today.input) + ' in / ' + formatNumber(tokens.today.output) + ' out'
      : '–';
    el.statCost30d.textContent = formatUsd(cost.last_30d);
    el.statTokens30d.textContent = tokens.last_30d
      ? formatNumber(tokens.last_30d.input) + ' in / ' + formatNumber(tokens.last_30d.output) + ' out'
      : '–';
    el.statCreditsOutstanding.textContent = formatNumber(data.credits_outstanding);
    el.statPurchasesCount.textContent = formatNumber(purchases.count);
    el.statPurchasesRevenue.textContent = formatInr(purchases.revenue_paise);
    // Shown only by a backend that reports refunds (revenue then excludes them).
    var hasRefunds = typeof purchases.refunded_paise === 'number' && Number.isFinite(purchases.refunded_paise);
    if (el.statRefundedCard) el.statRefundedCard.hidden = !hasRefunds;
    if (el.statRefunded) el.statRefunded.textContent = hasRefunds ? formatInr(purchases.refunded_paise) : '–';
    if (el.statPurchasesRevenueSub) {
      el.statPurchasesRevenueSub.textContent = hasRefunds ? 'INR in 30d, refunds excluded' : 'Gross INR in 30d';
    }
    renderPaymentEventsBanner(data.unresolved_payment_events);

    var signups = dailyRows(data.signups_by_day, ['count']);
    var questions = dailyRows(data.questions_by_day, ['charged', 'refunded', 'credits']);
    var grants = dailyRows(data.free_grants_by_day, ['count']);
    var signupTotals = dailyTotals(signups, data.generated_at);
    var questionTotals = dailyTotals(questions, data.generated_at);
    el.statSignupsToday.textContent = formatNumber(signupTotals.today);
    el.statUsersNew.textContent = formatNumber(users.new_7d == null ? signupTotals.week : users.new_7d);
    el.statQuestionsToday.textContent = formatNumber(questionTotals.today);
    el.statQuestionsWeek.textContent = formatNumber(questionTotals.week);
    el.statPromo.textContent = formatNumber(data.promo_credits_outstanding);

    function sum(rows, field) {
      return formatNumber(rows.reduce(function (acc, r) { return acc + r[field]; }, 0));
    }
    el.chartSignupsTotal.textContent = signups.length ? sum(signups, 'count') + ' total' : '–';
    el.chartGrantsTotal.textContent = grants.length ? sum(grants, 'count') + ' total' : '–';
    el.chartQuestionsTotal.textContent = '';
    if (questions.length) {
      el.chartQuestionsTotal.appendChild(makeEl('span', 'admin-charged', sum(questions, 'charged') + ' charged '));
      el.chartQuestionsTotal.appendChild(makeEl('span', 'admin-refunded', sum(questions, 'refunded') + ' refunded'));
    } else {
      el.chartQuestionsTotal.textContent = '–';
    }
    renderChart(el.chartSignups, signups, 'Signups', el.chartSignupsTotal.textContent);
    renderChart(el.chartQuestions, questions, 'Questions', el.chartQuestionsTotal.textContent, true);
    renderChart(el.chartGrants, grants, 'Free grants', el.chartGrantsTotal.textContent);

    clearNode(el.topUsersBody);
    var topUsers = Array.isArray(data.top_users_30d) ? data.top_users_30d : [];
    if (!topUsers.length) {
      var emptyRow = doc.createElement('tr');
      var emptyCell = makeEl('td', '', 'No usage in the last 30 days.');
      emptyCell.setAttribute('colspan', '4');
      emptyRow.appendChild(emptyCell);
      el.topUsersBody.appendChild(emptyRow);
      return;
    }
    topUsers.forEach(function (u) {
      var tr = doc.createElement('tr');
      var emailTd = makeEl('td', '', u.email || u.user_id || '–');
      emailTd.setAttribute('data-label', 'Email');
      var qTd = makeEl('td', 'num', formatNumber(u.questions));
      qTd.setAttribute('data-label', 'Questions');
      var cTd = makeEl('td', 'num', formatNumber(u.credits));
      cTd.setAttribute('data-label', 'Credits');
      var actTd = makeEl('td', 'num', '');
      actTd.setAttribute('data-label', 'Action');
      var btn = makeEl('button', 'btn btn--outline btn--sm', 'Inspect');
      btn.type = 'button';
      btn.addEventListener('click', function () {
        switchTab('users');
        if (el.userSearchInput && u.email) el.userSearchInput.value = u.email;
        loadUser(u.email ? { email: u.email } : { user_id: u.user_id });
      });
      actTd.appendChild(btn);
      tr.appendChild(emailTd);
      tr.appendChild(qTd);
      tr.appendChild(cTd);
      tr.appendChild(actTd);
      el.topUsersBody.appendChild(tr);
    });
  }

  function loadOverview(opts) {
    opts = opts || {};
    if (!opts.silent) auth.busy(el.overviewRefresh, true, 'Refreshing…');
    return adminGet('view=overview').then(function (res) {
      if (!opts.silent) auth.busy(el.overviewRefresh, false);
      if (!res) return null;
      if (!res.ok) {
        setStatus(el.adminStatus, apiErrorMessage(res, 'Could not load overview.'), true);
        return null;
      }
      setStatus(el.adminStatus, '');
      state.lastOverviewAt = Date.now();
      renderOverview(res.data);
      return res.data;
    });
  }

  /* ---------- Limits ---------- */

  function buildLimitsForm() {
    if (!el.limitsFields || el.limitsFields.children.length) return;
    SETTINGS_SCHEMA.forEach(function (spec) {
      if (spec.key === 'proxy_enabled') return;
      if (spec.type === 'bool') {
        buildBoolField(spec);
        return;
      }
      var wrap = makeEl('div', 'admin-field');
      // Hidden until the backend returns this setting (see renderSettings).
      wrap.hidden = true;
      var head = makeEl('div', 'admin-field-head');
      var label = makeEl('label', 'acct-label', spec.label);
      label.setAttribute('for', 'setting-' + spec.key);
      var unit = makeEl('span', 'admin-unit', spec.unit);
      head.appendChild(label);
      head.appendChild(unit);
      wrap.appendChild(head);

      var input = doc.createElement('input');
      input.className = 'acct-input admin-field-input';
      input.id = 'setting-' + spec.key;
      input.name = spec.key;
      input.type = 'number';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.setAttribute('data-setting', spec.key);
      wrap.appendChild(input);

      var help = makeEl('p', 'acct-help', spec.help + ' Range: ' + formatNumber(spec.min) + '–' + formatNumber(spec.max) + '.');
      wrap.appendChild(help);

      var err = makeEl('p', 'admin-field-err', '');
      err.setAttribute('data-field-error', spec.key);
      err.setAttribute('aria-live', 'polite');
      wrap.appendChild(err);

      state.settingInputs[spec.key] = input;
      state.settingErrors[spec.key] = err;
      state.settingFields[spec.key] = wrap;
      el.limitsFields.appendChild(wrap);
    });
  }

  // An on/off setting: a checkbox, its help and an optional note.
  function buildBoolField(spec) {
    var wrap = makeEl('div', 'admin-field');
    wrap.hidden = true;
    var check = makeEl('label', 'admin-check');
    var input = doc.createElement('input');
    input.type = 'checkbox';
    input.id = 'setting-' + spec.key;
    input.name = spec.key;
    input.setAttribute('data-setting', spec.key);
    check.appendChild(input);
    check.appendChild(makeEl('span', '', spec.label));
    wrap.appendChild(check);
    wrap.appendChild(makeEl('p', 'acct-help', spec.help));
    if (spec.note) {
      var note = makeEl('p', 'acct-help', spec.note);
      note.setAttribute('data-setting-note', spec.key);
      wrap.appendChild(note);
    }
    var err = makeEl('p', 'admin-field-err', '');
    err.setAttribute('data-field-error', spec.key);
    err.setAttribute('aria-live', 'polite');
    wrap.appendChild(err);
    state.settingInputs[spec.key] = input;
    state.settingErrors[spec.key] = err;
    state.settingFields[spec.key] = wrap;
    el.limitsFields.appendChild(wrap);
  }

  // Whether the loaded settings include `key`: an older backend leaves out the
  // settings it does not have, and the page shows and sends only the rest.
  function hasSetting(key) {
    return !!state.loadedSettings && Object.prototype.hasOwnProperty.call(state.loadedSettings, key);
  }

  function clearLimitErrors() {
    Object.keys(state.settingErrors).forEach(function (k) {
      state.settingErrors[k].textContent = '';
    });
  }

  function renderSettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    buildLimitsForm();
    state.loadedSettings = Object.assign({}, settings);
    clearLimitErrors();

    var proxyOn = settings.proxy_enabled === true;
    if (el.killHeading) {
      el.killHeading.textContent = proxyOn ? 'AI proxy is ON' : 'AI proxy is OFF';
    }
    if (el.killToggle) {
      el.killToggle.disabled = false;
      el.killToggle.classList.toggle('is-danger', proxyOn);
      el.killConfirmYes.classList.toggle('is-danger', proxyOn);
      el.killToggle.textContent = proxyOn ? 'Turn AI proxy off' : 'Turn AI proxy on';
    }
    if (el.killConfirm) el.killConfirm.hidden = true;

    SETTINGS_SCHEMA.forEach(function (spec) {
      if (spec.key === 'proxy_enabled') return;
      var input = state.settingInputs[spec.key];
      if (!input) return;
      if (state.settingFields[spec.key]) state.settingFields[spec.key].hidden = !hasSetting(spec.key);
      var val = settings[spec.key];
      if (spec.type === 'bool') {
        input.checked = val === true;
        return;
      }
      input.value = val !== undefined && val !== null ? String(val) : '';
    });
  }

  function loadSettings() {
    setStatus(el.limitsMsg, 'Loading settings…');
    return adminGet('view=settings').then(function (res) {
      if (!res) return null;
      if (!res.ok) {
        setStatus(el.limitsMsg, apiErrorMessage(res, 'Could not load settings.'), true);
        return null;
      }
      var settings = res.data && res.data.settings;
      renderSettings(settings);
      setStatus(el.limitsMsg, '');
      return settings;
    });
  }

  function saveLimits() {
    if (!state.loadedSettings) return;
    clearLimitErrors();
    setStatus(el.limitsMsg, '');
    var candidate = {};
    var hasInvalid = false;

    SETTINGS_SCHEMA.forEach(function (spec) {
      if (spec.key === 'proxy_enabled' || !hasSetting(spec.key)) return;
      var input = state.settingInputs[spec.key];
      if (!input) return;
      // A setting the backend has no value for stays unset while its box is empty.
      if (state.loadedSettings[spec.key] === null && spec.type !== 'bool' && !String(input.value || '').trim()) return;
      var parsed = parseSettingInput(spec, spec.type === 'bool' ? input.checked : input.value);
      if (!parsed.ok) {
        hasInvalid = true;
        if (state.settingErrors[spec.key]) state.settingErrors[spec.key].textContent = parsed.error;
      } else {
        candidate[spec.key] = parsed.value;
      }
    });

    if (hasInvalid) {
      setStatus(el.limitsMsg, 'Fix the highlighted fields before saving.', true);
      return;
    }

    var diff = changedSettings(state.loadedSettings, candidate);
    var changedKeys = Object.keys(diff);
    if (!changedKeys.length) {
      setStatus(el.limitsMsg, 'No changes to save.');
      return;
    }

    auth.busy(el.limitsSave, true, 'Saving…');
    adminPost({ action: 'update_settings', settings: diff }).then(function (res) {
      auth.busy(el.limitsSave, false);
      if (!res) return;
      if (!res.ok) {
        var fieldErrors = extractFieldErrors(res.data, changedKeys);
        Object.keys(fieldErrors).forEach(function (k) {
          if (state.settingErrors[k]) state.settingErrors[k].textContent = fieldErrors[k];
        });
        setStatus(el.limitsMsg, apiErrorMessage(res, 'Could not save settings.'), true);
        return;
      }
      var nextSettings = (res.data && res.data.settings) || Object.assign({}, state.loadedSettings, diff);
      renderSettings(nextSettings);
      setStatus(el.limitsMsg, 'Saved ' + changedKeys.length + ' setting' + (changedKeys.length === 1 ? '' : 's') + '.');
    });
  }

  /* ---------- Home page: offer strip and sections ---------- */

  function renderSite(site) {
    if (!site || typeof site !== 'object') return;
    state.loadedSite = site;
    el.siteInputs.forEach(function (input) {
      var key = input.getAttribute('data-site');
      if (input.getAttribute('type') === 'checkbox') input.checked = key === 'offer_on' ? offerRunning(site, Date.now()) : site[key] === true;
      else if (key === 'offer_ends_at') input.value = localDateTime(site[key]);
      else input.value = typeof site[key] === 'string' ? site[key] : '';
    });
    el.siteSave.disabled = false;
  }

  function loadSite() {
    setStatus(el.siteMsg, 'Loading…');
    return adminGet('view=site').then(function (res) {
      if (!res) return;
      if (!res.ok || !res.data || !res.data.site) {
        setStatus(el.siteMsg, apiErrorMessage(res, 'Could not load the home page switches.'), true);
        return;
      }
      renderSite(res.data.site);
      setStatus(el.siteMsg, '');
    });
  }

  function saveSite() {
    if (!state.loadedSite) return;
    var form = {};
    el.siteInputs.forEach(function (input) {
      form[input.getAttribute('data-site')] = input.getAttribute('type') === 'checkbox' ? input.checked : input.value;
    });
    var change = sitePatch(state.loadedSite, form, Date.now());
    if (change.error) {
      setStatus(el.siteMsg, change.error, true);
      return;
    }
    if (!Object.keys(change.patch).length) {
      setStatus(el.siteMsg, 'No changes to save.');
      return;
    }
    auth.busy(el.siteSave, true, 'Saving…');
    adminPost({ action: 'update_site', site: change.patch }).then(function (res) {
      auth.busy(el.siteSave, false);
      if (!res) return;
      if (!res.ok || !res.data || !res.data.site) {
        setStatus(el.siteMsg, apiErrorMessage(res, 'Could not save.'), true);
        return;
      }
      renderSite(res.data.site);
      setStatus(el.siteMsg, 'Saved. The home page shows it on the next visit.');
    });
  }

  /* ---------- Payments to check ---------- */

  // The KPI remains visible even when the server omits the count.
  function renderPaymentEventsBanner(count) {
    var known = typeof count === 'number' && Number.isInteger(count) && count >= 0;
    state.unresolvedPayments = known ? count : null;
    el.statUnresolved.textContent = known ? formatNumber(count) : '–';
    el.statUnresolved.classList.toggle('is-alert', known && count > 0);
    if (!el.paymentEventsBanner) return;
    el.paymentEventsBanner.hidden = !known || count === 0;
    if (el.paymentEventsCount) el.paymentEventsCount.textContent = known && count > 0 ? paymentEventsLabel(count) : '';
  }

  function eventCell(text, label, cls) {
    var td = makeEl('td', cls || '', text);
    td.setAttribute('data-label', label);
    return td;
  }

  function rawText(raw) {
    if (raw == null) return '';
    if (typeof raw === 'string') return raw;
    try {
      return JSON.stringify(raw, null, 2);
    } catch (_) {
      return String(raw);
    }
  }

  function showNoPaymentEvents() {
    clearNode(el.paymentEventsBody);
    var tr = doc.createElement('tr');
    var td = makeEl('td', '', 'Nothing to check.');
    td.setAttribute('colspan', '7');
    tr.appendChild(td);
    el.paymentEventsBody.appendChild(tr);
  }

  function renderPaymentEvents(events) {
    clearNode(el.paymentEventsBody);
    var rows = (Array.isArray(events) ? events : []).filter(function (ev) {
      return ev && typeof ev === 'object' && (typeof ev.id === 'string' || typeof ev.id === 'number');
    }).slice(0, 500);
    if (!rows.length) {
      showNoPaymentEvents();
      return;
    }
    rows.forEach(function (ev) {
      var tr = doc.createElement('tr');
      tr.setAttribute('data-payment-event', String(ev.id));
      var buyer = ev.email || (ev.user_id ? String(ev.user_id) : 'no account');
      tr.appendChild(eventCell(formatDate(ev.received_at), 'Time'));
      tr.appendChild(eventCell(ev.result || '–', 'Result', 'admin-mono'));
      tr.appendChild(eventCell(formatInr(ev.amount_paise), 'Amount', 'num'));
      tr.appendChild(eventCell(ev.utr || '–', 'UTR', 'admin-mono'));
      tr.appendChild(eventCell(ev.order_id || '–', 'Order', 'admin-mono admin-wrap-cell'));
      tr.appendChild(eventCell(buyer, 'Buyer'));
      var actTd = eventCell('', 'Action', 'num');
      var resolveBtn = makeEl('button', 'btn btn--outline btn--sm', 'Resolve');
      resolveBtn.type = 'button';
      resolveBtn.setAttribute('data-payment-event-resolve', String(ev.id));
      actTd.appendChild(resolveBtn);
      tr.appendChild(actTd);

      // Second row: the raw event behind a toggle, and the resolve confirmation.
      var more = doc.createElement('tr');
      var moreTd = makeEl('td', 'admin-wrap-cell', '');
      moreTd.setAttribute('colspan', '7');
      var details = makeEl('details', '');
      details.appendChild(makeEl('summary', '', 'Raw event'));
      details.appendChild(makeEl('pre', 'admin-mono', rawText(ev.raw)));
      moreTd.appendChild(details);

      var confirmBox = makeEl('div', 'admin-confirm');
      confirmBox.hidden = true;
      confirmBox.setAttribute('data-payment-event-confirm', String(ev.id));
      var noteLabel = makeEl('label', 'acct-label', 'What did you do about it? (1–500 chars)');
      var noteId = 'payment-event-note-' + String(ev.id).replace(/[^A-Za-z0-9_-]/g, '');
      noteLabel.setAttribute('for', noteId);
      var noteInput = doc.createElement('input');
      noteInput.className = 'acct-input';
      noteInput.id = noteId;
      noteInput.type = 'text';
      noteInput.maxLength = 500;
      noteInput.setAttribute('data-payment-event-note', String(ev.id));
      var actions = makeEl('div', 'acct-row');
      var yesBtn = makeEl('button', 'btn btn--primary btn--sm', 'Mark resolved');
      yesBtn.type = 'button';
      yesBtn.setAttribute('data-payment-event-yes', String(ev.id));
      var cancelBtn = makeEl('button', 'btn btn--ghost btn--sm', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('data-payment-event-cancel', String(ev.id));
      actions.appendChild(yesBtn);
      actions.appendChild(cancelBtn);
      var rowMsg = makeEl('p', 'acct-msg', '');
      rowMsg.setAttribute('aria-live', 'polite');
      confirmBox.appendChild(noteLabel);
      confirmBox.appendChild(noteInput);
      confirmBox.appendChild(actions);
      confirmBox.appendChild(rowMsg);
      moreTd.appendChild(confirmBox);
      more.appendChild(moreTd);

      function removeRows(message) {
        if (tr.parentNode) tr.parentNode.removeChild(tr);
        if (more.parentNode) more.parentNode.removeChild(more);
        if (typeof state.unresolvedPayments === 'number') {
          renderPaymentEventsBanner(Math.max(0, state.unresolvedPayments - 1));
        }
        if (!el.paymentEventsBody.children.length) showNoPaymentEvents();
        setStatus(el.paymentEventsMsg, message);
      }

      resolveBtn.addEventListener('click', function () {
        setStatus(rowMsg, '');
        confirmBox.hidden = false;
        auth.focus(noteInput);
      });
      cancelBtn.addEventListener('click', function () {
        confirmBox.hidden = true;
        noteInput.value = '';
        setStatus(rowMsg, '');
      });
      yesBtn.addEventListener('click', function () {
        var check = validateResolveNote(noteInput.value);
        if (!check.ok) {
          setStatus(rowMsg, check.error, true);
          return;
        }
        auth.busy(yesBtn, true, 'Saving…');
        adminPost({ action: 'resolve_payment_event', id: ev.id, note: check.note }).then(function (res) {
          auth.busy(yesBtn, false);
          if (!res) return;
          if (res.status === 404) {
            removeRows('That payment was already resolved.');
            return;
          }
          if (!res.ok) {
            setStatus(rowMsg, apiErrorMessage(res, 'Could not resolve this payment.'), true);
            return;
          }
          removeRows('Marked resolved.');
        });
      });

      el.paymentEventsBody.appendChild(tr);
      el.paymentEventsBody.appendChild(more);
    });
  }

  function loadPaymentEvents() {
    if (el.paymentEvents) el.paymentEvents.hidden = false;
    auth.busy(el.paymentEventsOpen, true, 'Loading…');
    setStatus(el.paymentEventsMsg, 'Loading payments…');
    return adminPost({ action: 'list_payment_events', limit: 100 }).then(function (res) {
      auth.busy(el.paymentEventsOpen, false);
      if (!res) return null;
      if (!res.ok) {
        setStatus(el.paymentEventsMsg, apiErrorMessage(res, 'Could not load the payments to check.'), true);
        return null;
      }
      setStatus(el.paymentEventsMsg, '');
      renderPaymentEvents(res.data && res.data.events);
      return res.data;
    });
  }

  /* ---------- Users ---------- */

  function renderBlockAction(blocked) {
    el.userBlockBtn.classList.toggle('is-danger', !blocked);
    el.userBlockYes.classList.toggle('is-danger', !blocked);
    el.userBlockBtn.textContent = blocked ? 'Unblock user' : 'Block user';
  }

  function renderUser(data) {
    if (!data || !data.user) return;
    state.currentUser = data.user;
    state.pendingAdjust = null;
    if (el.userDetail) el.userDetail.hidden = false;
    if (el.userBlockConfirm) el.userBlockConfirm.hidden = true;
    if (el.adjustConfirm) el.adjustConfirm.hidden = true;
    setStatus(el.adjustMsg, '');

    var u = data.user;
    el.uEmail.textContent = u.email || '–';
    el.uId.textContent = u.user_id || '–';
    el.uStatus.textContent = u.blocked ? 'Blocked' : 'Active';
    el.uStatus.classList.toggle('is-alert', !!u.blocked);
    el.uCredits.textContent = formatNumber(u.credits);
    el.uPromoCredits.textContent = formatNumber(u.promo_credits == null ? data.promo_credits : u.promo_credits);
    el.uPromoExpiry.textContent = formatDate(u.promo_expires_at || u.promo_credits_expires_at || data.promo_expires_at);
    el.uCreated.textContent = formatDate(u.created_at);
    el.uLastSignIn.textContent = formatDate(u.last_sign_in_at);

    if (el.userBlockBtn) {
      renderBlockAction(u.blocked);
    }

    var usage = data.usage_30d || {};
    el.uUsageCharged.textContent = formatNumber(usage.charged);
    el.uUsageRefunded.textContent = formatNumber(usage.refunded);
    el.uUsageCredits.textContent = formatNumber(usage.credits);
    el.uUsageInput.textContent = formatNumber(usage.input_tokens);
    el.uUsageOutput.textContent = formatNumber(usage.output_tokens);

    clearNode(el.userPurchasesBody);
    var purchases = Array.isArray(data.purchases) ? data.purchases : [];
    if (!purchases.length) {
      var pEmpty = doc.createElement('tr');
      var pTd = makeEl('td', '', 'No purchases.');
      pTd.setAttribute('colspan', '4');
      pEmpty.appendChild(pTd);
      el.userPurchasesBody.appendChild(pEmpty);
    } else {
      purchases.forEach(function (p) {
        var tr = doc.createElement('tr');
        var dTd = makeEl('td', '', formatDate(p.created_at));
        dTd.setAttribute('data-label', 'Date');
        var pTd = makeEl('td', '', p.pack_id || '–');
        pTd.setAttribute('data-label', 'Pack');
        var aTd = makeEl('td', 'num', formatInr(p.amount_paise));
        aTd.setAttribute('data-label', 'Amount');
        var sTd = makeEl('td', '', p.status || '–');
        sTd.setAttribute('data-label', 'Status');
        tr.appendChild(dTd);
        tr.appendChild(pTd);
        tr.appendChild(aTd);
        tr.appendChild(sTd);
        el.userPurchasesBody.appendChild(tr);
      });
    }

    clearNode(el.userPasses);
    var passes = Array.isArray(data.passes) ? data.passes : [];
    el.userPassesCard.hidden = !passes.length;
    passes.forEach(function (p) {
      el.userPasses.appendChild(makeEl('li', 'admin-domain-item', userPassLine(p)));
    });

    clearNode(el.userLedgerBody);
    var ledger = Array.isArray(data.ledger) ? data.ledger : [];
    if (!ledger.length) {
      var lEmpty = doc.createElement('tr');
      var lTd = makeEl('td', '', 'No ledger entries.');
      lTd.setAttribute('colspan', '4');
      lEmpty.appendChild(lTd);
      el.userLedgerBody.appendChild(lEmpty);
    } else {
      ledger.forEach(function (entry) {
        var tr = doc.createElement('tr');
        var d = Number(entry.delta) || 0;
        var deltaText = (d > 0 ? '+' : '') + formatNumber(d);
        var dtTd = makeEl('td', '', formatDate(entry.created_at));
        dtTd.setAttribute('data-label', 'Date');
        var dlTd = makeEl('td', 'num', deltaText);
        dlTd.setAttribute('data-label', 'Delta');
        var rTd = makeEl('td', '', entry.reason || '–');
        rTd.setAttribute('data-label', 'Reason');
        var rfTd = makeEl('td', 'admin-mono', entry.ref || '–');
        rfTd.setAttribute('data-label', 'Ref');
        tr.appendChild(dtTd);
        tr.appendChild(dlTd);
        tr.appendChild(rTd);
        tr.appendChild(rfTd);
        el.userLedgerBody.appendChild(tr);
      });
    }
  }

  function loadUser(query) {
    var qs = query.user_id
      ? 'view=user&user_id=' + encodeURIComponent(query.user_id)
      : 'view=user&email=' + encodeURIComponent(query.email);
    auth.busy(el.userSearchBtn, true, 'Searching…');
    setStatus(el.userMsg, '');
    return adminGet(qs).then(function (res) {
      auth.busy(el.userSearchBtn, false);
      if (!res) return null;
      if (res.status === 404) {
        if (el.userDetail) el.userDetail.hidden = true;
        state.currentUser = null;
        setStatus(el.userMsg, 'No user found with that email.', true);
        return null;
      }
      if (!res.ok) {
        setStatus(el.userMsg, apiErrorMessage(res, 'Could not load user.'), true);
        return null;
      }
      renderUser(res.data);
      return res.data;
    });
  }

  /* ---------- Email blocklist ---------- */

  function renderDomains(domains) {
    state.domains = Array.isArray(domains) ? domains.slice() : [];
    if (el.domainsCount) el.domainsCount.textContent = formatNumber(state.domains.length);
    clearNode(el.domainsList);
    if (!state.domains.length) {
      el.domainsList.appendChild(makeEl('li', 'admin-help', 'No blocked domains.'));
      return;
    }
    state.domains.forEach(function (domain) {
      var li = makeEl('li', 'admin-domain-item');
      li.appendChild(makeEl('span', 'admin-mono', domain));
      var btn = makeEl('button', 'btn btn--outline btn--sm', 'Remove');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Remove ' + domain);
      btn.addEventListener('click', function () {
        auth.busy(btn, true, 'Removing…');
        adminPost({ action: 'remove_domain', domain: domain }).then(function (res) {
          auth.busy(btn, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(el.domainMsg, apiErrorMessage(res, 'Could not remove domain.'), true);
            return;
          }
          renderDomains(res.data && res.data.domains);
          setStatus(el.domainMsg, 'Removed ' + domain + '.');
        });
      });
      li.appendChild(btn);
      el.domainsList.appendChild(li);
    });
  }

  function loadDomains() {
    setStatus(el.domainMsg, 'Loading domains…');
    return adminGet('view=domains').then(function (res) {
      if (!res) return null;
      if (!res.ok) {
        setStatus(el.domainMsg, apiErrorMessage(res, 'Could not load domains.'), true);
        return null;
      }
      setStatus(el.domainMsg, '');
      renderDomains(res.data && res.data.domains);
      return res.data;
    });
  }

  /* ---------- Packs ---------- */

  function renderPacks(packs) {
    state.packs = Array.isArray(packs) ? packs.slice() : [];
    clearNode(el.packsList);
    if (!state.packs.length) {
      el.packsList.appendChild(makeEl('p', 'admin-help', 'No packs found.'));
      return;
    }

    state.packs.forEach(function (pack) {
      var card = makeEl('div', 'card admin-form-card admin-pack-card');
      card.setAttribute('data-pack-card', pack.id);
      card.appendChild(makeEl('p', 'card-label', pack.id));

      var form = doc.createElement('form');
      form.noValidate = true;
      form.className = 'admin-stack';

      var creditsField = doc.createElement('div');
      var creditsLabel = makeEl('label', 'acct-label', 'Credits (1–100,000)');
      creditsLabel.setAttribute('for', 'pack-credits-' + pack.id);
      var creditsInput = doc.createElement('input');
      creditsInput.className = 'acct-input';
      creditsInput.id = 'pack-credits-' + pack.id;
      creditsInput.type = 'number';
      creditsInput.min = '1';
      creditsInput.max = '100000';
      creditsInput.step = '1';
      creditsInput.value = String(pack.credits);
      creditsInput.setAttribute('data-pack-credits', pack.id);
      creditsField.appendChild(creditsLabel);
      creditsField.appendChild(creditsInput);
      form.appendChild(creditsField);

      var priceField = doc.createElement('div');
      var priceLabel = makeEl('label', 'acct-label', 'Price in ₹ (sent as paise)');
      priceLabel.setAttribute('for', 'pack-price-' + pack.id);
      var priceInput = doc.createElement('input');
      priceInput.className = 'acct-input';
      priceInput.id = 'pack-price-' + pack.id;
      priceInput.type = 'number';
      priceInput.min = '1';
      priceInput.max = '100000';
      priceInput.step = '0.01';
      priceInput.value = (pack.amount_paise / 100).toFixed(pack.amount_paise % 100 ? 2 : 0);
      priceInput.setAttribute('data-pack-rupees', pack.id);
      priceField.appendChild(priceLabel);
      priceField.appendChild(priceInput);
      form.appendChild(priceField);

      var activeWrap = makeEl('label', 'admin-check');
      var activeInput = doc.createElement('input');
      activeInput.type = 'checkbox';
      activeInput.checked = pack.active === true;
      activeInput.setAttribute('data-pack-active', pack.id);
      activeWrap.appendChild(activeInput);
      activeWrap.appendChild(makeEl('span', '', 'Active (visible on site)'));
      form.appendChild(activeWrap);

      var saveBtn = makeEl('button', 'btn btn--primary btn--sm', 'Save pack');
      saveBtn.type = 'submit';
      saveBtn.setAttribute('data-pack-save', pack.id);
      form.appendChild(saveBtn);

      var confirmBox = makeEl('div', 'admin-confirm');
      confirmBox.hidden = true;
      confirmBox.setAttribute('data-pack-confirm', pack.id);
      var confirmText = makeEl('p', '', '');
      var confirmActions = makeEl('div', 'acct-row');
      var yesBtn = makeEl('button', 'btn btn--primary btn--sm', 'Confirm update');
      yesBtn.type = 'button';
      yesBtn.setAttribute('data-pack-confirm-yes', pack.id);
      var cancelBtn = makeEl('button', 'btn btn--ghost btn--sm', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('data-pack-confirm-cancel', pack.id);
      confirmActions.appendChild(yesBtn);
      confirmActions.appendChild(cancelBtn);
      confirmBox.appendChild(confirmText);
      confirmBox.appendChild(confirmActions);

      var packMsg = makeEl('p', 'acct-msg', '');
      packMsg.setAttribute('aria-live', 'polite');

      var pending = null;

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        setStatus(packMsg, '');
        var cNum = Number(String(creditsInput.value || '').trim());
        if (!Number.isInteger(cNum) || cNum < 1 || cNum > 100000) {
          setStatus(packMsg, 'Credits must be a whole number between 1 and 100,000.', true);
          return;
        }
        var paise = rupeesToPaise(priceInput.value);
        if (paise === null) {
          setStatus(packMsg, 'Price must be between ₹1 and ₹1,00,000 (whole paise).', true);
          return;
        }
        var nextActive = !!activeInput.checked;
        if (cNum === pack.credits && paise === pack.amount_paise && nextActive === (pack.active === true)) {
          setStatus(packMsg, 'No changes to save.');
          return;
        }
        pending = { action: 'update_pack', id: pack.id, credits: cNum, amount_paise: paise, active: nextActive };
        confirmText.textContent = 'Update ' + pack.id + ': ' + formatNumber(cNum) + ' credits, ' +
          formatInr(paise) + ' (' + formatNumber(paise) + ' paise), ' + (nextActive ? 'active' : 'inactive') + '?';
        confirmBox.hidden = false;
      });

      cancelBtn.addEventListener('click', function () {
        pending = null;
        confirmBox.hidden = true;
      });

      yesBtn.addEventListener('click', function () {
        if (!pending) return;
        var payload = pending;
        auth.busy(yesBtn, true, 'Updating…');
        adminPost(payload).then(function (res) {
          auth.busy(yesBtn, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(packMsg, apiErrorMessage(res, 'Could not update pack.'), true);
            return;
          }
          confirmBox.hidden = true;
          pending = null;
          renderPacks(res.data && res.data.packs);
          setStatus(el.packsMsg, 'Updated pack ' + payload.id + '.');
        });
      });

      card.appendChild(form);
      card.appendChild(confirmBox);
      card.appendChild(packMsg);
      el.packsList.appendChild(card);
    });
  }

  /* ---------- Interview Pass ---------- */

  // One number field of a pass card; returns its input.
  function passField(form, pass, name, label, value, max, step) {
    var id = 'pass-' + name + '-' + pass.id;
    var field = doc.createElement('div');
    var labelEl = makeEl('label', 'acct-label', label);
    labelEl.setAttribute('for', id);
    var input = doc.createElement('input');
    input.className = 'acct-input';
    input.id = id;
    input.type = 'number';
    input.min = '1';
    input.max = String(max);
    input.step = step;
    input.value = String(value);
    input.setAttribute('data-pass-' + name, pass.id);
    field.appendChild(labelEl);
    field.appendChild(input);
    form.appendChild(field);
    return input;
  }

  // The passes from view=packs or update_pass; an older server sends none, and nothing shows.
  function renderPasses(passes) {
    if (!el.passesList) return;
    clearNode(el.passesList);
    var rows = Array.isArray(passes) ? passes : [];
    el.passesSection.hidden = !rows.length;

    rows.forEach(function (pass) {
      var card = makeEl('div', 'card admin-form-card admin-pack-card');
      card.setAttribute('data-pass-card', pass.id);
      card.appendChild(makeEl('p', 'card-label', pass.id));

      var form = doc.createElement('form');
      form.noValidate = true;
      form.className = 'admin-stack';
      var questionsInput = passField(form, pass, 'questions', 'Questions (1–10,000)', pass.questions, 10000, '1');
      var hoursInput = passField(form, pass, 'hours', 'Hours (1–720)', pass.hours, 720, '1');
      var priceInput = passField(form, pass, 'rupees', 'Price in ₹ (sent as paise)',
        (pass.amount_paise / 100).toFixed(pass.amount_paise % 100 ? 2 : 0), 100000, '0.01');

      var activeWrap = makeEl('label', 'admin-check');
      var activeInput = doc.createElement('input');
      activeInput.type = 'checkbox';
      activeInput.checked = pass.active === true;
      activeInput.setAttribute('data-pass-active', pass.id);
      activeWrap.appendChild(activeInput);
      activeWrap.appendChild(makeEl('span', '', 'Active (on sale)'));
      form.appendChild(activeWrap);
      form.appendChild(makeEl('p', 'admin-help', 'Changes count for passes bought from now on. Passes already bought keep their questions and hours.'));

      var saveBtn = makeEl('button', 'btn btn--primary btn--sm', 'Save pass');
      saveBtn.type = 'submit';
      saveBtn.setAttribute('data-pass-save', pass.id);
      form.appendChild(saveBtn);

      var confirmBox = makeEl('div', 'admin-confirm');
      confirmBox.hidden = true;
      confirmBox.setAttribute('data-pass-confirm', pass.id);
      var confirmText = makeEl('p', '', '');
      var confirmActions = makeEl('div', 'acct-row');
      var yesBtn = makeEl('button', 'btn btn--primary btn--sm', 'Confirm update');
      yesBtn.type = 'button';
      yesBtn.setAttribute('data-pass-confirm-yes', pass.id);
      var cancelBtn = makeEl('button', 'btn btn--ghost btn--sm', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.setAttribute('data-pass-confirm-cancel', pass.id);
      confirmActions.appendChild(yesBtn);
      confirmActions.appendChild(cancelBtn);
      confirmBox.appendChild(confirmText);
      confirmBox.appendChild(confirmActions);

      var passMsg = makeEl('p', 'acct-msg', '');
      passMsg.setAttribute('aria-live', 'polite');

      var pending = null;

      // Closes the confirmation: what it asked about no longer matches the form.
      function closeConfirm() {
        pending = null;
        confirmBox.hidden = true;
      }

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        closeConfirm();
        setStatus(passMsg, '');
        var questions = Number(String(questionsInput.value || '').trim());
        if (!Number.isInteger(questions) || questions < 1 || questions > 10000) {
          setStatus(passMsg, 'Questions must be a whole number between 1 and 10,000.', true);
          return;
        }
        var hours = Number(String(hoursInput.value || '').trim());
        if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
          setStatus(passMsg, 'Hours must be a whole number between 1 and 720.', true);
          return;
        }
        var paise = rupeesToPaise(priceInput.value);
        if (paise === null) {
          setStatus(passMsg, 'Price must be between ₹1 and ₹1,00,000 (whole paise).', true);
          return;
        }
        var nextActive = !!activeInput.checked;
        if (questions === pass.questions && hours === pass.hours && paise === pass.amount_paise && nextActive === (pass.active === true)) {
          setStatus(passMsg, 'No changes to save.');
          return;
        }
        pending = { action: 'update_pass', id: pass.id, questions: questions, hours: hours, amount_paise: paise, active: nextActive };
        confirmText.textContent = 'Update ' + pass.id + ': ' + formatNumber(questions) + ' questions, ' + formatNumber(hours) + ' hours, ' +
          formatInr(paise) + ' (' + formatNumber(paise) + ' paise), ' + (nextActive ? 'on sale' : 'not on sale') + '?';
        confirmBox.hidden = false;
      });

      cancelBtn.addEventListener('click', closeConfirm);

      yesBtn.addEventListener('click', function () {
        if (!pending) return;
        var payload = pending;
        auth.busy(yesBtn, true, 'Updating…');
        adminPost(payload).then(function (res) {
          auth.busy(yesBtn, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(passMsg, apiErrorMessage(res, 'Could not update the pass.'), true);
            return;
          }
          closeConfirm();
          renderPasses(res.data && res.data.passes);
          setStatus(el.packsMsg, 'Updated ' + payload.id + '.');
        });
      });

      card.appendChild(form);
      card.appendChild(confirmBox);
      card.appendChild(passMsg);
      el.passesList.appendChild(card);
    });
  }

  function loadPacks() {
    auth.busy(el.packsRefresh, true, 'Refreshing…');
    setStatus(el.packsMsg, '');
    return adminGet('view=packs').then(function (res) {
      auth.busy(el.packsRefresh, false);
      if (!res) return null;
      if (!res.ok) {
        setStatus(el.packsMsg, apiErrorMessage(res, 'Could not load packs.'), true);
        return null;
      }
      renderPacks(res.data && res.data.packs);
      renderPasses(res.data && res.data.passes);
      return res.data;
    });
  }

  /* ---------- Audit log ---------- */

  function renderAudit(entries) {
    clearNode(el.auditBody);
    var rows = Array.isArray(entries) ? entries : [];
    if (!rows.length) {
      var tr = doc.createElement('tr');
      var td = makeEl('td', '', 'No audit entries yet.');
      td.setAttribute('colspan', '5');
      tr.appendChild(td);
      el.auditBody.appendChild(tr);
      return;
    }
    rows.forEach(function (entry) {
      var tr = doc.createElement('tr');
      var tTd = makeEl('td', '', formatDate(entry.at));
      tTd.setAttribute('data-label', 'Time');
      var aTd = makeEl('td', '', entry.admin_email || '–');
      aTd.setAttribute('data-label', 'Admin');
      var acTd = makeEl('td', 'admin-mono', entry.action || '–');
      acTd.setAttribute('data-label', 'Action');
      var tgTd = makeEl('td', 'admin-mono', entry.target || '–');
      tgTd.setAttribute('data-label', 'Target');
      var detailsText = entry.details == null ? '–' : typeof entry.details === 'string' ? entry.details : JSON.stringify(entry.details);
      var dTd = makeEl('td', 'admin-mono admin-wrap-cell', detailsText);
      dTd.setAttribute('data-label', 'Details');
      tr.appendChild(tTd);
      tr.appendChild(aTd);
      tr.appendChild(acTd);
      tr.appendChild(tgTd);
      tr.appendChild(dTd);
      el.auditBody.appendChild(tr);
    });
  }

  function loadAudit() {
    auth.busy(el.auditRefresh, true, 'Refreshing…');
    setStatus(el.auditMsg, '');
    return adminGet('view=audit').then(function (res) {
      auth.busy(el.auditRefresh, false);
      if (!res) return null;
      if (!res.ok) {
        setStatus(el.auditMsg, apiErrorMessage(res, 'Could not load audit log.'), true);
        return null;
      }
      renderAudit(res.data && res.data.entries);
      return res.data;
    });
  }

  /* ---------- Second factor (TOTP) ---------- */

  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function authMessage(res, fallback) {
    if (res.status === 0) return 'Can’t reach Cuewell right now. Check your connection and try again.';
    var body = res.data || {};
    var msg = body.msg || body.message || body.error_description;
    return typeof msg === 'string' && msg && msg.length <= 200 ? msg : fallback;
  }

  // Clears the enrollment secret and the code from the page.
  function clearMfaSecrets() {
    if (el.mfaSecret) el.mfaSecret.textContent = '';
    if (el.mfaQr) {
      el.mfaQr.removeAttribute('src');
      el.mfaQr.hidden = true;
    }
    if (el.mfaSetup) el.mfaSetup.hidden = true;
    if (el.mfaCode) el.mfaCode.value = '';
  }

  function endMfa(ok) {
    var resolve = mfa.resolve;
    mfa.pending = null;
    mfa.resolve = null;
    mfa.factorId = null;
    mfa.verifying = false;
    clearMfaSecrets();
    if (resolve) resolve(ok);
  }

  // Resolves to true once a code is verified (the session is then at aal2),
  // or false when the admin signs out instead.
  function requireMfa() {
    if (mfa.pending) return mfa.pending;
    mfa.pending = new Promise(function (resolve) { mfa.resolve = resolve; });
    mfa.returnTo = state.view === 'dashboard' ? 'dashboard' : null;
    stopOverviewTimer();
    showView('mfa');
    prepareMfa();
    return mfa.pending;
  }

  function mfaFailed(text) {
    setStatus(el.mfaMsg, text, true);
    if (el.mfaRetry) el.mfaRetry.hidden = false;
  }

  // Finds a verified TOTP factor; with none, enrolls one and shows its QR code and key.
  function prepareMfa() {
    clearMfaSecrets();
    mfa.factorId = null;
    if (el.mfaRetry) el.mfaRetry.hidden = true;
    if (el.mfaTitle) el.mfaTitle.textContent = 'Enter your authenticator code';
    setStatus(el.mfaMsg, 'Checking your sign-in…');
    return auth.authed('/auth/v1/user').then(function (res) {
      if (res.signedOut || !mfa.pending) return;
      if (!res.ok) {
        mfaFailed(authMessage(res, 'Couldn’t check your sign-in. Try again.'));
        return;
      }
      var factors = res.data && Array.isArray(res.data.factors) ? res.data.factors : [];
      var verified = factors.filter(function (f) {
        return f && f.factor_type === 'totp' && f.status === 'verified' && typeof f.id === 'string' && UUID_RE.test(f.id);
      })[0];
      if (verified) {
        mfa.factorId = verified.id;
        setStatus(el.mfaMsg, '');
        auth.focus(el.mfaCode);
        return;
      }
      return enrollTotp();
    });
  }

  function enrollTotp() {
    if (el.mfaTitle) el.mfaTitle.textContent = 'Set up an authenticator app';
    // A unique name: an unfinished enrollment keeps its name until it expires.
    var name = 'Cuewell admin ' + new Date().toISOString().replace('T', ' ').slice(0, 19);
    return auth.authed('/auth/v1/factors', { method: 'POST', body: { factor_type: 'totp', friendly_name: name } }).then(function (res) {
      if (res.signedOut || !mfa.pending) return;
      var data = res.data || {};
      var totp = data.totp || {};
      if (!res.ok || typeof data.id !== 'string' || !UUID_RE.test(data.id) || typeof totp.secret !== 'string' || !totp.secret) {
        mfaFailed(res.ok ? 'Couldn’t set up the authenticator app. Try again.' : authMessage(res, 'Couldn’t set up the authenticator app. Try again.'));
        return;
      }
      mfa.factorId = data.id;
      var src = qrImageSrc(totp.qr_code);
      if (el.mfaQr && src) {
        el.mfaQr.setAttribute('src', src);
        el.mfaQr.hidden = false;
      }
      if (el.mfaSecret) el.mfaSecret.textContent = totp.secret;
      if (el.mfaSetup) el.mfaSetup.hidden = false;
      setStatus(el.mfaMsg, '');
      auth.focus(el.mfaCode);
    });
  }

  function verifyMfaCode() {
    if (!mfa.pending || mfa.verifying) return;
    var code = authLib.codeDigits(el.mfaCode && el.mfaCode.value);
    if (el.mfaCode) el.mfaCode.value = code;
    if (code.length !== 6) {
      setStatus(el.mfaMsg, 'Enter the 6 digits from your authenticator app.', true);
      auth.focus(el.mfaCode);
      return;
    }
    if (!mfa.factorId) {
      setStatus(el.mfaMsg, 'Wait a moment, then try again.', true);
      return;
    }
    var path = '/auth/v1/factors/' + encodeURIComponent(mfa.factorId);
    mfa.verifying = true;
    auth.busy(el.mfaVerify, true, 'Checking…');
    setStatus(el.mfaMsg, '');
    auth.authed(path + '/challenge', { method: 'POST', body: {} }).then(function (res) {
      var challengeId = res.ok && res.data && res.data.id;
      if (res.signedOut || !res.ok || typeof challengeId !== 'string') return { challenge: res };
      return auth.authed(path + '/verify', { method: 'POST', body: { challenge_id: challengeId, code: code } })
        .then(function (verify) { return { verify: verify }; });
    }).then(function (out) {
      mfa.verifying = false;
      auth.busy(el.mfaVerify, false);
      var res = out.verify || out.challenge;
      if (res.signedOut || !mfa.pending) return;
      if (out.verify && res.ok && auth.adoptSession(res.data)) {
        if (mfa.returnTo) showView(mfa.returnTo);
        else setStatus(el.mfaMsg, 'Verified. Loading…');
        endMfa(true);
        scheduleOverviewTimer();
        return;
      }
      if (el.mfaCode) el.mfaCode.value = '';
      auth.focus(el.mfaCode);
      if (out.verify && res.status === 422) {
        setStatus(el.mfaMsg, 'That code didn’t work. Enter the newest code from your authenticator app.', true);
        return;
      }
      setStatus(el.mfaMsg, authMessage(res, 'Couldn’t check the code. Try again.'), true);
    });
  }

  /* ---------- Tabs & wiring ---------- */

  function selectPanel(tabName) {
    state.activeTab = tabName;
    el.tabs.forEach(function (btn) {
      var active = btn.getAttribute('data-tab') === tabName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.setAttribute('tabindex', active ? '0' : '-1');
    });
    el.panels.forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-panel') !== tabName;
    });
  }

  function switchTab(tabName) {
    selectPanel(tabName);
    var tab = $('[data-tab="' + tabName + '"]');
    auth.focus(tab);
    if (tab.scrollIntoView) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (root.scrollTo) root.scrollTo({ top: 0, behavior: 'instant' });
    if (tabName === 'overview') {
      scheduleOverviewTimer();
      loadOverview({ silent: false });
    } else {
      stopOverviewTimer();
      if (tabName === 'payments') loadPaymentEvents();
      else if (tabName === 'limits') loadSettings();
      else if (tabName === 'site') loadSite();
      else if (tabName === 'domains') loadDomains();
      else if (tabName === 'packs') loadPacks();
      else if (tabName === 'audit') loadAudit();
    }
  }

  function enterAdmin(freshSignIn) {
    setStatus(el.adminStatus, 'Loading overview…');
    adminGet('view=overview').then(function (res) {
      if (!res) return;
      if (!res.ok) {
        state.isAdmin = true;
        showView('dashboard');
        setStatus(el.adminStatus, apiErrorMessage(res, 'Could not load overview.'), true);
        return;
      }
      state.isAdmin = true;
      state.lastOverviewAt = Date.now();
      showView('dashboard');
      setStatus(el.adminStatus, '');
      renderOverview(res.data);
      scheduleOverviewTimer();
      if (freshSignIn) auth.focus(el.adminTitle);
    });
  }

  function bindEvents() {
    if (el.forbiddenSignOut) {
      el.forbiddenSignOut.addEventListener('click', function () { auth.signOut(); });
    }
    if (el.mfaSignOut) {
      el.mfaSignOut.addEventListener('click', function () { auth.signOut(); });
    }
    if (el.mfaRetry) {
      el.mfaRetry.addEventListener('click', function () { if (mfa.pending) prepareMfa(); });
    }
    if (el.mfaForm) {
      el.mfaForm.addEventListener('submit', function (e) {
        e.preventDefault();
        verifyMfaCode();
      });
    }
    if (el.paymentEventsOpen) {
      el.paymentEventsOpen.addEventListener('click', function () { switchTab('payments'); });
    }
    if (el.paymentEventsClose) {
      el.paymentEventsClose.addEventListener('click', function () {
        el.paymentEvents.hidden = true;
        clearNode(el.paymentEventsBody);
        setStatus(el.paymentEventsMsg, '');
        switchTab('overview');
      });
    }
    if (el.adminSignOut) {
      el.adminSignOut.addEventListener('click', function () { auth.signOut(); });
    }
    el.tabs.forEach(function (btn, index) {
      btn.addEventListener('keydown', function (event) {
        var next = adjacentIndex(event, index, el.tabs.length);
        if (next === null) return;
        event.preventDefault();
        auth.focus(el.tabs[next]);
      });
      btn.addEventListener('click', function () {
        var tab = btn.getAttribute('data-tab');
        if (tab) switchTab(tab);
      });
    });

    if (el.overviewRefresh) {
      el.overviewRefresh.addEventListener('click', function () { loadOverview({ silent: false }); });
    }

    doc.addEventListener('visibilitychange', function () {
      if (!state.isAdmin) return;
      if (doc.visibilityState === 'visible' && state.activeTab === 'overview') {
        scheduleOverviewTimer();
      } else {
        stopOverviewTimer();
      }
    });

    if (el.killToggle) {
      el.killToggle.addEventListener('click', function () {
        if (!state.loadedSettings) return;
        var nextOn = state.loadedSettings.proxy_enabled !== true;
        el.killConfirmText.textContent = nextOn
          ? 'Turn AI proxy ON? Users will immediately be able to make AI requests.'
          : 'Turn AI proxy OFF? All AI proxy requests will fail with 503 until turned back on.';
        el.killConfirm.hidden = false;
      });
    }
    if (el.killConfirmCancel) {
      el.killConfirmCancel.addEventListener('click', function () { el.killConfirm.hidden = true; });
    }
    if (el.killConfirmYes) {
      el.killConfirmYes.addEventListener('click', function () {
        if (!state.loadedSettings) return;
        var nextOn = state.loadedSettings.proxy_enabled !== true;
        auth.busy(el.killConfirmYes, true, 'Updating…');
        adminPost({ action: 'update_settings', settings: { proxy_enabled: nextOn } }).then(function (res) {
          auth.busy(el.killConfirmYes, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(el.limitsMsg, apiErrorMessage(res, 'Could not toggle AI proxy.'), true);
            return;
          }
          el.killConfirm.hidden = true;
          var nextSettings = (res.data && res.data.settings) || Object.assign({}, state.loadedSettings, { proxy_enabled: nextOn });
          renderSettings(nextSettings);
          setStatus(el.limitsMsg, nextOn ? 'AI proxy turned ON.' : 'AI proxy turned OFF.');
        });
      });
    }

    if (el.siteForm) {
      el.siteForm.addEventListener('submit', function (e) {
        e.preventDefault();
        saveSite();
      });
      el.siteReset.addEventListener('click', function () {
        if (state.loadedSite) renderSite(state.loadedSite);
        setStatus(el.siteMsg, '');
      });
    }

    if (el.limitsForm) {
      el.limitsForm.addEventListener('submit', function (e) {
        e.preventDefault();
        saveLimits();
      });
    }
    if (el.limitsReset) {
      el.limitsReset.addEventListener('click', function () {
        if (state.loadedSettings) renderSettings(state.loadedSettings);
        setStatus(el.limitsMsg, '');
      });
    }

    if (el.userSearchForm) {
      el.userSearchForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var email = String((el.userSearchInput && el.userSearchInput.value) || '').trim();
        if (!EMAIL_RE.test(email)) {
          setStatus(el.userMsg, 'Enter a valid email address.', true);
          return;
        }
        loadUser({ email: email });
      });
    }

    if (el.userBlockBtn) {
      el.userBlockBtn.addEventListener('click', function () {
        if (!state.currentUser) return;
        var nextBlocked = !state.currentUser.blocked;
        el.userBlockConfirmText.textContent = nextBlocked
          ? 'Block ' + (state.currentUser.email || state.currentUser.user_id) + '? They will get 403 on proxy, claim, and checkout.'
          : 'Unblock ' + (state.currentUser.email || state.currentUser.user_id) + '?';
        el.userBlockConfirm.hidden = false;
      });
    }
    if (el.userBlockCancel) {
      el.userBlockCancel.addEventListener('click', function () { el.userBlockConfirm.hidden = true; });
    }
    if (el.userBlockYes) {
      el.userBlockYes.addEventListener('click', function () {
        if (!state.currentUser) return;
        var targetUser = state.currentUser;
        var nextBlocked = !targetUser.blocked;
        auth.busy(el.userBlockYes, true, 'Updating…');
        adminPost({ action: 'set_blocked', user_id: targetUser.user_id, blocked: nextBlocked }).then(function (res) {
          auth.busy(el.userBlockYes, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(el.userMsg, apiErrorMessage(res, 'Could not update block status.'), true);
            return;
          }
          el.userBlockConfirm.hidden = true;
          targetUser.blocked = !!(res.data && res.data.blocked);
          el.uStatus.textContent = targetUser.blocked ? 'Blocked' : 'Active';
          el.uStatus.classList.toggle('is-alert', targetUser.blocked);
          renderBlockAction(targetUser.blocked);
          setStatus(el.userMsg, targetUser.blocked ? 'User blocked.' : 'User unblocked.');
        });
      });
    }

    if (el.adjustForm) {
      el.adjustForm.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!state.currentUser) return;
        setStatus(el.adjustMsg, '');
        var check = validateCreditAdjustment(el.adjustDelta.value, el.adjustNote.value);
        if (!check.ok) {
          setStatus(el.adjustMsg, check.error, true);
          return;
        }
        var before = Number(state.currentUser.credits) || 0;
        var after = Math.max(0, before + check.delta);
        var requestId = newRequestId();
        if (!requestId) {
          setStatus(el.adjustMsg, 'This browser cannot make a safe request id. Use a current browser.', true);
          return;
        }
        state.pendingAdjust = {
          user_id: state.currentUser.user_id, delta: check.delta, note: check.note,
          idempotency_key: requestId
        };
        el.adjustYes.classList.toggle('is-danger', check.delta < 0);
        el.adjustDeltaPreview.classList.toggle('is-alert', check.delta < 0);
        el.adjustBefore.textContent = formatNumber(before);
        el.adjustAfter.textContent = formatNumber(after);
        el.adjustDeltaPreview.textContent = (check.delta > 0 ? '+' : '') + formatNumber(check.delta) +
          (before + check.delta < 0 ? ' (clamped at 0)' : '');
        el.adjustNotePreview.textContent = 'Note: ' + check.note;
        el.adjustConfirm.hidden = false;
      });
    }
    if (el.adjustCancel) {
      el.adjustCancel.addEventListener('click', function () {
        state.pendingAdjust = null;
        el.adjustConfirm.hidden = true;
      });
    }
    if (el.adjustYes) {
      el.adjustYes.addEventListener('click', function () {
        if (!state.pendingAdjust) return;
        var payload = Object.assign({ action: 'adjust_credits' }, state.pendingAdjust);
        auth.busy(el.adjustYes, true, 'Applying…');
        adminPost(payload).then(function (res) {
          auth.busy(el.adjustYes, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(el.adjustMsg, apiErrorMessage(res, 'Could not adjust credits.'), true);
            return;
          }
          el.adjustConfirm.hidden = true;
          state.pendingAdjust = null;
          el.adjustDelta.value = '';
          el.adjustNote.value = '';
          var applied = res.data && res.data.applied_delta;
          var newBal = res.data && res.data.credits;
          setStatus(el.adjustMsg, 'Applied ' + (applied > 0 ? '+' : '') + formatNumber(applied) + ' credits. Balance: ' + formatNumber(newBal) + '.');
          loadUser({ user_id: payload.user_id });
        });
      });
    }

    if (el.domainForm) {
      el.domainForm.addEventListener('submit', function (e) {
        e.preventDefault();
        setStatus(el.domainMsg, '');
        var domain = normalizeDomain(el.domainInput && el.domainInput.value);
        if (!isValidDomain(domain)) {
          setStatus(el.domainMsg, 'Enter a valid hostname (e.g. mailinator.com), up to 253 characters.', true);
          return;
        }
        auth.busy(el.domainAdd, true, 'Adding…');
        adminPost({ action: 'add_domain', domain: domain }).then(function (res) {
          auth.busy(el.domainAdd, false);
          if (!res) return;
          if (!res.ok) {
            setStatus(el.domainMsg, apiErrorMessage(res, 'Could not add domain.'), true);
            return;
          }
          el.domainInput.value = '';
          renderDomains(res.data && res.data.domains);
          setStatus(el.domainMsg, 'Added ' + domain + '.');
        });
      });
    }

    if (el.packsRefresh) {
      el.packsRefresh.addEventListener('click', function () { loadPacks(); });
    }
    if (el.auditRefresh) {
      el.auditRefresh.addEventListener('click', function () { loadAudit(); });
    }
  }

  function init() {
    buildLimitsForm();
    bindEvents();
    dropOldAdminSession();
    auth.init();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(this);
