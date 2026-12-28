import { CYCLES, CURRENCIES, USAGE, PALETTE } from "./constants.js";
import { parseISO, toISO, today, daysBetween, addCycle, nextInfo } from "./dates.js";

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// IDs landen in HTML-Attributen: nur harmlose Zeichen zulassen (Schutz vor präparierten Sicherungen/Sync-Dateien)
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export function normalizeSub(s) {
  if (!s || !s.name || !ISO_DATE.test(String(s.nextDate || "")) || !CYCLES[s.cycle]) return null;
  const inst = s.kind === "installment" && Number(s.totalPayments) >= 1;
  const total = inst ? Math.floor(Number(s.totalPayments)) : 0;
  return {
    id: SAFE_ID.test(String(s.id || "")) ? String(s.id) : uid(), name: String(s.name), price: Math.max(0, Number(s.price) || 0), cycle: s.cycle,
    currency: CURRENCIES.includes(s.currency) ? s.currency : "EUR",
    nextDate: String(s.nextDate), category: String(s.category || ""),
    status: ["active", "paused", "cancelled"].includes(s.status) ? s.status : "active",
    noticeDays: inst ? 0 : Math.max(0, Number(s.noticeDays) || 0), payment: String(s.payment || "").trim().slice(0, 60), notes: String(s.notes || ""),
    account: String(s.account || "").trim().slice(0, 60), provider: String(s.provider || "").trim().slice(0, 60),
    kind: inst ? "installment" : "subscription", totalPayments: total,
    // Bereits gezahlt: entweder als Anzahl Raten (paidCount) oder als exakter Betrag (paidAmount, dann ist paidCount nur abgeleitet)
    paidAmount: inst && s.paidAmount !== null && s.paidAmount !== undefined && s.paidAmount !== "" && Number.isFinite(Number(s.paidAmount))
      ? Math.min(total * Math.max(0, Number(s.price) || 0), Math.max(0, Math.round(Number(s.paidAmount) * 100) / 100)) : null,
    paidCount: inst ? Math.min(total, Math.max(0, Math.floor(Number(s.paidCount) || 0))) : 0,
    // Kaufpreis und Zinssatz p. a.: wenn gesetzt, ergibt sich der Betrag pro Rate (price) daraus
    principal: inst ? Math.max(0, Math.round((Number(s.principal) || 0) * 100) / 100) : 0,
    interestRate: inst ? Math.min(100, Math.max(0, Number(s.interestRate) || 0)) : 0,
    usage: USAGE[s.usage] ? s.usage : "", yearlyAlt: inst ? 0 : Math.max(0, Number(s.yearlyAlt) || 0),
    // „Bereits bezahlt“: Termine bis einschließlich dieses Datums gelten als erledigt (vorzeitig bezahlt)
    paidThrough: ISO_DATE.test(String(s.paidThrough || "")) ? String(s.paidThrough) : "",
    paidInstallments: inst && Array.isArray(s.paidInstallments)
      ? [...new Set(s.paidInstallments.filter(date => typeof date === "string" && ISO_DATE.test(date)))].sort() : [],
    updatedAt: Math.max(0, Number(s.updatedAt) || 0)                     // letzte Änderung (Abgleich zwischen Geräten)
  };
}
export function clean(list) { return (Array.isArray(list) ? list : []).map(normalizeSub).filter(Boolean); }

// Treffende Kalendertage bleiben auch nach einer Bearbeitung am Termin verankert.
function markedPeriods(s, anchor, start, end) {
  const marked = new Set();
  for (const date of s.paidInstallments || []) {
    const day = parseISO(date);
    const months = (day.getFullYear() - anchor.getFullYear()) * 12 + day.getMonth() - anchor.getMonth();
    const period = s.cycle === "weekly" ? daysBetween(anchor, day) / 7 : months / CYCLES[s.cycle].months;
    if (Number.isInteger(period) && period >= start && period < end && toISO(addCycle(anchor, s.cycle, period)) === date)
      marked.add(period);
  }
  return marked;
}

export function* openInstallments(s) {
  const { anchor, first, end, marked, offset, finalAmount } = s.schedule;
  for (let period = first; period < end; period++) {
    if (!marked.has(period)) yield {
      date: addCycle(anchor, s.cycle, period),
      number: offset + period + 1,
      amount: period === end - 1 ? finalAmount : s.price
    };
  }
}

// Abgeleitete Sicht auf alle Einträge: nächster Termin, Ratenstand, Beträge in der Hauptwährung.
// convert(betrag, währung) rechnet in die Hauptwährung um; t = heutiges Datum (für Tests einstellbar).
export function computeView(subs, convert, t = today()) {
  return subs.map(s => {
    const { date: nextDue, k: elapsed } = nextInfo(s, t);
    const inst = s.kind === "installment";
    // Vorzeitig als bezahlt markierte Termine (paidThrough) überspringen. Der gespeicherte Anker (nextDate)
    // bleibt unverändert, damit Monatsenden nicht verrutschen; k = Index des nächsten offenen Termins.
    let k = elapsed, next = nextDue;
    if (s.paidThrough) {
      const pt = parseISO(s.paidThrough), anchor = parseISO(s.nextDate);
      while (next <= pt && k < 5000) next = addCycle(anchor, s.cycle, ++k);
    }
    // Ratenzahlung: verstrichene Termine zählen automatisch als bezahlt.
    // Mit exaktem Betrag (paidAmount) wird in Geld gerechnet, sonst in ganzen Raten (bisheriges Verhalten).
    const byAmount = inst && s.paidAmount != null;
    const totalAmt = inst ? s.totalPayments * s.price : 0;
    let remaining = 0, remainingAmt = 0, endDate = null, schedule = null, due = s.price;
    if (inst) {
      const anchor = parseISO(s.nextDate);
      const outstanding = byAmount ? totalAmt - s.paidAmount : (s.totalPayments - s.paidCount) * s.price;
      const end = byAmount ? (s.price > 0 ? Math.max(0, Math.ceil(outstanding / s.price - 1e-9)) : 0) : s.totalPayments - s.paidCount;
      const offset = s.totalPayments - end;
      const finalAmount = end > 0 ? outstanding - (end - 1) * s.price : 0;
      const marked = markedPeriods(s, anchor, k, end);
      let first = k, last = end - 1;
      while (marked.has(first)) first++;
      while (marked.has(last)) last--;
      schedule = { anchor, start: k, first, end, marked, offset, finalAmount };
      remaining = Math.max(0, end - k - marked.size);
      remainingAmt = Math.max(0, Math.round((remaining * s.price - (remaining && last === end - 1 ? s.price - finalAmount : 0)) * 100) / 100);
      next = addCycle(anchor, s.cycle, first);
      endDate = remaining ? addCycle(anchor, s.cycle, last) : null;
      due = remaining ? Math.round((first === end - 1 ? finalAmount : s.price) * 100) / 100 : 0;
    }
    const paidAmt = Math.round((totalAmt - remainingAmt) * 100) / 100;
    const done = inst && remaining <= 0;
    const priceBase = convert(s.price, s.currency);
    // Kredit-Kennzahlen (nur wenn Kaufpreis angegeben): Gesamtkosten = Rate × Anzahl, Zinsen = Gesamtkosten − Kaufpreis
    const loan = inst && s.principal > 0 ? { total: totalAmt, interest: Math.max(0, Math.round((totalAmt - s.principal) * 100) / 100) } : null;
    return { ...s, next, inDays: daysBetween(t, next), inst, remaining, byAmount, totalAmt, paidAmt, remainingAmt, loan,
      state: done ? "done" : s.status,
      paid: inst ? s.totalPayments - remaining : 0,
      due, endDate, schedule,
      nextRate: schedule && remaining ? schedule.offset + schedule.first + 1 : null,
      monthly: convert(s.price * CYCLES[s.cycle].perMonth, s.currency),
      priceBase, remainingBase: convert(remainingAmt, s.currency) };
  });
}
export const catName = s => s.category?.trim() || "Ohne Kategorie";
export const catColor = name => {
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
