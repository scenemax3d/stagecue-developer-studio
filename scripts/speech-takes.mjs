// Inspect simple scene handlers once. Never execute camera, audio or network commands.
export function indexTakes(source) {
  const events = new Map();
  for (const match of source.matchAll(/^\s*network\.on\s*\(\s*"([^"]+)"\s*,[^)]+\)\s*=\s*do[ \t]*\r?\n([\s\S]*?)^\s*end do\b/gim)) {
    const clips = [...match[2].matchAll(/^[ \t]*(\w+)\."([^"]+)"(?:[ \t]+(async|loop))?[ \t]*\r?$/gim)];
    const c = clips[0];
    events.set(match[1], !events.has(match[1]) && clips.length === 1 ? {entity:c[1],clip:c[2],loop:c[3]?.toLowerCase() === "loop"} : null);
  }
  return events;
}
export function resolveTake(events, hold, take, fallback) {
  const h = events.get(hold);
  if (!h?.loop) return;
  for (const key of [take,fallback]) {
    const t = events.get(key);
    if (t && !t.loop && h.entity === t.entity) return [h.entity,h.clip,t.clip];
  }
}
