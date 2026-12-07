/** @typedef {import('./types/workspace.d.ts').WorkspaceState} WorkspaceState */

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStringArray = value => Array.isArray(value) && value.every(item => typeof item === 'string');

/**
 * Validate persisted workspace data before it is rendered or written to Realtime Database.
 * @param {unknown} value
 * @param {string} ownerUid
 * @returns {asserts value is WorkspaceState}
 */
export function assertWorkspaceState(value, ownerUid) {
  if (!isObject(value)) throw new TypeError('Workspace data must be an object.');
  if (typeof value.name !== 'string' || !value.name.trim()) throw new TypeError('Workspace name is required.');
  if (typeof value.user !== 'string' || !value.user.trim()) throw new TypeError('Founder name is required.');
  if (value.ownerUid !== ownerUid) throw new TypeError('Workspace owner does not match the signed-in account.');
  if (value.teamId !== undefined && (typeof value.teamId !== 'string' || value.teamId !== ownerUid)) throw new TypeError('Team workspace must match its team.');
  for (const key of ['tasks', 'meetings', 'pages', 'projects', 'activity']) {
    if (!Array.isArray(value[key])) throw new TypeError(`Workspace ${key} must be a list.`);
  }
  if (!isStringArray(value.spaces)) throw new TypeError('Workspace spaces must be a list of names.');
  if (!value.tasks.every(task => isObject(task) && typeof task.id === 'string' && typeof task.title === 'string' && typeof task.done === 'boolean')) {
    throw new TypeError('Workspace tasks contain an invalid record.');
  }
  if (!value.meetings.every(meeting => isObject(meeting) && typeof meeting.id === 'string' && typeof meeting.title === 'string' && Array.isArray(meeting.agenda))) {
    throw new TypeError('Workspace meetings contain an invalid record.');
  }
  if (!value.pages.every(page => isObject(page) && typeof page.id === 'string' && typeof page.title === 'string' && typeof page.body === 'string')) {
    throw new TypeError('Workspace pages contain an invalid record.');
  }
  if (!value.projects.every(project => isObject(project) && typeof project.id === 'string' && typeof project.title === 'string')) {
    throw new TypeError('Workspace projects contain an invalid record.');
  }
  if (value.funding !== undefined && (!Array.isArray(value.funding) || !value.funding.every(item => isObject(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.stage === 'string'))) {
    throw new TypeError('Workspace funding records contain an invalid record.');
  }
  if (value.fundingApplications !== undefined && (!isObject(value.fundingApplications) || Object.entries(value.fundingApplications).some(([key, item]) => !['crowdfunding', 'vc'].includes(key) || !isObject(item) || !Number.isInteger(item.step) || !isObject(item.values) || item.status !== 'draft' || typeof item.updatedAt !== 'number'))) {
    throw new TypeError('Workspace funding applications contain an invalid record.');
  }
}

/** @param {{uid: string, displayName?: string|null, email?: string|null}} user */
export function createWorkspaceSeed(user) {
  const founder = user.displayName?.trim() || user.email?.split('@')[0] || 'Founder';
  const state = {
    name: `${founder.split(/\s+/)[0]}'s workspace`,
    user: founder,
    ownerUid: user.uid,
    tasks: [],
    meetings: [],
    pages: [],
    projects: [],
    funding: [],
    notifications: { mentions: true, assignments: true, comments: true, reminders: true, dailyDigest: false },
    spaces: ['Company HQ', 'Product', 'Research room', 'Meeting room'],
    activity: []
  };
  assertWorkspaceState(state, user.uid);
  return state;
}

/** Fill fields omitted by older workspace records before validating or rendering them. */
export function normalizeWorkspaceState(value, ownerUid, isTeam = false) {
  const source = isObject(value) ? value : {};
  const founderName = typeof source.user === 'string' && source.user.trim() ? source.user : 'Founder';
  const seed = createWorkspaceSeed({ uid: ownerUid, displayName: founderName });
  const normalized = {
    ...seed,
    ...source,
    name: typeof source.name === 'string' && source.name.trim() ? source.name : seed.name,
    user: founderName,
    ownerUid,
    tasks: Array.isArray(source.tasks) ? source.tasks : [],
    meetings: Array.isArray(source.meetings) ? source.meetings : [],
    pages: Array.isArray(source.pages) ? source.pages : [],
    projects: Array.isArray(source.projects) ? source.projects : [],
    funding: Array.isArray(source.funding) ? source.funding : [],
    spaces: isStringArray(source.spaces) ? source.spaces : seed.spaces,
    activity: Array.isArray(source.activity) ? source.activity : [],
    notifications: isObject(source.notifications) ? source.notifications : seed.notifications
  };
  if (isTeam) normalized.teamId = ownerUid;
  else delete normalized.teamId;
  return normalized;
}
