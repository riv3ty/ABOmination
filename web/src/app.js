// Die eigentliche App (Dashboard, Tabelle, Dialoge, Sync). Wird nach dem Entsperren über startApp() gestartet;
// beim Import werden nur Funktionen definiert und Event-Handler an das (statische) Markup gehängt.
import { Vault } from "./vault.js";
import { $, esc } from "./lib/dom.js";
import { CYCLES, STATUS, USAGE, CURRENCIES, FALLBACK_RATES } from "./lib/constants.js";
import { parseISO, toISO, fmtDate, today, daysBetween, addDays, whenText } from "./lib/dates.js";
import { money, convertWith } from "./lib/money.js";
import { calcRate, instModel, simulate } from "./lib/loan.js";
import { uid, normalizeSub, clean, computeView, catName, catColor } from "./lib/model.js";
import { optimize as optimizeWith } from "./lib/optimize.js";
import { computeReminders as remindersFor } from "./lib/reminders.js";
import { buildIcs } from "./lib/ics.js";
import { analyzeStatement } from "./lib/bank.js";
import { buildBackup, parseBackup } from "./lib/backup.js";
import { KEYS, mergeAch } from "./lib/merge.js";
import { mergeBookings, monthlyBookings, monthlyCommitments, normalizeBooking } from "./lib/budget.js";
import { evaluate, formatNumber } from "./lib/calc.js";
import { pushSupported, needsInstall, newPushKey, storeDeviceKey, currentSubscription, enablePush, disablePush, pushStatus, uploadSchedule, sendTest } from "./push.js";
import { buildPushPlan } from "./lib/pushplan.js";
import { groupsForSubs, pickDeals, searchDeals, searchLinks } from "./lib/deals.js";
import { api as dealsApi } from "./server/store.js";
import { TILES, SIZE_LABEL, defaultLayout, normalizeLayout, isDefault, sizeOf, move, toggleHidden, cycleSize } from "./lib/layout.js";
import { LIST_TYPES, emptyLists, normalizeLists, seedFromSubs, namesOf, addItem, renameItem, removeItem, usageCount, renameInSubs, cleanName } from "./lib/lists.js";
import { calcSalary, sanitizeIncome, leftover, STATES, SALARY_YEAR, INCOME_DEFAULT } from "./lib/salary.js";

/* ================= Konstanten ================= */
const KEY = "abo-manager-v1", META_KEY = "abo-manager-meta", SET_KEY = "abo-manager-settings",
      RATES_KEY = "abo-manager-rates", NOTIF_KEY = "abo-manager-notified", ACH_KEY = "abo-manager-achievements",
      INCOME_KEY = "abo-manager-income", LISTS_KEY = "abo-manager-lists", PUSH_KEY = "abo-manager-push";


/* ================= Speicher ================= */
// Private Daten (Abos, Einstellungen, Sync-Zugang) liegen verschlüsselt im Profil-Tresor (Vault),
// alles andere (Wechselkurse, Benachrichtigungs-Merker) unverschlüsselt im localStorage.
const PRIVATE_KEYS = Object.values(KEYS);
const lsGet = (k, fb) => {
  if (PRIVATE_KEYS.includes(k)) return Vault.get(k, fb);
  try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fb; } catch { return fb; }
};
const lsSet = (k, v) => {
  if (PRIVATE_KEYS.includes(k)) return Vault.set(k, v);
  try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; }
};

// Zustand; befüllt in loadState() (erst nach dem Entsperren ist der Tresor lesbar)
let subs = [], meta = { updatedAt: 0 }, settings = {}, ratesInfo = null, rates = FALLBACK_RATES;
let income = null;                  // Gehaltsangaben (lib/salary.js) oder null
let bookings = [];
let lists = emptyLists();           // eigene Listen: Bankkonten, Anbieter, Zahlungsmittel (lib/lists.js)
let sort = { key: "next", dir: 1 };
let editId = null;

/* ================= Errungenschaften ================= */
const ACH_DEFAULT = {
  unlocked: {}, maxSubs: 0, cancelled: 0, cycleUpgrades: 0, installmentsPaid: 0, doneInstallmentIds: [],
  savedYearly: 0, optimizerActed: false, importedBank: false, exportedIcs: false, exportedJson: false,
  syncConnected: false, pwChanged: false
};
let ach = structuredClone(ACH_DEFAULT);
const saveAch = () => lsSet(ACH_KEY, ach);
let lastOptFlagged = new Set();     // IDs, die zuletzt in der Optimierung als Spar-Tipp auftauchten
const ACHIEVEMENTS = [
  { id: "first-sub", icon: "🎉", title: "Erste Schritte", desc: "Das erste Abo oder die erste Ratenzahlung angelegt.", test: c => c.a.maxSubs >= 1 },
  { id: "collector-5", icon: "📚", title: "Sammler", desc: "5 Abos gleichzeitig verwaltet.", test: c => c.a.maxSubs >= 5 },
  { id: "collector-10", icon: "🗂️", title: "Großverwalter", desc: "10 Abos gleichzeitig verwaltet.", test: c => c.a.maxSubs >= 10 },
  { id: "first-cancel", icon: "✂️", title: "Aufgeräumt", desc: "Das erste Abo gekündigt.", test: c => c.a.cancelled >= 1 },
  { id: "cancel-5", icon: "🥷", title: "Serienkündiger", desc: "5 Abos gekündigt.", test: c => c.a.cancelled >= 5 },
  { id: "debt-free", icon: "🏁", title: "Schuldenfrei", desc: "Eine Ratenzahlung vollständig abbezahlt.", test: c => c.a.installmentsPaid >= 1 },
  { id: "debt-free-3", icon: "💪", title: "Frei und ledig", desc: "3 Ratenzahlungen vollständig abbezahlt.", test: c => c.a.installmentsPaid >= 3 },
  { id: "yearly-switch", icon: "📅", title: "Jahresplaner", desc: "Von monatlicher auf jährliche Zahlung gewechselt.", test: c => c.a.cycleUpgrades >= 1 },
  { id: "optimizer", icon: "💡", title: "Optimierer", desc: "Einen Tipp aus der Optimierung umgesetzt und gekündigt.", test: c => c.a.optimizerActed },
  { id: "saver-100", icon: "💰", title: "Sparfuchs", desc: "Durch Kündigungen mindestens 100 € pro Jahr gespart.", test: c => c.a.savedYearly >= 100 },
  { id: "all-categorized", icon: "🏷️", title: "Alles sortiert", desc: "Jedem Abo eine Kategorie gegeben.", test: c => c.allCategorized },
  { id: "all-usage", icon: "🔍", title: "Selbsterkenntnis", desc: "Bei jedem aktiven Abo die Nutzung eingetragen.", test: c => c.allUsageSet },
  { id: "bank-import", icon: "🏦", title: "Kontodetektiv", desc: "Abos aus einem Kontoauszug erkannt.", test: c => c.a.importedBank },
  { id: "ics-export", icon: "📆", title: "Gut geplant", desc: "Die Kalender-Datei exportiert.", test: c => c.a.exportedIcs },
  { id: "json-export", icon: "💾", title: "Vorsorge getroffen", desc: "Eine Sicherung erstellt.", test: c => c.a.exportedJson },
  { id: "sync", icon: "☁️", title: "Vernetzt", desc: "Cloud-Sync eingerichtet.", test: c => c.a.syncConnected },
  { id: "foreign-currency", icon: "🌍", title: "Weltbürger", desc: "Ein Abo in einer Fremdwährung angelegt.", test: c => c.foreignCurrency },
  { id: "pw-changed", icon: "🔐", title: "Sicherheitsbewusst", desc: "Das Passwort geändert.", test: c => c.a.pwChanged },
  { id: "one-year", icon: "🕰️", title: "Ein Jahr dabei", desc: "Seit einem Jahr bei FineNance angemeldet.", test: c => c.profileAgeDays >= 365 }
];
function trackCancel(s) {
  ach.cancelled++;
  ach.savedYearly += convert(s.price * CYCLES[s.cycle].perMonth, s.currency, "EUR") * 12;   // immer in EUR (Schwelle „100 €“)
  if (lastOptFlagged.has(s.id)) ach.optimizerActed = true;
}
// wird am Ende von render() mit den aktuellen Abos aufgerufen: leitet Fortschritt ab und schaltet ggf. neu frei
function checkAchievements(rawSubs, viewSubs) {
  let changed = false;
  const activeCount = rawSubs.filter(s => s.status !== "cancelled").length;
  if (activeCount > ach.maxSubs) { ach.maxSubs = activeCount; changed = true; }
  for (const s of viewSubs) if (s.inst && s.state === "done" && !ach.doneInstallmentIds.includes(s.id)) {
    ach.doneInstallmentIds.push(s.id); ach.installmentsPaid++; changed = true;
  }
  const nonInstActive = rawSubs.filter(s => s.status !== "cancelled" && s.kind !== "installment");
  const ctx = {
    a: ach,
    allCategorized: rawSubs.length > 0 && rawSubs.every(s => s.category.trim()),
    allUsageSet: nonInstActive.length > 0 && nonInstActive.every(s => s.usage),
    foreignCurrency: rawSubs.some(s => s.currency !== settings.base),
    profileAgeDays: Vault.created ? (Date.now() - Vault.created) / 86400000 : 0
  };
  const newly = [];
  for (const def of ACHIEVEMENTS) if (!ach.unlocked[def.id] && def.test(ctx)) { ach.unlocked[def.id] = Date.now(); newly.push(def); changed = true; }
  if (changed) saveAch();
  const badge = $("#achCount"); if (badge) badge.textContent = `${Object.keys(ach.unlocked).length}/${ACHIEVEMENTS.length}`;
  renderAchTile();
  if (newly.length) showAchToasts(newly);
}
function renderAch() {
  const n = Object.keys(ach.unlocked).length;
  $("#achProgress").textContent = `${n} von ${ACHIEVEMENTS.length} freigeschaltet`;
  $("#achList").innerHTML = ACHIEVEMENTS.map(a => {
    const ts = ach.unlocked[a.id];
    return `<div class="ach-card${ts ? "" : " locked"}"><span class="ach-ic">${ts ? a.icon : "🔒"}</span>
      <div><b>${esc(a.title)}</b><div class="muted">${esc(a.desc)}</div>${ts ? `<div class="muted" style="margin-top:3px">${fmtDate(new Date(ts))}</div>` : ""}</div></div>`;
  }).join("");
}
// Kurzer Hinweis unten rechts, optional mit Aktion (z. B. „Rückgängig“)
function showToast(icon, text, actionLabel, onAction, ms = 8000) {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span class="ach-ic">${esc(icon)}</span><div style="flex:1"><span class="big">${esc(text)}</span></div>`
    + (actionLabel ? `<button class="btn small" type="button">${esc(actionLabel)}</button>` : "");
  const timer = setTimeout(() => el.remove(), ms);
  el.querySelector("button")?.addEventListener("click", () => { clearTimeout(timer); el.remove(); onAction?.(); });
  $("#toasts").appendChild(el);
}
function showAchToasts(list) {
  const wrap = $("#toasts");
  list.forEach((a, i) => setTimeout(() => {
    const el = document.createElement("div");
    el.className = "toast";
    el.innerHTML = `<span class="ach-ic">${a.icon}</span><div><b>Errungenschaft freigeschaltet</b><span class="big">${esc(a.title)}</span></div>`;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 6000);
  }, i * 400));
}
$("#btnAch").onclick = () => { renderAch(); $("#dlgAch").showModal(); };
$("#achClose").onclick = () => $("#dlgAch").close();
document.addEventListener("abo:pwchanged", () => { ach.pwChanged = true; saveAch(); checkAchievements(subs, view()); });


// Beide Schlüssel liegen im Tresor; ein Fehlschlag beim (asynchronen) Verschlüsseln/Speichern meldet Vault.flush() selbst.
function persist() { lsSet(KEY, subs); lsSet(META_KEY, meta); }
function save() { meta.updatedAt = Date.now(); persist(); schedulePush(); schedulePlanUpload(); }
// changedAt: beim Zusammenführen zweier Stände (Server-Sync) gewinnt die zuletzt geänderte Seite
const saveSettings = () => { settings.changedAt = Date.now(); return lsSet(SET_KEY, settings); };
const saveBookings = () => lsSet(KEYS.BOOKINGS, bookings);
const saveLists = () => lsSet(LISTS_KEY, lists);
// Entfernen speichert einen Merker statt nichts, damit der Abgleich das Gehalt nicht vom anderen Gerät zurückholt
const saveIncome = () => lsSet(INCOME_KEY, income ? { ...income, changedAt: Date.now() } : { removed: true, changedAt: Date.now() });


/* ================= Währungen ================= */
const mb = v => money(v, settings.base);
const convert = (amount, from, to = settings.base) => convertWith(rates, amount, from, to);
async function refreshRates(manual) {
  try {
    // Server-Konto: Kurse über den eigenen Server (zwischengespeichert, kein externer Aufruf aus dem Browser)
    const r = await fetch(Vault.mode === "server" ? "/api/rates" : "https://api.frankfurter.dev/v1/latest?base=EUR");
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    rates = { EUR: 1, ...j.rates };
    ratesInfo = { date: j.date, rates, fetchedAt: Date.now() };
    lsSet(RATES_KEY, ratesInfo);
    render(); renderSettingsInfo();
  } catch {
    if (manual) alert("Wechselkurse konnten nicht geladen werden (keine Internetverbindung?). Es werden gespeicherte bzw. Näherungswerte verwendet.");
  }
}
function needRates() { return settings.base !== "EUR" || subs.some(s => s.currency !== "EUR"); }
function maybeRefreshRates() {
  const stale = !ratesInfo || Date.now() - ratesInfo.fetchedAt > 86400000;
  if (stale && needRates()) refreshRates(false);
}

/* ================= Auswertung ================= */
// Dünne Hüllen um die reinen Funktionen aus lib/ (dort getestet), gebunden an den aktuellen Zustand
const view = () => computeView(subs, convert);
const optimize = all => optimizeWith(all, { fmt: mb, convert });
const computeReminders = () => remindersFor(view(), settings);
function exportIcs() { download("abos-kalender.ics", buildIcs(view(), settings), "text/calendar;charset=utf-8"); }

function render() {
  const all = view();
  const active = all.filter(s => s.state === "active");
  const insts = active.filter(s => s.inst);
  const openRates = insts.reduce((a, s) => a + s.remainingBase, 0);
  const lastEnd = insts.reduce((a, s) => (!a || s.endDate > a ? s.endDate : a), null);
  const perMonth = active.reduce((a, s) => a + s.monthly, 0);
  const upcoming = [...active].sort((a, b) => a.next - b.next);
  const soon = upcoming.filter(s => s.inDays <= 30);
  const soonSum = soon.reduce((a, s) => a + convert(s.due, s.currency), 0);
  const first = upcoming[0];
  const deadline = remindersFor(active, settings).find(r => r.type === "cancel");

  // Kennzahlen als Bento-Kacheln (statische Kacheln, damit die Einblend-Animation nicht bei jedem Rendern neu startet)
  const top = [...active].sort((a, b) => b.monthly - a.monthly)[0];
  const optTotal = optimize(all).total;
  const mixMap = {}; active.forEach(s => { const c = catName(s); mixMap[c] = (mixMap[c] || 0) + s.monthly; });
  const mix = Object.entries(mixMap).sort((a, b) => b[1] - a[1]), mixTotal = mix.reduce((a, [, v]) => a + v, 0);
  const mixTop = mix.slice(0, 4), mixRest = mixTotal - mixTop.reduce((a, [, v]) => a + v, 0);
  const dateLong = new Date().toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  $("#tHero").innerHTML = `
    <div>
      <div class="eyebrow">Übersicht · ${esc(dateLong)}</div>
      <div class="eyebrow month-label">Pro Monat</div>
      <div class="display">${mb(perMonth)}</div>
      <p class="lede">${active.length
        ? `${active.length} aktive Abos und Ratenkäufe – zusammen <em>${mb(perMonth * 12)}</em> im Jahr.${top ? ` Der größte Posten ist ${esc(top.name)} mit ${mb(top.monthly)} pro Monat.` : ""}`
        : "Noch nichts erfasst. Lege dein erstes Abo an – ab dann siehst du hier, was wirklich jeden Monat abgeht."}</p>
    </div>
    <div class="iboxes">
      <div class="ibox"><span class="ic-c">${ICON.clock}</span><div><div class="k">Nächste Zahlung</div><div class="v${first && first.inDays <= settings.remindDays ? " warn" : ""}">${first ? `${esc(first.name)} · ${whenText(first.inDays)} fällig` : "Keine anstehend"}</div></div></div>
      <div class="ibox"><span class="ic-c">${ICON.calendar}</span><div><div class="k">Kündigungsfristen</div><div class="v${deadline ? " warn" : ""}">${deadline ? esc(deadline.title) : "Keine Frist steht bald an"}</div></div></div>
      <div class="ibox"><span class="ic-c">${ICON.bulb}</span><div><div class="k">Sparpotenzial</div><div class="v">${optTotal > 0 ? `bis zu ${mb(optTotal)}/Jahr` : "Keine Hinweise"}</div></div></div>
    </div>
    ${mixTotal > 0 ? `<div class="mix"><div class="eyebrow">Verteilung nach Kategorie</div>
      <div class="mix-bar">${mixTop.map(([c, v]) => `<i style="flex:${v};background:${catColor(c)}" title="${esc(c)}: ${esc(mb(v))}"></i>`).join("")}${mixRest > 0.005 ? `<i style="flex:${mixRest};background:var(--line-strong)" title="Weitere: ${esc(mb(mixRest))}"></i>` : ""}</div>
      <div class="mix-leg">${mixTop.map(([c, v]) => `<span><i style="background:${catColor(c)}"></i>${esc(c)} ${Math.round(v / mixTotal * 100)} %</span>`).join("")}${mixRest > 0.005 ? `<span><i style="background:var(--line-strong)"></i>Weitere ${Math.round(mixRest / mixTotal * 100)} %</span>` : ""}</div></div>` : ""}`;
  $("#tHero").classList.toggle("tall", insts.length > 0);
  $("#tYear").innerHTML = `<div class="tile-top"><span class="eyebrow">Pro Jahr</span><span class="ic-c">${ICON.trend}</span></div>
    <div><div class="num-serif">${mb(perMonth * 12)}</div><div class="muted small" style="margin-top:8px">hochgerechnet</div></div>`;
  $("#t30").innerHTML = `<div class="tile-top"><span class="eyebrow">Nächste 30 Tage</span><span class="ic-c">${ICON.calendar}</span></div>
    <div><div class="num-serif">${mb(soonSum)}</div><div class="muted small" style="margin-top:8px">${soon.length} Zahlung${soon.length === 1 ? "" : "en"}</div></div>`;
  $("#tOpen").hidden = !insts.length;
  if (insts.length) $("#tOpen").innerHTML = `<div class="tile-top"><span class="eyebrow">Offene Raten</span><span class="ic-c">${ICON.receipt}</span></div>
    <div><div class="num-serif">${mb(openRates)}</div><div class="muted small" style="margin-top:8px">${insts.length} Ratenzahlung${insts.length > 1 ? "en" : ""} · letzte Rate ${lastEnd.toLocaleDateString("de-DE", { month: "2-digit", year: "numeric" })}</div></div>`;

  const byCat = {};
  active.forEach(s => { const c = catName(s); byCat[c] = (byCat[c] || 0) + s.monthly; });
  const entries = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const max = entries[0]?.[1] || 1;
  $("#cats").innerHTML = entries.length ? entries.map(([c, v]) => `
    <div class="bar-row"><span title="${esc(c)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c)}</span>
    <div class="bar-track"><div class="bar-fill" style="width:${(v / max * 100).toFixed(1)}%;background:${catColor(c)}"></div></div>
    <span class="amt">${mb(v)}</span></div>`).join("") : `<div class="muted">Keine Daten.</div>`;

  const UP_SHORT = 5;
  $("#upcoming").innerHTML = soon.length ? soon.map((s, i) => `
    <div class="up${i >= UP_SHORT ? " more" : ""}"><div><div class="name">${esc(s.name)}</div><div class="muted" style="font-size:13px">${fmtDate(s.next)} · ${whenText(s.inDays)}</div></div>
    <div style="font-variant-numeric:tabular-nums;font-family:var(--f-head);font-weight:700">${money(s.due, s.currency)}</div></div>`).join("")
    + (soon.length > UP_SHORT ? `<button class="btn small up-toggle" type="button">Alle ${soon.length} Zahlungen anzeigen</button>` : "")
    : `<div class="muted">Keine Zahlungen in den nächsten 30 Tagen.</div>`;
  renderTimeline(soon);

  const cats = [...new Set(subs.map(catName))].sort((a, b) => a.localeCompare(b, "de"));
  const cur = $("#fCat").value;
  $("#fCat").innerHTML = `<option value="">Alle Kategorien</option>` + cats.map(c => `<option${c === cur ? " selected" : ""}>${esc(c)}</option>`).join("");
  $("#catList").innerHTML = cats.map(c => `<option value="${esc(c)}">`).join("");

  const accs = [...new Map(subs.filter(s => s.account).map(s => [s.account.toLowerCase(), s.account])).values()].sort((a, b) => a.localeCompare(b, "de"));
  const curAcc = $("#fAcc").value;
  $("#fAcc").innerHTML = `<option value="">Alle Bankkonten</option>` + accs.map(a => `<option${a === curAcc ? " selected" : ""}>${esc(a)}</option>`).join("")
    + (subs.some(s => !s.account) && accs.length ? `<option value="${NO_ACC_FILTER}"${curAcc === NO_ACC_FILTER ? " selected" : ""}>Ohne Bankkonto</option>` : "");
  renderAccounts(active);
  renderInstallments(all);
  renderSalary();

  const q = $("#q").value.trim().toLowerCase(), fs = $("#fStatus").value, fc = $("#fCat").value, fk = $("#fKind").value, fa = $("#fAcc").value;
  const list = all.filter(s =>
    (!fs || s.state === fs) && (!fc || catName(s) === fc) && (!fk || s.kind === fk) &&
    (!fa || (fa === NO_ACC_FILTER ? !s.account : s.account.toLowerCase() === fa.toLowerCase())) &&
    (!q || [s.name, s.category, s.payment, s.account, s.provider, s.notes].some(x => (x || "").toLowerCase().includes(q))));
  const get = { name: s => s.name.toLowerCase(), price: s => s.priceBase, monthly: s => s.monthly, next: s => +s.next, status: s => s.state };
  list.sort((a, b) => { const x = get[sort.key](a), y = get[sort.key](b); return (x > y ? 1 : x < y ? -1 : 0) * sort.dir; });

  $("#empty").hidden = subs.length > 0;
  renderOpt(all);
  $("#rows").innerHTML = list.map(s => {
    const deadline = s.state === "active" && !s.inst && s.noticeDays > 0 ? addDays(s.next, -s.noticeDays) : null;
    const pct = s.totalAmt > 0 ? Math.min(100, s.paidAmt / s.totalAmt * 100) : 100;
    const prog = s.inst ? `<div class="prog"><div style="width:${pct.toFixed(0)}%"></div></div>
      <div class="muted small">${s.byAmount ? `${money(s.paidAmt, s.currency)} von ${money(s.totalAmt, s.currency)} bezahlt` : `${s.paid} von ${s.totalPayments} Raten bezahlt`}${s.remaining ? ` · noch ${money(s.remainingAmt, s.currency)}${s.byAmount ? ` (${s.remaining} Rate${s.remaining > 1 ? "n" : ""})` : ""} · letzte Rate ${fmtDate(s.endDate)}` : ""}</div>`
      + (s.loan ? `<div class="muted small">Kaufpreis ${money(s.principal, s.currency)}${s.interestRate > 0 ? ` · ${String(s.interestRate).replace(".", ",")} % p. a.` : " · zinslos"} · Gesamtkosten ${money(s.loan.total, s.currency)}${s.loan.interest > 0 ? ` (davon Zinsen ${money(s.loan.interest, s.currency)})` : ""}</div>` : "") : "";
    const dl = deadline ? daysBetween(today(), deadline) : null;
    const warn = dl !== null && dl >= 0 && dl <= 14 ? `<div class="warn">⚠ Kündigen bis ${fmtDate(deadline)} (${whenText(dl)})</div>` : "";
    const foreign = s.currency !== settings.base ? `<div class="muted small">≈ ${mb(s.priceBase)}</div>` : "";
    // Vorab als bezahlt markiert (Termin liegt noch in der Zukunft) – mit Möglichkeit zum Zurücksetzen
    const prepaid = s.paidThrough && parseISO(s.paidThrough) >= today()
      ? `<div class="muted small">✓ Vorab bezahlt bis ${fmtDate(parseISO(s.paidThrough))} · <button class="linkbtn" data-unpaid="${esc(s.id)}">zurücksetzen</button></div>` : "";
    return `<tr>
      <td><div class="name">${esc(s.name)}</div>
        <div class="muted small"><span class="chip" style="border-color:${catColor(catName(s))}">${esc(catName(s))}</span>${s.inst ? ` <span class="chip">Ratenzahlung</span>` : ""}${s.account ? ` <span class="chip">🏦 ${esc(s.account)}</span>` : ""}${[s.provider && s.provider.toLowerCase() !== s.name.toLowerCase() ? s.provider : "", s.payment].filter(Boolean).map(x => " · " + esc(x)).join("")}</div>${prog}${prepaid}${warn}</td>
      <td class="num">${money(s.price, s.currency)}<div class="muted small">${CYCLES[s.cycle].label}</div>${foreign}</td>
      <td class="num hide-m">${mb(s.monthly)}</td>
      <td>${s.state === "active" ? `${fmtDate(s.next)}<div class="muted small">${whenText(s.inDays)}</div>` : "–"}</td>
      <td class="hide-m"><span class="chip ${s.state}">${STATUS[s.state]}</span></td>
      <td><div class="rowbtns">
        <button class="btn small" data-edit="${esc(s.id)}">Bearbeiten</button>
        <button class="btn small danger" data-del="${esc(s.id)}" aria-label="Löschen">✕</button>
      </div></td></tr>`;
  }).join("");

  checkReminders();
  checkAchievements(subs, all);
  renderDeals(); maybeLoadDeals();
  applyLayout();
}

/* ================= Bankkonten ================= */
const NO_ACC_FILTER = "__none__";
// Monatliche Abgänge je Bankkonto (nur aktive Abos/Raten), unterteilt nach Kategorie
function renderAccounts(active) {
  const groups = new Map();
  for (const s of active) {
    const key = (s.account || "").toLowerCase();
    if (!groups.has(key)) groups.set(key, { name: s.account || "", total: 0, count: 0, cats: {} });
    const g = groups.get(key), c = catName(s);
    g.total += s.monthly; g.count++; g.cats[c] = (g.cats[c] || 0) + s.monthly;
  }
  const el = $("#accts");
  if (!groups.size) { el.innerHTML = `<div class="muted">Keine Daten.</div>`; return; }
  if (groups.size === 1 && groups.has("")) {
    el.innerHTML = `<div class="muted">Noch kein Bankkonto zugeordnet. Trage bei „Bearbeiten“ ein Bankkonto ein, dann siehst du hier, wie viel monatlich von welchem Konto abgeht.</div>`;
    return;
  }
  const list = [...groups.values()].sort((a, b) => (a.name === "") - (b.name === "") || b.total - a.total);   // „Ohne Bankkonto“ zuletzt
  const grand = list.reduce((a, g) => a + g.total, 0), max = Math.max(...list.map(g => g.total));
  el.innerHTML = list.map(g => {
    const cats = Object.entries(g.cats).sort((a, b) => b[1] - a[1]);
    const filterVal = g.name || NO_ACC_FILTER;
    return `<div class="acct">
      <div class="acct-head"><button class="acct-name" data-acc="${esc(filterVal)}" title="Abos dieses Kontos anzeigen">${g.name ? "🏦 " + esc(g.name) : "Ohne Bankkonto"}</button>
        <span class="muted small">${g.count} Abo${g.count > 1 ? "s" : ""} · ${Math.round(g.total / grand * 100)} %</span>
        <span class="amt">${mb(g.total)}</span></div>
      <div class="stack" style="width:${Math.max(6, g.total / max * 100).toFixed(1)}%">${cats.map(([c, v]) =>
        `<div style="flex:${v};background:${catColor(c)}" title="${esc(c)}: ${esc(mb(v))}"></div>`).join("")}</div>
      <div class="acct-cats muted small">${cats.map(([c, v]) => `<span><i style="background:${catColor(c)}"></i>${esc(c)} ${mb(v)}</span>`).join("")}</div>
    </div>`;
  }).join("") + `<div class="acct-total muted small">Gesamt pro Monat: <b>${mb(grand)}</b></div>`;
}
$("#accts").addEventListener("click", e => {
  const b = e.target.closest("[data-acc]"); if (!b) return;
  $("#fAcc").value = b.dataset.acc; $("#fStatus").value = "active";
  render();
  $("#rows").scrollIntoView({ behavior: "smooth", block: "start" });
});

/* ================= Ratenkäufe-Widget ================= */
let instFilter = "run", instSig = "";
const instOpen = new Set(), simExtra = {}, instData = new Map();
const reducedMotion = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
const RING_C = 2 * Math.PI * 42;
const INST_STATE = { active: "Läuft", paused: "Pausiert", cancelled: "Gekündigt", done: "Abbezahlt" };

function simHtml(s, mdl, extra) {
  if (extra <= 0) return `Schiebe den Regler, um zu sehen, was zusätzliche Zahlungen bringen.`;
  const b = simulate(mdl.balNow, s.price, mdl.i, 0), e = simulate(mdl.balNow, s.price, mdl.i, extra), saved = b.interest - e.interest;
  return `Mit <b>+${money(extra, s.currency)}</b> pro Rate bist du nach <b>${e.n}</b> statt ${b.n} Raten fertig (${b.n - e.n} früher)`
    + (saved > 0.005 ? ` und sparst etwa <b>${money(saved, s.currency)}</b> Zinsen.` : ".");
}

function instCardHtml(s, idx) {
  const mdl = instModel(s); instData.set(s.id, { s, mdl });
  const pct = s.totalAmt > 0 ? Math.min(100, s.paidAmt / s.totalAmt * 100) : 100;
  const cur = s.currency, done = s.state === "done", n = s.totalPayments;
  const stateChip = `<span class="chip ${done ? "done" : s.state}">${done ? "✅ " : ""}${INST_STATE[s.state]}</span>`;
  const nextLine = s.state === "active"
    ? `Nächste Rate: <b>${fmtDate(s.next)}</b> (${whenText(s.inDays)}) · ${money(s.due, cur)}` : done ? "Alle Raten bezahlt 🎉" : "";
  const dots = n <= 60 ? `<div class="dots">${mdl.rows.map(r => {
      const tip = `Rate ${r.j} · ${fmtDate(r.date)} · ${money(r.pay, cur)} · ${{ paid: "bezahlt", partial: "angezahlt", next: "als Nächstes fällig", open: "offen" }[r.status]}`;
      return `<span class="dot ${r.status}" style="--i:${r.j};--p:${(mdl.frac * 100).toFixed(0)}%" title="${esc(tip)}"></span>`;
    }).join("")}</div>` : "";
  const loanLine = s.loan
    ? `Kaufpreis ${money(s.principal, cur)}${s.interestRate > 0 ? ` · ${String(s.interestRate).replace(".", ",")} % p. a.` : " · zinslos"}` : "";
  const cols = mdl.hasLoan;
  const sched = `<div class="sched-wrap"><table class="sched"><thead><tr><th>#</th><th>Datum</th><th class="num">Rate</th><th>Zahlung</th>${cols ? `<th class="num">Zinsen</th><th class="num">Tilgung</th><th class="num">Restschuld</th>` : ""}</tr></thead><tbody>`
    + mdl.rows.map(r => {
      const date = toISO(r.date);
      const payment = r.marked
        ? `<span>Bezahlt</span> <button type="button" class="btn small" data-rate-date="${date}" aria-label="Markierung für Rate ${r.j} zurücknehmen">Rückgängig</button>`
        : r.status !== "paid" && (s.state === "active" || s.state === "paused")
          ? `<button type="button" class="btn small" data-rate-date="${date}" aria-label="Rate ${r.j} als bereits bezahlt markieren">Bereits bezahlt</button>`
          : r.status === "paid" ? "Bezahlt" : "Offen";
      return `<tr class="r-${r.status}"><td>${r.j}</td><td>${fmtDate(r.date)}</td><td class="num">${money(r.pay, cur)}</td><td class="sched-payment">${payment}</td>${cols ? `<td class="num">${money(r.interest, cur)}</td><td class="num">${money(r.princ, cur)}</td><td class="num">${money(r.bal, cur)}</td>` : ""}</tr>`;
    }).join("") + `</tbody></table></div>`;
  const facts = [];
  if (mdl.hasLoan) {
    facts.push(`Zinsen bisher gezahlt: <b>${money(mdl.intPaid, cur)}</b> · noch offen: <b>${money(mdl.intOpen, cur)}</b> · insgesamt ${money(mdl.intTotal, cur)}`);
    if (s.remaining > 0) facts.push(`Heute komplett ablösen: Restschuld <b>${money(mdl.balNow, cur)}</b> statt noch ${money(s.remainingAmt, cur)} in Raten – etwa <b>${money(Math.max(0, s.remainingAmt - mdl.balNow), cur)}</b> Zinsersparnis (ohne Vorfälligkeitsentschädigung deines Anbieters).`);
  } else if (s.loan) facts.push(`Gesamtkosten ${money(s.loan.total, cur)} bei zinslosem Kauf.`);
  const step = s.price >= 100 ? 10 : s.price >= 20 ? 5 : 1, max = Math.max(step, Math.round(s.price * 2 / step) * step), extra = Math.min(max, simExtra[s.id] || 0);
  const sim = s.remaining > 0 && s.state === "active"
    ? `<div class="sim"><div class="sim-top">Was wäre wenn: zusätzlich pro Rate zahlen <b class="sim-val">+${money(extra, cur)}</b></div>
       <input type="range" class="sim-range" data-id="${esc(s.id)}" min="0" max="${max}" step="${step}" value="${extra}" aria-label="Zusätzliche Zahlung pro Rate">
       <div class="sim-out">${simHtml(s, mdl, extra)}</div></div>` : "";
  const open = instOpen.has(s.id);
  return `<div class="inst-item${open ? " open" : ""}${done ? " is-done" : ""}" data-id="${esc(s.id)}">
    <button class="inst-head" aria-expanded="${open}">
      <div class="inst-top">
        <div><span class="name">${esc(s.name)}</span> ${stateChip}${s.account ? ` <span class="chip">🏦 ${esc(s.account)}</span>` : ""}
          <div class="muted small">${[loanLine, catName(s) !== "Ohne Kategorie" ? esc(catName(s)) : ""].filter(Boolean).join(" · ")}</div></div>
        <div class="inst-pct"><span data-count="${pct.toFixed(2)}" data-kind="pct">0 %</span><span class="chev">▾</span></div>
      </div>
      <div class="inst-bar"><div class="inst-fill${done ? " full" : ""}" data-w="${pct.toFixed(2)}" style="width:0;transition-delay:${idx * 90}ms"></div></div>
      <div class="inst-meta small"><span><b>${money(s.paidAmt, cur)}</b> <span class="muted">von ${money(s.totalAmt, cur)} bezahlt</span></span>
        ${s.remaining > 0 ? `<span><b>noch ${money(s.remainingAmt, cur)}</b> <span class="muted">(${s.remaining} Rate${s.remaining > 1 ? "n" : ""})</span></span>` : ""}
        ${s.endDate ? `<span class="muted">letzte Rate ${fmtDate(s.endDate)}</span>` : ""}</div>
      ${nextLine ? `<div class="small" style="margin-top:4px">${nextLine}</div>` : ""}
      ${dots}
    </button>
    <div class="inst-detail"${open ? "" : " inert"}><div class="inst-detail-in">
      ${facts.map(f => `<p class="small">${f}</p>`).join("")}${sim}${sched}
      <div class="inst-actions"><button class="btn small" data-edit-inst="${esc(s.id)}">Bearbeiten</button> <button class="btn small danger" data-del-inst="${esc(s.id)}">Ratenkauf entfernen</button></div>
    </div></div>
  </div>`;
}

function renderInstallments(all) {
  const card = $("#instCard"), items = all.filter(s => s.inst);
  card.hidden = !items.length;
  if (!items.length) { instSig = ""; return; }
  const isRun = s => s.state === "active" || s.state === "paused";
  const counts = { run: items.filter(isRun).length, done: items.filter(s => s.state === "done").length, all: items.length };
  if (!counts[instFilter]) instFilter = counts.run ? "run" : "all";
  const rank = { active: 0, paused: 1, done: 2, cancelled: 3 };
  const list = items.filter(s => instFilter === "all" || (instFilter === "run" ? isRun(s) : s.state === "done"))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.next - b.next || a.name.localeCompare(b.name, "de"));
  const sig = JSON.stringify([instFilter, settings.base, list.map(s => [s.id, s.name, s.price, s.currency, s.paidAmt, s.remaining, s.state, +s.next, s.principal, s.interestRate, s.account, s.totalPayments, s.category, s.nextDate, s.cycle, s.paidCount, s.paidAmount, s.paidInstallments, s.schedule.start])]);
  if (sig === instSig && $("#instList").children.length) return;                       // nichts geändert: Anzeige und Animation nicht neu starten
  instSig = sig; instData.clear();

  $("#instTabs").innerHTML = [["run", "Laufend"], ["done", "Abbezahlt"], ["all", "Alle"]].map(([k, l]) =>
    `<button class="seg${instFilter === k ? " active" : ""}" data-f="${k}"${counts[k] ? "" : " disabled"}>${l} <span class="seg-n">${counts[k]}</span></button>`).join("")
    + `<button class="seg seg-replay" title="Animation erneut abspielen" aria-label="Animation erneut abspielen">↻</button>`;

  const sumBase = f => list.reduce((a, s) => a + convert(f(s), s.currency), 0);
  const total = sumBase(s => s.totalAmt), paid = sumBase(s => s.paidAmt), open = sumBase(s => s.remainingAmt);
  const interest = sumBase(s => s.loan ? s.loan.interest : 0);
  const monthly = list.filter(s => s.state === "active").reduce((a, s) => a + s.monthly, 0);
  const nextS = list.filter(s => s.state === "active").sort((a, b) => a.next - b.next)[0];
  const pct = total > 0 ? Math.min(100, paid / total * 100) : 0;
  $("#instSummary").innerHTML = `<div class="inst-sum">
    <div class="donut"><svg viewBox="0 0 100 100" width="118" height="118" aria-hidden="true"><circle class="ring-bg" cx="50" cy="50" r="42" fill="none" stroke-width="10"/>
      <circle class="ring-fg" cx="50" cy="50" r="42" fill="none" stroke-width="10" stroke-linecap="round" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${RING_C.toFixed(2)}" data-off="${(RING_C * (1 - pct / 100)).toFixed(2)}"/></svg>
      <div class="donut-center"><div><span data-count="${pct.toFixed(2)}" data-kind="pct">0 %</span><div class="muted" style="font-size:11px;font-weight:400">bezahlt</div></div></div></div>
    <div class="inst-stats">
      <div><div class="lbl">Gesamtkosten</div><div class="val" data-count="${total.toFixed(2)}" data-kind="base">0</div></div>
      <div><div class="lbl">Bereits bezahlt</div><div class="val ok" data-count="${paid.toFixed(2)}" data-kind="base">0</div></div>
      <div><div class="lbl">Noch offen</div><div class="val" data-count="${open.toFixed(2)}" data-kind="base">0</div></div>
      <div><div class="lbl">Zinsen insgesamt</div><div class="val" data-count="${interest.toFixed(2)}" data-kind="base">0</div></div>
      <div><div class="lbl">Belastung pro Monat</div><div class="val" data-count="${monthly.toFixed(2)}" data-kind="base">0</div></div>
      <div><div class="lbl">Nächste Rate</div><div class="val" style="font-size:14px">${nextS ? `${esc(nextS.name)}<div class="muted small" style="font-weight:400">${fmtDate(nextS.next)} · ${money(nextS.due, nextS.currency)}</div>` : "–"}</div></div>
    </div></div>`;
  $("#instList").innerHTML = list.map(instCardHtml).join("");
  animateInst();
}

// Balken, Ring und Zähler animieren (bei „reduzierte Bewegung“ sofort fertig)
function animateInst() {
  const root = $("#instCard"), quick = reducedMotion();
  const ease = t => 1 - Math.pow(1 - t, 3);
  root.querySelectorAll("[data-count]").forEach(el => {
    const target = parseFloat(el.dataset.count), kind = el.dataset.kind;
    const fmt = v => kind === "pct" ? Math.round(v) + " %" : mb(v);
    if (quick) { el.textContent = fmt(target); return; }
    const t0 = performance.now(), dur = 1200;
    const step = () => { const p = Math.min(1, (performance.now() - t0) / dur); el.textContent = fmt(target * ease(p)); if (p < 1) setTimeout(step, 16); };
    el.textContent = fmt(0); step();
  });
  void root.offsetWidth;                                   // Startzustand festschreiben, damit die CSS-Übergänge laufen
  root.querySelectorAll(".inst-fill").forEach(el => { el.style.width = el.dataset.w + "%"; });
  const ring = root.querySelector(".ring-fg"); if (ring) ring.style.strokeDashoffset = ring.dataset.off;
}

$("#instCard").addEventListener("click", e => {
  const seg = e.target.closest(".seg");
  if (seg) {
    if (seg.classList.contains("seg-replay")) instSig = "";
    else if (seg.dataset.f && !seg.disabled) instFilter = seg.dataset.f;
    renderInstallments(view()); return;
  }
  const del = e.target.closest("[data-del-inst]"), edit = e.target.closest("[data-edit-inst]");
  if (del) { removeSub(del.dataset.delInst); return; }
  if (edit) { openDlg(edit.dataset.editInst); return; }
  const payment = e.target.closest("[data-rate-date]");
  if (payment) {
    const id = payment.closest(".inst-item").dataset.id, date = payment.dataset.rateDate;
    const s = instData.get(id)?.s;
    if (!s) return;
    const scroll = payment.closest(".sched-wrap");
    const top = scroll.scrollTop, left = scroll.scrollLeft;
    setInstallmentPaid(s, date, !s.paidInstallments.includes(date));
    const updated = $(`#instList .inst-item[data-id="${id}"]`);
    const table = updated?.querySelector(".sched-wrap");
    if (table) { table.scrollTop = top; table.scrollLeft = left; }
    (updated?.querySelector(`[data-rate-date="${date}"]`) || $("#instTabs .seg.active"))?.focus({ preventScroll: true });
    return;
  }
  const head = e.target.closest(".inst-head");
  if (head) {
    const item = head.closest(".inst-item"), open = !item.classList.contains("open");
    item.classList.toggle("open", open); head.setAttribute("aria-expanded", open);
    item.querySelector(".inst-detail").inert = !open;
    open ? instOpen.add(item.dataset.id) : instOpen.delete(item.dataset.id);
  }
});
$("#instCard").addEventListener("input", e => {
  const r = e.target.closest(".sim-range"); if (!r) return;
  const d = instData.get(r.dataset.id); if (!d) return;
  const extra = Number(r.value) || 0; simExtra[r.dataset.id] = extra;
  const box = r.closest(".sim");
  box.querySelector(".sim-val").textContent = "+" + money(extra, d.s.currency);
  box.querySelector(".sim-out").innerHTML = simHtml(d.s, d.mdl, extra);
});

/* ================= Optimierung ================= */
function renderOpt(all) {
  const { tips, total, unknown, flagged } = optimize(all);
  lastOptFlagged = flagged;
  $("#opt").innerHTML =
    (total > 0 ? `<div class="opt-total"><span class="eyebrow">Sparpotenzial · bis zu</span><b>${mb(total)}</b><span>pro Jahr</span></div>` : "")
    + (tips.length ? tips.map(t => `<div class="tip"><div>${t.icon} <strong>${esc(t.title)}</strong><div class="muted small">${esc(t.text)}</div></div>${t.saving > 0 ? `<div class="save">−${mb(t.saving)}/Jahr</div>` : ""}</div>`).join("")
      : `<div class="muted">Keine Auffälligkeiten gefunden.</div>`)
    + (unknown ? `<p class="muted small" style="margin-bottom:0">Für gezieltere Tipps: trage bei „Bearbeiten“ die Nutzung ein (${unknown} Abo${unknown > 1 ? "s" : ""} ohne Angabe).</p>` : "");
}

/* ================= Taschenrechner (lib/calc.js) ================= */
const dlgCalc = $("#dlgCalc"), calcIn = $("#calcIn"), calcOut = $("#calcOut");
let calcTarget = null;                       // Eingabefeld, in das „Übernehmen“ das Ergebnis schreibt
const calcHist = [];
// Ergebnis schon beim Tippen zeigen; Fehler erst beim „=“
function calcPreview() {
  const src = calcIn.value.trim();
  calcOut.classList.remove("err");
  if (!src) { calcOut.innerHTML = "&nbsp;"; return null; }
  try { const v = evaluate(src); calcOut.textContent = "= " + formatNumber(v); return v; }
  catch { calcOut.innerHTML = "&nbsp;"; return null; }
}
function calcInsert(text) {
  const s = calcIn.selectionStart ?? calcIn.value.length, e = calcIn.selectionEnd ?? s;
  calcIn.setRangeText(text, s, e, "end");
  calcIn.focus(); calcPreview();
}
function calcEquals() {
  const src = calcIn.value.trim(); if (!src) return null;
  try {
    const v = evaluate(src), res = formatNumber(v);
    if (src !== res) { calcHist.unshift({ src, res }); calcHist.length = Math.min(calcHist.length, 6); renderCalcHist(); }
    calcIn.value = res; calcPreview();
    return v;
  } catch (err) { calcOut.textContent = err.message; calcOut.classList.add("err"); return null; }
}
function renderCalcHist() {
  $("#calcHist").innerHTML = calcHist.map((h, i) => `<li><button type="button" class="linkbtn" data-h="${i}">${esc(h.src)} = <b>${esc(h.res)}</b></button></li>`).join("");
}
// Öffnen – optional für ein Eingabefeld (dann mit dessen Wert vorbelegt und mit „Übernehmen“)
function openCalc(target) {
  calcTarget = target || null;
  const label = target?.closest("label")?.firstChild?.textContent?.trim() || target?.closest("label")?.textContent?.trim().split("\n")[0];
  $("#calcTarget").hidden = !target; $("#calcTarget").textContent = target ? `Ergebnis für: ${label || "Feld"}` : "";
  $("#calcUse").hidden = !target;
  calcIn.value = target && target.value !== "" ? formatNumber(Number(target.value)) : "";
  calcPreview();
  dlgCalc.showModal();
  calcIn.focus(); calcIn.setSelectionRange(calcIn.value.length, calcIn.value.length);
}
$("#btnCalc").onclick = () => openCalc();
document.addEventListener("click", e => {
  const b = e.target.closest("[data-calc]"); if (!b) return;
  openCalc(b.closest("form").elements[b.dataset.calc]);
});
$("#calcClose").onclick = () => dlgCalc.close();
calcIn.addEventListener("input", calcPreview);
$("#calcForm").addEventListener("submit", e => { e.preventDefault(); calcEquals(); });
dlgCalc.addEventListener("click", e => {
  const k = e.target.closest("[data-k]")?.dataset.k, q = e.target.closest("[data-q]")?.dataset.q, h = e.target.closest("[data-h]")?.dataset.h;
  if (k === "C") { calcIn.value = ""; calcPreview(); calcIn.focus(); }
  else if (k === "back") {
    const s = calcIn.selectionStart, end = calcIn.selectionEnd;
    if (s !== end) calcIn.setRangeText("", s, end, "end");
    else if (s > 0) { const cut = calcIn.value.slice(0, s).match(/ ?[÷×−+%] ?$/)?.[0].length || 1; calcIn.setRangeText("", s - cut, s, "end"); }
    calcIn.focus(); calcPreview();
  }
  else if (k) calcInsert(k);
  else if (q) {
    // Schnelltaste auf die ganze bisherige Rechnung anwenden (bei + und − vorher einklammern)
    const cur = calcIn.value.trim();
    calcIn.value = !cur ? q.replace(/^[×÷+] /, "") : (/[+\-−]/.test(cur.replace(/^-/, "")) && !q.startsWith("+") ? `(${cur}) ${q}` : `${cur} ${q}`);
    calcEquals();
  }
  else if (h !== undefined) { calcIn.value = calcHist[h].src; calcPreview(); calcIn.focus(); }
});
$("#calcUse").onclick = () => {
  const v = calcIn.value.trim() ? calcEquals() : null;
  if (v === null || !calcTarget) return;
  calcTarget.value = String(Math.round(v * 100) / 100);
  calcTarget.dispatchEvent(new Event("input", { bubbles: true }));    // Ratenrechner, Gehalt usw. neu berechnen
  dlgCalc.close();
  calcTarget.focus();
};
$("#btnBank2").onclick = () => $("#fileBank").click();

/* ================= Eigene Listen: Bankkonten, Anbieter, Zahlungsmittel (lib/lists.js) ================= */
const LIST_NEW = "__new__";
// Auswahlmenü füllen: „keine Angabe“, die Einträge der Liste, ein alter Wert, der (noch) nicht in der Liste steht, und „Neu anlegen“
function fillListSelect(sel, type, current = "") {
  const names = namesOf(lists, type), def = LIST_TYPES[type];
  const legacy = current && !names.some(n => n.toLowerCase() === current.toLowerCase()) ? current : "";
  sel.innerHTML = `<option value="">– keine Angabe –</option>`
    + names.map(n => `<option>${esc(n)}</option>`).join("")
    + (legacy ? `<option>${esc(legacy)}</option>` : "")
    + `<option value="${LIST_NEW}">＋ ${esc(def.one)} neu anlegen …</option>`;
  sel.value = names.find(n => n.toLowerCase() === current.toLowerCase()) || legacy || "";
  syncListNew(sel);
}
// Bei „Neu anlegen“ erscheint darunter ein Eingabefeld
function syncListNew(sel) {
  const inp = sel.parentElement.querySelector(".list-new"); if (!inp) return;
  const on = sel.value === LIST_NEW;
  inp.hidden = !on; inp.required = on; inp.placeholder = LIST_TYPES[sel.dataset.list].placeholder;
  if (!on) inp.value = "";
}
document.addEventListener("change", e => {
  const sel = e.target.closest("select[data-list]"); if (!sel) return;
  syncListNew(sel);
  if (sel.value === LIST_NEW) sel.parentElement.querySelector(".list-new")?.focus();
});
// Gewählten Wert lesen; ein neu eingegebener Name wird dabei in die Liste aufgenommen
function readListValue(sel) {
  const type = sel.dataset.list;
  if (sel.value !== LIST_NEW) return sel.value;
  const r = addItem(lists, type, sel.parentElement.querySelector(".list-new")?.value || "");
  if (r.lists !== lists) { lists = r.lists; saveLists(); }
  return r.item ? r.item.name : "";
}

let listTab = "account";
function renderLists() {
  $("#listTabs").innerHTML = Object.entries(LIST_TYPES).map(([t, d]) =>
    `<button class="seg${t === listTab ? " active" : ""}" data-tab="${t}" role="tab" aria-selected="${t === listTab}">${d.icon} ${esc(d.label)} <span class="seg-n">${namesOf(lists, t).length}</span></button>`).join("");
  const def = LIST_TYPES[listTab];
  $("#listNew").placeholder = def.placeholder;
  const items = lists.items.filter(i => i.type === listTab).sort((a, b) => a.name.localeCompare(b.name, "de"));
  $("#listItems").innerHTML = items.length ? items.map(i => {
    const n = usageCount(subs, listTab, i.name);
    return `<div class="li-row" data-id="${esc(i.id)}">
      <input class="li-name" value="${esc(i.name)}" maxlength="60" aria-label="${esc(def.one)} umbenennen">
      <span class="muted small li-use">${n ? `${n} Abo${n > 1 ? "s" : ""}` : "nicht genutzt"}</span>
      <button class="btn small danger" type="button" data-li-del aria-label="${esc(i.name)} löschen">✕</button></div>`;
  }).join("") : `<p class="muted small">Noch keine ${esc(def.label)} angelegt.</p>`;
}
function openLists(tab) { if (tab) listTab = tab; renderLists(); $("#dlgLists").showModal(); }
$("#btnLists").onclick = () => openLists();
$("#listsClose").onclick = () => $("#dlgLists").close();
$("#dlgLists").addEventListener("close", () => render());           // Umbenennungen in Tabelle und Kacheln zeigen
$("#listTabs").addEventListener("click", e => { const b = e.target.closest("[data-tab]"); if (b) { listTab = b.dataset.tab; renderLists(); } });
$("#listAdd").addEventListener("submit", e => {
  e.preventDefault();
  const r = addItem(lists, listTab, $("#listNew").value);
  if (r.lists !== lists) { lists = r.lists; saveLists(); }
  $("#listNew").value = ""; renderLists(); $("#listNew").focus();
});
// Umbenennen beim Verlassen des Feldes; die Abos mit dem alten Namen bekommen den neuen
$("#listItems").addEventListener("change", e => {
  const inp = e.target.closest(".li-name"); if (!inp) return;
  const id = inp.closest(".li-row").dataset.id, it = lists.items.find(i => i.id === id); if (!it) return;
  const name = cleanName(inp.value);
  if (!name || name === it.name) { inp.value = it.name; return; }
  try { lists = renameItem(lists, id, name); }
  catch (err) { alert(err.message); inp.value = it.name; return; }
  const before = subs; subs = renameInSubs(subs, it.type, it.name, name);
  saveLists(); if (subs.some((s, i) => s !== before[i])) save();
  renderLists();
});
$("#listItems").addEventListener("click", e => {
  const b = e.target.closest("[data-li-del]"); if (!b) return;
  const id = b.closest(".li-row").dataset.id, it = lists.items.find(i => i.id === id); if (!it) return;
  const n = usageCount(subs, it.type, it.name);
  if (n && !confirm(`„${it.name}“ wird in ${n} Abo${n > 1 ? "s" : ""} verwendet. Aus der Liste löschen? Die Abos behalten den Namen als Text.`)) return;
  lists = removeItem(lists, id); saveLists(); renderLists();
});

/* ================= Gehalt: Brutto-Netto (lib/salary.js) und was nach Abos übrig bleibt ================= */
const eur = v => money(v, "EUR");
const pctFmt = v => v.toLocaleString("de-DE", { maximumFractionDigits: 2 }) + " %";
const fixedMonthlyEur = month => monthlyCommitments(subs, month, (amount, currency) => convert(amount, currency, "EUR"));
function renderSalary() {
  const el = $("#tSalary");
  const month = budgetMonth || toISO(today()).slice(0, 7);
  const monthly = monthlyBookings(bookings, month);
  const bookingSection = renderBookings(month, monthly);
  const head = `<div class="tile-head"><span class="ic-c">${ICON.coins}</span><h2>Gehalt &amp; Budget</h2><span class="sub">pro Monat · Steuerjahr ${SALARY_YEAR}</span>
    <button class="btn small" data-salary>${income ? "Bearbeiten" : "Gehalt eintragen"}</button></div>`;
  if (!income || !(income.gross > 0)) {
    el.innerHTML = head + `<div class="sal-empty"><p class="muted">Trag dein Bruttogehalt ein: FineNance rechnet dein Netto aus – Lohnsteuer, Soli, Kirchensteuer und Sozialabgaben wie der Rechner des Finanzministeriums – und zeigt, wie viel von deinem Monatsbudget übrig bleibt.</p></div>` + bookingSection;
    return;
  }
  const m = calcSalary(income).month;
  const fix = fixedMonthlyEur(month);
  const recurringLeft = leftover(m.net, fix).left;
  const left = recurringLeft + monthly.balance;
  const share = (v, of) => (of > 0 ? Math.round(v / of * 100) : 0) + " %";
  const parts = [["tax", "Steuern", m.tax], ["sv", "Sozialabgaben", m.social], ["fix", "Abos & Raten", Math.min(fix, m.net)], ["rest", "Übrig vor Einzelbuchungen", Math.max(0, recurringLeft)]]
    .filter(([, , v]) => v > 0.005);
  el.innerHTML = head + `
    <div class="sal-kpis">
      <div><div class="eyebrow">Brutto</div><div class="num-serif">${eur(m.gross)}</div></div>
      <div><div class="eyebrow">Netto</div><div class="num-serif">${eur(m.net)}</div><div class="muted small" style="margin-top:8px">${share(m.net, m.gross)} vom Brutto</div></div>
      <div><div class="eyebrow">Abos &amp; Raten</div><div class="num-serif">${eur(fix)}</div><div class="muted small" style="margin-top:8px">${share(fix, m.net)} vom Netto</div></div>
      <div class="${left < 0 ? "neg" : "left"}"><div class="eyebrow">Restbudget</div><div class="num-serif">${eur(left)}</div><div class="muted small" style="margin-top:8px">${monthLabel(month)}</div></div>
    </div>
    <div class="mix-bar sal-bar">${parts.map(([c, l, v]) => `<i class="${c}" style="flex:${v.toFixed(2)}" title="${esc(l)}: ${esc(eur(v))}"></i>`).join("")}</div>
    <div class="mix-leg">${parts.map(([c, l, v]) => `<span><i class="${c}"></i>${esc(l)} ${esc(eur(v))}</span>`).join("")}</div>
    ${settings.base !== "EUR" ? `<p class="muted small" style="margin-bottom:0">Gehalt in Euro; Abos aus ${esc(settings.base)} umgerechnet.</p>` : ""}` + bookingSection;
}
$("#upcoming").addEventListener("click", e => {
  const b = e.target.closest(".up-toggle"); if (!b) return;
  const all = $("#upcoming").classList.toggle("all");
  b.textContent = all ? "Weniger anzeigen" : `Alle ${$("#upcoming").querySelectorAll(".up").length} Zahlungen anzeigen`;
});
/* ================= Einmalige Einnahmen und Ausgaben ================= */
const dlgBooking = $("#dlgBooking"), bookingForm = $("#bookingForm"), be = bookingForm.elements;
const monthName = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" });
const monthLabel = month => monthName.format(parseISO(month + "-01"));
const signedEuro = value => (value > 0 ? "+" : "") + eur(value);
let budgetMonth = "", bookingId = null;

function renderBookings(month, { entries, income: extraIncome, expenses, balance }) {
  const current = toISO(today()).slice(0, 7);
  const months = [...new Set([current, month, ...bookings.filter(entry => !entry.removed).map(entry => entry.date.slice(0, 7))])].sort().reverse();
  return `<section class="budget-bookings" aria-labelledby="bookingsHeading">
    <div class="budget-head">
      <h3 id="bookingsHeading">Einmalige Buchungen</h3>
      <select id="bookingMonth" aria-label="Budgetmonat">${months.map(value => `<option value="${value}"${value === month ? " selected" : ""}>${esc(monthLabel(value))}</option>`).join("")}</select>
      <button type="button" class="btn small" data-booking>＋ Buchung</button>
    </div>
    ${entries.length ? `<p class="muted small budget-totals">Einnahmen <b>${eur(extraIncome)}</b> · Ausgaben <b>${eur(expenses)}</b> · Saldo <b>${signedEuro(balance)}</b></p>
      <ul class="budget-list">${entries.map(entry => `<li>
        <div><strong>${esc(entry.name)}</strong><div class="muted small">${fmtDate(parseISO(entry.date))}</div></div>
        <b class="budget-${entry.type}">${signedEuro(entry.cents / 100 * (entry.type === "income" ? 1 : -1))}</b>
        <button type="button" class="btn small" data-booking="${entry.id}" aria-label="${esc(entry.name)} bearbeiten">Bearbeiten</button>
      </li>`).join("")}</ul>` : '<p class="muted small budget-totals">In diesem Monat gibt es noch keine einmaligen Buchungen.</p>'}
  </section>`;
}

function openBooking(id) {
  const entry = bookings.find(item => item.id === id && !item.removed);
  bookingId = entry?.id || null;
  be.type.value = entry?.type || "expense";
  be.name.value = entry?.name || "";
  be.name.setCustomValidity("");
  be.amount.value = entry ? entry.cents / 100 : "";
  const date = toISO(today());
  be.date.value = entry?.date || (budgetMonth && budgetMonth !== date.slice(0, 7) ? budgetMonth + "-01" : date);
  $("#bookingRemove").hidden = !entry;
  dlgBooking.showModal();
  be.name.focus();
}

function storeBooking(entry) {
  bookings = mergeBookings([entry], bookings);
  saveBookings();
  dlgBooking.close();
  renderSalary();
  ($(`[data-booking="${entry.id}"]`) || $('[data-booking=""]')).focus();
}
$("#tSalary").addEventListener("click", e => {
  if (e.target.closest("[data-salary]")) openSalary();
  const button = e.target.closest("[data-booking]");
  if (button) openBooking(button.dataset.booking);
});
$("#tSalary").addEventListener("change", e => {
  if (e.target.id !== "bookingMonth") return;
  budgetMonth = e.target.value === toISO(today()).slice(0, 7) ? "" : e.target.value;
  renderSalary();
  $("#bookingMonth").focus();
});
be.name.addEventListener("input", () => be.name.setCustomValidity(""));
bookingForm.addEventListener("submit", e => {
  e.preventDefault();
  if (!be.name.value.trim()) {
    be.name.setCustomValidity("Gib eine Bezeichnung ein.");
    be.name.reportValidity();
    return;
  }
  const current = bookings.find(entry => entry.id === bookingId);
  const entry = normalizeBooking({
    id: bookingId || uid(), type: be.type.value, name: be.name.value,
    cents: Math.round(be.amount.valueAsNumber * 100), date: be.date.value,
    updatedAt: Math.max(Date.now(), (current?.updatedAt ?? 0) + 1)
  });
  if (!entry) return;
  const month = entry.date.slice(0, 7);
  budgetMonth = month === toISO(today()).slice(0, 7) ? "" : month;
  storeBooking(entry);
});
$("#bookingClose").onclick = () => dlgBooking.close();
$("#bookingRemove").onclick = () => {
  const current = bookings.find(entry => entry.id === bookingId && !entry.removed);
  if (!current || !confirm("Diese Buchung löschen?")) return;
  storeBooking({ id: current.id, updatedAt: Math.max(Date.now(), current.updatedAt + 1), removed: true });
};

const dlgSal = $("#dlgSalary"), salForm = $("#salForm"), se = salForm.elements;
se.state.innerHTML = Object.entries(STATES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
se.zkf.innerHTML = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6].map(v => `<option value="${v}">${String(v).replace(".", ",")}</option>`).join("");
function readSalForm() {
  const n = (v, fb) => (v === "" ? fb : Number(v));
  return sanitizeIncome({
    gross: n(se.gross.value, 0), period: se.period.value, stkl: Number(se.stkl.value), state: se.state.value,
    zkf: Number(se.zkf.value), kids: parseInt(se.kids.value) || 0, birthYear: parseInt(se.birthYear.value) || 0,
    allowance: n(se.allowance.value, 0), church: se.church.checked, kv: se.kv.value, kvz: n(se.kvz.value, undefined),
    pkvPremium: n(se.pkvPremium.value, 0), pkvSubsidy: n(se.pkvSubsidy.value, null), rv: se.rv.checked, av: se.av.checked
  });
}
function openSalary() {
  const v = income || INCOME_DEFAULT;
  for (const k of ["period", "stkl", "state", "zkf", "kids", "kv", "kvz"]) se[k].value = String(v[k]);
  se.gross.value = v.gross || ""; se.birthYear.value = v.birthYear || ""; se.allowance.value = v.allowance || "";
  se.pkvPremium.value = v.pkvPremium || ""; se.pkvSubsidy.value = v.pkvSubsidy ?? "";
  se.church.checked = v.church; se.rv.checked = v.rv; se.av.checked = v.av;
  $("#salRemove").hidden = !income;
  syncSalForm();
  dlgSal.showModal();
  se.gross.focus();
}
function syncSalForm() {
  const pkv = se.kv.value === "pkv";
  salForm.querySelectorAll(".pkv-only").forEach(x => { x.hidden = !pkv; });
  salForm.querySelectorAll(".gkv-only").forEach(x => { x.hidden = pkv; });
  se.zkf.disabled = Number(se.stkl.value) >= 5;                       // Kinderfreibeträge nur in Steuerklasse I–IV
  renderSalOut(readSalForm());
}
// Ergebnis wie bei BruNo: Monat und Jahr nebeneinander, darunter die Fixkosten aus den Abos
function renderSalOut(v) {
  const out = $("#salOut");
  const sum = $("#salSum");
  if (!(v.gross > 0)) { out.innerHTML = `<p class="muted small" style="margin:0">Gib dein Bruttogehalt ein – das Ergebnis erscheint sofort hier.</p>`; sum.textContent = ""; return; }
  const month = toISO(today()).slice(0, 7);
  const r = calcSalary(v), m = r.month, y = r.year, fix = fixedMonthlyEur(month), left = leftover(m.net, fix).left;
  const annualFix = convert(view().filter(s => s.state === "active").reduce((sum, s) => sum + s.monthly, 0) * 12, settings.base, "EUR");
  const monthly = monthlyBookings(bookings, month);
  const currentLeft = left + monthly.balance;
  sum.innerHTML = `<span>Netto <b>${eur(m.net)}</b></span><span>Restbudget <b>${eur(currentLeft)}</b></span>`;
  const row = (label, k, cls = "") => `<tr class="${cls}"><th>${label}</th><td>${eur(m[k])}</td><td>${eur(y[k])}</td></tr>`;
  const rate = x => (x ? ` <small>${pctFmt(x)}</small>` : "");
  const pkv = v.kv === "pkv";
  out.innerHTML = `<table class="sal-tab"><thead><tr><th></th><th>Monat</th><th>Jahr</th></tr></thead><tbody>
    ${row("Brutto", "gross")}
    ${row("Lohnsteuer", "lst", "sub")}${row("Solidaritätszuschlag", "soli", "sub")}${v.church ? row("Kirchensteuer" + rate(r.rates.church), "kist", "sub") : ""}
    ${row("Steuern", "tax", "sum")}
    ${row(pkv ? "Private KV/PV <small>abzgl. Zuschuss</small>" : "Krankenversicherung" + rate(r.rates.kv), "kv", "sub")}
    ${pkv ? "" : row("Pflegeversicherung" + rate(r.rates.pv), "pv", "sub")}
    ${row("Rentenversicherung" + rate(r.rates.rv), "rv", "sub")}${r.kind === "minijob" ? "" : row("Arbeitslosenversicherung" + rate(r.rates.av), "av", "sub")}
    ${row("Sozialabgaben", "social", "sum")}
    ${row("Netto", "net", "net")}
    <tr class="sub"><th>Abos &amp; Raten</th><td>${eur(fix)}</td><td>${eur(annualFix)}</td></tr>
    <tr class="sum"><th>Übrig vor Einzelbuchungen</th><td>${eur(left)}</td><td>${eur(leftover(y.net, annualFix).left)}</td></tr>
    ${monthly.entries.length ? `<tr class="sub"><th>Einmalige Buchungen · aktueller Monat</th><td>${signedEuro(monthly.balance)}</td><td>—</td></tr>
    <tr class="sum"><th>Restbudget · aktueller Monat</th><td>${eur(currentLeft)}</td><td>—</td></tr>` : ""}
  </tbody></table>`
    + (pkv && v.pkvSubsidy === null ? `<p class="muted small" style="margin:8px 0 0">Arbeitgeberzuschuss angenommen: ${eur(r.pkvSubsidy)} pro Monat.</p>` : "")
    + (r.notes.length ? `<ul class="sal-notes">${r.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : "");
}
salForm.addEventListener("input", syncSalForm);
salForm.addEventListener("change", syncSalForm);
salForm.addEventListener("submit", e => {
  e.preventDefault();
  const v = readSalForm();
  if (!(v.gross > 0)) return;
  income = v; saveIncome(); dlgSal.close(); render();
});
$("#salClose").onclick = () => dlgSal.close();
$("#salRemove").onclick = () => {
  if (!confirm("Gehaltsangaben entfernen?")) return;
  income = null; saveIncome(); dlgSal.close(); render();
};

/* ================= Erinnerungen ================= */
function checkReminders() {
  const rem = computeReminders();
  $("#reminders").innerHTML = rem.length
    ? `<div class="banner">${rem.map(r => `<div class="rem"><div>${r.icon} <strong>${esc(r.title)}</strong><div class="b-body">${esc(r.body)}</div></div>`
        + (r.type === "pay" ? `<button class="btn small" data-paid="${esc(r.subId)}" data-date="${esc(r.date)}" title="Diese Zahlung als bereits erledigt markieren">✓ Bereits bezahlt</button>` : "")
        + `</div>`).join("")}</div>` : "";
  if (settings.notif && "Notification" in window && Notification.permission === "granted") {
    const done = lsGet(NOTIF_KEY, {}), now = Date.now();
    for (const k in done) if (now - done[k] > 90 * 86400000) delete done[k];
    for (const r of rem) if (!done[r.key]) {
      try { new Notification(r.title, { body: r.body }); } catch {}
      done[r.key] = now;
    }
    lsSet(NOTIF_KEY, done);
  }
}

// Bei Abos gelten Termine bis einschließlich `date` als erledigt.
function setPaidThrough(id, paidThrough) {
  subs = subs.map(x => x.id === id ? { ...x, paidThrough, updatedAt: Date.now() } : x);
  save(); render();
}
function setInstallmentPaid(s, date, paid) {
  const previous = s.paidInstallments || [];
  if (previous.includes(date) === paid) return;
  const paidInstallments = paid ? [...previous, date].sort() : previous.filter(day => day !== date);
  if ((paid && s.remaining === 1 && instFilter === "run") || (!paid && s.state === "done" && instFilter === "done")) instFilter = "all";
  subs = subs.map(item => item.id === s.id ? { ...item, paidInstallments, updatedAt: Date.now() } : item);
  save(); render();
  showToast(paid ? "✓" : "↶", `${s.name} · ${fmtDate(parseISO(date))}: ${paid ? "Rate bezahlt" : "Markierung zurückgenommen"}`);
}
function markPaid(id, date) {
  const s = subs.find(x => x.id === id); if (!s) return;
  if (s.kind === "installment") {
    const [current] = computeView([s], convert);
    if (current.state === "active" && toISO(current.next) === date) setInstallmentPaid(current, date, true);
    return;
  }
  const prev = s.paidThrough || "";
  setPaidThrough(id, date > prev ? date : prev);
  showToast("✓", `${s.name} als bezahlt markiert`, "Rückgängig", () => setPaidThrough(id, prev));
}
$("#reminders").addEventListener("click", e => {
  const b = e.target.closest("[data-paid]");
  if (b) markPaid(b.dataset.paid, b.dataset.date);
});

/* ================= Kontoauszug-Import (Erkennung: lib/bank.js) ================= */
async function readText(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return new TextDecoder("windows-1252").decode(buf); }
}
let bankFound = [];
function showBankDialog(res) {
  const body = $("#bankBody");
  if (res.error) body.innerHTML = `<p>${esc(res.error)}</p>`;
  else if (!res.found.length) body.innerHTML = `<p>${res.outgoing} Ausgaben gelesen, aber keine regelmäßig wiederkehrenden Zahlungen erkannt. Der Auszug sollte mindestens 2–3 Monate umfassen.</p>`;
  else {
    bankFound = res.found;
    body.innerHTML = `<p class="muted small">${res.outgoing} Ausgaben gelesen, ${res.found.length} wiederkehrende Zahlungen erkannt. Prüfe die Vorschläge und passe Namen bei Bedarf an. Beträge werden in ${settings.base} angenommen.</p>
      <label style="display:flex;flex-direction:column;gap:4px;font-size:13px;color:var(--muted);margin:8px 0 12px">Von welchem Bankkonto stammt dieser Auszug? (optional)
        <select id="bankAcc" data-list="account"></select><input class="list-new" data-new="account" maxlength="60" hidden></label>
      <div style="overflow-x:auto"><table><thead><tr><th></th><th>Name</th><th class="num">Betrag</th><th>Intervall</th><th>Nächste</th><th class="num">Buchungen</th></tr></thead><tbody>
      ${res.found.map((f, i) => `<tr>
        <td><input type="checkbox" data-i="${i}" ${f.exists ? "" : "checked"}></td>
        <td><input type="text" data-name="${i}" value="${esc(f.name)}" maxlength="80">${f.exists ? '<div class="muted small">bereits vorhanden?</div>' : ""}</td>
        <td class="num">${mb(f.price)}</td><td>${CYCLES[f.cycle].label}</td><td>${fmtDate(parseISO(f.nextDate))}</td><td class="num">${f.count}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="foot"><button class="btn primary" id="bankAdd">Ausgewählte hinzufügen</button></div>`;
  }
  if ($("#bankAcc")) fillListSelect($("#bankAcc"), "account");
  $("#dlgBank").showModal();
}
$("#btnBank").onclick = () => $("#fileBank").click();
$("#fileBank").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try { showBankDialog(analyzeStatement(await readText(f), subs)); }
  catch (err) { console.error(err); alert("Die Datei konnte nicht gelesen werden."); }
});
$("#bankBody").addEventListener("click", e => {
  if (e.target.id !== "bankAdd") return;
  const added = [], account = $("#bankAcc") ? readListValue($("#bankAcc")).trim() : "";
  $("#bankBody").querySelectorAll("input[type=checkbox]:checked").forEach(cb => {
    const i = +cb.dataset.i, f = bankFound[i];
    const name = $("#bankBody").querySelector(`[data-name="${i}"]`).value.trim() || f.name;
    added.push(normalizeSub({ id: uid(), updatedAt: Date.now(), name, price: f.price, cycle: f.cycle, currency: settings.base, nextDate: f.nextDate,
      category: f.category, status: "active", noticeDays: 0, payment: "", account, notes: "Aus Kontoauszug importiert" }));
  });
  if (added.length) { subs = [...subs, ...added]; ach.importedBank = true; saveAch(); save(); render(); }
  $("#dlgBank").close();
});
$("#bankClose").onclick = () => $("#dlgBank").close();

/* ================= Abo-Dialog ================= */
const dlg = $("#dlg"), form = $("#form");
function openDlg(id) {
  editId = id || null;
  const s = subs.find(x => x.id === id);
  $("#dlgTitle").textContent = s ? "Abo bearbeiten" : "Abo hinzufügen";
  form.reset();
  const v = s || { kind: "subscription", cycle: "monthly", status: "active", currency: settings.base, nextDate: toISO(today()) };
  for (const [t, d] of Object.entries(LIST_TYPES)) fillListSelect(form.elements[d.field], t, v[d.field] || "");
  for (const el of form.elements) if (el.name && v[el.name] !== undefined) el.value = v[el.name];
  if (v.kind === "installment") {
    const byAmount = v.paidAmount !== null && v.paidAmount !== undefined;
    form.elements.paidUnit.value = byAmount ? "amount" : "count";
    form.elements.paidValue.value = byAmount ? v.paidAmount : v.paidCount;
  } else form.elements.totalPayments.value = form.elements.paidValue.value = "";   // 0 wäre bei „Raten insgesamt“ ungültig
  if (!(v.principal > 0)) form.elements.principal.value = "";
  if (!(v.interestRate > 0)) form.elements.interestRate.value = "";
  syncFormKind();
  dlg.showModal();
  form.elements.name.focus();
}
function syncFormKind() {
  const inst = form.elements.kind.value === "installment";
  // Ausgeblendete Felder deaktivieren: sie werden dann nicht validiert (ein unsichtbares ungültiges Feld würde das Speichern still blockieren)
  form.querySelectorAll(".inst-only").forEach(e => { e.hidden = !inst; e.querySelectorAll("input,select").forEach(i => i.disabled = !inst); });
  form.querySelectorAll(".sub-only").forEach(e => { e.hidden = inst; e.querySelectorAll("input,select").forEach(i => i.disabled = inst); });
  form.elements.totalPayments.required = inst;
  $("#lblNext").textContent = inst ? "Nächste Rate am" : "Nächste Zahlung";
  $("#lblProvider").textContent = inst ? "Händler / Anbieter" : "Anbieter";
  syncPaidUnit();
  updateLoanCalc();
}
// Kaufpreis + Anzahl Raten (+ Zinssatz) => Rate, Gesamt- und Zinskosten live berechnen
function updateLoanCalc() {
  const fe = form.elements, box = $("#loanCalc"), inst = fe.kind.value === "installment";
  const P = parseFloat(fe.principal.value), n = parseInt(fe.totalPayments.value), r = parseFloat(fe.interestRate.value) || 0, cur = fe.currency.value;
  const on = inst && P > 0 && n >= 1;
  fe.price.readOnly = on;                                  // berechneter Wert; Kaufpreis leeren = Rate manuell eingeben
  $("#lblPrice").textContent = !inst ? "Preis" : on ? "Betrag pro Rate (berechnet)" : "Betrag pro Rate";
  if (!on) { box.hidden = true; return; }
  const rate = calcRate(P, n, r, fe.cycle.value), total = Math.round(rate * n * 100) / 100, interest = Math.round((total - P) * 100) / 100;
  fe.price.value = rate.toFixed(2);
  box.hidden = false;
  box.innerHTML = `Rate: <b>${money(rate, cur)}</b> × ${n} = <b>${money(total, cur)}</b> Gesamtkosten`
    + (r > 0 ? `<br>Zinskosten: <b>${money(interest, cur)}</b> (${(interest / P * 100).toFixed(1).replace(".", ",")} % des Kaufpreises) bei ${String(r).replace(".", ",")} % p. a.`
             : `<br>Zinslos: Rate = Kaufpreis ÷ Anzahl der Raten.`);
}
["principal", "interestRate", "totalPayments", "cycle", "currency"].forEach(n => form.elements[n].addEventListener("input", updateLoanCalc));
// „Raten“ = ganze Zahl, „Betrag“ = exakter Wert mit Cent
function syncPaidUnit() {
  const amount = form.elements.paidUnit.value === "amount";
  form.elements.paidValue.step = amount ? "0.01" : "1";
  form.elements.paidValue.placeholder = amount ? "z. B. 286,60" : "0";
}
form.elements.kind.addEventListener("change", syncFormKind);
form.elements.paidUnit.addEventListener("change", syncPaidUnit);
form.addEventListener("submit", e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  // Bei Kaufpreis + Raten ergibt sich die Rate aus der Berechnung (nicht aus dem Feld)
  const loanOn = f.kind === "installment" && parseFloat(f.principal) > 0 && parseInt(f.totalPayments) >= 1;
  if (loanOn) f.price = String(calcRate(parseFloat(f.principal), parseInt(f.totalPayments), parseFloat(f.interestRate) || 0, f.cycle));
  if (f.kind === "installment" && f.paidUnit === "amount" && f.paidValue !== "") {
    const maxAmt = parseInt(f.totalPayments) * parseFloat(f.price);
    if (parseFloat(f.paidValue) > maxAmt + 0.005) {
      alert(`Der bereits gezahlte Betrag (${money(parseFloat(f.paidValue), f.currency)}) ist höher als Raten × Betrag pro Rate (${money(maxAmt, f.currency)}). Bitte Anzahl der Raten oder den Betrag pro Rate prüfen.`);
      return;
    }
  }
  const old = editId ? subs.find(s => s.id === editId) : null;
  const item = normalizeSub({
    updatedAt: Date.now(),
    paidThrough: old?.paidThrough,
    paidInstallments: old?.paidInstallments,
    id: editId || uid(), name: f.name.trim(), price: parseFloat(f.price), cycle: f.cycle, currency: f.currency,
    nextDate: f.nextDate, category: f.category.trim(), status: f.status,
    noticeDays: parseInt(f.noticeDays), payment: readListValue(form.elements.payment), notes: f.notes.trim(), account: readListValue(form.elements.account),
    provider: readListValue(form.elements.provider),
    kind: f.kind, totalPayments: parseInt(f.totalPayments),
    paidCount: f.paidUnit === "amount" ? 0 : parseInt(f.paidValue),
    paidAmount: f.paidUnit === "amount" && f.paidValue !== "" ? parseFloat(f.paidValue) : null,
    principal: parseFloat(f.principal), interestRate: parseFloat(f.interestRate),
    usage: f.usage, yearlyAlt: parseFloat(f.yearlyAlt)
  });
  if (!item) return;
  if (old) {
    if (old.status !== "cancelled" && item.status === "cancelled") trackCancel(old);
    if (old.cycle !== "yearly" && item.cycle === "yearly" && old.kind !== "installment") ach.cycleUpgrades++;
    saveAch();
  }
  subs = editId ? subs.map(s => s.id === editId ? item : s) : [...subs, item];
  save(); dlg.close(); render(); maybeRefreshRates();
});
$("#btnCancel").onclick = () => dlg.close();
$("#btnAdd").onclick = $("#btnAddFab").onclick = () => openDlg();
const curOptions = CURRENCIES.map(c => `<option>${c}</option>`).join("");
form.elements.currency.innerHTML = curOptions;
$("#setBase").innerHTML = curOptions;

/* ================= Einstellungen ================= */
const dlgSet = $("#dlgSet");
function renderSettingsInfo() {
  $("#rateInfo").textContent = ratesInfo
    ? `Wechselkurse (EZB) vom ${ratesInfo.date}, geladen am ${new Date(ratesInfo.fetchedAt).toLocaleDateString("de-DE")}.`
    : "Es werden Näherungswerte verwendet. Live-Kurse werden automatisch geladen, sobald du Abos in Fremdwährung anlegst.";
  renderSync();
}
function openSettings() {
  $("#setBase").value = settings.base;
  $("#setRemind").value = settings.remindDays;
  $("#setNoticeRemind").value = settings.noticeRemind;
  $("#setNotif").checked = settings.notif && "Notification" in window && Notification.permission === "granted";
  selProv = cfg.provider || ""; draft = {};
  $("#setAutoLock").value = String(settings.autoLock);
  $("#acName").textContent = Vault.name;
  renderSettingsInfo();
  renderPush();
  dlgSet.showModal();
}
$("#btnSettings").onclick = openSettings;
$("#setClose").onclick = () => dlgSet.close();
$("#setBase").onchange = e => { settings.base = e.target.value; saveSettings(); render(); if (needRates()) refreshRates(false); };
$("#setRemind").onchange = e => { settings.remindDays = Math.max(0, parseInt(e.target.value) || 0); saveSettings(); render(); schedulePlanUpload(); };
$("#setNoticeRemind").onchange = e => { settings.noticeRemind = Math.max(0, parseInt(e.target.value) || 0); saveSettings(); render(); schedulePlanUpload(); };
$("#setNotif").onchange = async e => {
  if (!e.target.checked) { settings.notif = false; saveSettings(); return; }
  let p = "denied";
  try { p = "Notification" in window ? await Notification.requestPermission() : "denied"; } catch {}
  settings.notif = p === "granted"; saveSettings();
  if (!settings.notif) {
    e.target.checked = false;
    alert("Der Browser erlaubt keine Benachrichtigungen für diese Seite (bei lokal geöffneten Dateien oft gesperrt). Nutze stattdessen die Kalender-Datei (.ics) für Erinnerungen.");
  } else checkReminders();
};
$("#setAutoLock").onchange = e => { settings.autoLock = Number(e.target.value) || 0; saveSettings(); Vault.bump(); };
$("#btnRates").onclick = () => refreshRates(true);
$("#btnIcs").onclick = () => { exportIcs(); ach.exportedIcs = true; saveAch(); checkAchievements(subs, view()); };

/* ================= Push-Benachrichtigungen (Server-Konto; src/push.js, lib/pushplan.js) ================= */
// Push-Schlüssel des Kontos liegt im Tresor; { key: null } = abgeschaltet (Merker für den Abgleich)
const pushRaw = () => lsGet(PUSH_KEY, null)?.key || null;
let planTimer = null;
// Erinnerungsplan neu berechnen und verschlüsselt hochladen (gebündelt, nach Änderungen)
function schedulePlanUpload(delay = 4000) {
  if (Vault.mode !== "server" || !pushRaw()) return;
  clearTimeout(planTimer); planTimer = setTimeout(uploadPlan, delay);
}
async function uploadPlan() {
  const raw = pushRaw(); if (!raw || Vault.mode !== "server") return;
  try { await uploadSchedule(raw, buildPushPlan(view(), settings)); }
  catch (e) { console.warn("Push-Plan nicht hochgeladen:", e.message); }
}
const fmtWhen = ts => new Date(ts).toLocaleString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
async function renderPush() {
  if (Vault.mode !== "server") return;
  const sel = $("#pushHour"), hour = settings.pushHour ?? 9;
  sel.innerHTML = Array.from({ length: 17 }, (_, i) => i + 6).map(h => `<option value="${h}"${h === hour ? " selected" : ""}>${String(h).padStart(2, "0")}:00 Uhr</option>`).join("");
  const info = $("#pushInfo"), btn = on => { $("#pushOn").hidden = on; $("#pushOff").hidden = !on; $("#pushTest").hidden = !on; };
  if (!pushSupported()) {
    info.textContent = needsInstall()
      ? "Auf dem iPhone und iPad: FineNance über „Teilen → Zum Home-Bildschirm“ installieren und Push dann in der installierten App aktivieren."
      : "Dieser Browser unterstützt keine Push-Benachrichtigungen.";
    $("#pushOn").hidden = $("#pushOff").hidden = $("#pushTest").hidden = true;
    return;
  }
  const on = !!(await currentSubscription().catch(() => null)) && Notification.permission === "granted";
  btn(on);
  let extra = "";
  try {
    const st = await pushStatus();
    extra = ` · ${st.devices.length} Gerät${st.devices.length === 1 ? "" : "e"} im Konto` + (st.next ? ` · nächste Erinnerung ${fmtWhen(st.next)}` : "");
  } catch {}
  info.textContent = (on ? "Auf diesem Gerät aktiv" : "Auf diesem Gerät aus") + extra + ".";
}
$("#pushOn").onclick = async e => {
  e.target.disabled = true;
  try {
    let raw = pushRaw();
    if (!raw) { raw = newPushKey(); lsSet(PUSH_KEY, { key: raw, changedAt: Date.now() }); }
    await enablePush(raw);
    await uploadPlan();
    showToast("🔔", "Push-Benachrichtigungen auf diesem Gerät aktiviert");
  } catch (err) { alert(err.message || "Aktivieren fehlgeschlagen."); }
  e.target.disabled = false; renderPush();
};
$("#pushOff").onclick = async () => {
  try {
    await disablePush();
    // Letztes Gerät abgemeldet: Plan beim Server leeren und Push fürs Konto abschalten
    const st = await pushStatus().catch(() => null);
    if (st && !st.devices.length) { await uploadSchedule(pushRaw(), []).catch(() => {}); lsSet(PUSH_KEY, { key: null, changedAt: Date.now() }); }
  } catch (err) { alert(err.message || "Abmelden fehlgeschlagen."); }
  renderPush();
};
$("#pushTest").onclick = async () => {
  try {
    const r = await sendTest(pushRaw());
    showToast("📨", r.sent ? `Testnachricht an ${r.sent} Gerät${r.sent > 1 ? "e" : ""} gesendet` : "Kein Gerät erreicht – Push auf dem Gerät erneut aktivieren.");
  } catch (err) { alert(err.message || "Senden fehlgeschlagen."); }
};
$("#pushHour").onchange = e => { settings.pushHour = Number(e.target.value); saveSettings(); schedulePlanUpload(300); renderPush(); };
// Beim Start: Schlüssel für den Service Worker aktuell halten, Plan auffrischen
async function initPush() {
  if (Vault.mode !== "server" || !pushRaw()) return;
  const sub = await currentSubscription().catch(() => null);
  if (sub) storeDeviceKey(pushRaw()).catch(() => {});
  schedulePlanUpload(1500);
}

/* ================= Cloud-Sync (Datei, Nextcloud, Google Drive, OneNote) ================= */
const SYNC_KEY = "abo-manager-sync";
const PROV_LABEL = { file: "Datei im Cloud-Ordner", nextcloud: "Nextcloud", gdrive: "Google Drive", onenote: "OneNote" };
let cfg = { provider: null };                   // befüllt in loadCfg()
function loadCfg() {
  cfg = Object.assign({ provider: null }, lsGet(SYNC_KEY, {}));
  cfg.nextcloud = Object.assign({ url: "", user: "", pass: "", path: "abo-manager-sync.json" }, cfg.nextcloud);
  cfg.gdrive = Object.assign({ clientId: "" }, cfg.gdrive);
  cfg.onenote = Object.assign({ clientId: "", pageId: "" }, cfg.onenote);
}
const saveCfg = () => { cfg.changedAt = Date.now(); return lsSet(SYNC_KEY, cfg); };

class AuthError extends Error {}
const b64 = s => btoa(unescape(encodeURIComponent(s)));
const unb64 = s => decodeURIComponent(escape(atob(s)));
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const scripts = new Map();
function loadScript(src) {
  if (!scripts.has(src)) scripts.set(src, new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.async = true; s.onload = res;
    s.onerror = () => { scripts.delete(src); rej(new Error("Skript konnte nicht geladen werden (offline?).")); };
    document.head.appendChild(s);
  }));
  return scripts.get(src);
}
function parsePayload(text) {
  if (!text || !text.trim()) return null;
  const j = JSON.parse(text);
  return Array.isArray(j) ? { subs: j, updatedAt: 0 } : { subs: j.subs || [], updatedAt: Number(j.updatedAt) || 0 };
}
const payload = () => ({ app: "abo-manager", version: 2, updatedAt: meta.updatedAt, subs });

// Zugriff auf Web-APIs mit Bearer-Token; abgelaufenes Token => AuthError => "Sync fortsetzen"
async function bearer(ts, url, opt = {}, who = "Dienst") {
  if (!ts.token || Date.now() > ts.exp) throw new AuthError(`${who}-Anmeldung abgelaufen.`);
  let r;
  try { r = await fetch(url, { ...opt, headers: { Authorization: "Bearer " + ts.token, ...(opt.headers || {}) } }); }
  catch { throw new Error(`${who} nicht erreichbar (offline?).`); }
  if (r.status === 401) { ts.token = null; throw new AuthError(`${who}-Anmeldung abgelaufen.`); }
  return r;
}

const idb = {
  db: null,
  open() { return this.db ||= new Promise((res, rej) => { const r = indexedDB.open("abo-manager", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async run(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const q = fn(db.transaction("kv", mode).objectStore("kv")); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
  get(k) { return this.run("readonly", s => s.get(k)); },
  set(k, v) { return this.run("readwrite", s => s.put(v, k)); },
  del(k) { return this.run("readwrite", s => s.delete(k)); }
};
const syncSupported = "showSaveFilePicker" in window;
const HANDLE_KEY = () => "handle:" + Vault.uid;      // Sync-Datei-Zugriff pro Profil getrennt

/* ---- Anbieter 1: Datei in einem Cloud-Ordner (File System Access API) ---- */
function fileBackend() {
  let handle = null;
  return {
    name: "file",
    async init() {
      if (!syncSupported) throw new Error("Dieser Browser unterstützt keine Sync-Datei (Chrome oder Edge nutzen).");
      handle = await idb.get(HANDLE_KEY());
      if (!handle) throw new Error("Sync-Datei nicht mehr gespeichert – bitte neu auswählen.");
      return (await handle.queryPermission({ mode: "readwrite" })) === "granted" ? "ok" : "needs-permission";
    },
    async connect() {
      if (!syncSupported) throw new Error("Dieser Browser unterstützt keine Sync-Datei (Chrome oder Edge nutzen).");
      handle = await showSaveFilePicker({ suggestedName: "abo-manager-sync.json", types: [{ description: "FineNance Sync-Datei", accept: { "application/json": [".json"] } }] });
      await idb.set(HANDLE_KEY(), handle);
    },
    async authorize() { if (await handle.requestPermission({ mode: "readwrite" }) !== "granted") throw new AuthError("Zugriff nicht erlaubt."); },
    async read() { return parsePayload(await (await handle.getFile()).text()); },
    async write(p) { const w = await handle.createWritable(); await w.write(JSON.stringify(p, null, 2)); await w.close(); return true; },
    async disconnect() { await idb.del(HANDLE_KEY()); },
    describe() { return handle ? `Datei „${handle.name}“` : "Sync-Datei"; }
  };
}

/* ---- Anbieter 2: Nextcloud über WebDAV (App-Passwort, CORS-Freigabe nötig) ---- */
function nextcloudBackend(c) {
  const parts = String(c.path || "").split("/").filter(Boolean);
  const base = String(c.url || "").replace(/\/+$/, "");
  const dav = `${base}/remote.php/dav/files/${encodeURIComponent(c.user)}`;
  const url = `${dav}/${parts.map(encodeURIComponent).join("/")}`;
  const auth = "Basic " + b64(`${c.user}:${c.pass}`);
  let etag = null, missing = false;
  const req = async (u, opt = {}) => {
    let r;
    try { r = await fetch(u, { cache: "no-store", ...opt, headers: { Authorization: auth, ...(opt.headers || {}) } }); }
    catch { throw new Error("Nextcloud nicht erreichbar: Adresse falsch oder CORS nicht freigegeben (siehe SYNC.de.md)."); }
    if (r.status === 401) throw new AuthError("Benutzername oder App-Passwort falsch.");
    return r;
  };
  return {
    name: "nextcloud",
    async init() { return "ok"; },
    async connect() { await this.read(); },
    async authorize() { await this.read(); },
    async read() {
      const r = await req(url);
      if (r.status === 404) { etag = null; missing = true; return null; }
      if (!r.ok) throw new Error("Nextcloud: HTTP " + r.status);
      missing = false; etag = r.headers.get("ETag");
      return parsePayload(await r.text());
    },
    async write(p) {
      const headers = { "Content-Type": "application/json" };
      if (etag) headers["If-Match"] = etag; else if (missing) headers["If-None-Match"] = "*";
      const body = JSON.stringify(p, null, 2);
      let r = await req(url, { method: "PUT", headers, body });
      if (r.status === 409 && parts.length > 1) {     // Zielordner fehlt
        for (let i = 1; i < parts.length; i++) await req(`${dav}/${parts.slice(0, i).map(encodeURIComponent).join("/")}`, { method: "MKCOL" });
        r = await req(url, { method: "PUT", headers, body });
      }
      if (r.status === 412) return false;             // zwischenzeitlich geändert
      if (!r.ok) throw new Error("Nextcloud: HTTP " + r.status);
      etag = r.headers.get("ETag"); missing = false;
      return true;
    },
    async disconnect() { c.pass = ""; },
    describe() { return `${base} (${c.user})`; }
  };
}

/* ---- Anbieter 3: Google Drive (versteckter App-Ordner, Scope drive.appdata) ---- */
function gdriveBackend(c) {
  const ts = { token: null, exp: 0 };
  const FILE = "abo-manager.json";
  let fileId = null;
  const gf = (url, opt) => bearer(ts, url, opt, "Google");
  const find = async () => {
    if (fileId) return fileId;
    const q = encodeURIComponent(`name='${FILE}' and trashed=false`);
    const r = await gf(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id)&pageSize=1`);
    if (!r.ok) throw new Error("Google Drive: HTTP " + r.status);
    fileId = (await r.json()).files?.[0]?.id || null;
    return fileId;
  };
  return {
    name: "gdrive",
    async init() { loadScript("https://accounts.google.com/gsi/client").catch(() => {}); return "needs-permission"; },
    async connect() { await this.authorize(); await this.read(); },
    async authorize() {
      if (!c.clientId) throw new Error("Client-ID fehlt.");
      if (location.protocol === "file:") throw new Error("Für Google Drive muss die App über http://localhost laufen (FineNance-starten.cmd).");
      await loadScript("https://accounts.google.com/gsi/client");
      await new Promise((res, rej) => {
        const tc = google.accounts.oauth2.initTokenClient({
          client_id: c.clientId, scope: "https://www.googleapis.com/auth/drive.appdata",
          callback: r => {
            if (r.error) return rej(new AuthError(r.error_description || r.error));
            ts.token = r.access_token; ts.exp = Date.now() + (Number(r.expires_in) - 60) * 1000; res();
          },
          error_callback: e => rej(new AuthError(e.type === "popup_closed" ? "Anmeldung abgebrochen."
            : e.type === "popup_failed_to_open" ? "Popup blockiert – bitte Popups für diese Seite erlauben."
            : (e.message || "Anmeldung fehlgeschlagen.")))
        });
        tc.requestAccessToken();
      });
    },
    async read() {
      const id = await find();
      if (!id) return null;
      const r = await gf(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`);
      if (r.status === 404) { fileId = null; return null; }
      if (!r.ok) throw new Error("Google Drive: HTTP " + r.status);
      return parsePayload(await r.text());
    },
    async write(p) {
      const json = JSON.stringify(p), id = await find();
      let r;
      if (id) {
        r = await gf(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`,
          { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: json });
        if (r.status === 404) { fileId = null; return this.write(p); }
      } else {
        const bd = "abo" + Math.random().toString(36).slice(2);
        const body = `--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: FILE, parents: ["appDataFolder"] })}\r\n`
          + `--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${json}\r\n--${bd}--`;
        r = await gf("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
          { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${bd}` }, body });
        if (r.ok) fileId = (await r.json()).id;
      }
      if (!r.ok) throw new Error("Google Drive: HTTP " + r.status);
      return true;
    },
    async disconnect() {
      try { if (ts.token) google.accounts.oauth2.revoke(ts.token); } catch {}
      ts.token = null;
    },
    describe() { return "Google Drive (App-Ordner)"; }
  };
}

/* ---- Microsoft-Anmeldung (OAuth-Code-Flow mit PKCE im Popup) ---- */
async function msAuthorize(clientId) {
  if (!clientId) throw new Error("Anwendungs-ID fehlt.");
  if (location.protocol === "file:") throw new Error("Für OneNote muss die App über http://localhost laufen (FineNance-starten.cmd).");
  const rnd = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
  const win = window.open("", "aboms", "width=520,height=700");   // sofort öffnen (Popup-Blocker), URL folgt
  if (!win) throw new AuthError("Popup blockiert – bitte Popups für diese Seite erlauben.");
  const verifier = rnd(48), state = "aboms-" + rnd(12), redirect = location.origin + location.pathname;
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  win.location.href = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?" + new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: redirect, response_mode: "query",
    scope: "Notes.ReadWrite", state, code_challenge: challenge, code_challenge_method: "S256"
  });
  const params = await new Promise((resolve, reject) => {
    const done = fn => v => { clearInterval(timer); window.removeEventListener("message", onMsg); try { win.close(); } catch {} fn(v); };
    const ok = done(resolve), fail = done(reject);
    const onMsg = e => { if (e.origin === location.origin && e.data?.type === "aboms") ok(new URL(e.data.href).searchParams); };
    window.addEventListener("message", onMsg);
    const timer = setInterval(() => {
      let href = "";
      try { href = win.location.href; } catch {}          // solange die Login-Seite offen ist: fremde Origin
      if (href.startsWith(redirect) && href.includes("state=")) return ok(new URL(href).searchParams);
      if (win.closed) fail(new AuthError("Anmeldung abgebrochen."));
    }, 300);
  });
  if (params.get("state") !== state) throw new AuthError("Anmeldung ungültig (State).");
  if (params.get("error")) throw new AuthError(params.get("error_description") || params.get("error"));
  const r = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, grant_type: "authorization_code", code: params.get("code"),
      redirect_uri: redirect, code_verifier: verifier, scope: "Notes.ReadWrite" })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new AuthError(j.error_description || "Token konnte nicht abgerufen werden (Redirect-URI als „Single-Page-Anwendung“ registriert?).");
  return { token: j.access_token, exp: Date.now() + (Number(j.expires_in) - 60) * 1000 };
}

/* ---- Anbieter 4: OneNote (Microsoft Graph) – Daten liegen auf einer Notizbuch-Seite ---- */
function onenoteBackend(c) {
  const ts = { token: null, exp: 0 };
  const TITLE = "FineNance Sync", G = "https://graph.microsoft.com/v1.0/me/onenote/pages";
  const LEGACY_TITLE = "ABOmination Sync";
  let pageId = c.pageId || null;
  const gf = (url, opt) => bearer(ts, url, opt, "Microsoft");
  const summary = p => p.subs.length
    ? p.subs.map(s => `<p>${esc(s.name)} – ${esc(money(s.price, s.currency))} ${esc(CYCLES[s.cycle]?.label || "")}`
        + `${s.kind === "installment" ? ` (Ratenzahlung, ${s.totalPayments} Raten)` : ""} – nächste Zahlung ${esc(s.nextDate)}</p>`).join("")
    : "<p>Keine Abos.</p>";
  const dataBlock = p => `<p>ABO-DATEN-BEGIN ${b64(JSON.stringify(p))} ABO-DATEN-ENDE</p>`;
  const pageHtml = p => `<!DOCTYPE html><html><head><title>${TITLE}</title></head><body>`
    + `<p>Diese Seite wird automatisch von FineNance verwaltet. Bitte nicht bearbeiten.</p>`
    + `<div data-id="abo-summary">${summary(p)}</div><div data-id="abo-data">${dataBlock(p)}</div></body></html>`;
  const remember = id => { pageId = id; c.pageId = id || ""; saveCfg(); };
  const find = async () => {
    if (pageId) return pageId;
    for (const title of [TITLE, LEGACY_TITLE]) {
      const r = await gf(`${G}?$filter=${encodeURIComponent(`title eq '${title}'`)}&$select=id&$top=1`);
      if (!r.ok) throw new Error("OneNote: HTTP " + r.status);
      const id = (await r.json()).value?.[0]?.id;
      if (id) {
        remember(id);
        return id;
      }
    }
    return null;
  };
  const create = async p => {
    const r = await gf(G, { method: "POST", headers: { "Content-Type": "text/html" }, body: pageHtml(p) });
    if (!r.ok) throw new Error("OneNote: HTTP " + r.status);
    remember((await r.json()).id);
  };
  return {
    name: "onenote",
    async init() { return "needs-permission"; },
    async connect() { await this.authorize(); await this.read(); },
    async authorize() { Object.assign(ts, await msAuthorize(c.clientId)); },
    async read() {
      const id = await find();
      if (!id) return null;
      const r = await gf(`${G}/${id}/content`);
      if (r.status === 404) { remember(null); return null; }
      if (!r.ok) throw new Error("OneNote: HTTP " + r.status);
      const text = new DOMParser().parseFromString(await r.text(), "text/html").body.textContent;
      const m = /ABO-DATEN-BEGIN\s+([A-Za-z0-9+/=\s]+?)\s+ABO-DATEN-ENDE/.exec(text);
      return m ? parsePayload(unb64(m[1].replace(/\s+/g, ""))) : null;
    },
    async write(p) {
      const id = await find();
      if (!id) { await create(p); return true; }
      const cmds = [
        { target: "#abo-summary", action: "replace", content: `<div data-id="abo-summary">${summary(p)}</div>` },
        { target: "#abo-data", action: "replace", content: `<div data-id="abo-data">${dataBlock(p)}</div>` }];
      const r = await gf(`${G}/${id}/content`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cmds) });
      if (r.ok) return true;
      if (r.status === 400 || r.status === 404) {       // Seite verändert/gelöscht: neu anlegen, alte entfernen
        await create(p);
        await gf(`${G}/${id}`, { method: "DELETE" }).catch(() => {});
        return true;
      }
      throw new Error("OneNote: HTTP " + r.status);
    },
    async disconnect() { ts.token = null; },
    describe() { return "OneNote (Seite „" + TITLE + "“)"; }
  };
}
const BACKENDS = { file: fileBackend, nextcloud: nextcloudBackend, gdrive: gdriveBackend, onenote: onenoteBackend };
const makeBackend = name => BACKENDS[name](cfg[name] || {});

/* ---- Sync-Steuerung ---- */
let backend = null, syncState = "off", syncMsg = "", pushTimer = null, syncing = false, syncAgain = false;
let selProv = "", draft = {};

// Neuere Version gewinnt (ganzer Datenbestand); bei Konflikt (Anbieter meldet false) erneut lesen
async function syncNow() {
  if (!backend || syncState === "needs-permission") return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  try {
    for (let i = 0; i < 3; i++) {
      syncAgain = false;
      const r = await backend.read();
      let conflict = false;
      if (r && r.updatedAt > meta.updatedAt) { subs = clean(r.subs); meta.updatedAt = r.updatedAt; persist(); render(); }
      else if (!r || r.updatedAt < meta.updatedAt) conflict = (await backend.write(payload())) === false;
      if (!conflict && !syncAgain) break;
    }
    syncState = "ok"; syncMsg = "";
  } catch (err) {
    if (err instanceof AuthError) { syncState = "needs-permission"; syncMsg = err.message; }
    else { console.error(err); syncState = "error"; syncMsg = err.message || String(err); }
  } finally { syncing = false; }
  renderSync();
}
function schedulePush() { if (backend) { clearTimeout(pushTimer); pushTimer = setTimeout(syncNow, 600); } }

async function initialMerge() {
  const r = await backend.read();
  if (r && r.subs.length) {
    const remote = clean(r.subs);
    let useRemote = !subs.length;
    if (subs.length && r.updatedAt !== meta.updatedAt)
      useRemote = confirm(`Am Ziel liegen bereits ${remote.length} Abos (lokal: ${subs.length}).\n\nOK = Daten vom Ziel laden (lokale Daten werden ersetzt)\nAbbrechen = lokale Daten dorthin schreiben`);
    if (useRemote) { subs = remote; meta.updatedAt = r.updatedAt || Date.now(); }
    else meta.updatedAt = Date.now();
    persist();
  } else if (!meta.updatedAt) { meta.updatedAt = Date.now(); persist(); }
}

async function connectSelected() {
  const name = selProv, val = id => ($("#" + id)?.value ?? draft[id] ?? "").trim();
  if (name === "nextcloud") {
    cfg.nextcloud = { url: val("ncUrl"), user: val("ncUser"), pass: $("#ncPass")?.value ?? draft.ncPass ?? "", path: val("ncPath") || "abo-manager-sync.json" };
    if (!/^https?:\/\//.test(cfg.nextcloud.url) || !cfg.nextcloud.user || !cfg.nextcloud.pass) return alert("Bitte Adresse (mit https://), Benutzername und App-Passwort eingeben.");
  } else if (name === "gdrive") {
    cfg.gdrive.clientId = val("gdId");
    if (!cfg.gdrive.clientId) return alert("Bitte die Google-Client-ID eingeben.");
  } else if (name === "onenote") {
    cfg.onenote.clientId = val("onId");
    if (!cfg.onenote.clientId) return alert("Bitte die Anwendungs-(Client-)ID eingeben.");
  }
  const nb = makeBackend(name);
  try { await nb.connect(); }                    // Nutzeraktion: Dateiauswahl, Anmeldung bzw. Verbindungstest
  catch (e) { if (e.name !== "AbortError") alert("Verbindung fehlgeschlagen: " + (e.message || e)); return; }
  const old = backend;
  backend = nb; cfg.provider = name; saveCfg(); draft = {};
  ach.syncConnected = true; saveAch();
  if (old && old.name !== nb.name) old.disconnect?.().catch(() => {});
  try { await initialMerge(); syncState = "ok"; syncMsg = ""; await syncNow(); render(); }
  catch (e) { console.error(e); syncState = "error"; syncMsg = e.message || String(e); }
  renderSync();
}
async function resumeSync() {
  try { await backend.authorize(); syncState = "ok"; syncMsg = ""; await syncNow(); }
  catch (e) { if (e.name !== "AbortError") { syncMsg = e.message || String(e); alert("Anmeldung fehlgeschlagen: " + syncMsg); } }
  renderSync();
}
async function disconnectSync() {
  if (backend) { try { await backend.disconnect?.(); } catch {} }
  backend = null; cfg.provider = null; syncState = "off"; syncMsg = ""; saveCfg(); renderSync();
}
async function initSync() {
  try {
    if (!cfg.provider && syncSupported) {          // Übernahme einer früheren Sync-Datei
      try { if (await idb.get(HANDLE_KEY())) { cfg.provider = "file"; selProv = "file"; saveCfg(); } } catch {}
    }
    if (cfg.provider) {
      backend = makeBackend(cfg.provider);
      syncState = await backend.init();
      if (syncState === "ok") await syncNow();
    }
  } catch (e) { console.error(e); syncState = "error"; syncMsg = e.message || String(e); }
  renderSync();
}

/* ---- Oberfläche ---- */
// Server-Konto: Status des Abgleichs mit dem FineNance-Server
const SRV_STATUS = { ok: ["Synchronisiert", "ok"], saving: ["Speichert …", ""], offline: ["Offline", "warn"], auth: ["Neu anmelden", "warn"], error: ["Sync-Fehler", "err"] };
function renderServerSync() {
  const st = Vault.store, [label, cls] = SRV_STATUS[st.status] || SRV_STATUS.ok, b = $("#btnSync");
  b.hidden = false; b.className = "btn pill " + cls;
  b.innerHTML = `<span class="ic">${ICON.cloud}</span><span class="lbl-m">${label}</span>`;
  b.setAttribute("aria-label", label);
  b.title = st.message || (st.status === "ok" ? "Mit dem Server abgeglichen. Klicken = jetzt abgleichen." : "");
}
function renderSync() {
  if (Vault.mode === "server") return renderServerSync();
  const L = { off: ["☁ Sync aus", ""], ok: ["☁ Sync aktiv", "ok"], "needs-permission": ["☁ Sync fortsetzen", "warn"], error: ["☁ Sync-Fehler", "err"] }[syncState];
  const b = $("#btnSync");
  b.hidden = false; b.innerHTML = `<span class="ic">${ICON.cloud}</span><span class="lbl-m">${L[0].replace("☁ ", "")}</span>`; b.className = "btn pill " + L[1];
  b.setAttribute("aria-label", L[0].replace("☁ ", ""));
  renderSyncPanel();
}
function syncForm(sel) {
  const d = (id, def) => esc(draft[id] ?? def ?? "");
  const local = location.protocol === "file:";
  const redirect = esc(location.origin + location.pathname);
  const warn = local && sel !== "file"
    ? `<p class="warn">Die App ist gerade als Datei geöffnet. Für ${PROV_LABEL[sel]} bitte über <b>FineNance-starten.cmd</b> starten (http://localhost:8765) – siehe SYNC.de.md.</p>` : "";
  if (sel === "file") return `<p class="muted small">Wähle eine Datei in einem Ordner, den ein Sync-Programm abgleicht (OneDrive, Google Drive für Desktop, Nextcloud-Client, Dropbox …). Die App hält sie automatisch aktuell. Auf dem zweiten Gerät wählst du dieselbe Datei. Funktioniert in Chrome und Edge.</p>
    <div class="row-btns"><button class="btn small primary" data-sync="connect"${syncSupported ? "" : " disabled"}>Sync-Datei wählen …</button></div>`;
  if (sel === "nextcloud") return warn + `
    <label>Server-Adresse<input id="ncUrl" placeholder="https://cloud.example.com" value="${d("ncUrl", cfg.nextcloud.url)}"></label>
    <label>Benutzername<input id="ncUser" autocomplete="off" value="${d("ncUser", cfg.nextcloud.user)}"></label>
    <label>App-Passwort<input id="ncPass" type="password" autocomplete="new-password" value="${d("ncPass", cfg.nextcloud.pass)}"></label>
    <label>Dateipfad in deiner Nextcloud<input id="ncPath" value="${d("ncPath", cfg.nextcloud.path)}"></label>
    <p class="muted small">App-Passwort erzeugst du in Nextcloud unter Einstellungen → Sicherheit (es wird in diesem Browser gespeichert und lässt sich dort jederzeit widerrufen). Dein Server muss die Herkunft <b>${esc(location.origin)}</b> per CORS erlauben.</p>
    <div class="row-btns"><button class="btn small primary" data-sync="connect">Verbinden</button></div>`;
  if (sel === "gdrive") return warn + `
    <label>Google-Client-ID<input id="gdId" placeholder="123…apps.googleusercontent.com" value="${d("gdId", cfg.gdrive.clientId)}"></label>
    <p class="muted small">Autorisierte JavaScript-Quelle in der Google Cloud Console: <b>${esc(location.origin)}</b>. Die Daten liegen im versteckten App-Ordner deines Drive (nur diese App sieht sie).</p>
    <div class="row-btns"><button class="btn small primary" data-sync="connect">Mit Google verbinden</button></div>`;
  if (sel === "onenote") return warn + `
    <label>Anwendungs-(Client-)ID<input id="onId" placeholder="00000000-0000-0000-0000-000000000000" value="${d("onId", cfg.onenote.clientId)}"></label>
    <p class="muted small">Redirect-URI (Plattform „Single-Page-Anwendung“): <b>${redirect}</b>. FineNance verwendet deine bestehende Sync-Seite weiter oder legt „FineNance Sync“ in deinem Standard-Notizbuch an.</p>
    <div class="row-btns"><button class="btn small primary" data-sync="connect">Mit Microsoft verbinden</button></div>`;
  return "";
}
function renderSyncPanel() {
  const el = $("#syncPanel"); if (!el) return;
  $("#syncProv").value = selProv;
  if (!selProv) { el.innerHTML = `<p class="muted small">Ohne Sync liegen die Daten nur in diesem Browser. Sichern kannst du sie jederzeit unter „Daten“.</p>`; return; }
  if (backend && cfg.provider === selProv) {
    const st = { ok: "Verbunden und aktuell.", "needs-permission": "Anmeldung nötig oder abgelaufen.", error: "Letzter Abgleich fehlgeschlagen.", off: "" }[syncState];
    el.innerHTML = `<p class="small">Verbunden mit <b>${esc(backend.describe())}</b>. ${esc(st)}${syncMsg ? `<br><span class="${syncState === "ok" ? "muted" : "warn"}">${esc(syncMsg)}</span>` : ""}</p>
      <div class="row-btns">${syncState === "needs-permission"
        ? `<button class="btn small primary" data-sync="resume">Anmelden</button>`
        : `<button class="btn small" data-sync="now">Jetzt abgleichen</button>`}
      <button class="btn small danger" data-sync="off">Trennen</button></div>`;
  } else el.innerHTML = syncForm(selProv);
}
$("#syncProv").addEventListener("change", async e => {
  selProv = e.target.value; draft = {};
  if (!selProv && backend && confirm("Sync trennen? Die Daten bleiben lokal erhalten.")) await disconnectSync();
  renderSyncPanel();
});
$("#syncPanel").addEventListener("input", e => { if (e.target.id) draft[e.target.id] = e.target.value; });
$("#syncPanel").addEventListener("click", e => {
  const a = e.target.dataset.sync;
  if (a === "connect") connectSelected(); else if (a === "resume") resumeSync();
  else if (a === "now") syncNow(); else if (a === "off") disconnectSync();
});
$("#btnSync").onclick = () => {
  if (Vault.mode === "server") {
    if (Vault.store.status === "auth") { if (confirm("Die Sitzung ist abgelaufen. Jetzt sperren und neu anmelden? Nicht übertragene Änderungen bleiben in der Offline-Kopie erhalten.")) Vault.lock(); }
    else Vault.flush().then(() => Vault.store.pull());
    return;
  }
  if (syncState === "needs-permission") resumeSync(); else openSettings();
};

/* ================= Tabelle / Filter ================= */
$("#rows").addEventListener("click", e => {
  const ed = e.target.closest("[data-edit]"), del = e.target.closest("[data-del]"), unpaid = e.target.closest("[data-unpaid]");
  if (unpaid) { setPaidThrough(unpaid.dataset.unpaid, ""); return; }
  if (ed) openDlg(ed.dataset.edit);
  if (del) removeSub(del.dataset.del);
});
// Löschen (Tabelle und Ratenkauf-Widget). Aktive Abos zählen als Kündigung; eine bereits abbezahlte
// Ratenzahlung nicht – dort kann ein Eingabefehler auch aus den Errungenschaften zurückgenommen werden.
function removeSub(id) {
  const s = subs.find(x => x.id === id); if (!s) return;
  const v = view().find(x => x.id === id), paidOff = !!v && v.inst && v.state === "done";
  if (!confirm(`„${s.name}“ wirklich löschen?`)) return;
  if (paidOff) {
    if (ach.doneInstallmentIds.includes(id) && confirm("War das ein Eingabefehler?\n\nOK = Die Zählung „Ratenzahlung abbezahlt“ zurücknehmen (auch dadurch erhaltene Errungenschaften)\nAbbrechen = Fortschritt behalten")) {
      ach.doneInstallmentIds = ach.doneInstallmentIds.filter(x => x !== id);
      ach.installmentsPaid = Math.max(0, ach.installmentsPaid - 1);
      if (ach.installmentsPaid < 1) delete ach.unlocked["debt-free"];
      if (ach.installmentsPaid < 3) delete ach.unlocked["debt-free-3"];
      saveAch();
    }
  } else if (s.status !== "cancelled") { trackCancel(s); saveAch(); }
  meta.deleted = { ...meta.deleted, [id]: Date.now() };                   // Grabstein, damit der Abgleich die Löschung übernimmt
  subs = subs.filter(x => x.id !== id); save(); render();
}
document.querySelector("thead").addEventListener("click", e => {
  const th = e.target.closest("[data-sort]"); if (!th) return;
  const k = th.dataset.sort;
  sort = { key: k, dir: sort.key === k ? -sort.dir : 1 };
  render();
});
["#q", "#fStatus", "#fCat", "#fKind", "#fAcc"].forEach(s => $(s).addEventListener("input", render));

/* ================= Export / Import ================= */
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("#btnExport").onclick = () => {
  download(`abos-${toISO(today())}.json`, JSON.stringify(buildBackup({ subs, meta, settings, achievements: ach, income, lists, bookings }), null, 2), "application/json");
  ach.exportedJson = true; saveAch(); checkAchievements(subs, view());
};
$("#btnCsv").onclick = () => {
  const cell = v => `"${String(v ?? "").replace(/"/g, '""')}"`, num = v => v.toFixed(2).replace(".", ",");
  const head = ["Name","Art","Kategorie","Preis","Währung","Abrechnung",`Pro Monat (${settings.base})`,"Nächste Zahlung","Status","Raten bezahlt/gesamt","Kaufpreis","Zinssatz p. a. (%)","Gesamtkosten Raten","Nutzung","Anbieter","Bankkonto","Zahlungsmittel","Kündigungsfrist (Tage)","Notizen"];
  const rows = view().map(s => [s.name, s.inst ? "Ratenzahlung" : "Abo", s.category, num(s.price), s.currency, CYCLES[s.cycle].label, num(s.monthly),
    toISO(s.next), STATUS[s.state], s.inst ? `${s.paid}/${s.totalPayments}` : "",
    s.loan ? num(s.principal) : "", s.loan && s.interestRate > 0 ? String(s.interestRate).replace(".", ",") : "", s.loan ? num(s.loan.total) : "", USAGE[s.usage] || "", s.provider, s.account, s.payment, s.noticeDays, s.notes]);
  download(`abos-${toISO(today())}.csv`, "\ufeff" + [head, ...rows].map(r => r.map(cell).join(";")).join("\r\n"), "text/csv;charset=utf-8");
};
$("#btnImport").onclick = () => $("#fileImport").click();
$("#fileImport").addEventListener("change", async e => {
  const file = e.target.files[0]; e.target.value = "";
  if (!file) return;
  let b;
  try { b = parseBackup(JSON.parse(await file.text())); }
  catch { return alert("Datei konnte nicht gelesen werden. Erwartet wird eine JSON-Sicherung aus dieser App."); }
  const extra = [b.settings && "Einstellungen werden übernommen", b.income && "Gehaltsangaben werden übernommen", b.bookings.length > 0 && "Einmalige Buchungen werden übernommen", "eigene Listen werden ergänzt", b.achievements && "Errungenschaften werden zusammengeführt"].filter(Boolean);
  if (confirm(`${b.subs.length} Abos importieren? Die aktuellen Daten (${subs.length}) werden ersetzt.${extra.length ? "\n" + extra.join(", ") + "." : ""}`)) applyBackup(b);
});
// Sicherung übernehmen: Abos ersetzen (ersetzte als gelöscht markieren), Einstellungen übernehmen, Errungenschaften zusammenführen
function applyBackup(b) {
  const now = Date.now(), c = b.subs.map(s => ({ ...s, updatedAt: now }));
  const keep = new Set(c.map(s => s.id));                                  // ersetzte Einträge als gelöscht markieren (Abgleich)
  meta.deleted = { ...meta.deleted, ...Object.fromEntries(subs.filter(s => !keep.has(s.id)).map(s => [s.id, now])) };
  if (b.settings) { settings = { ...settings, ...b.settings }; saveSettings(); Vault.bump(); }
  if (b.achievements) { ach = mergeAch(ach, b.achievements); saveAch(); }
  if (b.income) { income = b.income; saveIncome(); }
  if (b.bookings.length) {
    const existing = new Map(bookings.map(entry => [entry.id, entry.updatedAt]));
    const restored = b.bookings.map(entry => ({ ...entry, updatedAt: Math.max(now, (existing.get(entry.id) ?? 0) + 1) }));
    bookings = mergeBookings(restored, bookings);
    saveBookings();
  }
  // Listen ergänzen: Einträge aus der Sicherung und alle Namen, die in den eingelesenen Abos stehen
  const before = lists;
  for (const it of b.lists?.items || []) lists = addItem(lists, it.type, it.name).lists;
  for (const it of seedFromSubs(c).items) lists = addItem(lists, it.type, it.name).lists;
  if (lists !== before) saveLists();
  subs = c; save(); render(); maybeRefreshRates();
}
// Demo (Website): Beispieldaten in ein frisch angelegtes lokales Profil laden
export async function loadDemoData(url = "./demo-data.json") {
  try {
    const r = await fetch(url, { cache: "no-store" });
    if (r.ok) applyBackup(parseBackup(await r.json()));
  } catch (e) { console.warn("Beispieldaten nicht geladen:", e.message); }
}

/* ================= Design: Icons, Zeitleiste, Effekte ================= */
const svg = p => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const ICON = {
  calendar: svg('<rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M8 2.5v4M16 2.5v4M3 10h18"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  trend: svg('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
  bank: svg('<path d="M3 10l9-6 9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 20h18"/>'),
  bulb: svg('<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>'),
  receipt: svg('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
  trophy: svg('<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a2 2 0 0 0 0 4h3M16 6h3a2 2 0 0 1 0 4h-3"/><path d="M12 13v4M8.5 20h7"/>'),
  pie: svg('<path d="M12 3v9h9"/><path d="M20.4 15A9 9 0 1 1 9 3.6"/>'),
  arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  lock: svg('<rect x="4" y="10" width="16" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
  cloud: svg('<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  coins: svg('<ellipse cx="9" cy="6" rx="6" ry="2.5"/><path d="M3 6v4c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V6"/><path d="M3 10v4c0 1.4 2.7 2.5 6 2.5"/><ellipse cx="17" cy="15" rx="4" ry="1.8"/><path d="M13 15v3.2c0 1 1.8 1.8 4 1.8s4-.8 4-1.8V15"/>'),
  calc: svg('<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8.5 7.5h7"/><path d="M9 12h.01M12 12h.01M15 12h.01M9 15.5h.01M12 15.5h.01M15 15.5h.01M9 19h.01M12 19h.01"/>'),
  grid: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>'),
  tag: svg('<path d="M3 12V4.5A1.5 1.5 0 0 1 4.5 3H12l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.4"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/>')
};
// Zeitleiste der nächsten 30 Tage: Punkte nach Tagen positioniert, Karten auf 3 Bahnen verteilt (überlappungsarm)
function renderTimeline(soon) {
  const el = $("#timeline"), DAYS = 30;
  if (!soon.length) { el.innerHTML = `<div class="muted" style="padding:28px 0">Keine Zahlungen in den nächsten 30 Tagen.</div>`; return; }
  const last = [-99, -99, -99];
  const marks = soon.map(s => {
    const x = Math.min(100, Math.max(0, s.inDays / DAYS * 100));
    let lane = [0, 1, 2].find(l => x - last[l] >= 15);                // erste Bahn mit genug Abstand
    if (lane === undefined) lane = last.indexOf(Math.min(...last));
    last[lane] = x;
    const edge = x < 9 ? " edge-l" : x > 91 ? " edge-r" : "";
    return `<div class="tl-mark lane${lane}${s.inst ? " inst" : ""}${edge}" style="left:${x.toFixed(2)}%" tabindex="0" title="${esc(s.name)} · ${fmtDate(s.next)} · ${esc(money(s.due, s.currency))}">
      <span class="tl-stem"></span><span class="tl-dot"></span>
      <span class="tl-card"><b>${esc(s.name)}</b><small>${fmtDate(s.next)} · ${money(s.due, s.currency)}</small></span></div>`;
  }).join("");
  const ticks = [0, 7, 14, 21, 30].map(d => `<span class="tl-tick" style="left:${d / DAYS * 100}%"><i></i><em>${d === 0 ? "Heute" : "+" + d + " Tage"}</em></span>`).join("");
  el.innerHTML = `<div class="tl"><div class="tl-line"></div>${ticks}${marks}</div>`;
}
// Errungenschaften-Kachel auf dem Dashboard
function renderAchTile() {
  const el = $("#achTile"); if (!el) return;
  const n = Object.keys(ach.unlocked).length, tot = ACHIEVEMENTS.length;
  const recent = ACHIEVEMENTS.filter(a => ach.unlocked[a.id]).sort((a, b) => ach.unlocked[b.id] - ach.unlocked[a.id]).slice(0, 6);
  const nexts = ACHIEVEMENTS.filter(a => !ach.unlocked[a.id]).slice(0, 3);
  el.innerHTML = `<div class="tile-head"><span class="ic-c">${ICON.trophy}</span><h2>Errungenschaften</h2></div>
    <div class="ach-tile-body">
      <div class="ach-big"><span class="num-serif">${n}</span><span class="muted">von ${tot} freigeschaltet</span></div>
      <div class="ach-bar"><i style="width:${(n / tot * 100).toFixed(0)}%"></i></div>
      ${recent.length ? `<div><div class="eyebrow" style="margin-bottom:10px">Zuletzt freigeschaltet</div><div class="ach-recent">${recent.map(a => `<span class="ach-pill">${a.icon} ${esc(a.title)}</span>`).join("")}</div></div>` : `<p class="muted small" style="margin:0">Noch nichts freigeschaltet. Lege dein erstes Abo an.</p>`}
      ${nexts.length ? `<div><div class="eyebrow" style="margin-bottom:10px">Nächste Ziele</div><ul class="ach-next">${nexts.map(a => `<li><span class="ach-ic">${a.icon}</span><div><b>${esc(a.title)}</b><div class="muted small">${esc(a.desc)}</div></div></li>`).join("")}</ul></div>` : ""}
      <button class="btn small" data-open-ach>Alle ansehen <span class="ic">${ICON.arrow}</span></button>
    </div>`;
}
$("#achTile").addEventListener("click", e => { if (e.target.closest("[data-open-ach]")) $("#btnAch").click(); });

/* ================= Angebote & Preissuche (lib/deals.js, Server: /api/deals) ================= */
let deals = { key: "", at: 0, resp: null, loading: false, error: "" }, dealQuery = "", dealMore = false;
const DEALS_TTL = 30 * 60000;
const ago = ms => {
  const h = Math.round((Date.now() - ms) / 3600000);
  return h < 1 ? "gerade eben" : h < 24 ? `vor ${h} Std.` : h < 48 ? "gestern" : `vor ${Math.round(h / 24)} Tagen`;
};
// Deals laden, wenn eingeschaltet und (neue Abo-Gruppen oder Stand älter als 30 Minuten)
async function maybeLoadDeals(force = false) {
  if (Vault.mode !== "server" || !settings.deals || deals.loading) return;
  const groups = groupsForSubs(view()), key = groups.map(g => g.slug).join(",");
  if (!force && key === deals.key && Date.now() - deals.at < DEALS_TTL) return;
  deals.loading = true; deals.error = ""; renderDeals();
  try {
    const resp = await dealsApi("GET", "/api/deals?groups=" + encodeURIComponent(key));
    deals = { key, at: Date.now(), resp, groups, loading: false, error: "" };
  } catch (e) { deals.loading = false; deals.error = e.message || "Angebote konnten nicht geladen werden."; deals.at = Date.now(); }
  renderDeals();
}
const dealRow = d => `<a class="deal" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">
    <span class="deal-t">${esc(d.title)}</span>
    <span class="deal-m">${[d.merchant, d.for ? "passt zu " + d.for : d.category, d.date ? ago(d.date) : ""].filter(Boolean).map(esc).join(" · ")}</span>
    ${d.price ? `<b class="deal-p">${esc(d.price)}</b>` : ""}</a>`;
function renderDeals() {
  const el = $("#dealTile"); if (!el) return;
  // Wird neu gezeichnet, während jemand im Suchfeld tippt: Text und Cursor behalten
  const typing = document.activeElement?.id === "dealQ" ? { v: $("#dealQ").value, pos: $("#dealQ").selectionStart } : null;
  const srv = Vault.mode === "server";
  let body;
  if (!srv) body = `<p class="muted small">Passende Deals zu deinen Abos gibt es mit einem Server-Konto. Die Preissuche öffnet Idealo, Geizhals oder MyDealz direkt.</p>`;
  else if (!settings.deals) body = `<div class="deal-optin"><p class="muted small">Aktuelle Deals von MyDealz zu deinen Abos anzeigen, z. B. günstigere Streaming- oder Handytarife. Dein Server lädt dafür passende Kategorien bei MyDealz; welche Abos du hast, erfährt MyDealz nicht.</p>
      <button class="btn small primary" type="button" data-deals="on">Deals zu meinen Abos anzeigen</button></div>`;
  else if (deals.loading && !deals.resp) body = `<p class="muted small">Lade Angebote …</p>`;
  else if (deals.error && !deals.resp) body = `<p class="muted small">${esc(deals.error)} <button class="linkbtn" type="button" data-deals="reload">Erneut versuchen</button></p>`;
  else {
    const mine = pickDeals(deals.resp, deals.groups || []), shown = mine.slice(0, dealMore ? 15 : 5);
    const top = (deals.resp?.trending || []).slice(0, 5);
    body = (mine.length
      ? `<div class="eyebrow deal-h">Passend zu deinen Abos</div><div class="deal-list">${shown.map(dealRow).join("")}</div>`
        + (mine.length > 5 ? `<button class="btn small" type="button" data-deals="more">${dealMore ? "Weniger anzeigen" : `Alle ${Math.min(15, mine.length)} anzeigen`}</button>` : "")
      : `<p class="muted small">Gerade keine Deals zu deinen Abos.</p>`)
      + (top.length ? `<div class="eyebrow deal-h">Gerade beliebt bei MyDealz</div><div class="deal-list">${top.map(dealRow).join("")}</div>` : "")
      + `<p class="muted small deal-foot">Quelle: MyDealz · Stand ${new Date(deals.at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}
        · <button class="linkbtn" type="button" data-deals="reload">aktualisieren</button> · <button class="linkbtn" type="button" data-deals="off">ausschalten</button></p>`;
  }
  // Preissuche: Treffer aus den geladenen Deals + Direktlinks zu den Vergleichsportalen
  const pool = deals.resp ? [...pickDeals(deals.resp, deals.groups || []), ...(deals.resp.trending || [])] : [];
  const hits = dealQuery ? searchDeals(pool, dealQuery).slice(0, 5) : [];
  const search = `<form class="deal-search" role="search" data-deal-search>
      <input type="search" id="dealQ" placeholder="Produkt suchen, z. B. AirPods Pro" maxlength="100" value="${esc(dealQuery)}" aria-label="Produkt suchen">
      <button class="btn small" type="submit">Preise vergleichen</button></form>
    ${dealQuery ? `<div class="deal-links">${searchLinks(dealQuery).map(l => `<a class="btn small" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`).join("")}</div>
      ${hits.length ? `<div class="deal-list">${hits.map(dealRow).join("")}</div>` : srv && settings.deals ? `<p class="muted small">Unter den geladenen Deals kein Treffer – die Links oben suchen im ganzen Angebot.</p>` : ""}` : ""}`;
  el.innerHTML = `<div class="tile-head"><span class="ic-c">${ICON.tag}</span><h2>Angebote &amp; Preissuche</h2><span class="sub">MyDealz · Idealo · Geizhals</span></div>
    <div class="deal-grid"><div class="deal-main">${body}</div><div class="deal-side">${search}</div></div>`;
  if (typing) { const q = $("#dealQ"); q.value = typing.v; q.focus(); q.setSelectionRange(typing.pos, typing.pos); }
  if (editing) applyLayout();
}
$("#dealTile").addEventListener("click", e => {
  const b = e.target.closest("[data-deals]"); if (!b) return;
  const a = b.dataset.deals;
  if (a === "on" || a === "off") { settings.deals = a === "on"; saveSettings(); if (a === "off") deals = { key: "", at: 0, resp: null, loading: false, error: "" }; renderDeals(); maybeLoadDeals(true); }
  else if (a === "reload") maybeLoadDeals(true);
  else if (a === "more") { dealMore = !dealMore; renderDeals(); }
});
$("#dealTile").addEventListener("submit", e => {
  if (!e.target.closest("[data-deal-search]")) return;
  e.preventDefault();
  dealQuery = $("#dealQ").value.trim().slice(0, 100);
  renderDeals();
  $("#dealQ")?.focus();
});

/* ================= Dashboard nach Wunsch (lib/layout.js) ================= */
let editing = false;
const layout = () => normalizeLayout(settings.layout);
function setLayout(l) {
  if (isDefault(l)) delete settings.layout; else settings.layout = l;
  saveSettings(); applyLayout();
}
// Reihenfolge, Breite und Sichtbarkeit auf die Kacheln anwenden; im Bearbeiten-Modus Bedienleisten einblenden
function applyLayout() {
  const l = layout(), bento = $(".bento");
  for (const id of l.order) {
    const el = document.getElementById(id); if (!el) continue;
    bento.appendChild(el);
    const span = sizeOf(l, id), def = TILES.find(t => t.id === id).size;
    if (span !== def) el.style.setProperty("--span", span); else el.style.removeProperty("--span");
    const off = l.hidden.includes(id);
    el.classList.toggle("tile-off", off && !editing);
    el.classList.toggle("tile-dim", off && editing);
    el.querySelector(":scope > .tile-edit")?.remove();
    if (editing) el.insertAdjacentHTML("afterbegin", tileEditHtml(TILES.find(t => t.id === id), l, off));
  }
  $("#tOpen").after($("#reminders"));
}
const GRIP = svg('<circle cx="9" cy="6" r="1.3"/><circle cx="15" cy="6" r="1.3"/><circle cx="9" cy="12" r="1.3"/><circle cx="15" cy="12" r="1.3"/><circle cx="9" cy="18" r="1.3"/><circle cx="15" cy="18" r="1.3"/>');
const EYE = svg('<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>');
const EYE_OFF = svg('<path d="M3 3l18 18"/><path d="M10.6 5.6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.2 4M6.4 6.9C3.9 8.6 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.2-1"/>');
function tileEditHtml(t, l, off) {
  const i = l.order.indexOf(t.id);
  return `<div class="tile-edit" data-tile="${t.id}">
    <button type="button" class="te-handle" aria-label="${esc(t.label)} verschieben (ziehen)" title="Ziehen zum Verschieben">${GRIP}</button>
    <span class="te-name">${esc(t.label)}${off ? ` <span class="muted">· ausgeblendet</span>` : ""}</span>
    <button type="button" class="te-btn" data-te="up" aria-label="${esc(t.label)} nach vorne"${i === 0 ? " disabled" : ""}>↑</button>
    <button type="button" class="te-btn" data-te="down" aria-label="${esc(t.label)} nach hinten"${i === l.order.length - 1 ? " disabled" : ""}>↓</button>
    <button type="button" class="te-btn te-size" data-te="size" title="Breite umschalten" aria-label="Breite von ${esc(t.label)}: ${SIZE_LABEL[sizeOf(l, t.id)]}">${SIZE_LABEL[sizeOf(l, t.id)]}</button>
    <button type="button" class="te-btn" data-te="eye" aria-pressed="${!off}" title="${off ? "Einblenden" : "Ausblenden"}" aria-label="${esc(t.label)} ${off ? "einblenden" : "ausblenden"}">${off ? EYE_OFF : EYE}</button>
  </div>`;
}
function setEditing(on) {
  editing = on;
  document.body.classList.toggle("editing", on);
  $("#editBar").hidden = !on; $("#btnLayout").hidden = on;
  if (on) { $("#dlgSet").close(); window.scrollTo({ top: $(".bento").offsetTop - 90, behavior: reducedMotion() ? "auto" : "smooth" }); }
  render();                                                      // render() ruft applyLayout() auf
}
$("#btnLayout").onclick = $("#btnLayout2").onclick = () => setEditing(true);
$("#layoutDone").onclick = () => setEditing(false);
$("#layoutReset").onclick = () => setLayout(defaultLayout());
document.addEventListener("keydown", e => { if (editing && e.key === "Escape" && !document.querySelector("dialog[open]")) setEditing(false); });
$(".bento").addEventListener("click", e => {
  const b = e.target.closest("[data-te]"); if (!b || !editing) return;
  const id = b.closest(".tile-edit").dataset.tile, l = layout(), act = b.dataset.te;
  setLayout(act === "up" ? move(l, id, -1) : act === "down" ? move(l, id, 1) : act === "size" ? cycleSize(l, id) : toggleHidden(l, id));
  document.querySelector(`.tile-edit[data-tile="${id}"] [data-te="${act}"]`)?.focus();
}, true);

// Ziehen am Griff (Maus und Touch): Kachel wandert live mit, gespeichert wird beim Loslassen
let drag = null;
$(".bento").addEventListener("pointerdown", e => {
  const h = e.target.closest(".te-handle"); if (!h || !editing) return;
  e.preventDefault();
  const tile = h.closest(".tile");
  drag = { tile, id: tile.id, scroll: 0 };
  tile.classList.add("dragging");
  h.setPointerCapture(e.pointerId);
});
$(".bento").addEventListener("pointermove", e => {
  if (!drag) return;
  drag.scroll = e.clientY < 90 ? -14 : e.clientY > innerHeight - 90 ? 14 : 0;   // am Rand mitscrollen
  if (drag.scroll) window.scrollBy(0, drag.scroll);
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(".bento > .tile");
  if (!over || over === drag.tile) return;
  const tiles = [...$(".bento").children], after = tiles.indexOf(over) > tiles.indexOf(drag.tile);
  over.insertAdjacentElement(after ? "afterend" : "beforebegin", drag.tile);
});
function endDrag() {
  if (!drag) return;
  drag.tile.classList.remove("dragging");
  const order = [...$(".bento").children].map(el => el.id).filter(id => TILES.some(t => t.id === id));
  drag = null;
  setLayout({ ...layout(), order });
}
$(".bento").addEventListener("pointerup", endDrag);
$(".bento").addEventListener("pointercancel", endDrag);

function initTheme() {
  document.querySelectorAll("[data-ic]").forEach(el => { el.innerHTML = ICON[el.dataset.ic] || ""; });
  // Scroll-Einblendung (Fade-in mit leichtem Versatz), gestaffelt
  const els = [...document.querySelectorAll(".reveal")];
  if (!("IntersectionObserver" in window) || reducedMotion()) { els.forEach(e => e.classList.add("in")); }
  else {
    const io = new IntersectionObserver(list => list.forEach(en => { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } }),
      { threshold: 0.06, rootMargin: "0px 0px -4% 0px" });
    els.forEach((e, i) => { e.style.setProperty("--d", (i % 4) * 80 + "ms"); io.observe(e); });
  }
  // Glow folgt dem Mauszeiger
  $(".bento").addEventListener("pointermove", e => {
    const t = e.target.closest(".tile"); if (!t) return;
    const r = t.getBoundingClientRect();
    t.style.setProperty("--mx", (e.clientX - r.left) + "px"); t.style.setProperty("--my", (e.clientY - r.top) + "px");
  });
}

/* ================= Start ================= */
function loadState() {
  subs = clean(lsGet(KEY, []));
  const rawLists = lsGet(LISTS_KEY, null);
  lists = rawLists ? normalizeLists(rawLists) : seedFromSubs(subs);
  if (!rawLists && lists.items.length) saveLists();
  bookings = mergeBookings(lsGet(KEYS.BOOKINGS, []));
  const inc = lsGet(INCOME_KEY, null);
  income = inc?.removed ? null : sanitizeIncome(inc);
  meta = Object.assign({ updatedAt: 0 }, lsGet(META_KEY, {}));
  settings = Object.assign({ base: "EUR", remindDays: 3, noticeRemind: 7, notif: false, autoLock: 15 }, lsGet(SET_KEY, {}));
  ratesInfo = lsGet(RATES_KEY, null);          // { date, rates, fetchedAt }
  rates = ratesInfo?.rates || FALLBACK_RATES;
  ach = Object.assign(structuredClone(ACH_DEFAULT), lsGet(ACH_KEY, {}));
  loadCfg();
  selProv = cfg.provider || "";
}
let started = false;
export function startApp() {
  if (started) return;
  started = true;
  loadState();
  initTheme();
  render();
  renderSync();
  maybeRefreshRates();
  setInterval(checkReminders, 30 * 60 * 1000);
  if (Vault.mode === "server") {
    // Abgleich macht der ServerStore; hier nur neue Stände übernehmen und den Status anzeigen
    document.addEventListener("abo:remote", () => { loadState(); render(); initPush(); });
    initPush();
    document.addEventListener("abo:serverstatus", renderServerSync);
    return;
  }
  initSync();
  window.addEventListener("focus", () => { if (backend && syncState !== "needs-permission") syncNow(); });
  setInterval(() => { if (backend && (syncState === "ok" || syncState === "error") && !document.hidden) syncNow(); }, 60000);
}
