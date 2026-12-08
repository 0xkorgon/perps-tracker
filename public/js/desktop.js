// Perps Tracker: inside the Windows app (desktop/) only. After each refresh it hands the tray a short
// summary (sync, next drops with their estimates, open positions, the latest alert), and it does what
// the tray and the app ask: sync now, open a page, import AURA sent by the bookmark.
(function () {
  'use strict';
  const D = PT.desktop;
  if (!D) return;

  // The estimates come from /api/points: fetched again when the data changes, at most every 5 minutes.
  let points = null;
  let pointsKey = '';
  let pointsAt = 0;
  async function loadPoints() {
    const key = PT.dataVersion ? PT.dataVersion() : '';
    if (points && key === pointsKey && Date.now() - pointsAt < 5 * 60e3) return;
    try {
      points = await PT.getJSON('/api/points');
      pointsKey = key;
      pointsAt = Date.now();
    } catch {
      // keep the last one
    }
  }

  // This week's estimate for a program, the way the Pulse window starts it (at the expected volume).
  function estimateOf(id) {
    const p = points && Array.isArray(points.programs) ? points.programs.find((x) => x.id === id) : null;
    const e = p && p.estimate;
    if (!e || !e.volume || !Number.isFinite(e.perDollar)) return {};
    const est = (e.fixed || 0) + Math.max(e.volume.projected || 0, e.volume.soFar || 0) * e.perDollar;
    return { est: Number.isFinite(est) ? est : null, soFar: e.points && Number.isFinite(e.points.soFar) ? e.points.soFar : null, unit: e.unit || 'points', settled: Boolean(e.window && e.window.settled) };
  }

  function summary(st) {
    if (!PT.key()) return { hasKey: false };
    const sync = document.getElementById('sync');
    const base = { hasKey: true, sync: { cls: ['ok', 'warn', 'off'].find((c) => sync.classList.contains(c)) || 'busy', text: sync.textContent.trim() } };
    if (!st) return base;
    const positions = [];
    for (const g of (st.stats && st.stats.hedges) || []) {
      for (const l of g.legs || []) {
        const upnl = l.entry > 0 && l.mark > 0 && Number.isFinite(l.size) ? l.size * (l.mark - l.entry) : l.upnl;
        positions.push({ ex: l.exchange, mkt: l.mkt, long: l.size > 0, notional: l.notional || 0, upnl: Number.isFinite(upnl) ? upnl : null, liq: l.liqDist == null ? null : l.liqDist });
      }
    }
    positions.sort((a, b) => b.notional - a.notional);
    const now = Date.now();
    const drops = (st.drops || []).filter((d) => d.at > now).map((d) => ({ id: d.id, title: d.title, at: d.at, ...estimateOf(d.id) }));
    const recent = (st.alerts && st.alerts.recent) || [];
    const last = recent.filter((a) => a.kind !== 'test').reduce((m, a) => (!m || a.at > m.at ? a : m), null);
    const wallets = Object.values((st.config && st.config.wallets) || {}).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
    return { ...base, wallets, positions, drops, alert: last ? { title: last.title, body: last.body || '', level: last.level, at: last.at } : null };
  }

  // Settings, the tour and the version at the foot of the pages column.
  const dock = document.querySelector('.dock');
  if (dock && !dock.querySelector('.dock-foot')) {
    const foot = document.createElement('div');
    foot.className = 'dock-foot';
    foot.innerHTML = `<button type="button" data-foot="settings">${PT.icon('settings', 'sm')}Settings</button><button type="button" data-foot="tour">${PT.icon('book', 'sm')}Take the tour</button><span>Version ${String(D.version || '').replace(/[^0-9a-z.\-]/gi, '')}</span>`;
    foot.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-foot]');
      if (b) document.getElementById(b.dataset.foot === 'tour' ? 'btn-tour' : 'btn-wallets').click();
    });
    dock.appendChild(foot);
  }

  PT.onState = async (st) => {
    if (st && PT.key()) await loadPoints();
    try {
      D.summary(summary(st));
    } catch {
      // the tray keeps its last summary
    }
  };

  D.onCommand((c) => {
    if (!c || typeof c !== 'object') return;
    if (c.type === 'sync') {
      const b = document.getElementById('btn-refresh');
      if (b && !b.disabled && PT.key()) b.click();
    } else if (c.type === 'go' && /^[a-z]+$/.test(c.view || '')) {
      if (c.view === 'settings') document.getElementById('btn-wallets').click();
      else location.hash = `#${c.view}`;
    } else if (c.type === 'import' && /^#bulk-import=/.test(c.hash || '')) {
      // Handed over by the "Send AURA to tracker" bookmark through perps-tracker://. Asks before importing.
      history.replaceState(null, '', c.hash);
      if (PT.importFromHash) PT.importFromHash();
    }
  });
})();
