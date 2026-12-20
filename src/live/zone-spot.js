// Where a player placed an area on their client (Ability's pickZone), as the GM's client takes it from the socket: its scene id, shapes
// (each an object), levels and elevation, or null. The shapes' kind and size are checked against the area's own on the Ability side.
export function zoneSpotOf(data) {
    if (!data || typeof data !== "object" || typeof data.sceneId !== "string" || !Array.isArray(data.shapes) || !data.shapes.length || data.shapes.length > 8) return null;
    if (!data.shapes.every((shape) => shape && typeof shape === "object" && !Array.isArray(shape))) return null;
    const elevation = data.elevation && typeof data.elevation === "object" ? Object.fromEntries(["bottom", "top"].filter((key) => Number.isFinite(Number(data.elevation[key])) && data.elevation[key] !== null).map((key) => [key, Number(data.elevation[key])])) : null;
    return { sceneId: data.sceneId, shapes: data.shapes, ...(Array.isArray(data.levels) ? { levels: data.levels.map(String) } : {}), ...(elevation && Object.keys(elevation).length ? { elevation } : {}) };
}
