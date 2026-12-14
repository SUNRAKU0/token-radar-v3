// Token Radar dashboard: renders window.RADAR (written by main.ts into
// ../data.js) as an accountable, filterable, sortable board with a detail
// drawer per protocol. No network, no framework.
(function () {
  'use strict';
  var R = window.RADAR;
  var rows = R.rows;
  var state = { segment: 'watchlist', query: '', category: 'all', sort: 'rank' };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    if (n === null || n === undefined) return '—';
    var a = Math.abs(n);
    if (a >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'k';
    return '$' + Math.round(n);
  }
  function pct(x) { return (x * 100).toFixed(0) + '%'; }

  // Header: accounting chips and model strip.
  var a = R.accounting;
  var m = R.model;
  $('asof').textContent = R.as_of;
  $('floor').textContent = money(R.floor_usd);
  $('chips').innerHTML =
    '<span class="chip"><b>' + a.total + '</b>protocols accounted</span>' +
    '<span class="chip"><b>' + a.token_recorded + '</b>token recorded</span>' +
    '<span class="chip"><b>' + a.no_token_recorded + '</b>no token recorded</span>' +
    '<span class="chip hot"><b>' + a.watchlist + '</b>on the watchlist</span>' +
    '<span class="chip"><b>' + a.pre_token_below_floor + '</b>pre-token below floor</span>' +
    '<span class="chip"><b>' + a.pre_token_excluded + '</b>set aside by house rule</span>' +
    '<span class="chip"><b>' + a.categories + '</b>categories</span>';
  $('modelstrip').innerHTML =
    '<div class="stat"><div class="v">' + m.auc.toFixed(3) + '</div><div class="k">Launch-odds AUC</div>' +
    '<div class="d">5-fold cross-validated, slug-hash folds. 0.5 is a coin flip.</div></div>' +
    '<div class="stat"><div class="v">' + m.brier.toFixed(3) + '</div><div class="k">Brier score</div>' +
    '<div class="d">vs ' + m.brier_base.toFixed(3) + ' for always guessing the ' + pct(m.base_rate) + ' base rate.</div></div>' +
    '<div class="stat"><div class="v blue">' + m.comps_median_multiple.toFixed(2) + '×</div><div class="k">Median mcap / TVL</div>' +
    '<div class="d">Category comps from ' + m.comps_n + ' token protocols, shrunk to the global median.</div></div>' +
    '<div class="stat"><div class="v blue">10% · 1/10k</div><div class="k">EV assumptions</div>' +
    '<div class="d">Community allocation share of implied value, and one farmer’s share of that pool.</div></div>';

  // Segment tabs.
  var segments = [
    ['watchlist', 'Watchlist'],
    ['pre-token', 'Pre-token'],
    ['live', 'Live token'],
    ['all', 'All accounted'],
  ];
  function segCount(seg) {
    return seg === 'all' ? rows.length : rows.filter(function (r) { return r.segment === seg; }).length;
  }
  function renderTabs() {
    $('tabs').innerHTML = segments.map(function (s) {
      return '<button class="tab' + (state.segment === s[0] ? ' on' : '') + '" data-seg="' + s[0] + '">' +
        s[1] + '<span class="n">' + segCount(s[0]) + '</span></button>';
    }).join('');
    Array.prototype.forEach.call($('tabs').querySelectorAll('.tab'), function (b) {
      b.addEventListener('click', function () { state.segment = b.dataset.seg; render(); });
    });
  }

  // Category filter.
  var cats = Array.from(new Set(rows.map(function (r) { return r.category; }))).sort();
  $('category').innerHTML = '<option value="all">All categories</option>' +
    cats.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');

  function visible() {
    var q = state.query.trim().toLowerCase();
    var out = rows.filter(function (r) {
      if (state.segment !== 'all' && r.segment !== state.segment) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    });
    var key = state.sort;
    out.sort(function (x, y) {
      if (key === 'rank') return x.rank - y.rank;
      var xv = x[key] === null ? -Infinity : x[key];
      var yv = y[key] === null ? -Infinity : y[key];
      return yv - xv || x.rank - y.rank;
    });
    return out;
  }

  function badge(seg) {
    var label = seg === 'watchlist' ? 'Watchlist' : seg === 'pre-token' ? 'Pre-token' : 'Live';
    return '<span class="badge b-' + seg + '">' + label + '</span>';
  }

  function render() {
    renderTabs();
    var list = visible();
    $('count').textContent = 'Showing ' + list.length + ' of ' + rows.length +
      ' protocols — click any row for its farm plan, costs and expected value.';
    $('rows').innerHTML = list.map(function (r) {
      var ch = r.change7d === null ? '<span class="zero">—</span>'
        : '<span class="' + (r.change7d >= 0 ? 'up' : 'down') + '">' +
          (r.change7d >= 0 ? '+' : '') + r.change7d.toFixed(1) + '%</span>';
      return '<tr data-slug="' + esc(r.slug) + '">' +
        '<td class="num rank">' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span><div class="sub">' + esc(r.category) +
          ' · ' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
        '<td>' + badge(r.segment) + '</td>' +
        '<td class="num">' + money(r.tvl) + '</td>' +
        '<td class="num">' + ch + '</td>' +
        '<td><div class="odds"><div class="bar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></div><span>' + pct(r.odds) + '</span></div></td>' +
        '<td class="num">' + money(r.implied) + '</td>' +
        '<td class="num ' + (r.ev > 0 ? 'ev' : 'zero') + '">' + (r.ev > 0 ? money(r.ev) : '—') + '</td>' +
        '<td class="num">' + money(r.cost) + '</td></tr>';
    }).join('');
    Array.prototype.forEach.call($('rows').querySelectorAll('tr'), function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.dataset.slug); });
    });
  }

  function cell(v, k) { return '<div class="cell"><div class="v">' + v + '</div><div class="k">' + k + '</div></div>'; }

  function openDetail(slug) {
    var r = rows.find(function (x) { return x.slug === slug; });
    if (!r) return;
    var cells =
      cell('#' + r.rank + ' / ' + rows.length, 'Board rank') +
      cell(money(r.tvl), 'TVL') +
      cell(r.change7d === null ? '—' : (r.change7d >= 0 ? '+' : '') + r.change7d.toFixed(1) + '%', '7d TVL change') +
      cell(pct(r.odds), 'Launch odds (model)') +
      cell(r.multiple.toFixed(2) + '×', 'Category comps multiple') +
      cell(money(r.implied), 'Implied launch value') +
      (r.mcap !== null ? cell(money(r.mcap), 'Recorded market cap') : '') +
      (r.pool > 0 ? cell(money(r.pool), 'Community pool (EV basis)') : '') +
      (r.ev > 0 ? cell(money(r.ev), 'EV per farmer') : '') +
      cell(money(r.capital), 'Farm capital') +
      cell(r.months + ' mo', 'Farm duration') +
      cell(money(r.cost), 'Est. all-in cost');
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + '</h2>' +
      '<div>' + badge(r.segment) + ' <span class="sub">' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) + '</span></div>' +
      '<p class="reason">Accounting: ' + esc(r.reason) + '.</p>' +
      '<div class="grid">' + cells + '</div>' +
      '<h3>Farm plan</h3><ol class="steps">' +
      r.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    $('drawer').hidden = false;
    $('scrim').hidden = false;
    $('drawer').scrollTop = 0;
    var copyBtn = document.createElement('button');
    copyBtn.className = 'copy-plan';
    copyBtn.textContent = 'Copy farm plan';
    copyBtn.addEventListener('click', function () {
      var text = r.name + ' farm plan\n' + r.steps.map(function (s, i) {
        return (i + 1) + '. ' + s;
      }).join('\n');
      function done() {
        copyBtn.textContent = 'Copied';
        copyBtn.classList.add('done');
        setTimeout(function () {
          copyBtn.textContent = 'Copy farm plan';
          copyBtn.classList.remove('done');
        }, 1600);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, done);
      } else {
        var ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) { /* clipboard unavailable */ }
        document.body.removeChild(ta);
        done();
      }
    });
    $('detail').appendChild(copyBtn);
  }
  function closeDetail() { $('drawer').hidden = true; $('scrim').hidden = true; }
  $('close').addEventListener('click', closeDetail);
  $('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  $('search').addEventListener('input', function (e) { state.query = e.target.value; render(); });
  document.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
      (e.target && e.target.isContentEditable);
    if (e.key === '/' && !typing) {
      e.preventDefault();
      $('search').focus();
    } else if (e.key === 'Escape' && document.activeElement === $('search') && $('search').value) {
      $('search').value = '';
      state.query = '';
      render();
    }
  });
  $('category').addEventListener('change', function (e) { state.category = e.target.value; render(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });

  // Methodology.
  $('method').innerHTML =
    '<h2>How this board is built</h2>' +
    '<h3>1 · Full accounting</h3>' +
    '<p>All ' + a.total + ' protocols in the sealed snapshot are classified, none dropped: ' + a.token_recorded +
    ' record a token, ' + a.no_token_recorded + ' record none. Of those, ' + a.watchlist + ' are on the house watchlist, ' +
    a.pre_token_below_floor + ' sit below the ' + money(R.floor_usd) + ' floor, and ' + a.pre_token_excluded +
    ' are set aside by the house rule (wrapped, staked, bridged, versioned or exchange products of tokens that already trade) — ' +
    'those carry zero launch expected value, so the board never prices a WBTC airdrop.</p>' +
    '<h3>2 · Launch odds, fitted and cross-validated</h3>' +
    '<p>A logistic regression is fitted on which protocols in this snapshot have issued a token, from log TVL, age, chain count, ' +
    '7-day TVL change and category. Five-fold cross-validation (folds by slug hash) gives AUC ' + m.auc.toFixed(3) +
    ' and Brier ' + m.brier.toFixed(3) + ', against ' + m.brier_base.toFixed(3) + ' for always guessing the ' + pct(m.base_rate) +
    ' base rate. It is a propensity model — protocols that look like past issuers — not a promise any token will launch.</p>' +
    '<div class="feats">' + m.top_features.map(function (f) {
      return '<span class="feat">' + esc(f.name) + ' <b>' + (f.weight >= 0 ? '+' : '') + f.weight.toFixed(2) + '</b></span>';
    }).join('') + '</div>' +
    '<h3>3 · Implied value from category comps</h3>' +
    '<p>Each protocol’s implied launch value is TVL × its category’s median market-cap/TVL multiple (' + m.comps_n +
    ' token protocols with a recorded market cap; global median ' + m.comps_median_multiple.toFixed(2) +
    '×), with small categories shrunk toward the global median, then adjusted mildly for 7-day growth and age. ' +
    'Live rows carry the same model value so the ranking stays comparable; their recorded market cap is in the detail view.</p>' +
    '<h3>4 · Farm plans priced in dollars</h3>' +
    '<p>Every row’s plan states capital, duration, gas by chain and an all-in cost including 5%/yr opportunity cost. ' +
    'Expected value = launch odds × implied value × 10% community allocation, shown per farmer at a 1-in-10,000 share of that pool. ' +
    'Change either assumption and the EV column scales linearly; the ranking by implied value does not move.</p>';

  render();

  // Screenshot hooks: ?shot=detail|filtered opens a deterministic view.
  var shot = new URLSearchParams(location.search).get('shot');
  if (shot === 'detail') {
    var top = rows.filter(function (r) { return r.segment === 'watchlist'; })[0];
    if (top) openDetail(top.slug);
  } else if (shot === 'filtered') {
    state.segment = 'pre-token';
    state.sort = 'ev';
    $('sort').value = 'ev';
    render();
  }
})();
