// Live play for bombs: after PF2e's damage roll for a bomb Strike, a card with
// the splash on the creatures within 5 feet of the target and the riders for the
// Strike's degree (src/compiler/bombs.js). PF2e's own splash-only rolls give the
// amount; their apply buttons come off that message, so no one is splashed
// twice (as healing's, the user's rule of 2026-10-15). PF2e's main damage roll
// stays PF2e's: on a hit it already includes the target's splash.

import { compileBomb, isBomb } from "../src/compiler/bombs.js";
import { onlyHarms } from "../src/compiler/pf2e-rules.js";
import { bombCardHTML, cloudLine, createBombCard, riderRow, saveFor, splashRadiusOf, splashText, withChoices } from "../src/live/bomb-card.js";
import { ABILITY_ID, FLAG, MODULE_ID, applyRiders, creatureOf, creaturesNear, damageRollClass, entryOf, stateOf, itemRecord } from "./foundry.js";
import { withUserDCs } from "./item-dcs.js";
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

// Whether the creature hit takes a gated rider: "void-healing" (undead, or a creature with void healing), "living" (not undead nor
// a construct).
function riderFits(only, actor) {
    if (!actor) return false;
    const traits = new Set([...(actor.traits ?? actor.system?.traits?.value ?? [])]);
    const voidHealing = Boolean(actor.attributes?.hp?.negativeHealing ?? actor.system?.attributes?.hp?.negativeHealing) || traits.has("undead");
    if (only === "void-healing") return voidHealing;
    if (only === "living") return !traits.has("undead") && !traits.has("construct") && !voidHealing;
    return true;
}

const DEGREES = new Set(["criticalSuccess", "success", "failure"]);
// The last bomb thrown, kept as PF2e deletes it (its damage message comes after): uuid → data.
const thrown = new Map();

export function rememberDeletedBomb(item) {
    if (!isBomb(item)) return;
    thrown.set(item.uuid, { ...item.toObject(false), uuid: item.uuid });
    setTimeout(() => thrown.delete(item.uuid), 120_000);
}

async function bombOf(origin) {
    const live = origin?.uuid ? await fromUuid(origin.uuid).catch(() => null) : null;
    if (live) return { ...live.toObject(false), uuid: live.uuid };
    if (thrown.has(origin?.uuid)) return thrown.get(origin.uuid);
    const source = origin?.sourceId ? await fromUuid(origin.sourceId).catch(() => null) : null;
    return source ? { ...source.toObject(false), uuid: origin.uuid ?? null } : null;
}

// PF2e's splash for each damage type, from its splash-only rolls (8.6.1); on a miss with none, the roll itself.
function splashOf(message, outcome) {
    const rolls = message.rolls ?? [];
    const indices = rolls.map((roll, index) => (roll?.options?.splashOnly ? index : -1)).filter((index) => index >= 0);
    const splash = indices.map((index) => ({ type: rolls[index].instances?.[0]?.type ?? rolls[index].options?.damageType ?? "untyped", total: Number(rolls[index].total) || 0 })).filter((entry) => entry.total > 0);
    if (!splash.length && outcome === "failure" && rolls[0]) return { splash: [{ type: rolls[0].instances?.[0]?.type ?? "untyped", total: Number(rolls[0].total) || 0 }], indices: [] };
    return { splash, indices };
}

// The ammunition a Strike fired: PF2e's "item:ammo:id:…" option, else the weapon's selected ammunition.
function ammoOf(message, weapon) {
    const actor = message.actor;
    const option = (message.flags?.pf2e?.context?.options ?? []).find((entry) => /(?:^|:)ammo:id:/.test(entry));
    const id = option ? option.split(":ammo:id:").pop().replace(/^ammo:id:/, "") : weapon?.system?.selectedAmmoId ?? null;
    return id ? actor?.items?.get?.(id) ?? null : null;
}

// A Strike that isn't a bomb's but deals splash (Elemental Ammunition, whose PF2e rules add its splash to the Strike; a
// weapon with splash damage): the same card, its splash on the creatures within 5 feet, no riders. PF2e's splash-only
// rolls give the amount, so only a damage message that has them gets one; on a failure the target takes the splash too,
// when the weapon or its ammunition has the splash trait. claims: the spell module's (an item it acts on is left to it).
async function cardForSplash(message, context, weapon, { claims = null } = {}) {
    const { splash, indices } = splashOf(message, null);
    if (!indices.length || !splash.length) return;
    const ammo = ammoOf(message, weapon);
    if (claims && [weapon, ammo].some((item) => item && claims(item))) return;
    const traits = new Set([...(weapon?.system?.traits?.value ?? []), ...(ammo?.system?.traits?.value ?? [])]);
    if (context.outcome === "failure" && !traits.has("splash")) return;
    const targetUuid = context.target?.token ?? message.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    const target = targetToken?.actor ? entryOf(targetToken.object ?? targetToken, targetToken.actor) : null;
    // (Wider when its readied Strike says so, Ice Zuggle Orb's supercharged throw: src/live/bomb-card.js splashRadiusOf, 2026-10-28.)
    const radius = splashRadiusOf(context.options);
    const near = target ? creaturesNear(targetToken, radius, { includeHidden: true }) : [];
    if (!near.length && !(context.outcome === "failure" && target)) return;
    const actor = message.actor;
    if (!actor) return;
    const userToken = message.token?.object ?? actor.getActiveTokens?.(true)?.[0] ?? null;
    const source = ammo ?? weapon;
    // (Holy Water harms only creatures with the unholy trait: each creature's traits, for its tick.)
    const harms = onlyHarms(weapon) ?? onlyHarms(ammo);
    const withTraits = async (entry) => (entry && harms ? { ...entry, traits: [...((await fromUuid(entry.actorUuid).catch(() => null))?.system?.traits?.value ?? [])] } : entry);
    const state = createBombCard({
        plan: { resolution: { outcomes: {} }, item: { splashOnly: true } },
        item: { name: ammo && weapon ? `${weapon.name} (${ammo.name})` : source?.name ?? "Splash", uuid: source?.uuid ?? null, slug: source?.system?.slug ?? null },
        user: entryOf(userToken, actor),
        target: await withTraits(target),
        outcome: context.outcome,
        splash,
        near: await Promise.all(near.map(withTraits)),
        harms,
        radius
    });
    const card = await postBombCard(message, state, { hidden: Boolean((targetToken?.object?.document ?? targetToken?.document ?? targetToken)?.hidden) || near.some((entry) => entry.hidden) });
    if (card) await message.update({ [`flags.${MODULE_ID}.coveredSplash`]: indices, [`flags.${MODULE_ID}.covered`]: card.id });
}

// (2026-12-20, Astra's full Item review spec 1 and 5: a card with a GM-hidden creature on it — the target or one in its splash — is the
// GMs': whispered to them, its names and results kept there; the thrower told the GM applies it.)
async function postBombCard(message, state, { hidden = false } = {}) {
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    if (hidden) state.gmOnly = true;
    // (The throw's own damage roll, as the Stand module knows it: a stand and its user, one hit and one splashed, take it once.)
    state.effectUse = message.rolls?.flatMap((roll) => roll?.instances ?? []).map((part) => part.options?.standHit).find(Boolean) ?? `bomb:${message.id}`;
    const card = await ChatMessage.create({ content: bombCardHTML(state, { canApply: true }), speaker: message.speaker, ...(hidden ? { whisper: gms } : {}), flags: { [MODULE_ID]: { [FLAG]: state } } });
    if (hidden && card) {
        const owners = (game.users?.filter?.((user) => !user.isGM && message.actor?.testUserPermission?.(user, "OWNER")) ?? []).map((user) => user.id);
        if (owners.length) await ChatMessage.create({ speaker: message.speaker, whisper: owners, content: `<p><strong>${escapeHTML(state.item?.name ?? "The bomb")}</strong>: the GM resolves where it landed.</p>` }).catch(() => null);
    }
    return card;
}

export async function cardForBomb(message, { claims = null } = {}) {
    const context = message?.flags?.pf2e?.context;
    if (context?.type !== "damage-roll" || message.flags?.[MODULE_ID] || !DEGREES.has(context.outcome)) return;
    const data = await bombOf(message.flags.pf2e.origin);
    if (!isBomb(data)) return cardForSplash(message, context, data, { claims });
    // (Its saves' DCs its thrower's class or spell DC when higher, under the world setting: scripts/item-dcs.js.)
    const plan = withUserDCs(compileBomb(data), message.actor, data.system?.description?.value ?? "", data);
    if (!plan) return;
    const targetUuid = context.target?.token ?? message.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    const target = targetToken?.actor ? entryOf(targetToken.object ?? targetToken, targetToken.actor) : null;
    const { splash, indices } = splashOf(message, context.outcome);
    const radius = splashRadiusOf(context.options);
    const near = target ? creaturesNear(targetToken, radius, { includeHidden: true }) : [];
    const row = riderRow({ plan, outcome: context.outcome });
    const riders = target && ((row?.effects ?? []).length || (row?.modifiers ?? []).length || row?.forcedMovement);
    const save = plan.item?.save ?? null;
    const burst = target && save?.scope === "burst" ? creaturesNear(targetToken, save.radius ?? 5, { includeHidden: true }) : [];
    const saves = target && save && (save.scope !== "target" || ["success", "criticalSuccess"].includes(context.outcome));
    const cloud = target && cloudLine({ plan, target, outcome: context.outcome });
    if (!riders && !saves && !cloud && !(splash.length && (near.length || (context.outcome === "failure" && target)))) return;
    const actor = message.actor;
    if (!actor) return;
    const userToken = message.token?.object ?? actor.getActiveTokens?.(true)?.[0] ?? null;
    const state = createBombCard({
        plan,
        item: { name: data.name, uuid: data.uuid ?? null, slug: data.system?.slug ?? null },
        user: entryOf(userToken, actor),
        target,
        outcome: context.outcome,
        splash,
        near,
        burst,
        radius
    });
    const card = await postBombCard(message, state, { hidden: Boolean((targetToken?.object?.document ?? targetToken?.document ?? targetToken)?.hidden) || [...near, ...burst].some((entry) => entry.hidden) });
    // PF2e's splash-only rolls are the card's: their apply buttons come off the message.
    if (card && indices.length) await message.update({ [`flags.${MODULE_ID}.coveredSplash`]: indices, [`flags.${MODULE_ID}.covered`]: card.id });
}

// On PF2e's damage message, the apply buttons of the splash-only rolls (in roll order).
export function hideCoveredSplash(message, html) {
    const indices = message?.getFlag?.(MODULE_ID, "coveredSplash");
    if (!Array.isArray(indices) || !indices.length) return false;
    const sections = [...html.querySelectorAll(".damage-application")];
    for (const index of indices) sections[index]?.remove();
    return true;
}

export async function applyBombCard(message, { included = null } = {}) {
    let state = stateOf(message);
    if (!state || state.kind !== "bomb" || state.status !== "open") return null;
    state = withChoices(state, included);
    const lines = [];
    const DamageRoll = damageRollClass();
    for (const entry of state.splashed.filter((candidate) => candidate.include)) {
        const { token, actor } = await creatureOf(entry);
        if (!actor) continue;
        // (2026-12-20, Astra's batch 12 review: each creature's own result — one that failed is said to have failed, for the GM to apply by
        // hand, never also to have taken it; the others' stay recorded, so the card isn't applied twice.)
        const failed = [];
        for (const [index, part] of state.splash.entries()) {
            try {
                const roll = await new DamageRoll(`(${part.total}[splash])[${part.type}]`).evaluate();
                await actor.applyDamage({ damage: roll, token: token ?? undefined, ...(state.effectUse ? { effectUse: index ? `${state.effectUse}:${index}` : state.effectUse } : {}) });
            } catch (error) {
                failed.push(`${part.total} ${part.type}`);
                lines.push(`Couldn't splash ${entry.name} (${error.message}): apply ${part.total} ${part.type} by hand`);
            }
        }
        if (failed.length < state.splash.length) lines.push(`${entry.name} takes the splash (${failed.length ? splashText(state.splash.filter((part) => !failed.includes(`${part.total} ${part.type}`))) : splashText(state.splash)})`);
    }
    const row = riderRow(state);
    // (A rider only some creatures take — Ghost Charge's for undead and void healing, Tallow Bomb's for the living: checked.)
    const only = state.plan?.item?.riderOnly ?? null;
    const hit = only && state.target ? (await creatureOf(state.target))?.actor ?? null : null;
    const fits = !only || riderFits(only, hit);
    if (state.target && !fits) lines.push(`${state.target.name}: ${only === "living" ? "not a living creature" : "not undead and without void healing"}, so no rider.`);
    if (state.target && fits && ((row?.effects ?? []).length || (row?.modifiers ?? []).length || row?.forcedMovement)) lines.push(...(await applyRiders({ plan: state.plan, degree: state.outcome, user: state.user, target: state.target, item: state.item })));
    // The bomb's save: the ability module's save card for those who attempt it (the GM's note without it).
    const save = state.plan?.item?.save;
    const savers = saveFor(state);
    if (save && savers.length) {
        const postCard = game.modules.get(ABILITY_ID)?.api?.live?.postCard;
        const sourceActor = await fromUuid(state.user.actorUuid).catch(() => null);
        const sourceToken = state.user.tokenUuid ? await fromUuid(state.user.tokenUuid).catch(() => null) : null;
        const tokens = (await Promise.all(savers.map((entry) => (entry.tokenUuid ? fromUuid(entry.tokenUuid).catch(() => null) : null)))).filter(Boolean).map((token) => token.object ?? token);
        const check = save.plan.resolution.check;
        if (postCard && sourceActor && tokens.length) {
            await postCard({ plan: save.plan, item: itemRecord(state.item.name, state.item.uuid, state.plan), sourceActor, sourceToken, tokens, cause: "bomb" });
            lines.push(`${state.item.name}'s save card: ${savers.map((entry) => entry.name).join(", ")}`);
        } else {
            lines.push(`${savers.map((entry) => entry.name).join(", ")}: DC ${check.against.value} ${check.statistic} save against ${state.item.name} (roll it by hand).`);
        }
    }
    // (The cloud it leaves around the target: the ability module's zone, set down at the target's square.)
    if (cloudLine(state)) {
        const startZone = game.modules.get(ABILITY_ID)?.api?.live?.startZone;
        const { token } = await creatureOf(state.target);
        const thrower = await fromUuid(state.user.actorUuid).catch(() => null);
        if (startZone && token) {
            await startZone({ item: { name: state.item.name, uuid: state.item.uuid ?? null, actor: thrower }, plan: { builtin: "zone", source: state.plan.source, zone: state.plan.item.cloud.zone }, sourceToken: token.object ?? token });
            lines.push(`${state.item.name}'s cloud around ${state.target.name}`);
        } else lines.push(`${state.item.name}'s cloud around ${state.target.name}: mark it by hand.`);
    }
    const next = { ...state, status: "applied", results: lines.length ? lines : ["Nothing to apply."] };
    return message.update({ content: bombCardHTML(next, { canApply: true }), [`flags.${MODULE_ID}.${FLAG}`]: next });
}

// A miss with a bomb that leaves its cloud anyway and has no splash (so PF2e rolls no damage on a miss): its card from the attack roll.
export async function cloudOnMiss(message) {
    const context = message?.flags?.pf2e?.context;
    if (context?.type !== "attack-roll" || context.outcome !== "failure" || message.flags?.[MODULE_ID]) return;
    const data = await bombOf(message.flags.pf2e.origin);
    if (!isBomb(data)) return;
    const plan = compileBomb(data);
    if (!plan?.item?.cloud?.onMiss || plan.item.splash) return;
    const targetUuid = context.target?.token ?? message.flags.pf2e.target?.token ?? null;
    const targetToken = targetUuid ? await fromUuid(targetUuid).catch(() => null) : null;
    const target = targetToken?.actor ? entryOf(targetToken.object ?? targetToken, targetToken.actor) : null;
    const actor = message.actor;
    if (!target || !actor) return;
    const userToken = message.token?.object ?? actor.getActiveTokens?.(true)?.[0] ?? null;
    const state = createBombCard({ plan, item: { name: data.name, uuid: data.uuid ?? null, slug: data.system?.slug ?? null }, user: entryOf(userToken, actor), target, outcome: "failure" });
    await ChatMessage.create({ content: bombCardHTML(state, { canApply: true }), speaker: message.speaker, flags: { [MODULE_ID]: { [FLAG]: state } } });
}
