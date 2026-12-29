// Pruebas con datos reales descargados por el servidor local.
// Uso: arranca la app y ejecuta  node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../web/core.js';

const base = process.env.BASE || 'http://127.0.0.1:7719';
const get = (p) => fetch(`${base}/api/data/${p}`).then((r) => { assert.equal(r.status, 200, p); return r.json(); });
const comps = await get('comps');
const lookup = await get(`lookup/${comps.tft_set}/es_es`);
const model = core.buildModel(comps, lookup, await get('units'));
const details = {};
for (const c of model.comps.slice(0, 20)) details[c.id] = await get(`detail/${model.clusterId}/${c.id}`);

test('todas las comps tienen nombre, campeones y builds conocidos', () => {
  assert.ok(model.comps.length > 20);
  for (const c of model.comps) {
    assert.ok(c.name && c.units.length >= 4, c.id);
    for (const b of c.builds) for (const i of b.items) assert.ok(model.items[i], i);
  }
});

test('el código de equipo tiene el formato del juego y se puede volver a leer', () => {
  for (const c of model.comps) {
    const code = core.teamCode(model, c.units);
    assert.match(code, /^02[0-9a-f]{30}TFTSet\d+$/);
    assert.deepEqual(core.parseTeamCode(model, code).units.sort(), [...c.units].sort());
  }
  assert.ok(core.parseTeamCode(model, 'hola').error);
  assert.ok(core.parseTeamCode(model, `02${'0'.repeat(30)}TFTSet1`).error);
});

test('las descripciones no dejan etiquetas sin sustituir', () => {
  const all = [...Object.values(model.items), ...model.augments, ...Object.values(model.traits)];
  assert.equal(all.filter((x) => /<|undefined|NaN/.test(x.desc)).length, 0);
});

test('tener las piezas de una comp la pone primera', () => {
  const comp = model.comps[1];
  const items = {};
  for (const b of comp.builds) for (const i of b.items) items[i] = (items[i] || 0) + 1;
  const r = core.recommend(model, details, { units: comp.units.map((id) => ({ id, star: 2 })), items, level: comp.units.length - 1 });
  assert.equal(r[0].comp.id, comp.id);
  assert.equal(r[0].missing.length, 0);
  assert.ok(r[0].itemPlan.fit > 0.95);
});

test('no gasta el mismo componente dos veces', () => {
  const comp = model.comps[0];
  const recipe = model.items[comp.builds[0].items.find((i) => model.items[i].recipe)].recipe;
  const items = {};
  for (const c of recipe) items[c] = (items[c] || 0) + 1;
  const p = core.planItems(model, comp, items);
  assert.equal(p.craft.length, 1);
  assert.deepEqual(p.left, {});
});

test('la transición sube de nivel y acaba en la comp final', () => {
  for (const comp of model.comps.slice(0, 20)) {
    const steps = core.transitionPlan(model, comp, details[comp.id], { units: [], level: 4 });
    assert.deepEqual(steps.at(-1).units, comp.units);
    for (let i = 1; i < steps.length; i++) assert.ok(steps[i].level > steps[i - 1].level);
  }
});

test('la colocación no repite casilla', () => {
  for (const comp of model.comps.slice(0, 20)) {
    const cells = Object.values(core.placeUnits(model, comp.units, details[comp.id].positioning));
    assert.equal(new Set(cells).size, comp.units.length);
  }
});

test('hay tableros iniciales distintos para cada nivel', () => {
  for (const L of [4, 5, 6]) {
    const b = core.distinctBoards(core.earlyBoards(model, details, L).filter((x) => x.count >= 300), 10);
    assert.ok(b.length >= 3, `nivel ${L}: ${b.length}`);
  }
});

const draven = 'DA_Draven19';
test('un solo campeón no decide: manda la fuerza de la comp', () => {
  const r = core.recommend(model, details, { units: [{ id: draven, star: 1 }], items: {}, level: 4 });
  assert.ok(core.evidence(model, { units: [{ id: draven, star: 1 }], items: {} }) < 0.2);
  assert.equal(r[0].comp.tier, 'S');
});

test('más copias de un carry acercan su comp', () => {
  const comp = model.comps.find((c) => c.stars.includes(c.carry));
  const score = (star) => core.recommend(model, details, { units: [{ id: comp.carry, star }], items: {}, level: comp.reroll }, 99).find((r) => r.comp.id === comp.id).core[0].progress;
  assert.ok(score(3) > score(2) && score(2) > score(1));
});

test('la probabilidad de tirada coincide con una simulación', () => {
  if (model.set !== core.ODDS_SET) return;
  // 3 copias de un coste 4 a nivel 8 con 60 de oro.
  const id = Object.values(model.units).find((u) => u.playable && u.cost === 4 && !u.unlock).id;
  const kinds = Object.values(model.units).filter((u) => u.playable && u.cost === 4 && !u.unlock).length;
  let hits = 0;
  const N = 40000;
  for (let i = 0; i < N; i++) {
    let left = 10; let bag = kinds * 10; let got = 0;
    for (let s = 0; s < 24 * 5 && got < 3; s++) if (Math.random() < 0.3 * (left / bag)) { got++; left--; bag--; }
    if (got === 3) hits++;
  }
  const p = core.hitChance(model, id, 0, 3, 8, 60);
  assert.ok(Math.abs(p - hits / N) < 0.03, `${p} frente a ${hits / N}`);
  assert.equal(core.hitChance(model, id, 3, 3, 8, 0), 1);
  assert.equal(core.hitChance(model, id, 0, 3, 8, 10), 0);
  assert.ok(core.hitChance(model, id, 0, 3, 8, 80) > p);
});

test('el plan B cambia de carry', () => {
  for (const comp of model.comps.slice(0, 20)) for (const p of core.pivots(model, comp, { units: [], level: 6 })) assert.notEqual(p.comp.carry, comp.carry);
});

test('recetas: cada componente enseña lo que fabrica', () => {
  for (const c of Object.values(model.items).filter((i) => i.component)) {
    for (const m of core.craftsWith(model, c.id)) {
      assert.deepEqual([...model.items[m.item].recipe].sort(), [c.id, m.other].sort());
      assert.ok(model.items[m.other]?.component, m.item);
    }
  }
});

test('emblemas: los clave salen también sin el detalle, y nunca los que casi no se usan', () => {
  for (const c of model.comps.slice(0, 20)) {
    const full = core.compNeeds(model, c, details[c.id]).emblems;
    for (const e of full) assert.ok(model.items[e.item].emblem && (e.rate === null || e.rate >= 0.1));
    const quick = core.compNeeds(model, c).emblems.filter((e) => e.key).map((e) => e.item);
    assert.deepEqual(quick, full.filter((e) => e.key).map((e) => e.item), c.name);
  }
});

test('objetos de un campeón: usa la comp indicada y nunca repite ni propone componentes', () => {
  for (const u of Object.values(model.units).filter((x) => x.playable)) {
    const { build, others } = core.unitItems(model, u.id);
    assert.ok(build.length, u.name);
    for (const i of [...build, ...others]) assert.ok(model.items[i] && !model.items[i].component, i);
    assert.ok(!others.some((i) => build.includes(i)));
  }
  for (const c of model.comps) for (const b of c.builds) {
    const whole = b.items.filter((i) => !model.items[i].component);
    if (whole.length) assert.deepEqual(core.unitItems(model, b.unit, c.id).build, whole);
  }
});

test('fabricar un objeto con dos componentes iguales pide dos', () => {
  const twin = Object.values(model.items).find((i) => i.recipe && i.recipe[0] === i.recipe[1]);
  assert.equal(core.canCraft(model, twin.id, { [twin.recipe[0]]: 1 }), false);
  assert.equal(core.canCraft(model, twin.id, { [twin.recipe[0]]: 2 }), true);
});

test('mejoras al subir de nivel: de 8 a 10, con piezas nuevas y sin deshacer la comp', () => {
  let ten = 0;
  for (const c of model.comps.slice(0, 20)) {
    for (const p of core.latePlan(model, c, details[c.id])) {
      assert.ok(p.level > c.units.length && p.level <= 10);
      for (const b of p.boards) {
        assert.ok(b.add.length && b.drop.length <= 2 && b.count >= 3 && b.avg >= 1 && b.avg <= 8);
        assert.ok(b.units.length <= p.level && b.units.length >= p.level - 1);
        assert.deepEqual([...c.units.filter((u) => !b.drop.includes(u)), ...b.add].sort(), [...b.units].sort());
      }
      if (p.level === 10) ten++;
    }
  }
  assert.ok(ten >= 15, `solo ${ten} de 20 comps con recomendación a nivel 10`);
});

test('captura: códigos únicos y lectura que no se cree lo que no existe', () => {
  const codes = core.shotCodes(model);
  const all = [...codes.units, ...codes.items];
  assert.equal(new Set(all.map((x) => x.code)).size, all.length);
  assert.ok(codes.units.length > 50 && codes.items.length > 40);
  const [a, b] = codes.units;
  const it = codes.items[0];
  const r = core.parseShot(model, codes, {
    aviso: ' ', nivel: 12, ronda: '3-2', oro: '44', vida: 'mucha', aumentos: ['No existe', model.augments[0].name],
    campeones: [
      { codigo: a.code, nombre: model.units[a.id].name, estrellas: 2, objetos: [it.code, 'O9999'], seguro: true },
      { codigo: a.code, nombre: model.units[b.id].name, estrellas: 7, objetos: [], seguro: true },
      { codigo: 'C999', nombre: 'Inventado', estrellas: 1, objetos: [], seguro: true },
    ],
    objetos: [{ codigo: it.code, nombre: model.items[it.id].name, seguro: false }],
  });
  assert.deepEqual(r.units, [{ id: a.id, star: 2, items: [it.id], sure: true }, { id: b.id, star: 3, items: [], sure: false }]);
  assert.deepEqual(r.items, [{ id: it.id, sure: false }]);
  assert.deepEqual([r.level, r.ronda, r.oro, r.vida, r.note, r.augs.length], [0, '3-2', '44', '', '', 1]);
});
