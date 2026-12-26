import { json, newToken, sha256hex } from './db.js';

const ACCESS_MS = 48 * 60 * 60 * 1000;
const PAGE = 25;
const held = `COALESCE((SELECT held FROM invite_review r WHERE r.order_id=o.id ORDER BY r.id DESC LIMIT 1),0)`;
const ready = new WeakMap();

function ensureDoor(env) {
  let pending = ready.get(env.DB);
  if (!pending) {
    pending = env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS door_access (
        event_id TEXT PRIMARY KEY REFERENCES events(id), token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL)`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS door_entries (
        order_id TEXT NOT NULL REFERENCES orders(id), ticket_index INTEGER NOT NULL CHECK(ticket_index > 0),
        entered_at INTEGER NOT NULL, exited_at INTEGER, PRIMARY KEY(order_id,ticket_index))`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS door_reopened (
        id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), ticket_index INTEGER NOT NULL,
        entered_at INTEGER NOT NULL, exited_at INTEGER, reopened_at INTEGER NOT NULL, reason TEXT NOT NULL)`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_door_reopened_ticket ON door_reopened(order_id,ticket_index,id DESC)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_door_orders ON orders(event_id,status,id)')
    ]).catch(error => { ready.delete(env.DB); throw error; });
    ready.set(env.DB, pending);
  }
  return pending;
}

export async function manageDoor(env, eventId, action) {
  const event = await env.DB.prepare('SELECT id FROM events WHERE id=?1').bind(eventId).first();
  if (!event) return json({ message: 'Evento não encontrado.' },404);
  await ensureDoor(env);
  if (action === 'close') {
    await env.DB.prepare('DELETE FROM door_access WHERE event_id=?1').bind(eventId).run();
    return json({ ok:true });
  }
  const token = newToken(32);
  const expiresAt = Date.now() + ACCESS_MS;
  await env.DB.prepare(`INSERT INTO door_access(event_id,token_hash,expires_at) VALUES (?1,?2,?3)
    ON CONFLICT(event_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at`)
    .bind(eventId,await sha256hex(token),expiresAt).run();
  return json({ path:`/portaria.html#${eventId}.${token}`, expiresAt });
}

function inactive() {
  return json({ message:'Link de portaria inválido, revogado ou expirado. Pede um novo link à organização.' },401);
}

function fold(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
}

const foldedName = (() => {
  let expr = 'o.buyer_name';
  for (const letter of 'áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÜÇ') expr = `replace(${expr},'${letter}','${fold(letter)}')`;
  return `lower(${expr})`;
})();

async function listDoor(env, event, body) {
  const query = String(body.query || '').trim().slice(0,80);
  const digits = /^[+\d\s().-]+$/.test(query) ? query.replace(/\D/g,'') : '';
  const cursor = /^[\w-]{1,100}$/.test(body.after || '') ? body.after : '';
  const mode = ['waiting','entered','all'].includes(body.mode) ? body.mode : 'waiting';
  const [counts, list] = await env.DB.batch([
    env.DB.prepare(`SELECT COALESCE(SUM((SELECT SUM(qty) FROM order_items WHERE order_id=o.id)),0) AS total,
      COALESCE(SUM((SELECT COUNT(*) FROM door_entries WHERE order_id=o.id)),0) AS entered,
      COALESCE(SUM((SELECT COUNT(*) FROM door_entries WHERE order_id=o.id AND exited_at IS NULL)),0) AS inside
      FROM orders o WHERE o.event_id=?1 AND o.status='confirmed'`).bind(event.id),
    env.DB.prepare(`SELECT o.id, o.buyer_name AS name, o.buyer_phone AS phone, ${held} AS held,
      (SELECT json_group_array(json_object('name',i.name,'qty',i.qty)) FROM
        (SELECT name,qty FROM order_items WHERE order_id=o.id ORDER BY id) i) AS items,
      (SELECT json_group_object(ticket_index,entered_at) FROM door_entries WHERE order_id=o.id) AS entries,
      (SELECT json_group_object(ticket_index,exited_at) FROM door_entries WHERE order_id=o.id AND exited_at IS NOT NULL) AS exits,
      (SELECT json_group_object(ticket_index,reopened_at) FROM
        (SELECT ticket_index,MAX(reopened_at) AS reopened_at FROM door_reopened WHERE order_id=o.id GROUP BY ticket_index)) AS reopened
      FROM orders o WHERE o.event_id=?1 AND o.status='confirmed' AND o.id>?2
      AND (?3='' OR instr(${foldedName},?3)>0 OR (?4<>'' AND instr(o.buyer_phone,?4)>0))
      AND (?5='all' OR (?5='entered' AND EXISTS (SELECT 1 FROM door_entries WHERE order_id=o.id))
        OR (?5='waiting' AND (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id=o.id) >
          (SELECT COUNT(*) FROM door_entries WHERE order_id=o.id)))
      ORDER BY o.id LIMIT ${PAGE + 1}`).bind(event.id,cursor,fold(query),digits,mode)
  ]);
  const rows = list.results || [];
  const stat = counts.results?.[0] || {};
  const orders = rows.slice(0,PAGE).map(row => ({ ...row, items:JSON.parse(row.items), entries:JSON.parse(row.entries), exits:JSON.parse(row.exits), reopened:JSON.parse(row.reopened) }));
  return json({ event:event.name, total:stat.total || 0, entered:stat.entered || 0, inside:stat.inside || 0,
    orders, next:rows.length > PAGE ? orders.at(-1).id : '' });
}

export async function doorRequest(request, env, eventId, action, helpers) {
  const auth = request.headers.get('authorization')?.match(/^Bearer ([\w-]{43})$/);
  if (!auth) return inactive();
  const tokenHash = await sha256hex(auth[1]);
  await ensureDoor(env);
  const event = await env.DB.prepare(`SELECT e.id,e.name FROM door_access a JOIN events e ON e.id=a.event_id
    WHERE a.event_id=?1 AND a.token_hash=?2 AND a.expires_at>?3`).bind(eventId,tokenHash,Date.now()).first();
  if (!event) return inactive();
  let body;
  try { body = await request.json(); } catch { return json({ message:'Pedido inválido.' },400); }
  if (!body || typeof body !== 'object') return json({ message:'Pedido inválido.' },400);
  await helpers.ensureReview(env);
  if (action === 'list') return listDoor(env,event,body);

  let orderId, index, signature;
  if (action === 'scan') {
    try {
      const u = new URL(String(body.code || '').slice(0,512));
      const parsed = u.pathname.match(/^\/equipa\/convites\/([\w-]{1,100})\/([1-9][0-9]{0,8})\/([a-f0-9]{64})$/);
      if (u.origin !== new URL(request.url).origin || !parsed) throw new Error();
      [,orderId,index,signature] = parsed;
      index = Number(index);
    } catch { return json({ message:'O QR não é um convite desta bilheteira.' },400); }
  } else {
    orderId = String(body.orderId || ''); index = body.index;
    if (!/^[\w-]{1,100}$/.test(orderId) || !Number.isSafeInteger(index) || index < 1)
      return json({ message:'Referência de ingresso inválida.' },400);
  }
  const order = await env.DB.prepare(`SELECT id,token_hash,buyer_name FROM orders
    WHERE id=?1 AND event_id=?2 AND status='confirmed'`).bind(orderId,eventId).first();
  if (!order || (signature && (!order.token_hash || !await helpers.verify(order,index,signature))))
    return json({ message:'Convite inválido ou não confirmado para este evento.' },404);
  const now = Date.now();
  if (action === 'reopen') {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!Number.isSafeInteger(body.enteredAt) || reason.length < 3 || reason.length > 180)
      return json({ message:'Indica um motivo entre 3 e 180 caracteres para reactivar.' },400);
    const [saved, cleared] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO door_reopened(order_id,ticket_index,entered_at,exited_at,reopened_at,reason)
        SELECT d.order_id,d.ticket_index,d.entered_at,d.exited_at,?4,?5 FROM door_entries d JOIN orders o ON o.id=d.order_id
        WHERE d.order_id=?1 AND d.ticket_index=?2 AND d.entered_at=?3 AND o.event_id=?6 AND o.status='confirmed' AND ${held}=0
        AND EXISTS (SELECT 1 FROM door_access WHERE event_id=?6 AND token_hash=?7 AND expires_at>?4)`)
        .bind(orderId,index,body.enteredAt,now,reason,eventId,tokenHash),
      env.DB.prepare('DELETE FROM door_entries WHERE order_id=?1 AND ticket_index=?2 AND entered_at=?3 AND changes()>0')
        .bind(orderId,index,body.enteredAt)
    ]);
    if (!saved.meta?.changes || !cleared.meta?.changes) return json({ message:'Não foi possível reactivar. O ingresso pode ter mudado de estado, estar suspenso ou o link já não estar activo. Actualiza a lista.' },409);
    return json({ reference:`${orderId}-${index}`, name:order.buyer_name });
  }
  if (action === 'exit') {
    const result = await env.DB.prepare(`UPDATE door_entries SET exited_at=?3
      WHERE order_id=?1 AND ticket_index=?2 AND exited_at IS NULL
      AND EXISTS (SELECT 1 FROM orders WHERE id=?1 AND event_id=?4 AND status='confirmed')
      AND EXISTS (SELECT 1 FROM door_access WHERE event_id=?4 AND token_hash=?5 AND expires_at>?3)`)
      .bind(orderId,index,now,eventId,tokenHash).run();
    if (!result.meta?.changes) return json({ message:'Não foi possível registar a saída. A entrada pode não estar activa ou o link pode ter sido revogado.' },409);
    return json({ reference:`${orderId}-${index}`, name:order.buyer_name, exitedAt:now });
  }
  const insert = await env.DB.prepare(`INSERT INTO door_entries(order_id,ticket_index,entered_at)
    SELECT o.id,?2,?3 FROM orders o WHERE o.id=?1 AND o.event_id=?4 AND o.status='confirmed'
    AND ?2 <= (SELECT SUM(qty) FROM order_items WHERE order_id=o.id)
    AND ${held}=0 AND EXISTS (SELECT 1 FROM door_access WHERE event_id=?4 AND token_hash=?5 AND expires_at>?3)
    ON CONFLICT(order_id,ticket_index) DO NOTHING`).bind(orderId,index,now,eventId,tokenHash).run();
  if (insert.meta?.changes) return json({ reference:`${orderId}-${index}`,name:order.buyer_name,enteredAt:now });
  const state = await env.DB.prepare(`SELECT ${held} AS held,
    (SELECT entered_at FROM door_entries WHERE order_id=o.id AND ticket_index=?2) AS enteredAt,
    EXISTS (SELECT 1 FROM door_access WHERE event_id=?3 AND token_hash=?4 AND expires_at>?5) AS active
    FROM orders o WHERE o.id=?1`).bind(orderId,index,eventId,tokenHash,Date.now()).first();
  if (!state?.active) return inactive();
  if (state.enteredAt) return json({ message:'Este ingresso já foi utilizado.', enteredAt:state.enteredAt },409);
  if (state.held) return json({ message:'Convite suspenso. Não autorizes a entrada.' },423);
  return json({ message:'Ingresso não disponível para entrada.' },404);
}
