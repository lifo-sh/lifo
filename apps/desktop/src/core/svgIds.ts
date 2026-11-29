// The same icon often appears several times in the page (the Dock, a window's empty state,
// Activity Monitor, Spotlight). Its gradients, clips and filters are referenced by id, and
// url(#id) resolves to the FIRST element with that id in the document: when that copy sits in a
// hidden element, every other copy loses its fills. So each insertion gets its own ids.

let seq = 0;

/** SVG markup with every id it defines (and the references to them) given a fresh suffix. */
export function withUniqueIds(svg: string): string {
  const ids = new Set([...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  if (!ids.size) return svg;
  const suffix = `_${(++seq).toString(36)}`;
  return svg
    .replace(/(\sid=")([^"]+)"/g, (_m, pre: string, id: string) => `${pre}${id}${suffix}"`)
    .replace(/url\(#([^)]+)\)/g, (m, id: string) => (ids.has(id) ? `url(#${id}${suffix})` : m))
    .replace(/(href=")#([^"]+)"/g, (m, pre: string, id: string) => (ids.has(id) ? `${pre}#${id}${suffix}"` : m));
}
