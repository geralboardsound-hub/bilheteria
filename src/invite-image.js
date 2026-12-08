/* Convites em imagem (PNG), desenhados no navegador com Canvas.
   Só depende de qrcode-generator: nada de bibliotecas pesadas. */

import qrcode from 'qrcode-generator';

const W = 1080;
const H = 1350;
const VIOLET = '#321459';
const DEEP = '#250F42';
const GOLD = '#F8CE82';
const INK = '#1E0F35';
const MUTED = '#6B5A80';

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx, text, max, size, weight = '700') {
  let font = size;
  do {
    ctx.font = `${weight} ${font}px Arial, Helvetica, sans-serif`;
    if (ctx.measureText(text).width <= max) return font;
    font -= 2;
  } while (font > 18);
  return font;
}

function wrap(ctx, text, max, size, weight) {
  ctx.font = `${weight} ${size}px Arial, Helvetica, sans-serif`;
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= max) line = next;
    else { if (line) lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines.slice(0, 2);
}

function drawQr(ctx, text, x, y, size) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const unit = size / (n + 8);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = '#000000';
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!qr.isDark(row, col)) continue;
      const start = col;
      while (col + 1 < n && qr.isDark(row, col + 1)) col++;
      ctx.fillRect(x + (start + 4) * unit, y + (row + 4) * unit, (col - start + 1) * unit + 0.6, unit + 0.6);
    }
  }
}

function drawTicket(ctx, data, ticket, art, offset, origin) {
  const { event, orderId } = data;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(event.date || '') ? event.date.split('-').reverse().join('/') : 'Data a confirmar';

  const bg = ctx.createLinearGradient(0, offset, W, offset + H);
  bg.addColorStop(0, VIOLET);
  bg.addColorStop(1, DEEP);
  ctx.fillStyle = bg;
  ctx.fillRect(0, offset, W, H);

  if (art) {
    const ratio = art.width / art.height;
    const artH = Math.min(430, W / ratio);
    ctx.drawImage(art, 0, offset, W, artH);
  }

  const top = offset + (art ? 400 : 120);
  if (!art) {
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    const size = fit(ctx, event.name, W - 160, 76);
    ctx.fillText(event.name, W / 2, top + 80);
    ctx.textAlign = 'left';
  }

  ctx.fillStyle = GOLD;
  ctx.font = '700 26px Arial, Helvetica, sans-serif';
  ctx.fillText('BOARDSOUND · CONVITE DIGITAL', 70, top + 62);

  ctx.fillStyle = '#FFFFFF';
  const nameSize = fit(ctx, event.name, W - 140, 60);
  ctx.font = `700 ${nameSize}px Arial, Helvetica, sans-serif`;
  const lines = wrap(ctx, event.name, W - 140, nameSize, '700');
  lines.forEach((line, i) => ctx.fillText(line, 70, top + 118 + i * (nameSize + 8)));
  let cursor = top + 118 + lines.length * (nameSize + 8) + 12;

  ctx.fillStyle = '#E4DAF2';
  ctx.font = '400 34px Arial, Helvetica, sans-serif';
  ctx.fillText(`${date} · ${event.venue || 'Local a confirmar'}`, 70, cursor);
  cursor += 50;

  ctx.fillStyle = GOLD;
  ctx.font = '700 34px Arial, Helvetica, sans-serif';
  ctx.fillText(`Horário da bilheteira: ${event.time || 'a confirmar'}`, 70, cursor);
  if (art && event.time && event.time !== '19:30') {
    cursor += 40;
    ctx.fillStyle = '#CFC2E2';
    ctx.font = '400 24px Arial, Helvetica, sans-serif';
    ctx.fillText('Segue o horário acima, não o impresso na arte.', 70, cursor);
  }

  const cardY = offset + 700;
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 60, cardY, W - 120, 570, 36);
  ctx.fill();

  const qrSize = 340;
  const qrText = new URL(ticket.scanPath, origin).href;
  drawQr(ctx, qrText, 100, cardY + 70, qrSize);

  ctx.fillStyle = MUTED;
  ctx.font = '700 24px Arial, Helvetica, sans-serif';
  ctx.fillText(`INGRESSO ${ticket.index}`, 500, cardY + 110);

  ctx.fillStyle = INK;
  const lotSize = fit(ctx, ticket.lot, 460, 52);
  ctx.font = `700 ${lotSize}px Arial, Helvetica, sans-serif`;
  ctx.fillText(ticket.lot, 500, cardY + 178);

  ctx.fillStyle = MUTED;
  ctx.font = '400 24px Arial, Helvetica, sans-serif';
  ctx.fillText('Referência', 500, cardY + 240);

  ctx.fillStyle = INK;
  const ref = `${orderId}-${ticket.index}`;
  const refSize = fit(ctx, ref, 470, 40, '700');
  ctx.font = `700 ${refSize}px "Courier New", monospace`;
  ctx.fillText(ref, 500, cardY + 292);

  ctx.fillStyle = MUTED;
  ctx.font = '400 24px Arial, Helvetica, sans-serif';
  ctx.fillText('Apresenta este QR à entrada.', 500, cardY + 356);
  ctx.fillText('Cada ingresso só pode ser usado uma vez', 500, cardY + 392);
  ctx.fillText('pela equipa da organização.', 500, cardY + 428);

  ctx.strokeStyle = '#E6DEF0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(100, cardY + 470);
  ctx.lineTo(W - 100, cardY + 470);
  ctx.stroke();

  ctx.fillStyle = MUTED;
  ctx.font = '400 22px Arial, Helvetica, sans-serif';
  ctx.fillText('A validade é confirmada pela equipa no momento da leitura.', 100, cardY + 516);

  ctx.fillStyle = GOLD;
  ctx.font = '700 22px Arial, Helvetica, sans-serif';
  ctx.fillText('BOARDSOUND', 100, offset + H - 40);
  ctx.fillStyle = '#CFC2E2';
  ctx.font = '400 22px Arial, Helvetica, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('Bilheteira digital · Luanda', W - 100, offset + H - 40);
  ctx.textAlign = 'left';
}

async function loadArt(event) {
  if (event.slug !== 'concerto-do-calvario-ao-trono') return null;
  try {
    const response = await fetch('/arte-convite-calvario-pdf.jpg', { cache: 'force-cache' });
    if (!response.ok) return null;
    return await createImageBitmap(await response.blob());
  } catch { return null; }
}

export async function buildInviteImage(data, origin = location.origin, art = undefined) {
  const poster = art === undefined ? await loadArt(data.event) : art;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H * data.tickets.length;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = VIOLET;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  data.tickets.forEach((ticket, i) => drawTicket(ctx, data, ticket, poster, i * H, origin));
  return canvas;
}

export async function inviteImageBlob(data, origin) {
  const canvas = await buildInviteImage(data, origin);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Não consegui preparar a imagem neste navegador. Tenta no Chrome ou Safari.');
  return { blob, canvas };
}
