import { describe, expect, it } from "vitest";
import { mergeBookings, monthlyBookings, normalizeBooking } from "../src/lib/budget.js";
import { buildBackup, parseBackup } from "../src/lib/backup.js";
import { KEYS, mergeData } from "../src/lib/merge.js";

const sale = { id: "sale", name: "eBay-Verkauf", type: "income", cents: 10000, date: "2026-11-02", updatedAt: 1 };
const bill = { id: "bill", name: "Reparatur", type: "expense", cents: 3599, date: "2026-11-30", updatedAt: 2 };
const deleted = { id: "sale", removed: true, updatedAt: 3 };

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
