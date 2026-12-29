import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const BRAND_GREEN = '#06690B';
const DARK_INK = '#111827';
const STEP_INK = '#172319';
const STEP_BORDER = '#cfe5cf';
const CUT_STROKE = '#9ca3af';

const POSTER_W = 1240;
const POSTER_H = 1754;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function fitTextFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  startPx: number,
  minPx: number,
  weight = 800,
): number {
  let size = startPx;
  while (size > minPx) {
    ctx.font = `${weight} ${size}px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    if (ctx.measureText(text).width <= maxWidth) return size;
    size -= 2;
  }
  return minPx;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

export async function renderMemberQrPosterCanvas(options: {
  canteenName: string;
  joinUrl: string;
  logoUrl?: string;
}): Promise<HTMLCanvasElement> {
  const QRCode = await import('qrcode');
  const qrDataUrl = await QRCode.toDataURL(options.joinUrl, {
    width: 790,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: { dark: DARK_INK, light: '#ffffff' },
  });

  const [qrImg, logoImg] = await Promise.all([
    loadImage(qrDataUrl),
    loadImage(options.logoUrl || '/gocanteen-icon.png'),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = POSTER_W;
  canvas.height = POSTER_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  // White page background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);

  // Outer dashed cut line
  const cutPad = 24;
  ctx.save();
  ctx.strokeStyle = CUT_STROKE;
  ctx.lineWidth = 3;
  ctx.setLineDash([14, 10]);
  drawRoundedRect(ctx, cutPad, cutPad, POSTER_W - cutPad * 2, POSTER_H - cutPad * 2, 46);
  ctx.stroke();
  ctx.restore();

  // Inner green-bordered sticker container
  const stPad = 42;
  const stX = stPad;
  const stY = stPad;
  const stW = POSTER_W - stPad * 2;
  const stH = POSTER_H - stPad * 2;
  const stRadius = 32;

  ctx.save();
  drawRoundedRect(ctx, stX, stY, stW, stH, stRadius);
  ctx.clip();

  // White sticker fill
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(stX, stY, stW, stH);

  // Top brand header band
  const headH = 300;
  ctx.fillStyle = BRAND_GREEN;
  ctx.fillRect(stX, stY, stW, headH);

  // Logo + "Go Canteen"
  ctx.textBaseline = 'middle';
  ctx.font = '800 50px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const brandText = 'Go Canteen';
  const brandTextW = ctx.measureText(brandText).width;
  const logoSize = 74;
  const brandGap = 20;
  const totalBrandW = (logoImg ? logoSize + brandGap : 0) + brandTextW;
  const brandStartX = stX + (stW - totalBrandW) / 2;
  const brandCenterY = stY + 74;

  if (logoImg) {
    ctx.save();
    drawRoundedRect(ctx, brandStartX, brandCenterY - logoSize / 2, logoSize, logoSize, 16);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(brandStartX, brandCenterY - logoSize / 2, logoSize, logoSize);
    ctx.drawImage(logoImg, brandStartX, brandCenterY - logoSize / 2, logoSize, logoSize);
    ctx.restore();
  }
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.fillText(brandText, brandStartX + (logoImg ? logoSize + brandGap : 0), brandCenterY + 2);

  // Thin rule
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(stX + 56, stY + 132, stW - 112, 2);

  // Prominent Canteen Name (auto-fit without overflowing)
  const canteenLabel = String(options.canteenName || 'Go Canteen').trim();
  const maxNameW = stW - 96;
  const fittedSize = fitTextFontSize(ctx, canteenLabel, maxNameW, 74, 38, 800);
  ctx.font = `800 ${fittedSize}px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  if (ctx.measureText(canteenLabel).width <= maxNameW) {
    ctx.fillText(canteenLabel, stX + stW / 2, stY + 216);
  } else {
    const lines = wrapLines(ctx, canteenLabel, maxNameW, 2);
    const lineH = Math.round(fittedSize * 1.18);
    const startY = stY + 216 - ((lines.length - 1) * lineH) / 2;
    lines.forEach((line, idx) => ctx.fillText(line, stX + stW / 2, startY + idx * lineH));
  }

  // Bottom footer band
  const footH = 92;
  const footY = stY + stH - footH;
  ctx.fillStyle = BRAND_GREEN;
  ctx.fillRect(stX, footY, stW, footH);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '500 25px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const footLeft = 'Already a member? Log in with your mobile number.';
  const footRight = 'www.gocanteen.online';
  const leftW = ctx.measureText(footLeft).width;
  ctx.font = '700 25px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const rightW = ctx.measureText(footRight).width;
  const sepGap = 22;
  const totalFootW = leftW + sepGap * 2 + 2 + rightW;
  const footStartX = stX + (stW - totalFootW) / 2;
  const footMidY = footY + footH / 2;

  ctx.textAlign = 'left';
  ctx.font = '500 25px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(footLeft, footStartX, footMidY);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillRect(footStartX + leftW + sepGap, footMidY - 15, 2, 30);
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 25px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(footRight, footStartX + leftW + sepGap * 2 + 2, footMidY);

  // Main body: "Scan to Join"
  ctx.fillStyle = BRAND_GREEN;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 84px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Scan to Join', stX + stW / 2, stY + headH + 86);

  // Large central QR code
  const qrSize = 760;
  const qrX = stX + (stW - qrSize) / 2;
  const qrY = stY + headH + 148;
  if (qrImg) {
    ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
  }

  // 3 steps row
  const steps = [
    { num: '1', text: 'Open your phone camera' },
    { num: '2', text: 'Scan this QR code' },
    { num: '3', text: 'Enter your name & mobile number' },
  ];
  const stepPadX = 48;
  const stepGap = 20;
  const stepW = (stW - stepPadX * 2 - stepGap * 2) / 3;
  const stepY = qrY + qrSize + 36;
  const stepH = footY - stepY - 38;

  steps.forEach((step, idx) => {
    const sx = stX + stepPadX + idx * (stepW + stepGap);
    ctx.save();
    ctx.strokeStyle = STEP_BORDER;
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, sx, stepY, stepW, stepH, 24);
    ctx.stroke();

    // Number circle
    const cx = sx + stepW / 2;
    const cy = stepY + 46;
    ctx.fillStyle = BRAND_GREEN;
    ctx.beginPath();
    ctx.arc(cx, cy, 26, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 28px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(step.num, cx, cy + 1);

    // Step text
    ctx.fillStyle = STEP_INK;
    ctx.font = '600 28px Poppins, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const textLines = wrapLines(ctx, step.text, stepW - 28, 3);
    const lh = 35;
    const textTopY = cy + 54;
    textLines.forEach((line, li) => ctx.fillText(line, cx, textTopY + li * lh));
    ctx.restore();
  });

  ctx.restore();

  // Crisp green border stroke around the sticker
  ctx.save();
  ctx.strokeStyle = BRAND_GREEN;
  ctx.lineWidth = 10;
  drawRoundedRect(ctx, stX, stY, stW, stH, stRadius);
  ctx.stroke();
  ctx.restore();

  return canvas;
}

export async function renderMemberQrPosterDataUrl(options: {
  canteenName: string;
  joinUrl: string;
  logoUrl?: string;
}): Promise<string> {
  const canvas = await renderMemberQrPosterCanvas(options);
  return canvas.toDataURL('image/png');
}

function safeFileSlug(canteenName: string): string {
  const slug = String(canteenName || 'canteen')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'canteen';
}

export async function downloadMemberQrPng(dataUrl: string, canteenName: string): Promise<void> {
  const filename = `gocanteen-member-qr-${safeFileSlug(canteenName)}.png`;
  if (Capacitor.isNativePlatform()) {
    const base64 = dataUrl.split(',')[1] || '';
    await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache, recursive: true });
    const uri = await Filesystem.getUri({ path: filename, directory: Directory.Cache });
    try {
      await Share.share({
        title: filename,
        text: `${canteenName} Member QR Code`,
        url: uri.uri,
        dialogTitle: 'Save or share Member QR image',
      });
    } finally {
      try {
        await Filesystem.deleteFile({ path: filename, directory: Directory.Cache });
      } catch {}
    }
    return;
  }

  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function printMemberQrPoster(dataUrl: string, canteenName: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.addImage(dataUrl, 'PNG', 0, 0, 210, 297);
    const filename = `gocanteen-member-qr-${safeFileSlug(canteenName)}.pdf`;
    const blob = doc.output('blob');
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache, recursive: true });
    const uri = await Filesystem.getUri({ path: filename, directory: Directory.Cache });
    try {
      await Share.share({
        title: filename,
        text: `${canteenName} Member QR Poster (A4)`,
        url: uri.uri,
        dialogTitle: 'Print or share Member QR PDF',
      });
    } finally {
      try {
        await Filesystem.deleteFile({ path: filename, directory: Directory.Cache });
      } catch {}
    }
    return;
  }

  // Web print-only container + @media print rules
  const STYLE_ID = 'gocanteen-qr-print-style';
  const ROOT_ID = 'gocanteen-qr-print-root';
  document.getElementById(STYLE_ID)?.remove();
  document.getElementById(ROOT_ID)?.remove();

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    @media screen {
      #${ROOT_ID} { display: none !important; }
    }
    @media print {
      @page { size: A4 portrait; margin: 0; }
      body > *:not(#${ROOT_ID}) { display: none !important; }
      #${ROOT_ID} {
        display: flex !important;
        align-items: center;
        justify-content: center;
        width: 210mm;
        height: 297mm;
        margin: 0;
        padding: 0;
        background: #ffffff;
      }
      #${ROOT_ID} img {
        width: 210mm;
        height: 297mm;
        object-fit: contain;
        display: block;
      }
    }
  `;
  document.head.appendChild(style);

  const container = document.createElement('div');
  container.id = ROOT_ID;
  const img = document.createElement('img');
  img.src = dataUrl;
  img.alt = `${canteenName} Member QR Poster`;
  container.appendChild(img);
  document.body.appendChild(container);

  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    document.getElementById(STYLE_ID)?.remove();
    document.getElementById(ROOT_ID)?.remove();
  };
  window.addEventListener('afterprint', cleanup);
  window.setTimeout(cleanup, 60000);
  window.print();
}
