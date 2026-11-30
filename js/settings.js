const KEY = 'inkwell.settings.v1';

const TOOLS = ['hand', 'pen', 'pencil', 'hl', 'eraser', 'lasso', 'text', 'tape'];

const defaults = () => ({
  fingerDraw: false,
  pressure: true,
  shapeSnap: true,
  eraserMode: 'stroke',
  theme: 'auto',
  tool: 'pen',
  paper: 'lined',
  paperColor: 'white',
  sort: 'updated',
  prevTool: 'eraser',
  holdMenu: true,        // press and hold the pen to open the tool wheel
  scribbleErase: true,   // scratch over writing to delete it
  fingerDoubleTap: true, // double-tap with a finger = previous tool
  tapGestures: true,     // two-finger tap = undo, three-finger tap = redo
  fullScreen: false,     // hide the iPad's clock/battery strip (goes full screen on the first tap)
  pressureCurve: 'normal',
  favPos: 'left',       // side the dock snapped to last
  favHidden: false,
  favY: 0.5,            // dock's vertical position (0 = top, 1 = bottom)
  favCollapsed: false,
  favorites: [
    { tool: 'pen', color: '#1d1d22', size: 2.4, style: 'pen' },
    { tool: 'pen', color: '#2457d6', size: 2.4, style: 'pen' },
    { tool: 'pen', color: '#d63a3a', size: 2.4, style: 'pen' },
    { tool: 'hl', color: '#ffe14a', size: 16 },
  ],
  tools: {
    pen: { color: '#1d1d22', size: 2.4, sizes: [1.4, 2.4, 4], style: 'pen', alpha: 1, smooth: 0.4 },
    pencil: { color: '#3c3c43', size: 2, sizes: [1.2, 2, 3.4], alpha: 1, smooth: 0.4 },
    hl: { color: '#ffe14a', size: 16, sizes: [10, 16, 24] },
    eraser: { size: 16, sizes: [8, 16, 32] },
    text: { color: '#1d1d22', size: 18, sizes: [14, 18, 26] },
    tape: { color: '#f2b33d' },
  },
  custom: { pen: '#e07b00', pencil: '#7a5230', hl: '#c9a6ff', text: '#e07b00' },
});

function load() {
  const d = defaults();
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (Number.isFinite(s.favY)) d.favY = Math.min(1, Math.max(0, s.favY));
    if (s.favPos === 'off') {
      s.favPos = 'left';
      s.favHidden = true;
    }
    if (!['left', 'right'].includes(s.favPos)) delete s.favPos;
    for (const k of ['fingerDraw', 'pressure', 'shapeSnap', 'holdMenu', 'scribbleErase', 'fingerDoubleTap', 'favCollapsed', 'favHidden', 'tapGestures', 'fullScreen']) {
      if (typeof s[k] === 'boolean') d[k] = s[k];
    }
    for (const k of ['eraserMode', 'paper', 'paperColor', 'sort', 'pressureCurve', 'favPos']) if (typeof s[k] === 'string') d[k] = s[k];
    if (TOOLS.includes(s.prevTool)) d.prevTool = s.prevTool;
    if (Array.isArray(s.favorites)) {
      d.favorites = s.favorites
        .filter((f) => f && ['pen', 'pencil', 'hl'].includes(f.tool) && typeof f.color === 'string' && Number.isFinite(f.size))
        .slice(0, 8);
    }
    if (['light', 'dark', 'auto'].includes(s.theme)) d.theme = s.theme;
    if (TOOLS.includes(s.tool)) d.tool = s.tool;
    for (const t of Object.keys(d.tools)) {
      const saved = s.tools?.[t];
      if (!saved) continue;
      for (const [k, v] of Object.entries(saved)) {
        if (k === 'sizes' && !(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) continue;
        d.tools[t][k] = v;
      }
    }
    Object.assign(d.custom, s.custom);
    if (d.tools.pen.style === 'pencil') d.tools.pen.style = 'pen'; // Pencil is its own tool now
  } catch {
    /* keep defaults */
  }
  return d;
}

export const settings = load();

export function saveSettings() {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* storage full or blocked: settings just won't persist */
  }
}
