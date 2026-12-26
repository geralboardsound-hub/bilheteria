import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { api } from './src/api.js';
import { sha256hex } from './src/db.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('./migrations/0001_init.sql', import.meta.url), 'utf8'));
const stmt = (sql, ...params) => db.prepare(sql).run(...params);
const bound = (sql, params) => ({
  first: async () => db.prepare(sql).get(...params),
  all: async () => ({ results: db.prepare(sql).all(...params) }),
  run: async () => /^\s*SELECT\b/i.test(sql)
    ? ({ results: db.prepare(sql).all(...params), meta: { changes: 0 } })
    : ({ meta: db.prepare(sql).run(...params) })
});
const prepare = sql => ({ ...bound(sql, []), bind: (...params) => bound(sql, params) });
const env = { DB: { prepare, batch: async statements => {
  db.exec('BEGIN');
  try { const rows = []; for (const s of statements) rows.push(await s.run()); db.exec('COMMIT'); return rows; }
  catch (err) { db.exec('ROLLBACK'); throw err; }
}}, ASSETS: { fetch: async () => new Response(readFileSync(new URL('./public/arte-convite-calvario-pdf.jpg',import.meta.url)), { headers:{'content-type':'image/jpeg'} }) }};
const origin = 'https://bilheteria.example';
const session = 'sessao-sintetica';
const token = 'reserva-sintetica';
const user = db.prepare('SELECT id FROM users LIMIT 1').get().id;
stmt('INSERT INTO sessions VALUES (?, ?, ?, ?)', await sha256hex(session), user, Date.now(), Date.now()+60000);
stmt('INSERT INTO events (id,slug,name,event_date,event_time,venue,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', 'ev-teste','concerto-do-calvario-ao-trono','Concerto de teste','2026-12-27','15:30','Recinto de teste',Date.now(),Date.now());
stmt('INSERT INTO orders (id,event_id,token_hash,buyer_name,buyer_phone,total,status,created_at,deadline) VALUES (?,?,?,?,?,?,?,?,?)', 'BS-TESTE','ev-teste',await sha256hex(token),'Cliente de teste','000000000',15000,'pending',Date.now(),Date.now()+60000);
for (const [lot, name, qty] of [['lot-a', 'Regular', 2], ['lot-b', 'Balcão', 1]]) {
  stmt('INSERT INTO lots (id,event_id,name,price,qty) VALUES (?,?,?,?,?)',lot,'ev-teste',name,5000,10);
  stmt('INSERT INTO order_items (order_id,lot_id,name,price,qty) VALUES (?,?,?,?,?)','BS-TESTE',lot,name,5000,qty);
}
const call = (path, { team = false, body } = {}) => api(new Request(origin+path, {
  method: body ? 'POST' : 'GET', headers: { origin, ...(team ? { cookie: `bs_session=${session}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {})
}), env);
const reservation = `/api/public/reservations/${token}`;
const change = (action, reason, team = true) => call(`/api/team/orders/BS-TESTE/${action}-invites`, { team, body: { reason } });
assert.equal((await (await call(reservation)).json()).order.ticketLink, '');
assert.equal((await change('hold', 'Ainda não confirmada')).status, 409);
const confirm = await call('/api/team/orders/BS-TESTE/confirm', { team: true, body: { operator: 'Equipa', bankRef: 'Ref teste', amount: 15000 } });
assert.equal(confirm.status, 200, await confirm.text());
const link = (await (await call(reservation)).json()).order.ticketLink;
assert.match(link, /^\/convites\/BS-TESTE\/[a-f0-9]{64}$/);
const team = await (await call('/api/team/orders/BS-TESTE', { team: true })).json();
assert.equal(team.order.ticketLink, link);
const invite = '/api/public'+link;
const payload = await (await call(invite)).json();
assert.deepEqual(payload.groups,[{name:'Regular',qty:2},{name:'Balcão',qty:1}]);
assert.equal(payload.event.time,'15:30');
assert.ok(!JSON.stringify(payload).includes('Cliente de teste'));
assert.equal((await call(invite+'/qr/4')).status, 404);
assert.equal((await call(invite+'/pdf/4')).status, 404);
assert.equal((await call(invite.slice(0,-1)+(invite.endsWith('0')?'1':'0')+'/pdf/todos')).status, 404);
const pdf = await call(invite+'/pdf/todos');
assert.equal(pdf.status, 200);
assert.match(pdf.headers.get('content-type'),/^application\/json/);
assert.equal(pdf.headers.get('cache-control'), 'no-store');
const data = await pdf.json();
assert.equal(data.orderId,'BS-TESTE');
assert.equal(data.event.time,'15:30');
assert.equal(data.tickets.length,3);
assert.deepEqual(data.tickets.map(t=>t.index),[1,2,3]);
assert.equal(data.tickets[0].lot,'Regular');
assert.equal(data.tickets[2].lot,'Balcão');
assert.ok(data.tickets.every(t=>/^\/equipa\/convites\/BS-TESTE\/[1-3]\/[a-f0-9]{64}$/.test(t.scanPath)));
assert.ok(data.filename === undefined);
const viele = await call(invite+'/dados/todos');
assert.equal(viele.status,200);
assert.equal((await viele.json()).tickets.length,3);
const ein = await call(invite+'/dados/2');
assert.deepEqual((await ein.json()).tickets.map(t=>t.index),[2]);
assert.equal((await call(invite+'/dados/4')).status,404);
assert.equal((await call(invite.slice(0,-1)+(invite.endsWith('0')?'1':'0'))).status, 404);
let previous;
const scans = [];
for (let i=1;i<=3;i++) {
  const response = await call(invite+'/qr/'+i);
  assert.equal(response.status,200);
  const svg = await response.text();
  assert.notEqual(svg,previous);
  previous = svg;
  if (process.argv[2]) writeFileSync(`${process.argv[2]}/qr-${i}.svg`, svg);
  const hmac = await crypto.subtle.importKey('raw',new TextEncoder().encode(await sha256hex(token)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC',hmac,new TextEncoder().encode('boardsound:convites:v1:scan:'+i))).toString('hex');
  const scan = `/api/team/convites/BS-TESTE/${i}/${sig}`;
  scans.push(scan);
  assert.equal((await call(scan)).status,401);
  assert.equal((await call(scan.slice(0,-1)+(scan.endsWith('0')?'1':'0'),{team:true})).status,404);
  assert.equal((await (await call(scan,{team:true})).json()).reference,`BS-TESTE-${i}`);
}
assert.equal((await change('hold', 'Motivo interno de teste', false)).status, 401);
assert.equal((await change('hold', ' ')).status, 400);
assert.equal((await change('hold', 'Motivo interno de teste')).status, 200);
assert.equal((await change('hold', 'Motivo duplicado')).status, 409);
const heldView = (await (await call(reservation)).json()).order;
assert.equal(heldView.inviteHeld, true);
assert.equal(heldView.ticketLink, '');
assert.equal(heldView.status, 'confirmed');
assert.equal(heldView.free, (await (await call(reservation)).json()).order.free);
const heldResponse = await call(invite);
assert.equal(heldResponse.status, 423);
assert.equal((await call(invite+'/pdf/todos')).status,423);
assert.equal((await call(invite+'/pdf/1')).status,423);
assert.ok(!(await heldResponse.text()).includes('Motivo interno'));
for (let i=1;i<=3;i++) {
  assert.equal((await call(invite+'/qr/'+i)).status,423);
  assert.equal((await call(scans[i-1],{team:true})).status,423);
}
const heldTeam = await (await call('/api/team/orders/BS-TESTE',{team:true})).json();
assert.deepEqual(heldTeam.occupancy,team.occupancy);
assert.ok(heldTeam.log.some(l=>l.text.includes('Motivo interno de teste')));
assert.equal((await change('release','Transferência conferida')).status,200);
assert.equal((await (await call(reservation)).json()).order.ticketLink,link);
for (const scan of scans) assert.equal((await call(scan,{team:true})).status,200);
assert.equal((await call(invite+'/qr/3')).status,200);
assert.equal((await call(invite+'/pdf/todos')).status,200);

/* ---------- reativar reserva cancelada ---------- */
stmt('INSERT INTO orders (id,event_id,token_hash,buyer_name,buyer_phone,total,status,created_at,deadline) VALUES (?,?,?,?,?,?,?,?,?)','BS-REAT','ev-teste',await sha256hex('t2'),'Cliente 2','000000001',5000,'pending',Date.now(),Date.now()+60000);
stmt('INSERT INTO order_items (order_id,lot_id,name,price,qty) VALUES (?,?,?,?,?)','BS-REAT','lot-a','Regular',5000,1);
const before = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status='pending'").get().n;
assert.equal((await call('/api/team/orders/BS-REAT/reactivate',{team:true,body:{}})).status,409);
assert.equal((await call('/api/team/orders/BS-REAT/expire',{team:true,body:{}})).status,200);
const expired = db.prepare("SELECT status FROM orders WHERE id='BS-REAT'").get();
assert.equal(expired.status,'expired');
const react = await call('/api/team/orders/BS-REAT/reactivate',{team:true,body:{}});
assert.equal(react.status,200, await react.text());
const back = db.prepare("SELECT status, deadline FROM orders WHERE id='BS-REAT'").get();
assert.equal(back.status,'pending');
assert.ok(back.deadline > Date.now() + 11*3600*1000);
const log = db.prepare("SELECT text FROM order_log WHERE order_id='BS-REAT'").all().map(r=>r.text).join(' ');
assert.ok(log.includes('Reativada') || log.includes('reativada'), log);
assert.equal(depois(), before);
assert.equal((await call('/api/team/orders/BS-REAT/reactivate',{team:true,body:{}})).status,409);
function depois(){ return db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status='pending'").get().n; }
console.log('PASS: emissão, suspensão, reativação de reserva cancelada e convites intactos');
console.log('PASS ANTIGO: emissão, suspensão dos três QR, histórico privado, lotação intacta e reativação dos mesmos links');

/* ---------- portaria, com dados sintéticos ---------- */
stmt(`UPDATE events SET status='published',note='Portas abrem às 19h00',show_note=1 WHERE id='ev-teste'`);
stmt(`UPDATE orders SET buyer_name='Luísa Teixeira', buyer_phone='+244923456789' WHERE id='BS-TESTE'`);
const event = (await (await call('/api/public/events/concerto-do-calvario-ao-trono')).json()).event;
assert.equal(event.note,'Portas abrem às 15h00');
assert.equal(event.time,'15:30');
const manage = (action, eventId='ev-teste', team=true) => call(`/api/team/events/${eventId}/door-${action}`, {team,body:{}});
assert.equal((await manage('open','ev-teste',false)).status,401);
const opened = await manage('open');
assert.equal(opened.status,200);
const { path } = await opened.json();
const gateKey = path.split('.').at(-1);
const gate = (action, body = {}, key=gateKey, eventId='ev-teste') => api(new Request(`${origin}/api/portaria/${eventId}/${action}`,{
  method:'POST',headers:{origin,authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify(body)
}),env);
assert.equal((await gate('list',{},'invalid')).status,401);
const scanCode = i => origin + data.tickets[i-1].scanPath;
const [{ default: encodeQR }, { default: decodeQR }] = await Promise.all([import('qrcode-generator'),import('jsqr')]);
const matrix = encodeQR(0,'M');
matrix.addData(scanCode(1)); matrix.make();
const side = (matrix.getModuleCount()+8)*6;
const pixels = new Uint8ClampedArray(side*side*4).fill(255);
for (let y=24;y<side-24;y++) for (let x=24;x<side-24;x++) {
  if (matrix.isDark(Math.floor(y/6)-4,Math.floor(x/6)-4)) pixels.fill(0,(y*side+x)*4,(y*side+x)*4+3);
}
assert.equal(decodeQR(pixels,side,side,{inversionAttempts:'dontInvert'}).data,scanCode(1));
for (const query of ['luisa','+244 923-456-789']) {
  const listed = await (await gate('list',{query})).json();
  assert.equal(listed.total,3);
  assert.equal(listed.inside,0);
  assert.deepEqual(listed.orders.map(o=>o.id),['BS-TESTE']);
  assert.deepEqual(listed.orders[0].items,[{name:'Regular',qty:2},{name:'Balcão',qty:1}]);
}
assert.equal((await (await gate('list',{query:'Cliente 2'})).json()).orders.length,0);
assert.equal((await gate('check-in',{orderId:'BS-REAT',index:1})).status,404);
assert.equal((await gate('check-in',{orderId:'BS-TESTE',index:4})).status,404);
assert.equal((await change('hold','Teste portaria suspensa')).status,200);
assert.equal((await gate('scan',{code:scanCode(1)})).status,423);
assert.equal((await change('release','Teste portaria reativada')).status,200);
const pair = await Promise.all([gate('scan',{code:scanCode(1)}),gate('scan',{code:scanCode(1)})]);
assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
assert.equal((await gate('check-in',{orderId:'BS-TESTE',index:2})).status,200);
assert.equal((await gate('scan',{code:scanCode(3)})).status,200);
const waiting = await (await gate('list')).json();
assert.equal(waiting.entered,3);
assert.equal(waiting.inside,3);
assert.deepEqual(waiting.orders,[]);
assert.equal((await gate('exit',{orderId:'BS-TESTE',index:2})).status,200);
assert.equal((await gate('exit',{orderId:'BS-TESTE',index:2})).status,409);
assert.equal((await gate('scan',{code:scanCode(2)})).status,409);
const entered = await (await gate('list',{mode:'entered'})).json();
assert.equal(entered.inside,2);
assert.equal(entered.entered,3);
assert.ok(entered.orders[0].exits[2]);
stmt(`INSERT INTO events (id,slug,name,created_at,updated_at) VALUES ('ev-outro','outro','Outro evento',0,0)`);
const another = await (await manage('open','ev-outro')).json();
assert.equal((await gate('list',{},gateKey,'ev-outro')).status,401);
assert.equal((await gate('scan',{code:scanCode(2)},another.path.split('.').at(-1),'ev-outro')).status,404);
const renewed = await (await manage('open')).json();
const renewedKey = renewed.path.split('.').at(-1);
assert.equal((await gate('list')).status,401);
assert.equal((await gate('list',{},renewedKey)).status,200);
stmt(`UPDATE door_access SET expires_at=1 WHERE event_id='ev-teste'`);
assert.equal((await gate('list',{},renewedKey)).status,401);
const finalKey = (await (await manage('open')).json()).path.split('.').at(-1);
assert.equal((await manage('close')).status,200);
assert.equal((await gate('list',{},finalKey)).status,401);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM door_entries').get().n,3);
console.log('PASS: portas às 15h, acesso privado e isolado, pesquisa, QR existentes, duplicados, suspensão, saída e revogação.');

/* ---------- lotação geral e vendas físicas/digitais ---------- */
import { ensureSalesChannels } from './src/db.js';
const freshEnv = { ...env, DB:{ ...env.DB } }; // simula o próximo carregamento
await ensureSalesChannels(freshEnv);
const publicSales = async () => (await (await call('/api/public/events/concerto-do-calvario-ao-trono')).json()).event;
const salesDetail = async () => (await (await call('/api/team/events/ev-teste',{team:true})).json());
const metrics = async () => (await salesDetail()).occupancy;
const changeSales = (venueCapacity,physicalSold) => call('/api/team/events/ev-teste/capacity',{team:true,body:{venueCapacity,physicalSold}});
let stats = await metrics();
assert.deepEqual([stats.limit,stats.physical,stats.digital,stats.reserved,stats.sold,stats.free],[250,110,3,1,113,136]);
const overview = await (await call('/api/team/overview',{team:true})).json();
assert.deepEqual([overview.physical,overview.digital,overview.sold,overview.revenue],[110,3,113,15000]);
assert.equal((await changeSales(113,110)).status,409);
assert.equal((await changeSales(250,-1)).status,400);
assert.equal((await changeSales(250,110.5)).status,400);
assert.equal((await changeSales(250,250)).status,409);
assert.equal((await metrics()).physical,110);
assert.equal((await changeSales(114,110)).status,200);
assert.equal((await publicSales()).capacity,114);
assert.ok((await publicSales()).lots.every(lot=>lot.available===0));
const tiles = (await (await call('/api/team/events',{team:true})).json()).events;
assert.deepEqual(tiles.find(e=>e.id==='ev-teste').occupancy,await metrics());
const reserve = items => call('/api/public/reservations',{body:{slug:'concerto-do-calvario-ao-trono',name:'Cliente Sintético',prefix:'244',phone:'950000001',items}});
const vip = () => call('/api/team/credentials',{team:true,body:{eventId:'ev-teste',name:'Convidado Teste',invitedBy:'Organização'}});
assert.equal((await reserve([{id:'lot-a',qty:1}])).status,409);
assert.equal((await vip()).status,409);
assert.equal((await call('/api/team/orders/BS-REAT/expire',{team:true,body:{}})).status,200);
assert.equal((await metrics()).free,1);
assert.equal((await vip()).status,201);
assert.equal((await call('/api/team/orders/BS-REAT/reactivate',{team:true,body:{}})).status,409);
assert.equal((await changeSales(115,110)).status,200);
assert.equal((await reserve([{id:'lot-a',qty:1}])).status,201);
assert.equal((await metrics()).free,0);
assert.equal((await reserve([{id:'lot-a',qty:1}])).status,409);
assert.equal((await changeSales(250,109)).status,200);
await ensureSalesChannels({ ...env, DB:{ ...env.DB } });
stats = await metrics();
assert.deepEqual([stats.limit,stats.physical,stats.digital,stats.reserved,stats.sold,stats.vip],[250,109,3,1,112,1]);
console.log('PASS: inicialização dos 110 físicos, contagem por canal, lotação consistente, limites de compra/VIP/reativação e preservação de ajustes.');

const reopenKey = (await (await manage('open')).json()).path.split('.').at(-1);
const doorList = async (mode,query='') => (await (await gate('list',{mode,query},reopenKey)).json());
const beforeReopening = (await doorList('all','Luisa')).orders[0];
assert.equal(Object.keys(beforeReopening.entries).length,3);
assert.ok(beforeReopening.exits[2]);
const reactivation = {orderId:'BS-TESTE',index:2,enteredAt:beforeReopening.entries[2],reason:'Saída confirmada pela equipa'};
assert.equal((await gate('reopen',{...reactivation,reason:''},reopenKey)).status,400);
assert.equal((await gate('reopen',reactivation,'invalid')).status,401);
assert.equal((await gate('reopen',reactivation,reopenKey)).status,200);
assert.equal((await gate('reopen',reactivation,reopenKey)).status,409);
const reopened = await doorList('waiting');
assert.equal(reopened.entered,2);
assert.equal(reopened.inside,2);
assert.ok(reopened.orders[0].reopened[2]);
assert.equal(db.prepare('SELECT reason FROM door_reopened').get().reason,reactivation.reason);
assert.equal((await gate('scan',{code:scanCode(2)},reopenKey)).status,200);
assert.equal((await gate('scan',{code:scanCode(2)},reopenKey)).status,409);
assert.equal((await doorList('all')).inside,3);
console.log('PASS: pesquisa com autorizados, reactivação auditada, reentrada e bloqueio de duplicados.');
