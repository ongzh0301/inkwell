// Page size, paper templates and the template picker. Units are A4 at 96 dpi.

export const PAGE_W = 794;
export const PAGE_H = 1123;
export const PAGE_GAP = 28;

export const PAPERS = [
  { id: 'lined', name: 'Lined', hint: 'Everyday notes' },
  { id: 'cornell', name: 'Cornell', hint: 'Cues, notes, summary' },
  { id: 'grid', name: 'Grid', hint: 'Maths and diagrams' },
  { id: 'dots', name: 'Dotted', hint: 'Sketches and layouts' },
  { id: 'todo', name: 'To-do', hint: 'Checklists' },
  { id: 'blank', name: 'Blank', hint: 'Drawing' },
];

export const PAPER_COLORS = [
  { id: 'white', name: 'White', c: '#ffffff', d: '#222226' },
  { id: 'cream', name: 'Cream', c: '#fbf6e8', d: '#26241f' },
  { id: 'yellow', name: 'Yellow', c: '#fdf4c9', d: '#28261b' },
  { id: 'gray', name: 'Gray', c: '#f0f1f3', d: '#1d1f23' },
];

export const paperColor = (id, dark = false) => {
  const p = PAPER_COLORS.find((x) => x.id === id) || PAPER_COLORS[0];
  return dark ? p.d : p.c;
};

function hLines(ctx, y0, y1, step, x0 = 0, x1 = PAGE_W) {
  for (let y = y0; y < y1; y += step) {
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
  }
}

/** Draws the paper. `ctx` must already be in page units; `z` = device px per unit (for hairlines). */
export function drawPaper(ctx, paper, z, color, dark = false) {
  ctx.fillStyle = paperColor(color, dark);
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  const lw = Math.max(0.5, 1 / z);
  const rule = dark ? 'rgba(150,175,220,0.2)' : 'rgba(70,110,170,0.26)';
  const margin = dark ? 'rgba(240,110,110,0.32)' : 'rgba(220,80,80,0.35)';
  const strong = dark ? 'rgba(150,175,220,0.38)' : 'rgba(70,110,170,0.45)';
  const label = dark ? 'rgba(170,185,215,0.55)' : 'rgba(70,100,150,0.55)';

  if (paper === 'lined') {
    ctx.beginPath();
    hLines(ctx, 108, PAGE_H - 30, 32);
    ctx.strokeStyle = rule;
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(84, 0);
    ctx.lineTo(84, PAGE_H);
    ctx.strokeStyle = margin;
    ctx.stroke();
  } else if (paper === 'cornell') {
    // Title strip, cue column on the left, notes on the right, summary at the bottom.
    const top = 96, cue = 228, sum = PAGE_H - 230;
    ctx.beginPath();
    hLines(ctx, top + 32, sum - 8, 32, cue, PAGE_W);
    hLines(ctx, sum + 64, PAGE_H - 30, 32);
    ctx.strokeStyle = rule;
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, top);
    ctx.lineTo(PAGE_W, top);
    ctx.moveTo(cue, top);
    ctx.lineTo(cue, sum);
    ctx.moveTo(0, sum);
    ctx.lineTo(PAGE_W, sum);
    ctx.strokeStyle = strong;
    ctx.lineWidth = Math.max(1.2, 1.6 / z);
    ctx.stroke();
    ctx.fillStyle = label;
    ctx.font = '600 13px -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText('CUES', 24, top + 14);
    ctx.fillText('NOTES', cue + 22, top + 14);
    ctx.fillText('SUMMARY', 24, sum + 14);
  } else if (paper === 'todo') {
    ctx.beginPath();
    hLines(ctx, 120, PAGE_H - 40, 44);
    ctx.strokeStyle = rule;
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.beginPath();
    for (let y = 120; y < PAGE_H - 40; y += 44) ctx.rect(56, y - 30, 18, 18);
    ctx.strokeStyle = strong;
    ctx.lineWidth = Math.max(1.2, 1.4 / z);
    ctx.stroke();
  } else if (paper === 'grid') {
    ctx.beginPath();
    for (let x = 22; x < PAGE_W; x += 25) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, PAGE_H);
    }
    hLines(ctx, 24, PAGE_H, 25);
    ctx.strokeStyle = dark ? 'rgba(160,180,220,0.13)' : 'rgba(70,100,150,0.16)';
    ctx.lineWidth = lw;
    ctx.stroke();
  } else if (paper === 'dots') {
    const r = Math.max(0.9, 1.2 / z);
    ctx.beginPath();
    for (let x = 22; x < PAGE_W; x += 25) {
      for (let y = 24; y < PAGE_H; y += 25) ctx.rect(x - r, y - r, r * 2, r * 2);
    }
    ctx.fillStyle = dark ? 'rgba(170,185,215,0.3)' : 'rgba(60,80,120,0.3)';
    ctx.fill();
  }
}

/** A small rendered preview of a paper template. */
function previewCanvas(paper, color, dark, widthCss) {
  const cv = document.createElement('canvas');
  cv.className = 'paper-preview';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(widthCss * dpr);
  cv.height = Math.round(widthCss * (PAGE_H / PAGE_W) * dpr);
  const ctx = cv.getContext('2d');
  const s = cv.width / PAGE_W;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  drawPaper(ctx, paper, s * 0.6, color, dark);
  return cv;
}

/**
 * Template + paper colour picker with real previews.
 * onPick({ paper }) or onPick({ paperColor }).
 */
export function paperPicker(current, currentColor, onPick, dark = false, { size = 'normal' } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'paper-wrap';
  const grid = document.createElement('div');
  grid.className = 'paper-picker' + (size === 'large' ? ' large' : '');
  const colors = document.createElement('div');
  colors.className = 'paper-colors';
  const w = size === 'large' ? 92 : 64;

  const paint = () => {
    grid.querySelectorAll('.paper-opt').forEach((b) => {
      const old = b.querySelector('canvas');
      old.width = old.height = 0;
      old.replaceWith(previewCanvas(b.dataset.paper, currentColor, dark, w));
    });
  };

  for (const p of PAPERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'paper-opt' + (p.id === current ? ' on' : '');
    b.dataset.paper = p.id;
    const name = document.createElement('span');
    name.className = 'paper-name';
    name.textContent = p.name;
    b.append(previewCanvas(p.id, currentColor, dark, w), name);
    if (size === 'large') {
      const hint = document.createElement('span');
      hint.className = 'paper-hint';
      hint.textContent = p.hint;
      b.append(hint);
    }
    b.addEventListener('click', () => {
      current = p.id;
      grid.querySelectorAll('.paper-opt').forEach((x) => x.classList.toggle('on', x === b));
      onPick({ paper: p.id });
    });
    grid.append(b);
  }
  for (const c of PAPER_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'paper-color' + (c.id === currentColor ? ' on' : '');
    b.style.setProperty('--c', dark ? c.d : c.c);
    b.setAttribute('aria-label', `${c.name} paper`);
    b.title = c.name;
    b.addEventListener('click', () => {
      currentColor = c.id;
      colors.querySelectorAll('.paper-color').forEach((x) => x.classList.toggle('on', x === b));
      paint();
      onPick({ paperColor: c.id });
    });
    colors.append(b);
  }
  wrap.append(grid, colors);
  return wrap;
}
