/* Downloads for the visitor's system, and the call videos in the first
   screen. The page works without JavaScript. */
(function () {
  'use strict';

  var doc = document;
  function $(sel, root) { return (root || doc).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }

  /* ---------- Downloads ---------- */

  /* The release the page links to. scripts/site-build.sh sets VERSION when it
     publishes the site. The links name that release and not "latest", which
     moves to a new release minutes before the site does: until then its old
     file names would give 404. While RELEASES_URL is a "#..." placeholder, the
     page shows "Coming soon" and every download link stays on this page.
     File names live in index.html (data-file on each .dl-file link). */
  var VERSION = '1.4.2';
  var RELEASES_URL = 'https://github.com/ankit1324/cuewell-releases/releases/tag/v' + VERSION;

  function releaseBase() {
    var url = String(RELEASES_URL || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[^\s"'<>]+$/i.test(url)) return null;
    return url;
  }

  // GitHub serves assets at .../releases/latest/download/<file> and
  // .../releases/download/<tag>/<file>.
  function fileUrl(base, file) {
    var name = encodeURIComponent(file);
    var tag = base.match(/^(.*\/releases)\/tag\/([^/?#]+)$/);
    if (tag) return tag[1] + '/download/' + tag[2] + '/' + name;
    if (/\/releases$/.test(base)) base += '/latest';
    return base + '/download/' + name;
  }

  var PAGE_URL = 'https://cuewell.online/';
  var OS_NAMES = { mac: 'macOS', win: 'Windows' };

  function detectOS() {
    var nav = window.navigator || {};
    var uad = nav.userAgentData;
    var ua = nav.userAgent || '';
    var platform = (uad && uad.platform) || nav.platform || '';
    // iPadOS reports itself as a Mac; touch support gives it away.
    var ipad = /Macintosh/.test(ua) && nav.maxTouchPoints > 1;
    if ((uad && uad.mobile) || ipad || /Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return 'mobile';
    if (/CrOS/.test(ua) || /Chrome OS/i.test(platform)) return 'other';
    if (/mac/i.test(platform) || /Macintosh|Mac OS X/.test(ua)) return 'mac';
    if (/win/i.test(platform) || /Windows/.test(ua)) return 'win';
    return 'other';
  }

  function initDownloads() {
    var hero = $('#hero-download');
    var base = releaseBase();
    var live = !!base;
    var os = detectOS();

    // Release state: real links, or "Coming soon" with no dead links.
    $$('[data-dl-soon]').forEach(function (n) { n.hidden = live; });
    $$('[data-dl-live]').forEach(function (n) { n.hidden = !live; });
    $$('[data-file]').forEach(function (a) {
      if (live) {
        a.href = fileUrl(base, a.getAttribute('data-file'));
        a.classList.remove('is-soon');
      } else {
        // No href: not focusable and not a dead link. The card says "Coming soon".
        a.removeAttribute('href');
        a.classList.add('is-soon');
      }
    });

    if (!hero) return;
    var btn = $('[data-dl-primary]', hero);
    var label = $('[data-dl-label]', hero);
    var note = $('[data-dl-note]', hero);
    var warn = $('[data-dl-warn]', hero);
    var alt = $('[data-dl-alt]', hero);
    var altLabel = $('[data-dl-alt-label]', hero);
    if (!btn || !label) return;

    function setPrimary(id, detail) {
      var link = $('[data-dl-id="' + id + '"]');
      btn.href = live && link ? link.href : '#dl-' + os;
      if (note && live) note.textContent = 'Version ' + VERSION + ' · ' + OS_NAMES[os] + ' · ' + detail;
    }

    // How to get past the first launch's warning on this system.
    if (warn) {
      var steps = { mac: 'macos', win: 'windows' }[os];
      warn.hidden = !live || !steps;
      if (steps) $('a', warn).href = 'docs/install/#' + steps;
    }

    // What to do with the file, once it is on its way.
    var next = $('[data-dl-next]', hero);
    if (next && live) {
      btn.addEventListener('click', function () {
        if (/^(?:#|mailto:)|#dl-/.test(btn.getAttribute('href') || '')) return;
        next.hidden = false;
        next.focus({ preventScroll: true });
      });
    }

    if (note && !live) note.textContent = 'Coming soon.';
    if (OS_NAMES[os]) {
      if (altLabel) altLabel.textContent = 'Also for';
      if (alt) $$('[data-os="' + os + '"]', alt).forEach(function (a) { a.remove(); });
    } else {
      // Cuewell is for Mac and Windows computers. On a phone or tablet the
      // button sends this page to the visitor's own computer.
      if (os !== 'mobile') {
        label.textContent = 'See desktop downloads';
        btn.href = '#download';
        if (note && live) note.textContent = 'Choose a file for your computer.';
        return;
      }
      label.textContent = 'Send the link to my computer';
      btn.href = 'mailto:?subject=' + encodeURIComponent('Cuewell for my computer') + '&body=' + encodeURIComponent(PAGE_URL);
      btn.addEventListener('click', function (event) {
        if (!window.navigator.share) return;
        event.preventDefault();
        window.navigator.share({ title: 'Cuewell', url: PAGE_URL }).catch(function () { /* closed: nothing to do */ });
      });
      if (alt) alt.hidden = true;
      if (note && live) note.textContent = 'Cuewell runs on Mac and Windows. Open this link on your computer.';
      return;
    }

    if (os === 'win') setPrimary('win-setup', 'Installer, no admin needed');
    else {
      // Safari and Firefox do not tell the chip, and the Apple silicon file does
      // not open on an Intel Mac. So the button leads to the card with both files...
      setPrimary('', 'Choose Apple silicon or Intel');
      // ...until the browser names the chip, as Chromium can.
      var uad = navigator.userAgentData;
      if (uad && uad.getHighEntropyValues) {
        uad.getHighEntropyValues(['architecture']).then(function (v) {
          var arm = v && v.architecture === 'arm';
          if (!arm && !(v && v.architecture === 'x86')) return;
          setPrimary(arm ? 'mac-arm64' : 'mac-x64', arm ? 'Apple silicon' : 'Intel');
          if (!alt) return;
          var other = doc.createElement('a');
          other.href = '#dl-mac';
          other.textContent = arm ? 'Intel Mac' : 'Apple silicon Mac';
          alt.insertBefore(other, $('a', alt));
        }, function () { /* the visitor chooses */ });
      }
    }
  }

  /* ---------- Call videos ---------- */

  /* They load and play only while on screen in a visible tab, and never with
     reduced motion. The posters show the rest of the time. */
  function initCallVideos() {
    var videos = $$('.ps-clip');
    if (!videos.length || !('IntersectionObserver' in window)) return;
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    var visible = false;

    function sync() {
      var play = visible && !doc.hidden && !reduce.matches;
      videos.forEach(function (video) {
        if (!play) {
          video.pause();
          // Back to the poster, not a frozen frame.
          if (reduce.matches && video.currentTime) video.load();
          return;
        }
        var started = video.play();
        // Refused (Low Power Mode, data saver): the poster stays.
        if (started && started.catch) started.catch(function () {});
      });
    }

    new IntersectionObserver(function (entries) {
      visible = entries[entries.length - 1].isIntersecting;
      sync();
    }, { threshold: 0.2 }).observe($('.ps-call'));
    doc.addEventListener('visibilitychange', sync);
    if (reduce.addEventListener) reduce.addEventListener('change', sync);
  }

  function init() {
    initDownloads();
    initCallVideos();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})();
