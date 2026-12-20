// Copied from the spell module's scripts/token-distance.js (2026-12-20, Astra's full Item review spec 2): PF2e 8.6.1's distance between
// token documents — their own scene and Level, elevation and height — not the canvas the GM is viewing.
export function footprintSquares(a, b, gridSize) {
    const axis = (start, size, otherStart, otherSize) => {
        const from = Math.round(start / gridSize), to = Math.round(otherStart / gridSize);
        const gap = Math.max(to - (from + size), from - (to + otherSize));
        return gap >= 0 ? gap + 1 : 0;
    };
    // (A Tiny creature's half-square token is measured from the square it's in, as PF2e measures it — not as half a square: a familiar's
    // 10-foot emanation reaches the creature two squares away.)
    const squares = size => Math.max(1, Math.round(Number(size) || 1));
    const dx = axis(a.x, squares(a.width), b.x, squares(b.width));
    const dy = axis(a.y, squares(a.height), b.y, squares(b.height));
    return Math.max(dx, dy) + Math.floor(Math.min(dx, dy) / 2);
}

export function tokenDocumentDistance(a, b, { gridSize, gridDistance }) {
    return footprintSquares(a, b, gridSize) * gridDistance;
}

const levelOf = (doc) => doc?.level?.id ?? doc?.level ?? doc?._source?.level ?? null;
const heightOf = (doc, gridDistance) => Number(doc?.actor?.dimensions?.height) || Math.max(1, Math.round(Number(doc?.width) || 1)) * gridDistance;
export function verticalSquares(a, b, gridDistance) {
    const bottomA = Number(a?.elevation) || 0, bottomB = Number(b?.elevation) || 0;
    if (bottomA === bottomB) return 0;
    const topA = bottomA + heightOf(a, gridDistance), topB = bottomB + heightOf(b, gridDistance);
    if (topB > bottomA && bottomB < topA) return 0;
    const gap = Math.max(bottomA - topB, bottomB - topA, 0);
    return Math.ceil(gap / gridDistance - 1e-9) + 1;
}
function axisSquares(start, size, otherStart, otherSize, gridSize) {
    const from = Math.round(start / gridSize), to = Math.round(otherStart / gridSize);
    const gap = Math.max(to - (from + size), from - (to + otherSize));
    return gap >= 0 ? gap + 1 : 0;
}
export function tokenDocumentDistance3d(a, b, { gridSize, gridDistance }) {
    if (a?.parent && b?.parent && a.parent.id !== b.parent.id) return Infinity;
    if (levelOf(a) && levelOf(b) && levelOf(a) !== levelOf(b)) return Infinity;
    const up = verticalSquares(a, b, gridDistance);
    if (!up) return footprintSquares(a, b, gridSize) * gridDistance;
    const squares = (size) => Math.max(1, Math.round(Number(size) || 1));
    const [low, mid, high] = [axisSquares(a.x, squares(a.width), b.x, squares(b.width), gridSize), axisSquares(a.y, squares(a.height), b.y, squares(b.height), gridSize), up].sort((x, y) => x - y);
    return Math.floor(low * 1.75 + (mid - low) * 1.5 + (high - mid)) * gridDistance;
}

/** Foundry wrapper: distance in feet between two tokens or token documents, on their own scene's grid. */
export function tokenDistance(a, b) {
    const docA = a?.document ?? a, docB = b?.document ?? b;
    const scene = docA?.parent ?? docB?.parent ?? canvas.scene;
    const gridSize = Number(scene?.grid?.size) || canvas.grid.size;
    const gridDistance = Number(scene?.grid?.distance) || canvas.dimensions.distance;
    return tokenDocumentDistance3d(docA, docB, { gridSize, gridDistance });
}
