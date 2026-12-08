// TradingDesk — Scriptable widget (iOS 17+). Reads status.json published by Nori + live DexScreener prices.
// Lock Screen: accessoryRectangular / accessoryCircular / accessoryInline.  Home Screen: small / medium.
// Live total = usdc + sol x SOL price + position value (recomputed on every refresh). Falls back to status.json, then to the on-phone cache.
// Tap the widget -> opens Scriptable and runs this script (instant refresh). iOS decides how often widgets really refresh.
const URL_STATUS = "https://javomavo.github.io/gmgn-desk-05e1ee/status.json";
const RUN_URL = "scriptable:///run/TradingDesk";
const SOL_MINT = "So11111111111111111111111111111111111111112";

// ---------- palette ----------
const C = { green: "#22ff88", red: "#ff3b5c", amber: "#ffb020", cyan: "#2ee6ff", blue: "#7aa2ff", gold: "#ffd24a", muted: "#8294a8", text: "#eef4fb", dim: "#5d6f82" };
const col = (hex, a) => new Color(hex, a === undefined ? 1 : a);
const STATE_COLOR = { TRADING: C.green, PAUSED: C.amber, STOPPED_FLOOR: C.red, WAITING_FUNDS: C.blue, TARGET_REACHED: C.gold };
const STATE_LABEL = { TRADING: "LIVE", PAUSED: "PAUSED", STOPPED_FLOOR: "STOPPED", WAITING_FUNDS: "WAITING", TARGET_REACHED: "GOAL ✓" };

const fm = FileManager.local();
const CACHE = fm.joinPath(fm.documentsDirectory(), "tradingdesk_cache.json");

// ---------- data ----------
const num = (x, d = 0) => { const n = Number(x); return isFinite(n) ? n : d; };
async function getJSON(url, timeout = 8) {
  const r = new Request(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now());
  r.timeoutInterval = timeout;
  return await r.loadJSON();
}
async function dexPrice(mint) { // highest-liquidity pair where `mint` is the base token
  const d = await getJSON("https://api.dexscreener.com/latest/dex/tokens/" + mint);
  const ps = ((d && d.pairs) || []).filter(p => p.baseToken && p.baseToken.address === mint && p.priceUsd);
  if (!ps.length) throw new Error("no pair");
  ps.sort((a, b) => num(b.liquidity && b.liquidity.usd) - num(a.liquidity && a.liquidity.usd));
  return { price: Number(ps[0].priceUsd), mcap: ps[0].marketCap || ps[0].fdv || null };
}
const isPosObj = (p) => p && typeof p === "object" && !Array.isArray(p) && p.mint;
// open positions: prefer status.positions (list); fall back to legacy single open_position
function positionsOf(s) {
  const list = Array.isArray(s.positions) ? s.positions.filter(isPosObj) : [];
  if (list.length) return list;
  if (isPosObj(s.open_position)) return [s.open_position];
  if (Array.isArray(s.open_position)) return s.open_position.filter(isPosObj);
  return [];
}

async function load() {
  let s = null;
  try {
    s = await getJSON(URL_STATUS, 10);
    if (!(s && typeof s.equity === "number")) throw new Error("bad json");
    fm.writeString(CACHE, JSON.stringify(s));
  } catch (e) {
    s = null;
    if (fm.fileExists(CACHE)) { try { s = JSON.parse(fm.readString(CACHE)); s.offline = true; } catch (e2) { s = null; } }
  }
  if (!s) return null;
  s.as_of = s.updated_at || (s.updated_epoch ? new Date(num(s.updated_epoch) * 1000).toISOString() : null);
  s.price_src = "status";
  const positions = positionsOf(s);
  try { // live prices every refresh: SOL + every open position in ONE batched DexScreener call
    const usdc = num(s.usdc, NaN), sol = num(s.sol, NaN);
    if (!isFinite(usdc) || !isFinite(sol)) throw new Error("no balances");
    const mints = [SOL_MINT].concat(positions.map(p => p.mint));
    const d = await getJSON("https://api.dexscreener.com/latest/dex/tokens/" + mints.join(","));
    const best = {};
    for (const pr of ((d && d.pairs) || [])) {
      const m = pr.baseToken && pr.baseToken.address;
      if (!m || mints.indexOf(m) < 0 || !pr.priceUsd) continue;
      if (!best[m] || num(pr.liquidity && pr.liquidity.usd) > num(best[m].liquidity && best[m].liquidity.usd)) best[m] = pr;
    }
    if (!best[SOL_MINT]) throw new Error("no SOL price");
    let posVal = 0;
    for (const p of positions) {
      const b = best[p.mint]; if (!b) throw new Error("no price for " + p.symbol);
      p.price = Number(b.priceUsd); p.value_usd = num(p.amount) * p.price; posVal += p.value_usd;
      if (p.cost_usd) { p.pnl_usd = p.value_usd - num(p.cost_usd); p.pnl_pct = (p.value_usd / num(p.cost_usd) - 1) * 100; }
    }
    const total = usdc + sol * Number(best[SOL_MINT].priceUsd) + posVal;
    const start = num(s.start, 33.98) || 33.98, target = num(s.target, 1400) || 1400;
    s.equity = total;
    if (s.state !== "WAITING_FUNDS") {
      s.pnl_usd = total - start; s.pnl_pct = (total / start - 1) * 100;
      s.progress_pct = Math.min(100, total / target * 100);
    }
    s.as_of = new Date().toISOString(); s.price_src = "live";
  } catch (e) { /* keep status.json / cached values */ }
  s.positions = positions;
  // today's P&L = realized today (from ledger) + live open position P&L
  const nd = new Date(), todayStr = nd.getFullYear() + "-" + String(nd.getMonth() + 1).padStart(2, "0") + "-" + String(nd.getDate()).padStart(2, "0"); // phone-local date
  const realized = (s.today_date === todayStr) ? num(s.today_realized_usd) : 0;
  s.today_pnl = realized + s.positions.reduce((a, p) => a + num(p.pnl_usd), 0);
  s.target = num(s.target, 1400) || 1400;
  s.progress_pct = s.progress_pct !== undefined ? num(s.progress_pct) : Math.min(100, num(s.equity) / s.target * 100);
  return s;
}

// ---------- formatting ----------
const money = (n) => "$" + num(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyShort = (n) => { n = num(n); return n >= 1000 ? "$" + (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + "k" : money(n); };
const pct1 = (n) => { const v = Math.abs(num(n)); return (v >= 10 ? v.toFixed(0) : v.toFixed(1)) + "%"; };
const arrow = (n) => num(n) > 0 ? "▲" : num(n) < 0 ? "▼" : "•";
const signed = (n, d = 2) => (num(n) >= 0 ? "+" : "−") + "$" + Math.abs(num(n)).toFixed(d);
const stateKey = (s) => s.offline ? "OFFLINE" : (s.state || "TRADING");
const stateColor = (s) => s.offline ? C.muted : (STATE_COLOR[s.state] || C.muted);
const stateLabel = (s) => s.offline ? "OFFLINE" : (STATE_LABEL[s.state] || String(s.state || ""));
function pauseShort(s) {
  const r = String(s.pause_reason || "");
  const m = r.match(/until \d+:\d+ [AP]M/); if (m) return m[0];
  if (/daily cap/i.test(r)) return "daily cap"; if (/kill/i.test(r)) return "kill switch";
  return "";
}
function posText(p, short) {
  if (p === null || p === undefined || p === "" || p === false) return null;
  if (typeof p === "string" || typeof p === "number") return String(p);
  if (Array.isArray(p)) return p.length ? posText(p[0], short) : null;
  const sym = String(p.symbol || p.ticker || p.name || "position").toUpperCase();
  const pc = p.pnl_pct;
  if (pc !== undefined && pc !== null && isFinite(Number(pc))) return sym + " " + arrow(pc) + pct1(pc) + (!short && p.pnl_usd !== undefined ? " " + signed(p.pnl_usd) : "");
  return sym;
}
const shortSym = (p) => { const t = String(p.symbol || p.ticker || p.name || "?").toUpperCase(); return t.length > 7 ? t.slice(0, 7) : t; };
const pctCompact = (p) => (p.pnl_pct === undefined || p.pnl_pct === null || !isFinite(Number(p.pnl_pct))) ? "" : " " + arrow(p.pnl_pct) + pct1(p.pnl_pct);
// "CATE ▲0.2% · LIANG ▼3%" (max n tickers, then "+k")
function positionsCompact(list, n) {
  if (!list.length) return null;
  const parts = list.slice(0, n).map(p => shortSym(p) + pctCompact(p));
  if (list.length > n) parts.push("+" + (list.length - n));
  return parts.join(" · ");
}
function timeText(s) {
  const d = s.as_of ? new Date(s.as_of) : null;
  if (!d || isNaN(d.getTime())) return "";
  let h = d.getHours(); const m = String(d.getMinutes()).padStart(2, "0"); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
  return h + ":" + m + " " + ap;
}
const asOf = (s) => { const t = timeText(s); return t ? "as of " + t + (s.price_src === "live" ? "" : s.offline ? " · cached" : " · saved") : ""; };
const winRate = (s) => (s.win_rate === null || s.win_rate === undefined) ? "–" : Math.round(num(s.win_rate)) + "%";
const statsText = (s, short) => short ? `${num(s.wins)}W ${num(s.losses)}L · ${winRate(s)}` : `${num(s.trades)} trade${num(s.trades) === 1 ? "" : "s"} · ${num(s.wins)}W ${num(s.losses)}L · ${winRate(s)} win`;
const lastText = (s) => s.last_trade ? "Last: " + s.last_trade : "No trades yet";

// ---------- drawing ----------
function ctx(w, h) { const dc = new DrawContext(); dc.size = new Size(w, h); dc.opaque = false; dc.respectScreenScale = true; return dc; }
function rr(dc, x, y, w, h, r, color) { const p = new Path(); p.addRoundedRect(new Rect(x, y, w, h), r, r); dc.addPath(p); dc.setFillColor(color); dc.fillPath(); }
function addImg(parent, img, w, h) { const i = parent.addImage(img); i.imageSize = new Size(w, h); i.applyFittingContentMode(); return i; }
function txt(parent, text, size, color, weight, opts) {
  const t = parent.addText(String(text));
  t.font = weight === "heavy" ? Font.heavySystemFont(size) : weight === "bold" ? Font.boldSystemFont(size) : weight === "semi" ? Font.semiboldSystemFont(size) : weight === "round" ? Font.boldRoundedSystemFont(size) : weight === "mono" ? Font.boldMonospacedSystemFont(size) : Font.mediumSystemFont(size);
  if (color) t.textColor = color;
  t.lineLimit = 1; t.minimumScaleFactor = (opts && opts.min) || 0.6;
  return t;
}
// thin rounded progress bar with an end dot
function barImage(pct, w, h, fg, bg, dot) {
  const dc = ctx(w, h), r = h / 2;
  rr(dc, 0, 0, w, h, r, bg);
  const fw = Math.max(h, w * Math.min(1, Math.max(0, num(pct) / 100)));
  rr(dc, 0, 0, fw, h, r, fg);
  if (dot) { const d = h * 2.2; dc.setFillColor(fg); dc.fillEllipse(new Rect(Math.min(w - d, Math.max(0, fw - d / 2)), (h - d) / 2, d, d)); }
  return dc.getImage();
}
// glowing state dot: soft halo + core
function pulseImage(hex, size) {
  const dc = ctx(size, size), c = size / 2;
  [[1, 0.16], [0.72, 0.30], [0.42, 1]].forEach(([k, a]) => { dc.setFillColor(col(hex, a)); const d = size * k; dc.fillEllipse(new Rect(c - d / 2, c - d / 2, d, d)); });
  return dc.getImage();
}
// monotone cubic (Fritsch-Carlson) so the curve is smooth but never overshoots the data
function smooth(v, perSeg) {
  const n = v.length; if (n < 3) return v.map((y, i) => ({ x: i / Math.max(1, n - 1), y }));
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push(v[i + 1] - v[i]);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  const out = [];
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < perSeg; k++) {
    const t = k / perSeg, t2 = t * t, t3 = t2 * t;
    out.push({ x: (i + t) / (n - 1), y: (2 * t3 - 3 * t2 + 1) * v[i] + (t3 - 2 * t2 + t) * m[i] + (-2 * t3 + 3 * t2) * v[i + 1] + (t3 - t2) * m[i + 1] });
  }
  out.push({ x: 1, y: v[n - 1] });
  return out;
}
// smooth sparkline, vertical-gradient fill (stacked bands), glow line, end dot, faint baseline at the deposit
function sparkImage(history, w, h, hex, baseline) {
  const dc = ctx(w, h), padX = 6, padT = 8, padB = 4;
  let v = (history || []).map(x => num(x.v)).filter(x => x >= 5);
  if (v.length > 36) { const step = (v.length - 1) / 35; v = Array.from({ length: 36 }, (_, i) => v[Math.round(i * step)]); }
  if (v.length < 2) { dc.setStrokeColor(col(hex, 0.5)); dc.setLineWidth(2); const p = new Path(); p.move(new Point(padX, h / 2)); p.addLine(new Point(w - padX, h / 2)); dc.addPath(p); dc.strokePath(); return dc.getImage(); }
  let lo = Math.min(...v), hi = Math.max(...v);
  if (baseline !== undefined) { lo = Math.min(lo, baseline); hi = Math.max(hi, baseline); }
  const rng = (hi - lo) || 1, X = (x) => padX + x * (w - 2 * padX), Y = (y) => padT + (1 - (y - lo) / rng) * (h - padT - padB);
  const pts = smooth(v, 8).map(p => ({ x: X(p.x), y: Y(p.y) }));
  if (baseline !== undefined) { // dashed baseline
    dc.setFillColor(col(C.muted, 0.35)); const by = Y(baseline); for (let x = padX; x < w - padX; x += 8) dc.fillRect(new Rect(x, by, 4, 1));
  }
  // gradient fill: columns every 3px, 6 bands fading downward
  const bands = 6, cols = [];
  for (let k = 0; k < bands; k++) cols.push(col(hex, 0.34 * Math.pow(1 - k / bands, 1.6)));
  for (let x = padX; x < w - padX; x += 3) {
    let idx = Math.min(pts.length - 1, Math.round((x - padX) / (w - 2 * padX) * (pts.length - 1)));
    const y0 = pts[idx].y, bh = (h - padB - y0) / bands;
    if (bh <= 0) continue;
    for (let k = 0; k < bands; k++) { dc.setFillColor(cols[k]); dc.fillRect(new Rect(x, y0 + k * bh, 3, bh + 0.5)); }
  }
  const line = new Path(); line.move(new Point(pts[0].x, pts[0].y)); for (let i = 1; i < pts.length; i++) line.addLine(new Point(pts[i].x, pts[i].y));
  dc.setLineWidth(6); dc.setStrokeColor(col(hex, 0.18)); dc.addPath(line); dc.strokePath();   // glow
  dc.setLineWidth(2.4); dc.setStrokeColor(col(hex)); dc.addPath(line); dc.strokePath();
  const e = pts[pts.length - 1];
  dc.setFillColor(col(hex, 0.3)); dc.fillEllipse(new Rect(e.x - 6, e.y - 6, 12, 12)); dc.setFillColor(col(hex)); dc.fillEllipse(new Rect(e.x - 3, e.y - 3, 6, 6));
  return dc.getImage();
}
// circular lock-screen widget drawn as ONE image (ring + text) so it is always perfectly centered
function circleImage(pct, size) {
  const dc = ctx(size, size), c = size / 2, lw = size * 0.085, R = c - lw;
  dc.setLineWidth(lw);
  dc.setStrokeColor(col("#ffffff", 0.3)); dc.strokeEllipse(new Rect(lw, lw, size - 2 * lw, size - 2 * lw));
  const frac = Math.min(1, Math.max(0.012, num(pct) / 100)), steps = Math.max(3, Math.round(frac * 180));
  const arc = new Path();
  for (let i = 0; i <= steps; i++) { const a = (-90 + 360 * frac * i / steps) * Math.PI / 180, pt = new Point(c + R * Math.cos(a), c + R * Math.sin(a)); i === 0 ? arc.move(pt) : arc.addLine(pt); }
  dc.setStrokeColor(Color.white()); dc.addPath(arc); dc.strokePath();
  const ae = (-90 + 360 * frac) * Math.PI / 180;
  dc.setFillColor(Color.white()); dc.fillEllipse(new Rect(c + R * Math.cos(ae) - lw * 0.9, c + R * Math.sin(ae) - lw * 0.9, lw * 1.8, lw * 1.8));
  dc.setTextAlignedCenter(); dc.setTextColor(Color.white());
  dc.setFont(Font.boldSystemFont(size * 0.27)); dc.drawTextInRect(num(pct).toFixed(1) + "%", new Rect(0, c - size * 0.2, size, size * 0.3));
  dc.setFont(Font.mediumSystemFont(size * 0.15)); dc.drawTextInRect("to $1.4k", new Rect(0, c + size * 0.08, size, size * 0.2));
  return dc.getImage();
}

// ---------- layouts ----------
function lockRect(w, s) {
  w.setPadding(2, 4, 2, 4);
  const top = w.addStack(); top.centerAlignContent();
  txt(top, money(s.equity), 20, null, "mono", { min: 0.6 }); top.addSpacer(5);
  txt(top, arrow(s.pnl_pct) + pct1(s.pnl_pct), 12, null, "semi"); top.addSpacer();
  w.addSpacer(3);
  addImg(w, barImage(s.progress_pct, 300, 10, Color.white(), col("#ffffff", 0.3), false), 150, 5);
  w.addSpacer(3);
  const p = positionsCompact(s.positions, 2);
  const mid = w.addStack(); mid.centerAlignContent();
  txt(mid, p ? "◉ " + p : s.state === "PAUSED" ? "‖ paused " + pauseShort(s) : "◎ scanning", 11, null, "medium", { min: 0.5 }); mid.addSpacer();
  txt(mid, `${num(s.wins)}W ${num(s.losses)}L`, 11, null, "semi");
  w.addSpacer(1);
  const bot = w.addStack(); bot.centerAlignContent();
  txt(bot, "Today " + signed(s.today_pnl), 10, null, "medium"); bot.addSpacer();
  txt(bot, timeText(s), 10, null, "medium");
}
function lockCircle(w, s) {
  w.addAccessoryWidgetBackground = true; w.setPadding(0, 0, 0, 0);
  const row = w.addStack(); row.addSpacer(); row.centerAlignContent();
  const col2 = row.addStack(); col2.layoutVertically(); col2.addSpacer(); addImg(col2, circleImage(s.progress_pct, 180), 56, 56).centerAlignImage(); col2.addSpacer();
  row.addSpacer();
}
function lockInline(w, s) {
  const pc = positionsCompact(s.positions, 2);
  w.addText(`${money(s.equity)} ${arrow(s.pnl_pct)}${pct1(s.pnl_pct)}` + (pc ? ` · ${pc}` : ` · ${num(s.progress_pct).toFixed(1)}% to ${moneyShort(s.target).replace("$", "")}`));
}
function homeCard(w, s, fam) {
  const small = fam === "small";
  const dense = !small && s.positions.length >= 2;   // 2-3 position rows: shrink header/equity/sparkline to fit
  const up = num(s.pnl_usd) >= 0, accent = up ? C.green : C.red, sc = stateColor(s);
  const g = new LinearGradient(); g.colors = [col("#0d1626"), col("#04060b")]; g.locations = [0, 1]; g.startPoint = new Point(0, 0); g.endPoint = new Point(1, 1);
  w.backgroundGradient = g;
  w.setPadding(small ? 12 : dense ? 10 : 14, small ? 13 : 16, small ? 10 : dense ? 8 : 12, small ? 13 : 16);

  // header: brand left, pulse + state right
  const head = w.addStack(); head.centerAlignContent();
  txt(head, small ? "◆ DESK" : "◆ TRADING DESK", small ? 9 : 10, col(C.cyan), "bold");
  head.addSpacer();
  addImg(head, pulseImage(sc, 24), small ? 9 : 10, small ? 9 : 10); head.addSpacer(4);
  const ps = s.state === "PAUSED" && !small ? pauseShort(s) : "";
  txt(head, stateLabel(s) + (ps ? " · " + ps : ""), small ? 9 : 10, col(sc), "bold");
  w.addSpacer(small ? 4 : dense ? 3 : 6);

  if (small) {
    txt(w, money(s.equity), 26, col(C.text), "heavy", { min: 0.5 });
    txt(w, `${arrow(s.pnl_pct)} ${pct1(s.pnl_pct)}  ${signed(s.pnl_usd)}`, 11, col(accent), "bold");
    w.addSpacer(2);
    addImg(w, sparkImage(s.history, 300, 54, accent, num(s.start, 33.98)), 132, 24);
  } else {
    const row = w.addStack(); row.centerAlignContent();
    const L = row.addStack(); L.layoutVertically();
    txt(L, money(s.equity), dense ? 24 : 30, col(C.text), "heavy", { min: 0.5 });
    txt(L, `${arrow(s.pnl_pct)} ${pct1(s.pnl_pct)}  ${signed(s.pnl_usd)}`, dense ? 11 : 13, col(accent), "bold");
    row.addSpacer(10);
    addImg(row, sparkImage(s.history, 360, 124, accent, num(s.start, 33.98)), dense ? 132 : 148, dense ? 34 : 51);
  }
  w.addSpacer(small ? 4 : dense ? 3 : 6);
  addImg(w, barImage(s.progress_pct, small ? 300 : 680, 12, col(accent), col("#ffffff", 0.10), true), small ? 132 : 306, 6);
  w.addSpacer(3);
  const pr = w.addStack(); pr.centerAlignContent();
  txt(pr, `${num(s.progress_pct).toFixed(1)}% to ${moneyShort(s.target)}`, small ? 9 : 10, col("#cfe0ef"), "semi"); pr.addSpacer();
  txt(pr, "Today " + signed(s.today_pnl), small ? 9 : 10, col(num(s.today_pnl) >= 0 ? C.green : C.red), "bold");
  w.addSpacer(small ? 2 : 3);
  const st = w.addStack(); st.centerAlignContent();
  txt(st, statsText(s, small), small ? 9 : 10, col(C.muted), "medium"); st.addSpacer();
  if (!small) txt(st, asOf(s), 9, col(C.dim), "medium");
  const list = s.positions;
  if (small) {
    w.addSpacer(2);
    const pc = positionsCompact(list, 2);
    txt(w, pc ? "◉ " + pc : lastText(s), 9, col(pc ? C.cyan : "#c4d3e2"), "semi", { min: 0.5 });
  } else if (!list.length) {
    w.addSpacer(3); txt(w, lastText(s), 11, col("#c4d3e2"), "semi");
  } else {
    w.addSpacer(4);
    for (const p of list.slice(0, 3)) {           // position list: ticker | value | P&L %  $
      const r = w.addStack(); r.centerAlignContent();
      txt(r, "◉ " + shortSym(p), 11, col(C.cyan), "bold"); r.addSpacer();
      if (p.value_usd !== undefined) { txt(r, money(p.value_usd), 10, col(C.muted), "medium"); r.addSpacer(8); }
      const pc = p.pnl_pct;
      const t = txt(r, (pc === undefined || pc === null ? "" : arrow(pc) + " " + pct1(pc) + "  ") + (p.pnl_usd === undefined ? "" : signed(p.pnl_usd)), 11,
                    col(num(p.pnl_usd) >= 0 ? C.green : C.red), "bold"); t.rightAlignText();
      w.addSpacer(1);
    }
  }
}

async function build() {
  const s = await load();
  const w = new ListWidget();
  w.url = RUN_URL;
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
  const fam = config.widgetFamily || "medium";
  if (!s) { w.backgroundColor = col("#04060b"); txt(w, "TradingDesk: no data yet", 12, col(C.text), "semi"); return w; }
  if (fam === "accessoryInline") lockInline(w, s);
  else if (fam === "accessoryCircular") lockCircle(w, s);
  else if (fam === "accessoryRectangular") lockRect(w, s);
  else homeCard(w, s, fam);
  return w;
}
const widget = await build();
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
