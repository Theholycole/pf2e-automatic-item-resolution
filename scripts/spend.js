// What an item's use costs its user (src/compiler/spend.js, plan.spend): a Mythic Point, or a Hero Point instead under the world setting
// (the user's answer of 2026-10-19). Checked before the card applies — none, and the card refuses — and spent once it has, with a line in
// the chat for it.

import { poolAfter } from "../src/live/focus-card.js";
import { MODULE_ID } from "./foundry.js";
import { serially } from "./serial.js";

export const HERO_FOR_MYTHIC = "heroPointsForMythic";

export function registerSpendSettings() {
    game.settings.register(MODULE_ID, HERO_FOR_MYTHIC, {
        name: "Hero Points instead of Mythic Points",
        hint: "Items (and item casts of mythic spells) that cost a Mythic Point spend one of their user's Hero Points instead.",
        scope: "world",
        config: true,
        type: Boolean,
        default: false
    });
}

// The resource the costs are paid in: { key (PF2e's system.resources key), word }.
export function costResource() {
    let hero = false;
    try {
        hero = game.settings.get(MODULE_ID, HERO_FOR_MYTHIC) === true;
    } catch {
        hero = false;
    }
    return hero ? { key: "heroPoints", word: "Hero Point" } : { key: "mythicPoints", word: "Mythic Point" };
}

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const amountOf = (spend) => Number(spend?.mythicPoints) || 0;
const pointsOf = (actor, key) => Number(actor?.system?.resources?.[key]?.value) || 0;

// A spell slot it costs (src/compiler/slot-cost.js): { min } the lowest its user has left at that rank or above, { rank } that rank's —
// a prepared entry's first prepared spell not yet expended, or a spontaneous (or flexible) entry's slot left. → { entry, rank, at } or null.
export function slotOf(actor, spellSlot) {
    if (!actor || !spellSlot) return null;
    const entries = (actor.itemTypes?.spellcastingEntry ?? []).filter((entry) => slotMode(entry) !== null);
    const ranks = Number.isInteger(spellSlot.rank) ? [spellSlot.rank] : Array.from({ length: 11 - (Number(spellSlot.min) || 1) }, (unused, index) => (Number(spellSlot.min) || 1) + index);
    for (const rank of ranks) {
        for (const entry of entries) {
            const slot = entry.system?.slots?.[`slot${rank}`];
            if (!slot || !(Number(slot.max) > 0)) continue;
            const prepared = slotMode(entry) === "prepared";
            if (prepared) {
                const at = (slot.prepared ?? []).findIndex((entryOf) => entryOf?.id && !entryOf.expended);
                if (at >= 0) return { entry, rank, at };
            } else if (Number(slot.value) > 0) return { entry, rank, at: null };
        }
    }
    return null;
}
const slotWords = (spellSlot) => (Number.isInteger(spellSlot.rank) ? `a rank ${spellSlot.rank} spell slot` : `a spell slot of rank ${spellSlot.min} or higher`);

// Before the card applies: the user can pay, or an Error saying they can't.
export function checkSpend(actor, spend, itemName) {
    if (spend?.spellSlot) {
        if (!actor) throw new Error(`${itemName}: its user isn't there to spend a spell slot.`);
        if (!slotOf(actor, spend.spellSlot)) throw new Error(`${itemName}: ${actor.name} has no ${slotWords(spend.spellSlot).replace(/^a /, "")} left.`);
    }
    const amount = amountOf(spend);
    if (!amount) return;
    const { key, word } = costResource();
    if (!actor) throw new Error(`${itemName}: its user isn't there to spend a ${word}.`);
    if (pointsOf(actor, key) < amount) throw new Error(`${itemName}: ${actor.name} has no ${word} to spend.`);
}

// Once it has: the point spent, said in the chat.
// (Astra's 12-22 recheck: a slot through the same payer queue as every reservation — reserveSlot, read back —, and the points too.)
export async function paySpend(actor, spend, itemName) {
    if (spend?.spellSlot && actor) await reserveSlot(actor, spend, itemName);
    const amount = amountOf(spend);
    if (!amount || !actor) return null;
    return serially(payerKey(actor), async () => {
        const { key, word } = costResource();
        const left = Math.max(0, pointsOf(actor, key) - amount);
        await actor.update({ [`system.resources.${key}.value`]: left });
        return ChatMessage.create({ content: `<p><strong>${escape(itemName)}</strong>: ${escape(actor.name)} spends ${amount} ${word}${amount > 1 ? "s" : ""} (${left} left).</p>`, speaker: ChatMessage.getSpeaker({ actor }) });
    });
}

// (Astra's 12-22 recheck 4: a spell slot taken before a zone or creature is placed, read back, and given back as the points are when nothing
// comes of it.) (Its second recheck: every payer's writes one at a time, across items — two uses at once can't both read the same slots —;
// a write that throws read back all the same, a debit that landed given back as the route is abandoned; the prepared spell's own id kept, so
// a refund never readies a different spell put in its place.) → { entry, rank, at, spellId } or null when it costs no slot.
const payerKey = (actor) => `payer:${actor?.uuid ?? actor?.id ?? "none"}`;
const gmIds = () => (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
export function reserveSlot(actor, spend, itemName) {
    if (!spend?.spellSlot) return Promise.resolve(null);
    return serially(payerKey(actor), () => reserveSlotNow(actor, spend, itemName));
}
async function reserveSlotNow(actor, spend, itemName) {
    const found = actor ? slotOf(actor, spend.spellSlot) : null;
    if (!found) throw new Error(`${itemName}: ${actor?.name ?? "its user"} has no ${slotWords(spend.spellSlot).replace(/^a /, "")} left.`);
    const path = `system.slots.slot${found.rank}`;
    const read = () => found.entry.system.slots[`slot${found.rank}`];
    const slot = read();
    const before = found.at === null ? Number(slot.value) : null;
    const spellId = found.at === null ? null : slot.prepared[found.at]?.id ?? null;
    let threw = null;
    try {
        if (found.at === null) await found.entry.update({ [`${path}.value`]: Math.max(0, before - 1) });
        else {
            const prepared = structuredClone(slot.prepared);
            prepared[found.at] = { ...prepared[found.at], expended: true };
            await found.entry.update({ [`${path}.prepared`]: prepared });
        }
    } catch (error) { threw = error; }
    const landed = found.at === null ? Number(read().value) === before - 1 : Boolean(read().prepared?.[found.at]?.expended) && read().prepared?.[found.at]?.id === spellId;
    const held = { ...found, spellId };
    if (threw || !landed) {
        // (Abandoned: a debit that landed anyway given back.)
        if (landed) await refundSlotNow(actor, held, itemName);
        throw new Error(`${itemName}: ${actor.name}'s spell slot couldn't be spent, so it isn't applied.`);
    }
    await ChatMessage.create({ content: `<p><strong>${escape(itemName)}</strong>: ${escape(actor.name)} spends a rank ${found.rank} spell slot (${escape(found.entry.name)}).</p>`, speaker: ChatMessage.getSpeaker({ actor }) }).catch(() => null);
    return held;
}
// (Astra's third 12-22 recheck: a slot reservation as the card's and the GMs' records keep it — plain data —, and found again from it.)
// (Astra's fourth 12-22 recheck: a slot given back only to the entry it came from — its id when the receipt has one, a unique name only for
// a receipt without —, with that rank still there and paid the same way: a prepared spell's place, or a pool of slots (spontaneous or
// flexible). Anything else left as it is, the GMs told; the caller goes on to give back the points.)
function slotMode(entry) {
    const prepared = entry?.system?.prepared;
    if (prepared?.value === "spontaneous") return "pooled";
    if (prepared?.value === "prepared") return prepared.flexible ? "pooled" : "prepared";
    return null;
}
export const slotReceipt = (found) => (found ? { entryId: found.entry?.id ?? null, entryName: found.entry?.name ?? null, rank: found.rank, at: found.at, spellId: found.spellId ?? null, mode: found.at === null ? "pooled" : "prepared" } : null);
export function refundSlotReceipt(actor, receipt, itemName) {
    if (!receipt) return Promise.resolve(true);
    return serially(payerKey(actor), async () => {
        const entries = actor?.itemTypes?.spellcastingEntry ?? [];
        const byName = entries.filter((entry) => entry.name === receipt.entryName);
        const entry = receipt.entryId ? entries.find((each) => each.id === receipt.entryId) ?? null : byName.length === 1 ? byName[0] : null;
        return refundSlotNow(actor, { ...receipt, entry }, itemName);
    });
}
// → why a slot can't go back to this entry, or null.
function slotMismatch(found) {
    if (!found.entry) return "the spellcasting entry it came from can't be found";
    const slot = found.entry.system?.slots?.[`slot${found.rank}`];
    if (!(Number(slot?.max) > 0)) return `that entry has no rank ${found.rank} slots now`;
    const mode = found.mode ?? (found.at === null ? "pooled" : "prepared");
    if (slotMode(found.entry) !== mode) return "that entry is now prepared another way";
    return null;
}
export function refundSlot(actor, found, itemName) {
    if (!found) return Promise.resolve(true);
    return serially(payerKey(actor), () => refundSlotNow(actor, found, itemName));
}
async function refundSlotNow(actor, found, itemName) {
    const wrong = slotMismatch(found);
    if (wrong) {
        await ChatMessage.create({ whisper: gmIds(), content: `<p><strong>${escape(itemName)}</strong> (GM): it didn't apply, but its rank ${Number(found.rank)} spell slot wasn't given back — ${escape(wrong)}: restore it by hand.</p>`, speaker: ChatMessage.getSpeaker({ actor }) }).catch(() => null);
        return false;
    }
    const path = `system.slots.slot${found.rank}`;
    const read = () => found.entry.system.slots[`slot${found.rank}`];
    const slot = read();
    const who = escape(actor?.name ?? "its user");
    const tell = (line, quiet) => ChatMessage.create({ content: `<p><strong>${escape(itemName)}</strong>: ${line}.</p>`, speaker: ChatMessage.getSpeaker({ actor }), ...(quiet ? {} : { whisper: gmIds() }) }).catch(() => null);
    if (found.at !== null) {
        // (Another spell in that place now, or this one readied again meanwhile: left alone, the GM told.)
        const now = slot.prepared?.[found.at];
        if (!now || now.id !== found.spellId || !now.expended) {
            await tell(`it didn't apply, but the rank ${found.rank} spell ${who} expended for it isn't in its place as it was, so nothing was readied: the GM restores the right spell by hand`, false);
            return false;
        }
        const prepared = structuredClone(slot.prepared);
        prepared[found.at] = { ...prepared[found.at], expended: false };
        await Promise.resolve(found.entry.update({ [`${path}.prepared`]: prepared })).catch(() => null);
        const back = read().prepared?.[found.at]?.id === found.spellId && read().prepared?.[found.at]?.expended === false;
        await tell(back ? `the rank ${found.rank} spell ${who} expended is readied again — it didn't apply` : `it didn't apply, but ${who}'s rank ${found.rank} spell couldn't be readied again: the GM restores it by hand`, back);
        return back;
    }
    const now = Number(slot.value);
    if (!Number.isFinite(now) || now < 0 || now > Number(slot.max)) {
        await tell(`check ${who}'s rank ${found.rank} slots by hand. The recorded balance is outside the current range and was left unchanged`, false);
        return false;
    }
    const give = Math.min(now + 1, Number(slot.max));
    if (give === now) { await tell(`it didn't apply, but ${who}'s rank ${found.rank} slots are already full, so none is given back`, false); return true; }
    await Promise.resolve(found.entry.update({ [`${path}.value`]: give })).catch(() => null);
    const back = Number(read().value) === give;
    await tell(back ? `the rank ${found.rank} spell slot ${who} spent is given back — it didn't apply` : `it didn't apply, but ${who}'s rank ${found.rank} spell slot couldn't be given back: the GM restores it by hand`, back);
    return back;
}

// (2026-12-20, Astra's full Item review 7: a point cost taken before the card applies and read back — refused if it didn't land —, given back
// if the card then does nothing.) → { amount, key, word } or null when it costs no points.
export function reserveSpend(actor, spend, itemName) {
    return serially(payerKey(actor), () => reserveSpendNow(actor, spend, itemName));
}
async function reserveSpendNow(actor, spend, itemName) {
    const amount = amountOf(spend);
    if (!amount || !actor) return null;
    const { key, word } = costResource();
    const had = pointsOf(actor, key);
    if (had < amount) throw new Error(`${itemName}: ${actor.name} has no ${word} to spend.`);
    // (A write that throws read back all the same: one that landed given back, as the use is abandoned.)
    const threw = await Promise.resolve(actor.update({ [`system.resources.${key}.value`]: had - amount })).then(() => null, (error) => error);
    const landed = pointsOf(actor, key) === had - amount;
    if (threw || !landed) {
        if (landed) await refundSpendNow(actor, { amount, key, word }, itemName);
        throw new Error(`${itemName}: ${actor.name}'s ${word} couldn't be spent, so it isn't applied.`);
    }
    await ChatMessage.create({ content: `<p><strong>${escape(itemName)}</strong>: ${escape(actor.name)} spends ${amount} ${word}${amount > 1 ? "s" : ""} (${had - amount} left).</p>`, speaker: ChatMessage.getSpeaker({ actor }) }).catch(() => null);
    return { amount, key, word };
}
// (Batch 14: no more than the resource's maximum; a payer gone, a write refused or no room — the GMs told what's owed. → true when it's
// settled — all given back, or as much as the maximum holds —; false when some is still owed (no payer, a refused write).)
export function refundSpend(actor, points, itemName, payerName = null) {
    if (!points) return Promise.resolve(true);
    return serially(payerKey(actor), () => refundSpendNow(actor, points, itemName, payerName));
}
async function refundSpendNow(actor, points, itemName, payerName = null) {
    if (!points) return true;
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    const plural = (n) => `${n} ${points.word}${n > 1 ? "s" : ""}`;
    if (!actor) {
        await ChatMessage.create({ whisper: gms, content: `<p><strong>${escape(itemName)}</strong> (GM): it didn't apply, but its payer${payerName ? ` (${escape(payerName)})` : ""} isn't there to get back ${plural(points.amount)}: add it by hand.</p>` }).catch(() => null);
        return false;
    }
    const now = pointsOf(actor, points.key);
    const max = Number(actor.system?.resources?.[points.key]?.max);
    const give = Math.max(0, Number.isFinite(max) ? Math.min(points.amount, max - now) : points.amount);
    if (give > 0) await Promise.resolve(actor.update({ [`system.resources.${points.key}.value`]: now + give })).catch(() => null);
    const back = give > 0 && pointsOf(actor, points.key) === now + give;
    const all = back && give === points.amount;
    const line = all ? `the ${points.word} ${escape(actor.name)} spent is given back — it didn't apply`
        : back ? `it didn't apply; ${escape(actor.name)} gets back ${plural(give)} (at the maximum, the rest can't be held)`
        : give === 0 ? `it didn't apply, but ${escape(actor.name)} is already at the maximum ${points.word}s, so none is given back`
        : `it didn't apply, but ${escape(actor.name)}'s ${points.word} couldn't be given back: the GM adds it by hand`;
    await ChatMessage.create({ content: `<p><strong>${escape(itemName)}</strong>: ${line}.</p>`, speaker: ChatMessage.getSpeaker({ actor }), ...(all ? {} : { whisper: gms }) }).catch(() => null);
    return all || (back && give < points.amount) || give === 0;
}

// A Mythic Point it gives back once its card applies (src/compiler/reduce.js readRegain, plan.item.regain: Preordained Spear's), up to its user's
// maximum — a Hero Point under the world setting, as its costs are paid. Said in the chat.
export async function payRegain(actor, regain, itemName) {
    const amount = Number(regain?.mythicPoints) || 0;
    if (!amount || !actor) return null;
    const { key, word } = costResource();
    const after = poolAfter(actor.system?.resources?.[key], amount);
    const said = after.reason === "no-pool" ? `${actor.name} can't have ${word}s: none regained.` : after.reason === "full" ? `${actor.name}'s ${word}s are full (${after.value} of ${after.max}): none regained.` : `${actor.name} regains ${after.gained} ${word}${after.gained === 1 ? "" : "s"} (${after.value} of ${after.max}).`;
    if (!after.reason) await actor.update({ [`system.resources.${key}.value`]: after.value });
    return ChatMessage.create({ content: `<p><strong>${escape(itemName)}</strong>: ${escape(said)}</p>`, speaker: ChatMessage.getSpeaker({ actor }) });
}
