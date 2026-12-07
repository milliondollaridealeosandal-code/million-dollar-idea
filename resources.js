const builtInResources = [
  {
    type: 'pdf',
    label: 'PDF / RESEARCH',
    title: 'India Startup Ecosystem Market Research',
    description: 'A field guide to the Indian startup landscape, market signals, and the context founders need before they make the next bet.',
    href: 'MDI_India_Startup_Ecosystem_Market_Research.pdf',
    meta: '25 KB · PDF',
    tag: 'Market research',
  },
  {
    type: 'pdf',
    label: 'PDF / PRICING',
    title: 'MDI Pricing Meeting — v2',
    description: 'The working pricing conversation behind the MDI plans, packaged as a quick reference for founder and team discussions.',
    href: 'mdi-pricing-meeting-v2.pdf',
    meta: '32 KB · PDF',
    tag: 'Planning',
  },
  {
    type: 'software',
    label: 'SOFTWARE / WORKSPACE',
    title: 'Founder workspace',
    description: 'Keep projects, tasks, meeting context, and owners together so the team can see the next move without chasing it.',
    href: 'workspace.html',
    meta: 'MDI app · Workspace',
    tag: 'Build together',
  },
  {
    type: 'software',
    label: 'SOFTWARE / FUNDING',
    title: 'Funding hub',
    description: 'Shape the story, track the signal, and explore the path from founder application to capital readiness.',
    href: 'funding.html',
    meta: 'MDI app · Funding',
    tag: 'Capital',
  },
  {
    type: 'software',
    label: 'SOFTWARE / NETWORK',
    title: 'Founder Connect',
    description: 'Find founders, mentors, operators, and potential teammates who can shorten the distance to a useful conversation.',
    href: 'founder-connect.html',
    meta: 'MDI app · Network',
    tag: 'Community',
  },
  {
    type: 'software',
    label: 'SOFTWARE / COMMUNITY',
    title: 'Events calendar',
    description: 'Discover practical workshops, founder meetups, startup showcases, and community sessions worth showing up for.',
    href: 'events.html',
    meta: 'MDI app · Events',
    tag: 'Learn together',
  },
];
let resourceCatalog = [...builtInResources];

const state = { filter: 'all', query: '' };
const grid = document.querySelector('#resourceGrid');
const empty = document.querySelector('#resourceEmpty');
const status = document.querySelector('#resourceStatus');
const search = document.querySelector('#resourceSearch');
const filterButtons = [...document.querySelectorAll('[data-filter]')];

const icons = {
  pdf: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5h9l5 5V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"></path><path d="M14 3.5V9h5M7 15.5h2.1a1.6 1.6 0 0 0 0-3.2H7v5.2M12 17.5v-5.2h1.4a2.6 2.6 0 0 1 0 5.2H12M17 12.3h-2.4v5.2"></path></svg>',
  software: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5"></rect><path d="M3.5 8.5h17M7 6.5h.01M10 6.5h.01M13 6.5h.01M7 12h3M13 12h4M7 15.5h5M15 15.5h2"></path></svg>',
};

function filteredResources() {
  return resourceCatalog.filter((resource) => {
    const matchesType = state.filter === 'all' || resource.type === state.filter;
    const haystack = `${resource.title} ${resource.description} ${resource.label} ${resource.tag}`.toLowerCase();
    return matchesType && haystack.includes(state.query.trim().toLowerCase());
  });
}

function createCard(resource, index) {
  const card = document.createElement('a');
  card.className = `resource-card is-${resource.type}`;
  card.href = resource.fileData || resource.href;
  if (resource.type === 'pdf') card.target = '_blank';
  card.rel = resource.type === 'pdf' ? 'noopener' : '';
  card.setAttribute('aria-label', `${resource.title}, ${resource.type === 'pdf' ? 'open PDF' : 'open software'}`);
  card.style.setProperty('--card-index', index);

  const top = document.createElement('div');
  top.className = 'card-topline';
  const kind = document.createElement('span');
  kind.className = 'resource-kind';
  kind.innerHTML = icons[resource.type];
  const kindText = document.createElement('span');
  kindText.textContent = resource.label;
  kind.append(kindText);
  const arrow = document.createElement('span');
  arrow.className = 'resource-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '↗';
  top.append(kind, arrow);

  const content = document.createElement('div');
  content.className = 'card-content';
  const title = document.createElement('h3');
  title.textContent = resource.title;
  const description = document.createElement('p');
  description.textContent = resource.description;
  content.append(title, description);

  const footer = document.createElement('div');
  footer.className = 'card-footer';
  const action = document.createElement('span');
  action.textContent = resource.type === 'pdf' ? 'Open PDF' : 'Open tool';
  const meta = document.createElement('span');
  meta.textContent = resource.meta;
  footer.append(action, meta);

  card.append(top, content, footer);
  return card;
}

function updateCounts() {
  const counts = resourceCatalog.reduce((result, resource) => {
    result.all += 1;
    result[resource.type] += 1;
    return result;
  }, { all: 0, pdf: 0, software: 0 });
  document.querySelector('#totalResourceCount').textContent = counts.all;
  document.querySelector('#pdfCount').textContent = counts.pdf;
  document.querySelector('#softwareCount').textContent = counts.software;
  Object.entries(counts).forEach(([type, count]) => {
    const target = document.querySelector(`[data-filter-count="${type}"]`);
    if (target) target.textContent = count;
  });
}

function render() {
  const visible = filteredResources();
  grid.replaceChildren(...visible.map(createCard));
  empty.hidden = visible.length > 0;
  status.textContent = `${visible.length} ${visible.length === 1 ? 'resource' : 'resources'} shown${state.filter !== 'all' ? ` · ${state.filter === 'pdf' ? 'PDFs' : 'software'}` : ''}${state.query ? ` · matching “${state.query}”` : ''}`;
}

filterButtons.forEach((button) => {
  button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    filterButtons.forEach((item) => {
      const selected = item === button;
      item.classList.toggle('is-selected', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    render();
  });
});

search.addEventListener('input', () => {
  state.query = search.value;
  render();
});

document.querySelector('#clearResourceFilters').addEventListener('click', () => {
  state.filter = 'all';
  state.query = '';
  search.value = '';
  filterButtons.forEach((button) => {
    const selected = button.dataset.filter === 'all';
    button.classList.toggle('is-selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  render();
  search.focus();
});

document.addEventListener('keydown', (event) => {
  if (event.key === '/' && document.activeElement !== search && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
    event.preventDefault();
    search.focus();
  }
});

async function loadUploadedResources() {
  try {
    const { subscribePublicResources } = await import('./firebase-client.js?v=20261025-2');
    subscribePublicResources(uploaded => {
      resourceCatalog = [...uploaded, ...builtInResources];
      updateCounts();
      render();
    }, () => {
      updateCounts();
      render();
    });
  } catch (error) {
    console.info('Showing the built-in MDI resource shelf; uploaded resources are unavailable right now.', error);
    updateCounts();
    render();
  }
}

// Render the bundled Manus-era resources immediately; Firebase additions can
// then stream in without leaving the shelf in a loading state.
updateCounts();
render();
loadUploadedResources();
