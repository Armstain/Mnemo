// Loaded only by the pairing page. No external service sees the QR.
import { toQR } from 'toqr';

export function draw(canvas, raw) {
  const pixels = toQR(raw);
  const size = Math.sqrt(pixels.length);
  const scale = 4;
  canvas.height = canvas.width = (size + 8) * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#081c15';
  pixels.forEach((pixel, i) => {
    if (pixel) ctx.fillRect((4 + i % size) * scale, (4 + Math.floor(i / size)) * scale, scale, scale);
  });
}
