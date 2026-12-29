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
  $('
