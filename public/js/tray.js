// The Windows app's tray window (tray.html): the next points drop and its estimate, open positions,
// the latest alert, and the buttons. Its data is the summary the dashboard window sends after each
// refresh (desktop.js), passed on by the app (desktop/main.js).
(function () {
  'use strict';
  const api = window.trayApi;
  const root = document.getElementById('tw');
  if (!api || !root) return;

  const NAMES = { bulk: 'Bulk', arcus: 'Arcus', entropy: 'Entropy' };
  const UNIT = { bulk: 'AURA', arcus: 'points' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="13" width="5.5" height="9" rx="1.4"/><rect x="9.25" y="7.5" width="5.5" height="14.5" rx="1.4"/><rect x="16.5" y="2" width="5.5" height="20" rx="1.4"/></svg>';
  const POWER = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/></svg>';

  function usd(v, signed) {
    if (!Number.isFinite(v)) return '–';
    const a = Math.abs(v);
    const sign = v < 0 ? '−' : signed && v > 0 ? '+' : '';
    const s = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(a / 1e3).toFixed(1)}K` : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${sign}$${s}`;
  }
  const amount = (v) => (Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '–');
  function countdown(ms) {
    if (!(ms > 0)) return 'now';
    const m = Math.floor(ms / 60e3);
    const d = Math.floor(m / 1440);
    const h = Math.floor((m % 1440) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m % 60}m`;
  }
  function ago(t) {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }
  const when = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

  let state = null;

  function dropBlock(drops) {
    if (!drops || !drops.length) return '';
    const [d, ...rest] = drops;
    const unit = UNIT[d.id] || 'points';
    const left = countdown(d.at - Date.now());
    const big = Number.isFinite(d.est) && !d.settled ? `<div class="tw-big">≈ ${esc(amount(d.est))}<small>${esc(d.id === 'bulk' ? 'trading AURA' : d.unit || unit)}</small></div>` : `<div class="tw-big">${esc(left)}</div>`;
    const sub = Number.isFinite(d.est) && !d.settled ? `<div class="tw-sub">${Number.isFinite(d.soFar) ? `${esc(amount(d.soFar))} earned so far · ` : ''}estimate at this week’s pace</div>` : '';
    const more = rest.map((r) => `<div class="tw-more"><span>${esc(r.title)} in ${esc(countdown(r.at - Date.now()))}</span>${Number.isFinite(r.est) && !r.settled ? `<b>≈ ${esc(amount(r.est))}</b>` : ''}</div>`).join('');
    return `<div class="tw-drop"><span class="tw-cap">Next ${esc(d.title)} drop · ${esc(when(d.at))} · in ${esc(left)}</span>${big}${sub}${more}</div>`;
  }

  function positionsBlock(list) {
    if (!Array.isArray(list)) return '';
    if (!list.length) return '<div class="tw-open"><b>Open positions</b></div><p class="tw-none">None open right now.</p>';
    const total = list.reduce((a, p) => a + (p.notional || 0), 0);
    const pnl = list.reduce((a, p) => a + (Number.isFinite(p.upnl) ? p.upnl : 0), 0);
    const rows = list
      .slice(0, 5)
      .map((p) => {
        const liq = p.liq == null ? '' : `<span class="tw-liq${p.liq < 0.05 ? ' danger' : p.liq < 0.15 ? ' warn' : ''}" title="Distance to liquidation">${(p.liq * 100).toFixed(1)}%</span>`;
        return `<div class="tw-row" role="button" tabindex="0" data-go="live" title="${esc(`${NAMES[p.ex] || p.ex} · ${usd(p.notional)}`)}"><span><span class="tw-ex ${esc(p.ex)}"></span><b>${esc(p.mkt)}</b><span class="tw-side ${p.long ? 'long' : 'short'}">${p.long ? 'Long' : 'Short'}</span></span><span class="tw-nums">${liq}<span class="${p.upnl > 0 ? 'pos' : p.upnl < 0 ? 'neg' : ''}">${esc(usd(p.upnl, true))}</span></span></div>`;
      })
      .join('');
    const extra = list.length > 5 ? `<div class="tw-extra">and ${list.length - 5} more on the Live page</div>` : '';
    return `<div class="tw-open"><b>Open · ${esc(usd(total))}</b><span class="mono ${pnl > 0 ? 'pos' : pnl < 0 ? 'neg' : ''}">${esc(usd(pnl, true))}</span></div><div class="tw-rows">${rows}</div>${extra}`;
  }

  function alertBlock(a) {
    if (!a || Date.now() - a.at > 24 * 3600e3) return '';
    return `<div class="tw-alert ${esc(a.level)}"><span class="tw-alert-t"><span class="tw-dot"></span>${esc(a.title)} · ${esc(ago(a.at))}</span>${a.body ? `<p>${esc(a.body)}</p>` : ''}</div>`;
  }

  function render() {
    if (!state) return;
    const s = state.summary || {};
    if (state.theme && document.documentElement.getAttribute('data-theme') !== state.theme) document.documentElement.setAttribute('data-theme', state.theme);
    const sync = s.sync || {};
    const head = `<div class="tw-head"><span class="tw-brand">${LOGO}<b>Perps Tracker</b></span>${s.hasKey ? `<span class="tw-sync ${esc(sync.cls || '')}"><span class="tw-dot"></span><span>${esc(sync.text || 'Starting…')}</span></span>` : ''}</div>`;
    const paused = state.pausedUntil > Date.now();
    const body = s.hasKey
      ? `${dropBlock(s.drops)}${positionsBlock(s.positions)}${alertBlock(s.alert)}${!s.wallets && s.positions ? '<div class="tw-setup"><b>No wallets yet</b><p>Add your public wallet addresses in the dashboard to see your positions and points here.</p></div>' : ''}`
      : '<div class="tw-setup"><b>Set up your dashboard</b><p>Open Perps Tracker and add your public wallet addresses. It only reads them, never a key.</p></div>';
    const foot = `<div class="tw-foot">
        <button type="button" class="btn btn-primary" data-act="open">Open dashboard</button>
        ${
          s.hasKey
            ? `<div class="tw-btns"><button type="button" class="btn" data-act="sync">Sync now</button><button type="button" class="btn" data-act="pause">${paused ? 'Resume alerts' : 'Pause alerts'}</button><button type="button" class="btn sq" data-act="quit" title="Quit Perps Tracker" aria-label="Quit Perps Tracker">${POWER}</button></div>${paused ? `<div class="tw-paused">Windows notifications paused until ${esc(new Date(state.pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</div>` : ''}`
            : `<div class="tw-btns"><button type="button" class="btn" data-act="quit">${POWER}Quit Perps Tracker</button></div>`
        }
      </div>`;
    root.innerHTML = head + body + foot;
    requestAnimationFrame(() => api.size(Math.ceil(root.getBoundingClientRect().height)));
  }

  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (b) return api.action(b.dataset.act);
    const row = ev.target.closest('[data-go]');
    if (row) api.action(`go:${row.dataset.go}`);
  });
  root.addEventListener('keydown', (ev) => {
    const row = ev.target.closest('[data-go]');
    if (row && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      api.action(`go:${row.dataset.go}`);
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') api.action('hide');
  });

  api.onSummary((s) => {
    state = s;
    render();
  });
  api.get().then((s) => {
    if (s) {
      state = s;
      render();
    }
  });
  setInterval(render, 30e3); // countdowns and "min ago"
})();
