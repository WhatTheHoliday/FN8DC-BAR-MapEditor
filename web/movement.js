import { locale, t } from './i18n.js';
export const MOVEMENT_COLORS = {
  passable: [78, 195, 115],
  steep: [239, 103, 91],
  shallow: [245, 188, 78],
  deep: [194, 139, 235],
  narrow: [83, 180, 226],
  coastal: [72, 209, 195],
  naval: [92, 161, 255],
};

export function movementCell(overlay, depth, step, a, b, c, d) {
  if (overlay.kind === 'depth') {
    if (depth <= 0) return null;
    if (depth < overlay.shallowMin) return 'shallow';
    return depth < overlay.deepMin ? 'coastal' : 'naval';
  }
  if (overlay.kind === 'air') return 'passable';
  if (overlay.kind === 'ship') return depth < overlay.minDepth ? 'shallow' : 'passable';
  if (overlay.kind === 'hover' && depth > 0) return 'passable';
  if (overlay.maxDepth !== null && depth > overlay.maxDepth) return 'deep';

  // The terrain mesh uses triangles (a,b,c) and (d,c,b). A sharp diagonal should not disappear in an average.
  const maxRise = overlay.maxGradeSquared * step ** 2;
  return Math.max((b - a) ** 2 + (c - a) ** 2, (d - c) ** 2 + (d - b) ** 2) > maxRise + 1e-8 ?
    'steep' : 'passable';
}

const CELL_STATES = [null, 'passable', 'steep', 'shallow', 'deep'];
const CELL_CODES = Object.fromEntries(CELL_STATES.slice(1).map((state, index) => [state, index + 1]));

export function footprintSampler(bounds, cellsX, cellsZ, radiusX, radiusZ, stateAt) {
  const left = Math.max(0, bounds.x0 - radiusX), top = Math.max(0, bounds.z0 - radiusZ);
  const right = Math.min(cellsX - 1, bounds.x1 + radiusX), bottom = Math.min(cellsZ - 1, bounds.z1 + radiusZ);
  const width = right - left + 1, height = bottom - top + 1, stride = width + 1;
  const states = new Uint8Array(width * height);
  // A summed-area table checks the whole footprint in constant time at each center.
  const blocked = new Uint32Array(stride * (height + 1));
  for (let z = 0; z < height; z++) {
    let count = 0;
    for (let x = 0; x < width; x++) {
      const state = stateAt(left + x, top + z);
      states[z * width + x] = CELL_CODES[state] ?? 0;
      count += Number(state !== 'passable');
      const offset = z * stride + x + 1;
      blocked[offset + stride] = blocked[offset] + count;
    }
  }
  return (x, z) => {
    const column = x - left, row = z - top;
    const state = CELL_STATES[states[row * width + column]];
    if (state !== 'passable') return state;
    if (x < radiusX || x + radiusX >= cellsX || z < radiusZ || z + radiusZ >= cellsZ) return 'narrow';
    const x0 = column - radiusX, x1 = column + radiusX + 1;
    const z0 = (row - radiusZ) * stride, z1 = (row + radiusZ + 1) * stride;
    return blocked[z1 + x1] - blocked[z1 + x0] - blocked[z0 + x1] + blocked[z0 + x0] ? 'narrow' : state;
  };
}

const FACTIONS = { arm: 'Armada', cor: 'Cortex', leg: 'Legion', raptor: t('Raptoren'), scav: 'Scavenger',
  other: t('Weitere Einheiten'), profiles: t('Bewegungsprofile') };
const CATEGORIES = { tank: t('Panzer und Fahrzeuge'), kbot: 'Bots', hover: 'Hovercraft', ship: t('Schiffe und U-Boote'), air: t('Flugzeuge') };
const factionOrder = Object.keys(FACTIONS);
const categoryOrder = Object.keys(CATEGORIES);
const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });

export function setupMovementOverlay(view, requestCatalog) {
  const control = id => document.getElementById(id);
  const toggle = control('movement-overlay-toggle');
  const depthToggle = control('movement-depth-toggle');
  const panel = control('movement-panel');
  const loadStatus = control('movement-loading');
  const fields = control('movement-fields');
  const filter = control('movement-filter');
  const faction = control('movement-faction');
  const category = control('movement-category');
  const select = control('movement-profile');
  const limits = control('movement-limits');
  const legend = control('movement-legend');
  let choices = [], catalog = null, loading = null;
  let mode = null;
  let selected = 'profile:tank3';

  function showLegend(entries) {
    legend.replaceChildren(...entries.map(([key, label]) => {
      const item = document.createElement('li');
      const swatch = document.createElement('i');
      swatch.style.backgroundColor = `rgb(${MOVEMENT_COLORS[key].join(' ')})`;
      item.append(swatch, label);
      return item;
    }));
    legend.hidden = false;
  }

  function showOverlay() {
    if (!mode || !catalog) {
      legend.hidden = true;
      view.setMovementOverlay(null);
      return;
    }
    if (mode === 'depth') {
      const depths = catalog.profiles.filter(item => item.kind === 'ship' && item.minDepth > 0).map(item => item.minDepth);
      const shallowMin = depths.length ? Math.min(...depths) : 8;
      const deepMin = depths.length ? Math.max(...depths) : 15;
      view.setMovementOverlay({ kind: 'depth', shallowMin, deepMin });
      showLegend([
        ['shallow', t`Unter ${format.format(shallowMin)}`],
        ...(deepMin > shallowMin ? [['coastal', t`Flacher Tiefgang · ab ${format.format(shallowMin)}`]] : []),
        ['naval', t`Tiefer Tiefgang · ab ${format.format(deepMin)}`],
      ]);
      return;
    }
    const profile = choices.find(item => item.key === selected).profile;
    view.setMovementOverlay({ ...profile, maxGradeSquared: Math.tan(profile.maxSlope * Math.PI / 180) ** 2 });
    const stats = [];
    if (profile.maxSlope !== null) stats.push(t`Hang bis ${format.format(profile.maxSlope)}°`);
    if (profile.kind === 'ship') stats.push(t`Tiefgang ab ${format.format(profile.minDepth)}`);
    if (profile.kind === 'ground' && profile.maxDepth !== null) stats.push(t`Wassertiefe bis ${format.format(profile.maxDepth)}`);
    if (profile.kind === 'hover') stats.push(t('Jede Wassertiefe'));
    if (profile.footprint) stats.push(t`Stellfläche ${profile.footprint.map(axis => format.format(axis)).join(' × ')}`);
    limits.value = [profile.id.toUpperCase(), ...stats].join(' · ');
    showLegend([
      ['passable', t('Passierbar')],
      ...(profile.footprint?.some(axis => axis > 8) ? [['narrow', t('Zu eng')]] : []),
      ...(profile.maxSlope !== null ? [['steep', t('Zu steil')]] : []),
      ...(profile.kind === 'ship' ? [['shallow', t('Zu flach')]] : []),
      ...(profile.maxDepth !== null ? [['deep', t('Zu tief')]] : []),
    ]);
  }

  function fillChoices() {
    const query = filter.value.trim().toLocaleLowerCase('de');
    const matches = choices.filter(item => (faction.value === '' || item.faction === faction.value) &&
      (category.value === '' || item.profile.category === category.value) &&
      item.label.toLocaleLowerCase('de').includes(query));
    const groups = new Map();
    for (const item of matches) {
      const type = CATEGORIES[item.profile.category];
      const label = faction.value ? type : item.faction === 'profiles' ? FACTIONS.profiles : `${FACTIONS[item.faction]} · ${type}`;
      if (!groups.has(label)) groups.set(label, Object.assign(document.createElement('optgroup'), { label }));
      groups.get(label).append(new Option(item.label, item.key));
    }
    const placeholder = new Option(matches.length ? t('Einheit oder Profil wählen') : t('Keine Treffer'), '');
    placeholder.disabled = true;
    select.replaceChildren(placeholder, ...groups.values());
    select.disabled = !matches.length;
    select.value = matches.some(item => item.key === selected) ? selected : '';
  }

  function fillFilters() {
    const factions = new Set(choices.map(item => item.faction));
    const categories = new Set(choices.map(item => item.profile.category));
    const currentFaction = faction.value, currentCategory = category.value;
    faction.replaceChildren(new Option(t('Alle Fraktionen'), ''),
      ...factionOrder.filter(id => factions.has(id)).map(id => new Option(FACTIONS[id], id)));
    category.replaceChildren(new Option(t('Alle Typen'), ''),
      ...categoryOrder.filter(id => categories.has(id)).map(id => new Option(CATEGORIES[id], id)));
    faction.value = factions.has(currentFaction) ? currentFaction : '';
    category.value = categories.has(currentCategory) ? currentCategory : '';
  }

  function showControls() {
    panel.hidden = !mode || (mode === 'depth' && Boolean(catalog));
    fields.hidden = mode !== 'unit' || !catalog;
    loadStatus.hidden = Boolean(catalog);
    toggle.setAttribute('aria-pressed', String(mode === 'unit'));
    toggle.setAttribute('aria-expanded', String(mode === 'unit'));
    depthToggle.setAttribute('aria-pressed', String(mode === 'depth'));
  }

  async function load() {
    if (loading) return loading;
    showControls();
    loadStatus.textContent = t('Bewegungsprofile werden aus BAR geladen …');
    const request = requestCatalog();
    loading = request;
    try {
      const result = await request;
      if (loading !== request) return;
      catalog = result;
      const profiles = new Map(catalog.profiles.map(profile => [profile.id, profile]));
      choices = [
        ...catalog.profiles.map(profile => ({ key: `profile:${profile.id}`,
          label: `${profile.id.toUpperCase()} · ${CATEGORIES[profile.category]}`, faction: 'profiles', profile })),
        ...catalog.units.map(unit => ({ key: `unit:${unit.id}`, label: `${unit.name} · ${unit.id}`,
          faction: unit.faction, profile: profiles.get(unit.profile) })),
      ];
      choices.sort((a, b) => factionOrder.indexOf(a.faction) - factionOrder.indexOf(b.faction) ||
        categoryOrder.indexOf(a.profile.category) - categoryOrder.indexOf(b.profile.category));
      if (!choices.some(item => item.key === selected)) selected = choices[0].key;
      fillFilters();
      fillChoices();
      showControls();
      showOverlay();
    } catch (error) {
      if (loading === request) loadStatus.textContent = error.message;
    } finally {
      if (loading === request) loading = null;
    }
  }

  function setMode(next) {
    mode = mode === next ? null : next;
    showControls();
    if (mode && !catalog) load();
    else showOverlay();
  }
  toggle.addEventListener('click', () => setMode('unit'));
  depthToggle.addEventListener('click', () => setMode('depth'));
  faction.addEventListener('change', fillChoices);
  category.addEventListener('change', fillChoices);
  filter.addEventListener('input', fillChoices);
  select.addEventListener('change', () => {
    selected = select.value;
    showOverlay();
  });
  return () => {
    catalog = loading = null;
    showControls();
    showOverlay();
    if (mode) load();
  };
}
