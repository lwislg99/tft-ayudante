import * as core from './core.js';

// En el PC, el programa sirve datos e imágenes. En el móvil (web publicada) no
// hay programa: movil.js hace ese papel desde el navegador.
const LOCAL = ['127.0.0.1', 'localhost'].includes(location.hostname) && !new URLSearchParams(location.search).has('movil');
const api = LOCAL ? (path, o) => fetch(path, o) : (await import('./movil.js')).api;
const IMG = LOCAL ? '/img/' : 'https://cdn.metatft.com/file/metatft/';
document.documentElement.classList.toggle('web', !LOCAL);
document.documentElement.classList.toggle('nopip', !('documentPictureInPicture' in window));

const $ = (s, r = document) => r.querySelector(s);
const main = $('#main');
const dialog = $('#dialog');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dec = (n, d = 2) => Number(n).toFixed(d).replace('.', ',');
const pct = (n, d = 0) => `${dec(n * 100, d)} %`;

// ---------- Estado guardado en este equipo ----------
const load = (k, def) => { try { return JSON.parse(localStorage.getItem(k)) ?? def; } catch { return def; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const newGame = () => ({ units: [], items: {}, level: 4, hero: '', extra: {}, augs: [] });
const S = {
  view: load('view', 'comps'),
  lang: load('lang', 'es_es'),
  game: load('game', newGame()),
  board: load('board', {}),
  teams: load('teams', []),
  pin: load('pin', null),
  filter: { q: '', style: '' },
  earlyLevel: 4,
  sel: null,
  search: {},
  open: null,
};
let M = null;
const details = {};
let detailsDone = 0;
let detailsTotal = 0;
let pipWin = null;
let phase = '';

// ---------- Descarga ----------
let staleSince = null;
async function getJSON(path) {
  const r = await api(`/api/data/${path}`);
  if (!r.ok) throw new Error((await r.text()).trim());
  if (r.headers.get('X-Stale')) staleSince = r.headers.get('X-Saved-At');
  return r.json();
}

let run = 0;
async function loadAll(refresh = false) {
  const mine = ++run;
  staleSince = null;
  const suffix = refresh ? '?refresh=1' : '';
  try {
    const comps = await getJSON(`comps${suffix}`);
    const [lookup, units] = await Promise.all([
      getJSON(`lookup/${comps.tft_set}/${S.lang}`),
      getJSON(`units${suffix}`).catch(() => null),
    ]);
    if (mine !== run) return;
    if (!refresh && M && M.updated === comps.updated && M.lang === S.lang) return;
    if (M && M.clusterId !== String(comps.cluster_id)) for (const k of Object.keys(details)) delete details[k];
    M = core.buildModel(comps, lookup, units);
    M.lang = S.lang;
  } catch (e) {
    if (mine !== run) return;
    if (M) return notice(`No se han podido actualizar los datos (${e.message}). Sigues viendo los anteriores.`);
    main.innerHTML = `<div class="loading"><p>No se han podido descargar las comps: ${esc(e.message)}</p><p>Comprueba tu conexión a internet y vuelve a intentarlo.</p><p><button class="btn main" data-act="retry">Reintentar</button></p></div>`;
    return;
  }
  // Lo guardado puede ser de un set anterior: se descarta lo que ya no existe.
  S.game.units = S.game.units.filter((u) => M.units[u.id]);
  for (const id of Object.keys(S.game.items)) if (!M.items[id]) delete S.game.items[id];
  for (const [c, b] of Object.entries(S.board)) if (!M.units[b.id]) delete S.board[c];
  $('#set').textContent = M.set.replace('TFTSet', 'Set ');
  $('#source').textContent = `Datos: MetaTFT, partidas clasificatorias, actualizado ${new Date(M.updated).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })}. `;
  notice(staleSince ? `Sin conexión con la fuente: se muestran los datos guardados el ${new Date(staleSince).toLocaleString('es')}.` : '');
  render();
  loadDetails(mine);
}

async function loadDetails(mine) {
  const queue = M.comps.filter((c) => !details[c.id]);
  detailsTotal = M.comps.length;
  detailsDone = detailsTotal - queue.length;
  const worker = async () => {
    while (queue.length && mine === run) {
      const c = queue.shift();
      try { details[c.id] = await getJSON(`detail/${M.clusterId}/${c.id}`); } catch { /* sin detalle, la comp se sigue viendo */ }
      detailsDone++;
      const p = $('#progress');
      if (p) p.textContent = progressText();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (mine === run && (S.view === 'early' || S.view === 'game')) render();
  if (mine === run) drawPip();
}
const progressText = () => (detailsDone < detailsTotal ? `Descargando transiciones: ${detailsDone} de ${detailsTotal}` : '');
const detailOf = async (id) => (details[id] ??= await getJSON(`detail/${M.clusterId}/${id}`).catch(() => undefined));

// ---------- Piezas visuales ----------
const img = (kind, id, cls, alt) => `<img class="${cls}" src="${IMG}${kind}/${esc(id.toLowerCase())}.png" alt="${esc(alt)}" loading="lazy" draggable="false">`;
const costCls = (u) => `cost${M.units[u]?.cost || 1}`;
const itemImg = (id, size) => `<img class="it" ${size ? `style="--s:${size}px"` : ''} src="${IMG}items/${esc(id.toLowerCase())}.png" alt="${esc(M.items[id]?.name || id)}" data-tip="i:${esc(id)}" loading="lazy" draggable="false">`;
function unit(id, o = {}) {
  const u = M.units[id];
  const tag = o.act ? 'button' : 'span';
  return `<${tag} class="u ${costCls(id)} ${o.cls || ''}" style="--s:${o.size || 48}px" data-tip="u:${esc(id)}${o.comp ? `|${o.comp}` : ''}" ${o.act ? `data-act="${o.act}" data-id="${esc(id)}" ${o.drag ? 'draggable="true"' : ''}` : ''}>
    ${o.star > 1 ? `<span class="st" aria-label="${o.star} estrellas">${'★'.repeat(o.star)}</span>` : ''}${img('champions', id, 'p', u.name)}
    ${o.items ? `<span class="its">${o.items.map((i) => itemImg(i, 17)).join('')}</span>` : ''}
    ${o.noName ? '' : `<span class="nm">${esc(u.name)}</span>`}</${tag}>`;
}
const compUnits = (c, o = {}) => c.units.map((u) => unit(u, {
  size: o.size, noName: o.noName, comp: c.id,
  star: c.stars.includes(u) ? 3 : 0,
  items: c.builds.find((b) => b.unit === u)?.items || [],
  cls: o.owned ? (o.owned.has(u) ? 'have' : 'miss') : '',
})).join('');
const trait = (id, n, style, off) => `<span class="tr s${style || 0} ${off ? 'off' : ''}" data-tip="t:${esc(id)}">${img('traits', id, '', '')}${n} ${esc(M.traits[id].name)}</span>`;
const badge = (t) => `<span class="badge sm t${t}" aria-label="Tier ${t}">${t}</span>`;
const compActs = (c) => `<button class="btn main" data-act="code" data-id="${c.id}">Copiar código</button>`;

function toast(msg) {
  const t = $('#toast');
  // Dentro de un diálogo modal, el aviso tiene que ir dentro para verse.
  (dialog.open ? dialog : document.body).append(t);
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('on'), 2600);
}
function notice(msg) { const n = $('#notice'); n.hidden = !msg; n.textContent = msg; }

async function copy(text, msg, win = window) {
  try { await win.navigator.clipboard.writeText(text); toast(msg); return true; } catch { prompt('Copia este código:', text); return false; }
}
const copyCode = (ids, win) => {
  const n = core.uniq(ids).length;
  return copy(core.teamCode(M, ids), n > 10 ? 'Código copiado (el juego solo admite los 10 primeros)' : 'Código copiado. Pégalo en el planificador de equipo del juego', win);
};

// ---------- Comps ----------
const VIEWS = {};
VIEWS.comps = () => {
  const styles = core.uniq(M.comps.map((c) => c.style)).sort();
  main.innerHTML = `<div class="head"><div><h1>Mejores comps</h1><p>Ordenadas por puesto medio (1 es ganar, 8 es quedar último). Tier S: menos de 4,35. A: menos de 4,50. B: menos de 4,75. C: menos de 5,10.</p></div>
    <div class="row"><label class="sr" for="q">Buscar</label><input id="q" type="search" data-input="comps" placeholder="Campeón, atributo u objeto" value="${esc(S.filter.q)}">
    <label class="sr" for="fs">Estilo</label><select id="fs"><option value="">Todos los estilos</option>${styles.map((s) => `<option ${s === S.filter.style ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div></div>
    <div id="list"></div>`;
  $('#fs').onchange = (e) => { S.filter.style = e.target.value; drawComps(); };
  drawComps();
};
function drawComps() {
  const q = core.normalizeText(S.filter.q);
  const hit = (c) => !q || [c.name, ...c.units.map((u) => M.units[u].name), ...c.traits.map((t) => M.traits[t.id].name), ...c.builds.flatMap((b) => b.items.map((i) => M.items[i]?.name))].some((n) => core.normalizeText(n).includes(q));
  const list = M.comps.filter((c) => (!S.filter.style || c.style === S.filter.style) && hit(c));
  $('#list').innerHTML = core.TIERS.map(([t]) => {
    const cs = list.filter((c) => c.tier === t);
    return cs.length ? `<section class="tier" aria-label="Tier ${t}"><div class="badge t${t}">${t}</div><div>${cs.map(compRow).join('')}</div></section>` : '';
  }).join('') || '<p class="loading">Ninguna comp coincide con la búsqueda.</p>';
}
function compRow(c) {
  const d = c.delta;
  const open = expanded.has(c.id);
  const key = core.compNeeds(M, c).emblems.filter((e) => e.key);
  return `<article class="comp" data-comp="${c.id}"><div class="stack" style="gap:3px"><h3><button data-act="expand" data-id="${c.id}" aria-expanded="${open}">${esc(c.name)}</button></h3>
      <span class="small muted">${esc(c.style)}</span>${c.hero ? `<span class="need">${augImg(c.hero, 24)}Necesita el aumento «${esc(c.heroName)}»</span>` : ''}${key.map((e) => `<span class="need ${e.must ? '' : 'soft'}">${itemImg(e.item, 24)}${e.must ? 'Necesita' : 'Mejor con'} ${esc(M.items[e.item].name)}</span>`).join('')}</div>
    <div class="mid stack" style="gap:7px"><div class="units">${compUnits(c, { size: 56 })}</div><div class="traits">${c.traits.slice(0, 7).map((t) => trait(t.id, t.min, t.style)).join('')}</div></div>
    <div class="stats num"><div><b>${dec(c.avg)}</b><span>puesto medio</span></div><div><b>${pct(c.share, 1)}</b><span>popularidad</span></div>
      <span style="grid-column:1/-1" class="${d < -0.03 ? 'good' : d > 0.03 ? 'bad' : ''}">${d < -0.03 ? 'Mejorando' : d > 0.03 ? 'Empeorando' : 'Estable'} estos días</span></div>
    <div class="acts">${compActs(c)}<button class="btn" data-act="open" data-id="${c.id}">Ver en ventana</button></div>
    <div class="more" ${open ? '' : 'hidden'}>${open ? moreHTML(c) : ''}</div></article>`;
}
// Comps desplegadas en la lista. Pueden estar varias abiertas para compararlas.
const expanded = new Set();
const moreHTML = (c, ready) => `<div class="row"><button class="btn" data-act="toBuilder" data-id="${c.id}">Abrir en el creador</button><button class="btn" data-act="pip" data-id="${c.id}">Ventana flotante</button></div>${guideHTML(c, details[c.id], ready)}`;
async function toggleComp(id) {
  const c = M.comps.find((x) => x.id === id);
  const parts = () => { const row = document.querySelector(`.comp[data-comp="${id}"]`); return row && { btn: row.querySelector('[data-act=expand]'), more: row.querySelector('.more') }; };
  const p = parts();
  if (!c || !p) return;
  const open = !expanded.has(id);
  if (open) expanded.add(id); else expanded.delete(id);
  p.btn.setAttribute('aria-expanded', open);
  p.more.hidden = !open;
  p.more.innerHTML = open ? moreHTML(c) : '';
  if (!open || details[id]) return;
  await detailOf(id);
  const now = parts();
  if (now && expanded.has(id)) now.more.innerHTML = moreHTML(c, true);
}

// ---------- Guía de una comp ----------
const boardHTML = (cells, o = {}) => `<div class="board" ${o.size ? `style="--h:${o.size}px"` : ''}>${[3, 2, 1, 0].map((r) => `<div class="hexrow">${Array.from({ length: 7 }, (_, i) => {
  const cell = r * 7 + i + 1;
  const b = cells[cell];
  const inner = b ? `${b.star > 1 ? `<span class="st">${'★'.repeat(b.star)}</span>` : ''}<span class="shape">${img('champions', b.id, '', M.units[b.id].name)}</span><span class="its">${(b.items || []).map((i2) => itemImg(i2, 19)).join('')}</span>` : '<span class="shape"></span>';
  return o.edit
    ? `<button class="hex ${b ? costCls(b.id) : ''} ${S.sel === cell ? 'sel' : ''}" data-act="hex" data-cell="${cell}" ${b ? `draggable="true" data-tip="u:${b.id}"` : `aria-label="Casilla ${cell}"`}>${inner}</button>`
    : `<span class="hex ${b ? `${costCls(b.id)}" data-tip="u:${b.id}${o.comp ? `|${o.comp}` : ''}` : ''}">${inner}</span>`;
}).join('')}</div>`).join('')}</div>`;
const compBoard = (c, detail) => {
  const place = core.placeUnits(M, c.units, detail?.positioning);
  return Object.fromEntries(Object.entries(place).map(([id, cell]) => [cell, { id, star: c.stars.includes(id) ? 3 : 1, items: [...(c.builds.find((b) => b.unit === id)?.items || [])] }]));
};
const buildsHTML = (c) => c.builds.map((b) => `<div class="row">${unit(b.unit, { size: 38, noName: true, comp: c.id })}<div class="craft">${b.items.map((i) => {
  const r = M.items[i]?.recipe;
  return `<span>${itemImg(i, 30)}${r ? `<span class="muted" style="gap:2px">= ${itemImg(r[0], 20)}${itemImg(r[1], 20)}</span>` : ''}</span>`;
}).join('')}</div></div>`).join('');
const curveHTML = (d) => core.levelCurve(d).map((l) => `<span class="tr" style="padding-left:7px">Nivel ${l.level}: ${l.at}</span>`).join('');
// Qué meter si se sube por encima del tamaño de la comp.
function lateHTML(c, detail, state) {
  const have = new Set((state.units || []).map((u) => u.id));
  const plan = core.latePlan(M, c, detail).filter((p) => p.level >= Math.min(10, state.level || 0));
  if (!detail || c.units.length >= 10) return '';
  const no10 = plan.some((p) => p.level === 10) ? '' : '<p class="small muted">Casi nadie llega a nivel 10 con esta comp: no hay partidas suficientes para recomendarte qué meter.</p>';
  if (!plan.length) return `<h3 style="margin-top:12px">Si subes de nivel</h3>${no10}`;
  const names = (ids) => esc(ids.map((u) => M.units[u].name).join(', '));
  return `<h3 style="margin-top:12px">Si subes de nivel</h3><p class="small muted">Qué añadir a la comp final, según con qué ha acabado mejor la gente.</p><div class="steps">${plan.map((p) => `<div class="step late"><b>Nivel ${p.level}</b><div class="stack" style="gap:9px">${p.boards.map((b) => `<div class="lateopt"><div class="units">${b.add.map((u) => unit(u, { size: 36, noName: true, cls: have.has(u) ? 'have' : '' })).join('')}</div>
      <span class="small"><span class="good">Añade ${names(b.add)}</span>${b.drop.length ? ` <span class="bad">· Quita ${names(b.drop)}</span>` : ''}<br><span class="muted">puesto medio ${dec(b.avg, 1)} · ${b.count.toLocaleString('es')} partidas${b.count < 30 ? ' (pocas)' : ''}${b.gains.length ? ` · activa ${b.gains.slice(0, 2).map((t) => `${t.min} ${esc(M.traits[t.id].name)}`).join(' y ')}` : ''}</span></span>
      <button class="btn small" data-act="codeIds" data-ids="${b.units.join(',')}" aria-label="Copiar código con ${names(b.add)}">Copiar</button></div>`).join('')}</div></div>`).join('')}</div>${no10}`;
}
// Copia un tablero suelto para pegarlo en el planificador de TFT.
const copyIds = (ids, what) => `<button class="btn small copy" data-act="codeIds" data-ids="${ids.join(',')}" aria-label="Copiar código: ${esc(what)}">Copiar</button>`;
function stepsHTML(c, detail, state) {
  const steps = core.transitionPlan(M, c, detail, state);
  return `<div class="steps">${steps.map((s) => `<div class="step"><b>${s.final ? 'Comp final' : `Nivel ${s.level}`}${s.win ? `<br><span class="small muted" style="font-weight:400">gana ${pct(s.win)} de rondas</span>` : ''}</b>
    <div class="stack" style="gap:5px"><div class="units">${s.units.map((u) => unit(u, { size: 38, noName: true, comp: c.id, cls: s.add.includes(u) ? '' : 'have', star: s.final && c.stars.includes(u) ? 3 : 0 })).join('')}</div>
    <div class="stepfoot"><span class="small">${s.add.length ? `<span class="good">Añade ${esc(s.add.map((u) => M.units[u].name).join(', '))}</span>` : 'Ya lo tienes completo'}${s.drop.length ? ` <span class="bad">· Quita ${esc(s.drop.map((u) => M.units[u].name).join(', '))}</span>` : ''}</span>${copyIds(s.units, s.final ? 'comp final' : `nivel ${s.level}`)}</div></div></div>`).join('')}</div>${lateHTML(c, detail, state)}`;
}
const augImg = (id, size) => `<img class="it" style="--s:${size}px" src="${IMG}augments/${esc(id.toLowerCase())}.png" alt="" data-tip="a:${esc(id)}" loading="lazy" draggable="false">`;
// Emblemas y aumentos que pide la comp.
function needsHTML(c, d) {
  const n = core.compNeeds(M, c, d);
  const rows = n.emblems.map((e) => {
    const it = M.items[e.item];
    const how = it.recipe ? `= ${itemImg(it.recipe[0], 20)}${itemImg(it.recipe[1], 20)}` : 'no se fabrica: sale de aumentos o botín';
    const why = [e.unit && `en ${esc(M.units[e.unit].name)}`, e.reaches && `para llegar a ${e.reaches} ${esc(M.traits[e.trait].name)}`, e.rate !== null && `${pct(Math.min(1, e.rate))} de las partidas`].filter(Boolean).join(' · ');
    return `<li>${itemImg(e.item, 30)}<span><b class="${e.must ? 'bad' : ''}">${e.must ? 'Necesita' : e.key ? 'Mejor con' : 'Opcional:'} ${esc(it.name)}</b> <span class="how muted">${how}</span><br><span class="small muted">${why}</span></span></li>`;
  });
  if (c.hero) rows.unshift(`<li>${augImg(c.hero, 30)}<span><b class="bad">Necesita el aumento «${esc(c.heroName)}»</b><br><span class="small muted">Sin él, juega otra comp</span></span></li>`);
  const augs = n.augments.map((id) => M.augments.find((a) => a.id === id));
  return `<h3>Emblemas y aumentos</h3>${rows.length ? `<ul class="needs">${rows.join('')}</ul>` : '<p class="small muted">No depende de ningún emblema ni aumento concreto.</p>'}
    ${augs.length ? `<details><summary>Aumentos de sus atributos (${augs.length})</summary><p class="small muted" style="margin:6px 0">Van con la comp por atributo. No hay estadísticas públicas de cuáles funcionan mejor.</p><div class="craft">${augs.map((a) => `<span data-tip="a:${esc(a.id)}">${augImg(a.id, 24)}${esc(a.name)}</span>`).join('')}</div></details>` : ''}`;
}
const unlocksHTML = (c) => c.units.filter((u) => M.units[u].unlock).map((u) => `<li><b>${esc(M.units[u].name)}</b>: ${esc(M.units[u].unlock)}</li>`).join('');

// Cuerpo de la guía: lo comparten la ventana y el desplegable.
const guideHTML = (c, d, ready) => `<div class="cols"><div class="stack"><h3>Colocación más habitual</h3><p class="small muted">La fila de arriba es la primera línea.</p><div class="boardwrap">${boardHTML(compBoard(c, d), { size: 58, comp: c.id })}</div>
        <h3>Cuándo subir de nivel</h3><div class="traits">${d ? curveHTML(d) : 'Cargando…'}</div>
        ${unlocksHTML(c) ? `<h3>Campeones que hay que desbloquear</h3><ul style="margin:0;padding-left:18px">${unlocksHTML(c)}</ul>` : ''}</div>
      <div class="stack"><h3>Objetos</h3>${buildsHTML(c)}${needsHTML(c, d)}<h3>Cómo llegar</h3>${d ? stepsHTML(c, d, { units: [], level: 4 }) : `<p class="muted">${ready ? 'No hay datos de transición ahora mismo.' : 'Cargando…'}</p>`}</div></div>`;

async function openComp(id) {
  const c = M.comps.find((x) => x.id === id);
  if (!c) return;
  S.open = id;
  const draw = (d, ready) => {
    if (S.open !== id) return;
    dialog.innerHTML = `<div class="dlg"><header>${badge(c.tier)}<h2 id="dlg-title">${esc(c.name)}</h2><span class="muted">${esc(c.style)} · puesto medio ${dec(c.avg)} · ${c.games.toLocaleString('es')} partidas</span><button class="btn close" data-act="close">Cerrar</button></header>
      <div class="row">${compActs(c)}<button class="btn" data-act="toBuilder" data-id="${c.id}">Abrir en el creador</button><button class="btn" data-act="pip" data-id="${c.id}">Ventana flotante</button></div>
      <div class="units">${compUnits(c, { size: 56 })}</div><div class="traits">${c.traits.map((t) => trait(t.id, t.min, t.style)).join('')}</div>
      ${guideHTML(c, d, ready)}</div>`;
  };
  draw(details[id], false);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  if (!details[id]) draw(await detailOf(id), true);
}
dialog.addEventListener('close', () => { S.open = null; hideTip(); });
// Safari aún no entiende closedby="any".
if (!('closedBy' in HTMLDialogElement.prototype)) {
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
}

// ---------- Partida ----------
const playable = () => Object.values(M.units).filter((u) => u.playable && u.id !== 'TFT19_Elise').sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name, 'es'));
const components = () => Object.values(M.items).filter((i) => i.component);
const craftables = () => Object.values(M.items).filter((i) => i.recipe).sort((a, b) => a.name.localeCompare(b.name, 'es'));
const heroes = () => M.comps.filter((c) => c.hero).reduce((m, c) => m.set(c.hero, c.heroName), new Map());

VIEWS.game = () => {
  const G = S.game;
  main.innerHTML = `<div class="game"><aside class="panel side stack"><div class="row"><h2>Tu partida</h2><button class="btn" data-act="pipEntry" style="margin-left:auto">Ventana flotante</button><button class="btn" data-act="newGame">Partida nueva</button></div>
    <div id="shot" class="stack" style="gap:8px">${shotHTML()}</div>
    <div><h3 id="lv">Nivel</h3>${levelHTML()}</div>
    <div class="row" style="align-items:end">${extraField('ronda', 'Ronda', '3-2', 66)}${extraField('oro', 'Oro', '30', 62)}${extraField('vida', 'Vida', '78', 62)}</div>
    <div class="stack" style="gap:6px"><h3>Tus campeones</h3>${ownedHTML()}
      <label class="sr" for="gq">Añadir campeón</label><input id="gq" type="search" data-input="game" placeholder="Escribe un campeón y pulsa Intro" value="${esc(S.search.game || '')}">
      <div id="gpicks">${gamePicks()}</div></div>
    <div class="stack" style="gap:6px"><h3>Tus objetos</h3><p class="small muted">Pulsa para sumar.</p><div class="picks">${components().map((i) => itemPick(i.id, 36)).join('')}</div>
      <details ${S.openItems ? 'open' : ''} id="full"><summary>Objetos completos</summary><div class="picks" style="margin-top:8px">${craftables().map((i) => itemPick(i.id, 32)).join('')}</div></details>${bagHTML()}</div>
    ${heroes().size ? `<div><label for="hero"><h3>Aumento heroico</h3></label><select id="hero"><option value="">Ninguno</option>${[...heroes()].map(([k, n]) => `<option value="${esc(k)}" ${G.hero === k ? 'selected' : ''}>${esc(M.units[k.replace('_HeroAugment', '')]?.name || '')}: ${esc(n)}</option>`).join('')}</select></div>` : ''}
    </aside><section class="stack" id="recs"></section></div>`;
  $('#full').ontoggle = (e) => { S.openItems = e.target.open; };
  if ($('#hero')) $('#hero').onchange = (e) => { G.hero = e.target.value; save('game', G); drawRecs(); };
  drawRecs();
};
const levelHTML = () => `<div class="lvl" role="group" aria-labelledby="lv">${[3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button data-act="level" data-n="${n}" aria-pressed="${S.game.level === n}">${n}</button>`).join('')}</div>`;
const ownedHTML = () => `<div class="owned">${S.game.units.map((u, i) => `<span style="position:relative">${unit(u.id, { size: 44, star: u.star, act: 'star' }).replace('data-id=', `data-i="${i}" data-id=`)}<button class="x" data-act="rmUnit" data-i="${i}" aria-label="Quitar ${esc(M.units[u.id].name)}">×</button></span>`).join('') || '<span class="muted small">Añade los que tengas en mesa y banquillo. Pulsa uno añadido para cambiar sus estrellas.</span>'}</div>`;
const bagHTML = () => {
  const mine = Object.entries(S.game.items).filter(([i]) => M.items[i]);
  return `${mine.length ? `<div class="row small"><span class="muted">Llevas (pulsa para quitar)</span>${mine.map(([i, n]) => `<button class="pick" data-act="rmItem" data-id="${i}" aria-label="Quitar ${esc(M.items[i].name)}">${itemImg(i, 28)}<span class="n">${n}</span></button>`).join('')}</div>` : ''}`;
};
const extraField = (k, label, ph, w) => `<label class="small muted">${label}<br><input type="text" data-extra="${k}" value="${esc(S.game.extra?.[k] || '')}" placeholder="${ph}" style="width:${w}px;color:var(--text)"></label>`;
const itemPick = (id, size) => `<button class="pick" data-act="addItem" data-id="${id}" aria-label="${esc(M.items[id].name)}: ${S.game.items[id] || 0}">${itemImg(id, size)}${S.game.items[id] ? `<span class="n">${S.game.items[id]}</span>` : ''}</button>`;
function gamePicks() {
  const q = core.normalizeText(S.search.game || '');
  return `<div class="picks">${playable().filter((u) => !q || core.normalizeText(u.name).includes(q)).map((u) => unit(u.id, { size: 36, noName: true, act: 'addUnit' })).join('') || '<span class="muted">Ningún campeón se llama así.</span>'}</div>`;
}
function drawRecs() { keepFocus(paintRecs); }
function paintRecs() {
  const G = S.game;
  const empty = !G.units.length && !Object.keys(G.items).length;
  const owned = new Set(G.units.map((u) => u.id));
  const recs = core.recommend(M, details, G, 6);
  let now = '';
  if (owned.size) {
    const boards = core.earlyBoards(M, details, Math.max(4, G.level)).filter((b) => b.count >= (G.level > 7 ? 20 : 150))
      .map((b) => ({ ...b, have: b.units.filter((u) => owned.has(u)).length }))
      .sort((a, b) => b.have - a.have || a.avg - b.avg);
    const top = core.distinctBoards(boards, 3).filter((b) => b.have);
    if (top.length) now = `<div class="panel stack"><h2>Qué poner ahora (nivel ${Math.max(4, G.level)})</h2><div class="steps">${top.map((b) => `<div class="step"><b>${b.have} de ${b.units.length}<br><span class="small muted" style="font-weight:400">${b.win ? `gana ${pct(b.win)} de rondas` : `puesto medio ${dec(b.avg, 1)}`}</span></b><div class="stepfoot"><span class="units">${b.units.map((u) => unit(u, { size: 42, cls: owned.has(u) ? 'have' : 'miss' })).join('')}</span>${copyIds(b.units, `tablero de nivel ${Math.max(4, G.level)}`)}</div></div>`).join('')}</div></div>`;
  }
  $('#recs').innerHTML = `<div id="ai" class="panel stack">${aiHTML()}</div><div class="head" style="margin:0"><div><h1>${empty ? 'Las mejores comps para empezar' : 'A qué puedes transicionar'}</h1><p>${empty ? 'Añade tus campeones y objetos a la izquierda y la lista se adaptará a lo que tienes.' : core.evidence(M, G) < 0.45 ? 'Aún es pronto para decidirte: juega el tablero más fuerte que puedas y guarda componentes. Por ahora pesa más lo buena que es cada comp que lo que llevas.' : 'Según las copias de tus campeones clave, tus objetos, tu nivel y lo fuerte que está cada comp. En verde lo que ya tienes, apagado lo que falta.'}</p></div><span id="progress" class="small muted">${progressText()}</span></div>
    ${now}${recs.map((r, i) => recHTML(r, owned, empty, i === 0)).join('')}`;
}
function recHTML(r, owned, empty, first) {
  const c = r.comp;
  const ip = r.itemPlan;
  const name = (x) => esc(M.items[x.item]?.name || '');
  const holder = (x) => (owned.has(x.unit) ? `para ${esc(M.units[x.unit].name)}` : `guárdalo para ${esc(M.units[x.unit].name)}`);
  return `<article class="rec"><header>${badge(c.tier)}<h2>${esc(c.name)}</h2><span class="muted">${esc(c.style)} · puesto ${dec(c.avg)}</span>${empty ? '' : `<span class="fit">${verdict(r.score, r)}</span>`}</header>
    ${empty ? '' : `<div class="bar"><i style="width:${Math.round(r.score * 100)}%"></i></div>`}
    <div class="units">${compUnits(c, { size: 46, owned: empty ? null : owned })}</div>
    ${empty ? '' : `<ul class="facts">${coreFacts(r).map((f) => `<li>${f}</li>`).join('')}</ul>`}
    ${r.notes.map((n) => `<p class="small ${n.bad ? 'bad' : 'good'}">${esc(n.text)}</p>`).join('')}
    ${ip.craft.length || ip.done.length || ip.half.length ? `<div class="craft">${ip.craft.map((x) => `<span class="good">${itemImg(x.item, 26)}Fabrica ${name(x)} ${holder(x)}</span>`).join('')}${ip.done.map((x) => `<span>${itemImg(x.item, 26)}${holder(x)}</span>`).join('')}${ip.half.slice(0, 3).map((x) => `<span class="muted">${itemImg(x.part, 22)}guárdalo para ${itemImg(x.item, 22)}</span>`).join('')}</div>` : ''}
    <div class="row">${compActs(c)}<button class="btn" data-act="open" data-id="${c.id}">Ver guía</button><button class="btn" data-act="pip" data-id="${c.id}">Ventana flotante</button></div>
    <details ${first && !empty ? 'open' : ''}><summary>Pasos para llegar</summary><div style="margin-top:8px">${details[c.id] ? stepsHTML(c, details[c.id], S.game) : '<span class="muted">Todavía se están descargando los pasos.</span>'}</div></details>
    ${pivotHTML(c)}</article>`;
}
const verdict = (score, r) => (core.evidence(M, S.game) < 0.45 ? 'Posible' : r.unitFit < 0.3 ? 'Fuerte, pero te falta casi todo' : score >= 0.62 ? '<span class="good">Muy buena opción</span>' : score >= 0.48 ? 'Buena opción' : 'Solo si mejora') + ` <span class="small muted num" style="font-weight:400">${r.have.length} de ${r.comp.units.length} campeones</span>`;
function coreFacts(r) {
  const d = details[r.comp.id];
  const out = r.core.map((k) => {
    const im = k.impact;
    const bits = [k.copies >= k.need ? `ya a ${k.goal}★` : `${k.copies} de ${k.need} copias para ${k.goal}★`];
    if (im[k.goal] && im[k.goal - 1]) bits.push(`<span class="muted">puesto medio ${dec(im[k.goal], 1)} a ${k.goal}★ y ${dec(im[k.goal - 1], 1)} a ${k.goal - 1}★</span>`);
    if (k.copies < k.need && k.chance !== null) bits.push(`<span class="muted">tirando todo tu oro, ${k.chance < 0.01 ? 'menos del 1 %' : pct(k.chance)}</span>`);
    return `<b>${esc(M.units[k.id].name)}</b>: ${bits.join(' · ')}`;
  });
  const roll = core.mainRoll(d);
  if (roll) out.push(`Se tira sobre todo a <b>nivel ${roll.level}</b>, unas ${Math.round(roll.rolls)} tiradas de media`);
  return out;
}
const pivotHTML = (c) => {
  const ps = core.pivots(M, c, S.game);
  return ps.length ? `<div class="stack" style="gap:5px"><span class="small muted">Si no te salen las piezas, con lo mismo puedes ir a</span>${ps.map((p) => `<div class="row small">${badge(p.comp.tier)}<button class="btn small" data-act="open" data-id="${p.comp.id}">${esc(p.comp.name)}</button><span class="muted">aprovecha</span>${p.units.slice(0, 5).map((u) => unit(u, { size: 26, noName: true })).join('')}${p.items.slice(0, 5).map((i) => itemImg(i, 22)).join('')}</div>`).join('')}</div>` : '';
};
// La partida se puede apuntar desde la página o desde la ventana flotante.
function setGame() {
  save('game', S.game);
  if (S.view === 'game' && M) drawGame();
  drawPip();
}
function drawGame() {
  const y = $('.side')?.scrollTop || 0;
  const r = $('#recs')?.scrollTop || 0;
  keepFocus(() => VIEWS.game());
  $('.side').scrollTop = y;
  $('#recs').scrollTop = r;
}

// ---------- Captura de pantalla ----------
const SHOT = { busy: false, error: '', found: null, cost: 0, undo: null };
let sheets = null;
const b64 = (canvas, q) => canvas.toDataURL('image/jpeg', q).split(',')[1];
// Lámina con cada retrato y su código, para que Claude compare y no adivine.
async function sheet(kind, list, cols, size) {
  const cv = document.createElement('canvas');
  const [w, h] = [size + 12, size + 28];
  cv.width = cols * w;
  cv.height = Math.ceil(list.length / cols) * h;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = '#000';
  g.font = 'bold 18px sans-serif';
  g.textAlign = 'center';
  await Promise.all(list.map(({ code, id }, n) => new Promise((done) => {
    const [x, y] = [(n % cols) * w, Math.floor(n / cols) * h];
    g.fillText(code, x + w / 2, y + size + 22);
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => { g.drawImage(im, x + 6, y + 4, size, size); done(); };
    im.onerror = done; // sin esa imagen queda su código en la lista
    im.src = `${IMG}${kind}/${id.toLowerCase()}.png${LOCAL ? '' : '?c'}`; // otra URL: la copia sin CORS de la caché no vale
  })));
  return b64(cv, 0.88);
}
async function shrink(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('No se puede abrir esa imagen. Prueba con una captura en PNG o JPG.'); }
  const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height)); // lo máximo que Claude aprovecha
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k);
  cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  bmp.close();
  return b64(cv, 0.92);
}
function drawShot() {
  for (const doc of [document, pipWin && !pipWin.closed ? pipWin.document : null]) { const el = doc?.querySelector('#shot'); if (el) el.innerHTML = shotHTML(); }
}
async function readShots(files) {
  const pics = [...files].filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|heic)$/i.test(f.name)).slice(0, 3);
  if (!pics.length || SHOT.busy || !M) return;
  if (!AI.cfg?.ready) { SHOT.error = 'Para leer capturas, conecta antes tu clave en «Conectar con Claude».'; return drawShot(); }
  Object.assign(SHOT, { busy: true, error: '', found: null, undo: null });
  drawShot();
  try {
    const codes = core.shotCodes(M);
    const key = `${M.set}|${S.lang}`;
    if (sheets?.key !== key) sheets = { key, data: await Promise.all([sheet('champions', codes.units, 12, 100), sheet('items', codes.items, 16, 64)]) };
    const r = await post('/api/ai/read', { text: `${core.shotLegend(M, codes)}\n\nCapturas del jugador:`, sheets: sheets.data, shots: await Promise.all(pics.map(shrink)) });
    if (!r.ok) throw new Error((await r.text()).trim());
    const { answer, cost } = await r.json();
    SHOT.found = core.parseShot(M, codes, answer);
    SHOT.cost = cost;
  } catch (e) { SHOT.error = e.message; }
  SHOT.busy = false;
  drawShot();
}
function shotHTML() {
  const f = SHOT.found;
  const any = f && (f.units.length || f.items.length || f.level || f.oro || f.vida || f.ronda || f.augs.length);
  const facts = f ? [f.level && `Nivel ${f.level}`, f.ronda && `Ronda ${f.ronda}`, f.oro && `${f.oro} de oro`, f.vida && `${f.vida} de vida`].filter(Boolean) : [];
  const chip = (list, x, n, pic, name) => `<button class="btn small ${x.sure ? '' : 'doubt'}" data-act="shotDrop" data-list="${list}" data-n="${n}" aria-label="Quitar ${esc(name)}${x.sure ? '' : ', dudoso'}">${pic}${x.sure ? '' : '¿'}${esc(name)}${x.sure ? '' : '?'}${x.star ? ` <span class="stars">${'★'.repeat(x.star)}</span>` : ''}${(x.items || []).map((i) => itemImg(i, 20)).join('')} ×</button>`;
  return `<label class="btn shotbtn ${SHOT.busy ? 'busy' : ''}">${SHOT.busy ? 'Leyendo tu captura…' : LOCAL && !matchMedia('(pointer: coarse)').matches ? 'Pega una captura (Ctrl+V) o súbela' : 'Subir captura de la partida'}<input type="file" accept="image/*" multiple data-shot ${SHOT.busy ? 'disabled' : ''}></label>
    ${SHOT.error ? `<p class="bad small" role="alert">${esc(SHOT.error)}</p>` : ''}
    ${SHOT.undo ? '<p class="small">Partida rellenada con tu captura. <button class="btn small" data-act="shotUndo">Deshacer</button></p>' : ''}
    ${f ? `<div class="stack found" style="gap:8px"><h3>${any ? 'Esto es lo que he visto' : 'No he podido leer nada'}</h3>${f.note ? `<p class="small need-check">${esc(f.note)}</p>` : ''}
      ${any ? `<p class="small muted">Pulsa lo que esté mal para quitarlo.${[...f.units, ...f.items].some((x) => !x.sure) ? ' Lo que va entre ¿? es dudoso.' : ''}</p>` : ''}
      ${facts.length ? `<p class="small"><b>${facts.join(' · ')}</b></p>` : ''}
      ${f.units.length ? `<div class="chips">${f.units.map((u, n) => chip('units', u, n, img('champions', u.id, '', ''), M.units[u.id].name)).join('')}</div>` : ''}
      ${f.items.length ? `<span class="small muted">Objetos sueltos</span><div class="chips">${f.items.map((i, n) => chip('items', i, n, itemImg(i.id, 24), M.items[i.id].name)).join('')}</div>` : ''}
      ${f.augs.length ? `<p class="small">Aumentos: ${f.augs.map((a) => esc(M.augments.find((x) => x.id === a).name)).join(', ')}</p>` : ''}
      <div class="row">${any ? '<button class="btn main" data-act="shotUse">Usar esto</button><button class="btn" data-act="shotAsk">Usar y pedir consejo</button>' : ''}<button class="btn" data-act="shotClose">Descartar</button></div>
      <p class="small muted">Leerla ha costado unos ${dec(SHOT.cost, 3)} $</p></div>` : ''}`;
}
// Sustituye solo lo que se ha visto: sin objetos en la captura, se quedan los tuyos.
function useShot() {
  const f = SHOT.found;
  const G = S.game;
  const undo = structuredClone(G);
  if (f.units.length) G.units = f.units.map(({ id, star, items }) => ({ id, star, items }));
  const all = [...f.units.flatMap((u) => u.items), ...f.items.map((i) => i.id)];
  if (all.length) G.items = all.reduce((o, i) => ({ ...o, [i]: (o[i] || 0) + 1 }), {});
  if (f.level) G.level = f.level;
  for (const k of ['ronda', 'oro', 'vida']) if (f[k]) (G.extra ||= {})[k] = f[k];
  for (const a of f.augs) { if (a.endsWith('_HeroAugment')) G.hero = a; else if (!(G.augs ||= []).includes(a)) G.augs.push(a); }
  Object.assign(SHOT, { found: null, undo });
  setGame();
}
function bindShots(doc) {
  const take = (e, files) => {
    if (![...(files || [])].some((x) => x.type.startsWith('image/'))) return;
    e.preventDefault();
    if (doc === document && S.view !== 'game') document.querySelector('[data-view=game]').click();
    if (doc !== document && pipTab !== 'entry') { pipTab = 'entry'; drawPip(true); }
    readShots(files);
  };
  doc.addEventListener('paste', (e) => take(e, e.clipboardData?.files));
  doc.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  doc.addEventListener('drop', (e) => take(e, e.dataTransfer?.files));
  doc.addEventListener('change', (e) => { if (e.target.matches?.('[data-shot]')) readShots([...e.target.files]); });
}
bindShots(document);

// ---------- Claude ----------
const AI = { cfg: null, busy: false, setup: false, result: null, error: '' };
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TFT-Ayudante': '1' }, body: JSON.stringify(body) });
async function aiConfig(change) {
  const r = change ? await post('/api/ai/config', change) : await api('/api/ai/config');
  if (!r.ok) throw new Error((await r.text()).trim());
  AI.cfg = await r.json();
}
const QUICK = ['¿Subo de nivel o tiro?', '¿A quién le pongo los objetos?', 'Quiero asegurar top 4', 'Quiero ir a ganar'];
const myAugs = () => [...(S.game.hero ? [S.game.hero] : []), ...(S.game.augs || [])].map((id) => M.augments.find((a) => a.id === id)).filter(Boolean);
function augMatches() {
  const q = core.normalizeText(S.search.aug || '');
  if (q.length < 2) return [];
  const mine = new Set(myAugs().map((a) => a.id));
  const at = (a) => core.normalizeText(a.name).indexOf(q);
  return M.augments.filter((a) => at(a) >= 0 && !mine.has(a.id)).sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name)).slice(0, 8);
}
const augPicks = () => augMatches().map((a) => `<button class="btn small" data-act="addAug" data-id="${esc(a.id)}" data-tip="a:${esc(a.id)}">${augImg(a.id, 24)}${esc(a.name)}</button>`).join('')
  || (core.normalizeText(S.search.aug || '').length > 1 ? '<span class="muted small">Ningún aumento se llama así.</span>' : '');
function aiHTML() {
  const x = (S.game.extra ||= {});
  if (!AI.cfg) return '<h2>Pregunta a Claude</h2>';
  if (!AI.cfg.ready || AI.setup) {
    return `<h2>Conectar con Claude</h2><p>Claude mira tus campeones, objetos, oro y vida y te explica qué opciones tienes. Necesita una clave de la API, que se paga por uso y va aparte de la suscripción de Claude.</p>
      <ol style="margin:0;padding-left:20px"><li>Entra en <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener" style="color:var(--accent)">platform.claude.com</a>, añade saldo y crea una clave.</li><li>Pégala aquí. Se guarda solo en este dispositivo.</li></ol>
      <form id="keyform" class="row"><label class="sr" for="key">Clave de Claude</label><input id="key" type="password" autocomplete="off" placeholder="sk-ant-…" style="flex:1;min-width:200px" class="btn"><button class="btn main">Guardar clave</button>${AI.cfg.saved ? '<button type="button" class="btn" data-act="aiForget">Borrar la clave</button>' : ''}${AI.cfg.ready ? '<button type="button" class="btn" data-act="aiSetup">Volver</button>' : ''}</form>
      ${AI.error ? `<p class="bad">${esc(AI.error)}</p>` : ''}`;
  }
  const r = AI.result;
  return `<div class="row"><h2>Pregunta a Claude</h2><span style="margin-left:auto" class="row"><label class="sr" for="aimodel">Modelo</label><select id="aimodel">${AI.cfg.models.map((m) => `<option value="${m.id}" ${m.id === AI.cfg.model ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select><button class="btn" data-act="aiSetup">Clave</button></span></div>
    ${S.game.units.length ? `<div><h3>Tus estrellas</h3><p class="small muted">Pulsa un campeón para ponerlo a 2★ o 3★.</p><div class="chips">${S.game.units.map((u, i) => `<button class="btn small" data-act="star" data-i="${i}" aria-label="${esc(M.units[u.id].name)}, ${u.star} estrellas. Cambiar">${img('champions', u.id, 'mini', '')}${esc(M.units[u.id].name)} <span class="stars">${'★'.repeat(u.star)}</span></button>`).join('')}</div></div>` : ''}
    <div class="stack" style="gap:6px"><label for="augq"><h3>Aumentos que has cogido</h3></label>
      ${myAugs().length ? `<div class="chips">${myAugs().map((a) => `<button class="btn small" data-act="rmAug" data-id="${esc(a.id)}" data-tip="a:${esc(a.id)}" aria-label="Quitar ${esc(a.name)}">${augImg(a.id, 24)}${esc(a.name)} ×</button>`).join('')}</div>` : ''}
      <input id="augq" type="search" data-input="aug" autocomplete="off" placeholder="Escribe el nombre del aumento" value="${esc(S.search.aug || '')}"><div id="augpicks" class="chips">${augPicks()}</div></div>
    <form id="aiform" class="stack" style="gap:7px"><label for="aitext"><h3>Cuéntale algo a Claude (opcional)</h3></label>
      <textarea id="aitext" data-extra="pregunta" rows="3" maxlength="800" placeholder="Ej.: hay dos jugando Draven, no quiero hacer reroll. ¿Subo a 7 o tiro ahora?">${esc(x.pregunta || '')}</textarea>
      <div class="chips">${QUICK.map((q) => `<button type="button" class="btn small" data-act="quick" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <button class="btn main" ${AI.busy ? 'disabled' : ''}>${AI.busy ? 'Claude está pensando…' : 'Analizar mi partida'}</button></form>
    ${AI.error ? `<p class="bad">${esc(AI.error)}</p>` : ''}
    ${r ? `<p><b>${esc(r.answer.resumen)}</b></p><p><b>Esta ronda:</b> ${esc(r.answer.jugada)}</p><div class="steps">${(r.answer.opciones || []).map((o) => { const c = M.comps.find((k) => k.id === o.comp_id); return c ? `<div class="step" style="grid-template-columns:minmax(0,1fr)"><div class="row">${badge(c.tier)}<h3>${esc(c.name)}</h3><span style="margin-left:auto" class="row">${compActs(c)}<button class="btn" data-act="open" data-id="${c.id}">Ver guía</button><button class="btn" data-act="pip" data-id="${c.id}">Ventana flotante</button></span></div>
      <div class="units">${compUnits(c, { size: 38, noName: true, owned: new Set(S.game.units.map((u) => u.id)) })}</div><p>${esc(o.por_que)}</p><p><b>Objetos:</b> ${esc(o.objetos)}</p><p><b>Tiradas y niveles:</b> ${esc(o.tiradas)}</p><p><b>Transición:</b> ${esc(o.transicion)}</p><p><b>Si no sale:</b> ${esc(o.plan_b)}</p></div>` : ''; }).join('')}</div>
      <p class="small muted">${esc(r.model)} · esta consulta ha costado unos ${dec(r.cost, 3)} $${r.key === aiKey() ? '' : ' · Has cambiado tu partida desde esta respuesta: vuelve a analizar'}</p>` : ''}`;
}
const aiKey = () => JSON.stringify([S.game.units, S.game.items, S.game.level, S.game.hero, S.game.extra, S.game.augs]);
function drawAI() { const el = $('#ai'); if (el) keepFocus(() => { el.innerHTML = aiHTML(); }); }
// Redibujar no debe cortar a quien está escribiendo en el panel de Claude.
function keepFocus(draw) {
  const a = document.activeElement;
  const id = ['augq', 'aitext'].includes(a?.id) ? a.id : '';
  const pos = id && [a.selectionStart, a.selectionEnd];
  draw();
  const el = id && document.getElementById(id);
  if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(...pos); }
}
function aiPayload() {
  const G = S.game;
  const n = (u) => M.units[u].name;
  const it = (i) => M.items[i]?.name || i;
  return {
    jugador: {
      nivel: G.level, campeones: G.units.map((u) => ({ nombre: n(u.id), estrellas: u.star, coste: M.units[u.id].cost, lleva_puesto: u.items?.filter((i) => G.items[i]).map(it) })),
      objetos: Object.entries(G.items).map(([i, c]) => ({ nombre: it(i), cantidad: c })),
      informacion_para_decidir: Math.round(core.evidence(M, G) * 100) / 100,
      aumentos: myAugs().map((a) => ({ nombre: a.name, efecto: a.desc.slice(0, 400), atributos: a.traits.map((t) => M.traits[t]?.name).filter(Boolean), heroico: a.hero || undefined })),
      ...Object.fromEntries(['ronda', 'oro', 'vida'].filter((k) => G.extra?.[k]).map((k) => [k, G.extra[k]])), mensaje: G.extra?.pregunta?.trim() || undefined,
    },
    objetos_que_puede_fabricar: craftables().filter((i) => { const b = { ...G.items }; return i.recipe.every((c) => b[c]-- > 0); }).map((i) => ({ nombre: i.name, receta: i.recipe.map(it), efecto: i.desc.slice(0, 220) })),
    tienda: M.set === core.ODDS_SET ? { porcentaje_por_coste_1_a_5: Object.fromEntries([G.level, G.level + 1, G.level + 2].filter(core.shopOdds).map((l) => [`nivel ${l}`, core.shopOdds(l)])), oro_maximo_para_subir: core.goldToLevel(G.level), copias_por_campeon: 'coste 1: 30, 2: 25, 3: 18, 4: 10, 5: 9' } : undefined,
    comps: core.recommend(M, details, G, 8).map((r) => ({
      id: r.comp.id, nombre: r.comp.name, tier: r.comp.tier, puesto_medio: r.comp.avg, partidas: r.comp.games, estilo: r.comp.style, valoracion: Math.round(r.score * 100) / 100,
      campeones: r.comp.units.map((u) => ({ nombre: n(u), coste: M.units[u].cost, lo_tiene: r.have.includes(u), a_3_estrellas: r.comp.stars.includes(u) || undefined, desbloqueo: M.units[u].unlock || undefined })),
      atributos: r.comp.traits.map((t) => `${t.min} ${M.traits[t.id].name}`),
      objetos: r.comp.builds.map((b) => ({ campeon: n(b.unit), objetos: b.items.map((i) => ({ nombre: it(i), receta: M.items[i]?.recipe?.map(it) })) })),
      puede_fabricar_ya: r.itemPlan.craft.map((x) => `${it(x.item)} para ${n(x.unit)}`),
      aumentos_del_jugador_que_encajan: myAugs().filter((a) => a.id === r.comp.hero || a.traits.some((t) => r.comp.traits.some((x) => x.id === t))).map((a) => a.name),
      avisos: r.notes.map((x) => x.text),
      claves: r.core.map((k) => ({ campeon: n(k.id), copias: k.copies, copias_necesarias: k.need, estrellas_objetivo: k.goal, puesto_medio_por_estrellas: k.impact, probabilidad_gastando_todo_el_oro_ahora: k.chance === null ? undefined : Math.round(k.chance * 100) / 100 })),
      donde_se_tira: core.rollLevels(details[r.comp.id]).map((x) => `nivel ${x.level}: ${Math.round(x.rolls)} tiradas de media`),
      emblemas: core.compNeeds(M, r.comp, details[r.comp.id]).emblems.map((e) => ({ nombre: it(e.item), imprescindible: e.must, porcentaje_de_partidas: e.rate === null ? undefined : Math.round(Math.min(1, e.rate) * 100), en: e.unit ? n(e.unit) : undefined, receta: M.items[e.item].recipe?.map(it) || 'no se fabrica' })),
      mejoras_al_subir_de_nivel: core.latePlan(M, r.comp, details[r.comp.id], 2).map((p) => ({ nivel: p.level, opciones: p.boards.map((b) => ({ entra: b.add.map(n), sale: b.drop.map(n), puesto_medio: Math.round(b.avg * 100) / 100, partidas: b.count })) })),
      planes_b: core.pivots(M, r.comp, G, 3).map((p) => ({ comp: p.comp.name, tier: p.comp.tier, campeones_en_comun: p.units.map(n), objetos_en_comun: p.items.map(it) })),
      niveles: core.levelCurve(details[r.comp.id]).map((l) => `nivel ${l.level} en ${l.at}`),
      camino: core.transitionPlan(M, r.comp, details[r.comp.id], G).map((s) => ({ nivel: s.level, tablero: s.units.map(n), rondas_ganadas: s.win ? Math.round(s.win * 100) / 100 : undefined })),
    })),
  };
}
async function askClaude() {
  if (AI.busy) return;
  if (!S.game.units.length && !Object.keys(S.game.items).length && !myAugs().length && !S.game.extra?.pregunta?.trim()) { AI.error = 'Añade algún campeón, objeto o aumento, o escríbele algo a Claude.'; return drawAI(); }
  AI.busy = true; AI.error = '';
  const key = aiKey();
  drawAI();
  try {
    const r = await post('/api/ai/advice', aiPayload());
    if (!r.ok) throw new Error((await r.text()).trim());
    AI.result = { ...(await r.json()), key };
  } catch (e) { AI.error = e.message; }
  AI.busy = false;
  drawAI();
}
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.id === 'aiform') return askClaude();
  if (e.target.id !== 'keyform') return;
  const key = $('#key').value.trim();
  if (!key) return;
  try { await aiConfig({ key }); AI.setup = false; AI.error = ''; } catch (err) { AI.error = err.message; }
  drawAI();
});
document.addEventListener('change', async (e) => {
  if (e.target.dataset.extra === 'oro') { drawRecs(); return drawPip(); }
  if (e.target.id !== 'aimodel') return;
  try { await aiConfig({ model: e.target.value }); } catch (err) { AI.error = err.message; drawAI(); }
});

// ---------- Early ----------
VIEWS.early = () => {
  main.innerHTML = `<div class="head"><div><h1>Early comps</h1><p>Los tableros con los que mejor acaba la gente que los juega a cada nivel, y las comps a las que llevan.</p></div>
    <div class="row"><span id="progress" class="small muted">${progressText()}</span><div class="lvl" role="group" aria-label="Nivel">${[4, 5, 6, 7].map((n) => `<button data-act="earlyLevel" data-n="${n}" aria-pressed="${S.earlyLevel === n}">${n}</button>`).join('')}</div></div></div>
    <div class="cards">${core.distinctBoards(core.earlyBoards(M, details, S.earlyLevel).filter((b) => b.count >= 250), 24).map((b) => `<article class="card"><div class="units">${b.units.map((u) => unit(u, { size: 46 })).join('')}</div>
      <div class="traits">${core.activeTraits(M, b.units.map((id) => ({ id }))).filter((t) => t.active && t.active.min > 0).slice(0, 5).map((t) => trait(t.id, t.n, t.active.style)).join('')}</div>
      <p class="small num">Puesto medio <b>${dec(b.avg)}</b> · gana <b>${pct(b.win)}</b> de rondas · ${b.count.toLocaleString('es')} partidas</p>
      <div class="stack" style="gap:5px"><span class="small muted">Transiciona a</span>${core.leadComps(M, b, 3).map((c) => `<div class="row" style="flex-wrap:nowrap">${badge(c.tier)}<button class="btn small" style="white-space:normal;text-align:left" data-act="open" data-id="${c.id}">${esc(c.name)}</button></div>`).join('')}</div>
      <div class="row"><button class="btn" data-act="useEarly" data-ids="${b.units.join(',')}">Usar en mi partida</button><button class="btn" data-act="codeIds" data-ids="${b.units.join(',')}">Copiar código</button></div></article>`).join('') || `<p class="loading">${detailsDone < detailsTotal ? 'Descargando tableros…' : 'No hay tableros con partidas suficientes a este nivel.'}</p>`}</div>`;
};

// ---------- Creador ----------
VIEWS.builder = () => {
  const board = Object.values(S.board);
  const sel = S.board[S.sel];
  main.innerHTML = `<div class="head"><div><h1>Creador de equipos</h1><p>Pulsa o arrastra campeones al tablero. Selecciona uno para darle objetos y estrellas. La fila de arriba es la primera línea.</p></div>
    <div class="row"><button class="btn main" data-act="boardCode">Copiar código</button><button class="btn" data-act="import">Pegar código</button><button class="btn" data-act="saveTeam">Guardar equipo</button><button class="btn" data-act="clearBoard">Vaciar</button></div></div>
    <div class="build"><div class="stack"><div class="row" style="align-items:start;gap:20px"><div class="boardwrap">${boardHTML(S.board, { edit: true, size: 68 })}</div>
      <div class="stack" style="gap:5px"><h3>${board.length} campeones</h3>${core.activeTraits(M, board).map((t) => trait(t.id, `${t.n}${t.next ? `/${t.next.min}` : ''}`, t.active?.style, !t.active)).join('') || '<span class="muted small">Aquí verás los atributos.</span>'}</div></div>
      ${sel ? `<div class="panel row">${unit(sel.id, { size: 44, noName: true })}<b>${esc(M.units[sel.id].name)}</b><button class="btn" data-act="bStar">${'★'.repeat(sel.star || 1)} Cambiar estrellas</button>${(sel.items || []).map((i, n) => `<button class="pick" data-act="bRmItem" data-n="${n}" aria-label="Quitar ${esc(M.items[i]?.name)}">${itemImg(i, 34)}</button>`).join('')}<button class="btn" data-act="bRm">Quitar del tablero</button></div>` : ''}
      <div class="panel stack"><label for="bq"><h3>Campeones</h3></label><input id="bq" type="search" data-input="builder" placeholder="Buscar por nombre o atributo" value="${esc(S.search.builder || '')}"><div id="bpicks">${builderPicks()}</div></div></div>
    <div class="stack"><div class="panel stack"><h3>Objetos${sel ? ` para ${esc(M.units[sel.id].name)}` : ''}</h3>${sel ? '' : '<p class="small muted">Selecciona antes un campeón del tablero.</p>'}
      ${sel && M.units[sel.id].bestItems.length ? `<span class="small muted">Los que mejor le van</span><div class="picks">${M.units[sel.id].bestItems.filter((i) => !M.items[i]?.component).slice(0, 8).map((i) => bItem(i)).join('')}</div><span class="small muted">Todos</span>` : ''}
      <div class="picks">${craftables().map((i) => bItem(i.id)).join('')}</div>
      <details ${S.openArt ? 'open' : ''} id="art"><summary>Artefactos, emblemas y radiantes</summary><div class="picks" style="margin-top:8px">${Object.values(M.items).filter((i) => !i.recipe && (i.artifact || i.emblem || i.radiant)).map((i) => bItem(i.id)).join('')}</div></details></div>
      <div class="panel stack"><h3>Equipos guardados</h3>${S.teams.map((t, i) => `<div class="row"><button class="btn" data-act="loadTeam" data-i="${i}">${esc(t.name)}</button><button class="btn" data-act="rmTeam" data-i="${i}" aria-label="Borrar ${esc(t.name)}">Borrar</button></div>`).join('') || '<span class="small muted">Todavía no has guardado ninguno.</span>'}</div></div></div>`;
  $('#art').ontoggle = (e) => { S.openArt = e.target.open; };
};
const bItem = (id) => `<button class="pick" data-act="bItem" data-id="${id}">${itemImg(id, 34)}</button>`;
function builderPicks() {
  const q = core.normalizeText(S.search.builder || '');
  return `<div class="picks">${playable().filter((u) => !q || [u.name, ...u.traits.map((t) => M.traits[t]?.name || '')].some((n) => core.normalizeText(n).includes(q))).map((u) => unit(u.id, { size: 44, act: 'bAdd', drag: true })).join('') || '<span class="muted">Sin resultados.</span>'}</div>`;
}
function setBoard() { save('board', S.board); VIEWS.builder(); hideTip(); }
function addToBoard(id, cell) {
  if (!cell) {
    const order = M.units[id].range > 1 ? [4, 3, 5, 2, 6, 1, 7, 11, 10, 12, 9, 13, 8, 14] : [25, 24, 26, 23, 27, 22, 28, 18, 17, 19, 16, 20, 15, 21];
    cell = [...order, ...Array.from({ length: 28 }, (_, i) => i + 1)].find((c) => !S.board[c]);
    if (!cell) return toast('El tablero está lleno');
  }
  S.board[cell] = { id, star: 1, items: [] };
  S.sel = cell;
  setBoard();
}

// ---------- Campeones, objetos y aumentos ----------
const listView = (title, text, key, placeholder, extra = '') => `<div class="head"><div><h1>${title}</h1><p>${text}</p></div><div class="row">${extra}<label class="sr" for="lq">Buscar</label><input id="lq" type="search" data-input="${key}" placeholder="${placeholder}" value="${esc(S.search[key] || '')}"></div></div><div id="list"></div>`;
VIEWS.units = () => {
  main.innerHTML = listView('Campeones', 'Con los objetos que mejor funcionan en cada uno y cómo desbloquear los que lo necesitan.', 'units', 'Nombre o atributo');
  drawUnits();
};
function drawUnits() {
  const q = core.normalizeText(S.search.units || '');
  $('#list').innerHTML = `<div class="cards">${playable().filter((u) => !q || [u.name, ...u.traits.map((t) => M.traits[t]?.name || '')].some((n) => core.normalizeText(n).includes(q))).map((u) => {
    const comps = M.comps.filter((c) => c.units.includes(u.id)).slice(0, 2);
    return `<article class="card"><div class="row" style="flex-wrap:nowrap">${unit(u.id, { size: 52, noName: true })}<div><h3>${esc(u.name)} <span class="muted">coste ${u.cost}</span></h3><div class="traits">${u.traits.filter((t) => M.traits[t]).map((t) => trait(t, '', 0)).join('')}</div></div></div>
      ${u.bestItems.length ? `<div class="row">${u.bestItems.filter((i) => M.items[i] && !M.items[i].component).slice(0, 7).map((i) => itemImg(i, 30)).join('')}</div>` : ''}
      ${u.unlock ? `<p class="small">Se desbloquea: ${esc(u.unlock)}</p>` : ''}${comps.length ? `<div class="row small">${comps.map((c) => `<button class="btn small" data-act="open" data-id="${c.id}">${c.tier} · ${esc(c.name)}</button>`).join('')}</div>` : ''}</article>`;
  }).join('')}</div>`;
}
VIEWS.items = () => {
  main.innerHTML = listView('Objetos', 'Cruza dos componentes para ver qué sale. Debajo, qué hace cada objeto y en qué comps se usa.', 'items', 'Nombre del objeto');
  drawItems();
};
function drawItems() {
  const q = core.normalizeText(S.search.items || '');
  const comps = components();
  const make = (a, b) => craftables().find((i) => (i.recipe[0] === a && i.recipe[1] === b) || (i.recipe[0] === b && i.recipe[1] === a));
  const grid = q ? '' : `<div class="panel table" style="margin-bottom:16px"><table><tr><td></td>${comps.map((c) => `<th scope="col">${itemImg(c.id, 38)}</th>`).join('')}</tr>${comps.map((r) => `<tr><th scope="row">${itemImg(r.id, 38)}</th>${comps.map((c) => { const i = make(r.id, c.id); return `<td>${i ? itemImg(i.id, 38) : ''}</td>`; }).join('')}</tr>`).join('')}</table></div>`;
  $('#list').innerHTML = `${grid}<div class="cards">${Object.values(M.items).filter((i) => !i.component && i.desc && (i.recipe || i.artifact || i.emblem || i.radiant) && (!q || core.normalizeText(i.name).includes(q))).sort((a, b) => Boolean(b.recipe) - Boolean(a.recipe)).map((i) => {
    const used = M.comps.filter((c) => c.builds.some((b) => b.items.includes(i.id))).slice(0, 2);
    return `<article class="card"><div class="row">${itemImg(i.id, 40)}<h3>${esc(i.name)}</h3>${i.recipe ? `<span>${itemImg(i.recipe[0], 24)} ${itemImg(i.recipe[1], 24)}</span>` : ''}</div><p class="small pre">${esc(i.desc)}</p>${used.length ? `<div class="row">${used.map((c) => `<button class="btn small" data-act="open" data-id="${c.id}">${c.tier} · ${esc(c.name)}</button>`).join('')}</div>` : ''}</article>`;
  }).join('') || '<p class="muted">Sin resultados.</p>'}</div>`;
}
const RAR = { Silver: 'Plata', Gold: 'Oro', Prismatic: 'Prismático' };
VIEWS.augments = () => {
  main.innerHTML = listView('Aumentos', 'Qué hace cada aumento. La fuente no publica estadísticas de aumentos, así que aquí no hay tiers.', 'augments', 'Nombre o efecto',
    `<label class="sr" for="rar">Rareza</label><select id="rar"><option value="">Todas las rarezas</option>${Object.entries(RAR).map(([k, v]) => `<option value="${k}" ${S.rar === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`);
  $('#rar').onchange = (e) => { S.rar = e.target.value; drawAugments(); };
  drawAugments();
};
function drawAugments() {
  const q = core.normalizeText(S.search.augments || '');
  $('#list').innerHTML = `<div class="cards">${M.augments.filter((a) => (!S.rar || a.rarity === S.rar) && (!q || core.normalizeText(a.name + a.desc).includes(q))).map((a) => `<article class="card"><div class="row" style="flex-wrap:nowrap">${img('augments', a.id, 'it', '').replace('class="it"', 'class="it" style="--s:44px"')}<div><h3>${esc(a.name)}</h3><span class="small muted">${RAR[a.rarity] || ''}${a.rounds.length ? ` · ronda ${a.rounds.join(', ')}` : ''}</span></div></div><p class="small pre">${esc(a.desc)}</p></article>`).join('') || '<p class="muted">Sin resultados.</p>'}</div>`;
}

// ---------- Ventana flotante (siempre encima) ----------
// Dos pestañas: «Apuntar» (la partida) y «Guía» (la comp fijada).
let pipTab = 'entry';
const PIP_ACTS = new Set(['code', 'pip', 'pipTab', 'level', 'addUnit', 'star', 'rmUnit', 'addItem', 'rmItem', 'codeIds', 'shotDrop', 'shotUse', 'shotAsk', 'shotClose', 'shotUndo']);
async function openPip(tab, id) {
  pipTab = tab;
  if (id) { S.pin = id; save('pin', id); }
  if (!pipWin || pipWin.closed) {
    if (!('documentPictureInPicture' in window)) return toast('La ventana flotante necesita Chrome o Edge');
    try { pipWin = await documentPictureInPicture.requestWindow({ width: 440, height: 680 }); } catch { return toast('El navegador no ha dejado abrir la ventana flotante'); }
    setupPip(pipWin.document);
  }
  drawPip(true);
  if (tab === 'guide' && S.pin && !details[S.pin]) { await detailOf(S.pin); drawPip(); }
}
function setupPip(doc) {
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('style.css', location.href);
  // Las imágenes usan rutas relativas al servidor local.
  const base = doc.createElement('base');
  base.href = `${location.origin}/`;
  doc.head.append(base, link);
  doc.documentElement.lang = 'es';
  doc.title = 'TFT Ayudante';
  doc.body.className = 'pip';
  doc.body.innerHTML = '<div id="proot"></div><div id="tip" popover="manual" role="tooltip"></div>';
  bindTips(doc);
  bindShots(doc);
  doc.addEventListener('contextmenu', onContext);
  doc.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !PIP_ACTS.has(b.dataset.act)) return;
    if (!b.dataset.act.startsWith('code')) return ACTS[b.dataset.act](b.dataset);
    copyCode(b.dataset.ids?.split(',') || M.comps.find((c) => c.id === b.dataset.id).units, pipWin).then((ok) => { if (ok) b.textContent = 'Copiado'; });
  });
  doc.addEventListener('input', (e) => {
    const k = e.target.dataset.extra;
    if (k) { (S.game.extra ||= {})[k] = e.target.value; save('game', S.game); }
    if (e.target.id === 'pq') { pipQuery = e.target.value; doc.querySelector('#ppicks').innerHTML = pipPicks(); }
  });
  doc.addEventListener('change', (e) => {
    if (!e.target.dataset.extra) return;
    // Solo la lista de abajo: rehacer todo se comería el clic que ha quitado el foco.
    doc.querySelector('#precs').innerHTML = pipRecs();
    if (S.view === 'game') drawGame();
  });
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.id !== 'pq' || !pipQuery) return;
    const first = doc.querySelector('#ppicks [data-act]');
    if (!first) return;
    pipQuery = '';
    ACTS.addUnit(first.dataset);
  });
}
let pipQuery = '';
function pipPicks() {
  const q = core.normalizeText(pipQuery);
  return playable().filter((u) => !q || core.normalizeText(u.name).includes(q)).map((u) => unit(u.id, { size: 34, noName: true, act: 'addUnit' })).join('') || '<span class="muted small">Ningún campeón se llama así.</span>';
}
function pipEntryHTML() {
  return `<div id="shot" class="stack" style="gap:8px">${shotHTML()}</div>${levelHTML()}<div class="row" style="align-items:end">${extraField('ronda', 'Ronda', '3-2', 62)}${extraField('oro', 'Oro', '30', 58)}${extraField('vida', 'Vida', '78', 58)}</div>
    ${ownedHTML()}
    <label class="sr" for="pq">Añadir campeón</label><input id="pq" type="search" placeholder="Escribe un campeón y pulsa Intro" value="${esc(pipQuery)}" autocomplete="off">
    <div id="ppicks" class="picks">${pipPicks()}</div>
    <div class="picks">${components().map((i) => itemPick(i.id, 34)).join('')}</div>
    <details id="pfull" ${pipFull ? 'open' : ''}><summary>Objetos completos</summary><div class="picks" style="margin-top:6px">${craftables().map((i) => itemPick(i.id, 28)).join('')}</div></details>
    ${bagHTML()}
    <div id="precs" class="stack">${pipRecs()}</div>`;
}
let pipFull = false;
function pipRecs() {
  const G = S.game;
  const owned = new Set(G.units.map((u) => u.id));
  if (!owned.size && !Object.keys(G.items).length) return '<p class="small muted">Apunta lo que tienes y aquí saldrá a qué comps puedes ir.</p>';
  const board = core.earlyBoards(M, details, Math.max(4, G.level)).filter((b) => b.count >= (G.level > 7 ? 20 : 150))
    .map((b) => ({ ...b, have: b.units.filter((u) => owned.has(u)).length })).sort((a, b) => b.have - a.have || a.avg - b.avg)[0];
  return `${board?.have ? `<h3>Qué poner ahora</h3><div class="units">${board.units.map((u) => unit(u, { size: 38, noName: true, cls: owned.has(u) ? 'have' : 'miss' })).join('')}</div>` : ''}
    <h3>A qué puedes ir</h3>${core.recommend(M, details, G, 4).map((r) => {
      const c = r.comp;
      const warn = r.notes.find((n) => n.bad);
      return `<article class="prec"><div class="row">${badge(c.tier)}<b>${esc(c.name)}</b><button class="btn small" data-act="pip" data-id="${c.id}" style="margin-left:auto">Ver guía</button></div>
        <span class="small">${verdict(r.score, r)}</span><div class="units">${compUnits(c, { size: 34, noName: true, owned })}</div>
        ${r.itemPlan.craft.length ? `<div class="craft">${r.itemPlan.craft.slice(0, 2).map((x) => `<span class="good">${itemImg(x.item, 22)}Fabrica ${esc(M.items[x.item].name)} para ${esc(M.units[x.unit].name)}</span>`).join('')}</div>` : ''}
        ${warn ? `<span class="small bad">${esc(warn.text)}</span>` : ''}</article>`;
    }).join('')}`;
}
function pipGuideHTML() {
  const c = M.comps.find((x) => x.id === S.pin);
  if (!c) return '<p class="muted">Elige una comp con «Ver guía» en la pestaña Apuntar.</p>';
  const d = details[c.id];
  return `<div class="row">${badge(c.tier)}<h2>${esc(c.name)}</h2></div><div class="row"><span class="muted small">${esc(c.style)}</span>${compActs(c)}</div>
    <div class="units">${compUnits(c, { size: 44 })}</div><div class="traits">${curveHTML(d)}</div>${buildsHTML(c)}${needsHTML(c, d)}${boardHTML(compBoard(c, d), { size: 50, comp: c.id })}${d ? stepsHTML(c, d, S.game) : ''}`;
}
// Redibuja sin perder el foco del buscador ni la posición; «top» vuelve arriba.
function drawPip(top) {
  if (!pipWin || pipWin.closed || !M) return;
  const doc = pipWin.document;
  const at = (sel) => doc.querySelector(sel)?.scrollTop || 0;
  const [y, py, focus] = [pipWin.scrollY, at('#ppicks'), doc.activeElement?.id];
  hideTip(doc);
  const tab = (id, name) => `<button data-act="pipTab" data-tab="${id}" aria-pressed="${pipTab === id}">${name}</button>`;
  doc.querySelector('#proot').innerHTML = `<div class="ptabs">${tab('entry', 'Apuntar')}${tab('guide', 'Guía')}</div>${pipTab === 'guide' ? pipGuideHTML() : pipEntryHTML()}`;
  const full = doc.querySelector('#pfull');
  if (full) full.ontoggle = () => { pipFull = full.open; };
  if (focus === 'pq') doc.querySelector('#pq')?.focus({ preventScroll: true });
  const picks = doc.querySelector('#ppicks');
  if (picks) picks.scrollTop = py;
  pipWin.scrollTo(0, top === true ? 0 : y);
}

// ---------- Información al pasar el ratón ----------
function tipHTML(key) {
  const kind = key[0];
  const id = key.slice(2);
  if (kind === 'u') {
    const [uid, compId] = id.split('|');
    const u = M.units[uid];
    const it = core.unitItems(M, uid, compId);
    const line = (i) => {
      const r = M.items[i]?.recipe;
      return `<span>${itemImg(i, 26)}${esc(M.items[i]?.name)}${r ? `<span class="muted">= ${itemImg(r[0], 18)}${itemImg(r[1], 18)}</span>` : ''}${core.canCraft(M, i, S.game.items) ? '<span class="good">puedes fabricarlo</span>' : ''}</span>`;
    };
    return `<b>${esc(u.name)}</b> <span class="muted">coste ${u.cost}</span><div class="muted">${u.traits.map((t) => esc(M.traits[t]?.name || '')).filter(Boolean).join(' · ')}</div>${u.unlock ? `<div>Se desbloquea: ${esc(u.unlock)}</div>` : ''}
      ${it.build.length ? `<div class="makes"><span class="muted">Mejores objetos${it.comp ? ` (en ${esc(it.comp.name)})` : ''}</span>${it.build.map(line).join('')}</div>` : ''}
      ${it.others.length ? `<div class="makes"><span class="muted">También le van bien</span><span>${it.others.map((i) => itemImg(i, 26)).join('')}</span></div>` : ''}
      ${u.ability ? `<div class="pre ability"><b>${esc(u.ability.name)}</b>\n${esc(u.ability.desc.length > 260 ? `${u.ability.desc.slice(0, 260).trimEnd()}…` : u.ability.desc)}</div>` : ''}`;
  }
  if (kind === 'i') {
    const i = M.items[id];
    if (!i) return '';
    const pic = (x) => itemImg(x, 24);
    const makes = i.component ? core.craftsWith(M, id) : [];
    return `<div class="tiphead">${pic(id)}<b>${esc(i.name)}</b></div>
      ${i.recipe ? `<div class="recipe"><span class="muted">Se crea con</span>${i.recipe.map((r) => `<span>${pic(r)}${esc(M.items[r]?.name)}</span>`).join('<span class="muted">+</span>')}</div>` : i.component ? '' : '<div class="muted">No se fabrica con componentes.</div>'}
      ${i.desc ? `<div class="pre">${esc(i.desc)}</div>` : ''}
      ${makes.length ? `<div class="makes"><span class="muted">Sirve para fabricar</span>${makes.map((m) => `<span>+ ${pic(m.other)} = ${pic(m.item)}${esc(M.items[m.item].name)}</span>`).join('')}</div>` : ''}`;
  }
  if (kind === 'a') {
    const a = M.augments.find((x) => x.id === id);
    return a ? `<b>${esc(a.name)}</b><div class="pre">${esc(a.desc)}</div>` : '';
  }
  const t = M.traits[id];
  return `<b>${esc(t.name)}</b><div class="pre">${esc(t.desc)}</div>${t.levels.map((l) => (l.desc ? `<div>${esc(l.desc)}</div>` : '')).join('')}`;
}
function showTip(el) {
  const doc = el.ownerDocument;
  const tip = doc.querySelector('#tip');
  if (!M || !tip?.showPopover) return;
  const html = tipHTML(el.dataset.tip);
  if (!html) return;
  tip.innerHTML = html;
  // Se cierra y se reabre para quedar por encima de un diálogo abierto.
  hideTip(doc);
  tip.showPopover();
  const { innerWidth: w, innerHeight: h } = doc.defaultView;
  const r = el.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(w - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
  // Encima o debajo; si no cabe en ninguno, a un lado para no tapar lo señalado.
  if (r.top - t.height - 8 > 8) tip.style.top = `${r.top - t.height - 8}px`;
  else if (r.bottom + 8 + t.height < h) tip.style.top = `${r.bottom + 8}px`;
  else {
    tip.style.top = `${Math.max(8, Math.min(h - t.height - 8, r.top))}px`;
    if (r.right + 8 + t.width < w) tip.style.left = `${r.right + 8}px`;
    else if (r.left - 8 - t.width > 0) tip.style.left = `${r.left - 8 - t.width}px`;
  }
}
function hideTip(doc = document) { const tip = doc.querySelector('#tip'); if (tip?.matches(':popover-open')) tip.hidePopover(); }
let touching = false;
function bindTips(doc) {
  const hide = () => hideTip(doc);
  // Pantalla táctil: tocar enseña la ficha; en los botones, mantener pulsado.
  let timer = 0;
  let held = false;
  let from = null;
  const stop = () => clearTimeout(timer);
  doc.addEventListener('pointerdown', (e) => {
    touching = e.pointerType === 'touch';
    held = false;
    stop();
    const el = touching && e.target.closest?.('[data-tip]');
    if (!el || !e.target.closest('[data-act]')) return;
    from = [e.clientX, e.clientY];
    timer = setTimeout(() => { held = true; showTip(el); }, 420);
  });
  doc.addEventListener('pointermove', (e) => { if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) stop(); });
  for (const t of ['pointerup', 'pointercancel']) doc.addEventListener(t, stop);
  doc.addEventListener('click', (e) => {
    if (!touching) return;
    const el = e.target.closest('[data-tip]');
    const show = el && !e.target.closest('[data-act]');
    if (!held && !show) return hide();
    e.preventDefault();
    e.stopPropagation();
    if (show) showTip(el);
    held = false;
  }, true);
  doc.addEventListener('pointerover', (e) => { if (e.pointerType === 'touch') return; const el = e.target.closest?.('[data-tip]'); if (el) showTip(el); else hide(); });
  doc.documentElement.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') hide(); });
  doc.addEventListener('focusin', (e) => { const el = e.target.closest?.('[data-tip]') || e.target.querySelector?.(':scope > [data-tip]'); if (el && e.target.matches(':focus-visible')) showTip(el); });
  doc.addEventListener('focusout', hide);
  doc.addEventListener('scroll', hide, true);
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
}
bindTips(document);

// ---------- Acciones ----------
const ACTS = {
  retry: () => { main.innerHTML = '<p class="loading">Descargando las comps del meta…</p>'; loadAll(); },
  open: (d) => openComp(d.id),
  expand: (d) => toggleComp(d.id),
  close: () => dialog.close(),
  code: (d) => copyCode(M.comps.find((c) => c.id === d.id).units),
  codeIds: (d) => copyCode(d.ids.split(',')),
  pip: (d) => openPip('guide', d.id),
  pipEntry: () => openPip('entry'),
  pipTab: (d) => { pipTab = d.tab; drawPip(true); },
  toBuilder: async (d) => {
    const c = M.comps.find((x) => x.id === d.id);
    if (Object.keys(S.board).length && !confirm('Se reemplazará el equipo que tienes en el creador. ¿Continuar?')) return;
    S.board = compBoard(c, await detailOf(c.id));
    S.sel = null;
    save('board', S.board);
    dialog.close();
    go('builder');
  },
  aiSetup: () => { AI.setup = !AI.setup; AI.error = ''; drawAI(); },
  aiForget: async () => { if (!confirm('¿Borrar la clave de Claude de este dispositivo?')) return; try { await aiConfig({ key: '' }); } catch (e) { AI.error = e.message; } drawAI(); },
  // Partida
  shotDrop: (d) => { SHOT.found[d.list].splice(d.n, 1); drawShot(); },
  shotUse: () => useShot(),
  shotAsk: () => {
    useShot();
    if (S.view !== 'game') document.querySelector('[data-view=game]').click();
    askClaude();
    $('#ai')?.scrollIntoView({ block: 'start' });
  },
  shotClose: () => { SHOT.found = null; drawShot(); },
  shotUndo: () => { S.game = SHOT.undo; SHOT.undo = null; setGame(); },
  newGame: () => { Object.assign(SHOT, { found: null, undo: null, error: '' }); AI.result = null; AI.error = ''; S.game = newGame(); S.search.game = ''; setGame(); },
  level: (d) => { S.game.level = Number(d.n); setGame(); },
  addAug: (d) => {
    if (d.id.endsWith('_HeroAugment')) S.game.hero = d.id;
    else S.game.augs = [...(S.game.augs || []), d.id];
    S.search.aug = '';
    setGame();
  },
  rmAug: (d) => {
    if (S.game.hero === d.id) S.game.hero = '';
    S.game.augs = (S.game.augs || []).filter((a) => a !== d.id);
    setGame();
  },
  quick: (d) => {
    const x = (S.game.extra ||= {});
    if (!(x.pregunta || '').includes(d.q)) x.pregunta = [x.pregunta?.trim(), d.q].filter(Boolean).join(' ').slice(0, 800);
    save('game', S.game);
    drawAI();
  },
  addUnit: (d) => { S.game.units.push({ id: d.id, star: 1 }); setGame(); },
  star: (d) => { const u = S.game.units[d.i]; u.star = (u.star % 3) + 1; setGame(); },
  rmUnit: (d) => { S.game.units.splice(d.i, 1); setGame(); },
  rmItem: (d) => { const it = S.game.items; if (it[d.id] > 1) it[d.id]--; else delete it[d.id]; setGame(); },
  addItem: (d) => { S.game.items[d.id] = (S.game.items[d.id] || 0) + 1; setGame(); },
  earlyLevel: (d) => { S.earlyLevel = Number(d.n); VIEWS.early(); },
  useEarly: (d) => {
    const ids = d.ids.split(',');
    S.game.units = ids.map((id) => S.game.units.find((u) => u.id === id) || { id, star: 1 });
    S.game.level = S.earlyLevel;
    save('game', S.game);
    go('game');
  },
  // Creador
  hex: (d) => {
    const cell = Number(d.cell);
    if (S.sel && S.board[S.sel] && !S.board[cell]) { S.board[cell] = S.board[S.sel]; delete S.board[S.sel]; S.sel = null; } else S.sel = S.board[cell] && S.sel !== cell ? cell : null;
    setBoard();
  },
  bAdd: (d) => addToBoard(d.id),
  bStar: () => { const u = S.board[S.sel]; u.star = ((u.star || 1) % 3) + 1; setBoard(); },
  bRm: () => { delete S.board[S.sel]; S.sel = null; setBoard(); },
  bRmItem: (d) => { S.board[S.sel].items.splice(d.n, 1); setBoard(); },
  bItem: (d) => {
    const u = S.board[S.sel];
    if (!u) return toast('Selecciona antes un campeón del tablero');
    u.items ||= [];
    if (u.items.length >= 3) return toast('Ya lleva 3 objetos. Pulsa uno para quitarlo');
    u.items.push(d.id);
    setBoard();
  },
  boardCode: () => { const ids = Object.values(S.board).map((b) => b.id); if (!ids.length) return toast('Añade algún campeón primero'); copyCode(ids); },
  import: () => {
    const text = prompt('Pega aquí el código del planificador de equipo:');
    if (!text) return;
    const r = core.parseTeamCode(M, text);
    if (r.error) return toast(r.error);
    S.board = Object.fromEntries(Object.entries(core.placeUnits(M, r.units, null)).map(([id, cell]) => [cell, { id, star: 1, items: [] }]));
    S.sel = null;
    setBoard();
  },
  saveTeam: () => {
    if (!Object.keys(S.board).length) return toast('Añade algún campeón primero');
    const name = prompt('Nombre del equipo:', 'Mi equipo');
    if (!name) return;
    S.teams.push({ name, set: M.set, board: structuredClone(S.board) });
    save('teams', S.teams);
    VIEWS.builder();
  },
  loadTeam: (d) => { S.board = Object.fromEntries(Object.entries(structuredClone(S.teams[d.i].board)).filter(([, b]) => M.units[b.id])); S.sel = null; if (!Object.keys(S.board).length) toast('Ese equipo es de un set anterior'); setBoard(); },
  rmTeam: (d) => { if (confirm(`¿Borrar «${S.teams[d.i].name}»?`)) { S.teams.splice(d.i, 1); save('teams', S.teams); VIEWS.builder(); } },
  clearBoard: () => { S.board = {}; S.sel = null; setBoard(); },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b) return ACTS[b.dataset.act](b.dataset);
  // Pulsar en cualquier hueco de la fila también la despliega.
  const row = e.target.closest('.comp');
  if (row && !e.target.closest('.more, button, a') && !String(getSelection())) toggleComp(row.dataset.comp);
});
function onContext(e) {
  const b = e.target.closest('[data-act=addItem],[data-act=star]');
  if (!b) return;
  e.preventDefault();
  if (touching) return; // mantener pulsado enseña la ficha, no quita
  ACTS[b.dataset.act === 'star' ? 'rmUnit' : 'rmItem'](b.dataset);
}
document.addEventListener('contextmenu', onContext);
document.addEventListener('input', (e) => {
  if (e.target.dataset.extra) { S.game.extra[e.target.dataset.extra] = e.target.value; return save('game', S.game); }
  const k = e.target.dataset.input;
  if (!k) return;
  if (k === 'comps') { S.filter.q = e.target.value; return drawComps(); }
  S.search[k] = e.target.value;
  if (k === 'aug') { $('#augpicks').innerHTML = augPicks(); return; }
  ({ units: drawUnits, items: drawItems, augments: drawAugments, game: () => { $('#gpicks').innerHTML = gamePicks(); }, builder: () => { $('#bpicks').innerHTML = builderPicks(); } })[k]();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'augq') { e.preventDefault(); const a = augMatches()[0]; if (a) ACTS.addAug({ id: a.id }); return; }
  if (e.key !== 'Enter' || !['game', 'builder'].includes(e.target.dataset?.input)) return;
  const k = e.target.dataset.input;
  const first = $(k === 'game' ? '#gpicks [data-act]' : '#bpicks [data-act]');
  if (!first || !e.target.value) return;
  S.search[k] = '';
  ACTS[first.dataset.act](first.dataset);
  $(k === 'game' ? '#gq' : '#bq').focus({ preventScroll: true });
});
// Arrastrar en el creador
document.addEventListener('dragstart', (e) => {
  const u = e.target.closest?.('[data-act=bAdd]');
  const h = e.target.closest?.('[data-act=hex]');
  if (u) e.dataTransfer.setData('text/plain', `unit:${u.dataset.id}`); else if (h) e.dataTransfer.setData('text/plain', `cell:${h.dataset.cell}`);
  hideTip();
});
document.addEventListener('dragover', (e) => { const h = e.target.closest?.('[data-act=hex]'); $('.hex.over')?.classList.remove('over'); if (h) { e.preventDefault(); h.classList.add('over'); } });
document.addEventListener('drop', (e) => {
  const h = e.target.closest?.('[data-act=hex]');
  if (!h) return;
  e.preventDefault();
  const [kind, v] = e.dataTransfer.getData('text/plain').split(':');
  const cell = Number(h.dataset.cell);
  if (kind === 'unit' && M.units[v]) addToBoard(v, cell);
  if (kind === 'cell' && S.board[v] && Number(v) !== cell) {
    const other = S.board[cell];
    S.board[cell] = S.board[v];
    if (other) S.board[v] = other; else delete S.board[v];
    S.sel = null;
    setBoard();
  }
});

// ---------- Navegación ----------
function render() {
  if (!M) return;
  for (const b of $('#nav').children) { if (b.dataset.view === S.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  hideTip();
  (VIEWS[S.view] || VIEWS.comps)();
}
function go(view) { S.view = view; save('view', view); render(); scrollTo(0, 0); }
$('#nav').addEventListener('click', (e) => { if (e.target.dataset.view) go(e.target.dataset.view); });
$('#lang').value = S.lang;
$('#lang').onchange = (e) => { S.lang = e.target.value; save('lang', S.lang); loadAll(); };
$('#refresh').onclick = async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = 'Actualizando…'; await loadAll(true); b.disabled = false; b.textContent = 'Actualizar datos'; };

// ---------- Cliente de TFT ----------
const PHASES = { None: 'TFT abierto', Lobby: 'En la sala', Matchmaking: 'Buscando partida', ReadyCheck: '¡Partida encontrada!', InProgress: 'En partida', Reconnect: 'Partida en curso', WaitingForStats: 'Fin de la partida', PreEndOfGame: 'Fin de la partida', EndOfGame: 'Fin de la partida' };
async function pollClient() {
  let st = { connected: false };
  try { st = await (await api('/api/client')).json(); } catch { /* el programa se ha cerrado */ }
  const el = $('#client');
  el.classList.toggle('on', st.connected);
  const text = st.connected ? (PHASES[st.phase] || 'TFT abierto') : 'TFT cerrado';
  if (el.textContent !== text) el.textContent = text;
  // Al empezar una partida de TFT se prepara la pestaña Partida en limpio.
  if (st.tft && st.phase === 'InProgress' && phase !== 'InProgress' && phase !== '' && M) {
    S.game = newGame();
    AI.result = null;
    save('game', S.game);
    pipTab = 'entry';
    if (dialog.open) dialog.close();
    go('game');
    drawPip(true);
    toast('Partida empezada: ve añadiendo lo que te salga');
  }
  phase = st.phase || 'off';
}
aiConfig().then(drawAI).catch(() => {});
if (LOCAL) { pollClient(); setInterval(pollClient, 5000); }
setInterval(() => loadAll(), 3600e3);
loadAll();

// ---------- Actualización del programa ----------
const updateBar = document.querySelector('#update');
async function checkUpdate() {
  if (updateBar.dataset.busy) return;
  try {
    const v = await (await api('/api/update')).json();
    updateBar.hidden = !v.available;
    if (v.available) updateBar.innerHTML = `<b>Hay una versión nueva (${esc(v.latest)}).</b> ${esc(v.notes || '')} <button class="btn main small" id="doUpdate">Actualizar programa</button>`;
  } catch { /* el programa se ha cerrado */ }
}
updateBar.addEventListener('click', async (e) => {
  if (e.target.id !== 'doUpdate') return;
  updateBar.dataset.busy = '1';
  updateBar.textContent = 'Actualizando el programa. No cierres nada, tarda unos segundos…';
  try {
    const res = await post('/api/update', {});
    if (!res.ok) throw new Error(await res.text());
    const { version } = await res.json();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 750));
      try { if ((await (await api('/api/update')).json()).version === version) return location.reload(); } catch { /* reiniciando */ }
    }
    throw new Error('El programa ya está actualizado, pero no se ha abierto solo. Vuelve a abrirlo.');
  } catch (err) {
    updateBar.textContent = err.message;
    delete updateBar.dataset.busy;
  }
});
if (LOCAL) { checkUpdate(); setInterval(checkUpdate, 3600e3); } else navigator.serviceWorker?.register('sw.js').catch(() => {});
