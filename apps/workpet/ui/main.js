import { createConnecterClient, createPersonalConnecterClient } from './connecterApi.js';
import { createSessionStore } from './sessionStore.js';
import { createChatState } from './chatState.js';
import { renderChatMessages } from './chatView.js';
import { createMarkdownRenderer, handleMarkdownLinkClick } from './markdown.js';
import { createMentionComposer } from './mentions.js';
import { createNotificationCenter } from './notifications.js';
import { Live2DPet } from './live2dPet.js';
import {
  PET_SIZE_STEPS,
  nextPetScale,
  normalizePetScale,
  normalizePetState,
  petWindowSize,
} from './petConfig.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const panel = $('panel');
const msgList = $('msgList');
const input = $('input');
const sendBtn = $('sendBtn');
const titleEl = $('panelTitle');
const connectionBadge = $('connectionBadge');
const speechBubble = $('speechBubble');
const loadingHint = $('loadingHint');
const loginView = $('loginView');
const chatView = $('chatView');
const environmentSelect = $('environmentSelect');
const usernameInput = $('usernameInput');
const passwordInput = $('passwordInput');
const loginError = $('loginError');
const groupSelect = $('groupSelect');
const loadMoreBtn = $('loadMoreBtn');
const mentionPicker = $('mentionPicker');
const mentionChips = $('mentionChips');
const runStatusList = $('runStatusList');
const unreadBadge = $('unreadBadge');
const contextMenu = $('contextMenu');
const privacyToggle = $('privacyToggle');

const PANEL_SIZE = { width: 440, height: 680 };
const PET_SCALE_STORAGE_KEY = 'workpet.petScale';

let client = null;
let personalClient = null;
let sessionStore = null;
let chatState = null;
let notificationCenter = null;
let currentUser = null;
let cfg = {};
let cursor = 0;
let pollTimer = null;
let personalSyncTimer = null;
let personalSyncBusy = false;
let bubbleTimer = null;
let bubbleTargetGroupId = null;
let panelOpen = false;
let sending = false;
let petScale = 1;
const runPolls = {};
const groupDetails = new Map();
const mentionComposers = new Map();
const personalRuns = new Map();
const personalRunPolls = new Set();
const markdown = createMarkdownRenderer({ window });

const pet = new Live2DPet({
  canvas: $('live2dCanvas'),
  container: $('petStage'),
  onReady: () => {
    app.classList.add('live2d-ready');
    app.classList.remove('fallback-active');
    loadingHint.classList.add('is-hidden');
  },
  onFallback: (error) => {
    app.classList.add('fallback-active');
    app.classList.remove('live2d-ready');
    loadingHint.textContent = `Live2D 降级：${error.message}`;
    loadingHint.title = error.message;
  },
});

function tauriWindow() {
  return window.__TAURI__?.window?.getCurrentWindow?.() || null;
}

function logicalSize(size) {
  const LogicalSize = window.__TAURI__?.dpi?.LogicalSize;
  return LogicalSize ? new LogicalSize(size.width, size.height) : size;
}

function readSavedPetScale(config) {
  try {
    const saved = localStorage.getItem(PET_SCALE_STORAGE_KEY);
    if (saved !== null) return normalizePetScale(saved);
  } catch (_) { /* 无本地存储时读取配置 */ }
  return normalizePetScale(config?.ui?.petScale);
}

function updateSizeButtons() {
  $('sizeDownBtn').disabled = petScale <= PET_SIZE_STEPS[0];
  $('sizeUpBtn').disabled = petScale >= PET_SIZE_STEPS.at(-1);
}

async function setPetScale(next, announce = true) {
  petScale = normalizePetScale(next);
  try { localStorage.setItem(PET_SCALE_STORAGE_KEY, String(petScale)); } catch (_) { /* 仅本次有效 */ }
  updateSizeButtons();
  if (!panelOpen) {
    const win = tauriWindow();
    if (win) await win.setSize(logicalSize(petWindowSize(petScale)));
  }
  if (announce) showBubble(`桌宠大小：${Math.round(petScale * 100)}%`, 1800);
}

function resizePet(direction) {
  setPetScale(nextPetScale(petScale, direction));
}

function setPetState(state) {
  const next = normalizePetState(state);
  app.dataset.state = next;
  pet.setState(next);
}

function showBubble(text, duration = 3600, truncate = true) {
  if (!text) return;
  speechBubble.textContent = truncate && text.length > 72 ? `${text.slice(0, 72)}…` : text;
  speechBubble.classList.remove('is-hidden');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => speechBubble.classList.add('is-hidden'), duration);
}

function addMsg(text, kind = 'theirs', meta = '') {
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  el.textContent = text;
  if (meta) {
    const detail = document.createElement('span');
    detail.className = 'meta';
    detail.textContent = meta;
    el.appendChild(detail);
  }
  msgList.appendChild(el);
  msgList.scrollTop = msgList.scrollHeight;
  return el;
}

async function loadConfig() {
  if (window.__TAURI__?.core) {
    try {
      const raw = await window.__TAURI__.core.invoke('get_config');
      if (raw) return JSON.parse(raw);
    } catch (_) {
      addMsg('未找到 ~/.workpet/config.json，聊天功能暂不可用。', 'err');
    }
  }
  try {
    const response = await fetch('config.json');
    if (response.ok) return await response.json();
  } catch (_) { /* 静态开发模式可没有配置 */ }
  if (window.__WORKPET_CONFIG__) return window.__WORKPET_CONFIG__;
  return {};
}

function applyConfig(value) {
  cfg = value || {};
  $('petName').textContent = cfg.petName || 'WorkPet';
  titleEl.textContent = cfg.legacyMode === true
    ? (cfg.group || cfg.env || 'WorkPanel')
    : 'WorkPanel';
  if (cfg.connecterBaseUrl) {
    personalClient = createPersonalConnecterClient({
      ...cfg,
      onSessionInvalid: () => void handleSessionInvalid(),
    });
    sessionStore = createSessionStore();
  }
  if (cfg.legacyMode === true && cfg.connecterBaseUrl && cfg.token) {
    client = createConnecterClient(cfg);
  }
  cursor = 0;
}

async function checkConnection() {
  if (personalClient) {
    try {
      const result = await personalClient.environments();
      environmentSelect.value = localStorage.getItem('workpet.lastEnvironment') || result.defaultEnvironmentId || '8080';
      await restorePersonalSession();
      return;
    } catch (error) {
      connectionBadge.textContent = '连接失败';
      setPetState('error');
      addMsg(`中继连接失败：${error.message}`, 'err');
      return;
    }
  }
  if (!client) {
    connectionBadge.textContent = '仅桌宠模式';
    return;
  }
  try {
    const health = await client.health();
    connectionBadge.textContent = '在线';
    connectionBadge.classList.add('online');
    addMsg(`已连接 ${health.service || 'connecter-relay'}`, 'sys');
  } catch (error) {
    connectionBadge.textContent = '连接失败';
    setPetState('error');
    addMsg(`中继连接失败：${error.message}`, 'err');
  }
}

function showLogin(error = '') {
  stopPersonalSync();
  currentUser = null;
  loginView.classList.remove('is-hidden');
  chatView.classList.add('is-hidden');
  loginError.textContent = error;
  loginError.classList.toggle('is-hidden', !error);
  connectionBadge.textContent = personalClient ? '请登录' : '未连接';
  connectionBadge.classList.remove('online');
}

function showAccount(user) {
  currentUser = user;
  loginView.classList.add('is-hidden');
  chatView.classList.remove('is-hidden');
  $('currentAccount').textContent = user.displayName || user.username;
  connectionBadge.textContent = `在线 · ${user.environmentId}`;
  connectionBadge.classList.add('online');
}

function renderGroupOptions(snapshot = chatState.snapshot()) {
  groupSelect.replaceChildren();
  for (const group of snapshot.groups) {
    const option = document.createElement('option');
    option.value = group.id;
    option.textContent = group.unreadCount ? `${group.name} (${group.unreadCount})` : group.name;
    groupSelect.appendChild(option);
  }
  if (snapshot.selectedGroupId) groupSelect.value = snapshot.selectedGroupId;
  unreadBadge.textContent = String(chatState.totalUnread());
  unreadBadge.classList.toggle('is-hidden', chatState.totalUnread() === 0);
}

async function loadPersonalGroups({ openSelected = true } = {}) {
  const response = await personalClient.groups();
  const snapshot = chatState.updateGroups(response.groups || []);
  renderGroupOptions(snapshot);
  if (snapshot.selectedGroupId) {
    if (openSelected) await openPersonalGroup(snapshot.selectedGroupId);
  } else {
    titleEl.textContent = '暂无可访问群组';
    msgList.replaceChildren();
    addMsg('你的 WorkPanel 账号当前没有可访问群组。', 'sys');
  }
}

function stopPersonalSync() {
  clearInterval(personalSyncTimer);
  personalSyncTimer = null;
  personalSyncBusy = false;
}

async function handleSessionInvalid() {
  if (!currentUser || !sessionStore) return;
  const target = {
    connecterBaseUrl: cfg.connecterBaseUrl,
    environmentId: currentUser.environmentId,
  };
  stopPersonalSync();
  await sessionStore.forget(target).catch(() => {});
  personalClient?.clearToken();
  showLogin('登录已过期，请重新登录。');
}

async function syncPersonal() {
  if (!personalClient || !currentUser || !chatState || personalSyncBusy) return;
  personalSyncBusy = true;
  try {
    const response = await personalClient.sync({
      cursor: chatState.syncCursor(),
      limit: 100,
    });
    const events = response.events || [];
    const snapshot = chatState.applySync(events, response.nextCursor);
    if (events.some((event) => event.type === 'permissions.changed')) {
      await loadPersonalGroups({ openSelected: panelOpen });
    } else {
      renderGroupOptions(snapshot);
    }
    const reminders = notificationCenter?.ingest(events, chatState.snapshot().groups) || [];
    if (!panelOpen && reminders.length) {
      const reminder = reminders.at(-1);
      bubbleTargetGroupId = reminder.groupId;
      showBubble(reminder.text, 6000, false);
    }
    const groupId = selectedPersonalGroupId();
    if (
      panelOpen &&
      groupId &&
      events.some(
        (event) => event.type === 'message.created' && event.message.groupId === groupId
      )
    ) {
      renderPersonalMessages(groupId);
    }
    connectionBadge.textContent = `在线 · ${currentUser.environmentId}`;
    connectionBadge.classList.add('online');
  } catch (error) {
    if (error.status !== 401) {
      connectionBadge.textContent = '离线重连中';
      connectionBadge.classList.remove('online');
    }
  } finally {
    personalSyncBusy = false;
  }
}

function startPersonalSync() {
  stopPersonalSync();
  void syncPersonal();
  personalSyncTimer = setInterval(syncPersonal, cfg.pollIntervalMs || 2000);
}

async function openPersonalGroup(groupId) {
  const detail = await personalClient.group(groupId);
  return showPersonalGroup(groupId, detail);
}

async function showPersonalGroup(groupId, detail) {
  groupDetails.set(groupId, detail);
  titleEl.textContent = detail.name || groupId;
  if (!mentionComposers.has(groupId)) {
    const composer = createMentionComposer({ members: detail.members || [] });
    const draft = chatState.draftFor(groupId);
    composer.update(draft, draft.length);
    mentionComposers.set(groupId, composer);
  }
  input.value = mentionComposers.get(groupId).snapshot().text;
  renderMentionUi();
  renderPersonalRuns(groupId);
  msgList.replaceChildren();
  addMsg('正在加载消息…', 'sys');
  await loadPersonalMessages(groupId);
  const latest = chatState.messagesFor(groupId).at(-1);
  if (latest) {
    await personalClient.markRead(groupId, latest.id);
    chatState.applySync(
      [{ type: 'group.read', groupId, throughMessageId: latest.id }],
      chatState.syncCursor()
    );
    renderGroupOptions();
  }
}

function currentMentionComposer() {
  const groupId = selectedPersonalGroupId();
  return groupId ? mentionComposers.get(groupId) || null : null;
}

function applyMentionSnapshot(snapshot) {
  const groupId = selectedPersonalGroupId();
  if (!groupId) return;
  input.value = snapshot.text;
  input.setSelectionRange(snapshot.caret, snapshot.caret);
  chatState.setDraft(groupId, snapshot.text);
  renderMentionUi();
  input.focus();
}

function renderMentionUi() {
  const composer = currentMentionComposer();
  mentionChips.replaceChildren();
  mentionPicker.replaceChildren();
  if (!composer) {
    mentionPicker.classList.add('is-hidden');
    return;
  }
  for (const mention of composer.snapshot().mentions) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `mention-chip ${mention.kind}`;
    chip.textContent = `@${mention.displayName} · ${mention.kind === 'agent' ? 'Agent' : '用户'} ×`;
    chip.addEventListener('click', () => applyMentionSnapshot(composer.removeMention(mention.memberId)));
    mentionChips.appendChild(chip);
  }
  const candidates = composer.candidates();
  const active = composer.activeCandidate();
  for (const candidate of candidates) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = `mention-option ${candidate.id === active?.id ? 'active' : ''}`;
    option.textContent = `${candidate.displayName} · ${candidate.kind === 'agent' ? 'Agent' : '用户'}`;
    option.addEventListener('click', () => applyMentionSnapshot(composer.choose(candidate.id)));
    mentionPicker.appendChild(option);
  }
  mentionPicker.classList.toggle('is-hidden', candidates.length === 0);
}

function renderPersonalRuns(groupId) {
  if (selectedPersonalGroupId() !== groupId) return;
  runStatusList.replaceChildren();
  for (const run of personalRuns.values()) {
    if (run.groupId !== groupId) continue;
    const row = document.createElement('div');
    row.className = `run-status ${run.status}`;
    const label = groupDetails
      .get(groupId)
      ?.members?.find((member) => member.id === run.memberId)?.displayName || 'Agent';
    const status = run.status === 'processing'
      ? '处理中'
      : run.status === 'completed'
        ? '已完成'
        : '失败';
    row.textContent = `${label} · ${status}`;
    runStatusList.appendChild(row);
  }
  runStatusList.classList.toggle('is-hidden', !runStatusList.children.length);
}

async function pollPersonalAgentRun(runId) {
  if (personalRunPolls.has(runId)) return;
  personalRunPolls.add(runId);
  const max = cfg.maxRunPolls || 30;
  try {
    for (let count = 0; count < max; count += 1) {
      const status = await personalClient.agentRun(runId);
      const current = personalRuns.get(runId);
      if (!current) return;
      personalRuns.set(runId, { ...current, ...status });
      renderPersonalRuns(current.groupId);
      if (status.status !== 'processing') {
        await loadPersonalMessages(current.groupId);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, cfg.pollIntervalMs || 2000));
    }
  } catch (_) {
    const current = personalRuns.get(runId);
    if (current) {
      personalRuns.set(runId, { ...current, status: 'failed' });
      renderPersonalRuns(current.groupId);
    }
  } finally {
    personalRunPolls.delete(runId);
  }
}

function selectedPersonalGroupId() {
  return chatState?.snapshot().selectedGroupId || null;
}

function renderPersonalMessages(groupId, { preserveTop = false, previousHeight = 0 } = {}) {
  if (selectedPersonalGroupId() !== groupId) return;
  const detail = groupDetails.get(groupId);
  renderChatMessages({
    document,
    container: msgList,
    messages: chatState.messagesFor(groupId),
    markdown,
    currentMemberId: detail?.currentMemberId || null,
    onRetry: retryPersonalMessage,
  });
  if (!msgList.children.length) addMsg('这个群还没有消息。', 'sys');
  const page = chatState.pageFor(groupId);
  loadMoreBtn.classList.toggle('is-hidden', !page.hasMore);
  loadMoreBtn.disabled = false;
  if (preserveTop) msgList.scrollTop = msgList.scrollHeight - previousHeight;
  else msgList.scrollTop = msgList.scrollHeight;
}

async function loadPersonalMessages(groupId, older = false) {
  const page = chatState.pageFor(groupId);
  if (older && !page.hasMore) return;
  const previousHeight = msgList.scrollHeight;
  loadMoreBtn.disabled = true;
  try {
    const response = await personalClient.messages(groupId, {
      before: older ? page.previousCursor : undefined,
      limit: 50,
    });
    chatState.mergeMessages(groupId, response.messages || [], response);
    renderPersonalMessages(groupId, { preserveTop: older, previousHeight });
  } catch (error) {
    loadMoreBtn.disabled = false;
    addMsg(`加载消息失败：${error.message}`, 'err');
  }
}

async function sendPersonalRequest(groupId, outgoing) {
  sending = true;
  sendBtn.disabled = true;
  setPetState('thinking');
  renderPersonalMessages(groupId);
  try {
    const result = await personalClient.sendMessage(groupId, outgoing);
    chatState.markSendAccepted(groupId, outgoing.clientMessageId, result);
    const agents = outgoing.mentionMemberIds.filter(
      (memberId) =>
        groupDetails.get(groupId)?.members?.find((member) => member.id === memberId)?.kind === 'agent'
    );
    for (const [index, runId] of (result.runIds || []).entries()) {
      personalRuns.set(runId, {
        id: runId,
        groupId,
        memberId: agents[index] || null,
        status: 'processing',
      });
      pollPersonalAgentRun(runId);
    }
    if (selectedPersonalGroupId() === groupId) {
      chatState.setDraft(groupId, '');
      input.value = '';
      mentionComposers.get(groupId)?.update('', 0);
      renderMentionUi();
    }
    setPetState('idle');
  } catch (error) {
    chatState.markSendFailed(groupId, outgoing.clientMessageId, error.message);
    showBubble('消息没有送达，可在消息旁手动重试。');
    setPetState('error');
  } finally {
    renderPersonalMessages(groupId);
    sending = false;
    sendBtn.disabled = false;
  }
}

async function retryPersonalMessage(clientMessageId) {
  if (sending) return;
  const groupId = selectedPersonalGroupId();
  if (!groupId) return;
  const outgoing = chatState.retryFailed(groupId, clientMessageId);
  await sendPersonalRequest(groupId, outgoing);
}

async function sendPersonal(text) {
  const groupId = selectedPersonalGroupId();
  if (!groupId) return;
  const composer = currentMentionComposer();
  composer?.update(text, input.selectionStart ?? text.length);
  const serialized = composer?.serialize() || { content: text, mentionMemberIds: [] };
  chatState.setDraft(groupId, serialized.content);
  const outgoing = chatState.beginSend(groupId, {
    clientMessageId: `workpet-${crypto.randomUUID()}`,
    content: serialized.content,
    mentionMemberIds: serialized.mentionMemberIds,
  });
  await sendPersonalRequest(groupId, outgoing);
}

async function restorePersonalSession() {
  const environmentId = environmentSelect.value || '8080';
  chatState = createChatState({ environmentId });
  notificationCenter = createNotificationCenter({ environmentId });
  privacyToggle.checked = notificationCenter.isPrivacyMode();
  const target = { connecterBaseUrl: cfg.connecterBaseUrl, environmentId };
  const token = await sessionStore.load(target);
  if (!token) return showLogin();
  personalClient.setToken(token);
  try {
    const user = await personalClient.me();
    showAccount(user);
    await loadPersonalGroups();
    startPersonalSync();
  } catch (error) {
    personalClient.clearToken();
    await sessionStore.forget(target).catch(() => {});
    showLogin(error.status === 401 ? '登录已过期，请重新登录。' : '恢复登录失败，请重试。');
  }
}

async function loginPersonal(event) {
  event.preventDefault();
  if (!personalClient || !sessionStore) return;
  const environmentId = environmentSelect.value || '8080';
  const credentials = {
    environmentId,
    username: usernameInput.value.trim(),
    password: passwordInput.value,
    deviceId: sessionStore.getDeviceId(),
  };
  $('loginBtn').disabled = true;
  loginError.classList.add('is-hidden');
  try {
    const result = await personalClient.login(credentials);
    personalClient.setToken(result.token);
    await sessionStore.commitLogin({
      connecterBaseUrl: cfg.connecterBaseUrl,
      environmentId,
      username: credentials.username,
      token: result.token,
      revoke: () => personalClient.revoke(),
      revokePrevious: (_previous, previousToken) => personalClient.revokeToken(previousToken),
    });
    localStorage.setItem('workpet.lastEnvironment', environmentId);
    chatState = createChatState({ environmentId });
    notificationCenter = createNotificationCenter({ environmentId });
    privacyToggle.checked = notificationCenter.isPrivacyMode();
    showAccount(result.user);
    await loadPersonalGroups();
    startPersonalSync();
  } catch (error) {
    personalClient.clearToken();
    showLogin(error.message || '登录失败');
  } finally {
    passwordInput.value = '';
    $('loginBtn').disabled = false;
  }
}

async function logoutPersonal() {
  if (!personalClient || !currentUser) return;
  const target = {
    connecterBaseUrl: cfg.connecterBaseUrl,
    environmentId: currentUser.environmentId,
  };
  await sessionStore.logout({ target, revoke: () => personalClient.revoke() });
  personalClient.clearToken();
  showLogin();
  usernameInput.focus();
}

async function selectPersonalGroup() {
  const snapshot = chatState.selectGroup(groupSelect.value);
  if (snapshot.selectedGroupId) await openPersonalGroup(snapshot.selectedGroupId);
}

async function send() {
  const text = input.value.trim();
  if (!text || sending) return;
  if (personalClient && currentUser) {
    return sendPersonal(text);
  }
  if (!client) {
    addMsg('请先配置 connecterBaseUrl 和 token。', 'err');
    showBubble('我已经醒了，但还没有连接到 WorkPanel。');
    return;
  }

  sending = true;
  sendBtn.disabled = true;
  setPetState('thinking');
  addMsg(text, 'mine', '发送中…');
  input.value = '';

  const id = `msg_pet_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const response = await client.chat(text, { id });
    addMsg('已受理', 'sys', [response.messageId, ...(response.runIds || [])].filter(Boolean).join(' · '));
    cursor = 0;
    (response.runIds || []).forEach(pollRun);
    setPetState('idle');
  } catch (error) {
    addMsg(`发送失败：${error.message}`, 'err');
    showBubble('消息没有送达，再试一次吧。');
    setPetState('error');
  } finally {
    sending = false;
    sendBtn.disabled = false;
  }
}

async function pollRun(runId) {
  if (!client || runPolls[runId]) return;
  runPolls[runId] = true;
  const max = cfg.maxRunPolls || 30;
  for (let count = 0; count < max; count += 1) {
    await new Promise((resolve) => setTimeout(resolve, cfg.pollIntervalMs || 2000));
    try {
      const row = await client.runs(runId);
      if (row?.status && !['queued', 'running', 'starting'].includes(row.status)) {
        addMsg(`run ${runId.slice(0, 8)} → ${row.status}`, 'sys');
        break;
      }
    } catch (_) { /* 短暂失败留给下一轮 */ }
  }
  delete runPolls[runId];
}

async function pollMessages() {
  if (!client || !panelOpen) return;
  try {
    const response = await client.messages(cursor);
    for (const message of response.messages || []) {
      if (message.id?.startsWith('msg_pet_')) continue;
      const content = message.payload?.content || JSON.stringify(message.payload || {});
      addMsg(content, 'theirs', `seq ${message.seq} · ${message.direction || ''}`);
      showBubble(content);
      setPetState('speaking');
      setTimeout(() => setPetState('idle'), 1800);
    }
    cursor = response.nextCursor || cursor;
  } catch (_) { /* 下一轮再试，不打断桌宠 */ }
}

async function expand() {
  if (panelOpen) return;
  panelOpen = true;
  app.classList.add('is-expanded');
  panel.classList.remove('is-hidden');
  $('collapseBtn').classList.remove('is-hidden');
  $('chatToggle').classList.add('is-hidden');
  const win = tauriWindow();
  if (win) {
    await win.setSize(logicalSize(PANEL_SIZE));
    await win.setFocus();
  }
  cursor = 0;
  clearInterval(pollTimer);
  pollTimer = setInterval(pollMessages, cfg.pollIntervalMs || 2000);
  if (!loginView.classList.contains('is-hidden')) usernameInput.focus();
  else input.focus();
}

async function collapse() {
  if (!panelOpen) return;
  panelOpen = false;
  app.classList.remove('is-expanded');
  panel.classList.add('is-hidden');
  $('collapseBtn').classList.add('is-hidden');
  $('chatToggle').classList.remove('is-hidden');
  clearInterval(pollTimer);
  pollTimer = null;
  const win = tauriWindow();
  if (win) await win.setSize(logicalSize(petWindowSize(petScale)));
}

async function interact() {
  pet.interact();
  showBubble(client ? '我在。要一起处理什么？' : 'Live2D 已就绪，连接 WorkPanel 后就能聊天。');
}

async function openBubbleTarget() {
  const groupId = bubbleTargetGroupId;
  if (!groupId || !chatState?.snapshot().groups.some((group) => group.id === groupId)) return;
  if (!panelOpen) await expand();
  chatState.selectGroup(groupId);
  groupSelect.value = groupId;
  speechBubble.classList.add('is-hidden');
  bubbleTargetGroupId = null;
  await openPersonalGroup(groupId);
}

function showContextMenu(event) {
  event.preventDefault();
  const width = 155;
  const height = 82;
  contextMenu.style.left = `${Math.max(6, Math.min(event.clientX, window.innerWidth - width - 6))}px`;
  contextMenu.style.top = `${Math.max(6, Math.min(event.clientY, window.innerHeight - height - 6))}px`;
  contextMenu.classList.remove('is-hidden');
}

async function exitWorkpet() {
  stopPersonalSync();
  if (window.__TAURI__?.core) {
    await window.__TAURI__.core.invoke('exit_workpet');
  } else {
    window.close();
  }
}

async function init() {
  const config = await loadConfig();
  applyConfig(config);
  petScale = readSavedPetScale(config);
  await setPetScale(petScale, false);
  await pet.init(config.live2d);
  setPetState('idle');
  await checkConnection();

  $('petHit').addEventListener('click', interact);
  $('openChatBtn').addEventListener('click', expand);
  $('chatToggle').addEventListener('click', expand);
  $('collapseBtn').addEventListener('click', collapse);
  $('sizeDownBtn').addEventListener('click', () => resizePet(-1));
  $('sizeUpBtn').addEventListener('click', () => resizePet(1));
  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    send();
  });
  $('loginForm').addEventListener('submit', loginPersonal);
  $('logoutBtn').addEventListener('click', logoutPersonal);
  speechBubble.addEventListener('click', openBubbleTarget);
  app.addEventListener('contextmenu', showContextMenu);
  document.addEventListener('click', (event) => {
    if (!contextMenu.contains(event.target)) contextMenu.classList.add('is-hidden');
  });
  privacyToggle.addEventListener('change', () => {
    notificationCenter?.setPrivacyMode(privacyToggle.checked);
    contextMenu.classList.add('is-hidden');
  });
  $('exitWorkpetBtn').addEventListener('click', exitWorkpet);
  groupSelect.addEventListener('change', selectPersonalGroup);
  loadMoreBtn.addEventListener('click', () => {
    const groupId = selectedPersonalGroupId();
    if (groupId) loadPersonalMessages(groupId, true);
  });
  input.addEventListener('input', () => {
    const groupId = selectedPersonalGroupId();
    if (groupId && chatState) {
      chatState.setDraft(groupId, input.value);
      currentMentionComposer()?.update(input.value, input.selectionStart ?? input.value.length);
      renderMentionUi();
    }
  });
  input.addEventListener('keydown', (event) => {
    const composer = currentMentionComposer();
    if (!composer?.candidates().length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      composer.moveActive(event.key === 'ArrowDown' ? 1 : -1);
      renderMentionUi();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      applyMentionSnapshot(composer.chooseActive());
    } else if (event.key === 'Escape') {
      event.preventDefault();
      mentionPicker.classList.add('is-hidden');
    }
  });
  msgList.addEventListener('click', (event) => {
    handleMarkdownLinkClick(event, (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  });
  document.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || panelOpen) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      resizePet(1);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      resizePet(-1);
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
