'use strict';

/*
 * DALEBI AUTO GAMER
 * Android-first hybrid client (Capacitor + vanilla JS).
 *
 * Honesty rules built into this code:
 * - Offer attribution is never claimed without platform confirmation.
 * - Rewards are never marked credited by DALEBI itself.
 * - Automation requires explicit platform + game permission confirmation.
 * - AI vision, cloud Android and cloud sync need real provider endpoints.
 * - Unknown APK files are never installed.
 */

const STORAGE_KEY = 'dalebi-auto-gamer-v1';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const PLATFORM_ADAPTERS = [
  {
    name: 'Freecash',
    hosts: ['freecash.com', 'www.freecash.com'],
    detect(url) { return this.hosts.includes(url.hostname.toLowerCase()); }
  },
  {
    name: 'Mistplay',
    hosts: ['mistplay.com', 'www.mistplay.com'],
    detect(url) { return this.hosts.includes(url.hostname.toLowerCase()); }
  },
  {
    name: 'Testerup',
    hosts: ['testerup.com', 'www.testerup.com'],
    detect(url) { return this.hosts.includes(url.hostname.toLowerCase()); }
  },
  {
    name: 'Swagbucks',
    hosts: ['swagbucks.com', 'www.swagbucks.com'],
    detect(url) { return this.hosts.includes(url.hostname.toLowerCase()); }
  },
  {
    name: 'InboxDollars',
    hosts: ['inboxdollars.com', 'www.inboxdollars.com'],
    detect(url) { return this.hosts.includes(url.hostname.toLowerCase()); }
  }
];

const REWARD_STATUSES = [
  ['available', 'Available'],
  ['completed', 'Completed by user'],
  ['pending', 'Pending verification'],
  ['confirmed', 'Platform confirmed'],
  ['credited', 'Credited on platform']
];

const defaultState = () => ({
  version: 1,
  games: [],
  history: [],
  settings: {
    cloudEndpoint: '',
    visionEndpoint: '',
    cloudAndroidEndpoint: ''
  },
  automation: {
    status: 'idle',
    gameId: '',
    environment: 'local',
    strategy: 'observe',
    startedAt: null,
    log: []
  }
});

let state = loadState();
let activeManualSession = null;
let qrStream = null;
let qrTimer = null;
let toastTimer = null;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    return {
      ...base,
      ...parsed,
      games: Array.isArray(parsed.games) ? parsed.games : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      settings: { ...base.settings, ...(parsed.settings || {}) },
      automation: { ...base.automation, ...(parsed.automation || {}), status: 'idle' }
    };
  } catch {
    return defaultState();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  updateSyncLabel();
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[char]));
}

function safeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function formatDate(value) {
  if (!value) return 'Never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

function formatDuration(seconds = 0) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function addHistory(type, title, detail = '', gameId = '') {
  state.history.unshift({
    id: uid('history'),
    type,
    title,
    detail,
    gameId,
    createdAt: new Date().toISOString()
  });
  state.history = state.history.slice(0, 500);
}

function nativeBridge() {
  return window.Capacitor?.Plugins?.GameBridge || null;
}

async function openExternal(url) {
  const parsed = safeUrl(url);
  if (!parsed) {
    toast('That link is missing or invalid.');
    return false;
  }
  const browser = window.Capacitor?.Plugins?.Browser;
  try {
    if (browser?.open) await browser.open({ url: parsed.href });
    else window.open(parsed.href, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    window.open(parsed.href, '_blank', 'noopener,noreferrer');
    return true;
  }
}

function titleFromSlug(value) {
  return decodeURIComponent(value || '')
    .replace(/[-_+]+/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase())
    .trim();
}

function analyseOffer(rawUrl) {
  const url = safeUrl(rawUrl);
  if (!url) return null;

  const adapter = PLATFORM_ADAPTERS.find(item => item.detect(url));
  const params = url.searchParams;
  const packageName =
    params.get('id') ||
    params.get('package') ||
    params.get('package_name') ||
    params.get('app_id') ||
    params.get('bundle_id') ||
    '';

  const isPlayStore = url.hostname === 'play.google.com';
  const isAppleStore = url.hostname === 'apps.apple.com';
  const appleId = isAppleStore ? (url.pathname.match(/id(\d+)/)?.[1] || '') : '';

  const pathParts = url.pathname.split('/').filter(Boolean);
  const ignored = new Set(['offer', 'offers', 'game', 'games', 'app', 'apps', 'details', 'store', 'us', 'en']);
  const slug = [...pathParts].reverse().find(part => !ignored.has(part.toLowerCase()) && !/^id\d+$/.test(part)) || '';
  const guessedName = titleFromSlug(params.get('name') || params.get('title') || params.get('game') || slug);

  let storeUrl = '';
  if (isPlayStore || isAppleStore) storeUrl = url.href;
  else if (/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(packageName)) {
    storeUrl = `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageName)}`;
  }

  return {
    originalUrl: url.href,
    platform: adapter?.name || (isPlayStore || isAppleStore ? 'Other' : 'Other'),
    recognisedPlatform: Boolean(adapter),
    host: url.hostname,
    guessedName,
    packageName: /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(packageName) ? packageName : '',
    appleId,
    storeUrl,
    attributionStatus: 'unconfirmed',
    note: adapter
      ? `${adapter.name} link recognised. Attribution still needs confirmation inside ${adapter.name}.`
      : 'Generic link saved unchanged. DALEBI cannot confirm tracking or attribution for this platform automatically.'
  };
}

function renderImportPreview(analysis) {
  const preview = $('#importPreview');
  const notice = $('#importNotice');
  if (!analysis) {
    preview.className = 'preview-empty';
    preview.textContent = 'No offer analysed yet.';
    notice.textContent = 'Paste a Freecash, Mistplay, Testerup or other legitimate offer link to detect what is possible.';
    return;
  }

  notice.textContent = analysis.note;
  preview.className = 'preview-grid';
  preview.innerHTML = `
    <div><span>Platform</span><strong>${escapeHtml(analysis.platform)}</strong></div>
    <div><span>Source host</span><strong>${escapeHtml(analysis.host)}</strong></div>
    <div><span>Detected game</span><strong>${escapeHtml(analysis.guessedName || 'Enter manually')}</strong></div>
    <div><span>Package</span><strong>${escapeHtml(analysis.packageName || 'Not present in URL')}</strong></div>
    <div><span>Store listing</span><strong>${analysis.storeUrl ? 'Detected / constructed from package' : 'Enter manually'}</strong></div>
    <div><span>Attribution</span><strong>Unconfirmed</strong></div>
  `;
}

function applyOfferAnalysis() {
  const analysis = analyseOffer($('#offerUrl').value);
  renderImportPreview(analysis);
  if (!analysis) return null;

  $('#platform').value = analysis.platform;
  if (analysis.guessedName && !$('#gameName').value.trim()) $('#gameName').value = analysis.guessedName;
  if (analysis.packageName && !$('#packageName').value.trim()) $('#packageName').value = analysis.packageName;
  if (analysis.storeUrl && !$('#storeUrl').value.trim()) $('#storeUrl').value = analysis.storeUrl;
  return analysis;
}

function parseMilestones(text) {
  return String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const [title, reward = ''] = line.split('|').map(part => part.trim());
      return {
        id: uid('milestone'),
        title,
        reward,
        status: 'available',
        updatedAt: new Date().toISOString()
      };
    });
}

function gameProgress(game) {
  if (!game.milestones?.length) return 0;
  const done = game.milestones.filter(m => ['completed', 'pending', 'confirmed', 'credited'].includes(m.status)).length;
  return Math.round((done / game.milestones.length) * 100);
}

function isGameActive(game) {
  return game.gameplayStatus === 'active' || activeManualSession?.gameId === game.id;
}

function isGameCompleted(game) {
  return game.milestones?.length > 0 && game.milestones.every(m => ['confirmed', 'credited'].includes(m.status));
}

function allMilestones() {
  return state.games.flatMap(game => (game.milestones || []).map(milestone => ({ game, milestone })));
}

function statCard(label, value, detail) {
  return `<article class="stat-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(detail)}</small></article>`;
}

function gameIcon(game, sizeClass = '') {
  const initial = escapeHtml((game.name || 'G').trim().charAt(0).toUpperCase() || 'G');
  if (game.iconUrl && safeUrl(game.iconUrl)) {
    return `<img class="game-icon ${sizeClass}" src="${escapeHtml(game.iconUrl)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=&quot;game-icon ${sizeClass}&quot;>${initial}</div>'">`;
  }
  return `<div class="game-icon ${sizeClass}">${initial}</div>`;
}

function renderDashboard() {
  const milestones = allMilestones();
  const installed = state.games.filter(game => game.installationStatus === 'installed').length;
  const active = state.games.filter(isGameActive).length;
  const completed = milestones.filter(({ milestone }) =>
    ['completed', 'pending', 'confirmed', 'credited'].includes(milestone.status)).length;
  const credited = milestones.filter(({ milestone }) => milestone.status === 'credited').length;
  const pending = milestones.filter(({ milestone }) => milestone.status === 'pending').length;
  const totalPlaytime = state.games.reduce((sum, game) => sum + (Number(game.totalPlaytimeSeconds) || 0), 0);

  $('#statsGrid').innerHTML = [
    statCard('Total games', state.games.length, 'Saved game records'),
    statCard('Installed games', installed, 'Confirmed on this device'),
    statCard('Active games', active, 'Currently in progress'),
    statCard('Completed milestones', completed, `${credited} credited • ${pending} pending`),
    statCard('Recorded playtime', formatDuration(totalPlaytime), 'Manual + permitted sessions'),
    statCard('Reward platforms', new Set(state.games.map(g => g.platform)).size, 'Connected by saved offers'),
    statCard('Pending verification', pending, 'Waiting for platform review'),
    statCard('Credited rewards', credited, 'Confirmed by you on platform')
  ].join('');

  const activeGames = state.games.filter(game => isGameActive(game) || game.gameplayStatus === 'active').slice(0, 5);
  $('#activeGames').innerHTML = activeGames.length ? activeGames.map(game => `
    <div class="list-row">
      ${gameIcon(game)}
      <div class="grow"><strong>${escapeHtml(game.name)}</strong><small>${escapeHtml(game.platform)} • Level ${escapeHtml(game.currentLevel || '—')} • ${formatDuration(game.totalPlaytimeSeconds)}</small></div>
      <span class="badge green">${gameProgress(game)}%</span>
    </div>
  `).join('') : '<div class="empty">No active games yet. Import an offer or start a manual session from My Games.</div>';

  $('#recentActivity').innerHTML = state.history.length ? state.history.slice(0, 6).map(item => `
    <div class="list-row">
      <div class="game-icon">◷</div>
      <div class="grow"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail || formatDate(item.createdAt))}</small></div>
    </div>
  `).join('') : '<div class="empty">Your imports, sessions and milestone updates will appear here.</div>';
}

function filteredGames() {
  const query = $('#gameSearch').value.trim().toLowerCase();
  const filter = $('#gameFilter').value;
  return state.games.filter(game => {
    const matchesQuery = !query || `${game.name} ${game.platform} ${game.packageName}`.toLowerCase().includes(query);
    const matchesFilter =
      filter === 'all' ||
      (filter === 'installed' && game.installationStatus === 'installed') ||
      (filter === 'not-installed' && game.installationStatus !== 'installed') ||
      (filter === 'active' && isGameActive(game)) ||
      (filter === 'completed' && isGameCompleted(game));
    return matchesQuery && matchesFilter;
  });
}

function milestoneOptions(selected) {
  return REWARD_STATUSES.map(([value, label]) =>
    `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
}

function renderGames() {
  const games = filteredGames();
  $('#gamesGrid').innerHTML = games.length ? games.map(game => {
    const sessionRunning = activeManualSession?.gameId === game.id;
    const progress = gameProgress(game);
    return `
    <article class="game-card" data-game-card="${game.id}">
      <div class="game-card-head">
        ${gameIcon(game)}
        <div class="grow">
          <h3>${escapeHtml(game.name)}</h3>
          <span class="badge">${escapeHtml(game.platform)}</span>
          <span class="badge ${game.installationStatus === 'installed' ? 'green' : 'amber'}">${escapeHtml(game.installationStatus.replace('-', ' '))}</span>
        </div>
      </div>

      <div class="game-meta">
        <div><span>Level</span><strong>${escapeHtml(game.currentLevel || 'Not recorded')}</strong></div>
        <div><span>Playtime</span><strong>${formatDuration(game.totalPlaytimeSeconds)}</strong></div>
        <div><span>Last played</span><strong>${escapeHtml(formatDate(game.lastPlayedAt))}</strong></div>
        <div><span>Installed</span><strong>${escapeHtml(formatDate(game.installedAt))}</strong></div>
        <div><span>Package</span><strong>${escapeHtml(game.packageName || 'Not set')}</strong></div>
        <div><span>Attribution</span><strong>${escapeHtml(game.attributionStatus || 'unconfirmed')}</strong></div>
      </div>

      <div class="progress" aria-label="${progress}% milestone progress"><i style="width:${progress}%"></i></div>
      <p class="hint">${progress}% of milestones completed or beyond</p>
      ${game.notes ? `<p class="muted">${escapeHtml(game.notes)}</p>` : ''}

      <div class="milestone-list">
        ${(game.milestones || []).map(milestone => `
          <div class="milestone">
            <div class="grow"><strong>${escapeHtml(milestone.title)}</strong><small>${escapeHtml(milestone.reward || 'Reward not specified')}</small></div>
            <select data-milestone-status="${milestone.id}" data-game-id="${game.id}" aria-label="Milestone status">
              ${milestoneOptions(milestone.status)}
            </select>
          </div>
        `).join('') || '<div class="empty">No milestones recorded.</div>'}
      </div>

      <div class="card-actions">
        ${game.offerUrl ? `<button class="primary-btn" data-action="open-offer" data-id="${game.id}">Open offer</button>` : ''}
        ${game.storeUrl ? `<button class="ghost-btn" data-action="open-store" data-id="${game.id}">Store</button>` : ''}
        <button class="ghost-btn" data-action="launch" data-id="${game.id}">Launch</button>
        <button class="${sessionRunning ? 'danger-btn' : 'ghost-btn'}" data-action="toggle-session" data-id="${game.id}">
          ${sessionRunning ? 'Stop session' : 'Start manual session'}
        </button>
        <button class="ghost-btn" data-action="edit-progress" data-id="${game.id}">Edit progress</button>
        <button class="ghost-btn" data-action="check-installed" data-id="${game.id}">Check installed</button>
        ${game.offerUrl ? `<button class="ghost-btn" data-action="delete-offer" data-id="${game.id}">Delete offer URL</button>` : ''}
        <button class="danger-btn" data-action="delete-game" data-id="${game.id}">Delete record</button>
      </div>
    </article>`;
  }).join('') : '<div class="empty">No games match this view. Add your first legitimate game offer.</div>';

  const autoSelect = $('#autoGame');
  const previous = autoSelect.value;
  autoSelect.innerHTML = state.games.length
    ? state.games.map(game => `<option value="${game.id}">${escapeHtml(game.name)} — ${escapeHtml(game.platform)}</option>`).join('')
    : '<option value="">Add a game first</option>';
  if (state.games.some(game => game.id === previous)) autoSelect.value = previous;
}

function renderRewards() {
  const items = allMilestones();
  const count = status => items.filter(({ milestone }) => milestone.status === status).length;
  $('#rewardStats').innerHTML = REWARD_STATUSES.map(([status, label]) =>
    statCard(label, count(status), status === 'credited' ? 'User-confirmed on platform' : 'Milestone records')
  ).join('');

  $('#rewardList').innerHTML = items.length ? items.map(({ game, milestone }) => `
    <div class="list-row">
      ${gameIcon(game)}
      <div class="grow">
        <strong>${escapeHtml(milestone.title)}</strong>
        <small>${escapeHtml(game.name)} • ${escapeHtml(game.platform)} • ${escapeHtml(milestone.reward || 'Reward not specified')}</small>
      </div>
      <span class="badge ${milestone.status === 'credited' ? 'green' : milestone.status === 'pending' ? 'amber' : ''}">
        ${escapeHtml(REWARD_STATUSES.find(([value]) => value === milestone.status)?.[1] || milestone.status)}
      </span>
    </div>
  `).join('') : '<div class="empty">No milestones yet. Add milestones when importing a game offer.</div>';
}

function renderHistory() {
  $('#historyList').innerHTML = state.history.length ? state.history.map(item => `
    <div class="list-row">
      <div class="game-icon">◷</div>
      <div class="grow"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail || '')}</small></div>
      <small>${escapeHtml(formatDate(item.createdAt))}</small>
    </div>
  `).join('') : '<div class="empty">No history yet.</div>';
}

function renderAutomationLog() {
  const log = state.automation.log || [];
  $('#autoStatus').textContent = state.automation.status.replace('-', ' ');
  $('#autoMonitor').innerHTML = log.length
    ? log.map(entry => `<div><time>${escapeHtml(new Date(entry.at).toLocaleTimeString())}</time>${escapeHtml(entry.message)}</div>`).join('')
    : '<div>Monitor ready. No automation session has run.</div>';
  $('#autoMonitor').scrollTop = $('#autoMonitor').scrollHeight;
}

function renderSettings() {
  $('#cloudEndpoint').value = state.settings.cloudEndpoint || '';
  $('#visionEndpoint').value = state.settings.visionEndpoint || '';
  $('#cloudAndroidEndpoint').value = state.settings.cloudAndroidEndpoint || '';
  updateSyncLabel();
}

function updateSyncLabel() {
  $('#syncStatus').textContent = state.settings.cloudEndpoint ? 'Cloud endpoint set' : 'Local mode';
}

function renderAll() {
  renderDashboard();
  renderGames();
  renderRewards();
  renderHistory();
  renderAutomationLog();
  renderSettings();
}

function showView(view) {
  $$('.view').forEach(section => section.classList.toggle('active', section.id === `view-${view}`));
  $$('#mainNav button, #bottomNav button').forEach(button =>
    button.classList.toggle('active', button.dataset.view === view));
  $('function toggleManualSession(game) {
  if (activeManualSession?.gameId === game.id) {
    const seconds = Math.max(1, Math.round((Date.now() - activeManualSession.startedAt) / 1000));
    game.totalPlaytimeSeconds = (Number(game.totalPlaytimeSeconds) || 0) + seconds;
    game.lastPlayedAt = new Date().toISOString();
    game.gameplayStatus = 'active';
    addHistory('session', `${game.name} manual session ended`, `Recorded ${formatDuration(seconds)}.`, game.id);
    activeManualSession = null;
    toast(`Session saved: ${formatDuration(seconds)}`);
  } else {
    if (activeManualSession) {
      toast('Stop the current manual session first.');
      return;
    }
    activeManualSession = { gameId: game.id, startedAt: Date.now() };
    game.gameplayStatus = 'active';
    game.lastPlayedAt = new Date().toISOString();
    addHistory('session', `${game.name} manual session started`, 'Manual gameplay timer running.', game.id);
    toast(`Manual session started for ${game.name}.`);
  }
  saveState(); renderAll();
}

function editProgress(game) {
  const level = prompt('Current level:', game.currentLevel || '');
  if (level === null) return;
  const notes = prompt('Progress notes:', game.notes || '');
  if (notes === null) return;
  const installed = confirm('Mark this game as installed on this device? Choose Cancel to leave installation status unchanged.');
  game.currentLevel = level.trim();
  game.notes = notes.trim();
  if (installed) {
    game.installationStatus = 'installed';
    game.installedAt ||= new Date().toISOString();
  }
  addHistory('progress', `${game.name} progress updated`,
    `Level: ${game.currentLevel || 'not recorded'}.`, game.id);
  saveState(); renderAll();
  toast('Progress saved.');
}

function updateMilestoneStatus(gameId, milestoneId, status) {
  const game = state.games.find(item => item.id === gameId);
  const milestone = game?.milestones.find(item => item.id === milestoneId);
  if (!game || !milestone) return;

  if (status === 'credited' &&
      !confirm('Only choose Credited after the reward platform itself shows the reward in your balance. Continue?')) {
    renderAll();
    return;
  }

  milestone.status = status;
  milestone.updatedAt = new Date().toISOString();
  addHistory('reward', `${game.name}: ${milestone.title}`,
    `Status changed to ${REWARD_STATUSES.find(([value]) => value === status)?.[1] || status}.`, game.id);
  saveState(); renderAll();
}

function automationLog(message) {
  state.automation.log = [
    ...(state.automation.log || []),
    { at: new Date().toISOString(), message }
  ].slice(-200);
  renderAutomationLog();
}

function validateTapSequence(text) {
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed) || !parsed.length || parsed.length > 100) {
    throw new Error('Tap sequence must contain 1–100 actions.');
  }
  return parsed.map((action, index) => {
    if (!['tap', 'swipe', 'wait'].includes(action.type)) {
      throw new Error(`Action ${index + 1} has an unsupported type.`);
    }
    const clean = { type: action.type, waitMs: Math.min(30000, Math.max(0, Number(action.waitMs) || 0)) };
    const coordinate = (value, label) => {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0 || number > 100) {
        throw new Error(`Action ${index + 1} ${label} must be between 0 and 100.`);
      }
      return number;
    };
    if (action.type === 'tap') {
      clean.x = coordinate(action.x, 'x');
      clean.y = coordinate(action.y, 'y');
    }
    if (action.type === 'swipe') {
      clean.x1 = coordinate(action.x1, 'x1');
      clean.y1 = coordinate(action.y1, 'y1');
      clean.x2 = coordinate(action.x2, 'x2');
      clean.y2 = coordinate(action.y2, 'y2');
      clean.durationMs = Math.min(5000, Math.max(80, Number(action.durationMs) || 350));
    }
    return clean;
  });
}

async function startAutomation() {
  const game = state.games.find(item => item.id === $('#autoGame').value);
  const environment = $('#autoEnvironment').value;
  const strategy = $('#autoStrategy').value;

  state.automation = {
    ...state.automation,
    gameId: game?.id || '',
    environment,
    strategy,
    log: state.automation.log || []
  };

  if (!game) {
    automationLog('Blocked: add and select a game first.');
    toast('Add a game before using Auto Player.');
    return;
  }
  if (!$('#permitPlatform').checked || !$('#permitGame').checked || !$('#permitSupervision').checked) {
    state.automation.status = 'blocked';
    automationLog('Blocked: platform permission, game permission and supervision must all be confirmed.');
    saveState(); renderAutomationLog();
    toast('Confirm all three permission checks first.');
    return;
  }
  if (environment === 'cloud') {
    state.automation.status = 'provider-required';
    automationLog(state.settings.cloudAndroidEndpoint
      ? 'Cloud Android endpoint is saved, but a provider-specific session adapter still must be implemented and authenticated before remote gameplay can start.'
      : 'Blocked: Cloud Android requires an external virtual-device provider endpoint in Settings.');
    saveState(); renderAutomationLog();
    toast('Cloud Android provider required — nothing was simulated.');
    return;
  }
  if (strategy === 'ai-vision') {
    state.automation.status = 'provider-required';
    automationLog(state.settings.visionEndpoint
      ? 'AI vision endpoint is saved. A provider adapter must return approved actions before DALEBI can execute them; no screen was analysed in this build.'
      : 'Blocked: AI vision requires a real provider endpoint in Settings.');
    saveState(); renderAutomationLog();
    toast('AI vision provider required — nothing was simulated.');
    return;
  }

  let actions = [];
  if (strategy === 'tap-sequence') {
    try {
      actions = validateTapSequence($('#tapSequence').value);
    } catch (error) {
      state.automation.status = 'blocked';
      automationLog(`Blocked: invalid tap sequence — ${error.message}`);
      saveState(); renderAutomationLog();
      toast(error.message);
      return;
    }
  }

  const bridge = nativeBridge();
  if (strategy === 'tap-sequence' && !bridge?.startAutomation) {
    state.automation.status = 'native-required';
    automationLog('Blocked: gesture execution needs the DALEBI Android accessibility bridge. Browser mode cannot tap inside another game.');
    saveState(); renderAutomationLog();
    toast('Android native bridge required for tap automation.');
    return;
  }

  if (bridge?.isAccessibilityEnabled && strategy === 'tap-sequence') {
    try {
      const result = await bridge.isAccessibilityEnabled();
      if (!result.enabled) {
        state.automation.status = 'accessibility-required';
        automationLog('Blocked: DALEBI Accessibility Service is not enabled in Android settings.');
        saveState(); renderAutomationLog();
        toast('Enable DALEBI Accessibility Service first.');
        return;
      }
    } catch {
      // The native start call below remains the final authority.
    }
  }

  state.automation.status = 'running';
  state.automation.startedAt = new Date().toISOString();
  game.gameplayStatus = 'active';
  game.lastPlayedAt = new Date().toISOString();
  automationLog(`${game.name}: permitted ${strategy} session started locally.`);

  if (strategy === 'tap-sequence') {
    try {
      await bridge.startAutomation({
        packageName: game.packageName || '',
        actionsJson: JSON.stringify(actions)
      });
      automationLog(`Sent ${actions.length} approved declarative action(s) to Android Accessibility Service.`);
    } catch (error) {
      state.automation.status = 'blocked';
      automationLog(`Native automation failed: ${error.message || error}`);
      toast('Native automation could not start.');
    }
  } else {
    automationLog('Observe-only mode active. No taps or gestures will be sent.');
  }

  addHistory('automation', `${game.name} Auto Player started`,
    `Strategy: ${strategy}; environment: ${environment}.`, game.id);
  saveState(); renderAll();
}

async function pauseAutomation() {
  if (state.automation.status !== 'running') return toast('No running automation session.');
  const bridge = nativeBridge();
  try { await bridge?.pauseAutomation?.(); } catch { /* status still updates locally */ }
  state.automation.status = 'paused';
  automationLog('Automation paused by user.');
  saveState(); renderAutomationLog();
}

async function resumeAutomation() {
  if (state.automation.status !== 'paused') return toast('Automation is not paused.');
  const bridge = nativeBridge();
  try { await bridge?.resumeAutomation?.(); } catch { /* status still updates locally */ }
  state.automation.status = 'running';
  automationLog('Automation resumed by user.');
  saveState(); renderAutomationLog();
}

async function stopAutomation() {
  const bridge = nativeBridge();
  try { await bridge?.stopAutomation?.(); } catch { /* local stop still applies */ }
  const game = state.games.find(item => item.id === state.automation.gameId);
  if (state.automation.startedAt && game) {
    const seconds = Math.max(0, Math.round((Date.now() - new Date(state.automation.startedAt).getTime()) / 1000));
    game.totalPlaytimeSeconds = (Number(game.totalPlaytimeSeconds) || 0) + seconds;
    addHistory('automation', `${game.name} Auto Player stopped`,
      `Recorded ${formatDuration(seconds)} of supervised automation time.`, game.id);
  }
  state.automation.status = 'idle';
  state.automation.startedAt = null;
  automationLog('Automation stopped. No further actions will be sent.');
  saveState(); renderAll();
}

async function syncNow() {
  const endpoint = safeUrl(state.settings.cloudEndpoint);
  if (!endpoint) {
    toast('Add a cloud sync endpoint in Settings first.');
    return;
  }
  try {
    const response = await fetch(endpoint.href, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app: 'DALEBI AUTO GAMER',
        exportedAt: new Date().toISOString(),
        games: state.games,
        history: state.history
      })
    });
    if (!response.ok) throw new Error(`Server returned HTTP ${response.status}`);
    addHistory('sync', 'Cloud sync completed', `Endpoint: ${endpoint.hostname}`);
    saveState(); renderAll();
    toast('Cloud sync completed.');
  } catch (error) {
    toast(`Sync failed: ${error.message || error}`);
  }
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `dalebi-auto-gamer-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function importBackup(file) {
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed.games)) throw new Error('Backup does not contain a games array.');
    if (!confirm('Replace current DALEBI data with this backup?')) return;
    state = {
      ...defaultState(),
      ...parsed,
      settings: { ...defaultState().settings, ...(parsed.settings || {}) },
      automation: defaultState().automation
    };
    addHistory('import', 'Backup imported', `${state.games.length} game record(s) restored.`);
    saveState(); renderAll();
    toast('Backup imported.');
  } catch (error) {
    toast(`Import failed: ${error.message || error}`);
  }
}

async function startQrScanner() {
  const dialog = $('#qrDialog');
  const video = $('#qrVideo');
  const status = $('#qrStatus');
  dialog.showModal();

  if (!navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'Camera access is unavailable here. Paste the offer URL instead.';
    return;
  }
  if (!('BarcodeDetector' in window)) {
    status.textContent = 'QR detection is not supported by this WebView/browser. Paste the offer URL instead.';
    return;
  }

  try {
    qrStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    video.srcObject = qrStream;
    await video.play();
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    status.textContent = 'Point the camera at the offer QR code…';

    const scan = async () => {
      if (!qrStream) return;
      try {
        const codes = await detector.detect(video);
        const value = codes[0]?.rawValue;
        if (value) {
          $('#offerUrl').value = value;
          applyOfferAnalysis();
          stopQrScanner();
          toast('QR offer link imported.');
          return;
        }
      } catch {
        // Keep scanning; individual frame failures are normal.
      }
      qrTimer = setTimeout(scan, 350);
    };
    scan();
  } catch (error) {
    status.textContent = `Camera could not start: ${error.message || error}. Paste the link instead.`;
  }
}

function stopQrScanner() {
  clearTimeout(qrTimer);
  qrTimer = null;
  qrStream?.getTracks().forEach(track => track.stop());
  qrStream = null;
  const video = $('#qrVideo');
  if (video) video.srcObject = null;
  const dialog = $('#qrDialog');
  if (dialog?.open) dialog.close();
}

function bindEvents() {
  $$('#mainNav button, #bottomNav button').forEach(button =>
    button.addEventListener('click', () => showView(button.dataset.view)));
  $$('[data-go]').forEach(button =>
    button.addEventListener('click', () => showView(button.dataset.go)));

  $('#menuBtn').addEventListener('click', () => {
    $('#sidebar').classList.add('open');
    $('#scrim').classList.add('show');
  });
  $('#scrim').addEventListener('click', () => {
    $('#sidebar').classList.remove('open');
    $('#scrim').classList.remove('show');
  });

  $('#offerUrl').addEventListener('input', applyOfferAnalysis);
  $('#offerUrl').addEventListener('paste', () => setTimeout(applyOfferAnalysis, 0));
  $('#scanQrBtn').addEventListener('click', startQrScanner);
  $('#closeQrBtn').addEventListener('click', stopQrScanner);
  $('#qrDialog').addEventListener('close', stopQrScanner);

  $('#addGameForm').addEventListener('submit', event => {
    event.preventDefault();
    const offerUrl = $('#offerUrl').value.trim();
    const analysis = offerUrl ? analyseOffer(offerUrl) : null;
    if (offerUrl && !analysis) return toast('Enter a valid http or https offer URL.');

    const storeUrl = $('#storeUrl').value.trim();
    if (storeUrl && !safeUrl(storeUrl)) return toast('Enter a valid official store URL.');
    const iconUrl = $('#iconUrl').value.trim();
    if (iconUrl && !safeUrl(iconUrl)) return toast('Enter a valid icon URL.');

    const game = {
      id: uid('game'),
      name: $('#gameName').value.trim(),
      platform: $('#platform').value,
      offerUrl: analysis?.originalUrl || '',
      storeUrl,
      iconUrl,
      packageName: $('#packageName').value.trim(),
      currentLevel: $('#currentLevel').value.trim(),
      notes: $('#gameNotes').value.trim(),
      installationStatus: 'unknown',
      installedAt: null,
      gameplayStatus: 'not-started',
      totalPlaytimeSeconds: 0,
      lastPlayedAt: null,
      attributionStatus: 'unconfirmed',
      milestones: parseMilestones($('#milestones').value),
      progressHistory: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    state.games.unshift(game);
    addHistory('import', `${game.name} added`,
      `${game.platform} offer saved. Attribution remains unconfirmed until checked on the platform.`, game.id);
    saveState();
    event.target.reset();
    renderImportPreview(null);
    renderAll();
    showView('games');
    toast(`${game.name} saved. Open the original offer before installing to preserve attribution.`);
  });

  $('#gameSearch').addEventListener('input', renderGames);
  $('#gameFilter').addEventListener('change', renderGames);
  $('#refreshInstalledBtn').addEventListener('click', async () => {
    if (!nativeBridge()?.isInstalled) {
      toast('Install detection needs the Android native bridge.');
      return;
    }
    for (const game of state.games) await checkInstalled(game, true);
    toast('Installation statuses refreshed.');
  });

  $('#gamesGrid').addEventListener('click', async event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const game = state.games.find(item => item.id === button.dataset.id);
    if (!game) return;

    switch (button.dataset.action) {
      case 'open-offer':
        addHistory('offer', `${game.name} original offer opened`,
          'Attribution depends on the reward platform recognising this visit.', game.id);
        saveState(); renderAll();
        await openExternal(game.offerUrl);
        break;
      case 'open-store':
        await openExternal(game.storeUrl);
        break;
      case 'launch':
        await launchGame(game);
        break;
      case 'toggle-session':
        toggleManualSession(game);
        break;
      case 'edit-progress':
        editProgress(game);
        break;
      case 'check-installed':
        await checkInstalled(game);
        break;
      case 'delete-offer':
        if (confirm('Delete only the offer URL? The game record, progress, playtime and milestones will be kept.')) {
          game.offerUrl = '';
          game.attributionStatus = 'offer-url-removed';
          addHistory('offer', `${game.name} offer URL deleted`,
            'Game record and progress were preserved.', game.id);
          saveState(); renderAll();
          toast('Offer URL deleted. Progress kept.');
        }
        break;
      case 'delete-game':
        if (confirm(`Delete the full record for ${game.name}, including progress?`)) {
          state.games = state.games.filter(item => item.id !== game.id);
          addHistory('delete', `${game.name} record deleted`, 'Full game record removed by user.');
          saveState(); renderAll();
          toast('Game record deleted.');
        }
        break;
    }
  });

  $('#gamesGrid').addEventListener('change', event => {
    const select = event.target.closest('[data-milestone-status]');
    if (!select) return;
    updateMilestoneStatus(select.dataset.gameId, select.dataset.milestoneStatus, select.value);
  });

  $('#autoStartBtn').addEventListener('click', startAutomation);
  $('#autoPauseBtn').addEventListener('click', pauseAutomation);
  $('#autoResumeBtn').addEventListener('click', resumeAutomation);
  $('#autoStopBtn').addEventListener('click', stopAutomation);
  $('#accessibilityBtn').addEventListener('click', async () => {
    const bridge = nativeBridge();
    if (bridge?.openAccessibilitySettings) {
      try { await bridge.openAccessibilitySettings(); return; } catch { /* fall through */ }
    }
    toast('Open Android Settings → Accessibility → Installed apps → DALEBI AUTO GAMER.');
  });

  $('#clearHistoryBtn').addEventListener('click', () => {
    if (!confirm('Clear DALEBI activity history? Game records and progress will be kept.')) return;
    state.history = [];
    saveState(); renderAll();
    toast('History cleared.');
  });

  $('#settingsForm').addEventListener('submit', event => {
    event.preventDefault();
    const values = {
      cloudEndpoint: $('#cloudEndpoint').value.trim(),
      visionEndpoint: $('#visionEndpoint').value.trim(),
      cloudAndroidEndpoint: $('#cloudAndroidEndpoint').value.trim()
    };
    for (const [key, value] of Object.entries(values)) {
      if (value && !safeUrl(value)) return toast(`Enter a valid URL for ${key}.`);
    }
    state.settings = values;
    addHistory('settings', 'Provider settings saved',
      'Endpoints saved locally. Provider authentication still belongs in your backend/secure storage.');
    saveState(); renderAll();
    toast('Settings saved.');
  });

  $('#syncNowBtn').addEventListener('click', syncNow);
  $('#exportBtn').addEventListener('click', exportBackup);
  $('#importFile').addEventListener('change', event => {
    con
