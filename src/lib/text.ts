// Small text helpers for matching questions to answers without any AI.

const STOP = new Set(
  'a an the and or but if of to in on at for with from by is are was were be been am do does did can could would should will i me my you your we our it its this that these those there here what which who how when where why please hi hey hello just about any some get got have has had need want im ive id'.split(
    ' ',
  ),
);

/** Lower-case words, light stemming (plates→plate, shipping→ship), stop words removed. */
export function tokens(s: string): string[] {
  return (s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOP.has(w))
    .map(stem);
}

export function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 5) return dedouble(w.slice(0, -3));
  if (w.endsWith('ed') && w.length > 4) return dedouble(w.slice(0, -2));
  if (w.endsWith('es') && /(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

// shipping → shipp → ship
const dedouble = (w: string) => (/([^aeiou])\1$/.test(w) ? w.slice(0, -1) : w);

export const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9@.\s-]/g, ' ').replace(/\s+/g, ' ').trim();
