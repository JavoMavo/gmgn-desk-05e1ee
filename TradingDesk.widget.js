// TradingDesk — Scriptable widget (iOS 17+). Reads status.json published by Nori.
// Lock Screen: accessoryRectangular (equity + P&L + bar), accessoryCircular (ring), accessoryInline (one line)
// Home Screen: small / medium dark neon card (equity, sparkline, progress to $1,400, W/L, position, updated)
// Caches the last status.json on the phone so it still shows offline. refreshAfterDate = 5 min (iOS decides actual timing).
const URL_STATUS = "https://javomavo.github.io/gmgn-desk-05e1ee/status.json";
const PAGE_URL = URL_STATUS.replace("status.json", "");

const NEON_GREEN = new Color("#22ff88");
const NEON_RED = new Color("#ff3b5c");
const NEON_CYAN = new Color("#2ee6ff");
const WHITE = Color.white();
const MUTED = new Color("#8fa3b8");

const fm = FileManager.local();
const CACHE = fm.joinPath(fm.documentsDirectory(), "tradingdesk_cache.json");

const SOL_MINT = "So11111111111111111111111111111111111111112";
const RUN_URL = "scriptable:///run/TradingDesk"; // tap -> open Scriptable and run this script (instant refresh)

async function getJSON(url, timeout = 8) {
  const r = new Request(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now());
  r.timeoutInterval = timeout;
  return await r.loadJSON();
}
// DexScreener: pair with highest liquidity where `mint` is the base token (priceUsd = that token's price)
async function dexPrice(mint) {
  const d = await getJSON("https://api.dexscreener.com/latest/dex/tokens/" + mint);
  const ps = ((d && d.pairs) || []).filter(p => p.baseToken && p.baseToken.address === mint && p.priceUsd);
  if (!ps.length) throw new Error("no pair");
  ps.sort((a, b) => num(b.liquidity && b.liquidity.usd) - num(a.liquidity && a.liquidity.usd));
  return { price: Number(ps[0].priceUsd), mcap: ps[0].marketCap || ps[0].fdv || null };
}
const isPosObj = (p) => p && typeof p === "object" && !Array.isArray(p) && p.mint;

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
  // ---- live prices (every refresh) ----
  try {
    const p = s.open_position;
    const jobs = [dexPrice(SOL_MINT)];
    if (isPosObj(p)) jobs.push(dexPrice(p.mint));
    const res = await Promise.all(jobs);
    const solPx = res[0].price;
    const usdc = num(s.usdc, NaN), sol = num(s.sol, NaN);
    if (!isFinite(usdc) || !isFinite(sol)) throw new Error("no balances in status");
    let posVal = 0;
    if (isPosObj(p)) {
      if (res.length < 2) throw new Error("no token price");
      const px = res[1].price;
      p.price = px; posVal = num(p.amount) * px;
      p.value_usd = posVal;
      if (p.cost_usd) { p.pnl_usd = posVal - num(p.cost_usd); p.pnl_pct = (posVal / num(p.cost_usd) - 1) * 100; }
      if (res[1].mcap) p.mcap = res[1].mcap;
    }
    const total = usdc + sol * solPx + posVal;
    s.equity = total; s.sol_price = solPx;
    const start = num(s.start, 35) || 35, target = num(s.target, 1400) || 1400;
    if (s.state !== "WAITING_FUNDS") {
      s.pnl_usd = total - start; s.pnl_pct = (total / start - 1) * 100;
      s.progress_pct = Math.min(100, total / target * 100); s.multiple = total / start;
    }
    s.as_of = new Date().toISOString(); s.price_src = "live";
  } catch (e) { /* keep status.json / cached values */ }
  return s;
}

// ---------- formatting ----------
const num = (x, d = 0) => { const n = Number(x); return isFinite(n) ? n : d; };
const money = (n) => "$" + num(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyShort = (n) => { n = num(n); return n >= 1000 ? "$" + (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + "k" : money(n); };
const pct1 = (n) => { const v = Math.abs(num(n)); return (v >= 10 ? v.toFixed(0) : v.toFixed(1)) + "%"; };
const arrow = (n) => num(n) > 0 ? "▲" : num(n) < 0 ? "▼" : "•";
const signed = (n) => (num(n) >= 0 ? "+" : "−") + money(Math.abs(num(n)));

function stateLabel(s) {
  if (s.offline) return "OFFLINE";
  return { TRADING: "LIVE", WAITING_FUNDS: "WAITING", STOPPED_FLOOR: "STOPPED", TARGET_REACHED: "GOAL ✓", PAUSED: "PAUSED" }[s.state] || String(s.state || "");
}

// open_position: null | "YELLOW +4.1%" | {symbol, pnl_pct, ...}
function positionText(p, short) {
  if (p === null || p === undefined || p === "" || p === false) return "scanning…";
  if (typeof p === "string" || typeof p === "number") return String(p);
  if (Array.isArray(p)) return p.length ? positionText(p[0], short) : "scanning…";
  if (typeof p === "object") {
    const sym = p.symbol || p.ticker || p.name || p.token || p.coin || "position";
    let out = String(sym).toUpperCase();
    const pc = p.pnl_pct !== undefined ? p.pnl_pct : (p.change_pct !== undefined ? p.change_pct : p.pct);
    if (pc !== undefined && pc !== null && isFinite(Number(pc))) out += " " + arrow(pc) + pct1(pc);
    else if (!short && p.size_usd !== undefined) out += " " + money(p.size_usd);
    return out;
  }
  return "scanning…";
}

function updatedText(s) {
  let d = null;
  if (s.as_of) d = new Date(s.as_of);
  else if (s.updated_at) d = new Date(s.updated_at);
  else if (s.updated_epoch) d = new Date(num(s.updated_epoch) * 1000);
  if (!d || isNaN(d.getTime())) return "";
  let h = d.getHours(); const m = String(d.getMinutes()).padStart(2, "0");
  const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
  return h + ":" + m + " " + ap;
}

// ---------- drawing ----------
function ctx(w, h) {
  const dc = new DrawContext(); dc.size = new Size(w, h); dc.opaque = false; dc.respectScreenScale = true; return dc;
}
function roundRect(dc, rect, radius, color) {
  const p = new Path(); p.addRoundedRect(rect, radius, radius); dc.addPath(p); dc.setFillColor(color); dc.fillPath();
}
// thin rounded progress bar with a dot at the end
function barImage(pct, w, h, fg, bg, dot) {
  const dc = ctx(w, h);
  const r = h / 2;
  roundRect(dc, new Rect(0, 0, w, h), r, bg);
  const frac = Math.min(1, Math.max(0, num(pct) / 100));
  const fw = Math.max(h, w * frac);
  roundRect(dc, new Rect(0, 0, fw, h), r, fg);
  if (dot) { const d = h * 2.2; dc.setFillColor(fg); dc.fillEllipse(new Rect(Math.min(w - d, Math.max(0, fw - d / 2)), (h - d) / 2, d, d)); }
  return dc.getImage();
}
// progress ring
function ringImage(pct, size, fg, track, lw) {
  const dc = ctx(size, size);
  const c = size / 2, R = size / 2 - lw;
  dc.setLineWidth(lw);
  dc.setStrokeColor(track); dc.strokeEllipse(new Rect(lw, lw, size - 2 * lw, size - 2 * lw));
  const frac = Math.min(1, Math.max(0, num(pct) / 100));
  const steps = Math.max(2, Math.round(frac * 360));
  const arc = new Path();
  for (let i = 0; i <= steps; i++) {
    const a = (-90 + i * (360 * frac) / steps) * Math.PI / 180;
    const pt = new Point(c + R * Math.cos(a), c + R * Math.sin(a));
    i === 0 ? arc.move(pt) : arc.addLine(pt);
  }
  dc.setStrokeColor(fg); dc.addPath(arc); dc.strokePath();
  // end dot
  const ae = (-90 + 360 * frac) * Math.PI / 180;
  dc.setFillColor(fg); dc.fillEllipse(new Rect(c + R * Math.cos(ae) - lw * 0.9, c + R * Math.sin(ae) - lw * 0.9, lw * 1.8, lw * 1.8));
  return dc.getImage();
}
// sparkline with soft glow + area fill
function sparkImage(history, w, h, color, glow) {
  const dc = ctx(w, h);
  let v = (history || []).map(x => num(x.v)).filter(x => isFinite(x));
  if (v.length > 40) v = v.slice(v.length - 40);
  const pad = 4;
  if (v.length < 2) {
    dc.setStrokeColor(new Color(color.hex, 0.5)); dc.setLineWidth(2);
    const p = new Path(); p.move(new Point(pad, h / 2)); p.addLine(new Point(w - pad, h / 2)); dc.addPath(p); dc.strokePath();
    return dc.getImage();
  }
  const lo = Math.min(...v), hi = Math.max(...v), rng = (hi - lo) || 1;
  const pt = (i) => new Point(pad + i / (v.length - 1) * (w - 2 * pad), h - pad - (v[i] - lo) / rng * (h - 2 * pad));
  // area
  const area = new Path(); area.move(new Point(pt(0).x, h));
  for (let i = 0; i < v.length; i++) area.addLine(pt(i));
  area.addLine(new Point(pt(v.length - 1).x, h)); area.closeSubpath();
  dc.addPath(area); dc.setFillColor(new Color(color.hex, 0.14)); dc.fillPath();
  const line = new Path(); line.move(pt(0));
  for (let i = 1; i < v.length; i++) line.addLine(pt(i));
  if (glow) { dc.setStrokeColor(new Color(color.hex, 0.25)); dc.setLineWidth(7); dc.addPath(line); dc.strokePath(); }
  dc.setStrokeColor(color); dc.setLineWidth(2.5); dc.addPath(line); dc.strokePath();
  const last = pt(v.length - 1);
  dc.setFillColor(new Color(color.hex, 0.3)); dc.fillEllipse(new Rect(last.x - 6, last.y - 6, 12, 12));
  dc.setFillColor(color); dc.fillEllipse(new Rect(last.x - 3, last.y - 3, 6, 6));
  return dc.getImage();
}
function addImg(stack, img, w, h) { const i = stack.addImage(img); i.imageSize = new Size(w, h); i.applyFittingContentMode(); return i; }

// ---------- layouts ----------
function lockRect(w, s) {
  w.addAccessoryWidgetBackground = false;
  const top = w.addStack(); top.centerAlignContent();
  const eq = top.addText(money(s.equity)); eq.font = Font.boldMonospacedSystemFont(20); eq.minimumScaleFactor = 0.6; eq.lineLimit = 1;
  top.addSpacer(4);
  const pl = top.addText(arrow(s.pnl_pct) + pct1(s.pnl_pct)); pl.font = Font.semiboldSystemFont(12); pl.minimumScaleFactor = 0.7;
  top.addSpacer();
  w.addSpacer(2);
  addImg(w, barImage(s.progress_pct, 300, 10, WHITE, new Color("#ffffff", 0.3), false), 150, 5);
  w.addSpacer(2);
  const pos = positionText(s.open_position, true);
  const bot = w.addStack(); bot.centerAlignContent();
  const b = bot.addText(pos); b.font = Font.mediumSystemFont(11); b.lineLimit = 1; b.minimumScaleFactor = 0.7;
  bot.addSpacer();
  const up = updatedText(s);
  const g = bot.addText(up ? "as of " + up : num(s.progress_pct).toFixed(1) + "% → " + moneyShort(s.target || 1400)); g.font = Font.systemFont(10); g.minimumScaleFactor = 0.7;
}

function lockCircle(w, s) {
  w.addAccessoryWidgetBackground = true;
  w.setPadding(0, 0, 0, 0);
  w.addSpacer();
  const row = w.addStack(); row.addSpacer();
  const st = row.addStack(); st.backgroundImage = ringImage(s.progress_pct, 160, WHITE, new Color("#ffffff", 0.3), 12);
  st.size = new Size(58, 58); st.layoutVertically(); st.centerAlignContent();
  row.addSpacer();
  st.addSpacer();
  const t = st.addText(num(s.progress_pct).toFixed(1) + "%"); t.font = Font.boldSystemFont(13); t.centerAlignText(); t.minimumScaleFactor = 0.6;
  const l = st.addText("to " + moneyShort(s.target || 1400)); l.font = Font.systemFont(8); l.centerAlignText();
  st.addSpacer();
  w.addSpacer();
}

function lockInline(w, s) {
  w.addText(`${money(s.equity)} ${arrow(s.pnl_pct)}${pct1(s.pnl_pct)} · ${num(s.progress_pct).toFixed(1)}% to ${moneyShort(s.target || 1400).replace("$", "")}`);
}

function homeCard(w, s, fam) {
  const small = fam === "small";
  const pos = num(s.pnl_usd) >= 0;
  const accent = pos ? NEON_GREEN : NEON_RED;
  const g = new LinearGradient();
  g.colors = [new Color("#0b1220"), new Color("#05070d")];
  g.locations = [0, 1]; g.startPoint = new Point(0, 0); g.endPoint = new Point(1, 1);
  w.backgroundGradient = g;
  w.setPadding(small ? 12 : 14, small ? 12 : 16, small ? 10 : 12, small ? 12 : 16);

  // header
  const head = w.addStack(); head.centerAlignContent();
  const brand = head.addText("◆ TRADING DESK"); brand.font = Font.boldSystemFont(small ? 9 : 11); brand.textColor = NEON_CYAN;
  head.addSpacer();
  const st = head.addText("● " + stateLabel(s)); st.font = Font.boldSystemFont(small ? 9 : 11); st.textColor = s.offline ? MUTED : accent;
  w.addSpacer(small ? 4 : 6);

  // equity + P&L
  const row = w.addStack(); row.centerAlignContent();
  const eq = row.addText(money(s.equity)); eq.font = Font.heavySystemFont(small ? 26 : 36); eq.textColor = WHITE; eq.minimumScaleFactor = 0.5; eq.lineLimit = 1;
  row.addSpacer();
  if (!small) {
    const pill = row.addStack(); pill.layoutVertically();
    const p1 = pill.addText(arrow(s.pnl_pct) + " " + pct1(s.pnl_pct)); p1.font = Font.boldSystemFont(16); p1.textColor = accent; p1.rightAlignText();
    const p2 = pill.addText(signed(s.pnl_usd) + " from " + moneyShort(s.start || 35)); p2.font = Font.mediumSystemFont(10); p2.textColor = MUTED; p2.rightAlignText();
  }
  if (small) {
    const p1 = w.addText(arrow(s.pnl_pct) + " " + pct1(s.pnl_pct) + "  " + signed(s.pnl_usd)); p1.font = Font.boldSystemFont(11); p1.textColor = accent; p1.lineLimit = 1; p1.minimumScaleFactor = 0.6;
  }

  // sparkline
  w.addSpacer(small ? 3 : 4);
  addImg(w, sparkImage(s.history, small ? 280 : 640, small ? 60 : 90, accent, true), small ? 134 : 310, small ? 28 : 44);

  // progress to target
  w.addSpacer(small ? 4 : 6);
  addImg(w, barImage(s.progress_pct, small ? 280 : 640, 12, accent, new Color("#ffffff", 0.12), true), small ? 134 : 310, 6);
  w.addSpacer(3);
  const pr = w.addStack(); pr.centerAlignContent();
  const pl = pr.addText(num(s.progress_pct).toFixed(1) + "% to " + moneyShort(s.target || 1400)); pl.font = Font.semiboldSystemFont(small ? 9 : 11); pl.textColor = new Color("#d6e2ee");
  pr.addSpacer();
  const wl = pr.addText(small ? `${num(s.wins)}W ${num(s.losses)}L` : `${num(s.wins)}W · ${num(s.losses)}L · ${num(s.trades)} trades`); wl.font = Font.mediumSystemFont(small ? 9 : 11); wl.textColor = MUTED;

  // position + updated
  w.addSpacer(small ? 3 : 5);
  const foot = w.addStack(); foot.centerAlignContent();
  const hasPos = !(s.open_position === null || s.open_position === undefined || s.open_position === "");
  const pt = foot.addText((hasPos ? "◉ " : "◎ ") + positionText(s.open_position, small)); pt.font = Font.semiboldSystemFont(small ? 10 : 12); pt.textColor = hasPos ? NEON_CYAN : MUTED; pt.lineLimit = 1; pt.minimumScaleFactor = 0.6;
  foot.addSpacer();
  const up = updatedText(s);
  if (up) { const u = foot.addText("as of " + up + (s.price_src === "live" ? "" : s.offline ? " (cached)" : " (saved)")); u.font = Font.systemFont(small ? 9 : 10); u.textColor = MUTED; }
}

async function build() {
  const s = await load();
  const w = new ListWidget();
  w.url = RUN_URL;
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
  const fam = config.widgetFamily || "medium"; // in-app run -> preview medium
  if (!s) {
    w.backgroundColor = new Color("#05070d");
    const t = w.addText("TradingDesk: no data yet"); t.textColor = WHITE; t.font = Font.semiboldSystemFont(12);
    return { w, fam };
  }
  s.target = num(s.target, 1400) || 1400;
  s.progress_pct = s.progress_pct !== undefined ? num(s.progress_pct) : Math.min(100, num(s.equity) / s.target * 100);
  if (fam === "accessoryInline") lockInline(w, s);
  else if (fam === "accessoryCircular") lockCircle(w, s);
  else if (fam === "accessoryRectangular") lockRect(w, s);
  else homeCard(w, s, fam);
  return { w, fam };
}

const { w: widget, fam } = await build();
if (config.runsInWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();
