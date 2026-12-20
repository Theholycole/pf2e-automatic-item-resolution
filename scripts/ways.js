// Live play for a consumable used in one of several ways (src/compiler/ways.js, src/live/ways-card.js): the card after its Use;
// "Use it" posts the picked way's own card through postCardFor (scripts/live.js), named for that way, its text that way's block.

import { createWaysCard, waysCardHTML, waysSpent } from "../src/live/ways-card.js";
import { FLAG, MODULE_ID, encounterOf, entryOf, stateOf } from "./foundry.js";
import { serially } from "./serial.js";
import { frequencyText, overLimit, perWord, usesNow, withUse, withoutUse } from "../src/live/activations-card.js";

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
// (scripts/activations.js's flag of each activation's uses: not imported, as that module reaches this one.)
const USES = "activationUses";

async function refundWay(itemUuid, plan) {
    const holder = await fromUuid(itemUuid).catch(() => null);
    const index = plan?.item?.activation?.index;
    const frequency = plan?.trigger?.frequency ?? plan?.item?.activation?.frequency ?? null;
    if (!holder?.actor || index === undefined || index === null || !frequency?.max) return;
    const at = { worldTime: Number(game.time?.worldTime) || 0, combatId: encounterOf(holder.actor)?.combat?.id ?? null };
    await holder.setFlag(MODULE_ID, USES, withoutUse(holder.getFlag(MODULE_ID, USES) ?? {}, index, frequency, at));
}

async function countWay(itemUuid, key, frequency, name) {
    const holder = await fromUuid(itemUuid).catch(() => null);
    if (!holder?.actor) return;
    const record = holder.getFlag(MODULE_ID, USES) ?? {};
    const at = { worldTime: Number(game.time?.worldTime) || 0, combatId: encounterOf(holder.actor)?.combat?.id ?? null };
    if (overLimit(record, key, frequency, at)) await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: holder.actor }), whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id), content: `<p><strong>${escape(name)}</strong>: used again, though it's ${frequencyText(frequency)} (used ${usesNow(record, key, frequency, at)} this ${perWord(frequency)}). The GM's call.</p>` });
    await holder.setFlag(MODULE_ID, USES, withUse(record, key, frequency, at));
}

export async function postWaysCard({ message, plan, used, actor, token }) {
    const state = createWaysCard({ plan, item: { name: used.data.name, uuid: used.data.uuid ?? null, data: used.data }, user: entryOf(token, actor) });
    return ChatMessage.create({ content: waysCardHTML(state, { canApply: true }), speaker: message?.speaker ?? ChatMessage.getSpeaker({ actor }), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

// choices: { choice } (the way). postCardFor: scripts/live.js's, passed in.
// (One at a time per card, read fresh: two choices pressed at once use it once — Astra, 2026-12-20.)
export function applyWaysCard(message, options = {}, postCardFor) {
    return serially(message?.id ? `ways:${message.id}` : message, () => applyWaysCardNow(message, options, postCardFor));
}
async function applyWaysCardNow(message, { choice = null, zoneSpot = null } = {}, postCardFor) {
    const state = stateOf(message);
    if (!state || state.kind !== "ways" || state.status !== "open") return null;
    const index = Number.isInteger(choice) && state.plan.ways[choice] ? choice : state.choice ?? 0;
    const way = state.plan.ways[index];
    const actor = await fromUuid(state.user.actorUuid).catch(() => null);
    if (!actor) throw new Error(`${state.user.name} isn't there any more.`);
    // (2026-12-20, Astra's batch-5 review: with the GM's canvas on another scene the token has no object; a zone needs only its document.)
    const tokenDocument = state.user.tokenUuid ? await fromUuid(state.user.tokenUuid).catch(() => null) : null;
    const token = state.user.tokenUuid ? tokenDocument?.object ?? (way.plan.builtin === "zone" ? tokenDocument : null) : actor.getActiveTokens?.(true)?.[0] ?? null;
    const data = state.item.data ?? { name: state.item.name, system: {} };
    const used = { data: { ...data, uuid: data.uuid ?? state.item.uuid ?? null, name: `${state.item.name} (${way.name})`, system: { ...(data.system ?? {}), description: { value: way.html } } }, actor };
    // (A way used so often, Hunter's Dawn's Locate once a day: its own uses on the item, as an activation's are — the GM warned past them.)
    // (Ways that share their uses by a key, Spear of the Destroyer's Flame's two ties of its soul: frequencyKey.)
    if (way.frequency?.max && state.item.uuid) await countWay(state.item.uuid, `${way.plan?.item?.activation?.index ?? 0}:${way.frequencyKey ?? index}`, way.frequency, `${state.item.name} (${way.name})`);
    // (Where its user placed its area, on their client: scripts/live.js wireCard.)
    const result = await postCardFor({ message: null, plan: zoneSpot && way.plan.builtin === "zone" ? { ...way.plan, zoneSpot } : way.plan, used, actor, token });
    // (An area its user called off placing, the ability module's zone with no Region made: the card stays as it was, to pick again.)
    // (2026-12-20: told why — the scene to view, or nothing left to throw (the card closed) — and instructions by hand told apart from an area made.)
    const manual = way.plan.builtin === "zone" && result?.manual;
    if (way.plan.builtin === "zone" && !manual && Array.isArray(result?.regions) && !result.regions.length) {
        const why = result.offScene ? `not placed: view ${result.offScene} to place it` : result.refused ? `not placed: ${result.refused}` : "not placed";
        const kept = { ...state, choice: index, results: [...state.results, `${way.name}: ${why}.`], ...(/left to throw/.test(result.refused ?? "") ? { status: "applied" } : {}) };
        return message.update({ content: waysCardHTML(kept, { canApply: true }), [`flags.${MODULE_ID}.${FLAG}`]: kept });
    }
    // (A way that isn't one of the activation's uses, Tengu Feather Fan's cantrip: the use activating it counted given back.)
    if (way.refund && state.item.uuid) await refundWay(state.item.uuid, way.plan);
    // (Used once, a snare's crafted choice: closed; and one of so many uses, Hook Chain's, once they're spent.)
    // (Placed, with a problem the GM must settle: an area left after its item couldn't be used up, or no card to end it from.)
    const said = way.plan.builtin !== "zone" ? "its card" : manual ? "to mark by hand (the GM was told; nothing used up)"
        : result?.leftover ? `placed, but ${result.leftover}` : result?.chatError ? "placed, but its card couldn't be posted; end it by deleting its region on the Regions layer" : "placed";
    const after = { ...state, choice: index, results: [...state.results, `${way.name}: ${said}.`] };
    const next = waysSpent(after) ? { ...after, status: "applied" } : after;
    return message.update({ content: waysCardHTML(next, { canApply: true }), [`flags.${MODULE_ID}.${FLAG}`]: next });
}
