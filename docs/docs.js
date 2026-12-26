/* Help pages: search (Cmd/Ctrl + K) and the "On this page" marker. */
(function () {
  'use strict';
  var root = document.querySelector('[data-docs-root]').getAttribute('data-docs-root');
  var button = document.querySelector('[data-docs-search]');
  var dialog = document.querySelector('.docs-find');
  var input = dialog.querySelector('input');
  var list = dialog.querySelector('.docs-hits');
  var none = dialog.querySelector('.docs-none');
  var docs = window.CUEWELL_DOCS || [];

  function find(query) {
    var words = query.toLowerCase().split(/\s+/).filter(Boolean);
    var hits = [];
    docs.forEach(function (page) {
      page.sections.forEach(function (s) {
        var head = (page.title + ' ' + s.title).toLowerCase();
        var all = head + ' ' + s.text.toLowerCase();
        if (!words.every(function (w) { return all.indexOf(w) >= 0; })) return;
        var score = words.reduce(function (n, w) { return n + (s.title.toLowerCase().indexOf(w) >= 0 ? 3 : head.indexOf(w) >= 0 ? 2 : 1); }, 0);
        hits.push({ url: root + page.url + '#' + s.id, title: s.title, page: page.title, score: score });
      });
    });
    return hits.sort(function (a, b) { return b.score - a.score; }).slice(0, 8);
  }

  function draw() {
    var query = input.value.trim();
    var hits = query ? find(query) : docs.map(function (p) { return { url: root + p.url, title: p.title, page: p.group }; });
    list.textContent = '';
    hits.forEach(function (hit) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      var small = document.createElement('span');
      a.href = hit.url;
      a.textContent = hit.title;
      small.textContent = hit.page;
      a.appendChild(small);
      li.appendChild(a);
      list.appendChild(li);
    });
    none.textContent = hits.length ? '' : 'Nothing found. Try another word, or contact us from the link at the bottom of the page.';
  }

  function open() {
    if (dialog.open) return;
    input.value = '';
    draw();
    dialog.showModal();
    input.focus();
  }

  if (typeof dialog.showModal === 'function') {
    button.hidden = false;
    if (!/Mac|iPhone|iPad/.test(navigator.platform || '')) button.querySelector('[data-docs-key]').textContent = 'Ctrl K';
    button.addEventListener('click', open);
    input.addEventListener('input', draw);
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog || e.target.closest('a')) dialog.close();
    });
    dialog.addEventListener('keydown', function (e) {
      var links = Array.prototype.slice.call(list.querySelectorAll('a'));
      var at = links.indexOf(document.activeElement);
      if (e.key === 'Enter' && e.target === input && links[0]) links[0].click();
      else if (e.key === 'ArrowDown' && links[at + 1]) links[at + 1].focus();
      else if (e.key === 'ArrowUp' && at >= 0) (links[at - 1] || input).focus();
      else return;
      e.preventDefault();
    });
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        open();
      }
    });
  }

  var links = Array.prototype.slice.call(document.querySelectorAll('.docs-toc a'));
  var heads = links.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  function mark() {
    var now = 0;
    heads.forEach(function (h, i) { if (h.getBoundingClientRect().top < 140) now = i; });
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) now = heads.length - 1;
    links.forEach(function (a, i) {
      if (i === now) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  }
  if (links.length) {
    var queued = false;
    window.addEventListener('scroll', function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; mark(); });
    }, { passive: true });
    mark();
  }
})();
