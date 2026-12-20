const $ = selector => document.querySelector(selector);
const API_BASE = '';
function apiUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}
const landing = $('#landing');
const roomView = $('#room-view');
const toast = $('#toast');
let activeRoom = null;
let stream = null;
let displayStream = null;
let micAudioContext = null;
let micGainNode = null;
let micSourceNode = null;
let windowSourceNode = null;
let outgoingMicTrack = null;
let micVolume = 1;
let roomSoundContext = null;
let source = null;
let pendingImage = null;
let muteAllRemoteAudio = false;
let forcedMuted = false;
const maxImageBytes = 1_500_000;
let toastTimer;
let typingSentAt = 0;
const peers = new Map();
const people = new Map();
const micStates = new Set();
const voicePreferences = new Map();
const typingTimers = new Map();
const pendingTypingMessages = new Map();
const pendingTypingMessageTimers = new Map();
function createSessionId() {
  const webCrypto = globalThis.crypto;
  if (typeof webCrypto?.randomUUID === 'function') return webCrypto.randomUUID();
  if (typeof webCrypto?.getRandomValues === 'function') {
    return [...webCrypto.getRandomValues(new Uint8Array(16))]
      .map(value => value.toString(16).padStart(2, '0'))
      .join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}
const sessionId = sessionStorage.getItem('partyline-id') || createSessionId();
sessionStorage.setItem('partyline-id', sessionId);

const roomResponsiveQuery = window.matchMedia('(max-width: 760px)');
function placeRoomVoiceControls(isResponsive = roomResponsiveQuery.matches) {
  const voiceButton = $('#voice-source-button');
  const speakerButton = $('#speaker-mute-button');
  const micButton = $('#mic-button');
  const roomControls = $('.room-control-panel');
  const actionGroup = $('.room-control-actions');
  const peoplePanel = $('.people-panel');
  const lockButton = $('#room-lock-toggle');
  const userCard = $('.user-card');

  if (isResponsive) {
    roomControls.insertBefore(voiceButton, actionGroup);
    actionGroup.append(speakerButton, micButton);
  } else {
    peoplePanel.insertBefore(voiceButton, lockButton);
    userCard.append(speakerButton, micButton);
  }
}
placeRoomVoiceControls();
if (roomResponsiveQuery.addEventListener) {
  roomResponsiveQuery.addEventListener('change', event => placeRoomVoiceControls(event.matches));
} else {
  roomResponsiveQuery.addListener(event => placeRoomVoiceControls(event.matches));
}

function notify(message, error = false) {
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 3200);
}
function unlockRoomSounds() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    roomSoundContext ||= new AudioContextClass();
    if (roomSoundContext.state === 'suspended') roomSoundContext.resume().catch(() => {});
  } catch {}
}
function playRoomSound(type) {
  unlockRoomSounds();
  if (!roomSoundContext) return;
  if (roomSoundContext.state === 'suspended') {
    roomSoundContext.resume().then(() => playRoomSound(type)).catch(() => {});
    return;
  }
  if (roomSoundContext.state !== 'running') return;
  const notes = type === 'join' ? [587.33, 783.99] : [523.25, 392];
  const start = roomSoundContext.currentTime;
  notes.forEach((frequency, index) => {
    const at = start + index * 0.105;
    const oscillator = roomSoundContext.createOscillator();
    const volume = roomSoundContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, at);
    volume.gain.setValueAtTime(0.0001, at);
    volume.gain.exponentialRampToValueAtTime(0.055, at + 0.018);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    oscillator.connect(volume); volume.connect(roomSoundContext.destination);
    oscillator.start(at); oscillator.stop(at + 0.17);
  });
}
async function request(url, options = {}) {
  const response = await fetch(apiUrl(url), { ...options, headers: { 'content-type': 'application/json', ...(options.headers || {}) } });
  let data = {};
  if (response.status !== 204) data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}
function showLanding() {
  roomView.classList.add('hidden');
  landing.classList.remove('hidden');
  document.title = 'Partyline — Game together';
}
function showRoom() {
  landing.classList.add('hidden');
  roomView.classList.remove('hidden');
  document.title = `${activeRoom.name} — Partyline`;
  $('#room-title').textContent = activeRoom.name.toUpperCase();
  $('#panel-room-name').textContent = activeRoom.name;
  $('#room-code-display').textContent = activeRoom.code;
  $('#invite-code').textContent = activeRoom.code;
  $('#self-name').textContent = activeRoom.user;
  $('#self-avatar').textContent = activeRoom.user.slice(0, 1).toUpperCase();
  $('#self-avatar').className = `avatar user-avatar ${avatarColor(sessionId)}`;
  updateAdminControls();
  updateMicControl();
  renderPeople();
  renderMessages(activeRoom.messages || []);
}
function addAdminCrown(avatar) {
  const crown = document.createElement('span');
  crown.className = 'admin-crown'; crown.title = 'Room administrator';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 22 18'); svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  shape.setAttribute('d', 'M2 4.5 7 8l4-6 4 6 5-3.5-1.5 10H3.5L2 4.5Z');
  shape.setAttribute('fill', '#f6cf62'); shape.setAttribute('stroke', '#8a6822'); shape.setAttribute('stroke-width', '1.2'); shape.setAttribute('stroke-linejoin', 'round');
  const base = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  base.setAttribute('d', 'M4 16.5h14'); base.setAttribute('stroke', '#f6cf62'); base.setAttribute('stroke-width', '1.6'); base.setAttribute('stroke-linecap', 'round');
  svg.append(shape, base); crown.append(svg);
  avatar.append(crown);
}
function updateAdminControls() {
  if (!activeRoom) return;
  const isAdmin = activeRoom.adminId === sessionId;
  const button = $('#room-lock-toggle');
  button.classList.toggle('hidden', !isAdmin);
  button.textContent = activeRoom.locked ? 'Unlock room' : 'Lock room';
  button.classList.toggle('locked', activeRoom.locked);
}
function updateMicControl() {
  const button = $('#mic-button');
  button.disabled = forcedMuted;
  button.classList.toggle('forced-muted', forcedMuted);
  if (forcedMuted) {
    button.title = 'An administrator muted your microphone';
    button.setAttribute('aria-label', 'Microphone muted by administrator');
  } else {
    button.title = stream ? 'Turn mic off; right-click to adjust your level' : 'Turn mic on; right-click to adjust your level';
    button.setAttribute('aria-label', `${stream ? 'Turn off' : 'Turn on'} microphone; right-click to adjust your level`);
  }
}
async function adminAction(action, targetId = '') {
  if (!activeRoom) return;
  try {
    await request(`/api/rooms/${activeRoom.code}/admin`, { method: 'POST', body: JSON.stringify({ id: sessionId, action, targetId }) });
    hideVoiceMenu();
  } catch (error) { notify(error.message, true); }
}
async function forceMuteLocalMic() {
  stream?.getTracks().forEach(track => track.stop()); stream = null;
  stopWindowAudio(); closeMicAudioContext();
  $('#mic-button').classList.remove('active');
  renderVoiceSourceStatus(); renderPeople();
  for (const [id, peer] of peers) {
    await peer.transceiver.sender.replaceTrack(null).catch(() => {});
    peer.transceiver.direction = 'recvonly';
    signal(id, { kind: 'mic-state', enabled: false });
    if (sessionId.localeCompare(id) > 0) signal(id, { kind: 'renegotiate' });
  }
}
function handleModeration(data) {
  if (!activeRoom) return;
  if (data.kicked && data.self) {
    notify('An administrator removed you from this room.', true);
    leaveRoom();
    return;
  }
  if (data.userId) {
    if (data.muted) { activeRoom.mutedUsers.add(data.userId); micStates.delete(data.userId); }
    else activeRoom.mutedUsers.delete(data.userId);
    if (data.userId === sessionId) {
      forcedMuted = Boolean(data.muted);
      updateMicControl();
      if (forcedMuted) forceMuteLocalMic();
    }
    renderPeople();
  }
}
function avatarColor(id) {
  let hash = 0;
  for (const character of String(id)) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return `color-${Math.abs(hash) % 4}`;
}
async function enterRoom(roomCode, name, createName, updateUrl = true) {
  const user = name.trim().slice(0, 24);
  if (!user) throw new Error('Add your name to continue.');
  let code = roomCode;
  if (createName) {
    const result = await request('/api/rooms', { method: 'POST', body: JSON.stringify({ id: sessionId, name: createName.trim().slice(0, 10), user }) });
    code = result.code;
  }
  code = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error('Room codes are 6 characters long.');
  const info = await request(`/api/rooms/${code}`, { method: 'POST', body: JSON.stringify({ id: sessionId, name: user }) });
  activeRoom = { ...info, code, user, id: sessionId, mutedUsers: new Set(info.mutedUsers || []) };
  forcedMuted = Boolean(info.forcedMuted);
  sessionStorage.setItem('partyline-user', user);
  if (updateUrl) history.pushState({}, '', `/room/${code}`);
  people.clear();
  micStates.clear();
  activeRoom.participants.forEach(person => people.set(person.id, person));
  showRoom();
  playRoomSound('join');
  connectEvents();
  for (const person of people.values()) ensurePeer(person.id);
}
$('#create-form').addEventListener('submit', async event => {
  event.preventDefault();
  unlockRoomSounds();
  try { await enterRoom('', $('#host-name').value, $('#room-name').value); }
  catch (error) { notify(error.message, true); }
});
$('#join-form').addEventListener('submit', async event => {
  event.preventDefault();
  unlockRoomSounds();
  try { await enterRoom($('#room-code').value, $('#join-name').value); }
  catch (error) { notify(error.message, true); }
});
$('#room-code').addEventListener('input', event => { event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });

function connectEvents() {
  source?.close();
  source = new EventSource(apiUrl(`/api/rooms/${activeRoom.code}/events?id=${encodeURIComponent(sessionId)}`));
  source.addEventListener('ready', event => {
    const data = JSON.parse(event.data);
    activeRoom.adminId = data.adminId;
    activeRoom.locked = data.locked;
    activeRoom.mutedUsers = new Set(data.mutedUsers || []);
    forcedMuted = activeRoom.mutedUsers.has(sessionId);
    updateAdminControls(); updateMicControl(); renderPeople();
    if (forcedMuted && stream) forceMuteLocalMic();
    updatePeople(data.participants);
    setTimeout(() => {
      for (const person of people.values()) {
        ensurePeer(person.id);
        signal(person.id, { kind: 'mic-state-request' });
      }
    }, 60);
  });
  source.addEventListener('presence', event => updatePeople(JSON.parse(event.data).participants));
  source.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.system && message.text?.includes(' joined ')) playRoomSound('join');
    appendMessage(message);
  });
  source.addEventListener('reaction', event => applyReaction(JSON.parse(event.data)));
  source.addEventListener('admin', event => {
    const update = JSON.parse(event.data);
    activeRoom.adminId = update.adminId;
    updateAdminControls(); renderPeople();
    if (update.reason === 'admin-left' && update.adminId && update.previousAdminName) {
      const notice = update.adminId === sessionId
        ? `You have been given admin from ${update.previousAdminName} because ${update.previousAdminName} left the room`
        : `${update.adminName} has been granted admin role because ${update.previousAdminName} left the room`;
      systemMessage(notice);
    }
  });
  source.addEventListener('room-state', event => {
    activeRoom.locked = JSON.parse(event.data).locked;
    updateAdminControls();
  });
  source.addEventListener('moderation', event => handleModeration(JSON.parse(event.data)));
  source.addEventListener('signal', event => onSignal(JSON.parse(event.data)));
  source.addEventListener('left', event => {
    const person = JSON.parse(event.data);
    closePeer(person.id);
    playRoomSound('leave');
    systemMessage(`${person.name} left the room`);
  });
  source.onerror = () => { if (activeRoom) $('#voice-channel-status').textContent = 'Reconnecting…'; };
  source.onopen = () => { if (activeRoom) renderVoiceSourceStatus(); };
}
function updatePeople(list) {
  const previous = new Set(people.keys());
  people.clear();
  for (const person of list) if (person.id !== sessionId) people.set(person.id, person);
  for (const id of previous) if (!people.has(id)) { closePeer(id); micStates.delete(id); voicePreferences.delete(id); }
  renderPeople();
  for (const person of people.values()) ensurePeer(person.id);
}
function renderPeople() {
  if (!activeRoom) return;
  const all = [{ id: sessionId, name: activeRoom.user }, ...people.values()];
  $('#member-count').textContent = String(all.length).padStart(2, '0');
  const container = $('#participants');
  container.replaceChildren();
  all.forEach(person => {
    const micOn = person.id === sessionId ? Boolean(stream) : micStates.has(person.id);
    const isAdmin = person.id === activeRoom.adminId;
    const isMuted = activeRoom.mutedUsers?.has(person.id);
    const row = document.createElement('div'); row.className = 'participant';
    if (person.id !== sessionId) {
      row.title = 'Right-click to adjust voice';
      row.addEventListener('contextmenu', event => openVoiceMenu(event, person));
    }
    const avatar = document.createElement('span'); avatar.className = `avatar ${avatarColor(person.id)} ${micOn ? 'mic-on' : ''}`; avatar.textContent = person.name.slice(0, 1).toUpperCase();
    if (isAdmin) addAdminCrown(avatar);
    const name = document.createElement('span'); name.className = 'participant-name'; name.textContent = person.name + (person.id === sessionId ? ' (you)' : '');
    if (isAdmin) { const badge = document.createElement('span'); badge.className = 'admin-badge'; badge.textContent = 'ADMIN'; name.append(' ', badge); }
    const state = document.createElement('span'); state.className = `participant-state ${micOn ? 'speaking' : ''}`; state.textContent = isMuted ? 'MUTED' : micOn ? 'MIC ON' : 'HERE';
    row.append(avatar, name, state); container.append(row);
  });
  const selfAvatar = $('#self-avatar');
  selfAvatar.textContent = activeRoom.user.slice(0, 1).toUpperCase();
  selfAvatar.className = `avatar user-avatar ${avatarColor(sessionId)}`;
  if (activeRoom.adminId === sessionId) addAdminCrown(selfAvatar);
  updateAdminControls();
  updateMicControl();
}
function timeLabel(timestamp) { return new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
const emojiGraphemeSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;
const emojiCharacterPattern = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const singleEmojiFallbackPattern = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)$/u;
function isSingleEmojiMessage(value) {
  const text = String(value || '').trim();
  if (!text || !emojiCharacterPattern.test(text)) return false;
  if (!emojiGraphemeSegmenter) return singleEmojiFallbackPattern.test(text);
  const segments = emojiGraphemeSegmenter.segment(text)[Symbol.iterator]();
  return !segments.next().done && segments.next().done;
}
function renderLinkedText(element, value) {
  const pattern = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    const raw = match[0];
    let link = raw;
    let punctuation = '';
    while (/[.,!?;:…)]$/.test(link)) { punctuation = link.slice(-1) + punctuation; link = link.slice(0, -1); }
    if (!link) continue;
    element.append(document.createTextNode(value.slice(cursor, match.index)));
    const href = link.startsWith('www.') ? `https://${link}` : link;
    try {
      const parsed = new URL(href);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Unsupported link protocol');
      const anchor = document.createElement('a');
      anchor.href = parsed.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; anchor.textContent = link;
      element.append(anchor);
    } catch {
      element.append(document.createTextNode(link));
    }
    if (punctuation) element.append(document.createTextNode(punctuation));
    cursor = match.index + raw.length;
  }
  element.append(document.createTextNode(value.slice(cursor)));
}
function renderMessages(messages) {
  const container = $('#message-list'); container.replaceChildren();
  container.classList.toggle('has-messages', messages.length > 0);
  if (!messages.length) { const welcome = document.createElement('div'); welcome.className = 'welcome-message'; welcome.innerHTML = '<div class="welcome-spark">✳</div><h2>You made it.</h2><p>This is your room. Drop a message or turn on your mic and say hi.</p>'; container.append(welcome); return; }
  let lastJoinText = null;
  messages.forEach(message => {
    const isJoin = message.system && message.text?.includes(' joined ');
    if (isJoin && message.text === lastJoinText) return;
    appendMessage(message, false);
    lastJoinText = isJoin ? message.text : null;
  });
}
function appendMessage(message, scroll = true) {
  const container = $('#message-list');
  if (!activeRoom) return;
  if (!message.system && message.userId) {
    const indicator = [...container.querySelectorAll('.typing-indicator')].find(item => item.dataset.userId === message.userId);
    if (indicator) {
      const pending = pendingTypingMessages.get(message.userId) || [];
      pending.push({ message, scroll });
      pendingTypingMessages.set(message.userId, pending);
      clearTimeout(typingTimers.get(message.userId));
      typingTimers.delete(message.userId);
      indicator.classList.remove('typing-leave');
      void indicator.offsetWidth;
      indicator.classList.add('typing-leave');
      clearTimeout(pendingTypingMessageTimers.get(message.userId));
      pendingTypingMessageTimers.set(message.userId, setTimeout(() => {
        indicator.remove();
        pendingTypingMessageTimers.delete(message.userId);
        typingTimers.delete(message.userId);
        const queued = pendingTypingMessages.get(message.userId) || [];
        pendingTypingMessages.delete(message.userId);
        queued.forEach(item => appendMessage(item.message, item.scroll));
      }, 240));
      return;
    }
  }
  if (container.querySelector('.welcome-message')) container.replaceChildren();
  container.classList.add('has-messages');
  if (message.system) {
    const item = document.createElement('div'); item.className = 'system-message'; item.textContent = message.text;
    container.append(item);
    if (scroll) container.scrollTop = container.scrollHeight;
    return;
  }
  const row = document.createElement('article'); row.className = 'message';
  row.dataset.messageId = message.id;
  const avatar = document.createElement('div'); avatar.className = `avatar ${avatarColor(message.userId)}`; avatar.textContent = message.user.slice(0, 1).toUpperCase();
  const reactionStats = document.createElement('div'); reactionStats.className = 'reaction-stats';
  reactionStats.classList.toggle('no-reactions', !((message.reactions?.like || 0) + (message.reactions?.dislike || 0)));
  for (const [reaction, icon, label] of [['like', '👍', 'Like'], ['dislike', '👎', 'Dislike']]) {
    const stat = document.createElement('button'); stat.type = 'button'; stat.className = `reaction-control ${message.myReaction === reaction ? 'selected' : ''}`;
    stat.dataset.reaction = reaction; stat.title = `${label} anonymously`; stat.setAttribute('aria-label', `${label} anonymously`); stat.setAttribute('aria-pressed', String(message.myReaction === reaction));
    renderReactionControl(stat, reaction, Number(message.reactions?.[reaction] || 0));
    reactionStats.append(stat);
  }
  const content = document.createElement('div'); content.className = 'message-content';
  const meta = document.createElement('div'); meta.className = 'message-meta';
  const username = document.createElement('b'); username.textContent = message.user;
  const time = document.createElement('time'); time.textContent = timeLabel(message.time);
  const text = document.createElement('div'); text.className = 'message-text';
  if (isSingleEmojiMessage(message.text)) text.classList.add('single-emoji');
  renderLinkedText(text, message.text || '');
  meta.append(username, time); content.append(meta);
  if (message.text) content.append(text);
  if (message.image) {
    const image = document.createElement('img'); image.className = 'chat-image'; image.src = apiUrl(message.image); image.alt = `${message.user}'s image`; image.loading = 'lazy';
    content.append(image);
  }
  row.append(avatar, content, reactionStats); container.append(row);
  if (scroll) container.scrollTop = container.scrollHeight;
}
function applyReaction(update) {
  const row = [...$('#message-list').querySelectorAll('.message')].find(message => message.dataset.messageId === update.messageId);
  if (!row) return;
  for (const reaction of ['like', 'dislike']) {
    const button = row.querySelector(`[data-reaction="${reaction}"]`);
    const selected = update.myReaction === reaction;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
    const count = Number(update.reactions?.[reaction] || 0);
    renderReactionControl(button, reaction, count);
  }
  const total = Number(update.reactions?.like || 0) + Number(update.reactions?.dislike || 0);
  row.querySelector('.reaction-stats').classList.toggle('no-reactions', total === 0);
}
function renderReactionControl(button, reaction, count) {
  button.replaceChildren();
  button.classList.toggle('zero-reaction', count === 0);
  const emoji = document.createElement('span'); emoji.textContent = reaction === 'like' ? '👍' : '👎';
  button.append(emoji);
  if (count > 0) {
    const total = document.createElement('span'); total.className = 'reaction-stat-count'; total.textContent = String(count);
    button.append(total);
    button.title = `${count} ${reaction === 'like' ? 'likes' : 'dislikes'}; change your reaction anonymously`;
  } else {
    button.title = `${reaction === 'like' ? 'Like' : 'Dislike'} anonymously`;
  }
}
function systemMessage(text) {
  const item = document.createElement('div'); item.className = 'system-message'; item.textContent = text;
  $('#message-list').append(item);
}
function showTyping(userId, userName) {
  const container = $('#message-list');
  let indicator = [...container.querySelectorAll('.typing-indicator')].find(item => item.dataset.userId === userId);
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.className = 'typing-indicator';
    indicator.dataset.userId = userId;
    container.append(indicator);
  }
  indicator.textContent = `${userName} typing…`;
  indicator.classList.remove('typing-leave');
  container.scrollTop = container.scrollHeight;
  clearTimeout(typingTimers.get(userId));
  typingTimers.set(userId, setTimeout(() => {
    indicator.classList.add('typing-leave');
    typingTimers.set(userId, setTimeout(() => {
      indicator.remove();
      typingTimers.delete(userId);
    }, 240));
  }, 1600));
}
$('#message-form').addEventListener('submit', async event => {
  event.preventDefault();
  const field = $('#message-input'); const text = field.value.trim();
  if ((!text && !pendingImage) || !activeRoom) return;
  try {
    const result = await request(`/api/rooms/${activeRoom.code}/messages`, { method: 'POST', body: JSON.stringify({ id: sessionId, text, image: pendingImage?.data || '' }) });
    appendMessage(result.message);
    field.value = '';
    pendingImage = null;
    $('#image-preview').classList.add('hidden');
    $('#image-input').value = '';
    clearImageError();
  } catch (error) {
    if (/Images must be 1\.5 MB/.test(error.message)) showImageError('Image can’t be bigger than 1.5 MB.');
    else notify(error.message, true);
  }
});
const messageList = $('#message-list');
let mobileReactionTimer;
messageList.addEventListener('pointerdown', event => {
  if (window.matchMedia('(hover: hover)').matches) return;
  const row = event.target.closest('.message');
  messageList.querySelectorAll('.message.reactions-open').forEach(item => {
    if (item !== row) item.classList.remove('reactions-open');
  });
  if (!row) return;
  row.classList.add('reactions-open');
  clearTimeout(mobileReactionTimer);
  mobileReactionTimer = setTimeout(() => row.classList.remove('reactions-open'), 2600);
});
messageList.addEventListener('click', async event => {
  const button = event.target.closest('.reaction-control');
  if (!button || !activeRoom) return;
  const messageId = button.closest('.message')?.dataset.messageId;
  if (!messageId) return;
  const reaction = button.classList.contains('selected') ? 'none' : button.dataset.reaction;
  button.classList.remove('reaction-pop');
  void button.offsetWidth;
  button.classList.add('reaction-pop');
  setTimeout(() => button.classList.remove('reaction-pop'), 420);
  button.disabled = true;
  try {
    const result = await request(`/api/rooms/${activeRoom.code}/reactions`, { method: 'POST', body: JSON.stringify({ id: sessionId, messageId, reaction }) });
    applyReaction(result);
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});
const attachMenuToggle = $('#attach-menu-toggle');
const attachMenu = $('#attach-menu');
function closeAttachMenu() {
  attachMenu.classList.add('hidden');
  attachMenuToggle.setAttribute('aria-expanded', 'false');
}
attachMenuToggle.addEventListener('click', () => {
  const opening = attachMenu.classList.contains('hidden');
  attachMenu.classList.toggle('hidden', !opening);
  attachMenuToggle.setAttribute('aria-expanded', String(opening));
});
$('#attach-image').addEventListener('click', () => { closeAttachMenu(); $('#image-input').click(); });
document.addEventListener('click', event => { if (!event.target.closest('.attach-wrap')) closeAttachMenu(); });
function showImageError(message) {
  const error = $('#image-error');
  error.textContent = message;
  error.classList.remove('hidden');
}
function clearImageError() {
  $('#image-error').textContent = '';
  $('#image-error').classList.add('hidden');
}
function stageImage(file) {
  pendingImage = null;
  $('#image-preview').classList.add('hidden');
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) {
    showImageError('Choose a PNG, JPG, GIF, or WebP image.'); return;
  }
  if (file.size > maxImageBytes) {
    showImageError('Image can’t be bigger than 1.5 MB.'); return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    clearImageError();
    pendingImage = { data: String(reader.result), name: file.name || 'Pasted image' };
    $('#image-preview-img').src = pendingImage.data;
    $('#image-preview-name').textContent = pendingImage.name;
    $('#image-preview').classList.remove('hidden');
  };
  reader.onerror = () => showImageError('Could not read that image.');
  reader.readAsDataURL(file);
}
$('#image-input').addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (file) stageImage(file);
  event.target.value = '';
});
document.addEventListener('paste', event => {
  if (!activeRoom) return;
  const item = [...(event.clipboardData?.items || [])].find(clipboardItem => clipboardItem.kind === 'file' && clipboardItem.type.startsWith('image/'));
  const file = item?.getAsFile();
  if (!file) return;
  event.preventDefault();
  stageImage(file);
});
$('#remove-image').addEventListener('click', () => {
  pendingImage = null; $('#image-input').value = ''; $('#image-preview').classList.add('hidden'); clearImageError();
});
$('#message-input').addEventListener('input', () => {
  if (!activeRoom || Date.now() - typingSentAt < 1200) return;
  typingSentAt = Date.now();
  for (const id of people.keys()) signal(id, { kind: 'typing' });
});
$('#copy-code').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(activeRoom.code); $('#copy-label').textContent = 'COPIED ✓'; setTimeout(() => $('#copy-label').textContent = 'COPY ↗', 1600); }
  catch { notify(`Room code: ${activeRoom.code}`); }
});
$('#invite-toggle').addEventListener('click', event => {
  const expanded = event.currentTarget.getAttribute('aria-expanded') === 'true';
  event.currentTarget.setAttribute('aria-expanded', String(!expanded));
  $('#invite-content').classList.toggle('hidden', expanded);
});
$('#room-lock-toggle').addEventListener('click', () => adminAction(activeRoom.locked ? 'unlock' : 'lock'));
$('#admin-force-mute').addEventListener('click', () => {
  const targetId = $('#voice-context-menu').dataset.userId;
  if (targetId) adminAction(activeRoom.mutedUsers.has(targetId) ? 'unmute' : 'mute', targetId);
});
$('#admin-transfer').addEventListener('click', () => {
  const targetId = $('#voice-context-menu').dataset.userId;
  if (targetId) adminAction('transfer', targetId);
});
$('#admin-kick').addEventListener('click', () => {
  const targetId = $('#voice-context-menu').dataset.userId;
  if (targetId) adminAction('kick', targetId);
});
const leaveButton = $('#leave-button');
const leaveConfirm = $('#leave-confirm');
function hideLeaveConfirm() {
  leaveConfirm.classList.add('hidden');
  leaveButton.setAttribute('aria-expanded', 'false');
}
leaveButton.addEventListener('click', () => {
  const opening = leaveConfirm.classList.contains('hidden');
  leaveConfirm.classList.toggle('hidden', !opening);
  leaveButton.setAttribute('aria-expanded', String(opening));
});
$('#cancel-leave').addEventListener('click', hideLeaveConfirm);
$('#confirm-leave').addEventListener('click', () => { hideLeaveConfirm(); leaveRoom(); });
document.addEventListener('click', event => {
  if (!event.target.closest('.leave-wrap')) hideLeaveConfirm();
  if (!event.target.closest('#voice-context-menu')) hideVoiceMenu();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') { hideLeaveConfirm(); closeAttachMenu(); hideVoiceMenu(); } });
$('#speaker-mute-button').addEventListener('click', () => {
  muteAllRemoteAudio = !muteAllRemoteAudio;
  updateGlobalMuteButton();
  for (const id of peers.keys()) applyAudioPreferences(id);
});
$('#voice-mute-user').addEventListener('click', () => {
  const id = $('#voice-context-menu').dataset.userId;
  if (!id) return;
  const preferences = preferencesFor(id);
  preferences.muted = !preferences.muted;
  $('#voice-mute-user').textContent = preferences.muted ? 'Unmute user' : 'Mute user';
  applyAudioPreferences(id);
});
$('#voice-volume').addEventListener('input', event => {
  const id = $('#voice-context-menu').dataset.userId;
  if (!id) return;
  if ($('#voice-context-menu').dataset.ownMic === 'true') {
    micVolume = Number(event.target.value) / 100;
    if (micGainNode && micAudioContext) micGainNode.gain.setTargetAtTime(micVolume, micAudioContext.currentTime, 0.02);
    $('#voice-volume-value').textContent = `${event.target.value}%`;
    return;
  }
  const preferences = preferencesFor(id);
  preferences.volume = Number(event.target.value) / 100;
  $('#voice-volume-value').textContent = `${event.target.value}%`;
  applyAudioPreferences(id);
});
document.addEventListener('click', event => { if (!event.target.closest('#voice-context-menu')) hideVoiceMenu(); });
async function leaveRoom(updateUrl = true) {
  if (!activeRoom) return;
  const room = activeRoom;
  source?.close(); source = null;
  stream?.getTracks().forEach(track => track.stop()); stream = null; stopWindowAudio(); closeMicAudioContext();
  for (const id of peers.keys()) closePeer(id);
  micStates.clear();
  activeRoom = null;
  if (updateUrl && location.pathname !== '/') history.pushState({}, '', '/');
  $('#mic-button').classList.remove('active');
  showLanding();
  try { await request(`/api/rooms/${room.code}`, { method: 'DELETE', body: JSON.stringify({ id: sessionId }) }); }
  catch (error) { notify(`You left the room, but couldn't notify the other players: ${error.message}`, true); }
}

window.addEventListener('popstate', () => {
  const match = location.pathname.match(/^\/room\/([A-Z0-9]{6})\/?$/i);
  if (!match && activeRoom) { leaveRoom(false); return; }
  if (match && (!activeRoom || activeRoom.code !== match[1].toUpperCase())) {
    const savedName = sessionStorage.getItem('partyline-user');
    if (savedName) enterRoom(match[1], savedName, '', false).catch(error => { notify(error.message, true); showLanding(); });
    else { $('#room-code').value = match[1].toUpperCase(); showLanding(); }
  }
});

const rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
function closePeer(id) {
  const peer = peers.get(id);
  if (!peer) return;
  peer.pc.close();
  if (peer.audio) {
    peer.audio.pause();
    peer.audio.srcObject = null;
    peer.audio.remove();
  }
  peers.delete(id);
}
function hideVoiceMenu() { $('#voice-context-menu').classList.add('hidden'); }
function preferencesFor(id) {
  if (!voicePreferences.has(id)) voicePreferences.set(id, { muted: false, volume: 1 });
  return voicePreferences.get(id);
}
function applyAudioPreferences(id) {
  const audio = peers.get(id)?.audio;
  if (!audio) return;
  const preferences = preferencesFor(id);
  audio.muted = muteAllRemoteAudio || preferences.muted || preferences.volume === 0;
  audio.volume = preferences.volume;
}
function updateGlobalMuteButton() {
  const button = $('#speaker-mute-button');
  button.classList.toggle('muted', muteAllRemoteAudio);
  button.setAttribute('aria-pressed', String(muteAllRemoteAudio));
  button.setAttribute('aria-label', muteAllRemoteAudio ? 'Unmute everyone else' : 'Mute everyone else');
  button.title = muteAllRemoteAudio ? 'Unmute everyone else' : 'Mute everyone else';
}
function openVoiceMenu(event, person) {
  event.preventDefault();
  const menu = $('#voice-context-menu');
  menu.dataset.userId = person.id;
  const ownMic = person.id === sessionId;
  menu.dataset.ownMic = String(ownMic);
  const preferences = ownMic ? null : preferencesFor(person.id);
  $('#voice-context-name').textContent = ownMic ? 'Your microphone' : person.name;
  $('#voice-mute-user').classList.toggle('hidden', ownMic);
  $('#voice-mute-user').textContent = preferences?.muted ? 'Unmute user' : 'Mute user';
  const canModerate = !ownMic && activeRoom?.adminId === sessionId;
  $('#admin-actions').classList.toggle('hidden', !canModerate);
  if (canModerate) $('#admin-force-mute').textContent = activeRoom.mutedUsers.has(person.id) ? 'Allow microphone' : 'Force mute';
  $('.voice-volume-label span').textContent = ownMic ? 'Mic level' : 'Voice volume';
  $('#voice-volume').max = ownMic ? '200' : '100';
  const value = ownMic ? Math.round(micVolume * 100) : Math.round(preferences.volume * 100);
  $('#voice-volume').value = String(value);
  $('#voice-volume-value').textContent = `${value}%`;
  menu.classList.remove('hidden');
  const bounds = menu.getBoundingClientRect();
  const row = event.currentTarget.getBoundingClientRect();
  const left = Math.max(8, Math.min(row.left, innerWidth - bounds.width - 8));
  const below = row.bottom + 8;
  const top = below + bounds.height <= innerHeight - 8 ? below : row.top - bounds.height - 8;
  menu.style.left = `${left}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}
async function setupMicGain() {
  const track = stream?.getAudioTracks()[0];
  if (!track) return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    outgoingMicTrack = track;
    if (displayStream) { stopWindowAudio(); notify('This browser cannot mix window audio with your microphone.', true); }
    return track;
  }
  try {
    micAudioContext = new AudioContextClass();
    micSourceNode = micAudioContext.createMediaStreamSource(stream);
    micGainNode = micAudioContext.createGain();
    micGainNode.gain.value = micVolume;
    const destination = micAudioContext.createMediaStreamDestination();
    micSourceNode.connect(micGainNode);
    micGainNode.connect(destination);
    connectWindowAudio();
    outgoingMicTrack = destination.stream.getAudioTracks()[0];
    await micAudioContext.resume();
    return outgoingMicTrack;
  } catch (error) {
    console.warn('Mic gain control unavailable', error);
    micAudioContext?.close().catch(() => {});
    micAudioContext = null; micGainNode = null; micSourceNode = null; windowSourceNode = null; outgoingMicTrack = track;
    if (displayStream) { stopWindowAudio(); notify('Could not mix window audio with your microphone.', true); }
    return track;
  }
}
function closeMicAudioContext() {
  micSourceNode?.disconnect(); windowSourceNode?.disconnect();
  micGainNode = null;
  micSourceNode = null; windowSourceNode = null;
  outgoingMicTrack = null;
  if (micAudioContext) micAudioContext.close().catch(() => {});
  micAudioContext = null;
}
function renderVoiceSourceStatus() {
  const button = $('#voice-source-button');
  button.classList.toggle('sharing', Boolean(displayStream));
  button.querySelector('.voice-live-dot').classList.toggle('active', Boolean(displayStream));
  const audioTrack = displayStream?.getAudioTracks()[0];
  const screenTrack = displayStream?.getVideoTracks()[0];
  const label = screenTrack?.label || audioTrack?.label || 'window';
  $('#voice-channel-status').textContent = displayStream
    ? (stream ? `Sharing audio: ${label}` : `Selected: ${label}; turn mic on to send`)
    : (stream ? 'Microphone is on' : 'Choose a window audio source');
}
function connectWindowAudio() {
  if (!displayStream || !micAudioContext || !micGainNode) return;
  const tracks = displayStream.getAudioTracks();
  if (!tracks.length) return;
  windowSourceNode?.disconnect();
  windowSourceNode = micAudioContext.createMediaStreamSource(new MediaStream(tracks));
  windowSourceNode.connect(micGainNode);
}
function stopWindowAudio() {
  const oldStream = displayStream;
  if (!oldStream) return;
  displayStream = null;
  windowSourceNode?.disconnect(); windowSourceNode = null;
  oldStream.getTracks().forEach(track => track.stop());
  renderVoiceSourceStatus();
}
$('#voice-source-button').addEventListener('click', async () => {
  if (displayStream) { stopWindowAudio(); return; }
  if (!activeRoom) return;
  if (!navigator.mediaDevices?.getDisplayMedia) {
    notify('Window audio sharing needs a supported browser and HTTPS.', true); return;
  }
  try {
    const selected = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    if (!selected.getAudioTracks().length) {
      selected.getTracks().forEach(track => track.stop());
      notify('No window audio was shared. Choose a source and enable audio sharing.', true); return;
    }
    displayStream = selected;
    for (const track of selected.getTracks()) track.addEventListener('ended', () => stopWindowAudio(), { once: true });
    connectWindowAudio();
    renderVoiceSourceStatus();
  } catch (error) {
    if (error.name !== 'NotAllowedError') notify('Could not capture audio from that window.', true);
  }
});
function ensurePeer(id) {
  if (!activeRoom || id === sessionId || peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection(rtcConfig);
  const transceiver = pc.addTransceiver('audio', { direction: stream ? 'sendrecv' : 'recvonly' });
  if (stream) transceiver.sender.replaceTrack(outgoingMicTrack || stream.getAudioTracks()[0]);
  const peer = { pc, transceiver, audio: null, makingOffer: false, pendingCandidates: [] };
  peers.set(id, peer);
  pc.onicecandidate = event => { if (event.candidate) signal(id, { candidate: event.candidate.toJSON() }); };
  pc.ontrack = event => {
    if (!peer.audio) { peer.audio = document.createElement('audio'); peer.audio.autoplay = true; peer.audio.playsInline = true; peer.audio.className = 'remote-audio'; document.body.append(peer.audio); }
    peer.audio.muted = false;
    peer.audio.volume = 1;
    peer.audio.srcObject = event.streams[0] || new MediaStream([event.track]);
    applyAudioPreferences(id);
    peer.audio.play().catch(() => notify('Tap the page once to hear room audio.'));
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') notify('Voice could not connect through this network. A TURN relay may be needed.', true);
  };
  pc.onnegotiationneeded = async () => {
    if (sessionId.localeCompare(id) > 0 || pc.signalingState !== 'stable') return;
    await createOffer(id, peer);
  };
  if (sessionId.localeCompare(id) < 0) setTimeout(() => createOffer(id, peer), 50);
  return peer;
}
async function createOffer(id, peer) {
  if (!activeRoom || peer.pc.signalingState !== 'stable') return;
  try {
    peer.makingOffer = true;
    await peer.pc.setLocalDescription(await peer.pc.createOffer());
    await signal(id, { description: peer.pc.localDescription });
  } catch (error) { console.warn('Voice offer failed', error); }
  finally { peer.makingOffer = false; }
}
async function onSignal(message) {
  if (message.kind === 'typing') {
    showTyping(message.from, message.fromName); return;
  }
  if (message.kind === 'mic-state-request') {
    signal(message.from, { kind: 'mic-state', enabled: Boolean(stream) }); return;
  }
  if (message.kind === 'mic-state') {
    if (message.enabled) micStates.add(message.from);
    else micStates.delete(message.from);
    renderPeople(); return;
  }
  let peer = ensurePeer(message.from);
  if (!peer) return;
  try {
    if (message.kind === 'renegotiate') {
      if (sessionId.localeCompare(message.from) < 0) await createOffer(message.from, peer);
      return;
    }
    if (message.candidate) {
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(message.candidate);
      else peer.pendingCandidates.push(message.candidate);
      return;
    }
    if (!message.description) return;
    const collision = message.description.type === 'offer' && (peer.makingOffer || peer.pc.signalingState !== 'stable');
    if (collision) return;
    await peer.pc.setRemoteDescription(message.description);
    for (const candidate of peer.pendingCandidates.splice(0)) await peer.pc.addIceCandidate(candidate);
    if (message.description.type === 'offer') {
      await peer.pc.setLocalDescription(await peer.pc.createAnswer());
      await signal(message.from, { description: peer.pc.localDescription });
    }
  } catch (error) { console.warn('Voice signal failed', error); }
}
async function signal(to, data) {
  if (!activeRoom) return;
  try { await request(`/api/rooms/${activeRoom.code}/signal`, { method: 'POST', body: JSON.stringify({ from: sessionId, to, ...data }) }); }
  catch (error) { if (!/no longer connected/.test(error.message)) console.warn(error); }
}
$('#mic-button').addEventListener('click', async () => {
  if (!activeRoom) return;
  if (forcedMuted) { notify('An administrator muted your microphone.', true); return; }
  if (stream) {
    stream.getTracks().forEach(track => track.stop()); stream = null; closeMicAudioContext();
    $('#mic-button').classList.remove('active'); $('#mic-button').title = 'Turn mic on; right-click to adjust your level';
    $('#mic-button').setAttribute('aria-label', 'Turn on microphone; right-click to adjust your level');
    renderVoiceSourceStatus(); renderPeople();
    for (const [id, peer] of peers) {
      signal(id, { kind: 'mic-state', enabled: false });
      await peer.transceiver.sender.replaceTrack(null); peer.transceiver.direction = 'recvonly';
      if (sessionId.localeCompare(id) > 0) signal(id, { kind: 'renegotiate' });
    }
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) { notify('Microphone access needs HTTPS or localhost.', true); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await setupMicGain();
    $('#mic-button').classList.add('active'); $('#mic-button').title = 'Turn mic off; right-click to adjust your level';
    $('#mic-button').setAttribute('aria-label', 'Turn off microphone; right-click to adjust your level');
    renderVoiceSourceStatus(); renderPeople();
    for (const [id, peer] of peers) {
      signal(id, { kind: 'mic-state', enabled: true });
      await peer.transceiver.sender.replaceTrack(outgoingMicTrack || stream.getAudioTracks()[0]); peer.transceiver.direction = 'sendrecv';
      if (sessionId.localeCompare(id) > 0) signal(id, { kind: 'renegotiate' });
    }
  } catch (error) {
    notify(error.name === 'NotAllowedError' ? 'Allow microphone access in your browser to join voice.' : 'Could not start your microphone.', true);
  }
});
$('#mic-button').addEventListener('contextmenu', event => {
  if (activeRoom) openVoiceMenu(event, { id: sessionId, name: activeRoom.user });
});
document.addEventListener('pointerdown', () => {
  unlockRoomSounds();
  for (const audio of document.querySelectorAll('audio.remote-audio')) {
    if (audio.paused) audio.play().catch(() => {});
  }
}, { passive: true });
window.addEventListener('beforeunload', () => {
  source?.close(); stream?.getTracks().forEach(track => track.stop()); stopWindowAudio(); closeMicAudioContext();
  if (activeRoom) fetch(apiUrl(`/api/rooms/${activeRoom.code}`), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: sessionId }), keepalive: true });
});

const initialRoom = location.pathname.match(/^\/room\/([A-Z0-9]{6})\/?$/i);
if (initialRoom) {
  const savedName = sessionStorage.getItem('partyline-user');
  if (savedName) enterRoom(initialRoom[1], savedName, '', false).catch(error => { notify(error.message, true); showLanding(); $('#room-code').value = initialRoom[1].toUpperCase(); });
  else $('#room-code').value = initialRoom[1].toUpperCase();
}
