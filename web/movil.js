// Versión web (móvil): hace desde el navegador lo que en el PC hace el programa.
const COMPS = 'https://api-hc.metatft.com/tft-comps-api/';
const LOOKUPS = 'https://data.metatft.com/lookups/';
const MIN = 60e3;
const STORE = 'tft-datos-2';

const json = (v, headers) => new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json', ...headers } });
const fail = (text, status = 502) => new Response(text, { status });

// ---------- Datos, guardados en el móvil para gastar pocos megas ----------
async function cached(url, ttl, trim) {
  const box = await caches.open(STORE).catch(() => null);
  const hit = await box?.match(url);
  const age = hit ? Date.now() - Number(hit.headers.get('X-Time')) : Infinity;
  if (age < ttl) return hit;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`respuesta ${r.status}`);
    const data = await r.json();
    const res = json(trim ? trim(data) : data, { 'X-Time': String(Date.now()) });
    await box?.put(url, res.clone()).catch(() => {}); // sin espacio se sigue sin guardar
    return res;
  } catch (e) {
    if (!hit) return fail(`no se pudo descargar: ${e.message}`);
    return new Response(await hit.text(), { headers: { 'X-Stale': '1', 'X-Saved-At': new Date(Date.now() - age).toISOString() } });
  }
}
const KEEP = ['early_options', 'levels', 'positioning', 'final_levels', 'rerolls', 'unit_stats', 'itemNames', 'options'];
function trimDetail({ results }) {
  if (!results) throw new Error('el origen no devolvió resultados');
  const out = Object.fromEntries(KEEP.filter((k) => k in results).map((k) => [k, results[k]]));
  out.itemNames = (out.itemNames || []).filter((i) => i.itemNames.endsWith('_Emblem'));
  out.options = Object.fromEntries(['8', '9', '10'].map((l) => [l, (out.options?.[l] || []).filter((b) => b.count >= 3)
    .map(({ units_list, avg, count }) => ({ units_list, avg, count }))]));
  return out;
}
async function data(path, refresh) {
  const [kind, a, b] = path.split('/');
  const ttl = refresh ? MIN : 50 * MIN;
  if (kind === 'comps') return cached(`${COMPS}comps_data?queue=1100`, ttl);
  if (kind === 'units') return cached(`${COMPS}unit_items_processed`, ttl);
  if (kind === 'lookup') return cached(`${LOOKUPS}${a}_latest_${b}.json`, 720 * MIN);
  return cached(`${COMPS}comp_details?comp=${b}&cluster_id=${a}`, 360 * MIN, trimDetail);
}
// Lo de hace más de una semana ya no sirve.
(async () => {
  for (const k of await caches.keys()) if (k.startsWith('tft-datos-') && k !== STORE) await caches.delete(k);
  const box = await caches.open(STORE);
  for (const req of await box.keys()) {
    const r = await box.match(req);
    if (Date.now() - Number(r?.headers.get('X-Time')) > 7 * 1440 * MIN) await box.delete(req);
  }
})().catch(() => {});

// ---------- Claude: la clave solo se guarda en este móvil ----------
const coach = await (await fetch('coach.json')).json();
const cfg = () => {
  let c = {};
  try { c = JSON.parse(localStorage.claude) || {}; } catch { /* sin configurar */ }
  return { key: c.key || '', model: coach.models.find((m) => m.id === c.model) || coach.models[0] };
};
function config(change) {
  const c = cfg();
  if (change) {
    if (change.key && !change.key.startsWith('sk-ant-')) return fail('Esa clave no parece de Claude: tiene que empezar por sk-ant-', 400);
    localStorage.claude = JSON.stringify({ key: change.key ?? c.key, model: change.model || c.model.id });
  }
  const n = cfg();
  return json({ ready: Boolean(n.key), saved: Boolean(n.key), model: n.model.id, models: coach.models });
}
function explain(e, sdk) {
  if (e instanceof sdk.APIConnectionTimeoutError) return 'Claude ha tardado demasiado. Vuelve a intentarlo.';
  if (!e.status) return 'No se ha podido conectar con Claude. Comprueba tu conexión.';
  if (e.status === 401) return 'Claude no acepta la clave. Revísala o crea otra.';
  if (String(e.message).includes('credit balance')) return 'Tu cuenta de la API de Claude no tiene saldo. Añádelo en platform.claude.com.';
  if (e.status === 403) return 'Esa clave no tiene permiso para usar este modelo.';
  if (e.status === 429) return 'Has llegado al límite de consultas. Espera un momento.';
  if (e.status >= 500) return 'Claude está saturado ahora mismo. Vuelve a intentarlo.';
  return `Claude ha rechazado la consulta: ${e.error?.error?.message || e.message}`;
}
// Consulta a Claude; done recibe la respuesta ya leída.
async function ask(system, schema, content, done = (a) => a) {
  const { key, model } = cfg();
  if (!key) return fail('Falta la clave de Claude.', 412);
  const sdk = await import('./anthropic.js');
  const client = new sdk.default({ apiKey: key, dangerouslyAllowBrowser: true, timeout: 2 * MIN });
  let cost = 0;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const msg = await client.beta.messages.create({
        model: model.id, max_tokens: 16000, system,
        messages: [{ role: 'user', content }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        ...(model.fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
      });
      cost += (msg.usage.input_tokens * model.in + msg.usage.output_tokens * model.out) / 1e6;
      if (msg.stop_reason === 'refusal') return fail('Claude no ha querido responder a esta consulta. Prueba a cambiarla.');
      if (msg.stop_reason !== 'end_turn') continue; // el formato puede fallar de forma puntual
      try {
        const answer = done(JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('')));
        return json({ answer, cost, model: model.label });
      } catch { /* se repite una vez */ }
    }
    return fail('La respuesta de Claude ha llegado incompleta. Vuelve a intentarlo.');
  } catch (e) {
    return fail(explain(e, sdk));
  }
}
function advice(body) {
  const ids = body.comps.map((c) => c.id);
  const schema = structuredClone(coach.schema);
  schema.properties.opciones.items.properties.comp_id.enum = ids;
  return ask(coach.system, schema, JSON.stringify(body), (a) => ({ ...a, opciones: a.opciones.filter((o) => ids.includes(o.comp_id)) }));
}
function read({ text, sheets, shots }) {
  const jpeg = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
  return ask(coach.read.system, coach.read.schema, [...sheets.map(jpeg), { type: 'text', text }, ...shots.map(jpeg)]);
}

export async function api(path, o = {}) {
  const u = new URL(path, location.origin);
  const body = o.body ? JSON.parse(o.body) : null;
  if (u.pathname.startsWith('/api/data/')) return data(u.pathname.slice(10), u.searchParams.has('refresh'));
  if (u.pathname === '/api/ai/config') return config(body);
  if (u.pathname === '/api/ai/advice') return advice(body);
  if (u.pathname === '/api/ai/read') return read(body);
  return fail('no disponible en el móvil', 404);
}
