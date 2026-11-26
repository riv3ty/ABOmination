import { parseISO, toISO } from "./dates.js";
import { ISO_DATE, SAFE_ID } from "./model.js";

export function normalizeBooking(entry) {
  if (!entry || typeof entry.id !== "string" || !SAFE_ID.test(entry.id)) return null;
  const updatedAt = Number.isFinite(entry.updatedAt) && entry.updatedAt > 0 ? entry.updatedAt : 0;
  if (entry.removed === true) return { id: entry.id, updatedAt, removed: true };

  const { id, type, date, cents } = entry;
  const name = typeof entry.name === "string" ? entry.name.trim().slice(0, 120) : "";
  if (!name || !["expense", "income"].includes(type) || !Number.isSafeInteger(cents) || cents < 1 || cents > 1000000000) return null;
  if (typeof date !== "string" || !ISO_DATE.test(date) || toISO(parseISO(date)) !== date) return null;
  return { id, type, date, name, cents, updatedAt };
}

// Pro Buchung gewinnt die neueste Änderung. Löschmerker verhindern, dass alte Geräte Buchungen wiederherstellen.
export function mergeBookings(local, remote) {
  const entries = new Map();
  for (const list of [local, remote]) {
    for (const raw of Array.isArray(list) ? list : []) {
      const entry = normalizeBooking(raw);
      if (!entry) continue;
      const previous = entries.get(entry.id);
      if (!previous || entry.updatedAt > previous.updatedAt || (entry.updatedAt === previous.updatedAt && entry.removed)) {
        entries.set(entry.id, entry);
      }
    }
  }
  return [...entries.values()];
}

export function monthlyBookings(bookings, month) {
  const entries = bookings.filter(entry => !entry.removed && entry.date.slice(0, 7) === month)
    .sort((a, b) => b.date.localeCompare(a.date));
  let income = 0, expenses = 0;
  for (const entry of entries) {
    if (entry.type === "income") income += entry.cents;
    else expenses += entry.cents;
  }
  return { entries, income: income / 100, expenses: expenses / 100, balance: (income - expenses) / 100 };
}
