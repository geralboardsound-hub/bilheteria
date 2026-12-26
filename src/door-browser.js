import jsQR from 'jsqr';

const el = id => document.getElementById(id);
const auth = location.hash.slice(1).match(/^([\w-]{1,100})\.([\w-]{43})$/);
const video = el('camera');
const dialog = el('scanDialog');
let stream, timer, cameraCycle = 0, scanBusy = false, actionBusy = false;
let page = '', next = '', history = [], requestId = 0, active = !!auth;
const localTime = new Intl.DateTimeFormat('pt-AO', { timeZone:'Africa/Luanda', hour:'2-digit', minute:'2-digit' });
const friendlyTime = time => localTime.format(new Date(time));

function message(text, kind = '') {
  el('result').textContent = text;
  el('result').dataset.kind = kind;
}

function stopCamera() {
  cameraCycle++;
  clearTimeout(timer);
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  video.hidden = el('stop').hidden = true;
  el('start').disabled = false;
  if (dialog.open) dialog.close();
}

function lock(text) {
  active = false;
  requestId++;
  stopCamera();
  el('panel').hidden = true;
  el('orders').replaceChildren();
  el('event').textContent = 'Controlo de entradas';
  el('access').textContent = text;
  el('access').dataset.kind = 'error';
}

async function api(action, body = {}) {
  const response = await fetch('/api/portaria/' + auth[1] + '/' + action, {
    method:'POST', credentials:'omit', cache:'no-store',
    headers:{ authorization:'Bearer ' + auth[2], 'content-type':'application/json' },body:JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const text = data.message || 'Não foi possível contactar a bilheteira.';
    if (response.status === 401) lock(text);
    throw new Error(text + (data.enteredAt ? ' Entrada às ' + friendlyTime(data.enteredAt) + '.' : ''));
  }
  return data;
}

function text(tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function renderOrders(data, mode) {
  const rows = document.createDocumentFragment();
  for (const order of data.orders) {
    const card = text('article','','order');
    card.append(text('h3',order.name), text('p',`${order.phone || 'Sem WhatsApp'} · ${order.id}`, 'muted'));
    if (order.held) card.append(text('p','Convites suspensos. Não autorizes a entrada.'));
    const list = text('ul','','tickets');
    let index = 0;
    for (const item of order.items) for (let i = 0; i < item.qty; i++) {
      const n = ++index;
      const entry = order.entries[n], exit = order.exits[n];
      if ((mode === 'entered' && !entry) || (mode === 'waiting' && entry)) continue;
      const label = exit ? `Saiu às ${friendlyTime(exit)}` : entry ? `Autorizado às ${friendlyTime(entry)}` : order.held ? 'Suspenso' : order.reopened?.[n] ? 'Reactivado · por validar' : 'Por validar';
      const row = text('li','');
      row.append(text('span',`#${n} · ${item.name} — ${label}`));
      if (!exit && (entry || !order.held)) {
        const btn = text('button', entry ? 'Registar saída' : 'Validar entrada','secondary');
        btn.type = 'button';
        btn.onclick = async () => {
          if (!active || actionBusy || scanBusy || !confirm(entry ? `Registar a saída do ingresso ${n}? Não permite reutilizar este QR.` : `Validar o ingresso ${n} da reserva de ${order.name} sem ler o QR?`)) return;
          btn.disabled = true; actionBusy = true;
          try {
            const saved = await api(entry ? 'exit' : 'check-in',{ orderId:order.id,index:n });
            const status = entry ? 'Saída registada' : 'Entrada autorizada';
            el('listStatus').textContent = `${status} · ${saved.reference}`;
            message(`${status} · ${saved.name} · ${saved.reference}`, 'ok');
            await refresh(false, true);
          } catch (error) { el('listStatus').textContent = error.message; }
          finally { actionBusy = false; btn.disabled = false; }
        };
        row.append(btn);
      }
      if (entry && !order.held) {
        const reopen = text('button','Reactivar ingresso','secondary');
        reopen.type = 'button';
        reopen.onclick = async () => {
          if (!active || actionBusy || scanBusy) return;
          const reason = prompt(`Reactivar o ingresso #${n} de ${order.name}? O QR poderá voltar a ser usado.${exit ? '' : ' A entrada actual deixa de contar na sala.'} Indica o motivo:`, '');
          if (reason === null) return;
          if (reason.trim().length < 3 || reason.trim().length > 180) { el('listStatus').textContent = 'Indica um motivo entre 3 e 180 caracteres.'; return; }
          actionBusy = true; reopen.disabled = true;
          try {
            const saved = await api('reopen',{orderId:order.id,index:n,enteredAt:entry,reason});
            el('listStatus').textContent = `Ingresso reactivado · ${saved.reference}. Já pode ser validado novamente.`;
            await refresh(false,true);
          } catch (error) { el('listStatus').textContent = error.message; }
          finally { reopen.disabled = false; actionBusy = false; }
        };
        row.append(reopen);
      }
      list.append(row);
    }
    card.append(list); rows.append(card);
  }
  el('orders').replaceChildren(rows);
}

async function refresh(reset = false, keepStatus = false) {
  if (!active) return;
  if (reset) { page = ''; history = []; }
  const current = ++requestId;
  const mode = el('mode').value;
  try {
    const data = await api('list',{ mode, query:el('query').value, after:page });
    if (!active || current !== requestId) return;
    if (!data.orders.length && page && history.length) { page = history.pop(); return refresh(false,keepStatus); }
    el('event').textContent = data.event;
    el('access').textContent = 'Acesso privado da equipa';
    el('panel').hidden = false;
    el('inside').textContent = data.inside;
    el('entered').textContent = data.entered;
    el('waiting').textContent = Math.max(0,data.total-data.entered);
    if (!keepStatus) el('listStatus').textContent = data.orders.length ? '' : 'Nenhum ingresso neste filtro.';
    renderOrders(data,mode);
    next = data.next;
    el('prev').hidden = !history.length;
    el('more').hidden = !next;
  } catch (error) {
    if (!active || current !== requestId) return;
    if (el('panel').hidden) el('access').textContent = error.message + ' Actualiza a página para tentar novamente.';
    else el('listStatus').textContent = 'Lista não actualizada. ' + error.message;
  }
}

const canvas = document.createElement('canvas');
const context = canvas.getContext('2d', { willReadFrequently:true });
let lastCode = '', emptyFrames = 0;
function showScan(title, detail, kind) {
  el('scanTitle').textContent = title;
  el('scanDetail').textContent = detail;
  dialog.dataset.kind = kind;
  dialog.showModal();
}

async function frame(cycle) {
  if (cycle !== cameraCycle || !stream || !active) return;
  try {
    if (!dialog.open && !scanBusy && !actionBusy && context && video.readyState >= 2 && video.videoWidth) {
      const ratio = Math.min(1,720 / Math.max(video.videoWidth,video.videoHeight));
      const w = Math.max(1,Math.round(video.videoWidth * ratio));
      const h = Math.max(1,Math.round(video.videoHeight * ratio));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      context.drawImage(video,0,0,w,h);
      const qr = jsQR(context.getImageData(0,0,w,h).data,w,h,{ inversionAttempts:'dontInvert' });
      if (qr) emptyFrames = 0;
      else if (++emptyFrames >= 3) lastCode = '';
      if (qr && qr.data !== lastCode) {
        lastCode = qr.data; scanBusy = true;
        try {
          const saved = await api('scan',{ code:qr.data });
          if (cycle === cameraCycle) showScan('Ingresso válido · entrada autorizada',`${saved.name} · ${saved.reference}`,'ok');
          await refresh();
        } catch (error) { if (active && cycle === cameraCycle) showScan('Entrada não autorizada',error.message,'error'); }
        finally { scanBusy = false; }
      }
    }
  } catch { message('Não foi possível ler a imagem da câmara. Usa a pesquisa para validar.','error'); stopCamera(); }
  if (cycle === cameraCycle && stream && active) timer = setTimeout(() => frame(cycle),240);
}

el('start').onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia || !context) {
    message('A câmara não está disponível. Abre o link no navegador ou usa a pesquisa.','error'); return;
  }
  const cycle = ++cameraCycle;
  el('start').disabled = true;
  try {
    const camera = await navigator.mediaDevices.getUserMedia({ audio:false,video:{ facingMode:{ ideal:'environment' },width:{ ideal:1280 } } });
    if (cycle !== cameraCycle || !active) { camera.getTracks().forEach(track => track.stop()); return; }
    stream = camera;
    video.srcObject = camera;
    video.hidden = el('stop').hidden = false;
    await video.play();
    if (cycle !== cameraCycle) return;
    lastCode = '';
    message('Câmara pronta. Aproxima o QR.');
    frame(cycle);
  } catch {
    if (cycle === cameraCycle) { stopCamera(); message('Não foi possível abrir a câmara. Autoriza o acesso ou usa a pesquisa.','error'); }
  }
};
el('stop').onclick = stopCamera;
el('continueScan').onclick = () => { emptyFrames = 0; dialog.close(); message('Aponta a câmara para o próximo QR.'); };
el('closeScan').onclick = stopCamera;
dialog.addEventListener('cancel', event => { event.preventDefault(); stopCamera(); });
window.addEventListener('pagehide',stopCamera);
window.addEventListener('hashchange',() => location.reload());
document.addEventListener('visibilitychange',() => { if (document.hidden) stopCamera(); else refresh(); });
el('search').onsubmit = event => { event.preventDefault(); if (el('query').value.trim()) el('mode').value = 'all'; refresh(true); };
el('mode').onchange = () => refresh(true);
el('more').onclick = () => { if (next) { history.push(page); page = next; next = ''; refresh(); } };
el('prev').onclick = () => { if (history.length) { page = history.pop(); refresh(); } };
if (active) {
  refresh();
  setInterval(() => { if (!document.hidden && !scanBusy && !actionBusy) refresh(); },20000);
} else lock('Abre o link privado enviado pela organização.');
