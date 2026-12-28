import { describe, expect, it } from "vitest";
import { mergeBookings, monthlyBookings, monthlyCommitments, normalizeBooking } from "../src/lib/budget.js";
import { buildBackup, parseBackup } from "../src/lib/backup.js";
import { KEYS, mergeData } from "../src/lib/merge.js";
import { normalizeSub } from "../src/lib/model.js";

const sale = { id: "sale", name: "eBay-Verkauf", type: "income", cents: 10000, date: "2026-11-02", updatedAt: 1 };
const bill = { id: "bill", name: "Reparatur", type: "expense", cents: 3599, date: "2026-11-30", updatedAt: 2 };
const deleted = { id: "sale", removed: true, updatedAt: 3 };

describe("Abos und Raten im Monatsbudget", () => {
  const eur = amount => amount;
  const ps5 = normalizeSub({
    id: "ps5", name: "PS5", kind: "installment", cycle: "monthly", nextDate: "2025-11-30",
    price: 140, totalPayments: 5, paidCount: 2
  });

  it("zieht die letzte Rate im Januar ab und gibt im März 140 € frei", () => {
    const annual = normalizeSub({ id: "annual", name: "Jahresabo", cycle: "yearly", nextDate: "2026-07-01", price: 120 });
    const subs = [ps5, annual];
    expect(monthlyCommitments(subs, "2026-01", eur)).toBe(150);
    expect(monthlyCommitments(subs, "2026-02", eur)).toBe(10);
    expect(monthlyCommitments(subs, "2026-03", eur)).toBe(10);
  });

  it("belastet bei Vorauszahlung weiterhin den Fälligkeitsmonat und nur diesen", () => {
    const lastRate = normalizeSub({ ...ps5, nextDate: "2026-01-01", totalPayments: 3, price: 175 });
    for (const plan of [lastRate, { ...lastRate, paidInstallments: ["2026-01-01"] }, { ...lastRate, paidThrough: "2026-01-01" }]) {
      expect(monthlyCommitments([plan], "2025-12", eur)).toBe(0);
      expect(1000 - monthlyCommitments([plan], "2026-01", eur)).toBe(825);
      expect(1000 - monthlyCommitments([plan], "2026-02", eur)).toBe(1000);
    }
  });

  it("addiert mehrere fällige Wochenraten einschließlich einer Teilrate", () => {
    const weekly = normalizeSub({ ...ps5, cycle: "weekly", nextDate: "2026-02-22", price: 100, totalPayments: 6, paidAmount: 50 });
    expect(monthlyCommitments([weekly], "2026-02", eur)).toBe(100);
    expect(monthlyCommitments([weekly], "2026-03", eur)).toBe(450);
    expect(monthlyCommitments([weekly], "2026-04", eur)).toBe(0);
    expect(monthlyCommitments([{ ...weekly, status: "paused" }], "2026-03", eur)).toBe(0);
  });
});

describe("Einmalige Buchungen", () => {
  it("verrechnet Einnahmen und Ausgaben centgenau nur im jeweiligen Kalendermonat", () => {
    const entries = [sale, bill, { ...bill, id: "other-year", date: "2025-11-30" }, { ...sale, id: "next", date: "2026-12-01" }];
    expect(monthlyBookings(entries, "2026-11")).toEqual({ entries: [bill, sale], income: 100, expenses: 35.99, balance: 64.01 });
    expect(monthlyBookings(entries, "2026-12").balance).toBe(100);
    expect(monthlyBookings(entries, "2026-10").balance).toBe(0);
  });

  it("verwirft ungültige Beträge, Datumswerte und Bezeichnungen", () => {
    for (const invalid of [{ cents: 0 }, { cents: Infinity }, { cents: 1.5 }, { date: "2026-11-31" }, { name: "   " }]) {
      expect(normalizeBooking({ ...bill, ...invalid })).toBeNull();
    }
  });

  it("führt Buchungen aus getrennten Tresoren zusammen und respektiert Bearbeitungen und Löschungen", () => {
    const moved = { ...bill, date: "2026-12-01", updatedAt: 4 };
    const merged = mergeData({ [KEYS.BOOKINGS]: [sale, moved] }, { [KEYS.BOOKINGS]: [deleted, bill] })[KEYS.BOOKINGS];
    expect(merged).toEqual([deleted, moved]);
    expect(monthlyBookings(merged, "2026-11").balance).toBe(0);
    expect(monthlyBookings(merged, "2026-12").balance).toBe(-35.99);
    expect(mergeBookings([sale], [{ ...deleted, updatedAt: sale.updatedAt }])).toEqual([{ ...deleted, updatedAt: sale.updatedAt }]);
  });

  it("sichert aktive Buchungen und liest ältere Sicherungen", () => {
    const backup = buildBackup({ subs: [], bookings: [bill, deleted] });
    expect(parseBackup(JSON.parse(JSON.stringify(backup))).bookings).toEqual([bill]);
    expect(parseBackup({ subs: [] }).bookings).toEqual([]);
  });
});
