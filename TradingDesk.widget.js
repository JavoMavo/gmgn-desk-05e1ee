// Trading Desk — lock screen widget for Scriptable (iOS 16+). Reads status.json written by Nori.
// Works as: accessoryRectangular (main), accessoryCircular (progress ring), accessoryInline, and small/medium home widgets.
const URL_STATUS = "https://javomavo.github.io/gmgn-desk-05e1ee/status.json";
const PAGE_URL = URL_STATUS.replace("status.json", "");
const fm = FileManager.local();
const cache = fm.joinPath(fm.documentsDirectory(), "tradingdesk_cache.json");

async function load() {
  try {
    const r = new Request(URL_STATUS + "?t=" + Date.now());
    r.timeoutInterval = 10;
    const s = await r.loadJSON();
    fm.writeString(cache, JSON.stringify(s));
    return s;
  } catch (e) {
    if (fm.fileExists(cache)) { const s = JSON.parse(fm.readString(cache)); s.stale = true; return s; }
    return null;
  }
}
const money = (n) => "$" + Number(n).toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const stateLabel = (s) => ({TRADING: "Live", WAITING_FUNDS: "Waiting", STOPPED_FLOOR: "Stopped", TARGET_REACHED: "GOAL", PAUSED: "Paused"}[s.state] || s.state);

function spark(history, w, h, color) {
  const dc = new DrawContext(); dc.size = new Size(w, h); dc.opaque = false; dc.respectScreenScale = true;
  const v = (history || []).map(x => x.v);
  dc.setStrokeColor(color); dc.setLineWidth(2);
  if (v.length > 1) {
    const lo = Math.min(...v), hi = Math.max(...v), r = (hi - lo) || 1;
    const pt = (i) => new Point(i / (v.length - 1) * (w - 4) + 2, h - 3 - (v[i] - lo) / r * (h - 6));
    const p = new Path(); p.move(pt(0)); for (let i = 1; i < v.length; i++) p.addLine(pt(i));
    dc.addPath(p); dc.strokePath();
  } else { const p = new Path(); p.move(new Point(2, h - 3)); p.addLine(new Point(w - 2, h - 3)); dc.addPath(p); dc.strokePath(); }
  return dc.getImage();
}
function ring(pct, size) {
  const dc = new DrawContext(); dc.size = new Size(size, size); dc.opaque = false; dc.respectScreenScale = true;
  const c = size / 2, R = size / 2 - 5;
  dc.setLineWidth(5); dc.setStrokeColor(new Color("#ffffff", 0.3));
  const bg = new Path(); bg.addEllipse(new Rect(5, 5, size - 10, size - 10)); dc.addPath(bg); dc.strokePath();
  dc.setStrokeColor(Color.white());
  const steps = Math.max(1, Math.round(Math.min(100, Math.max(pct, 1)) * 3.6));
  const arc = new Path();
  for (let i = 0; i <= steps; i++) { const a = (-90 + i) * Math.PI / 180; const pt = new Point(c + R * Math.cos(a), c + R * Math.sin(a)); i === 0 ? arc.move(pt) : arc.addLine(pt); }
  dc.addPath(arc); dc.strokePath();
  return dc.getImage();
}
function bar(widget, pct, w) {
  const dc = new DrawContext(); dc.size = new Size(w, 6); dc.opaque = false; dc.respectScreenScale = true;
  dc.setFillColor(new Color("#ffffff", 0.3)); dc.fillRect(new Rect(0, 0, w, 6));
  dc.setFillColor(Color.white()); dc.fillRect(new Rect(0, 0, Math.max(2, w * Math.min(100, pct) / 100), 6));
  const i = widget.addImage(dc.getImage()); i.imageSize = new Size(w, 6);
}

async function build() {
  const s = await load();
  const w = new ListWidget();
  w.url = PAGE_URL;
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000); // hint only; iOS decides the real refresh time
  const fam = config.widgetFamily || "accessoryRectangular";
  if (!s) { w.addText("Trading Desk: no data"); return w; }
  const green = new Color("#2bff7a");
  if (fam === "accessoryInline") {
    w.addText(`${money(s.equity)} · ${s.progress_pct}% of $1,400`); return w;
  }
  if (fam === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true;
    const st = w.addStack(); st.layoutVertically(); st.centerAlignContent();
    const img = st.addImage(ring(s.progress_pct, 52)); img.imageSize = new Size(44, 44); img.centerAlignImage();
    const t = w.addText(Math.round(s.progress_pct) + "%"); t.font = Font.boldSystemFont(11); t.centerAlignText();
    return w;
  }
  if (fam === "accessoryRectangular") {
    w.addAccessoryWidgetBackground = true;
    const top = w.addStack(); top.centerAlignContent();
    const a = top.addText("Trading Desk"); a.font = Font.semiboldSystemFont(12); top.addSpacer();
    const b = top.addText(`${stateLabel(s)}${s.stale ? " (old)" : ""}`); b.font = Font.systemFont(11);
    const eq = w.addText(money(s.equity)); eq.font = Font.boldSystemFont(22); eq.minimumScaleFactor = 0.6;
    bar(w, s.progress_pct, 150);
    const c = w.addText(`${s.progress_pct}% of $1,400 · ${s.pnl_usd >= 0 ? "+" : ""}${money(s.pnl_usd)}`); c.font = Font.systemFont(10); c.minimumScaleFactor = 0.7;
    return w;
  }
  // home screen small/medium/large: full color card
  w.backgroundColor = new Color("#0a1812"); w.setPadding(12, 14, 12, 14);
  const top = w.addStack(); top.centerAlignContent();
  const l = top.addStack(); l.layoutVertically();
  const n = l.addText("Trading Desk"); n.textColor = Color.white(); n.font = Font.semiboldSystemFont(13);
  const lv = l.addText(`● ${stateLabel(s)} · ${s.progress_pct}% of target`); lv.textColor = green; lv.font = Font.systemFont(10);
  top.addSpacer();
  const r = top.addStack(); r.layoutVertically();
  const eq = r.addText(money(s.equity)); eq.textColor = Color.white(); eq.font = Font.heavySystemFont(24); eq.minimumScaleFactor = 0.6;
  const m = r.addText(s.state === "WAITING_FUNDS" ? "waiting for funds" : s.multiple.toFixed(2) + "×"); m.textColor = s.pnl_usd < 0 ? new Color("#ff5a5f") : green; m.font = Font.boldSystemFont(12); m.rightAlignText();
  w.addSpacer(6);
  const sp = w.addImage(spark(s.history, 300, 70, green)); sp.imageSize = new Size(fam === "small" ? 130 : 290, 36);
  w.addSpacer(4);
  const lt = w.addText(s.open_position ? "Open: " + s.open_position : s.last_trade); lt.textColor = new Color("#c9ded2"); lt.font = Font.systemFont(11); lt.lineLimit = 2;
  return w;
}
const widget = await build();
if (config.runsInWidget) Script.setWidget(widget);
else { await widget.presentAccessoryRectangular(); }
Script.complete();
