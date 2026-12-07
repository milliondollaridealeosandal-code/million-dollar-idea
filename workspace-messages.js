import {
  auth,
  createMdiConversation,
  getTeamDashboardSnapshot,
  markMdiConversationRead,
  sendMdiMessage,
  subscribeMdiInbox,
  subscribeMdiMessages,
} from './firebase-client.js?v=20261025-2';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const initials = value => String(value || 'MDI').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
const timeLabel = value => value ? new Date(Number(value)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
const dateLabel = value => {
  const date = new Date(Number(value) || Date.now());
  const today = new Date();
  return date.toDateString() === today.toDateString() ? 'Today' : date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
};

export async function renderMdiMessages(root, showToast = () => {}) {
  let inboxRows = [];
  let contacts = [];
  let activeConversation = null;
  let messages = [];
  let query = '';
  let activeTab = 'Chats';
  let activeUnsubscribe = () => {};
  let inboxUnsubscribe = () => {};
  let busy = false;
  let failedDraft = '';
  let filter = 'All';
  const user = auth?.currentUser;
  const team = window.mdiActiveTeam;

  root.innerHTML = `
    <section class="mdi-messenger" aria-label="MDI messages">
      <header class="messenger-topline">
        <div class="messenger-tabs" role="tablist" aria-label="Messaging sections">
          ${['Chats', 'Contacts', 'Activity', 'Settings'].map((tab, index) => `<button type="button" role="tab" aria-selected="${index === 0}" data-messenger-tab="${tab}">${tab}</button>`).join('')}
        </div>
        <button type="button" class="messenger-new" data-create-team-chat aria-label="Open your team conversation"><span aria-hidden="true">＋</span> Team chat</button>
      </header>
      <div class="messenger-layout">
        <aside class="messenger-list-panel" aria-label="Conversations and contacts">
          <div class="messenger-list-heading"><div><span class="messenger-kicker">YOUR SPACE</span><h2 data-list-title>Chats</h2></div><span class="messenger-online" title="Live team data"><i></i> LIVE</span></div>
          <label class="messenger-search"><span aria-hidden="true">⌕</span><input type="search" data-messenger-search placeholder="Search chats and people" aria-label="Search chats and people"></label>
          <div class="messenger-filters" role="group" aria-label="Filter chats">
            ${['All', 'Unread', 'Groups'].map(value => `<button type="button" data-messenger-filter="${value}" aria-pressed="${value === 'All'}">${value}</button>`).join('')}
          </div>
          <div class="messenger-list" data-messenger-list aria-live="polite"><div class="messenger-loading"><i></i><span>Loading your team inbox…</span></div></div>
        </aside>
        <section class="messenger-room" aria-label="Selected conversation" data-message-room>
          <div class="messenger-welcome"><div class="glass-orbit" aria-hidden="true"><span></span><i></i></div><span class="messenger-kicker">MDI MESSAGING</span><h2>Good conversations<br><em>move teams forward.</em></h2><p>Choose a conversation or start one with someone in your active startup workspace.</p><button type="button" data-create-team-chat>Open team chat <span aria-hidden="true">↗</span></button></div>
        </section>
      </div>
      <p class="messenger-security-note"><span aria-hidden="true">ⓘ</span> Active workspace members only. This version does not yet provide end-to-end encryption; don’t send passwords or private keys.</p>
    </section>`;

  const list = root.querySelector('[data-messenger-list]');
  const room = root.querySelector('[data-message-room]');
  const search = root.querySelector('[data-messenger-search]');
  const listenerController = new AbortController();

  function setListTitle() {
    root.querySelector('[data-list-title]').textContent = activeTab;
    root.querySelectorAll('[data-messenger-tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.messengerTab === activeTab)));
  }

  function visibleConversations() {
    const normalized = query.toLowerCase();
    return inboxRows.filter(row => {
      if (filter === 'Unread' && !Number(row.unreadCount)) return false;
      if (filter === 'Groups' && row.type !== 'team') return false;
      return !normalized || `${row.title} ${row.subtitle} ${row.lastMessage}`.toLowerCase().includes(normalized);
    });
  }

  function renderList() {
    setListTitle();
    if (activeTab === 'Settings') {
      list.innerHTML = `<article class="messenger-settings-card"><span class="messenger-icon">⌑</span><b>Workspace privacy</b><p>Only current members of ${escapeHTML(team?.name || 'your startup')} can open its conversations.</p><p class="messenger-warning">End-to-end encryption, disappearing messages, file sharing, and voice notes are not enabled in this version.</p><a href="profile.html">Manage your MDI profile ↗</a></article>`;
      return;
    }
    if (activeTab === 'Contacts') {
      const people = contacts.filter(person => person.uid !== user?.uid && (!query || `${person.name} ${person.username} ${person.role}`.toLowerCase().includes(query.toLowerCase())));
      if (!people.length) {
        list.innerHTML = `<div class="messenger-empty"><span>◎</span><b>${contacts.length <= 1 ? 'No teammates yet' : 'No people match'}</b><p>${contacts.length <= 1 ? 'Add a teammate to your active startup plan to start messaging.' : 'Try another name or role.'}</p>${contacts.length <= 1 ? '<a href="index.html#pricing">Explore team plans ↗</a>' : ''}</div>`;
        return;
      }
      list.innerHTML = people.map(person => `<button type="button" class="messenger-person" data-message-person="${escapeHTML(person.uid)}"><span class="messenger-avatar">${escapeHTML(initials(person.name))}</span><span class="messenger-copy"><b>${escapeHTML(person.name)}</b><small>@${escapeHTML(person.username || 'mdi-member')} · ${escapeHTML(person.role)}</small></span><span class="messenger-person-arrow" aria-hidden="true">↗</span></button>`).join('');
      return;
    }
    if (activeTab === 'Activity') {
      const rows = inboxRows.filter(row => !query || `${row.title} ${row.subtitle} ${row.lastMessage}`.toLowerCase().includes(query.toLowerCase()));
      list.innerHTML = rows.length ? rows.map(row => `<button type="button" class="messenger-activity" data-open-conversation="${escapeHTML(row.id)}"><span class="messenger-activity-dot"></span><span><b>${escapeHTML(row.title || 'Conversation update')}</b><small>${escapeHTML(row.lastMessage || 'Conversation created')} · ${escapeHTML(dateLabel(row.lastMessageAt || row.createdAt))}</small></span></button>`).join('') : '<div class="messenger-empty"><span>◷</span><b>No message activity</b><p>New conversations and replies will show here.</p></div>';
      return;
    }
    const rows = visibleConversations();
    if (!rows.length) {
      list.innerHTML = `<div class="messenger-empty"><span>⌑</span><b>${inboxRows.length ? 'No chats match' : 'Your inbox is ready'}</b><p>${inboxRows.length ? 'Try another search or filter.' : 'Start with your active startup team. Your real conversations will appear here.'}</p>${!inboxRows.length && team ? '<button type="button" data-create-team-chat>Open team chat ↗</button>' : ''}</div>`;
      return;
    }
    list.innerHTML = rows.map(row => `<button type="button" class="messenger-conversation ${activeConversation?.id === row.id ? 'is-selected' : ''}" data-open-conversation="${escapeHTML(row.id)}" aria-current="${activeConversation?.id === row.id ? 'true' : 'false'}"><span class="messenger-avatar ${row.type === 'team' ? 'is-team' : ''}">${escapeHTML(initials(row.title))}</span><span class="messenger-copy"><b>${escapeHTML(row.title || 'MDI conversation')}</b><small>${escapeHTML(row.lastMessage || row.subtitle || 'No messages yet')}</small></span><span class="messenger-meta"><time>${escapeHTML(timeLabel(row.lastMessageAt || row.createdAt))}</time>${Number(row.unreadCount) ? `<i aria-label="${Number(row.unreadCount)} unread messages">${Number(row.unreadCount) > 9 ? '9+' : Number(row.unreadCount)}</i>` : ''}</span></button>`).join('');
  }

  function renderRoom() {
    if (!activeConversation) {
      room.innerHTML = `<div class="messenger-welcome"><div class="glass-orbit" aria-hidden="true"><span></span><i></i></div><span class="messenger-kicker">MDI MESSAGING</span><h2>Good conversations<br><em>move teams forward.</em></h2><p>Choose a conversation or start one with someone in your active startup workspace.</p><button type="button" data-create-team-chat>Open team chat <span aria-hidden="true">↗</span></button></div>`;
      return;
    }
    const conversation = inboxRows.find(row => row.id === activeConversation.id) || activeConversation;
    const previousComposer = room.querySelector('[data-message-form] textarea');
    const savedDraft = previousComposer?.value || failedDraft;
    failedDraft = '';
    const restoreComposerFocus = previousComposer && document.activeElement === previousComposer;
    let lastDate = '';
    const messageMarkup = messages.map(message => {
      const date = dateLabel(message.createdAt);
      const divider = date !== lastDate ? `<div class="message-day"><span>${escapeHTML(date)}</span></div>` : '';
      lastDate = date;
      const own = message.senderUid === user?.uid;
      return `${divider}<article class="message-bubble ${own ? 'is-own' : ''}"><span class="message-sender">${escapeHTML(own ? 'You' : message.senderName || 'Teammate')}</span><p>${escapeHTML(message.body)}</p><footer><time>${escapeHTML(timeLabel(message.createdAt))}</time>${own ? '<span>Sent</span>' : ''}</footer></article>`;
    }).join('');
    room.innerHTML = `<header class="conversation-header"><button type="button" class="conversation-back" data-back-to-chats aria-label="Back to chats">←</button><span class="messenger-avatar ${conversation.type === 'team' ? 'is-team' : ''}">${escapeHTML(initials(conversation.title))}</span><div><h3>${escapeHTML(conversation.title || 'MDI conversation')}</h3><p><i></i> ${escapeHTML(conversation.subtitle || team?.name || 'Active MDI workspace')} · members only</p></div><button type="button" class="conversation-info" data-show-security aria-label="Conversation privacy details">ⓘ</button></header><div class="conversation-messages" data-messages aria-live="polite">${messageMarkup || '<div class="conversation-empty"><span>✳</span><b>This conversation is yours to start</b><p>Say hello to your startup team.</p></div>'}</div><form class="conversation-composer" data-message-form><label class="composer-input"><span class="composer-spark" aria-hidden="true">✳</span><textarea name="body" rows="1" maxlength="4000" placeholder="Message ${escapeHTML(conversation.title || 'your team')}…" aria-label="Write a message"></textarea></label><span class="composer-hint">Enter to send · Shift + Enter for a new line</span><button type="submit" aria-label="Send message" ${busy ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12 20 4l-4 16-4-6-8-2Zm8 2 8-10"/></svg></button></form>`;
    const messageContainer = room.querySelector('[data-messages]');
    if (messageContainer) messageContainer.scrollTop = messageContainer.scrollHeight;
    const nextComposer = room.querySelector('[data-message-form] textarea');
    if (nextComposer && savedDraft) nextComposer.value = savedDraft;
    if (nextComposer && restoreComposerFocus) nextComposer.focus({ preventScroll: true });
    room.querySelector('[data-message-form]')?.addEventListener('submit', sendFromForm);
    room.querySelector('[data-message-form] textarea')?.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); room.querySelector('[data-message-form]')?.requestSubmit(); }
    });
  }

  async function openConversation(conversation) {
    activeUnsubscribe();
    activeConversation = typeof conversation === 'string' ? inboxRows.find(row => row.id === conversation) : conversation;
    if (!activeConversation?.id) return;
    failedDraft = '';
    messages = [];
    renderList();
    renderRoom();
    activeUnsubscribe = subscribeMdiMessages(activeConversation.id, next => {
      messages = next;
      renderRoom();
    }, error => {
      room.querySelector('[data-messages]')?.insertAdjacentHTML('beforeend', `<p class="messenger-inline-error">${escapeHTML(error.message || 'Messages could not be loaded.')}</p>`);
    });
    markMdiConversationRead(activeConversation.id).catch(error => console.warn('Conversation read state was not updated.', error));
    room.classList.add('is-open-mobile');
  }

  async function startConversation(recipientUid = null) {
    if (!team?.id) {
      showToast('Create or join an active startup team before messaging.');
      return;
    }
    if (busy) return;
    busy = true;
    root.querySelectorAll('[data-create-team-chat], [data-message-person]').forEach(button => { button.disabled = true; });
    try {
      const result = await createMdiConversation(team.id, recipientUid);
      const row = inboxRows.find(item => item.id === result.conversationId) || { id: result.conversationId, title: result.title, type: recipientUid ? 'direct' : 'team', subtitle: team.name };
      activeTab = 'Chats';
      renderList();
      await openConversation(row);
      showToast(recipientUid ? 'Conversation opened.' : 'Team chat opened.');
    } catch (error) {
      showToast(error.message || 'The conversation could not be opened.');
    } finally {
      busy = false;
      root.querySelectorAll('[data-create-team-chat], [data-message-person]').forEach(button => { button.disabled = false; });
    }
  }

  async function sendFromForm(event) {
    event.preventDefault();
    if (busy || !activeConversation) return;
    const form = event.currentTarget;
    const textarea = form.elements.body;
    const body = textarea.value.trim();
    if (!body) return;
    const messageId = crypto.randomUUID().replace(/-/g, '');
    textarea.value = '';
    busy = true;
    renderRoom();
    try {
      await sendMdiMessage(activeConversation.id, body, messageId);
    } catch (error) {
      failedDraft = body;
      showToast(error.message || 'Message could not be sent. Try again.');
    } finally {
      busy = false;
      renderRoom();
      room.querySelector('[data-message-form] textarea')?.focus();
    }
  }

  function loadError(error) {
    list.innerHTML = `<div class="messenger-empty is-error"><span>!</span><b>Could not load your inbox</b><p>${escapeHTML(error.message || 'Check your connection and messaging setup, then retry.')}</p><button type="button" data-retry-messages>Try again</button></div>`;
  }

  async function connectInbox() {
    if (!team?.id) return;
    inboxUnsubscribe();
    inboxUnsubscribe = () => {};
    list.innerHTML = '<div class="messenger-loading"><i></i><span>Loading your team inbox…</span></div>';
    try {
      const snapshot = await getTeamDashboardSnapshot(team.id);
      contacts = snapshot.members || [];
      renderList();
      inboxUnsubscribe = subscribeMdiInbox(rows => {
        inboxRows = rows.filter(row => row.teamId === team.id);
        if (activeConversation) activeConversation = inboxRows.find(row => row.id === activeConversation.id) || activeConversation;
        renderList();
        if (activeConversation) renderRoom();
      }, loadError);
    } catch (error) {
      loadError(error);
    }
  }

  root.addEventListener('click', event => {
    const tab = event.target.closest('[data-messenger-tab]');
    if (tab) { activeTab = tab.dataset.messengerTab; query = ''; search.value = ''; filter = 'All'; root.querySelectorAll('[data-messenger-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.messengerFilter === 'All'))); renderList(); return; }
    const filterButton = event.target.closest('[data-messenger-filter]');
    if (filterButton) { filter = filterButton.dataset.messengerFilter; root.querySelectorAll('[data-messenger-filter]').forEach(button => button.setAttribute('aria-pressed', String(button === filterButton))); renderList(); return; }
    if (event.target.closest('[data-create-team-chat]')) { startConversation(); return; }
    const personButton = event.target.closest('[data-message-person]');
    if (personButton) { startConversation(personButton.dataset.messagePerson); return; }
    const conversationButton = event.target.closest('[data-open-conversation]');
    if (conversationButton) { openConversation(conversationButton.dataset.openConversation); return; }
    if (event.target.closest('[data-back-to-chats]')) { room.classList.remove('is-open-mobile'); activeConversation = null; activeUnsubscribe(); activeUnsubscribe = () => {}; renderList(); renderRoom(); return; }
    if (event.target.closest('[data-show-security]')) showToast('Only active members of this startup can open its conversations. End-to-end encryption is not active yet.');
    if (event.target.closest('[data-retry-messages]')) connectInbox();
  }, { signal: listenerController.signal });
  search.addEventListener('input', () => { query = search.value.trim(); renderList(); }, { signal: listenerController.signal });

  if (!user) {
    loadError(new Error('Sign in to use MDI messaging.'));
    return () => { listenerController.abort(); activeUnsubscribe(); inboxUnsubscribe(); };
  }
  if (!team?.id) {
    contacts = [];
    inboxRows = [];
    renderList();
    room.innerHTML = `<div class="messenger-welcome"><div class="glass-orbit" aria-hidden="true"><span></span><i></i></div><span class="messenger-kicker">MDI MESSAGING</span><h2>Your team,<br><em>one conversation away.</em></h2><p>Messaging is available inside an active startup workspace, so every chat stays with the right team.</p><a href="index.html#pricing">Explore team plans ↗</a><a class="messenger-secondary-link" href="founder-connect.html">Find a startup team ↗</a></div>`;
    return () => { listenerController.abort(); activeUnsubscribe(); inboxUnsubscribe(); };
  }

  await connectInbox();

  return () => { listenerController.abort(); activeUnsubscribe(); inboxUnsubscribe(); };
}
