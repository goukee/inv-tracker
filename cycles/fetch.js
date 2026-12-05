/* cycles/fetch.js — collector for the Cycles tab.
   Paste whole, after setting window.__CFG, into a tab on https://fred.stlouisfed.org/series/WALCL
   (FRED is same-origin from there; Coin Metrics allows cross-origin).
     __CFG={stage:'T'}  tracker series, run daily   -> small payload
     __CFG={stage:'C'}  six-coin cycle history, run weekly
   Poll JSON.stringify({stage:window.__STAGE,err:window.__ERR,sum:window.__SUMMARY}),
   then pull window.__TXT in 880-char slices. */
window.__STAGE = (window.__CFG && window.__CFG.stage) || 'T';
window.__ERR = null; window.__SUMMARY = null; window.__TXT = '';

(async () => {
  const CM = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics';
  const iso = ms => new Date(ms).toISOString().slice(0, 10);

  async function fred(id, from) {
    const t = await fetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=' + id + '&cosd=' + from)
      .then(r => r.text());
    const L = t.trim().split('\n'), M = new Map();
    for (let i = 1; i < L.length; i++) {
      const p = L[i].split(','), v = parseFloat(p[1]);
      if (isFinite(v)) M.set(p[0].trim(), v);
    }
    if (!M.size) throw new Error('FRED ' + id + ' returned no rows');
    return M;
  }
  async function coin(a, from) {
    let rows = [], u = CM + '?assets=' + a + '&metrics=PriceUSD&start_time=' + from +
      '&frequency=1d&page_size=10000', g = 0;
    while (u && g++ < 8) {
      const j = await fetch(u).then(r => r.json());
      if (!j.data) throw new Error('CoinMetrics ' + a + ': ' + JSON.stringify(j).slice(0, 120));
      rows = rows.concat(j.data); u = j.next_page_url || null;
    }
    const d = [], c = [];
    for (const r of rows) { const v = parseFloat(r.PriceUSD); if (isFinite(v)) { d.push(r.time.slice(0, 10)); c.push(v); } }
    if (!d.length) throw new Error('CoinMetrics ' + a + ' empty');
    return { d, c };
  }
  const asof = (M, k) => {
    const t = Date.parse(k + 'T00:00:00Z');
    for (let i = 0; i < 21; i++) { const kk = iso(t - i * 864e5); if (M.has(kk)) return M.get(kk); }
    return null;
  };

  try {
    if (window.__STAGE === 'T') {
      /* 30 Wednesdays is enough for a 13-week change measured 8 weeks back. */
      const from = iso(Date.now() - 300 * 864e5);
      const [WAL, TGA, RRP, NDX] = await Promise.all(
        ['WALCL', 'WTREGEN', 'RRPONTSYD', 'NASDAQCOM'].map(id => fred(id, from)));
      const B = await coin('btc', from);
      const BM = new Map(); B.d.forEach((k, i) => BM.set(k, B.c[i]));
      const last = B.d[B.d.length - 1];
      let w = Date.parse(last + 'T00:00:00Z');
      while (new Date(w).getUTCDay() !== 3) w -= 864e5;          // back up to a Wednesday
      const out = ['STAGE|T|' + last];
      for (let i = 0; i < 30; i++) {
        const k = iso(w - i * 7 * 864e5);
        const v = [['WALCL', asof(WAL, k)], ['TGA', asof(TGA, k)], ['RRP', asof(RRP, k)],
                   ['NDX', asof(NDX, k)], ['BTC', asof(BM, k)]]
          .filter(p => p[1] != null).map(p => p[0] + '=' + (+p[1].toPrecision(8)));
        out.push('W|' + k + '|' + v.join('|'));
      }
      out.push('SPOT|' + last + '|' + (+BM.get(last).toPrecision(8)));
      window.__TXT = out.join('\n');
      window.__SUMMARY = { stage: 'T', last: last, weeks: 30, chars: window.__TXT.length };
    } else {
      /* a turn is confirmed only after a 4x move the other way */
      const R = 4;
      const zz = c => {
        const n = c.length, out = [];
        let dir = 0, mx = c[0], mxI = 0, mn = c[0], mnI = 0;
        for (let i = 1; i < n; i++) {
          const v = c[i];
          if (v > mx) { mx = v; mxI = i; }
          if (v < mn) { mn = v; mnI = i; }
          if (dir >= 0 && v <= mx / R) { out.push({ i: mxI, k: 'high' }); dir = -1; mn = v; mnI = i; mx = v; mxI = i; }
          else if (dir <= 0 && v >= mn * R) { out.push({ i: mnI, k: 'low' }); dir = 1; mx = v; mxI = i; mn = v; mnI = i; }
        }
        out.push({ i: dir > 0 ? mxI : mnI, k: dir > 0 ? 'high' : 'low', open: true });
        return out;
      };
      const CFG = { btc: { step: 18, from: '2011-07-01' }, eth: { step: 26 }, xrp: { step: 26 },
                    sol: { step: 18 }, sui: { step: 9 }, ada: { step: 18 } };
      const O = {}, notes = [];
      for (const a in CFG) {
        const S = await coin(a, '2009-01-01');
        let d = S.d, c = S.c;
        if (CFG[a].from) { const k = d.findIndex(x => x >= CFG[a].from); d = d.slice(k); c = c.slice(k); }
        const n = d.length, step = CFG[a].step;
        let z = zz(c), last = z[z.length - 1];
        if (last.k === 'high') {                       /* a top not yet confirmed: show the low since it */
          let mi = last.i, mv = c[last.i];
          for (let i = last.i; i < n; i++) if (c[i] < mv) { mv = c[i]; mi = i; }
          if (mv < c[last.i] * 0.75) { last.open = false; z.push({ i: mi, k: 'low', open: true }); }
        }
        z = z.filter(x => x.i > 7);                    /* a turn in week one is where data starts */
        const ser = [];
        for (let i = 0; i < n; i += step) ser.push(Math.round(Math.log10(c[i]) * 100));
        if ((n - 1) % step !== 0) ser.push(Math.round(Math.log10(c[n - 1]) * 100));
        O[a] = { s: d[0], e: d[n - 1], step: step, cur: +c[n - 1].toPrecision(6), ser: ser.join(','),
                 t: z.map(x => ({ d: d[x.i], p: +c[x.i].toPrecision(6), k: x.k, o: !!x.open })) };
        notes.push(a + ':' + ser.length + 'pts/' + z.length + 'turns');
      }
      window.__TXT = JSON.stringify(O);
      window.__SUMMARY = { stage: 'C', coins: Object.keys(O).length, detail: notes.join(' '), chars: window.__TXT.length };
    }
  } catch (e) {
    window.__ERR = String(e && e.message || e);
    window.__SUMMARY = { stage: window.__STAGE, error: window.__ERR };
  }
})();
'cycles/fetch.js started — poll window.__SUMMARY';
