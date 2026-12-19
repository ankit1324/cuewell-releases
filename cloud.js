/*
 * Cuewell credits on the landing page: live pack prices in #pricing, and the
 * header link that reads "Account" once you have signed in on this browser.
 *
 * The static packs in index.html are the fallback: they stay as they are if
 * the request fails or returns anything unexpected. Remote values are written
 * with textContent only.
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

  var api = { rupees: rupees, perQuestion: perQuestion, packName: packName, validPacks: validPacks };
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

  function initPricing() {
    var list = doc.querySelector('[data-packs]');
    if (!list || !cloud || typeof root.fetch !== 'function') return;
    var url = cloud.url + '/rest/v1/packs?select=id,credits,amount_paise&active=eq.true&order=amount_paise';
    var opts = { headers: { apikey: cloud.anonKey }, credentials: 'omit', cache: 'no-store' };
    if (root.AbortSignal && AbortSignal.timeout) opts.signal = AbortSignal.timeout(TIMEOUT_MS);
    root.fetch(url, opts).then(function (res) {
      return res.ok ? res.json() : null;
    }).then(function (data) {
      var packs = validPacks(data);
      if (packs) renderPacks(list, packs);
    }).catch(function () { /* keep the static packs */ });
  }

  function init() {
    initAccountLinks();
    initPricing();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(this);
