(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const STORE = 'mdi-workspace-v2';
  const defaults = {
    name: 'Your workspace', user: 'Founder', tasks: [], meetings: [], pages: [], projects: [],
    spaces: ['Company HQ', 'Product', 'Research room', 'Meeting room'],
    activity: []
  };
  let state = readState();
  let toastTimer;
  let currentView = 'Home';
  let editingMeetingId = null;
  let editingPageId = null;
  let currentDetailPage = null;
  let meetingTab = 'upcoming';
  let inboxCleanup = () => {};
  let inboxGeneration = 0;
  const home = $('#viewHome');
  const secondary = $('#secondaryView');
  const toast = $('#toast');
  const modalBackdrop = $('#modalBackdrop');
  const modalForm = $('#modalForm');
  const createOptions = $('.create-options');
  const $name = text => String(text ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const iconPaths = {
    '⌂': '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-6v-7h-4v7H4a1 1 0 0 1-1-1z"/>',
    '✓': '<path d="m5 12 4 4L19 6"/>',
    '◫': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16"/>',
    '⌕': '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
    '◎': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/>',
    '▦': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
    '↗': '<path d="M7 17 17 7M8 7h9v9"/>',
    '◉': '<path d="M5 19c2-5 6-9 14-14 0 8-4 12-9 14z"/><path d="m8 16-3 3m7-7 4 4"/>',
    '⚙': '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.5 2.6-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.9h-3l-.3-1.9a8 8 0 0 1-1.7-1l-1.7.7-1.5-2.6 1.4-1.1a7 7 0 0 1 0-2l-1.4-1.1 1.5-2.6 1.7.7a8 8 0 0 1 1.7-1l.3-1.9h3l.3 1.9a8 8 0 0 1 1.7 1l1.7-.7 1.5 2.6-1.4 1.1a7 7 0 0 1 0 2z"/>',
    '!': '<circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/>',
    '✳': '<path d="M12 3v18M3 12h18m-15.4-6.4 12.8 12.8m0-12.8L5.6 18.4"/>'
  };
  const workspaceIcon = key => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${iconPaths[key] || iconPaths['◫']}</svg>`;

  function readState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (saved && typeof saved === 'object') return { ...structuredClone(defaults), ...saved };
    } catch (error) { console.warn('Workspace data could not be read.', error); }
    return structuredClone(defaults);
  }
  function saveState() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); }
    catch (error) { showToast('Could not save in this browser. Check storage settings.'); }
  }
  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
  }
  function setModal(title, description = '', formMarkup = '') {
    $('#modalTitle').textContent = title;
    $('#modalDescription').textContent = description;
    $('.modal .mini-label').firstChild.textContent = state.name;
    $('.modal-context').textContent = '/ WORKSPACE';
    createOptions.hidden = true;
    modalForm.hidden = false;
    modalForm.innerHTML = formMarkup;
    modalBackdrop.hidden = false;
    const first = $('input, textarea, select, button', modalForm);
    if (first) first.focus();
  }
  function openCreate() {
    $('#modalTitle').textContent = 'Create something new';
    $('#modalDescription').textContent = 'Keep the next move close to the work.';
    createOptions.hidden = false;
    modalForm.hidden = true;
    modalForm.innerHTML = '';
    modalBackdrop.hidden = false;
    $('[data-create="Page"]').focus();
  }
  function closeModal() {
    modalBackdrop.hidden = true;
    editingMeetingId = null;
    editingPageId = null;
    currentDetailPage = null;
  }
  function safeDateLabel(value) {
    if (!value) return 'Date not set';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function taskIsDueToday(value) {
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const raw = String(value || '').trim();
    if (/^today$/i.test(raw)) return true;
    const isoDateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(raw);
    if (isoDateOnly) return isoDateOnly[1] === todayKey;
    if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
      const timestamp = new Date(raw);
      return !Number.isNaN(timestamp.getTime()) && timestamp.getFullYear() === today.getFullYear() && timestamp.getMonth() === today.getMonth() && timestamp.getDate() === today.getDate();
    }
    const monthDay = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(raw);
    const date = monthDay ? new Date(`${monthDay[1]} ${monthDay[2]}, ${monthDay[3] || today.getFullYear()}`) : new Date(raw);
    return !Number.isNaN(date.getTime()) && date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  }
  function taskDateInputValue(value) {
    const raw = String(value || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    if (/^today$/i.test(raw)) {
      const date = new Date();
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime()) && !/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
      return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
    }
    return '';
  }
  function taskDateLabel(value) {
    const raw = String(value || '').trim();
    if (!raw) return 'No date';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const [year, month, day] = raw.split('-').map(Number);
      return new Date(year, month - 1, day).toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
    return /^today$/i.test(raw) ? 'Today' : 'No date';
  }
  function projectProgress(project) {
    const key = String(project.title || '').trim().toLowerCase();
    const tasks = (state.tasks || []).filter(task => String(task.project || '').trim().toLowerCase() === key);
    if (tasks.length) return Math.round(tasks.filter(task => task.done).length / tasks.length * 100);
    return Math.max(0, Math.min(100, Number(project.progress) || 0));
  }
  function renderFounderStageControl() {
    const control = $('#founderStageControl');
    if (!control) return;
    const canEdit = window.mdiCanEditFounderStage === true;
    const stage = window.mdiActiveTeam?.founderStage || state.founderStage || window.mdiFounderProfile?.founderStage || 'idea';
    const labels = { idea: 'Idea', validation: 'Research & validation', building: 'Building', launch: 'Launch' };
    if (!window.mdiFounderProfile?.isFounder && !window.mdiActiveTeam?.role) { control.hidden = true; return; }
    control.hidden = false;
    control.innerHTML = canEdit
      ? `<label for="founderStageSelect"><span>STARTUP STAGE</span><select id="founderStageSelect" aria-label="Change startup stage">${Object.entries(labels).map(([value, label]) => `<option value="${value}" ${stage === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><small>Shared with your startup workspace</small>`
      : `<span class="stage-readonly"><i></i> ${$name(labels[stage] || 'Stage not set')}</span><small>Only the founder can change the startup stage</small>`;
    $('#founderStageSelect')?.addEventListener('change', async event => {
      const select = event.currentTarget;
      select.disabled = true;
      try {
        if (window.MDI_LOCAL_DEMO) {
          const profile = JSON.parse(localStorage.getItem('mdi-local-demo-profile-v1') || '{}');
          profile.founderStage = select.value;
          localStorage.setItem('mdi-local-demo-profile-v1', JSON.stringify(profile));
        } else {
          const { updateSoloFounderStage } = await import('./firebase-client.js?v=20261025-6');
          await updateSoloFounderStage(select.value);
        }
        state.founderStage = select.value;
        if (window.mdiActiveTeam) window.mdiActiveTeam.founderStage = select.value;
        if (window.mdiFounderProfile) window.mdiFounderProfile.founderStage = select.value;
        saveState();
        renderFounderStageControl();
        addActivity(`changed the startup stage to ${labels[select.value]}`, 'Home');
        showToast(`Startup stage updated to ${labels[select.value]}.`);
      } catch (error) {
        select.value = stage;
        showToast(error.message || 'The startup stage could not be saved.');
      } finally { select.disabled = false; }
    });
  }
  function validLink(raw) {
    const value = raw.trim();
    if (!value) return '';
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
    } catch { return null; }
  }
  function addActivity(message, view = 'Inbox') {
    state.activity.unshift({ id: uid(), actor: window.mdiCurrentUserName || state.user, message, view, time: new Date().toISOString() });
    state.activity = state.activity.slice(0, 100);
    saveState();
    renderLiveWorkspaceSummary();
  }
  function setWorkspaceLabels() {
    const viewerName = window.mdiCurrentUserName || state.user;
    $$('.switch-copy b').forEach(el => el.textContent = state.name);
    $$('.switch-copy small').forEach(el => el.textContent = window.mdiActiveTeam ? (window.mdiActiveTeam.role === 'owner' ? 'Founder workspace' : 'Team member workspace') : 'Private workspace');
    $$('.crumb span').forEach(el => el.textContent = state.name);
    const secondaryEyebrow = $('.secondary-view .eyebrow');
    if (secondaryEyebrow) secondaryEyebrow.innerHTML = `<span class="live-indicator"></span> ${$name(state.name)} <span class="eyebrow-divider">/</span> WORKSPACE`;
    $$('.profile-link span b').forEach(el => el.textContent = viewerName);
    $$('.founder-handle').forEach(el => el.textContent = state.username ? `@${state.username}` : 'Founder workspace');
    const firstName = viewerName.split(/\s+/)[0] || 'Founder';
    const greeting = $('#viewHome h1');
    if (greeting) greeting.innerHTML = `Welcome, ${$name(firstName)}<span class="lime-period">.</span>`;
    const initials = viewerName.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
    $('.avatar-you').textContent = initials || 'MD';
    $('.workspace-logo').textContent = (state.name[0] || 'M').toUpperCase();
  }
  function renderDashboardMeeting() {
    const meeting = state.meetings.filter(item => !item.archived).sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
    const card = $('.meeting-card');
    if (!card) return;
    if (!meeting) {
      $('h3', card).textContent = 'No upcoming meetings';
      $('.meeting-detail', card).textContent = 'Schedule a meeting and add its call link.';
      $('.meeting-countdown', card).textContent = 'NO MEETINGS';
      $$('.meeting-people .avatar', card).forEach(avatar => avatar.remove());
      $('#meetingOpen').textContent = 'Schedule meeting +';
      $('#meetingOpen').removeAttribute('data-meeting-id');
      return;
    }
    $('h3', card).textContent = meeting.title;
    $('.meeting-detail', card).innerHTML = `◷ ${$name(safeDateLabel(meeting.date))} <span class="meeting-sep">·</span> ${$name((meeting.guests || 'Team meeting').split(',')[0])}`;
    $('#meetingOpen').textContent = meeting.link ? 'Open meeting ↗' : 'Open agenda ↗';
    $('#meetingOpen').dataset.meetingId = meeting.id;
  }

  function renderLiveWorkspaceSummary() {
    $('.brief-banner').hidden = true;
    const presence = $('.presence');
    if (presence) {
      const stack = $('.avatar-stack', presence);
      if (stack) stack.hidden = true;
      const label = [...presence.children].find(child => child.tagName === 'SPAN' && !child.classList.contains('avatar-stack'));
      if (label) label.textContent = window.mdiActiveTeam ? 'YOUR TEAM' : 'YOUR PRIVATE SPACE';
      presence.removeAttribute('href');
      presence.setAttribute('aria-label', window.mdiActiveTeam ? 'Your verified startup team' : 'Your private founder workspace');
    }
    const activityList = $('#activityList');
    const activity = state.activity || [];
    if (activityList) {
      activityList.innerHTML = activity.length
        ? activity.slice(0, 4).map(item => { const actor = item.actor || window.mdiCurrentUserName || state.user; return `<div class="activity-row"><span class="avatar activity-avatar a1">${$name((actor.split(/\s+/).slice(0, 2).map(part => part[0]).join('') || 'MD').toUpperCase())}</span><div class="activity-copy"><p><b>${$name(actor)}</b> ${$name(item.message)}</p><small>${$name(item.view || 'Workspace')} <span>·</span> ${$name(new Date(item.time).toLocaleString())}</small></div><span class="activity-mark mark-task">✓</span></div>`; }).join('')
        : '<div class="empty-state activity-empty"><span>✳</span><h3>Your workspace activity will appear here</h3><p>Changes you make to tasks, meetings, pages, projects, and funding records will show up here.</p></div>';
    }
    const count = $('.main-nav .count');
    if (count) { count.textContent = String(activity.length); count.hidden = activity.length === 0; }
    const projects = state.projects || [];
    const average = projects.length ? Math.round(projects.reduce((total, project) => total + projectProgress(project), 0) / projects.length) : 0;
    $('.momentum-number').innerHTML = `${average}<span>%</span>`;
    $('.momentum-note').textContent = projects.length ? `From project progress and completed linked tasks across ${projects.length} ${projects.length === 1 ? 'project' : 'projects'}.` : 'Add a project to start tracking progress.';
    const momentumProjects = $('#momentumProjects');
    if (momentumProjects) {
      momentumProjects.innerHTML = projects.length
        ? projects.slice(0, 3).map(project => { const progress = projectProgress(project); return `<div class="momentum-project"><span title="${$name(project.title)}">${$name(project.title)}</span><b>${progress}%</b><i><em style="width:${progress}%"></em></i></div>`; }).join('')
        : '<p class="momentum-empty">No projects yet. Create one to see your progress here.</p>';
      momentumProjects.setAttribute('aria-label', projects.length ? `Progress across ${projects.length} projects` : 'No project progress recorded');
    }
    const completedTasks = (state.tasks || []).filter(task => task.done).length;
    const taskCount = $('#momentumTasks');
    if (taskCount) taskCount.textContent = `${completedTasks} of ${(state.tasks || []).length}`;
    const totalTasks = $('.tiny-count');
    if (totalTasks) totalTasks.textContent = String((state.tasks || []).filter(task => !task.done).length).padStart(2, '0');
    const project = projects[0];
    const projectCard = $('.project-card');
    if (projectCard && project) {
      const progress = projectProgress(project);
      $('.project-title .project-glyph', projectCard).textContent = (project.title[0] || 'P').toUpperCase();
      $('.project-title>div b', projectCard).textContent = project.title;
      $('.project-title>div small', projectCard).textContent = project.description || 'Project';
      $('.project-status', projectCard).textContent = project.status.toUpperCase();
      $('.project-progress b', projectCard).textContent = `${progress}%`;
      $('.project-progress .progress-track i', projectCard).style.width = `${progress}%`;
      $('.project-meta>span:last-child', projectCard).textContent = `Due ${project.due || 'not set'}`;
    } else if (projectCard) {
      $('.project-title .project-glyph', projectCard).textContent = '—';
      $('.project-title>div b', projectCard).textContent = 'No project yet';
      $('.project-title>div small', projectCard).textContent = 'Create a project to track progress';
      $('.project-status', projectCard).textContent = 'READY';
      $('.project-progress b', projectCard).textContent = '0%';
      $('.project-progress .progress-track i', projectCard).style.width = '0%';
      $('.project-meta .avatar', projectCard).textContent = '—';
      $('.project-meta b', projectCard).textContent = 'No owner';
      $('.project-meta>span:last-child', projectCard).textContent = 'Due date not set';
    }
    const stamp = $('.dashboard-date');
    if (stamp) stamp.textContent = new Date().toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }).toUpperCase();
    const footerStatus = $('.home-footer span:last-child');
    if (footerStatus) footerStatus.innerHTML = 'PRIVATE WORKSPACE <i></i>';
  }

  function taskTagClass(tag) {
    if (tag === 'FUNDING') return 'tag-purple';
    if (tag === 'DECISION') return 'tag-amber';
    return 'tag-blue';
  }
  function renderTasks() {
    const list = $('#taskList');
    list.innerHTML = state.tasks.length ? state.tasks.slice(0, 5).map(task => `<label class="task-row" data-task-id="${$name(task.id)}"><input type="checkbox" ${task.done ? 'checked' : ''} aria-label="Mark ${$name(task.title)} complete"><span class="checkmark"></span><span class="task-copy"><b>${$name(task.title)}</b><small><i class="tag ${taskTagClass(task.tag)}">${$name(task.tag || 'TASK')}</i> ${$name(task.project || 'No project')}</small></span><span class="task-date ${taskIsDueToday(task.due) ? 'today' : ''}">${$name(taskDateLabel(task.due))}</span></label>`).join('') : '<p class="quiet-empty">No priorities yet. Add a task when your team is ready for its next step.</p>';
    $$('input[type="checkbox"]', list).forEach(input => input.addEventListener('change', () => {
      const row = input.closest('[data-task-id]');
      const task = state.tasks.find(item => item.id === row.dataset.taskId);
      if (!task) return;
      task.done = input.checked;
      addActivity(`${task.done ? 'completed' : 'reopened'} “${task.title}”`, 'My work');
      showToast(task.done ? 'Task marked complete.' : 'Task moved back to your priorities.');
      renderTasks();
    }));
    $$('.task-row', list).forEach(row => row.addEventListener('dblclick', () => editTask(row.dataset.taskId)));
  }
  function editTask(id) {
    const task = state.tasks.find(item => item.id === id);
    if (!task) return;
    setModal('Edit task', 'Pick a date straight from the calendar.', `<form class="workspace-form" id="taskForm"><label>Task name<input name="title" required value="${$name(task.title)}"></label><label>Project or context<input name="project" list="workspaceProjectOptions" value="${$name(task.project || '')}" placeholder="Choose a project to link progress"><datalist id="workspaceProjectOptions">${state.projects.map(item => `<option value="${$name(item.title)}"></option>`).join('')}</datalist><small>Link this task to a project to include it in live progress.</small></label><div class="form-row"><label>Due date<input name="due" type="date" value="${$name(taskDateInputValue(task.due))}"></label><label>Category<select name="tag"><option ${task.tag === 'TASK' ? 'selected' : ''}>TASK</option><option ${task.tag === 'DECISION' ? 'selected' : ''}>DECISION</option><option ${task.tag === 'RESEARCH' ? 'selected' : ''}>RESEARCH</option><option ${task.tag === 'FUNDING' ? 'selected' : ''}>FUNDING</option></select></label></div><label class="check-label"><input type="checkbox" name="done" ${task.done ? 'checked' : ''}> Completed</label><div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">Save task</button></div></form>`);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#taskForm').addEventListener('submit', event => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      task.title = data.get('title').trim(); task.project = data.get('project').trim(); task.due = data.get('due').trim(); task.tag = data.get('tag'); task.done = data.get('done') === 'on';
      saveState(); addActivity(`updated task “${task.title}”`, 'My work'); closeModal(); renderTasks(); showToast('Task saved.');
    });
  }
  function newTask(title = '') {
    setModal('New task', 'Give the next step a clear owner and due date.', `<form class="workspace-form" id="taskForm"><label>Task name<input name="title" required value="${$name(title)}" placeholder="What needs to get done?"></label><label>Project or context<input name="project" list="workspaceProjectOptions" value="${$name(currentView === 'Projects' ? '' : currentView)}" placeholder="Choose a project to link progress"><datalist id="workspaceProjectOptions">${state.projects.map(item => `<option value="${$name(item.title)}"></option>`).join('')}</datalist><small>Link this task to a project to include it in live progress.</small></label><div class="form-row"><label>Due date<input name="due" type="date" aria-label="Choose due date from calendar"></label><label>Category<select name="tag"><option>TASK</option><option>DECISION</option><option>RESEARCH</option><option>FUNDING</option></select></label></div><div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">Create task</button></div></form>`);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#taskForm').addEventListener('submit', event => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      const task = { id: uid(), title: data.get('title').trim(), project: data.get('project').trim(), due: data.get('due').trim() || 'No date', tag: data.get('tag'), done: false };
      state.tasks.unshift(task); saveState(); addActivity(`created task “${task.title}”`, 'My work'); closeModal(); renderTasks(); showToast('Task created.');
    });
  }

  function meetingForm(meeting = null) {
    editingMeetingId = meeting?.id || null;
    const date = meeting?.date || '';
    setModal(meeting ? 'Edit meeting' : 'Schedule a meeting', 'Add a meeting link from Google Meet, Zoom, or your calendar provider.', `<form class="workspace-form" id="meetingForm"><label>Meeting name<input name="title" required value="${$name(meeting?.title || '')}" placeholder="e.g. Weekly founder sync"></label><div class="form-row"><label>Date and time<input type="datetime-local" name="date" value="${$name(date)}" required></label><label>Meeting link<input name="link" value="${$name(meeting?.link || '')}" placeholder="meet.google.com/... or zoom.us/..."></label></div><label>Attendees<input name="guests" value="${$name(meeting?.guests || '')}" placeholder="Names or emails, separated by commas"></label><label>Agenda <small>One item per line</small><textarea name="agenda" rows="4" placeholder="Add topics for the meeting">${$name((meeting?.agenda || []).join('\n'))}</textarea></label><label>Notes<textarea name="notes" rows="3" placeholder="Notes can be added during or after the meeting">${$name(meeting?.notes || '')}</textarea></label><div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">${meeting ? 'Save meeting' : 'Create meeting'}</button></div></form>`);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#meetingForm').addEventListener('submit', event => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      const link = validLink(data.get('link') || '');
      if (link === null) { showToast('Add a valid web link starting with https://'); $('[name="link"]', event.currentTarget).focus(); return; }
      const record = { id: editingMeetingId || uid(), title: data.get('title').trim(), date: data.get('date'), guests: data.get('guests').trim(), agenda: data.get('agenda').split('\n').map(item => item.trim()).filter(Boolean), agendaDone: meeting?.agendaDone || [], notes: data.get('notes').trim(), link, archived: meeting?.archived || false };
      if (editingMeetingId) state.meetings = state.meetings.map(item => item.id === editingMeetingId ? record : item);
      else state.meetings.unshift(record);
      const isEdit = Boolean(editingMeetingId);
      saveState(); addActivity(`${isEdit ? 'updated' : 'scheduled'} “${record.title}”`, 'Meetings'); closeModal(); navigate('Meetings'); showToast(isEdit ? 'Meeting updated.' : 'Meeting added to your calendar.');
    });
  }
  function renderMeetings() {
    renderDashboardMeeting();
    const now = Date.now();
    const belongsToTab = item => {
      const time = new Date(item.date).getTime();
      if (meetingTab === 'archived') return Boolean(item.archived);
      if (item.archived) return false;
      return meetingTab === 'past' ? Number.isFinite(time) && time < now : !Number.isFinite(time) || time >= now;
    };
    const meetings = state.meetings.filter(belongsToTab).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const counts = {
      upcoming: state.meetings.filter(item => !item.archived && (!Number.isFinite(new Date(item.date).getTime()) || new Date(item.date).getTime() >= now)).length,
      past: state.meetings.filter(item => !item.archived && Number.isFinite(new Date(item.date).getTime()) && new Date(item.date).getTime() < now).length,
      archived: state.meetings.filter(item => item.archived).length
    };
    const content = $('#secondaryContent');
    const tabs = [['upcoming', 'Upcoming'], ['past', 'Past'], ['archived', 'Archived']];
    const rows = meetings.map(meeting => `<article class="meeting-list-row"><div class="meeting-date-block"><b>${$name(meeting.date ? new Date(meeting.date).toLocaleDateString([], { day: '2-digit' }) : '—')}</b><small>${$name(meeting.date ? new Date(meeting.date).toLocaleDateString([], { month: 'short' }).toUpperCase() : 'TBD')}</small></div><div class="meeting-list-info"><b>${$name(meeting.title)}</b><small>${$name(safeDateLabel(meeting.date))} <span>·</span> ${$name(meeting.guests || 'No attendees added')}</small></div><div class="meeting-row-actions">${meeting.archived ? `<button class="secondary-button restore-meeting" data-id="${$name(meeting.id)}">Restore</button>` : `<button class="secondary-button meeting-open" data-id="${$name(meeting.id)}">Open notes</button>${meeting.link ? `<button class="join-button" data-join="${$name(meeting.id)}">Join ↗</button>` : '<span class="no-link">No call link</span>'}`}</div></article>`).join('');
    const emptyCopy = {
      upcoming: ['Nothing scheduled yet', 'Create a weekly sync, add an agenda, then attach the call link so the whole team can find it. Start from a weekly founder sync.'],
      past: ['No past meetings', 'Completed meetings and their notes will collect here.'],
      archived: ['No archived meetings', 'Archived agendas stay here until you restore them.']
    }[meetingTab];
    content.innerHTML = `<div class="meetings-toolbar"><div class="meeting-tabs" role="tablist" aria-label="Meeting views">${tabs.map(([key, label]) => `<button type="button" role="tab" aria-selected="${meetingTab === key}" class="meeting-tab ${meetingTab === key ? 'active' : ''}" data-meeting-tab="${key}">${label}<span>${counts[key]}</span></button>`).join('')}</div><p class="meetings-caption">Agendas, decisions, notes, and call links stay together.</p></div><div class="meeting-list">${rows || `<div class="empty-state"><h3>${emptyCopy[0]}</h3><p>${emptyCopy[1]}</p>${meetingTab === 'upcoming' ? '<button class="primary-cta" id="emptyNewMeeting">Schedule a meeting</button>' : ''}</div>`}</div>`;
    $$('[data-meeting-tab]', content).forEach(button => button.addEventListener('click', () => { meetingTab = button.dataset.meetingTab; renderMeetings(); }));
    $('#emptyNewMeeting')?.addEventListener('click', () => meetingForm());
    $$('.meeting-open', content).forEach(button => button.addEventListener('click', () => openMeeting(button.dataset.id)));
    $$('[data-join]', content).forEach(button => button.addEventListener('click', () => joinMeeting(button.dataset.join)));
    $$('.restore-meeting', content).forEach(button => button.addEventListener('click', () => { const meeting = state.meetings.find(item => item.id === button.dataset.id); meeting.archived = false; saveState(); addActivity(`restored “${meeting.title}”`, 'Meetings'); renderMeetings(); showToast('Meeting restored.'); }));
  }
  function openMeeting(id) {
    const meeting = state.meetings.find(item => item.id === id);
    if (!meeting) return;
    const content = $('#secondaryContent');
    const items = meeting.agenda || [];
    content.innerHTML = `<div class="meeting-detail-toolbar"><button class="back-link" id="backToMeetings">← All meetings</button><div class="meeting-detail-actions"><button class="secondary-button" id="editMeeting">Edit meeting</button><button class="secondary-button" id="archiveMeeting">Archive</button>${meeting.link ? '<button class="primary-cta" id="joinMeeting">Join meeting ↗</button>' : '<button class="primary-cta" id="addJoinLink">Add call link +</button>'}</div></div><div class="meeting-detail-header"><span class="mini-label">MEETING NOTES <i>·</i> ${$name(meeting.date ? new Date(meeting.date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase() : 'DATE TBD')}</span><h2>${$name(meeting.title)}</h2><p>${$name(safeDateLabel(meeting.date))} <span>·</span> ${$name(meeting.guests || 'No attendees added')}</p>${meeting.link ? `<a class="meeting-link-chip" href="${$name(validLink(meeting.link) || '#')}" target="_blank" rel="noopener noreferrer">↗ ${$name(meeting.link)}</a>` : ''}</div><div class="meeting-detail-grid"><section class="meeting-section"><div class="detail-section-title"><h3>Agenda</h3><button id="addAgendaItem">＋ Add item</button></div><div class="agenda-list">${items.length ? items.map((item, index) => `<label><input type="checkbox" data-agenda-check="${index}" ${meeting.agendaDone?.[index] ? 'checked' : ''}><span>${$name(item)}</span></label>`).join('') : '<p class="quiet-empty">No agenda yet. Add topics before the meeting.</p>'}</div></section><section class="meeting-section"><div class="detail-section-title"><h3>Attendees</h3><button id="editMeetingGuests">Edit</button></div><div class="attendee-list">${(meeting.guests || '').split(',').map(person => person.trim()).filter(Boolean).map(person => `<span class="attendee-chip">${$name(person.slice(0, 2).toUpperCase())}</span><span class="attendee-name">${$name(person)}</span>`).join('') || '<p class="quiet-empty">Invite people by adding names or emails.</p>'}</div></section><section class="meeting-section notes-section"><div class="detail-section-title"><h3>Notes</h3><span class="autosave-note" id="notesSaved">Saved</span></div><textarea id="meetingNotes" rows="8" placeholder="Capture decisions, context and useful details…">${$name(meeting.notes || '')}</textarea></section><section class="meeting-section"><div class="detail-section-title"><h3>Follow-ups</h3><button id="meetingAddTask">＋ Create task</button></div><p class="quiet-empty">Turn a meeting action into an assigned task for your team.</p></section></div>`;
    $('#backToMeetings').addEventListener('click', renderMeetings);
    $('#editMeeting').addEventListener('click', () => meetingForm(meeting));
    $('#archiveMeeting').addEventListener('click', () => {
      meeting.archived = true; saveState(); addActivity(`archived meeting “${meeting.title}”`, 'Meetings'); renderMeetings(); showToast('Meeting archived. You can restore it from the meeting menu.');
    });
    $('#joinMeeting')?.addEventListener('click', () => joinMeeting(id));
    $('#addJoinLink')?.addEventListener('click', () => meetingForm(meeting));
    $('#editMeetingGuests').addEventListener('click', () => meetingForm(meeting));
    $('#addAgendaItem').addEventListener('click', () => {
      const item = window.prompt('Add an agenda item:');
      if (!item || !item.trim()) return;
      meeting.agenda.push(item.trim()); saveState(); addActivity(`added an agenda item to “${meeting.title}”`, 'Meetings'); openMeeting(id);
    });
    $$('[data-agenda-check]').forEach(input => input.addEventListener('change', () => {
      meeting.agendaDone = meeting.agendaDone || []; meeting.agendaDone[Number(input.dataset.agendaCheck)] = input.checked; saveState();
      showToast(input.checked ? 'Agenda item marked done.' : 'Agenda item reopened.');
    }));
    const noteBox = $('#meetingNotes');
    let noteTimer;
    noteBox.addEventListener('input', () => { meeting.notes = noteBox.value; saveState(); $('#notesSaved').textContent = 'Saving…'; clearTimeout(noteTimer); noteTimer = setTimeout(() => { $('#notesSaved').textContent = 'Saved'; }, 350); });
    $('#meetingAddTask').addEventListener('click', () => {
      const title = window.prompt('What follow-up came out of this meeting?');
      if (title?.trim()) { state.tasks.unshift({ id: uid(), title: title.trim(), project: meeting.title, tag: 'TASK', due: 'No date', done: false }); saveState(); addActivity(`created a follow-up task from “${meeting.title}”`, 'My work'); showToast('Follow-up added to My work.'); }
    });
  }
  function joinMeeting(id) {
    const meeting = state.meetings.find(item => item.id === id);
    const link = validLink(meeting?.link || '');
    if (!link) { meetingForm(meeting); return; }
    window.open(link, '_blank', 'noopener,noreferrer');
  }

  function openPage(page) {
    currentDetailPage = page.id;
    const content = $('#secondaryContent');
    content.innerHTML = `<div class="page-detail-toolbar"><button class="back-link" id="backToPages">← All pages</button><div><button class="secondary-button" id="duplicatePage">Duplicate</button><button class="secondary-button" id="newSubPage">＋ New sub-page</button><button class="secondary-button" id="editPage">Edit page</button></div></div><article class="editable-page"><span class="mini-label">COMPANY HQ <i>·</i> LAST EDITED ${$name(page.updated || 'TODAY')}</span><h2>${$name(page.title)}</h2><div class="page-body" id="pageBody">${renderSimpleMarkdown(page.body || '')}</div><div class="page-save-state" id="pageSaveState">Saved</div></article>`;
    $('#backToPages').addEventListener('click', () => navigate('Company HQ'));
    $('#editPage').addEventListener('click', () => pageForm(page));
    $('#newSubPage').addEventListener('click', () => pageForm(null, page.id));
    $('#duplicatePage').addEventListener('click', () => {
      const copy = { ...page, id: uid(), title: `${page.title} copy`, updated: 'Just now' }; state.pages.unshift(copy); saveState(); addActivity(`duplicated “${page.title}”`, 'Company HQ'); navigate('Company HQ'); showToast('Page duplicated.');
    });
  }
  function renderSimpleMarkdown(text) {
    const lines = text.split('\n');
    const inline = value => $name(value).replace(/@([A-Za-z0-9_.-]+)/g, '<span class="page-mention">@$1</span>');
    const html = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('```')) {
        const code = [];
        while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
        html.push(`<pre class="page-code"><code>${$name(code.join('\n'))}</code></pre>`);
      } else if (line.startsWith('|') && lines[i + 1]?.startsWith('|')) {
        const parseCells = row => row.split('|').slice(1, -1).map(cell => cell.trim());
        const headers = parseCells(line);
        if (lines[i + 1].split('|').slice(1, -1).every(cell => /^:?-{3,}:?$/.test(cell.trim()))) {
          i++;
          const rows = [];
          while (i + 1 < lines.length && lines[i + 1].startsWith('|')) rows.push(parseCells(lines[++i]));
          html.push(`<div class="page-table-wrap"><table class="page-table"><thead><tr>${headers.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${headers.map((_, index) => `<td>${inline(row[index] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        } else html.push(`<p>${inline(line)}</p>`);
      } else if (line.startsWith('## ')) html.push(`<h3>${inline(line.slice(3))}</h3>`);
      else if (line.startsWith('# ')) html.push(`<h2>${inline(line.slice(2))}</h2>`);
      else if (/^- \[([ xX])\] /.test(line)) html.push(`<label class="page-todo"><input type="checkbox" disabled ${line[3].toLowerCase() === 'x' ? 'checked' : ''}><span>${inline(line.slice(6))}</span></label>`);
      else if (line.startsWith('- ')) html.push(`<p class="page-bullet">${inline(line.slice(2))}</p>`);
      else if (line.startsWith('> ')) html.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
      else if (/^---+$/.test(line)) html.push('<hr>');
      else html.push(line ? `<p>${inline(line)}</p>` : '<p class="page-space"></p>');
    }
    return html.join('');
  }
  function pageForm(page = null, parentId = '') {
    editingPageId = page?.id || null;
    const blockedParents = new Set();
    if (page) {
      const collectChildren = parent => state.pages.filter(item => item.parentId === parent).forEach(child => { blockedParents.add(child.id); collectChildren(child.id); });
      collectChildren(page.id);
    }
    const pageParents = state.pages.filter(item => item.id !== page?.id && !blockedParents.has(item.id));
    const selectedParent = page?.parentId || parentId;
    const templates = {
      blank: { title: 'New page', body: '' },
      overview: { title: 'Company overview', body: '# Company overview\n\n## What we are building\n\n## Who it is for\n\n## What makes it different\n\n## Decisions to make' },
      pitch: { title: 'Pitch outline', body: '# Pitch outline\n\n## The problem\n\n## Our solution\n\n## Why now\n\n## Market and customer\n\n## Progress so far\n\n## The ask' },
      investor: { title: 'Investor update', body: '# Investor update\n\n## Highlights\n\n## Progress against goals\n\n## What we learned\n\n## Priorities for next month\n\n## How you can help' },
      okrs: { title: 'Quarterly OKRs', body: '# Quarterly OKRs\n\n## Objective\n\n- [ ] Key result 1\n- [ ] Key result 2\n- [ ] Key result 3' },
      interview: { title: 'Customer interview notes', body: '# Customer interview\n\nDate: \nParticipant: \n\n## Context\n\n## What is difficult today?\n\n## Quotes and evidence\n\n## Follow-up questions\n\n## Next step' },
      weekly: { title: 'Weekly founder sync', body: '# Weekly founder sync\n\nDate: \nAttendees: \n\n## Wins\n\n## Decisions needed\n\n## Risks or blockers\n\n## Actions\n- [ ] Owner — next step — due date' },
      launch: { title: 'Launch checklist', body: '# Launch checklist\n\n- [ ] Confirm the target customer\n- [ ] Test the core user journey\n- [ ] Prepare launch materials\n- [ ] Set a launch date\n- [ ] Review feedback after release' }
    };
    setModal(page ? 'Edit page' : parentId ? 'Create a sub-page' : 'Create a page', 'Use a founder-ready template or start with a blank page. Add / commands as you write.', `<form class="workspace-form" id="pageForm"><label>Page title<input name="title" required value="${$name(page?.title || '')}" placeholder="e.g. Customer discovery"></label>${page ? '' : `<label>Start from a template<select name="template" id="pageTemplate"><option value="blank">Blank page</option><option value="overview">Company overview</option><option value="pitch">Pitch deck outline</option><option value="investor">Investor update</option><option value="okrs">Quarterly OKRs</option><option value="interview">Customer interview notes</option><option value="weekly">Weekly founder sync</option><option value="launch">Launch checklist</option></select></label>`}${pageParents.length ? `<label>Parent page<select name="parentId"><option value="">No parent page</option>${pageParents.map(item => `<option value="${$name(item.id)}" ${selectedParent === item.id ? 'selected' : ''}>${$name(item.title)}</option>`).join('')}</select></label>` : ''}<label>Page content<textarea name="body" id="pageBodyInput" rows="10" placeholder="Use # for headings, - [ ] for tasks, and > for a callout.">${$name(page?.body || '')}</textarea></label><label class="editor-insert">Insert a block<select id="pageBlockInsert"><option value="">Choose a block…</option><option value="heading">Heading</option><option value="todo">To-do</option><option value="callout">Callout</option><option value="table">Table</option><option value="code">Code block</option><option value="mention">Mention a teammate (@)</option></select></label><div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">${page ? 'Save page' : 'Create page'}</button></div></form>`);
    $('#pageTemplate')?.addEventListener('change', event => {
      const template = templates[event.target.value];
      if (!template) return;
      const title = $('#pageForm [name="title"]');
      const body = $('#pageBodyInput');
      if (!title.value.trim() || title.value === 'New page') title.value = template.title;
      body.value = template.body;
      body.focus();
    });
    $('#pageBlockInsert').addEventListener('change', event => {
      const insertions = { heading: '## Heading\n', todo: '- [ ] New task\n', callout: '> Important context\n', table: '| Topic | Owner | Next step |\n| --- | --- | --- |\n|  |  |  |\n', code: '```\n\n```\n', mention: '@' };
      const value = insertions[event.target.value];
      if (!value) return;
      const body = $('#pageBodyInput');
      const start = body.selectionStart, end = body.selectionEnd;
      body.value = `${body.value.slice(0, start)}${value}${body.value.slice(end)}`;
      body.focus(); body.selectionStart = body.selectionEnd = start + value.length;
      event.target.value = '';
    });
    $('#cancelForm').addEventListener('click', closeModal);
    $('#pageForm').addEventListener('submit', event => {
      event.preventDefault(); const data = new FormData(event.currentTarget); const existing = state.pages.find(item => item.id === editingPageId);
      const chosenParent = data.has('parentId') ? data.get('parentId') : (page?.parentId || parentId);
      const record = { id: editingPageId || uid(), title: data.get('title').trim(), body: data.get('body'), updated: 'Just now', ...(page?.category ? { category: page.category } : {}), ...(chosenParent ? { parentId: chosenParent } : {}) };
      if (existing) state.pages = state.pages.map(item => item.id === existing.id ? record : item); else state.pages.unshift(record);
      saveState(); addActivity(`${existing ? 'updated' : 'created'} page “${record.title}”`, 'Company HQ'); closeModal(); navigate('Company HQ'); showToast(existing ? 'Page saved.' : 'Page created.');
    });
  }

  function openItemDetail(view, title, description) {
    const project = state.projects.find(item => item.title === title);
    const page = state.pages.find(item => item.title === title);
    if (view === 'Meetings') {
      const meeting = state.meetings.find(item => item.title === title && !item.archived);
      if (meeting) { navigate('Meetings'); openMeeting(meeting.id); return; }
    }
    if (page) { navigate('Company HQ'); openPage(page); return; }
    if (project) {
      currentDetailPage = null;
      $('#secondaryContent').innerHTML = `<div class="project-detail-toolbar"><button class="back-link" id="backToProjects">← All projects</button><button class="secondary-button" id="editProject">Edit project</button></div><article class="editable-page"><span class="mini-label">PROJECT <i>·</i> ${$name(project.status.toUpperCase())}</span><h2>${$name(project.title)}</h2><p class="project-description">${$name(project.description)}</p><div class="project-detail-progress"><span>Progress</span><b>${project.progress}%</b><div class="progress-track"><i style="width:${project.progress}%"></i></div></div><p class="project-description">Target date: ${$name(project.due || 'Not set')}</p><button class="primary-cta" id="projectTask">＋ Add project task</button></article>`;
      $('#backToProjects').addEventListener('click', () => navigate('Projects'));
      $('#editProject').addEventListener('click', () => projectForm(project));
      $('#projectTask').addEventListener('click', () => newTask(project.title));
      return;
    }
    setModal(title, description || 'Workspace item', `<div class="workspace-form"><p class="detail-description">${$name(description || `This item is part of ${state.name}.`)}</p><div class="form-actions"><button type="button" class="secondary-button" id="closeDetail">Close</button><button type="button" class="primary-cta" id="makeFollowup">＋ Create follow-up task</button></div></div>`);
    $('#closeDetail').addEventListener('click', closeModal);
    $('#makeFollowup').addEventListener('click', () => { closeModal(); newTask(title); });
  }
  function projectForm(project = null) {
    setModal(project ? 'Edit project' : 'New project', 'Set an outcome and keep its progress visible.', `<form class="workspace-form" id="projectForm"><label>Project name<input name="title" required value="${$name(project?.title || '')}" placeholder="e.g. Campus pilot"></label><label>Objective or team<input name="description" value="${$name(project?.description || '')}" placeholder="What outcome does this project own?"></label><div class="form-row"><label>Status<select name="status"><option ${project?.status === 'Planning' ? 'selected' : ''}>Planning</option><option ${project?.status === 'In progress' ? 'selected' : ''}>In progress</option><option ${project?.status === 'Blocked' ? 'selected' : ''}>Blocked</option><option ${project?.status === 'Done' ? 'selected' : ''}>Done</option></select></label><label>Progress %<input name="progress" type="number" min="0" max="100" value="${project?.progress ?? 0}"><small>Automatically calculated from completed tasks linked to this project.</small></label></div><label>Target date<input name="due" value="${$name(project?.due || '')}" placeholder="e.g. Nov 02"></label><div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">${project ? 'Save project' : 'Create project'}</button></div></form>`);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#projectForm').addEventListener('submit', event => {
      event.preventDefault(); const data = new FormData(event.currentTarget); const wasExisting = Boolean(project);
      const record = { id: project?.id || uid(), title: data.get('title').trim(), description: data.get('description').trim(), status: data.get('status'), progress: Math.max(0, Math.min(100, Number(data.get('progress')) || 0)), due: data.get('due').trim() };
      if (project) state.projects = state.projects.map(item => item.id === project.id ? record : item); else state.projects.unshift(record);
      saveState(); addActivity(`${wasExisting ? 'updated' : 'created'} project “${record.title}”`, 'Projects'); closeModal(); navigate('Projects'); showToast(wasExisting ? 'Project updated.' : 'Project created.');
    });
  }

  function fundingForm(record = null) {
    const form = `<form class="workspace-form" id="fundingForm"><label>Investor or funding source<input name="name" required maxlength="120" value="${$name(record?.name || '')}" placeholder="e.g. Seed fund or angel investor"></label><div class="form-row"><label>Amount or target<input name="amount" maxlength="80" value="${$name(record?.amount || '')}" placeholder="e.g. ₹25 lakh"></label><label>Stage<select name="stage"><option ${record?.stage === 'Researching' ? 'selected' : ''}>Researching</option><option ${record?.stage === 'Preparing' ? 'selected' : ''}>Preparing</option><option ${record?.stage === 'Introduction requested' ? 'selected' : ''}>Introduction requested</option><option ${record?.stage === 'In conversation' ? 'selected' : ''}>In conversation</option><option ${record?.stage === 'Due diligence' ? 'selected' : ''}>Due diligence</option><option ${record?.stage === 'Committed' ? 'selected' : ''}>Committed</option><option ${record?.stage === 'Passed' ? 'selected' : ''}>Passed</option></select></label></div><label>Next step<input name="nextStep" maxlength="180" value="${$name(record?.nextStep || '')}" placeholder="e.g. Send the revised deck on Friday"></label><label>Relevant link<input name="link" type="url" value="${$name(record?.link || '')}" placeholder="https://…"></label><div class="form-actions">${record ? '<button type="button" class="secondary-button" id="deleteFunding">Delete record</button>' : ''}<span class="form-spacer"></span><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">${record ? 'Save record' : 'Add record'}</button></div></form>`;
    setModal(record ? 'Edit funding record' : 'Add funding record', 'Track a real funding conversation and the next action you own.', form);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#deleteFunding')?.addEventListener('click', () => {
      state.funding = (state.funding || []).filter(item => item.id !== record.id);
      saveState(); closeModal(); navigate('Funding'); showToast('Funding record deleted.');
    });
    $('#fundingForm').addEventListener('submit', event => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      const link = validLink(data.get('link') || '');
      if (link === null) { showToast('Enter a valid web link.'); $('[name="link"]', event.currentTarget).focus(); return; }
      const next = { id: record?.id || uid(), name: data.get('name').trim(), amount: data.get('amount').trim(), stage: data.get('stage'), nextStep: data.get('nextStep').trim(), link, updated: new Date().toISOString().slice(0, 10) };
      state.funding ||= [];
      if (record) state.funding = state.funding.map(item => item.id === record.id ? next : item); else state.funding.unshift(next);
      saveState(); addActivity(`${record ? 'updated' : 'added'} funding record “${next.name}”`, 'Funding'); closeModal(); navigate('Funding'); showToast(record ? 'Funding record updated.' : 'Funding record added.');
    });
  }

  const viewConfigs = {
    Inbox: { sub: 'Live, private messages with people in your startup workspace.', symbol: '▤', rows: [] },
    'My work': { sub: 'Your tasks, follow-ups and commitments.', symbol: '✓', rows: [] },
    Projects: { sub: 'Keep the team moving toward clear milestones.', symbol: '◫', rows: [] },
    Research: { sub: 'Research notes and evidence saved in your workspace.', symbol: '⌕', rows: [] },
    Network: { sub: 'Find founder-led startups and manage join requests in Founder Connect.', symbol: '◎', rows: [] },
    Meetings: { sub: 'Turn good conversations into clear next steps.', symbol: '▦', rows: [] },
    Funding: { sub: 'Track funding conversations and their next steps.', symbol: '↗', rows: [] },
    Launch: { sub: 'Use your real projects to prepare for launch.', symbol: '◉', rows: [] },
    'Company HQ': { sub: `The source of truth for ${state.name}.`, symbol: '⌂', rows: [] },
    Product: { sub: 'Projects and tasks recorded in your workspace.', symbol: '◫', rows: [] },
    'Research room': { sub: 'Research notes saved in your workspace.', symbol: '⌕', rows: [] },
    'Meeting room': { sub: 'Shared agendas, decisions and follow-through.', symbol: '▦', rows: [] },
    Leadership: { sub: window.mdiActiveTeam ? `Team workspace for ${window.mdiActiveTeam.name}.` : 'Your private MDI workspace.', symbol: '⌑', rows: [] },
    Settings: { sub: 'Manage your workspace, account and preferences.', symbol: '⚙', rows: [] },
    Team: { sub: window.mdiActiveTeam ? `The people building ${window.mdiActiveTeam.name || 'your startup'}: members, Founder Connect applicants, and invitations.` : 'Build your startup team from Founder Connect or by MDI username.', symbol: '◎', rows: [] }
  };

  function renderGenericView(view) {
    if (view === 'Inbox') { renderInboxView(); return; }
    if (view === 'Settings') { renderSettingsView(); return; }
    if (view === 'Team') { renderTeamView(); return; }
    const config = viewConfigs[view] || { sub: 'Everything your team is working on, in one clear place.', symbol: '◫', rows: [] };
    const content = $('#secondaryContent');
    let rows = config.rows.slice();
    if (view === 'Company HQ') rows = state.pages.map(page => { const parent = state.pages.find(item => item.id === page.parentId); return [page.title, `${parent ? `Sub-page of ${parent.title}` : 'Page'} · Last edited ${page.updated || 'today'} · Company HQ`, 'Open page', 'Company HQ', parent ? 1 : 0]; }).sort((a, b) => a[4] - b[4]);
    if (view === 'Meeting room') rows = state.meetings.filter(item => !item.archived).map(meeting => [meeting.title, `${safeDateLabel(meeting.date)} · ${meeting.guests || 'No attendees added'}`, 'Open agenda', 'Meetings']);
    if (view === 'Projects') rows = state.projects.map(project => [project.title, `${project.description} · ${project.progress}% complete · ${project.status}`, 'Open project', 'Projects']);
    const dueTodayOnly = view === 'My work' && new URLSearchParams(location.search).get('due') === 'today';
    if (view === 'My work') rows = state.tasks.filter(task => !dueTodayOnly || taskIsDueToday(task.due)).map(task => [task.title, `${task.done ? 'Done' : 'Open'} · ${task.project || 'No project'} · ${task.due || 'No due date'}`, 'Open task', 'My work']);
    if (view === 'Inbox') rows = [...(state.activity || []).map(item => [item.message, new Date(item.time).toLocaleString(), 'Open update', item.view]), ...rows];
    if (view === 'Research' || view === 'Research room') rows = state.pages.filter(page => page.category === 'research').map(page => [page.title, `Research note · Updated ${page.updated || 'recently'}`, 'Open note', 'Company HQ']);
    if (view === 'Product') rows = [...state.projects.map(project => [project.title, `${project.description} · ${project.progress}% · ${project.status}`, 'Open project', 'Projects']), ...state.tasks.map(task => [task.title, `${task.done ? 'Done' : 'Open'} · ${task.project || 'No project'}`, 'Open task', 'My work'])];
    if (view === 'Launch') rows = state.projects.map(project => [project.title, `${project.status} · ${project.progress}% complete · Target ${project.due || 'not set'}`, 'Open project', 'Projects']);
    if (view === 'Funding') rows = (state.funding || []).map(item => [item.name, `${item.stage}${item.amount ? ` · ${item.amount}` : ''}${item.nextStep ? ` · Next: ${item.nextStep}` : ''}`, item.id?.startsWith('mdi-funding-') ? 'Continue draft' : 'Open record', 'Funding']);
    const actionLabel = ({ Meetings: '＋ New meeting', 'Meeting room': '＋ New meeting', 'Company HQ': '＋ New page', Projects: '＋ New project', 'My work': '＋ New task', Meetings: '＋ New meeting', 'Meeting room': '＋ New meeting', Settings: 'Edit workspace', Research: '＋ New research note', 'Research room': '＋ New research note', Funding: '＋ Add funding record' })[view] || '＋ Create new';
    const action = `<button class="primary-cta secondary-view-action">${actionLabel}</button>`;
    const contentHeader = `<div class="list-toolbar"><span class="mini-label">${view === 'My work' ? `${rows.filter(item => item[1].startsWith('Open')).length} OPEN TASKS${dueTodayOnly ? ' · DUE TODAY' : ''}` : `${rows.length} ITEMS`}</span><label class="filter-search"><span>⌕</span><input id="viewFilter" placeholder="Filter this view" aria-label="Filter this view"></label></div>`;
    const emptyStates = {
      'Company HQ': ['Your team’s handbook starts here', 'Capture the decisions, roles, and principles your team needs to find again. Start from a one-page company overview.'],
      'My work': ['No open tasks', 'Add a next step with an owner and due date so it does not get lost between meetings.'],
      Projects: ['No projects in motion', 'Give the team one milestone to move toward. Start with customer validation or launch readiness.'],
      Research: ['No research notes yet', 'Keep interview findings and evidence alongside the decisions they inform. Start with customer interview notes.'],
      'Research room': ['No research notes in this space', 'Add interview notes, competitor evidence, or a pricing test and link it to a project.'],
      Launch: ['Your launch plan is clear to start', 'Projects with a target date will appear here as your launch takes shape.'],
      Product: ['No product work saved yet', 'Start with the customer problem, the smallest test, and the next release milestone.'],
      Funding: ['No funding conversations tracked', 'Keep an investor, stage, target amount, and next follow-up together.'],
      Inbox: ['You’re all caught up', 'New team messages and updates will appear here when someone writes or changes something.'],
      Network: ['Find your next teammate', 'Browse founder-led startups, send an application, or review the requests connected to your team.']
    };
    const empty = emptyStates[view] || [`${$name(view)} is ready for your team`, `Add the first item for ${$name(view)} and keep its decisions and next steps with the work.`];
    const emptyMessage = dueTodayOnly
      ? '<div class="empty-state"><h3>No tasks due today</h3><p>Nothing is scheduled for today. Add a task and set its due date to today when you have a next step.</p><button class="primary-cta" id="emptyNewTask">Add a task</button></div>'
      : view === 'Network'
      ? '<div class="feature-state network-notice"><div><b>Find a founder-led team</b><p>Browse startup listings, apply to join, and continue the conversation in your workspace.</p><a class="primary-cta" href="founder-connect.html">Browse Founder Connect ↗</a></div></div>'
      : `<div class="empty-state"><h3>${empty[0]}</h3><p>${empty[1]}</p>${view === 'Company HQ' ? '<p class="template-hint">Suggested start: Company overview · decisions · team roles</p><button class="primary-cta" id="emptyNewPage">Create company page</button>' : view === 'My work' ? '<p class="template-hint">Suggested start: “Talk to five target customers”</p><button class="primary-cta" id="emptyNewTask">Add a task</button>' : view === 'Projects' || view === 'Product' || view === 'Launch' ? `<p class="template-hint">Suggested start: ${view === 'Launch' ? 'Launch readiness · target date · checklist' : 'Customer validation · milestone · owner'}</p><button class="primary-cta" id="emptyNewProject">Create a project</button>` : view === 'Funding' ? '<p class="template-hint">Suggested start: Investor pipeline</p><button class="primary-cta" id="emptyNewFunding">Add funding record</button>' : view === 'Research' || view === 'Research room' ? '<p class="template-hint">Suggested start: Customer interview notes</p><button class="primary-cta" id="emptyNewResearch">Create research note</button>' : ''}</div>`;
    const list = rows.length ? rows.map((row, index) => `<article class="secondary-item ${view === 'Company HQ' && row[4] ? 'nested-page-row' : ''}" data-row-index="${index}"><span class="secondary-symbol">${workspaceIcon(config.symbol)}</span><div><b>${$name(row[0])}</b><small>${$name(row[1])}</small></div><button class="item-action" data-target="${$name(row[3])}" data-title="${$name(row[0])}" data-description="${$name(row[1])}">${$name(row[2])} ↗</button></article>`).join('') : emptyMessage;
    content.innerHTML = `${view === 'Meetings' || view === 'Meeting room' ? `<div class="meetings-toolbar"><div><span class="mini-label">MEETING CALENDAR</span><p>Agendas, notes and call links for your team.</p></div>${action}</div>` : contentHeader}<div class="secondary-list">${list}</div>`;
    $$('.secondary-view-action', content).forEach(button => button.addEventListener('click', () => {
      if (view === 'Meetings' || view === 'Meeting room') meetingForm();
      else if (view === 'Company HQ') pageForm();
      else if (view === 'Projects') projectForm();
      else if (view === 'My work') newTask();
      else if (view === 'Settings') workspaceSettings();
      else if (view === 'Research') pageForm({ title: 'Research note', body: '', category: 'research' });
      else if (view === 'Research room') pageForm({ title: 'Research note', body: '', category: 'research' });
      else if (view === 'Funding') fundingForm();
      else openCreate();
    }));
    $('#emptyNewFunding')?.addEventListener('click', () => fundingForm());
    $('#emptyNewTask')?.addEventListener('click', () => newTask());
    $('#emptyNewProject')?.addEventListener('click', () => projectForm());
    $('#emptyNewPage')?.addEventListener('click', () => pageForm());
    $('#emptyNewResearch')?.addEventListener('click', () => pageForm({ title: 'Research note', body: '', category: 'research' }));
    $('#emptyNewMeeting')?.addEventListener('click', () => meetingForm());
    $$('.item-action', content).forEach(button => button.addEventListener('click', () => {
      const target = button.dataset.target, title = button.dataset.title, desc = button.dataset.description;
      if (view === 'Settings' && title === 'Workspace profile') { workspaceSettings(); return; }
      if (view === 'Settings' && title === 'Member directory') { navigate('Team'); return; }
      if (view === 'Settings' && title === 'Notifications') { notificationsView(); return; }
      if (target === 'Funding') { const record = (state.funding || []).find(item => item.name === title); if (record?.id?.startsWith('mdi-funding-')) { window.location.href = record.link || `funding.html#${record.id.replace('mdi-funding-', '')}`; return; } if (record) { fundingForm(record); return; } }
      if (target === 'Founder Connect') { window.location.href = 'founder-connect.html'; return; }
      if (target === 'Meetings') { const meeting = state.meetings.find(item => item.title === title && !item.archived); if (meeting) { openMeeting(meeting.id); return; } }
      if (target === 'Company HQ') { const page = state.pages.find(item => item.title === title); if (page) { openPage(page); return; } }
      if (target === 'My work') { const task = state.tasks.find(item => item.title === title); if (task) { editTask(task.id); return; } }
      openItemDetail(target, title, desc);
    }));
    $('#viewFilter')?.addEventListener('input', event => {
      const q = event.target.value.trim().toLowerCase();
      $$('.secondary-item', content).forEach(row => row.hidden = !row.textContent.toLowerCase().includes(q));
    });
  }

  async function renderInboxView() {
    const content = $('#secondaryContent');
    const generation = ++inboxGeneration;
    inboxCleanup();
    inboxCleanup = () => {};
    if (window.MDI_LOCAL_DEMO) {
      const key = 'mdi-local-demo-messages-v1';
      const messages = JSON.parse(localStorage.getItem(key) || '[]');
      content.innerHTML = `<section class="demo-inbox"><div><span class="mini-label">LOCAL DEMO INBOX</span><h2>Northstar team</h2><p>Messages are saved only in this browser.</p><div class="demo-thread">${(messages.length ? messages : [{ name: 'Maya Kapoor', body: 'I added the customer interview notes. Shall we review them today?' }]).map(item => `<p><b>${$name(item.name)}</b><br>${$name(item.body)}</p>`).join('')}</div><form id="demoMessageForm"><label for="demoMessage">Write a message</label><div><input id="demoMessage" name="body" required maxlength="1000" placeholder="Share an update with your team…"><button class="primary-cta" type="submit">Send</button></div></form></div></section>`;
      $('#demoMessageForm').addEventListener('submit', event => {
        event.preventDefault();
        const body = new FormData(event.currentTarget).get('body').trim();
        if (!body) return;
        messages.push({ name: window.mdiCurrentUserName || 'Demo Founder', body, createdAt: Date.now() });
        localStorage.setItem(key, JSON.stringify(messages));
        renderInboxView();
      });
      return;
    }
    content.innerHTML = '<div class="messenger-loading-page" role="status" aria-live="polite"><span></span>Preparing your MDI inbox…</div>';
    try {
      const { renderMdiMessages } = await import('./workspace-messages.js');
      if (generation !== inboxGeneration || currentView !== 'Inbox') return;
      const cleanup = await renderMdiMessages(content, showToast);
      if (generation === inboxGeneration && currentView === 'Inbox') inboxCleanup = cleanup;
      else cleanup();
    } catch (error) {
      if (generation !== inboxGeneration || currentView !== 'Inbox') return;
      content.innerHTML = `<div class="empty-state"><span>!</span><h3>Messaging did not load</h3><p>${$name(error.message || 'Reload the workspace and try again.')}</p><button type="button" class="primary-cta" id="retryInbox">Try again</button></div>`;
      $('#retryInbox')?.addEventListener('click', renderInboxView);
    }
  }
  function renderSettingsView() {
    const content = $('#secondaryContent');
    const peopleDetail = window.mdiActiveTeam
      ? 'View this startup’s verified members, pending invitations, and team access.'
      : 'Manage access to your private workspace and create a team when you are ready.';
    const rows = [
      { key: 'profile', icon: '◈', title: 'Workspace profile', detail: 'Update your workspace and founder display names.', action: 'Edit profile' },
      { key: 'members', icon: '◎', title: 'People & access', detail: peopleDetail, action: window.mdiActiveTeam?.role === 'owner' ? 'Manage team' : 'View team' },
      { key: 'notifications', icon: '◌', title: 'Notifications', detail: 'Choose which workspace updates you want to see.', action: 'Preferences' }
    ];
    content.innerHTML = `<div class="settings-toolbar"><div><span class="mini-label">WORKSPACE PREFERENCES</span><p>Changes to your profile and preferences save with your workspace.</p></div><label class="filter-search settings-filter"><span aria-hidden="true">⌕</span><input id="viewFilter" type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off"></label></div><div class="settings-list">${rows.map(row => `<article class="settings-row" data-setting-row><span class="settings-symbol" aria-hidden="true">${row.icon}</span><div class="settings-copy"><b>${row.title}</b><small>${row.detail}</small></div><button type="button" class="item-action" data-setting="${row.key}">${row.action}<span aria-hidden="true">↗</span></button></article>`).join('')}</div>`;
    $$('.item-action[data-setting]', content).forEach(button => button.addEventListener('click', () => {
      if (button.dataset.setting === 'profile') workspaceSettings();
      if (button.dataset.setting === 'members') { closeModal(); navigate('Team'); }
      if (button.dataset.setting === 'notifications') notificationsView();
    }));
    $('#viewFilter').addEventListener('input', event => {
      const query = event.target.value.trim().toLowerCase();
      let visible = 0;
      $$('[data-setting-row]', content).forEach(row => {
        row.hidden = !row.textContent.toLowerCase().includes(query);
        if (!row.hidden) visible++;
      });
      let empty = $('.settings-empty', content);
      if (visible === 0 && !empty) {
        empty = document.createElement('p'); empty.className = 'settings-empty'; empty.textContent = 'No settings match that search.'; content.append(empty);
      } else if (visible > 0) empty?.remove();
    });
  }
  function navigate(view) {
    if (currentView === 'Inbox') {
      inboxGeneration++;
      inboxCleanup();
      inboxCleanup = () => {};
    }
    currentView = view;
    $('#crumbCurrent').textContent = view;
    $$('.nav-item, .space-item').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    home.hidden = view !== 'Home'; secondary.hidden = view === 'Home';
    if (view !== 'Home') {
      const config = viewConfigs[view] || { sub: 'Your team’s shared workspace.' };
      const title = ({ 'Research room': 'Research space', 'Meeting room': 'Meeting notes' })[view] || view;
      $('#secondaryTitle').innerHTML = `${$name(title)}<span class="lime-period">.</span>`;
      $('#secondarySub').textContent = config.sub;
      if (view === 'Meetings' || view === 'Meeting room') { meetingTab = 'upcoming'; renderMeetings(); }
      else renderGenericView(view);
      const mainAction = $('#secondaryAction');
      mainAction.hidden = view === 'Inbox' || view === 'Team';
      mainAction.innerHTML = ({ 'Company HQ': '＋ New page', Projects: '＋ New project', 'My work': '＋ New task', Meetings: '＋ New meeting', 'Meeting room': '＋ New meeting', Settings: 'Edit workspace', Research: '＋ New research note', 'Research room': '＋ New research note', Funding: '＋ Add funding record' })[view] || 'Create new ＋';
    }
    $('#sidebar').classList.remove('open');
  }

  function renderSpaces() {
    const list = $('.space-list');
    list.innerHTML = state.spaces.map((space, index) => {
      const colors = ['lime', 'blue', 'amber', 'purple'];
      const label = ({ 'Research room': 'Research space', 'Meeting room': 'Meeting notes' })[space] || space;
      return `<button class="space-item ${space === 'Leadership' ? 'restricted' : ''}" data-view="${$name(space)}"><i class="space-dot ${space === 'Leadership' ? '' : colors[index % colors.length]}"></i>${$name(label)}${space === 'Leadership' ? '<span>Private</span>' : ''}</button>`;
    }).join('');
    $$('.space-item', list).forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
  }
  function workspaceSettings() {
    const teamWorkspace = Boolean(window.mdiActiveTeam);
    setModal(teamWorkspace ? 'Your team profile' : 'Workspace settings', teamWorkspace ? 'The startup workspace name is shared with your team. Update your own display name here.' : 'Update the workspace name and your display name.', `<form class="workspace-form" id="settingsForm">${teamWorkspace ? `<p class="detail-description"><b>${$name(window.mdiActiveTeam.name || state.name)}</b> · Shared startup workspace</p>` : `<label>Workspace name<input name="workspace" required value="${$name(state.name)}"></label>`}<label>Your display name<input name="user" required value="${$name(window.mdiCurrentUserName || state.user)}"></label><div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">Save settings</button></div></form>`);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#settingsForm').addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const workspaceName = teamWorkspace ? state.name : data.get('workspace').trim();
      const displayName = data.get('user').trim();
      try {
        const { auth, getFounderProfile, saveFounderProfile } = await import('./firebase-client.js?v=20261025-5');
        if (!auth?.currentUser) throw new Error('Sign in again to update your founder profile.');
        const profile = await getFounderProfile(auth.currentUser);
        await saveFounderProfile(auth.currentUser, { username: profile.username, displayName, startupName: teamWorkspace ? profile.startupName : workspaceName, founderStage: profile.founderStage });
        if (teamWorkspace) {
          window.mdiCurrentUserName = displayName;
          setWorkspaceLabels(); closeModal(); showToast('Your display name was saved.');
          return;
        }
        state.name = workspaceName;
        state.user = displayName;
        saveState(); setWorkspaceLabels(); closeModal(); showToast('Workspace profile saved.');
      } catch (error) { showToast(error.message || 'Profile could not be saved.'); }
    });
  }
  function workspaceSwitcher() {
    const teams = Array.isArray(window.mdiWorkspaceTeams) ? window.mdiWorkspaceTeams : [];
    if (!teams.length) { workspaceSettings(); return; }
    const activeTeam = window.mdiActiveTeam;
    const entries = teams.map(team => {
      const current = team.id === activeTeam?.id;
      return `<button type="button" class="settings-row" data-workspace-team="${$name(team.id)}" ${current ? 'aria-current="true" disabled' : ''} style="width:100%;text-align:left"><span class="settings-symbol">${current ? '✓' : '↗'}</span><span class="settings-copy"><b>${$name(team.name || 'Startup workspace')}${current ? ' · Current' : ''}</b><small>${team.role === 'owner' ? 'Team owner' : 'Team member'} · Shared startup workspace</small></span></button>`;
    }).join('');
    setModal('Your startup workspaces', teams.length > 1 ? 'Choose a team workspace. Each startup keeps its work in a separate shared space.' : 'You are viewing the shared workspace for this startup.', `<div class="settings-list">${entries}</div><div class="form-actions"><button type="button" class="secondary-button" id="closeForm">Close</button></div>`);
    $('#closeForm')?.addEventListener('click', closeModal);
    $$('[data-workspace-team]', modalForm).forEach(button => button.addEventListener('click', () => {
      const teamId = button.dataset.workspaceTeam;
      if (teamId && teamId !== activeTeam?.id) location.assign(`workspace.html?team=${encodeURIComponent(teamId)}`);
    }));
  }
  // ---- Team: members, Founder Connect applicants, and invitations by username ----
  let teamGeneration = 0;
  const TEAM_SEATS = { builder: 5, 'builder-pro': 7, startup: 8, 'startup-pro': 10 };
  const initialsOf = name => $name(String(name || 'MDI').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase() || 'M');
  const shortDate = value => { const time = Number(value); return time ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(time)) : 'Recently'; };
  const safeHttps = value => { try { const url = new URL(String(value || '')); return url.protocol === 'https:' ? url.href : ''; } catch { return ''; } };

  function setTeamBadge(count) {
    const badge = $('#teamNavCount');
    if (!badge) return;
    badge.hidden = !count;
    badge.textContent = count ? String(count) : '';
  }

  function applicantCard(request, canReview) {
    const app = request.application || {};
    const skills = request.applicationSkills || request.fromSkills || [];
    const links = [['Portfolio', app.portfolioUrl], ['LinkedIn', app.linkedinUrl], ['GitHub', app.githubUrl]]
      .map(([label, url]) => [label, safeHttps(url)]).filter(([, url]) => url)
      .map(([label, url]) => `<a href="${$name(url)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`).join('');
    const facts = [
      app.role || request.applicationRole ? `<span><small>ROLE</small>${$name(app.role || request.applicationRole)}</span>` : '',
      request.experienceYears !== undefined && request.experienceYears !== '' ? `<span><small>EXPERIENCE</small>${$name(request.experienceYears)} yrs</span>` : '',
      app.hoursPerWeek ? `<span><small>TIME</small>${$name(app.hoursPerWeek)} hrs/week</span>` : '',
      app.startDate ? `<span><small>CAN START</small>${$name(app.startDate)}</span>` : ''
    ].join('');
    const status = request.status === 'accepted' ? '<span class="team-pill is-good">Added to team</span>'
      : request.status === 'declined' ? '<span class="team-pill">Declined</span>'
      : request.requestType === 'team_interest' ? '<span class="team-pill is-wait">Activate a team plan to add</span>'
      : '<span class="team-pill is-wait">Waiting for you</span>';
    const actions = canReview ? `<div class="team-actions"><button type="button" class="primary-cta" data-team-applicant="accepted" data-request-id="${$name(request.id)}">Add to team ✓</button><button type="button" class="secondary-button" data-team-applicant="declined" data-request-id="${$name(request.id)}">Decline</button></div>` : '';
    return `<article class="team-person team-applicant ${canReview ? 'is-pending' : ''}"><span class="avatar team-avatar">${initialsOf(request.fromName)}</span><div class="team-person-body"><div class="team-person-head"><b>${$name(request.fromName || 'MDI applicant')}</b><small>@${$name(request.fromUsername || 'member')} · Applied ${$name(shortDate(request.createdAt))}</small>${status}</div>${facts ? `<div class="team-facts">${facts}</div>` : ''}${skills.length ? `<div class="team-skills">${skills.slice(0, 8).map(skill => `<i>${$name(skill)}</i>`).join('')}</div>` : ''}${request.message ? `<p class="team-message">“${$name(String(request.message).slice(0, 280))}”</p>` : ''}${links ? `<div class="team-links">${links}</div>` : ''}${actions}</div></article>`;
  }

  async function renderTeamView() {
    const content = $('#secondaryContent');
    const generation = ++teamGeneration;
    const team = window.mdiActiveTeam || null;
    const isOwner = team?.role === 'owner';
    content.innerHTML = '<div class="team-loading" role="status" aria-live="polite"><span></span>Loading your verified team…</div>';
    if (window.MDI_LOCAL_DEMO) {
      content.innerHTML = '<div class="feature-state"><span class="feature-state-icon">◎</span><div><b>Sign in to manage a real team</b><p>Team members, Founder Connect applicants, and invitations come from your MDI account, so they are not shown in this local preview.</p></div></div>';
      return;
    }
    let service;
    try { service = await import('./firebase-client.js?v=20261029-1'); }
    catch (error) {
      content.innerHTML = `<div class="empty-state"><h3>Team data could not load</h3><p>${$name(error.message || 'Check your connection and try again.')}</p><button class="primary-cta" id="retryTeam">Try again</button></div>`;
      $('#retryTeam')?.addEventListener('click', () => renderTeamView());
      return;
    }
    const [snapshotResult, requestsResult, invitationsResult, verificationResult] = await Promise.allSettled([
      team ? service.getTeamDashboardSnapshot(team.id) : Promise.resolve({ members: [] }),
      service.getConnectionRequests(),
      service.getTeamInvitations(),
      isOwner && service.getMyFounderVerification ? service.getMyFounderVerification() : Promise.resolve(null)
    ]);
    const founderVerified = verificationResult.status === 'fulfilled' && verificationResult.value?.status === 'approved';
    const verificationState = verificationResult.status === 'fulfilled' ? verificationResult.value?.status || 'none' : 'unknown';
    if (generation !== teamGeneration || currentView !== 'Team') return;

    const members = snapshotResult.status === 'fulfilled' ? (snapshotResult.value.members || []) : [];
    const requests = requestsResult.status === 'fulfilled' ? requestsResult.value : [];
    const invitations = invitationsResult.status === 'fulfilled' ? invitationsResult.value : [];
    const applicants = requests
      .filter(item => item.direction === 'incoming' && ['team_join', 'team_interest'].includes(item.requestType) && (!team || !item.teamId || item.teamId === team.id))
      .sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0) || Number(b.createdAt || 0) - Number(a.createdAt || 0));
    const pendingApplicants = applicants.filter(item => item.status === 'pending' && item.requestType === 'team_join' && isOwner);
    const invitesForMe = invitations.filter(item => item.direction === 'incoming' && item.status === 'pending');
    const invitesSent = team ? invitations.filter(item => item.direction === 'outgoing' && item.teamId === team.id && item.status === 'pending') : [];
    const seatLimit = TEAM_SEATS[team?.planCode] || 0;
    const seatsUsed = members.length + invitesSent.length;
    setTeamBadge(pendingApplicants.length + invitesForMe.length);

    const sections = [];

    if (invitesForMe.length) {
      sections.push(`<section class="team-section team-section-highlight" aria-labelledby="teamInvitesForMe"><div class="team-section-head"><div><span class="mini-label">FOR YOU</span><h2 id="teamInvitesForMe">Invitations to join a startup</h2></div></div>${invitesForMe.map(item => `<article class="team-person"><span class="avatar team-avatar">${initialsOf(item.startupName)}</span><div class="team-person-body"><div class="team-person-head"><b>${$name(item.startupName || 'A startup')}</b><small>Invited by ${$name(item.senderName || item.senderUsername || 'the founder')} · ${$name(shortDate(item.createdAt))}</small></div><div class="team-actions"><button type="button" class="primary-cta" data-team-invite="accepted" data-invite-id="${$name(item.id)}" data-team-id="${$name(item.teamId || '')}">Join team ✓</button><button type="button" class="secondary-button" data-team-invite="declined" data-invite-id="${$name(item.id)}">Decline</button></div></div></article>`).join('')}</section>`);
    }

    if (!team) {
      sections.push(`<section class="team-section"><div class="feature-state"><span class="feature-state-icon">◎</span><div><b>Start a startup team</b><p>This is your private workspace. Activate a team plan to create a shared startup workspace, then add people who apply through Founder Connect or invite them by MDI username.</p><div class="team-actions"><a class="primary-cta" href="index.html#pricing">View team plans ↗</a><a class="secondary-button" href="founder-connect.html">Open Founder Connect ↗</a></div></div></div></section>`);
      if (applicants.length) sections.push(`<section class="team-section" aria-labelledby="teamEarlyApplicants"><div class="team-section-head"><div><span class="mini-label">FOUNDER CONNECT</span><h2 id="teamEarlyApplicants">People who applied</h2><p>Activate a team plan to add them to your startup.</p></div></div>${applicants.map(item => applicantCard(item, false)).join('')}</section>`);
    } else {
      const roster = members.length ? members.map(member => `<article class="team-person team-member"><span class="avatar team-avatar">${initialsOf(member.name)}</span><div class="team-person-body"><div class="team-person-head"><b>${$name(member.name)}${member.uid && member.uid === service.auth?.currentUser?.uid ? ' <em>(you)</em>' : ''}</b><small>${member.username ? `@${$name(member.username)} · ` : ''}${member.joinedAt ? `Joined ${$name(shortDate(member.joinedAt))}` : 'Verified member'}</small><span class="team-pill ${member.role === 'Founder' ? 'is-good' : ''}">${$name(member.role === 'Founder' ? 'Founder' : member.role || 'Teammate')}</span></div></div></article>`).join('')
        : '<p class="quiet-empty">No verified members are listed yet.</p>';
      sections.push(`<section class="team-section" aria-labelledby="teamMembersHeading"><div class="team-section-head"><div><span class="mini-label">MEMBERS${seatLimit ? ` · ${seatsUsed} OF ${seatLimit} SEATS` : ''}</span><h2 id="teamMembersHeading">${$name(team.name || 'Your startup')} team</h2></div>${seatLimit ? `<div class="team-seats" aria-hidden="true"><i style="width:${Math.min(100, Math.round(seatsUsed / seatLimit * 100))}%"></i></div>` : ''}</div><div class="team-grid">${roster}</div></section>`);

      if (isOwner) {
        const reviewable = applicants.filter(item => item.requestType === 'team_join');
        if (!founderVerified) {
          const verifyCopy = verificationState === 'pending'
            ? 'MDI is reviewing your founder verification. Your Founder Connect listing is hidden and applicants can be added once you are verified.'
            : 'Only MDI-verified founders appear on Founder Connect and can add applicants. Request verification from your profile. It takes a few minutes to fill in.';
          sections.push(`<section class="team-section team-verify-banner" role="note"><div><span class="mini-label">${verificationState === 'pending' ? 'VERIFICATION IN REVIEW' : 'FOUNDER VERIFICATION NEEDED'}</span><h2>${verificationState === 'pending' ? 'Almost there' : 'Get verified to grow your team'}</h2><p>${verifyCopy}</p></div><a class="primary-cta" href="profile.html#founderVerifyPanel">${verificationState === 'pending' ? 'View status ↗' : 'Get verified ↗'}</a></section>`);
        }
        sections.push(`<section class="team-section" aria-labelledby="teamApplicantsHeading"><div class="team-section-head"><div><span class="mini-label">FROM FOUNDER CONNECT${pendingApplicants.length ? ` · ${pendingApplicants.length} WAITING` : ''}</span><h2 id="teamApplicantsHeading">Applicants</h2><p>People who applied to your startup listing. Adding someone gives them access to this workspace and team chat.</p></div><a class="secondary-button" href="founder-connect.html">Founder Connect ↗</a></div>${reviewable.length ? reviewable.map(item => applicantCard(item, item.status === 'pending' && founderVerified)).join('') : '<p class="quiet-empty">No applications yet. When someone applies to your Founder Connect listing, they appear here.</p>'}</section>`);

        sections.push(`<section class="team-section" aria-labelledby="teamAddHeading"><div class="team-section-head"><div><span class="mini-label">ADD BY USERNAME</span><h2 id="teamAddHeading">Invite someone you know</h2><p>Enter their MDI username. They join after accepting the invitation in their MDI notifications or workspace.</p></div></div><form class="team-invite-form" id="teamInviteForm" novalidate><label class="team-invite-field" for="teamInviteUsername"><span>@</span><input id="teamInviteUsername" name="username" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="username" minlength="3" maxlength="21" required aria-describedby="teamInviteStatus"></label><button class="primary-cta" type="submit"${seatLimit && seatsUsed >= seatLimit ? ' disabled' : ''}>Send invitation ↗</button></form><p id="teamInviteStatus" class="founder-lookup-status" role="status" aria-live="polite">${seatLimit && seatsUsed >= seatLimit ? `All ${seatLimit} seats on this plan are in use.` : ''}</p>${invitesSent.length ? `<div class="team-sent"><span class="mini-label">INVITATIONS WAITING</span>${invitesSent.map(item => `<span class="team-sent-row"><b>@${$name(item.recipientUsername)}</b><small>${$name(item.recipientName || '')} · Sent ${$name(shortDate(item.createdAt))}</small></span>`).join('')}</div>` : ''}</section>`);
      } else {
        sections.push('<section class="team-section"><p class="quiet-empty">Only the founder can add people to this startup. Ask them to add someone from Founder Connect or by username.</p></section>');
      }
    }

    const failed = [snapshotResult, requestsResult, invitationsResult].filter(result => result.status === 'rejected');
    if (failed.length) sections.unshift(`<p class="team-warning" role="alert">Some team details could not load: ${$name(failed[0].reason?.message || 'connection problem')}. <button type="button" class="text-button" id="retryTeam">Retry</button></p>`);

    content.innerHTML = `<div class="team-view">${sections.join('')}</div>`;
    $('#retryTeam')?.addEventListener('click', () => renderTeamView());

    $$('[data-team-applicant]', content).forEach(button => button.addEventListener('click', async () => {
      const decision = button.dataset.teamApplicant;
      const card = button.closest('.team-applicant');
      $$('button', card).forEach(item => { item.disabled = true; });
      button.textContent = decision === 'accepted' ? 'Adding…' : 'Declining…';
      try {
        await service.respondToConnectionRequest(button.dataset.requestId, decision);
        showToast(decision === 'accepted' ? 'Added to your team. They can open this workspace now.' : 'Application declined.');
        if (decision === 'accepted') addActivity('added a teammate from Founder Connect', 'Team');
        renderTeamView();
      } catch (error) {
        showToast(error.message || 'That application could not be updated.');
        renderTeamView();
      }
    }));

    $$('[data-team-invite]', content).forEach(button => button.addEventListener('click', async () => {
      const decision = button.dataset.teamInvite;
      $$('button', button.closest('.team-person')).forEach(item => { item.disabled = true; });
      try {
        await service.respondToTeamInvitation(button.dataset.inviteId, decision);
        if (decision === 'accepted' && button.dataset.teamId) {
          showToast('You joined the team. Opening the startup workspace…');
          setTimeout(() => location.assign(`workspace.html?team=${encodeURIComponent(button.dataset.teamId)}`), 900);
          return;
        }
        showToast(decision === 'accepted' ? 'You joined the team.' : 'Invitation declined.');
        renderTeamView();
      } catch (error) {
        showToast(error.message || 'That invitation could not be updated.');
        renderTeamView();
      }
    }));

    // Arriving from a Founder Connect talent card: prefill the username to invite.
    const inviteParam = String(new URLSearchParams(location.search).get('invite') || '').replace(/^@+/, '').toLowerCase();
    if (/^[a-z0-9_]{3,20}$/.test(inviteParam) && $('#teamInviteForm')?.elements.username && !$('#teamInviteForm').elements.username.value) {
      $('#teamInviteForm').elements.username.value = inviteParam;
      $('#teamInviteForm').elements.username.focus();
    }
    $('#teamInviteForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('button[type="submit"]');
      const status = $('#teamInviteStatus');
      const username = String(new FormData(form).get('username') || '').trim().replace(/^@+/, '').toLowerCase();
      status.classList.remove('is-error');
      if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        status.textContent = 'Enter an MDI username: 3–20 letters, numbers, or underscores.';
        status.classList.add('is-error');
        form.elements.username.focus();
        return;
      }
      button.disabled = true;
      status.textContent = `Sending an invitation to @${username}…`;
      try {
        await service.sendTeamInvitation(username, team.planCode, team.id);
        showToast(`Invitation sent to @${username}.`);
        addActivity(`invited @${username} to the team`, 'Team');
        renderTeamView();
      } catch (error) {
        status.textContent = error.message || 'The invitation could not be sent.';
        status.classList.add('is-error');
        button.disabled = false;
      }
    });
  }

  function notificationsView() {
    const defaults = { mentions: true, assignments: true, comments: true, reminders: true, dailyDigest: false };
    const prefs = { ...defaults, ...(state.notifications || {}) };
    const labels = { mentions: 'Mentions', assignments: 'Task assignments', comments: 'Comments and replies', reminders: 'Due date reminders', dailyDigest: 'Daily digest' };
    setModal('Notification preferences', 'Choose which updates appear in your workspace inbox.', `<form class="workspace-form" id="notificationForm">${Object.entries(labels).map(([key, label]) => `<label class="preference-row"><span>${label}</span><input type="checkbox" name="${key}" ${prefs[key] ? 'checked' : ''}></label>`).join('')}<div class="form-actions"><button type="button" class="secondary-button" id="cancelForm">Cancel</button><button class="primary-cta" type="submit">Save preferences</button></div></form>`);
    $('#cancelForm').addEventListener('click', closeModal);
    $('#notificationForm').addEventListener('submit', event => { event.preventDefault(); const data = new FormData(event.currentTarget); state.notifications = {}; Object.keys(defaults).forEach(key => state.notifications[key] = data.get(key) === 'on'); saveState(); closeModal(); showToast('Notification preferences saved with your workspace.'); });
  }

  // Navigation and responsive sidebar.
  $$('.nav-item').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
  $$('.view-link').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
  $('#secondaryAction').addEventListener('click', () => {
    if (currentView === 'Company HQ') pageForm();
    else if (currentView === 'Projects') projectForm();
    else if (currentView === 'My work') newTask();
    else if (currentView === 'Settings') workspaceSettings();
    else if (currentView === 'Research' || currentView === 'Research room') pageForm({ title: 'Research note', body: '', category: 'research' });
    else if (currentView === 'Funding') fundingForm();
    else if (currentView === 'Meetings' || currentView === 'Meeting room') meetingForm();
    else openCreate();
  });
  $('#mobileMenu').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
  $('#quickCreate').addEventListener('click', openCreate);
  $('#modalClose').addEventListener('click', closeModal);
  modalBackdrop.addEventListener('click', event => { if (event.target === modalBackdrop) closeModal(); });
  $$('.create-options button').forEach(button => button.addEventListener('click', () => {
    const kind = button.dataset.create;
    if (kind === 'Meeting') meetingForm();
    else if (kind === 'Task') newTask();
    else if (kind === 'Page') pageForm();
    else projectForm();
  }));
  $('#addTask').addEventListener('click', () => newTask());
  $('#inviteBtn').addEventListener('click', () => navigate('Team'));
  if (!window.MDI_LOCAL_DEMO) {
    import('./firebase-client.js?v=20261029-1').then(async service => {
      const team = window.mdiActiveTeam || null;
      const [requests, invitations] = await Promise.all([service.getConnectionRequests().catch(() => []), service.getTeamInvitations().catch(() => [])]);
      const waitingApplicants = team?.role === 'owner' ? requests.filter(item => item.direction === 'incoming' && item.requestType === 'team_join' && item.status === 'pending' && item.teamId === team.id).length : 0;
      const waitingInvites = invitations.filter(item => item.direction === 'incoming' && item.status === 'pending').length;
      if (currentView !== 'Team') setTeamBadge(waitingApplicants + waitingInvites);
    }).catch(() => {});
  }
  $('#notifyBtn').addEventListener('click', () => navigate('Inbox'));
    $('#meetingOpen').addEventListener('click', () => {
      const meeting = state.meetings.find(item => item.id === $('#meetingOpen').dataset.meetingId && !item.archived);
      if (!meeting) { meetingForm(); return; }
      navigate('Meetings'); openMeeting(meeting.id);
    });
  $('#briefButton').addEventListener('click', () => setModal('Your workspace brief', 'Recent changes from your workspace.', `<div class="brief-detail">${(state.activity || []).length ? `<ul>${state.activity.slice(0, 5).map(item => `<li><b>${$name(item.actor || 'A teammate')}:</b> ${$name(item.message)}</li>`).join('')}</ul>` : '<p>Your updates and next steps will appear here as your team works.</p>'}<button class="primary-cta" id="briefGoToTask">Open my work ↗</button></div>`));
  $('#modalForm').addEventListener('click', event => {
    if (event.target.id === 'briefGoToTask') { closeModal(); navigate('My work'); }
    if (event.target.id === 'momentumOpenProjects') { closeModal(); navigate('Projects'); }
  });
  $('.dismiss').addEventListener('click', () => { $('.brief-banner').hidden = true; localStorage.setItem(`${STORE}-brief-dismissed`, 'true'); });
  $('.workspace-switch').addEventListener('click', workspaceSwitcher);
  $('.small-add').addEventListener('click', () => {
    const name = window.prompt('Name this team space:');
    if (!name?.trim()) return;
    if (state.spaces.some(space => space.toLowerCase() === name.trim().toLowerCase())) { showToast('A space with that name already exists.'); return; }
    state.spaces.splice(Math.max(0, state.spaces.length - 1), 0, name.trim()); saveState(); renderSpaces(); navigate(name.trim()); showToast('Space created.');
  });
  $('.profile button').addEventListener('click', workspaceSettings);
  $$('.activity-copy a').forEach(link => link.addEventListener('click', event => { event.preventDefault(); const text = link.textContent.toLowerCase(); navigate(text.includes('interview') ? 'Research' : text.includes('launch') ? 'Launch' : 'Projects'); }));
  $('.project-card').addEventListener('click', event => { if (!event.target.closest('button') && state.projects[0]) openItemDetail('Projects', state.projects[0].title, state.projects[0].description || ''); });
  $$('.dots').forEach(button => button.addEventListener('click', event => {
    event.stopPropagation();
    const card = button.closest('.card');
    if (card?.classList.contains('tasks-card')) editTask(state.tasks[0]?.id);
    else if (card?.classList.contains('momentum-card')) {
      const projects = state.projects || [];
      const average = projects.length ? Math.round(projects.reduce((sum, item) => sum + (Number(item.progress) || 0), 0) / projects.length) : 0;
      const done = (state.tasks || []).filter(item => item.done).length;
      setModal('Your momentum', 'This summary updates from the project progress and tasks saved in your founder workspace.', `<div class="brief-detail"><p><b>${average}% average project progress</b> across ${projects.length} ${projects.length === 1 ? 'project' : 'projects'}.</p><p><b>${done} of ${(state.tasks || []).length} tasks</b> marked complete.</p><button class="primary-cta" id="momentumOpenProjects">Review projects ↗</button></div>`);
    }
    else if (card?.classList.contains('project-card')) projectForm(state.projects[0]);
    else showToast('Meeting details and options are available from the meeting page.');
  }));
  // Search across the local workspace and navigate to the selected record.
  const searchBackdrop = $('#searchBackdrop');
  function closeSearch() { searchBackdrop.hidden = true; }
  function openSearch() { searchBackdrop.hidden = false; $('#searchInput').value = ''; renderSearch(''); $('#searchInput').focus(); }
  function renderSearch(query) {
    const items = [
      ...state.projects.map(item => ({ view: 'Projects', title: item.title, symbol: '◫', description: item.description })),
      ...state.pages.map(item => ({ view: 'Company HQ', title: item.title, symbol: '▤', description: 'Page' })),
      ...state.tasks.map(item => ({ view: 'My work', title: item.title, symbol: '✓', description: item.done ? 'Completed task' : 'Task' })),
      ...state.meetings.filter(item => !item.archived).map(item => ({ view: 'Meetings', title: item.title, symbol: '▦', description: 'Meeting' }))
    ].filter(item => `${item.title} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8);
    $('#searchResults').innerHTML = `<small>${query ? 'RESULTS' : 'QUICK LINKS'}</small>${items.length ? items.map(item => `<button type="button" data-view="${$name(item.view)}" data-title="${$name(item.title)}">${item.symbol}<span>${$name(item.title)} <small>${$name(item.description)}</small></span><kbd>↵</kbd></button>`).join('') : '<p class="no-results">No matching pages, tasks, projects or meetings.</p>'}`;
    $$('#searchResults button').forEach(button => button.addEventListener('click', () => {
      const view = button.dataset.view, title = button.dataset.title;
      closeSearch(); navigate(view);
      if (view === 'Meetings') { const meeting = state.meetings.find(item => item.title === title && !item.archived); if (meeting) openMeeting(meeting.id); }
      if (view === 'Company HQ') { const page = state.pages.find(item => item.title === title); if (page) openPage(page); }
      if (view === 'Projects') { const project = state.projects.find(item => item.title === title); if (project) openItemDetail('Projects', project.title, project.description); }
      if (view === 'My work') { const task = state.tasks.find(item => item.title === title); if (task) editTask(task.id); }
    }));
  }
  $$('.search-open').forEach(button => button.addEventListener('click', openSearch));
  $('#searchInput').addEventListener('input', event => renderSearch(event.target.value));
  searchBackdrop.addEventListener('click', event => { if (event.target === searchBackdrop) closeSearch(); });
  document.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openSearch(); }
    if (event.key === 'Escape') { closeModal(); closeSearch(); $('#sidebar').classList.remove('open'); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') { event.preventDefault(); pageForm(); }
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 't') { event.preventDefault(); newTask(); }
  });

  // Restore persisted UI state and connect dashboard actions.
  setWorkspaceLabels(); renderTasks(); renderSpaces(); renderDashboardMeeting(); renderLiveWorkspaceSummary(); renderFounderStageControl();
  const requestedView = new URLSearchParams(location.search).get('view');
  const validViews = new Set(['Inbox', 'Team', 'My work', 'Projects', 'Research', 'Network', 'Meetings', 'Funding', 'Launch', 'Company HQ', 'Product', 'Research room', 'Meeting room', 'Leadership', 'Settings']);
  if (validViews.has(requestedView)) navigate(requestedView);
  window.addEventListener('mdi-workspace-updated', () => {
    state = readState();
    setWorkspaceLabels(); renderTasks(); renderSpaces(); renderDashboardMeeting(); renderLiveWorkspaceSummary(); renderFounderStageControl();
    if (currentView !== 'Home') navigate(currentView);
  });
  window.addEventListener('mdi-workspace-save-error', event => showToast(event.detail?.message || 'Your changes are saved in this browser, but cloud sync failed.'));
  if (localStorage.getItem(`${STORE}-brief-dismissed`) === 'true') $('.brief-banner').hidden = true;
})();
