/*
 * Cuewell credits on the landing page: live pack prices in #pricing, the
 * Interview Pass while it is on sale, and the header link that reads "Account" once you have signed in on this browser.
 *
 * The static packs in index.html are the fallback: they stay as they are if
 * the request fails or returns anything unexpected. Remote values are written
 * with textContent only.
 *
 * The pass has no fallback: its card stays hidden unless the server lists it.
 */
(function (root) {
  'use strict';

  var SESSION_KEY = 'cuewell.cloud.session'; // written by account/account.js
  var PACK_ID = /^[a-z0-9_-]{1,32}$/;
  var MAX_PACKS = 6;
  var TIMEOUT_MS = 8000;

  /* ---------- Formatting (pure, unit-tested) ---------- */

  // 14900 -> "₹149", 149 -> "₹1.49", 100 -> "₹1.00".
  function rupees(paise, decimals) {
    var value = paise / 100;
    var d = decimals == null ? (paise % 100 ? 2 : 0) : decimals;
    return '\u20B9' + value.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  // The price of a 1-credit question, rounded to the paisa.
  function perQuestion(pack) {
    return rupees(Math.round(pack.amount_paise / pack.credits), 2);
  }

  function packName(id) {
    var words = id.replace(/[_-]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  function isCount(n) { return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 10000000; }

  // Only well-formed packs; null when there is nothing usable.
  function validPacks(list) {
    if (!Array.isArray(list) || !list.length || list.length > MAX_PACKS) return null;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || typeof p.id !== 'string' || !PACK_ID.test(p.id) || !isCount(p.credits) || !isCount(p.amount_paise)) return null;
      out.push({ id: p.id, credits: p.credits, amount_paise: p.amount_paise });
    }
    return out;
  }

  // The Interview Pass to offer: the first well-formed one, or null when none is on sale.
  function passOffer(list) {
    if (!Array.isArray(list)) return null;
    return list.filter(function (p) {
      return !!p && typeof p.id === 'string' && PACK_ID.test(p.id) && isCount(p.questions) && isCount(p.hours) &&
        isCount(p.start_within_days) && isCount(p.amount_paise);
    })[0] || null;
  }

  function counted(n, one, many) {
    return n.toLocaleString('en-IN') + ' ' + (n === 1 ? one : many);
  }

  // What the pass card says, by field.
  function passFields(pass) {
    return {
      price: rupees(pass.amount_paise),
      size: counted(pass.questions, 'question', 'questions') + ' in ' + counted(pass.hours, 'hour', 'hours'),
      start: 'The ' + counted(pass.hours, 'hour starts', 'hours start') + ' by themselves with your first question.',
      by: 'Ask it within ' + counted(pass.start_within_days, 'day', 'days') + ' of buying: a pass not started by then is lost.'
    };
  }

  // The switches from site_home_public(), or null when the answer is not usable.
  // Only a clear `false` hides a section. An offer needs a text and an end ahead of `now`.
  function homeSwitches(data, now) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    var offer = data.offer;
    var ends = offer && typeof offer === 'object' ? Date.parse(offer.ends_at) : NaN;
    var usable = ends > now && typeof offer.text === 'string' && !!offer.text.trim();
    return {
      hidden: ['rounds', 'compare', 'creators'].filter(function (name) { return data[name] === false; }),
      offer: usable ? { text: offer.text, code: typeof offer.code === 'string' ? offer.code : '', ends: ends } : null
    };
  }

  // 183906 seconds -> "2d 03h 05m 06s".
  function timeLeft(seconds) {
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return Math.floor(seconds / 86400) + 'd ' + two(Math.floor(seconds / 3600) % 24) + 'h ' +
      two(Math.floor(seconds / 60) % 60) + 'm ' + two(seconds % 60) + 's';
  }

  var api = { homeSwitches: homeSwitches, timeLeft: timeLeft, rupees: rupees, perQuestion: perQuestion, packName: packName, validPacks: validPacks, passOffer: passOffer, passFields: passFields };
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }

  var doc = root.document;
  var cloud = root.CUEWELL_CLOUD;

  /* ---------- Header: Sign in or Account ---------- */

  function hasSession() {
    try {
      var s = JSON.parse(root.localStorage.getItem(SESSION_KEY));
      return !!(s && typeof s.refresh_token === 'string' && cloud && s.url === cloud.url);
    } catch (_) {
      return false;
    }
  }

  function initAccountLinks() {
    if (!hasSession()) return;
    Array.prototype.forEach.call(doc.querySelectorAll('[data-account-link]'), function (a) {
      a.textContent = 'Account';
    });
  }

  /* ---------- Pricing: live packs ---------- */

  function packItem(pack, template) {
    var li = template.cloneNode(true);
    li.setAttribute('data-pack', pack.id);
    var fields = {
      name: packName(pack.id),
      price: rupees(pack.amount_paise),
      credits: pack.credits.toLocaleString('en-IN') + ' credits',
      per: perQuestion(pack) + ' a question'
    };
    Object.keys(fields).forEach(function (k) {
      var el = li.querySelector('[data-pack-' + k + ']');
      if (el) el.textContent = fields[k];
    });
    return li;
  }

  function renderPacks(list, packs) {
    var template = list.querySelector('[data-pack]');
    if (!template) return;
    var items = packs.map(function (p) { return packItem(p, template); });
    while (list.firstChild) list.removeChild(list.firstChild);
    items.forEach(function (li) { list.appendChild(li); });
    list.setAttribute('data-packs', 'live');
  }

  // Reads a public table; resolves to its rows, or null when it cannot be read.
  function publicRows(url) {
    var opts = { headers: { apikey: cloud.anonKey }, credentials: 'omit', cache: 'no-store' };
    if (root.AbortSignal && AbortSignal.timeout) opts.signal = AbortSignal.timeout(TIMEOUT_MS);
    return root.fetch(url, opts).then(function (res) {
      return res.ok ? res.json() : null;
    });
  }

  function initPricing() {
    var list = doc.querySelector('[data-packs]');
    if (!list || !cloud || typeof root.fetch !== 'function') return;
    var url = cloud.url + '/rest/v1/packs?select=id,credits,amount_paise&active=eq.true&order=amount_paise';
    publicRows(url).then(function (data) {
      var packs = validPacks(data);
      if (packs) renderPacks(list, packs);
    }).catch(function () { /* keep the static packs */ });
  }

  /* ---------- Pricing: the Interview Pass ---------- */

  // An older server has no `passes` to read: the card stays hidden, as while the pass is off.
  function initPass() {
    var card = doc.querySelector('[data-pass-offer]');
    if (!card || !cloud || typeof root.fetch !== 'function') return;
    var url = cloud.url + '/rest/v1/passes?select=id,questions,hours,start_within_days,amount_paise&active=eq.true&order=amount_paise';
    publicRows(url).then(function (data) {
      var pass = passOffer(data);
      if (!pass) return;
      var fields = passFields(pass);
      Object.keys(fields).forEach(function (k) {
        var el = card.querySelector('[data-pass-' + k + ']');
        if (el) el.textContent = fields[k];
      });
      card.hidden = false;
    }).catch(function () { /* the card stays hidden */ });
  }

  /* ---------- Home page switches: offer strip and sections ---------- */

  // Counts down to one fixed time, the same for everyone, then goes away.
  function showOffer(bar, offer) {
    var left = bar.querySelector('[data-offer-left]');
    var timer = null;
    function tick() {
      var seconds = Math.floor((offer.ends - Date.now()) / 1000);
      if (seconds > 0) {
        left.textContent = timeLeft(seconds);
        return;
      }
      bar.hidden = true;
      root.clearInterval(timer);
    }
    bar.querySelector('[data-offer-text]').textContent = offer.text;
    bar.querySelector('[data-offer-code]').textContent = offer.code;
    bar.querySelector('[data-offer-code-box]').hidden = !offer.code;
    bar.hidden = false;
    timer = root.setInterval(tick, 1000);
    tick();
  }

  // An older server has no switches to read: no offer, and every section shows.
  function initHome() {
    var bar = doc.querySelector('[data-offer]');
    if (!bar || !cloud || typeof root.fetch !== 'function') return;
    publicRows(cloud.url + '/rest/v1/rpc/site_home_public').then(function (data) {
      var home = homeSwitches(data, Date.now());
      if (!home) return;
      home.hidden.forEach(function (name) {
        Array.prototype.forEach.call(doc.querySelectorAll('[data-site-section="' + name + '"]'), function (node) { node.hidden = true; });
      });
      if (home.offer) showOffer(bar, home.offer);
    }).catch(function () { /* the page stays as it is */ });
  }

  function init() {
    initHome();
    initAccountLinks();
    initPricing();
    initPass();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(this);
