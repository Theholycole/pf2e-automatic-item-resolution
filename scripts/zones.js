// Live play for a lasting area or a snare (the zone builtin): the ability module's zone, placed on the scene, acting
// on the creatures entering or staying in it (its api.live.startZone; a snare once, for the first creature). Without
// that export, the GM places it by hand. And a creature the item becomes (the conjure builtin, src/compiler/conjured.js):
// the ability module's conjured token beside its user (its api.live.startConjure), or the GM's by hand.

import { ABILITY_ID, CORE_ID, MODULE_ID, originOptionsOf } from "./foundry.js";
import { effectSource, lightEffectSource } from "../src/live/card.js";
import { lightZone } from "./placed-light.js";
import { pickFor } from "./creature-pick.js";
import { attitudeOf, conjuredChanges, countNow, pickedPlan } from "../src/live/conjured.js";
import { SLAIN } from "./slain-wait.js";
import { pauseItem } from "./paused-item.js";
import { aroundZone, exemptSpec } from "../src/live/cube.js";
import { vehicleFor, vehicleZone } from "../src/live/vehicle-aura.js";
import { withAfflictionItem } from "../src/live/zone-afflictions.js";
import { serially } from "./serial.js";

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

// (userId: who used it — its targets, for an area round the vehicle it targets.)
// (2026-12-20, Astra's batch-3 review: a thrown item used up as its area lands, Volatile Vial's — one at a time per owned stack, so two cards
// for the last one make one area.)
export function startItemZone(args) {
    const uuid = args?.used?.data?.uuid;
    return args?.plan?.spendOnPlace && uuid ? serially(`stock:${uuid}`, () => startItemZoneNow(args)) : startItemZoneNow(args);
}
async function startItemZoneNow({ plan: given, used, actor, token, userId = null }) {
    const startZone = game.modules.get(ABILITY_ID)?.api?.live?.startZone;
    // (Its saves' affliction the item's own, Kraken Bottle's ink: the item's compendium source, which outlasts the bottle used up — 2026-10-28.)
    const plan = withAfflictionItem(given, used.data._stats?.compendiumSource ?? used.data.flags?.core?.sourceId ?? used.data.uuid ?? null);
    // (The item may be used up already: its name, uuid and actor are all the zone needs.)
    const item = { name: used.data.name, uuid: used.data.uuid ?? null, actor, img: used.data.img ?? null };
    // (Its user's own PF2e Effect beside the zone, src/compiler/aura-zones.js: Horn of Rust's +1 item bonus to AC.)
    if (plan.ownEffect?.uuid && actor) {
        const template = await fromUuid(plan.ownEffect.uuid).catch(() => null);
        if (template) await actor.createEmbeddedDocuments("Item", [effectSource(template.toObject(), { item: { name: used.data.name, uuid: used.data.uuid ?? null }, user: { actorUuid: actor.uuid, tokenUuid: token?.document?.uuid ?? token?.uuid ?? null }, originOptions: originOptionsOf(used.data.uuid, actor.uuid), worldTime: game.time.worldTime, flags: { [MODULE_ID]: { card: true } } })]);
    }
    // (Its light on its user while the zone lasts, Soulspark Candle's: PF2e's TokenLight on its user's Effect, the last one it gave gone — 2026-10-27.)
    if (plan.ownLight && actor) {
        const old = (actor.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.light && (effect.system?.context?.origin?.item ?? null) === (used.data.uuid ?? null)).map((effect) => effect.id);
        if (old.length) await actor.deleteEmbeddedDocuments("Item", old);
        await actor.createEmbeddedDocuments("Item", [lightEffectSource(plan.ownLight, { item: { name: used.data.name, uuid: used.data.uuid ?? null, img: used.data.img ?? null }, user: { actorUuid: actor.uuid, tokenUuid: token?.document?.uuid ?? token?.uuid ?? null }, worldTime: game.time.worldTime, moduleId: MODULE_ID })]);
    }
    // (Until it's used again — Cube of Nex's faces, Soulspark Candle's light —: the item's earlier zones ended first, the ability module's
    // endZones; one whose second use dismisses it, The Eye of the Slumberer's Vortex, ends and starts no other. Found by the 2026-10-28 case
    // writers: a second use added a second zone.)
    const endZones = game.modules.get(ABILITY_ID)?.api?.live?.endZones;
    if (plan.zone?.untilReused && endZones && used.data.uuid) {
        const ended = Number(await endZones({ itemUuid: used.data.uuid }).catch(() => 0)) || 0;
        if (ended && plan.zone.dismissOnReuse) {
            await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<p><strong>${escape(used.data.name)}</strong>: dismissed.</p>` });
            return null;
        }
    }
    // (Round the vehicle its user targets or stands on, as far out as it's long — Sea Dragon Figurehead's tempest, src/live/vehicle-aura.js,
    // 2026-10-28: the zone at that token, attached to it.)
    if (startZone && plan.zone?.centre === "vehicle") {
        const own = token?.document ?? token;
        const scene = own?.parent ?? canvas.scene;
        const presser = (userId ? game.users?.get(userId) : null) ?? game.user;
        const ship = vehicleFor({ targets: [...(presser?.targets ?? [])].map((target) => target.document ?? target), tokens: scene?.tokens?.contents ?? [...(scene?.tokens ?? [])], user: own, gridSize: scene?.grid?.size ?? 100 });
        if (!ship || !scene) {
            return ChatMessage.create({
                speaker: ChatMessage.getSpeaker({ actor }),
                whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id),
                content: `<p><strong>${escape(used.data.name)}</strong>: no vehicle targeted or under its user, so its area isn't placed: mark it round the ship by hand (as far out as the ship is long).</p>`
            });
        }
        const zone = vehicleZone(plan.zone, ship, { gridDistance: scene.grid?.distance ?? 5 });
        return startZone({ item, plan: { ...plan, zone }, sourceToken: own, at: { scene, token: { id: ship.id, x: ship.x, y: ship.y, width: ship.width, height: ship.height, shape: ship.shape ?? 0 } } });
    }
    if (startZone) {
        // (A square round its user, Cube of Nex's walls: its grid squares, src/live/cube.js.)
        const own = plan.zone?.centre === "around" ? token?.document ?? token : null;
        const grid = own?.parent?.grid?.size ? { size: own.parent.grid.size, gridFeet: own.parent.grid.distance ?? 5 } : null;
        const zone = grid ? aroundZone(plan.zone, { x: Number(own.x), y: Number(own.y), w: Math.max(1, Number(own.width) || 1) * grid.size, h: Math.max(1, Number(own.height) || 1) * grid.size }, grid) : plan.zone;
        const before = Date.now();
        // (A thrown item: one must be left to throw, now — not when the card was posted.)
        if (plan.spendOnPlace && used.data.uuid && !(await stockOf(used.data.uuid))) return { regions: [], refused: `no ${used.data.name.replace(/ \(.*\)$/, "")} left to throw` };
        const started = await startZone({ item, plan: zone === plan.zone ? plan : { ...plan, zone }, sourceToken: token?.document ?? token });
        // (Its difficult terrain not for creatures of some traits, The Eye of the Slumberer's water creatures: the core's selective terrain on its
        // Regions' movement cost — those creatures on the scene now at their normal cost.)
        if (plan.zone?.exceptTraits?.length) await exceptTerrain(plan.zone, item, (token?.document ?? token)?.parent, before).catch((error) => console.error(`${MODULE_ID} | selective terrain`, error));
        // (Its light at the zone, Spark Wafer's: scripts/placed-light.js.)
        if (plan.zone?.light) await lightZone(plan.zone.light, plan.zone.lasts, { scene: (token?.document ?? token)?.parent ?? canvas.scene, item }).catch((error) => console.error(`${MODULE_ID} | zone light`, error));
        // (A thrown item that's gone once its area lands, Volatile Vial's: one used up when the ability module says it placed a Region —
        // nothing when the placing was called off, or with an ability module that doesn't say.)
        if (plan.spendOnPlace && started?.regions?.length && used.data.uuid) {
            const name = used.data.name.replace(/ \(.*\)$/, "");
            const before = await stockOf(used.data.uuid);
            let spent = await spendOne(used.data.uuid).catch((error) => (console.error(`${MODULE_ID} | used up`, error), false));
            // (2026-12-20, Astra's batch-4 review: a write that landed and then threw used it up all the same — the stack decides.)
            if (!spent) spent = before > 0 && (await stockOf(used.data.uuid)) === before - 1;
            // (Not used up — gone meanwhile, or the write refused: its area goes too, so there's never a free one. One that won't go is named
            // to the GM, and kept in the answer.)
            if (!spent) {
                const left = [];
                for (const region of started.regions) {
                    await region.delete?.()?.catch?.(() => null);
                    if (region.uuid && await fromUuid(region.uuid).catch(() => null)) left.push(region);
                }
                if (!left.length) return { ...started, regions: [], refused: `${name} couldn't be used up, so its area was removed` };
                const names = left.map((region) => `"${region.name ?? name}"`).join(", ");
                ui.notifications?.error?.(`${name} couldn't be used up, and its area couldn't be removed: delete ${names} on the Regions layer.`, { permanent: true });
                return { ...started, regions: left, leftover: `${name} wasn't used up and its area couldn't be removed; delete ${names} on the Regions layer` };
            }
        }
        return started;
    }
    // (Re-review 12-22: a thrown item that's gone once thrown, Volatile Vial's, is used up here too when its area is marked by hand — never a
    // free throw without the ability module. One must be left; a write that landed and then threw counts, as above.)
    let usedUp = "";
    if (plan.spendOnPlace && used.data.uuid) {
        const name = used.data.name.replace(/ \(.*\)$/, "");
        const before = await stockOf(used.data.uuid);
        if (!before) return { regions: [], refused: `no ${name} left to throw` };
        let spent = await spendOne(used.data.uuid).catch((error) => (console.error(`${MODULE_ID} | used up`, error), false));
        if (!spent) spent = (await stockOf(used.data.uuid)) === before - 1;
        if (!spent) return { regions: [], refused: `${name} couldn't be used up, so it wasn't thrown` };
        usedUp = ` One ${escape(name)} was used up.`;
    }
    const what = plan.zone?.once ? "Set the snare in a square within reach; the first creature to enter it attempts its save." : "Mark its area on the scene.";
    // (Told, not made: the caller says so — 2026-12-20.)
    const told = await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id),
        content: `<p><strong>${escape(used.data.name)}</strong>: ${what} (the ability module's zones aren't there to place it).${usedUp}</p>`
    });
    return { regions: [], manual: true, message: told };
}

// How many of an owned item are left (0 when it's gone).
async function stockOf(uuid) {
    const owned = await fromUuid(uuid).catch(() => null);
    return owned?.actor ? Math.max(0, Number(owned.system?.quantity ?? 1) || 0) : 0;
}

// One of an item's stack used up, the last deleted (a thrown vial): true when the stack shows it afterwards.
async function spendOne(uuid) {
    const owned = await fromUuid(uuid).catch(() => null);
    if (!owned?.actor) return false;
    const quantity = Math.max(0, Number(owned.system?.quantity ?? 1) || 0);
    if (quantity < 1) return false;
    if (quantity > 1) await owned.update({ "system.quantity": quantity - 1 });
    else await owned.delete();
    return (await stockOf(uuid)) === quantity - 1;
}

// The zone's Regions made since then (the ability module's, for this item): each movement-cost behaviour flagged with the core's selective
// terrain — its own difficulty for everyone, none for the creatures on the scene with one of those traits (src/live/cube.js exemptSpec).
async function exceptTerrain(zone, item, scene, since) {
    if (!scene) return;
    const regions = (scene.regions?.contents ?? [...(scene.regions ?? [])]).filter((region) => region.flags?.[ABILITY_ID]?.zone?.itemUuid === item.uuid && Number(region.flags[ABILITY_ID].zone.createdAt) >= since);
    const creatures = (scene.tokens?.contents ?? [...(scene.tokens ?? [])]).filter((token) => token.actor).map((token) => ({ actorUuid: token.actor.uuid, traits: [...(token.actor.traits ?? new Set(token.actor.system?.traits?.value ?? []))] }));
    const spec = exemptSpec(zone, creatures);
    for (const region of regions) {
        for (const behavior of region.behaviors?.contents ?? [...(region.behaviors ?? [])]) if (behavior.type === "modifyMovementCost") await behavior.setFlag(CORE_ID, "selectiveTerrain", spec);
    }
}

// The made creatures as the item's text has them (src/live/conjured.js conjuredChanges): its creature type traded for the traits the item
// gives (Fossil Fragments' construct and earth), traits and weaknesses it lacks (a Galvasphere's zombie), its immunities added — PF2e's own
// entries —, its size, its Strikes gone (Cordelia's Construct Key's broom).
async function finishConjured(made, plan) {
    const creature = plan.creatures?.[0];
    if (!creature) return;
    for (const { actor } of made ?? []) {
        if (!actor) continue;
        const source = actor._source?.system ?? {};
        const changes = conjuredChanges({ traits: actor.system?.traits?.value ?? [], immunities: source.attributes?.immunities ?? [], weaknesses: source.attributes?.weaknesses ?? [], size: source.traits?.size?.value ?? null, items: [...(actor.items ?? [])].map((entry) => ({ id: entry.id, type: entry.type })) }, creature);
        if (changes && Object.keys(changes.update).length) await actor.update(changes.update);
        if (changes?.deleteIds.length) await actor.deleteEmbeddedDocuments("Item", changes.deleteIds);
        // (Its entry's own: an Effect of PF2e's rules — the Onyx Dog's +4 to Track and darkvision, Kotodama Bells' object failing every save —,
        // its words on it for what PF2e can't play — the Onyx Dog's scent —, a condition — the tree's Immobilized.)
        if (creature.own?.rules?.length || creature.own?.text) await actor.createEmbeddedDocuments("Item", [{ name: `${plan.source?.name ?? "Conjured"}: its own`, type: "effect", img: "icons/svg/aura.svg", system: { description: { value: creature.own.text ? `<p>${escape(creature.own.text)}</p>` : "" }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, rules: creature.own.rules ?? [] } }]);
        for (const slug of creature.own?.conditions ?? []) await actor.increaseCondition?.(slug);
    }
}

// Its user's check against the picked creature's DC (plan.attitudeCheck { statistic, against, degrees, stunned }): PF2e's own roll, the creature's
// DC from its stat block (10 + its save or Perception); Stunned on a critical failure when the text says so. → attitudeOf's, or null.
async function checkAttitude(plan, actor, itemName) {
    const check = plan.attitudeCheck;
    const uuid = plan.creatures?.[0]?.from?.uuid;
    const creature = uuid ? await fromUuid(uuid).catch(() => null) : null;
    const modifier = Number(creature?.system?.saves?.[check.against]?.value ?? creature?.system?.perception?.mod);
    const statistic = actor?.getStatistic?.(check.statistic);
    if (!creature || !Number.isFinite(modifier) || !statistic) throw new Error(`${itemName}: roll ${check.statistic} against the creature's ${check.against} DC by hand.`);
    const roll = await statistic.roll({ dc: { value: 10 + modifier, label: `${creature.name}'s ${check.against} DC` }, skipDialog: true });
    if (!roll) return null;
    const found = attitudeOf(roll.degreeOfSuccess ?? roll.options?.degreeOfSuccess, check.degrees);
    if (found.degree === "criticalFailure" && check.stunned && actor?.increaseCondition) await actor.increaseCondition("stunned", { value: check.stunned });
    return found;
}

// userId: who used it (a consumable's PF2e Use message's author, a sheet's Activate's presser), for its pick.
export async function startItemConjure({ plan, used, actor, token, userId = null }) {
    const startConjure = game.modules.get(ABILITY_ID)?.api?.live?.startConjure;
    const item = { name: used.data.name, uuid: used.data.uuid ?? null, actor, img: used.data.img ?? null };
    if (startConjure) {
        // (A creature its user picks from the compendiums first, Dust of Corpse Animation's: scripts/creature-pick.js — picked on its user's
        // client, asked from this one, which goes on with what's known of the item as it may be used up by now; none picked, nothing made.)
        if (plan.pick) {
            const picked = await pickFor(userId, plan, used.data.name);
            if (!picked) return null;
            plan = pickedPlan(plan, picked);
        }
        // (Its attitude by its user's check against the creature's DC first, Void Mirror's Call from the Void: src/live/conjured.js attitudeOf.)
        const attitude = plan.attitudeCheck ? await checkAttitude(plan, actor, used.data.name) : null;
        if (plan.attitudeCheck && !attitude) return null;
        // (One of a pair slain within its wait, Golden Lions': the other comes alone — scripts/slain-wait.js; none while both wait.)
        if (plan.slainWait?.each && used.data.uuid) {
            const holder = await fromUuid(used.data.uuid).catch(() => null);
            const count = countNow(plan.creatures?.[0]?.count, holder?.getFlag?.(MODULE_ID, SLAIN), game.time.worldTime);
            if (!count) throw new Error(`${used.data.name}: every one of them was slain within its wait, and none can be called yet.`);
            plan = { ...plan, creatures: plan.creatures.map((creature, index) => (index ? creature : { ...creature, count })) };
        }
        const made = await startConjure({ item, plan, sourceToken: token?.document ?? token });
        await finishConjured(made, plan);
        // (The item's other benefits off while it's out, Horns of Naraga's helm: scripts/paused-item.js.)
        if (plan.pauseItem && made?.length) await pauseItem(used.data.uuid, made);
        if (attitude) for (const { actor: called, token: placed } of made ?? []) {
            await placed?.update?.({ disposition: attitude.disposition });
            if (called?.type === "npc") await called.update({ "system.details.alliance": attitude.alliance });
            await called?.createEmbeddedDocuments?.("Item", [{ name: `${used.data.name}: ${attitude.attitude}`, type: "effect", img: "icons/svg/aura.svg", system: { description: { value: `<p>${escape(`Its attitude toward ${actor?.name ?? "its caller"}: ${attitude.attitude}.`)}</p>` }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, rules: [] } }]);
        }
        return made;
    }
    const names = (plan.creatures ?? []).map((creature) => `${creature.count > 1 ? `${creature.count} ` : ""}${creature.name}`).join(", ");
    return ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id),
        content: `<p><strong>${used.data.name}</strong>: place ${names} beside its user by hand (the ability module's conjuring isn't there).</p>`
    });
}
