"use client";

import type { Trip } from "../trip";
import { claimMySplits } from "./claim";
import { uid } from "../draft";
import type { Person } from "../types";
import { getDeviceKey, load, remove, save } from "./storage";

/** Trips on this phone, newest first (kept in backups): made here (`mine`) or opened from a friend's link. */
const TRIPS = "bs:trips";
export type MyTrip = { id: string; title: string; mine?: boolean };

export const getTrips = () => load<MyTrip[]>(TRIPS, []);
export const rememberTrip = (t: MyTrip) => {
  const all = getTrips();
  save(TRIPS, all.some((x) => x.id === t.id) ? all.map((x) => (x.id === t.id ? { ...x, ...t } : x)) : [t, ...all]);
};

async function send(url: string, method: string, body: object): Promise<{ id: string }> {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, owner: getDeviceKey() }),
  }).catch(() => {
    throw new Error("You're offline. Try again when you're connected.");
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.message ?? "Couldn't save the trip.");
  return data;
}

export async function createTrip(title: string, bills: string[]): Promise<string> {
  // The server only takes bills it knows this phone made.
  await claimMySplits(true);
  const { id } = await send("/api/trips", "POST", { title, bills });
  rememberTrip({ id, title, mine: true });
  return id;
}

export async function saveTrip(id: string, patch: Partial<Trip> & { add?: string[] }): Promise<void> {
  if (patch.add) await claimMySplits(true);
  await send(`/api/trips/${id}`, "PUT", patch);
}

const START = "bs:tripStart";

/** Leaves the trip's people for the new bill it opens, with `me` (an id in the trip) as this phone's owner, first. */
export function startTripBill(people: Person[], me: string): void {
  const own = people.find((p) => p.id === me);
  // The trip's organiser is "me" in the trip: on a friend's phone they need another id.
  const others = people.filter((p) => p.id !== me).map((p) => (p.id === "me" ? { ...p, id: uid() } : p));
  save(START, own ? [{ ...own, id: "me" }, ...others] : null);
}

/** Those people, once. */
export function takeTripPeople(): Person[] | null {
  const people = load<Person[] | null>(START, null);
  remove(START);
  return people;
}
