// Lógica sin interfaz: convierte los datos descargados en un modelo sencillo
// y calcula recomendaciones, transiciones y códigos de equipo.

const listOf = (s, sep) => (s ? s.split(sep).map((x) => x.trim()).filter(Boolean) : []);
export const uniq = (a) => [...new Set(a)];

const STYLES = {
  'lvl 5': { label: 'Reroll nivel 5', reroll: 5 },
  'lvl 6': { label: 'Reroll nivel 6', reroll: 6 },
  'lvl 7': { label: 'Reroll nivel 7', reroll: 7 },
  'Fast 8': { label: 'Subir rápido a 8', reroll: 0 },
  'Fast 9': { label: 'Subir rápido a 9', reroll: 0 },
  Standard: { label: 'Estándar', reroll: 0 },
};

// Puesto medio máximo de cada tier (más bajo es mejor).
export const TIERS = [['S', 4.35], ['A', 4.5], ['B', 4.75], ['C', 5.1], ['D', 9]];
// Los atributos únicos (estilo 6) se enseñan al final.
const rank = (t) => (t.style === 6 ? 0.5 : t.style);
export const tierOf = (avg) => TIERS.find(([, max]) => avg < max)[0];

export function buildModel(compsRaw, lookup, unitsRaw) {
  const byId = (arr) => Object.fromEntries((arr || []).map((x) => [x.apiName, x]));
  const traits = {};
  for (const t of lookup.traits || []) {
    traits[t.apiName] = {
      id: t.apiName,
      name: t.name,
      desc: describe(t.desc, t),
      levels: (t.effects || []).map((e) => ({ min: e.minUnits, style: e.style, desc: describe(e.desc, { ...t, ...e }) })),
    };
  }
  const stats = unitsRaw?.units || {};
  const units = {};
  const byCode = {};
  for (const u of lookup.units || []) {
    const id = u.apiName;
    const playable = Boolean(u.code && u.shopUnit && (u.traits || []).length);
    units[id] = {
      id,
      name: u.name,
      cost: u.cost,
      code: u.code || null,
      playable,
      traits: u.traitApiNames || [],
      unlock: (u.unlock?.manual_conditions || '').trim(),
      ability: u.ability ? { name: u.ability.name, desc: describe(u.ability.desc, { ...u, ...u.ability }) } : null,
      range: u.stats?.range || 1,
      avg: stats[id]?.avg ?? null,
      games: stats[id]?.count ?? 0,
      bestItems: (stats[id]?.items || []).map((i) => i.itemName),
    };
    if (playable && !byCode[u.code]) byCode[u.code] = id;
  }
  const items = {};
  for (const i of lookup.items || []) {
    const tags = i.tags || [];
    items[i.apiName] = {
      id: i.apiName,
      name: i.name,
      desc: describe([i.statLine, i.desc].filter(Boolean).join('\n'), i),
      recipe: i.composition?.length === 2 ? i.composition : null,
      component: tags.includes('Component'),
      emblem: tags.includes('Emblem'),
      radiant: /radiant$/i.test(i.apiName),
      artifact: i.apiName.includes('Artifact'),
      trait: i.associatedTraits?.[0] || null,
    };
  }
  const augments = (lookup.augments || []).map((a) => ({
    id: a.apiName,
    name: a.name,
    desc: describe(a.desc, a),
    rarity: a.rarity || 'Silver',
    rounds: a.rounds || [],
    traits: a.associatedTraits || [],
    hero: /HeroAugment$/.test(a.apiName),
  }));
  const augById = byId(lookup.augments);

  const details = compsRaw.results.data.cluster_details;
  const total = Object.values(details).reduce((n, c) => n + c.overall.count, 0) || 1;
  const comps = Object.values(details).map((c) => {
    const hero = c.name.map((n) => n.name).find((n) => /HeroAugment$/.test(n)) || null;
    const compUnits = uniq(listOf(c.units_string, ',')).filter((u) => units[u]);
    const names = listOf(c.name_string, ',').map((n) => {
      if (/HeroAugment$/.test(n)) return units[n.replace('_HeroAugment', '')]?.name || augById[n]?.name;
      return traits[n]?.name || units[n]?.name;
    });
    const seen = new Set();
    const builds = [];
    for (const b of c.builds || []) {
      if (seen.has(b.unit) || !units[b.unit]) continue;
      seen.add(b.unit);
      builds.push({ unit: b.unit, items: b.buildName, avg: b.avg });
    }
    const style = STYLES[c.levelling] || { label: c.levelling || 'Estándar', reroll: 0 };
    const trend = c.trends || [];
    const last = trend.at(-1);
    const first = trend[0];
    return {
      id: String(c.Cluster),
      name: uniq(names.filter(Boolean)).join(' ') || 'Comp',
      hero,
      heroName: hero ? augById[hero]?.name || 'aumento heroico' : '',
      units: compUnits.sort((a, b) => units[a].cost - units[b].cost || a.localeCompare(b)),
      traits: listOf(c.traits_string, ',').map((s) => {
        const m = s.match(/^(.*)_(\d+)$/);
        const t = m && traits[m[1]];
        const lvl = t?.levels[m[2] - 1];
        return t && lvl ? { id: t.id, min: lvl.min, style: lvl.style } : null;
      }).filter(Boolean).sort((a, b) => rank(b) - rank(a) || b.min - a.min),
      builds,
      carry: builds[0]?.unit || compUnits.at(-1),
      stars: (c.stars || []).filter((u) => compUnits.includes(u) && style.reroll && units[u].cost <= Math.max(1, style.reroll - 4)),
      itemWeights: Object.fromEntries((c.top_itemNames || []).map((i) => [i.itemNames, i.pcnt])),
      avg: c.overall.avg,
      games: c.overall.count,
      share: c.overall.count / total,
      delta: last && first && last !== first ? last.avg - first.avg : 0,
      style: style.label,
      reroll: style.reroll,
      tier: tierOf(c.overall.avg),
    };
  }).sort((a, b) => a.avg - b.avg);

  return {
    set: compsRaw.tft_set,
    clusterId: String(compsRaw.cluster_id),
    updated: compsRaw.updated,
    units, items, traits, augments, comps, byCode,
  };
}

// Los textos del juego llevan etiquetas con valores; aquí se sustituyen.
export function describe(text, ctx) {
  if (!text) return '';
  const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i')) || [])[1];
  const num = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
  const table = ctx?.curveTable || ctx?.curveValues || {};
  return text
    .replace(/<TFTCurveTable\b[^>]*>/gi, (tag) => {
      const rowName = attr(tag, 'row') || '';
      const key = Object.keys(table).find((k) => k.toLowerCase() === rowName.toLowerCase());
      const row = table[key];
      if (!row?.length) return 'X';
      const pct = attr(tag, 'format') === 'percent';
      const col = attr(tag, 'column');
      const icon = attr(tag, 'icon');
      // Algunas velocidades de ataque vienen como multiplicador (1,1 = +10 %).
      const isMult = !pct && /icon\.as$/i.test(icon || '') && row.every(([, v]) => v > 1 && v < 3);
      const show = (v) => (isMult ? `${num((v - 1) * 100)} %` : pct ? `${num(v * 100)} %` : num(v));
      let out;
      if (col) out = show((row.filter(([c]) => c <= Number(col)).at(-1) || row[0])[1]);
      else out = uniq(row.slice(0, 3).map(([, v]) => show(v))).join('/');
      return attr(tag, 'type') === 'stat' ? `+${out} ${statName(icon)}` : out;
    })
    .replace(/<TFTAttribute\b[^>]*>/gi, (tag) => {
      const vals = ctx?.attributeValues?.[attr(tag, 'attributeID')];
      return vals ? uniq(vals.slice(0, 3).map(num)).join('/') : 'X';
    })
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/\{[\w.]+\}/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ ·\s*(\n|$)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const STAT_NAMES = {
  ad: 'daño de ataque', ap: 'poder de habilidad', as: 'velocidad de ataque', health: 'vida', armor: 'armadura',
  mr: 'resistencia mágica', magicresist: 'resistencia mágica', critchance: 'prob. de crítico', mana: 'maná', manaregen: 'regeneración de maná',
  omnivamp: 'omnivampirismo', da: 'amplificación de daño', dr: 'reducción de daño', damageamp: 'amplificación de daño',
};
const statName = (icon) => {
  const k = String(icon || '').toLowerCase().replace('icon.', '');
  return `${STAT_NAMES[k] || k} ·`;
};

// ---------- Código del planificador de equipo del juego ----------
// Formato: "02" + 10 huecos de 3 cifras hexadecimales + nombre del set.
export function teamCode(model, unitIds) {
  const codes = uniq(unitIds).map((u) => model.units[u]?.code).filter(Boolean).slice(0, 10);
  while (codes.length < 10) codes.push('000');
  return `02${codes.join('')}${model.set}`;
}

export function parseTeamCode(model, text) {
  const m = String(text).trim().match(/^02([0-9a-f]{30})(TFTSet\w+)$/i);
  if (!m) return { error: 'Ese código no es válido. Cópialo desde el planificador de equipo del juego.' };
  if (m[2].toLowerCase() !== model.set.toLowerCase()) return { error: `Ese código es de otro set (${m[2]}).` };
  const ids = m[1].toLowerCase().match(/.{3}/g).filter((c) => c !== '000').map((c) => model.byCode[c]).filter(Boolean);
  return ids.length ? { units: ids } : { error: 'El código no contiene campeones.' };
}

// ---------- Atributos activos de un tablero ----------
export function activeTraits(model, board) {
  const count = {};
  const best = new Map();
  for (const b of board) if (!best.has(b.id) || (b.star || 1) > (best.get(b.id).star || 1)) best.set(b.id, b);
  for (const b of best.values()) {
    const own = new Set(model.units[b.id]?.traits || []);
    for (const it of b.items || []) if (model.items[it]?.emblem && model.items[it].trait) own.add(model.items[it].trait);
    // K/DA cuenta niveles de estrella en lugar de campeones.
    for (const t of own) count[t] = (count[t] || 0) + (/^DA_KDA/.test(t) ? b.star || 1 : 1);
  }
  return Object.entries(count).filter(([id]) => model.traits[id]).map(([id, n]) => {
    const levels = model.traits[id].levels;
    const active = levels.filter((l) => l.min <= n).at(-1) || null;
    const next = levels.find((l) => l.min > n) || null;
    return { id, n, active, next };
  }).sort((a, b) => (b.active ? rank(b.active) : 0) - (a.active ? rank(a.active) : 0) || b.n - a.n);
}

// ---------- Recetas ----------
// Qué se puede fabricar con un componente y qué otro hace falta.
export function craftsWith(model, component) {
  return Object.values(model.items).filter((i) => i.recipe?.includes(component))
    .map((i) => ({ item: i.id, other: i.recipe[0] === component ? i.recipe[1] : i.recipe[0] }));
}

// Comprueba si con lo que se lleva suelto se puede fabricar un objeto.
export function canCraft(model, item, owned) {
  const r = model.items[item]?.recipe;
  if (!r) return false;
  const bag = { ...owned };
  return r.every((c) => (bag[c] || 0) > 0 && bag[c]-- > 0);
}

// Objetos para un campeón: los tres que lleva en una comp (la indicada o la
// mejor en la que carga objetos) y otros que también le van bien.
export function unitItems(model, id, compId) {
  const has = (c) => c.builds.find((b) => b.unit === id && b.items.some((i) => model.items[i] && !model.items[i].component));
  const comps = model.comps.filter(has);
  const comp = comps.find((c) => c.id === compId) || comps.find((c) => c.games >= 1500 && !c.hero) || comps[0] || null;
  const whole = (i) => model.items[i] && !model.items[i].component; // la fuente a veces cuela componentes sueltos
  const best = (model.units[id]?.bestItems || []).filter(whole);
  const build = comp ? has(comp).items.filter(whole) : best.slice(0, 3);
  return { comp, build, others: best.filter((i) => !build.includes(i)).slice(0, 5) };
}

// ---------- Qué necesita una comp además de sus campeones ----------
// Emblema clave: se usa en la mitad de las partidas o más; imprescindible, en
// el 80 % o más. Por debajo del 10 %
// no se enseña. Sin detalle descargado solo se conocen los más usados.
export function compNeeds(model, comp, detail) {
  const rows = Object.fromEntries((detail?.itemNames || []).map((i) => [i.itemNames, i]));
  const inBuilds = comp.builds.flatMap((b) => b.items);
  const ids = uniq([...Object.keys(rows), ...Object.keys(comp.itemWeights), ...inBuilds]).filter((i) => model.items[i]?.emblem);
  const board = comp.units.map((id) => ({ id, star: comp.stars.includes(id) ? 3 : 2 }));
  const active = Object.fromEntries(activeTraits(model, board).map((t) => [t.id, t.n]));
  const emblems = ids.map((item) => {
    const rate = rows[item]?.pcnt ?? comp.itemWeights[item] ?? null;
    const holders = [...(rows[item]?.units || [])].sort((a, b) => b.count - a.count).map((u) => u.units);
    const unit = [...holders, comp.builds.find((b) => b.items.includes(item))?.unit].find((u) => comp.units.includes(u)) || null;
    const trait = model.items[item].trait;
    const n = (active[trait] || 0) + 1;
    return { item, rate, unit, trait, key: rate >= 0.5, must: rate >= 0.8, reaches: model.traits[trait]?.levels.some((l) => l.min === n && n > 1) ? n : null };
  }).filter((e) => e.rate === null || e.rate >= 0.1).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0)).slice(0, 4);
  // Los aumentos no traen estadísticas: solo se sabe cuáles van con sus atributos.
  const main = uniq([...emblems.filter((e) => e.key).map((e) => e.trait), ...comp.traits.filter((t) => t.style !== 6 && t.min >= 3).map((t) => t.id)]).slice(0, 2);
  const augments = model.augments.filter((a) => !a.hero && a.traits.some((t) => main.includes(t))).map((a) => a.id);
  return { hero: comp.hero, emblems, augments };
}

// ---------- Colocación ----------
// Casillas 1-7: fila de atrás; 22-28: primera línea.
export function placeUnits(model, unitIds, positioning) {
  const pairs = [];
  for (const u of unitIds) {
    for (const p of positioning?.units?.[u]?.positions || []) pairs.push([u, Number(p.cell.replace('cell_', '')), p.count]);
  }
  pairs.sort((a, b) => b[2] - a[2]);
  const out = {};
  const used = new Set();
  for (const [u, cell] of pairs) {
    if (out[u] || used.has(cell) || !(cell >= 1 && cell <= 28)) continue;
    out[u] = cell;
    used.add(cell);
  }
  for (const u of unitIds) {
    if (out[u]) continue;
    const order = (model.units[u]?.range || 1) > 1 ? [4, 3, 5, 2, 6, 1, 7] : [25, 24, 26, 23, 27, 22, 28];
    const cell = [...order, ...Array.from({ length: 28 }, (_, i) => i + 1)].find((c) => !used.has(c));
    out[u] = cell;
    used.add(cell);
  }
  return out;
}

// ---------- Primeras rondas ----------
export function earlyBoards(model, details, level) {
  const map = new Map();
  for (const comp of model.comps) {
    // Hasta nivel 7 la fuente da tableros de paso; de 8 a 10, tableros finales.
    const rows = level <= 7 ? details[comp.id]?.early_options?.[level] : details[comp.id]?.options?.[level];
    for (const o of rows || []) {
      const ids = uniq(listOf(o.unit_list || o.units_list, '&')).filter((u) => model.units[u]);
      if (ids.length < level - 1) continue;
      const key = [...ids].sort().join('&');
      const e = map.get(key) || { units: ids, count: 0, sum: 0, win: 0, leads: {} };
      e.count += o.count;
      e.sum += o.avg * o.count;
      e.win += (o.win || 0) * o.count;
      e.leads[comp.id] = (e.leads[comp.id] || 0) + o.count;
      map.set(key, e);
    }
  }
  return [...map.values()].map((e) => ({
    units: e.units.sort((a, b) => model.units[a].cost - model.units[b].cost || a.localeCompare(b)),
    count: e.count,
    // Con pocas partidas el dato se acerca a la media general (4,5).
    avg: (e.sum + 4.5 * 150) / (e.count + 150),
    win: e.win / e.count,
    leads: e.leads,
  })).sort((a, b) => a.avg - b.avg);
}

// Evita enseñar el mismo tablero con un solo cambio; suma a dónde lleva.
export function distinctBoards(boards, limit) {
  const out = [];
  for (const b of boards) {
    const twin = out.find((o) => b.units.filter((u) => o.units.includes(u)).length >= o.units.length - 1);
    if (twin) {
      for (const [k, v] of Object.entries(b.leads)) twin.leads[k] = (twin.leads[k] || 0) + v;
    } else if (out.length < limit) out.push({ ...b, leads: { ...b.leads } });
  }
  return out;
}

export const leadComps = (model, board, limit = 4) =>
  Object.entries(board.leads)
    .map(([id, n]) => ({ comp: model.comps.find((c) => c.id === id), n }))
    .filter((x) => x.comp)
    .sort((a, b) => a.comp.avg - b.comp.avg)
    .slice(0, limit)
    .map((x) => x.comp);

// ---------- Objetos ----------
// Reparte los objetos y componentes del jugador entre los builds de la comp.
export function planItems(model, comp, owned) {
  const bag = Object.fromEntries(Object.entries(owned || {}).filter(([, n]) => n > 0));
  const take = (id) => { bag[id] -= 1; if (!bag[id]) delete bag[id]; };
  const wanted = comp.builds.flatMap((b) => b.items.map((item) => ({ unit: b.unit, item })));
  const done = [];
  const craft = [];
  const pending = [];
  for (const w of wanted) {
    if (bag[w.item]) { take(w.item); done.push(w); } else pending.push(w);
  }
  const missing = [];
  for (const w of pending) {
    const r = model.items[w.item]?.recipe;
    const ok = r && (r[0] === r[1] ? bag[r[0]] >= 2 : bag[r[0]] && bag[r[1]]);
    if (ok) { take(r[0]); take(r[1]); craft.push(w); } else missing.push(w);
  }
  // Un componente suelto también vale si es la mitad de algo que falta.
  const half = [];
  for (const w of missing) {
    const part = (model.items[w.item]?.recipe || []).find((c) => bag[c]);
    if (part) { take(part); half.push({ ...w, part }); }
  }
  let extra = 0;
  for (const [id, n] of Object.entries(bag)) {
    if (!model.items[id]?.component && comp.itemWeights[id]) extra += n * Math.min(0.7, comp.itemWeights[id]);
  }
  const worth = (id) => (model.items[id]?.component ? 0.5 : 1);
  const total = Object.entries(owned || {}).reduce((s, [id, n]) => s + worth(id) * n, 0);
  const used = done.length + craft.length + half.length * 0.35 + extra;
  return { done, craft, half, missing, left: bag, fit: total ? Math.min(1, used / total) : 0, total };
}

// ---------- Tienda y tiradas ----------
// Probabilidad de cada coste por hueco de tienda (Set 19, parche 19.2).
// Coinciden Little Buddy Bot, TFTFlow y Esports Tales.
const ODDS = {
  3: [75, 25, 0, 0, 0], 4: [55, 30, 15, 0, 0], 5: [45, 33, 20, 2, 0], 6: [30, 40, 25, 5, 0], 7: [16, 30, 43, 10, 1],
  8: [15, 20, 32, 30, 3], 9: [10, 17, 25, 33, 15], 10: [5, 10, 20, 40, 25],
};
const POOL = { 1: 30, 2: 25, 3: 18, 4: 10, 5: 9 };
const XP = { 3: 6, 4: 10, 5: 20, 6: 36, 7: 60, 8: 68, 9: 68 };
export const ODDS_SET = 'TFTSet19';
export const shopOdds = (level) => ODDS[level] || null;
// Oro máximo para subir un nivel comprando toda la experiencia (4 de oro = 4 XP).
export const goldToLevel = (level) => (XP[level] ? Math.ceil(XP[level] / 4) * 4 : null);

// Copias que hacen falta: 1, 3 o 9 según las estrellas.
export const copiesFor = (star) => 3 ** (star - 1);
export function ownedCopies(units) {
  const m = new Map();
  for (const u of units || []) m.set(u.id, (m.get(u.id) || 0) + copiesFor(u.star || 1));
  return m;
}
export const goalStar = (model, comp, id) => (comp.stars.includes(id) ? 3 : model.units[id].cost >= 5 ? 1 : 2);

// Probabilidad de completar las copias que faltan tirando con ese oro.
// Aproximación: nadie más usa el campeón y solo salen los que no hay que desbloquear.
export function hitChance(model, id, have, need, level, gold) {
  const missing = need - have;
  if (missing <= 0) return 1;
  const cost = model.units[id]?.cost;
  const odds = ODDS[level]?.[cost - 1];
  if (model.set !== ODDS_SET || !odds || !POOL[cost]) return null;
  const budget = gold - missing * cost;
  if (budget < 2) return 0;
  const slots = Math.floor(budget / 2) * 5;
  const pool = POOL[cost];
  const left = pool - have;
  if (left < missing) return 0;
  const kinds = Object.values(model.units).filter((u) => u.playable && u.cost === cost && (!u.unlock || u.id === id)).length;
  // Cada copia comprada deja menos en la bolsa: se usa la media de las que quedan.
  const avgLeft = left - (missing - 1) / 2;
  const p = (odds / 100) * (avgLeft / (kinds * pool - have - (missing - 1) / 2));
  let miss = 0;
  let term = (1 - p) ** slots;
  for (let k = 0; k < missing; k++) { miss += term; term *= ((slots - k) / (k + 1)) * (p / (1 - p)); }
  return Math.max(0, Math.min(1, 1 - miss));
}

// En qué niveles tira de verdad la gente que juega la comp.
export function rollLevels(detail) {
  return Object.entries(detail?.rerolls || {})
    .map(([l, r]) => ({ level: Number(l), rolls: r.matches ? r.rerolls / r.matches : 0, share: r.matches }))
    .filter((r) => r.level >= 4 && r.rolls >= 4 && r.share >= 50)
    .sort((a, b) => a.level - b.level);
}
export function mainRoll(detail) {
  const total = (r) => r.rolls * r.share;
  return rollLevels(detail).sort((a, b) => total(b) - total(a))[0] || null;
}

// Puesto medio del campeón según sus estrellas dentro de la comp.
export function starImpact(detail, id) {
  const u = (detail?.unit_stats || []).find((x) => x.unit === id);
  return Object.fromEntries((u?.tiers || []).filter((t) => t.count >= 100).map((t) => [t.tier, t.avg]));
}

// ---------- Plan B ----------
// Comps con otro carry que aprovechan los mismos objetos y campeones.
export function pivots(model, comp, state, limit = 2) {
  const owned = new Set((state?.units || []).map((u) => u.id));
  const base = comp.builds.flatMap((b) => b.items);
  return model.comps.filter((c) => c.id !== comp.id && !c.hero && c.carry !== comp.carry && c.games >= 1500 && !(c.reroll && state?.level > c.reroll)).map((c) => {
    const units = c.units.filter((u) => comp.units.includes(u) || owned.has(u));
    const pool = [...base];
    const items = [];
    for (const i of c.builds.flatMap((b) => b.items)) { const at = pool.indexOf(i); if (at >= 0) { pool.splice(at, 1); items.push(i); } }
    const total = c.builds.flatMap((b) => b.items).length || 1;
    return { comp: c, units, items, score: (units.length / c.units.length) * 0.5 + (items.length / total) * 0.6 + (4.7 - c.avg) * 0.35 };
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

// ---------- Recomendaciones ----------
// Cuánta información hay para decidir (0 a 1). Un campeón suelto no decide nada.
export function evidence(model, state) {
  const units = [...ownedCopies(state.units)].reduce((s, [id, n]) => s + (0.5 + 0.35 * Math.min(8, n - 1)) * (model.units[id].cost >= 4 ? 1.8 : 1), 0);
  const items = Object.entries(state.items || {}).reduce((s, [id, n]) => s + n * (model.items[id]?.component ? 0.5 : 1), 0);
  return 1 - Math.exp(-(units * 0.22 + items * 0.3));
}

// state: { units: [{id, star}], items: {id: n}, level, hero, extra: { oro } }
export function recommend(model, details, state, limit = 6) {
  const copies = ownedCopies(state.units);
  const ids = [...copies.keys()];
  const known = evidence(model, state);
  const gold = Number.parseInt(state.extra?.oro, 10);
  const hasGold = Number.isFinite(gold);

  return model.comps.map((comp) => {
    const detail = details[comp.id];
    const have = comp.units.filter((u) => copies.has(u));
    const missing = comp.units.filter((u) => !copies.has(u));

    // Avance de los campeones clave (los que llevan objetos) hacia sus estrellas.
    const core = comp.builds.slice(0, 3).map((b, i) => {
      const goal = goalStar(model, comp, b.unit);
      const n = copies.get(b.unit) || 0;
      const need = copiesFor(goal);
      return {
        id: b.unit, goal, copies: n, need, weight: i ? 0.6 : 1, progress: Math.min(1, n / need) ** 0.7,
        impact: starImpact(detail, b.unit),
        chance: hasGold ? hitChance(model, b.unit, n, need, state.level, gold) : null,
        locked: Boolean(model.units[b.unit].unlock && !n),
      };
    });
    const coreW = core.reduce((s, c) => s + c.weight, 0) || 1;
    const coreFit = core.reduce((s, c) => s + c.progress * c.weight, 0) / coreW;
    const boardFit = Math.min(1, have.length / Math.min(comp.units.length, Math.max(4, state.level)));

    let earlyFit = 0;
    if (ids.length && state.level <= 7) {
      for (const L of [Math.max(4, state.level), state.level + 1]) {
        for (const o of detail?.early_options?.[L] || []) {
          const board = listOf(o.unit_list, '&');
          const strong = Math.max(0.6, Math.min(1, (5.2 - o.avg) / 1.2));
          earlyFit = Math.max(earlyFit, (board.filter((u) => copies.has(u)).length / board.length) * strong);
        }
      }
    }
    const lateness = state.level <= 5 ? [0.3, 0.3, 0.4] : state.level <= 6 ? [0.4, 0.35, 0.25] : [0.5, 0.45, 0.05];
    const unitFit = coreFit * lateness[0] + boardFit * lateness[1] + earlyFit * lateness[2];
    const itemPlan = planItems(model, comp, state.items);
    const shrunk = (comp.avg * comp.games + 4.7 * 2000) / (comp.games + 2000);
    const metaFit = Math.max(0, Math.min(1, (5.3 - shrunk) / 1.3));

    // Con poca información manda la fuerza de la comp; con más, lo que tienes.
    const itemsW = itemPlan.total ? 0.4 : 0;
    const unitsW = ids.length ? 0.6 : 0;
    const mine = itemsW + unitsW ? (unitFit * unitsW + itemPlan.fit * itemsW) / (itemsW + unitsW) : 0;
    const trust = known * 0.8;
    let score = metaFit * (1 - trust) + mine * trust;

    const notes = [];
    if (comp.reroll && state.level > comp.reroll) {
      const close = core.some((c) => c.goal === 3 && c.copies >= 6);
      score *= close ? 0.95 : 0.6;
      notes.push({ bad: !close, text: `Se juega con reroll a nivel ${comp.reroll} y ya lo has pasado` });
    }
    const locked = core.filter((c) => c.locked);
    if (locked.length) {
      score *= 0.93;
      notes.push({ bad: true, text: `${locked.map((c) => model.units[c.id].name).join(' y ')} hay que desbloquearlo: ${model.units[locked[0].id].unlock}` });
    }
    for (const e of compNeeds(model, comp, detail).emblems.filter((x) => x.key && !state.items?.[x.item])) {
      const craftable = canCraft(model, e.item, state.items);
      if (!craftable) score *= e.must ? 0.9 : 0.96;
      notes.push({ bad: !craftable, text: craftable ? `Puedes fabricar su ${model.items[e.item].name}` : `${e.must ? 'Casi siempre se juega' : 'Suele jugarse'} con ${model.items[e.item].name} y aún no lo tienes` });
    }
    if (comp.hero) {
      if (state.hero === comp.hero) { score = Math.min(1, score * 1.2 + 0.05); notes.push({ text: `Usa tu aumento «${comp.heroName}»` }); }
      else { score *= 0.4; notes.push({ bad: true, text: `Necesita el aumento «${comp.heroName}»` }); }
    }
    return { comp, score, have, missing, itemPlan, core, unitFit, metaFit, notes };
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

// Camino desde lo que tienes hasta la comp final, nivel a nivel.
export function transitionPlan(model, comp, detail, state) {
  const owned = new Set((state.units || []).map((u) => u.id));
  const size = comp.units.length;
  const steps = [];
  let prev = null;
  for (let L = Math.max(4, state.level || 4); L < size && L <= 7; L++) {
    let best = null;
    for (const o of detail?.early_options?.[L] || []) {
      const ids = listOf(o.unit_list, '&').filter((u) => model.units[u]?.playable);
      if (!ids.length || ids.length > L) continue;
      const base = prev || owned;
      const keep = base.size ? ids.filter((u) => base.has(u)).length / L : 0;
      const target = ids.filter((u) => comp.units.includes(u)).length / L;
      const quality = (5 - (o.avg * o.count + 4.5 * 100) / (o.count + 100)) / 2;
      const score = keep * 1.2 + target * 0.5 + quality;
      if (!best || score > best.score) best = { units: ids, score, win: o.win, avg: o.avg };
    }
    if (!best) continue;
    const from = prev || owned;
    steps.push({ level: L, units: best.units, add: best.units.filter((u) => !from.has(u)), drop: prev ? [...prev].filter((u) => !best.units.includes(u)) : [], win: best.win });
    prev = new Set(best.units);
  }
  const from = prev || owned;
  steps.push({
    level: Math.max(size, Math.min(state.level || 0, 10)), final: true, units: comp.units,
    add: comp.units.filter((u) => !from.has(u)),
    drop: [...from].filter((u) => !comp.units.includes(u)),
  });
  return steps;
}

// Qué cambia en la comp al subir por encima de su tamaño (hasta nivel 10),
// según los tableros con los que ha acabado la gente a ese nivel.
export function lateBoards(model, comp, detail, level, limit = 3) {
  const map = new Map();
  for (const o of detail?.options?.[level] || []) {
    const units = uniq(listOf(o.units_list, '&')).filter((u) => model.units[u]);
    const add = units.filter((u) => !comp.units.includes(u));
    const drop = comp.units.filter((u) => !units.includes(u));
    // Tibbers o el Barón ocupan dos huecos, así que puede faltar una pieza.
    if (units.length < level - 1 || !add.length || drop.length > 2) continue;
    const key = [...units].sort().join('&');
    const e = map.get(key) || { units, add, drop, count: 0, sum: 0 };
    e.count += o.count;
    e.sum += o.avg * o.count;
    map.set(key, e);
  }
  const all = [...map.values()];
  const n = all.reduce((s, b) => s + b.count, 0);
  if (!n) return [];
  // Con pocas partidas, el puesto se acerca a la media del nivel; y se prefiere
  // lo que menos obliga a cambiar.
  const mean = all.reduce((s, b) => s + b.sum, 0) / n;
  const had = new Set(activeTraits(model, comp.units.map((id) => ({ id, star: 2 }))).filter((t) => t.active).map((t) => `${t.id}${t.active.min}`));
  return all.map((b) => ({ ...b, avg: b.sum / b.count, score: (b.sum + mean * 40) / (b.count + 40) + b.drop.length * 0.25 }))
    .sort((a, b) => a.score - b.score).slice(0, limit)
    .map((b) => ({ ...b, gains: activeTraits(model, b.units.map((id) => ({ id, star: 2 }))).filter((t) => t.active && t.active.style !== 6 && !had.has(`${t.id}${t.active.min}`)).map((t) => ({ id: t.id, min: t.active.min, style: t.active.style })) }));
}
// Niveles por encima de la comp de los que hay algo que recomendar.
export const latePlan = (model, comp, detail, limit) =>
  [8, 9, 10].filter((l) => l > comp.units.length).map((level) => ({ level, boards: lateBoards(model, comp, detail, level, limit) })).filter((x) => x.boards.length);

// Códigos cortos para que Claude identifique campeones y objetos sin errores de
// nombre (hay campeones con dos versiones que se llaman igual).
export function shotCodes(model) {
  const units = Object.values(model.units).filter((u) => u.playable).sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  const rank = (i) => (i.component ? 0 : i.recipe ? 1 : i.emblem ? 2 : 3);
  const items = Object.values(model.items).filter((i) => i.component || i.recipe || i.emblem || i.artifact || i.radiant).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { units: units.map((u, n) => ({ code: `C${n + 1}`, id: u.id })), items: items.map((i, n) => ({ code: `O${n + 1}`, id: i.id })) };
}
export const shotLegend = (model, codes) => `Campeones (código: nombre, coste, atributos)\n${codes.units.map(({ code, id }) => { const u = model.units[id]; return `${code}: ${u.name}, ${u.cost}, ${u.traits.map((t) => model.traits[t]?.name).filter(Boolean).join(' / ')}`; }).join('\n')}\n\nObjetos (código: nombre)\n${codes.items.map(({ code, id }) => `${code}: ${model.items[id].name}`).join('\n')}`;
// Pasa a datos de la app lo que Claude ha leído; lo que no existe se descarta y
// lo que no cuadra (código de uno y nombre de otro) queda como dudoso.
export function parseShot(model, codes, raw) {
  const finder = (list, info) => (code, name) => {
    const same = (id) => normalizeText(info[id].name) === normalizeText(name || '');
    const byCode = list.find((x) => x.code === String(code).trim().toUpperCase())?.id;
    if (byCode && (!name || same(byCode))) return { id: byCode, ok: true };
    const byName = list.find((x) => same(x.id))?.id;
    return byName || byCode ? { id: byName || byCode, ok: false } : null;
  };
  const unit = finder(codes.units, model.units);
  const item = finder(codes.items, model.items);
  const units = [];
  const items = [];
  for (const c of raw.campeones || []) {
    const u = unit(c.codigo, c.nombre);
    if (!u) continue;
    const held = (c.objetos || []).map((x) => item(x)?.id).filter(Boolean).slice(0, 3);
    units.push({ id: u.id, star: Math.min(3, Math.max(1, c.estrellas || 1)), items: held, sure: u.ok && c.seguro !== false });
  }
  for (const o of raw.objetos || []) {
    const i = item(o.codigo, o.nombre);
    if (i) items.push({ id: i.id, sure: i.ok && o.seguro !== false });
  }
  const num = (v, max) => { const n = String(v ?? '').match(/^\s*(\d{1,3})\s*$/)?.[1]; return n && Number(n) <= max ? String(Number(n)) : ''; };
  const augs = (raw.aumentos || []).map((n) => model.augments.find((a) => normalizeText(a.name) === normalizeText(n))?.id).filter(Boolean);
  return {
    units, items, augs: uniq(augs), level: raw.nivel >= 1 && raw.nivel <= 10 ? Math.max(3, raw.nivel) : 0,
    ronda: String(raw.ronda || '').match(/^\s*(\d-\d)\s*$/)?.[1] || '', oro: num(raw.oro, 999), vida: num(raw.vida, 100), note: String(raw.aviso || '').trim(),
  };
}

// Los niveles de la fuente llegan como fase-ronda en la que se alcanzan.
export const levelCurve = (detail) =>
  (detail?.levels || []).filter((l) => l.stage && l.round).map((l) => ({ level: Number(l.level), at: `${l.stage}-${l.round}` }));

export const normalizeText = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
