/* ==========================================================================
   MDI / FOUNDER CONNECT — Chalk Path prototype
   No dependencies. All people, briefs and numbers are sample content.
   ========================================================================== */

(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const esc = (value) =>
    String(value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char]));

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const prefersReduced = () => motionQuery.matches;

  /* ------------------------------------------------------------------ tiers */

  const TIER = {
    claim: { short: 'Self-declared', word: 'self-declared', icon: 'claim' },
    checked: { short: 'Platform-checked', word: 'platform-checked', icon: 'checked' },
    proven: { short: 'Independently verified', word: 'independently verified', icon: 'proven' },
  };
  const tierIcon = (kind) => `<i class="fc-tier-icon fc-tier-icon-${kind}" aria-hidden="true"></i>`;
  const tierBadge = (kind, text) =>
    `<span class="fc-badge fc-badge-${kind}">${tierIcon(kind)}${esc(text || TIER[kind].short)}</span>`;

  /* ------------------------------------------------------------------- data */

  const ventures = [
    {
      id: 'campus-split',
      name: 'CampusSplit',
      problem: 'Shared hostel and mess bills, split without the group-chat maths.',
      customer: 'Hostel students sharing expenses in Hyderabad.',
      stage: 'Prototype',
      sector: 'Student life',
      location: 'Gachibowli',
      mode: 'Hybrid',
      commitment: '6–8 h/week',
      nextMilestone: 'Twenty students reconcile a full month of bills without asking the founder for help.',
      workThisMonth: 'Ship the split calculator, run four bill walkthroughs, fix what breaks.',
      roles: [
        { title: 'Frontend developer', skills: 'React, TypeScript, accessible UI', hours: '6–8 h/week' },
        { title: 'Product designer', skills: 'Figma, flows, user interviews', hours: '4–6 h/week' },
      ],
      arrangement: 'Unpaid two-week trial. Anything longer is written down and agreed before work starts.',
      milestones: [
        { label: 'Idea', state: 'proven' },
        { label: 'Prototype', state: 'proven' },
        { label: 'Pilot', state: 'checked' },
        { label: 'Repeat use', state: 'claim' },
      ],
      evidence: [
        { label: 'Founder identity and college', kind: 'proven', note: 'Reviewed by MDI' },
        { label: 'Clickable prototype', kind: 'checked', note: 'Live link, tested here' },
        { label: 'Four student interviews', kind: 'claim', note: 'Notes shared on request' },
      ],
      workingStyle: 'Two short calls a week, written updates in between. The person closest to the work decides.',
      updated: '12 Oct 2026',
      updatedAt: 20261012,
    },
    {
      id: 'clinic-queue',
      name: 'ClinicQueue',
      problem: 'Live OPD waiting times, so a patient knows before they leave home.',
      customer: 'Neighbourhood clinics and the patients who queue outside them.',
      stage: 'Discovery',
      sector: 'Health',
      location: 'Kukatpally',
      mode: 'In person',
      commitment: '10–15 h/week',
      nextMilestone: 'Five clinics share a daily queue count for two weeks.',
      workThisMonth: 'Visit eight clinics, run the count on paper, and learn which number they will actually update.',
      roles: [
        { title: 'Backend developer', skills: 'Node, Postgres, simple APIs', hours: '10–15 h/week' },
        { title: 'Field researcher', skills: 'Interviews, Telugu, clinic workflows', hours: '10–15 h/week' },
      ],
      arrangement: 'Unpaid trial of three weeks, with a small stipend for travel paid by the founder.',
      milestones: [
        { label: 'Idea', state: 'proven' },
        { label: 'Discovery', state: 'checked' },
        { label: 'Pilot', state: 'claim' },
        { label: 'Clinic count', state: 'claim' },
      ],
      evidence: [
        { label: 'Founder identity and mobile', kind: 'proven', note: 'Reviewed by MDI' },
        { label: 'Clinic visit notes', kind: 'claim', note: 'Eight visits, written up' },
        { label: 'Two clinics open to a trial', kind: 'claim', note: 'Verbal, not yet confirmed' },
      ],
      workingStyle: 'Field first, product second. Decisions happen after a clinic visit, not in a document.',
      updated: '10 Oct 2026',
      updatedAt: 20261010,
    },
    {
      id: 'kisan-route',
      name: 'KisanRoute',
      problem: 'Small farms send produce to the mandi alone, and pay for the whole truck.',
      customer: 'Farmers with under two acres near Medchal.',
      stage: 'Pilot',
      sector: 'Agri',
      location: 'Medchal',
      mode: 'In person',
      commitment: '10–15 h/week',
      nextMilestone: 'One route with eight farmers and a fixed morning pickup.',
      workThisMonth: 'Map the route, confirm eight farmers, and run the first three pickups.',
      roles: [
        { title: 'Flutter developer', skills: 'Flutter, offline-first, Telugu UI', hours: '10–15 h/week' },
        { title: 'Field researcher', skills: 'Telugu, farmer outreach, logistics', hours: '10–15 h/week' },
      ],
      arrangement: 'Three-week trial. Fuel is covered. No equity discussion until a route works.',
      milestones: [
        { label: 'Idea', state: 'proven' },
        { label: 'Discovery', state: 'proven' },
        { label: 'Pilot route', state: 'proven' },
        { label: 'Fixed pickup', state: 'checked' },
      ],
      evidence: [
        { label: 'Pilot route map', kind: 'proven', note: 'Two pickups completed' },
        { label: 'Farmer conversations', kind: 'claim', note: 'Notes from 11 farms' },
        { label: 'Founder identity and mobile', kind: 'proven', note: 'Reviewed by MDI' },
      ],
      workingStyle: 'Early mornings on the route, short calls after. Written notes at the end of each week.',
      updated: '8 Oct 2026',
      updatedAt: 20261008,
    },
    {
      id: 'study-loop',
      name: 'StudyLoop',
      problem: 'Study groups form by WhatsApp luck and dissolve before the exam.',
      customer: 'Second and third-year students in Hyderabad colleges.',
      stage: 'Prototype',
      sector: 'Education',
      location: 'Secunderabad',
      mode: 'Remote',
      commitment: '4–6 h/week',
      nextMilestone: 'Two groups finish a four-week loop with the same people.',
      workThisMonth: 'Build the weekly loop, recruit two groups, and watch where people drop off.',
      roles: [
        { title: 'Community lead', skills: 'Campus outreach, moderation, events', hours: '4–6 h/week' },
        { title: 'Frontend developer', skills: 'React, scheduling UI', hours: '6–8 h/week' },
      ],
      arrangement: 'Two-week trial, unpaid, with a written note of what each side contributes.',
      milestones: [
        { label: 'Idea', state: 'proven' },
        { label: 'Prototype', state: 'checked' },
        { label: 'Two groups', state: 'claim' },
        { label: 'Retention', state: 'claim' },
      ],
      evidence: [
        { label: 'Founder identity and college', kind: 'proven', note: 'Reviewed by MDI' },
        { label: 'Prototype of the weekly loop', kind: 'checked', note: 'Live link, tested here' },
        { label: 'One group already meeting', kind: 'claim', note: 'Screenshot shared' },
      ],
      workingStyle: 'Async by default, one call on Sunday. Nothing decided in DMs.',
      updated: '11 Oct 2026',
      updatedAt: 20261011,
    },
    {
      id: 'repair-rail',
      name: 'RepairRail',
      problem: 'Fixing a washing machine means three calls and one unreliable visit.',
      customer: 'Families renting flats in Gachibowli and Madhapur.',
      stage: 'Discovery',
      sector: 'Services',
      location: 'Gachibowli',
      mode: 'Hybrid',
      commitment: '6–8 h/week',
      nextMilestone: 'Ten repairs booked through a manual WhatsApp concierge.',
      workThisMonth: 'Call twenty households, sign up four technicians, and run the concierge by hand.',
      roles: [
        { title: 'Product designer', skills: 'Service design, Figma, research', hours: '4–6 h/week' },
        { title: 'Growth lead', skills: 'Local outreach, apartment groups', hours: '6–8 h/week' },
      ],
      arrangement: 'Unpaid trial of two weeks. Technician pay is handled by the founder.',
      milestones: [
        { label: 'Idea', state: 'checked' },
        { label: 'Concierge', state: 'claim' },
        { label: 'Ten repairs', state: 'claim' },
        { label: 'Repeat', state: 'claim' },
      ],
      evidence: [
        { label: 'Founder identity and mobile', kind: 'proven', note: 'Reviewed by MDI' },
        { label: 'Flat-group research', kind: 'claim', note: 'Screenshots and notes' },
        { label: 'Four technicians interested', kind: 'claim', note: 'No signed agreement yet' },
      ],
      workingStyle: 'WhatsApp-first, one Saturday call. Numbers over opinions.',
      updated: '9 Oct 2026',
      updatedAt: 20261009,
    },
    {
      id: 'slide-craft',
      name: 'SlideCraft',
      problem: 'A good class project still looks like a bad deck.',
      customer: 'Students presenting projects and placements.',
      stage: 'Idea',
      sector: 'Education',
      location: 'Secunderabad',
      mode: 'Remote',
      commitment: '4–6 h/week',
      nextMilestone: 'Ten decks built from one template set, by people other than the founder.',
      workThisMonth: 'Define the template set, then hand it to five students and watch them use it.',
      roles: [
        { title: 'Product designer', skills: 'Layout, type, Figma components', hours: '4–6 h/week' },
        { title: 'Frontend developer', skills: 'React, export to PDF', hours: '6–8 h/week' },
      ],
      arrangement: 'Two-week trial, unpaid, no equity implied. A written note goes out before the first task.',
      milestones: [
        { label: 'Problem', state: 'checked' },
        { label: 'Templates', state: 'claim' },
        { label: 'Ten decks', state: 'claim' },
        { label: 'Repeat', state: 'claim' },
      ],
      evidence: [
        { label: 'College identity', kind: 'checked', note: 'College email confirmed' },
        { label: 'Problem stated by five students', kind: 'claim', note: 'Notes, not recordings' },
        { label: 'One rough template', kind: 'claim', note: 'Shared on request' },
      ],
      workingStyle: 'One call to start, then written updates. Design decides the pace.',
      updated: '6 Oct 2026',
      updatedAt: 20261006,
    },
  ];

  const people = [
    {
      id: 'ananya-r',
      name: 'Ananya R.',
      initials: 'AR',
      role: 'Frontend developer',
      bio: 'Third-year CS student. Builds small, accessible React interfaces and writes down what she learns.',
      skills: [
        { name: 'React', kind: 'proven' },
        { name: 'TypeScript', kind: 'checked' },
        { name: 'Accessibility', kind: 'claim' },
      ],
      availability: 'Weekday evenings',
      commitment: '6–8 h/week',
      location: 'Gachibowli',
      mode: 'Hybrid',
      interests: ['Student life', 'Education'],
      evidence: [
        { label: 'Email and mobile', kind: 'proven', note: 'Confirmed at sign-up' },
        { label: 'Two live project links', kind: 'proven', note: 'Opened and reviewed' },
        { label: 'Coursework and grades', kind: 'claim', note: 'Self-declared' },
      ],
      visibility: 'Public to the cohort',
      intent: 'Wants a first product where she can own a surface end to end.',
    },
    {
      id: 'karthik-m',
      name: 'Karthik M.',
      initials: 'KM',
      role: 'Product designer',
      bio: 'Designs flows for Indian mobile users. Prefers testing on a real phone over polishing a mockup.',
      skills: [
        { name: 'Figma', kind: 'proven' },
        { name: 'Flows', kind: 'checked' },
        { name: 'User interviews', kind: 'claim' },
      ],
      availability: 'Weekday afternoons',
      commitment: '4–6 h/week',
      location: 'Gachibowli',
      mode: 'Hybrid',
      interests: ['Services', 'Health'],
      evidence: [
        { label: 'Email and mobile', kind: 'proven', note: 'Confirmed at sign-up' },
        { label: 'Portfolio reviewed by MDI', kind: 'proven', note: 'Two case studies checked' },
        { label: 'Two client projects', kind: 'claim', note: 'Self-declared' },
      ],
      visibility: 'Public to the cohort',
      intent: 'Looking for a small team where design decisions happen with evidence.',
    },
    {
      id: 'fatima-s',
      name: 'Fatima S.',
      initials: 'FS',
      role: 'Backend developer',
      bio: 'Works on APIs and boring reliability. Wants a first product where the data model matters.',
      skills: [
        { name: 'Node', kind: 'proven' },
        { name: 'Postgres', kind: 'checked' },
        { name: 'APIs', kind: 'checked' },
      ],
      availability: 'Weekday mornings',
      commitment: '10–15 h/week',
      location: 'Kukatpally',
      mode: 'In person',
      interests: ['Health', 'Agri'],
      evidence: [
        { label: 'Email and mobile', kind: 'proven', note: 'Confirmed at sign-up' },
        { label: 'Two production APIs', kind: 'checked', note: 'Links are live' },
        { label: 'References', kind: 'claim', note: 'Available on request' },
      ],
      visibility: 'Founders with open roles',
      intent: 'Wants to join something early enough to shape the data model.',
    },
    {
      id: 'rohan-v',
      name: 'Rohan V.',
      initials: 'RV',
      role: 'Growth and community',
      bio: 'Runs campus events and cold outreach. Measures everything in reply rates, not impressions.',
      skills: [
        { name: 'Outreach', kind: 'checked' },
        { name: 'Events', kind: 'claim' },
        { name: 'Apartment groups', kind: 'claim' },
      ],
      availability: 'Weekends',
      commitment: '6–8 h/week',
      location: 'Secunderabad',
      mode: 'Remote',
      interests: ['Services', 'Student life'],
      evidence: [
        { label: 'Email and mobile', kind: 'proven', note: 'Confirmed at sign-up' },
        { label: 'Three campus events organised', kind: 'claim', note: 'Photos shared' },
      ],
      visibility: 'Public to the cohort',
      intent: 'Wants a venture with a real customer conversation to run.',
    },
    {
      id: 'meera-k',
      name: 'Meera K.',
      initials: 'MK',
      role: 'Researcher',
      bio: 'Runs field interviews in Telugu and Hindi, then turns them into one page someone can act on.',
      skills: [
        { name: 'Interviews', kind: 'proven' },
        { name: 'Telugu', kind: 'checked' },
        { name: 'Synthesis', kind: 'checked' },
      ],
      availability: 'Weekday afternoons',
      commitment: '10–15 h/week',
      location: 'Medchal',
      mode: 'In person',
      interests: ['Agri', 'Health'],
      evidence: [
        { label: 'Email and mobile', kind: 'proven', note: 'Confirmed at sign-up' },
        { label: 'Field notes from two studies', kind: 'proven', note: 'Reviewed by MDI' },
      ],
      visibility: 'Public to the cohort',
      intent: 'Wants field-heavy work with a team that will use the findings.',
    },
    {
      id: 'arjun-p',
      name: 'Arjun P.',
      initials: 'AP',
      role: 'Mobile developer',
      bio: 'Flutter developer who likes offline-first problems and low-end Android phones.',
      skills: [
        { name: 'Flutter', kind: 'proven' },
        { name: 'Offline sync', kind: 'checked' },
        { name: 'Firebase', kind: 'claim' },
      ],
      availability: 'Nights, 9pm to midnight',
      commitment: '6–8 h/week',
      location: 'Kukatpally',
      mode: 'Hybrid',
      interests: ['Agri', 'Education'],
      evidence: [
        { label: 'Email and mobile', kind: 'proven', note: 'Confirmed at sign-up' },
        { label: 'One app on the Play Store', kind: 'proven', note: 'Installed and checked' },
        { label: 'College project', kind: 'claim', note: 'Self-declared' },
      ],
      visibility: 'Hidden from search',
      intent: 'Looking for an offline-first problem worth the nights.',
    },
  ];

  const savedVentures = new Set();
  const state = {
    view: 'ventures',
    q: '',
    role: '',
    skill: '',
    stage: '',
    sector: '',
    commitment: '',
    mode: '',
    location: '',
    preview: 'live',
  };

  /* --------------------------------------------------------------- geometry */

  const cardNodes = [
    { x: 8, y: 28 },
    { x: 104, y: 20 },
    { x: 200, y: 24 },
    { x: 292, y: 10 },
  ];
  const detailNodes = [
    { x: 10, y: 50 },
    { x: 140, y: 34 },
    { x: 270, y: 40 },
    { x: 408, y: 16 },
  ];

  function pathData(nodes) {
    return nodes.slice(0, -1).map((node, index) => {
      const next = nodes[index + 1];
      const bend = Math.round((next.x - node.x) * 0.42);
      return `M${node.x} ${node.y} C ${node.x + bend} ${node.y}, ${next.x - bend} ${next.y}, ${next.x} ${next.y}`;
    });
  }

  function milestoneSvg(milestones, big = false) {
    const nodes = big ? detailNodes : cardNodes;
    const [w, h] = big ? [420, 62] : [300, 36];
    const segments = pathData(nodes);
    const cls = big ? 'fc-mini' : 'fc-mini';
    const segs = segments
      .map((d, index) => {
        const kind = milestones[index + 1] ? milestones[index + 1].state : 'claim';
        return `<path class="${cls}-seg fc-seg fc-seg-${kind}" d="${d}" />`;
      })
      .join('');
    const dots = nodes
      .map((node, index) => {
        const kind = milestones[index] ? milestones[index].state : 'claim';
        return `<circle class="${cls}-node fc-mini-node-${kind}" cx="${node.x}" cy="${node.y}" r="${big ? 4.5 : 3.4}" />`;
      })
      .join('');
    return `<svg class="${cls}-path" viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false">${segs}${dots}</svg>`;
  }

  function pathLabels(milestones) {
    return milestones
      .map(
        (milestone) =>
          `<span class="${milestone.state === 'proven' ? 'is-proven' : ''}" title="${esc(TIER[milestone.state].short)}">${esc(milestone.label)}</span>`
      )
      .join('');
  }

  const pathDescription = (milestones) =>
    milestones
      .map((milestone) => `${milestone.label}: ${TIER[milestone.state].word}`)
      .join('. ');

  /* ------------------------------------------------------------------ cards */

  const ventureRoleSummary = (venture) =>
    venture.roles
      .map((role) => `<span class="fc-role-chip">${esc(role.title)} <b>${esc(role.hours)}</b></span>`)
      .join('');

  function ventureCard(venture, index) {
    const topTier = venture.evidence.some((item) => item.kind === 'proven') ? 'proven' : 'checked';
    return `
      <article class="fc-card fc-vcard" data-id="${esc(venture.id)}" style="--i:${index}">
        <button class="fc-card-open" type="button" data-open-venture="${esc(venture.id)}" aria-label="Open the ${esc(venture.name)} brief"></button>
        <div class="fc-card-top">
          <div class="fc-card-name-row">
            <h3 class="fc-card-name">${esc(venture.name)}</h3>
            <span class="fc-card-sub">${esc(venture.sector)} · ${esc(venture.location)} · ${esc(venture.mode)}</span>
          </div>
          <div class="fc-card-tools">
            <button class="fc-card-tool" type="button" data-save="${esc(venture.id)}" aria-pressed="${savedVentures.has(venture.id)}" aria-label="Save ${esc(venture.name)}">${savedVentures.has(venture.id) ? '★' : '☆'}</button>
            <button class="fc-card-tool" type="button" data-report="${esc(venture.name)}" aria-label="Report ${esc(venture.name)}">⚑</button>
          </div>
        </div>

        <p class="fc-card-problem">${esc(venture.problem)}</p>

        <div class="fc-path-block">
          ${milestoneSvg(venture.milestones)}
          <div class="fc-mini-labels">${pathLabels(venture.milestones)}</div>
          <p class="fc-visually-hidden">Progress path. ${esc(pathDescription(venture.milestones))}.</p>
        </div>

        <div class="fc-card-roles">${ventureRoleSummary(venture)}</div>

        <div class="fc-card-foot">
          <span>${esc(venture.stage)} · updated ${esc(venture.updated)}</span>
          <span class="fc-card-cta">READ THE BRIEF <span aria-hidden="true">↗</span></span>
        </div>
        <span class="fc-visually-hidden">${tierBadge(topTier, 'Has verified evidence')}</span>
      </article>`;
  }

  function personCard(person, index) {
    const skills = person.skills
      .map(
        (skill) =>
          `<span class="fc-skill ${skill.kind === 'proven' ? 'is-proven' : skill.kind === 'checked' ? 'is-checked' : ''}"><i aria-hidden="true"></i>${esc(skill.name)}</span>`
      )
      .join('');
    const provenSkills = person.skills.filter((skill) => skill.kind === 'proven').length;
    return `
      <article class="fc-card fc-person-card" data-id="${esc(person.id)}" style="--i:${index}">
        <button class="fc-card-open" type="button" data-open-person="${esc(person.id)}" aria-label="Open ${esc(person.name)}'s profile"></button>
        <div class="fc-person-head">
          <span class="fc-person-avatar" aria-hidden="true">${esc(person.initials)}</span>
          <div class="fc-person-meta">
            <strong>${esc(person.name)}</strong>
            <span>${esc(person.role)} · ${esc(person.location)}</span>
          </div>
          <div class="fc-card-tools" style="margin-left:auto">
            <button class="fc-card-tool" type="button" data-report="${esc(person.name)}" aria-label="Report ${esc(person.name)}">⚑</button>
          </div>
        </div>

        <p class="fc-person-line">${esc(person.bio)}</p>
        <div class="fc-skill-row">${skills}</div>

        <div class="fc-card-foot">
          <span>${esc(person.commitment)} · ${provenSkills} proven skill${provenSkills === 1 ? '' : 's'}</span>
          <span class="fc-card-cta">VIEW PROFILE <span aria-hidden="true">↗</span></span>
        </div>
        <span class="fc-visually-hidden">${person.skills
          .map((skill) => `${skill.name}: ${TIER[skill.kind].word}`)
          .join('. ')}</span>
      </article>`;
  }

  /* ---------------------------------------------------------------- filters */

  function matchesVenture(venture, query) {
    if (state.role && !venture.roles.some((role) => role.title === state.role)) return false;
    if (state.skill && !venture.roles.some((role) => role.skills.toLowerCase().includes(state.skill.toLowerCase()))) return false;
    if (state.stage && venture.stage !== state.stage) return false;
    if (state.sector && venture.sector !== state.sector) return false;
    if (state.commitment && venture.commitment !== state.commitment) return false;
    if (state.mode && venture.mode !== state.mode) return false;
    if (state.location && venture.location !== state.location) return false;
    if (!query) return true;
    const haystack = [
      venture.name,
      venture.problem,
      venture.customer,
      venture.stage,
      venture.sector,
      venture.location,
      venture.mode,
      ...venture.roles.map((role) => `${role.title} ${role.skills}`),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  }

  function matchesPerson(person, query) {
    if (state.role && person.role !== state.role) return false;
    if (state.skill && !person.skills.some((skill) => skill.name === state.skill)) return false;
    if (state.sector && !person.interests.includes(state.sector)) return false;
    if (state.commitment && person.commitment !== state.commitment) return false;
    if (state.mode && person.mode !== state.mode) return false;
    if (state.location && person.location !== state.location) return false;
    if (!query) return true;
    const haystack = [person.name, person.role, person.bio, person.location, ...person.skills.map((skill) => skill.name)]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  }

  function filteredVentures() {
    const query = state.q.trim().toLowerCase();
    return ventures.filter((venture) => matchesVenture(venture, query));
  }
  function filteredPeople() {
    const query = state.q.trim().toLowerCase();
    return people.filter((person) => matchesPerson(person, query));
  }

  function filtersActive() {
    return Boolean(
      state.q || state.role || state.skill || state.stage || state.sector || state.commitment || state.mode || state.location
    );
  }

  function updateCounts() {
    $$('[data-count="ventures"]').forEach((node) => (node.textContent = String(ventures.length)));
    $$('[data-count="people"]').forEach((node) => (node.textContent = String(people.length)));
  }

  /* ------------------------------------------------------------- state views */

  const markSvg = (kind) => {
    if (kind === 'empty') {
      return `<svg viewBox="0 0 80 40" aria-hidden="true"><path class="fc-seg fc-seg-claim" d="M4 32 C 24 30, 30 16, 44 18 S 62 30, 76 12" /><circle cx="76" cy="12" r="3" fill="none" stroke="rgba(220,225,213,.4)" stroke-dasharray="2 2" /></svg>`;
    }
    return `<svg viewBox="0 0 80 40" aria-hidden="true"><path class="fc-seg fc-seg-claim" d="M4 34 C 30 34, 38 24, 54 22" /><path d="M8 8 l64 24" stroke="rgba(255,122,106,.7)" stroke-width="1.5" stroke-linecap="round" /></svg>`;
  };

  function statePanelMarkup(kind, count = 0) {
    if (kind === 'loading') {
      return `
        <div class="fc-skeleton-grid" aria-hidden="true">
          ${Array.from({ length: 6 }, () => '<div class="fc-skeleton"></div>').join('')}
        </div>
        <p class="fc-visually-hidden" role="status">Loading the cohort.</p>`;
    }
    if (kind === 'empty') {
      return `<div class="fc-state-card">
        <span class="fc-state-mark">${markSvg('empty')}</span>
        <h3>The first brief is the hardest.</h3>
        <p>Nothing has been published in this view yet. Post yours and it appears after a short review — no numbers, no invented activity.</p>
        <div class="fc-empty-actions">
          <button class="fc-ghost-button fc-ghost-button-lime" type="button" data-post-venture>Post a venture ↗</button>
          <button class="fc-ghost-button" type="button" data-scroll-how>See how it works</button>
        </div>
      </div>`;
    }
    if (kind === 'nominates') {
      return `<div class="fc-state-card">
        <span class="fc-state-mark">${markSvg('empty')}</span>
        <h3>Nothing matches yet.</h3>
        <p>That combination is narrower than this cohort. Widen a filter, or post the venture you want to find people for.</p>
        <div class="fc-empty-actions">
          <button class="fc-ghost-button fc-ghost-button-lime" type="button" data-clear-filters>Clear filters</button>
          <button class="fc-ghost-button" type="button" data-post-venture>Post a venture ↗</button>
        </div>
      </div>`;
    }
    if (kind === 'error') {
      return `<div class="fc-state-card">
        <span class="fc-state-mark">${markSvg('error')}</span>
        <h3>That did not load.</h3>
        <p>The cohort is fine. This screen is not. Nothing you typed was lost, and no request was sent.</p>
        <div class="fc-empty-actions">
          <button class="fc-ghost-button fc-ghost-button-lime" type="button" data-retry>Try again</button>
          <button class="fc-ghost-button" type="button" data-report="Loading a brief">Report a problem</button>
        </div>
      </div>`;
    }
    return '';
  }

  function render() {
    updateCounts();
    const gridVentures = $('#gridVentures');
    const gridPeople = $('#gridPeople');
    const panel = $('#statePanel');
    const results = $('.fc-results');
    const list = state.view === 'ventures' ? filteredVentures() : filteredPeople();
    const total = state.view === 'ventures' ? ventures.length : people.length;
    const countNode = $('#resultCount');

    gridVentures.hidden = state.view !== 'ventures';
    gridPeople.hidden = state.view !== 'people';
    gridPeople.setAttribute('aria-labelledby', 'tabPeople');

    if (state.view === 'ventures') {
      gridVentures.innerHTML = list.map((venture, index) => ventureCard(venture, index)).join('');
    } else {
      gridPeople.innerHTML = list.map((person, index) => personCard(person, index)).join('');
    }

    const plural = state.view === 'ventures' ? 'ventures' : 'people';
    if (list.length === 0) {
      countNode.textContent = `No ${plural} match`;
    } else if (filtersActive()) {
      countNode.textContent = `${list.length} of ${total} ${plural} match`;
    } else {
      countNode.textContent = `Showing all ${total} ${plural}`;
    }

    panel.hidden = true;
    panel.innerHTML = '';
    results.removeAttribute('aria-busy');

    if (state.preview === 'loading') {
      gridVentures.hidden = true;
      gridPeople.hidden = true;
      panel.hidden = false;
      panel.innerHTML = statePanelMarkup('loading');
      countNode.textContent = 'Loading the cohort…';
      results.setAttribute('aria-busy', 'true');
      return;
    }

    if (state.preview === 'empty') {
      gridVentures.hidden = true;
      gridPeople.hidden = true;
      panel.hidden = false;
      panel.innerHTML = statePanelMarkup('empty');
      countNode.textContent = '0 ventures published';
      return;
    }

    if (state.preview === 'error') {
      gridVentures.hidden = true;
      gridPeople.hidden = true;
      panel.hidden = false;
      panel.innerHTML = statePanelMarkup('error');
      countNode.textContent = 'Could not load the cohort';
      return;
    }

    if (state.preview === 'offline') {
      panel.hidden = false;
      panel.innerHTML = `<div class="fc-state-band"><b>Offline.</b> Showing the last briefs you opened. New requests are saved until you reconnect.</div>`;
      return;
    }

    if (state.preview === 'nominates') {
      gridVentures.hidden = true;
      gridPeople.hidden = true;
      panel.hidden = false;
      panel.innerHTML = statePanelMarkup('nominates');
      countNode.textContent = 'No matches';
      return;
    }

    if (list.length === 0) {
      gridVentures.hidden = true;
      gridPeople.hidden = true;
      panel.hidden = false;
      panel.innerHTML = statePanelMarkup('nominates', list.length);
    }
  }

  /* ------------------------------------------------------------------ toast */

  let toastTimer;
  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('is-visible'), 3200);
  }

  /* ------------------------------------------------------------ layer stack */

  const layers = [];

  function focusable(el) {
    return $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', el).filter(
      (node) => node.offsetParent !== null || node.getClientRects().length > 0
    );
  }

  function openLayer(el, onClose) {
    const previous = document.activeElement;
    el.hidden = false;
    if (el.id === 'detailPanel') $('#panelScrim').hidden = false;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => el.classList.add('is-open'));
    layers.push({ el, onClose, previous });
    const first = focusable(el)[0];
    if (first) setTimeout(() => first.focus({ preventScroll: true }), 80);
  }

  function closeLayer(layer = layers[layers.length - 1]) {
    if (!layer) return;
    const index = layers.indexOf(layer);
    if (index > -1) layers.splice(index, 1);
    layer.el.classList.remove('is-open');
    const delay = prefersReduced() ? 0 : 280;
    setTimeout(() => {
      if (!layers.some((item) => item.el === layer.el)) {
        layer.el.hidden = true;
        if (layer.el.id === 'detailPanel') $('#panelScrim').hidden = true;
      }
    }, delay);
    if (layer.onClose) layer.onClose();
    if (!layers.length) document.body.style.overflow = '';
    if (layer.previous && document.contains(layer.previous)) {
      setTimeout(() => layer.previous.focus({ preventScroll: true }), delay + 10);
    }
  }

  document.addEventListener('keydown', (event) => {
    const layer = layers[layers.length - 1];
    if (!layer) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeLayer(layer);
      return;
    }
    if (event.key !== 'Tab') return;
    const nodes = focusable(layer.el);
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  /* --------------------------------------------------------------- detail UI */

  function tierIconFor(kind) {
    return `<span class="fc-evidence-icon">${tierIcon(kind)}</span>`;
  }

  function openVenture(id) {
    const venture = ventures.find((item) => item.id === id);
    if (!venture) return;
    $('#panelKind').textContent = 'VENTURE BRIEF / SAMPLE';
    panelSurface(venture, 'venture');
  }

  function openPerson(id) {
    const person = people.find((item) => item.id === id);
    if (!person) return;
    $('#panelKind').textContent = 'MEMBER PROFILE / SAMPLE';
    panelSurface(person, 'person');
  }

  function panelSurface(item, kind) {
    const body = $('#panelBody');
    const title = $('#panelTitle');
    const actions = $('#panelActions');
    const sheet = $('#detailPanel');

    if (kind === 'venture') {
      title.textContent = item.name;
      body.innerHTML = `
        <p class="fc-panel-sub">${esc(item.sector)} · ${esc(item.location)} · ${esc(item.mode)}</p>
        <p class="fc-panel-problem">${esc(item.problem)}</p>

        <div class="fc-detail-path">
          ${milestoneSvg(item.milestones, true)}
          <div class="fc-mini-labels">${pathLabels(item.milestones)}</div>
          <p class="fc-visually-hidden">Milestone path. ${esc(pathDescription(item.milestones))}.</p>
        </div>

        <div class="fc-detail-grid">
          <div><span>Stage</span><strong>${esc(item.stage)}</strong></div>
          <div><span>Commitment asked</span><strong>${esc(item.commitment)}</strong></div>
          <div style="grid-column:1/-1"><span>Next milestone</span><strong>${esc(item.nextMilestone)}</strong></div>
        </div>

        <div class="fc-block">
          <h3>Work needed this month</h3>
          <p>${esc(item.workThisMonth)}</p>
        </div>

        <div class="fc-block">
          <h3>Open roles</h3>
          <ul>
            ${item.roles
              .map(
                (role) => `<li class="fc-role-row"><div><strong>${esc(role.title)}</strong><span>${esc(role.skills)}</span></div><b>${esc(role.hours)}</b></li>`
              )
              .join('')}
          </ul>
        </div>

        <div class="fc-block">
          <h3>Evidence, labelled</h3>
          <ul class="fc-evidence-list">
            ${item.evidence
              .map(
                (evidence, index) => `<li class="fc-evidence-row ${evidence.kind === 'proven' ? 'is-proven' : ''}" style="--i:${index}">
                  ${tierIconFor(evidence.kind)}
                  <div><strong>${esc(evidence.label)}</strong><small>${esc(evidence.note || TIER[evidence.kind].short)}</small></div>
                  ${tierIcon(evidence.kind)}
                </li>`
              )
              .join('')}
          </ul>
        </div>

        <div class="fc-block">
          <h3>Working style</h3>
          <p>${esc(item.workingStyle)}</p>
        </div>

        <p class="fc-commitment-note">
          <strong>What you are being asked to commit.</strong> ${esc(item.arrangement)}
          A trial is not employment, equity or an IP transfer unless agreed separately in writing.
        </p>`;

      actions.innerHTML = `
        <button class="primary-button" type="button" data-connect="${esc(item.id)}"><span>Request a conversation</span><b aria-hidden="true">↗</b></button>
        <button class="fc-ghost-button" type="button" data-ask="${esc(item.id)}">Ask a question</button>
        <button class="fc-ghost-button" type="button" data-save-panel="${esc(item.id)}" aria-pressed="${savedVentures.has(item.id)}">${savedVentures.has(item.id) ? 'Saved ★' : 'Save ☆'}</button>
        <button class="fc-icon-button" type="button" data-report="${esc(item.name)}" aria-label="Report this brief">⚑</button>`;
    } else {
      const proven = item.skills.filter((skill) => skill.kind === 'proven').length;
      title.textContent = item.name;
      body.innerHTML = `
        <div class="fc-profile-head">
          <span class="fc-person-avatar" aria-hidden="true">${esc(item.initials)}</span>
          <div>
            <p class="fc-panel-sub" style="margin:0">${esc(item.role)} · ${esc(item.location)}</p>
            <p class="fc-panel-sub" style="margin:4px 0 0">${proven} of ${item.skills.length} skills evidenced</p>
          </div>
        </div>
        <p class="fc-panel-problem">${esc(item.bio)}</p>

        <div class="fc-detail-grid">
          <div><span>Availability</span><strong>${esc(item.availability)}</strong></div>
          <div><span>Commitment</span><strong>${esc(item.commitment)}</strong></div>
          <div><span>Working mode</span><strong>${esc(item.mode)}</strong></div>
          <div><span>Looking for</span><strong>${esc(item.intent)}</strong></div>
        </div>

        <div class="fc-block">
          <h3>Skills, by evidence</h3>
          <div class="fc-skill-row">
            ${item.skills
              .map(
                (skill) =>
                  `<span class="fc-skill ${skill.kind === 'proven' ? 'is-proven' : skill.kind === 'checked' ? 'is-checked' : ''}"><i aria-hidden="true"></i>${esc(skill.name)}</span>`
              )
              .join('')}
          </div>
          <p class="fc-visually-hidden">${item.skills.map((skill) => `${skill.name}: ${TIER[skill.kind].word}`).join('. ')}</p>
        </div>

        <div class="fc-block">
          <h3>Evidence</h3>
          <ul class="fc-evidence-list">
            ${item.evidence
              .map(
                (evidence, index) => `<li class="fc-evidence-row ${evidence.kind === 'proven' ? 'is-proven' : ''}" style="--i:${index}">
                  ${tierIconFor(evidence.kind)}
                  <div><strong>${esc(evidence.label)}</strong><small>${esc(evidence.note || TIER[evidence.kind].short)}</small></div>
                  ${tierIcon(evidence.kind)}
                </li>`
              )
              .join('')}
          </ul>
        </div>

        <div class="fc-visibility">
          <label>
            <span class="fc-mono">WHO CAN SEE THIS PROFILE</span>
            <select class="fc-vis-select" data-visibility="${esc(item.id)}">
              ${['Public to the cohort', 'Founders with open roles', 'Hidden from search']
                .map((option) => `<option ${option === item.visibility ? 'selected' : ''}>${option}</option>`)
                .join('')}
            </select>
          </label>
          <small id="visibilityNote">${visibilityNote(item.visibility)}</small>
        </div>

        <p class="fc-commitment-note">
          <strong>Past trials.</strong> None yet. Mutual ratings appear only after both people complete a trial.
        </p>`;

      actions.innerHTML = `
        <button class="primary-button" type="button" data-conversation="${esc(item.id)}"><span>Start a conversation</span><b aria-hidden="true">↗</b></button>
        <button class="fc-ghost-button" type="button" data-report="${esc(item.name)}">Report</button>`;
    }

    if (sheet.hidden) openLayer(sheet);
    else sheet.classList.add('is-open');
    sheet.querySelector('.fc-sheet-scroll').scrollTop = 0;
  }

  function visibilityNote(value) {
    if (value === 'Founders with open roles') return 'Only founders with an open role can find you. Your card stays out of the public grid.';
    if (value === 'Hidden from search') return 'You are not in Discover. Founders you contact can still see your profile.';
    return 'Anyone in the reviewed cohort can find this profile. Your email and mobile stay private.';
  }

  /* ------------------------------------------------------------ connect flow */

  const connect = {
    venture: null,
    role: '',
    step: 1,
    handshake: false,
    brief: null,
  };

  function openConnect(ventureId, options = {}) {
    const venture = ventures.find((item) => item.id === ventureId);
    if (!venture) return;
    connect.venture = venture;
    connect.step = 1;
    connect.handshake = false;
    connect.brief = null;

    const roleSelect = $('#requestRole');
    roleSelect.innerHTML = venture.roles
      .map((role) => `<option value="${esc(role.title)}">${esc(role.title)} · ${esc(role.hours)}</option>`)
      .join('');
    if (options.role) roleSelect.value = options.role;

    const message = $('#requestMessage');
    message.value = options.question ? 'One question before I request a conversation: ' : '';
    $('#messageCount').textContent = `${message.value.length} / 400`;
    $('#requestWarning').hidden = true;
    message.removeAttribute('aria-invalid');
    $('#trialOutput').hidden = true;
    $('#trialOutputBody').innerHTML = '';
    $('#handshakeStage').classList.remove('is-shaking');
    $('#handshakeStatus').textContent = '';
    $('#handshakeButton').disabled = false;
    $('#handshakeButton').textContent = 'Accept introduction ↗';
    $('#handshakeButton').hidden = false;
    $('#handshakeText').textContent = 'Both people accept the introduction. Nothing is shared before that.';
    $('#trialForm').reset();
    $('#trialTimebox').value = '2 weeks';
    $('#copyStatus').textContent = '';

    setStep(1);
    openLayer($('#connectModal'));
    if (options.question) setTimeout(() => message.focus(), 120);
  }

  function setStep(step) {
    connect.step = step;
    $$('.fc-step-panel').forEach((panel) => {
      panel.hidden = Number(panel.dataset.step) !== step;
    });

    const labels = {
      1: { kicker: 'CONNECT / STEP 1 OF 3', title: 'Request a conversation', sub: `One short note about ${connect.venture ? connect.venture.name : 'the venture'}. Nothing is shared until they accept.`, foot: 'Step 1 of 3 · Exploring', next: 'Send request' },
      2: { kicker: 'CONNECT / STEP 2 OF 3', title: 'The conversation', sub: 'Both people are here. No contact details, no commitment, and a clear way to decline.', foot: 'Step 2 of 3 · Exploring', next: 'Shape the trial' },
      3: { kicker: 'CONNECT / STEP 3 OF 3', title: 'Scope the trial', sub: 'One goal, one deliverable, one time box. Both sides see the same brief.', foot: 'Step 3 of 3 · Trial collaboration', next: 'Draft the brief' },
      4: { kicker: 'TRIAL BRIEF / DRAFTED', title: 'On the chalk path', sub: 'A draft, local to this prototype.', foot: 'Not sent · prototype only', next: '' },
    };
    const copy = labels[step];
    $('#connectKicker').textContent = copy.kicker;
    $('#connectTitle').textContent = copy.title;
    $('#connectSub').textContent = copy.sub;
    $('#connectFootNote').textContent = copy.foot;

    $$('#connectSteps li').forEach((item, index) => {
      item.classList.toggle('is-current', index + 1 === step);
      item.classList.toggle('is-done', index + 1 < step);
      item.removeAttribute('aria-current');
      if (index + 1 === step) item.setAttribute('aria-current', 'step');
    });

    const next = $('#connectNext');
    const back = $('#connectBack');
    back.hidden = step === 1 || step === 4;
    next.hidden = step === 4;
    next.querySelector('span').textContent = copy.next;
    next.disabled = false;
    next.style.opacity = '';
    next.style.pointerEvents = '';

    if (step === 2) {
      next.hidden = !connect.handshake;
      if (connect.handshake) next.querySelector('span').textContent = 'Shape the trial';
    }

    const scrollBody = $('.fc-dialog-body');
    if (scrollBody) scrollBody.scrollTop = 0;

    // keep keyboard focus inside the flow when the foot button changes
    const targets = {
      1: '#requestRole',
      2: connect.handshake ? '#connectNext' : '#handshakeButton',
      3: '#trialGoal',
      4: '.fc-done h3',
    };
    const target = $(targets[step]);
    if (target) {
      if (step === 4) target.setAttribute('tabindex', '-1');
      setTimeout(() => {
        if (layers.some((layer) => layer.el === $('#connectModal'))) target.focus({ preventScroll: true });
      }, 130);
    }
  }

  function stepOneValid() {
    const message = $('#requestMessage');
    message.removeAttribute('aria-invalid');
    $('#requestWarning').hidden = true;
    const value = message.value.trim();

    if (value.length < 40) {
      message.setAttribute('aria-invalid', 'true');
      message.focus();
      toast('Add at least 40 characters so the founder has something to answer.');
      return false;
    }
    if (/\b(invest|investor|equity|funding|fundraise|payment|pay me|stake|shares)\b|₹|rupees?/i.test(value)) {
      $('#requestWarning').hidden = false;
      message.setAttribute('aria-invalid', 'true');
      message.focus();
      return false;
    }
    return true;
  }

  function runHandshake() {
    if (connect.handshake) return;
    const stage = $('#handshakeStage');
    const button = $('#handshakeButton');
    const status = $('#handshakeStatus');
    const next = $('#connectNext');
    stage.classList.add('is-shaking');
    button.disabled = true;
    button.textContent = 'Accepting…';
    status.textContent = 'Two lines, moving toward each other.';

    const finish = () => {
      connect.handshake = true;
      button.textContent = 'Accepted by both sides ✓';
      status.textContent = 'Introduction accepted. Contact details are still private.';
      $('#handshakeText').textContent = 'That is the handshake. The next step is a small, time-boxed piece of work.';
      next.hidden = false;
      next.querySelector('span').textContent = 'Shape the trial';
      if (navigator.vibrate) navigator.vibrate(24);
      next.focus({ preventScroll: true });
    };
    if (prefersReduced()) finish();
    else setTimeout(finish, 1150);
  }

  function draftBrief() {
    const goal = $('#trialGoal');
    const deliverable = $('#trialDeliverable');
    const checkins = $('#trialCheckins');
    const end = $('#trialEnd');
    const fields = [goal, deliverable, checkins, end];
    let firstInvalid = null;
    fields.forEach((field) => {
      const empty = !field.value.trim();
      field.toggleAttribute('aria-invalid', empty);
      if (empty && !firstInvalid) firstInvalid = field;
    });
    if (firstInvalid) {
      firstInvalid.focus();
      toast('The brief needs a goal, a deliverable, check-ins and an end.');
      return false;
    }

    const venture = connect.venture;
    connect.brief = {
      goal: goal.value.trim(),
      deliverable: deliverable.value.trim(),
      timebox: $('#trialTimebox').value,
      checkins: checkins.value.trim(),
      end: end.value.trim(),
      venture: venture.name,
      role: $('#requestRole').value,
    };
    $('#trialOutputBody').innerHTML = `
      <dl>
        <dt>GOAL</dt><dd>${esc(connect.brief.goal)}</dd>
        <dt>DELIVERABLE</dt><dd>${esc(connect.brief.deliverable)}</dd>
        <dt>TIME BOX</dt><dd>${esc(connect.brief.timebox)} · check-ins ${esc(connect.brief.checkins)}</dd>
        <dt>AT THE END</dt><dd>${esc(connect.brief.end)}</dd>
        <dt>BOTH SIDES</dt><dd>${esc(venture.name)} · ${esc(connect.brief.role)}</dd>
      </dl>
      <p class="fc-trial-terms">Not employment. Not equity. Not an IP transfer. Written down before the clock starts.</p>`;
    $('#trialOutput').hidden = false;
    $('#trialOutput').scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'nearest' });
    return true;
  }

  function finishFlow() {
    const brief = connect.brief;
    const box = brief ? brief.timebox.replace(/\s*weeks?$/i, '-week') : '';
    $('#doneSummary').textContent = brief
      ? `${brief.venture} · ${brief.role}. A ${box} trial: ${brief.deliverable}.`
      : 'The request is drafted, but not sent.';
    setStep(4);
  }

  function resetFlow() {
    connect.handshake = false;
    connect.brief = null;
    $('#requestMessage').value = '';
    $('#messageCount').textContent = '0 / 400';
    $('#requestWarning').hidden = true;
    $('#trialForm').reset();
    $('#trialTimebox').value = '2 weeks';
    $('#trialOutput').hidden = true;
    $('#trialOutputBody').innerHTML = '';
    $('#copyStatus').textContent = '';
    $('#requestMessage').removeAttribute('aria-invalid');
    ['#trialGoal', '#trialDeliverable', '#trialCheckins', '#trialEnd'].forEach((selector) => $(selector).removeAttribute('aria-invalid'));
    $('#handshakeStage').classList.remove('is-shaking');
    $('#handshakeStatus').textContent = '';
    $('#handshakeButton').disabled = false;
    $('#handshakeButton').hidden = false;
    $('#handshakeButton').textContent = 'Accept introduction ↗';
    $('#handshakeText').textContent = 'Both people accept the introduction. Nothing is shared before that.';
    setStep(1);
  }

  /* ---------------------------------------------------------------- clock UI */

  const CLOCK_STATES = {
    active: {
      status: 'In progress',
      tone: '',
      day: 'Day 9',
      of: 'of 14',
      progress: 0.64,
      checkins: 2,
      desc: 'Day 9 of a 14 day trial. Two of three check-ins done.',
      ends: 'Ends 24 Oct 2026 · reviewed together, then decide',
    },
    notstarted: {
      status: 'Not started',
      tone: 'is-muted',
      day: 'Day 0',
      of: 'of 14',
      progress: 0,
      checkins: 0,
      desc: 'Trial agreed but not started. Zero of fourteen days elapsed.',
      ends: 'Starts when both sides confirm · 14 days',
    },
    overdue: {
      status: 'Overdue',
      tone: 'is-amber',
      day: 'Day 18',
      of: 'of 14',
      progress: 1,
      checkins: 2,
      desc: 'Day 18 of a 14 day trial. Two of three check-ins done. Overdue by four days.',
      ends: 'Was due 24 Oct 2026 · decide whether to close or extend',
    },
    completed: {
      status: 'Completed',
      tone: '',
      day: 'Day 14',
      of: 'of 14',
      progress: 1,
      checkins: 3,
      desc: 'Trial completed on day 14 of 14. Three of three check-ins done.',
      ends: 'Finished 24 Oct 2026 · mutual feedback, then a decision',
    },
    ended: {
      status: 'Ended early',
      tone: 'is-muted',
      day: 'Day 6',
      of: 'of 14',
      progress: 0.43,
      checkins: 1,
      desc: 'Trial ended early on day 6 of 14. One of three check-ins done.',
      ends: 'Closed 16 Oct 2026 · no negative note, both sides agreed',
    },
  };

  const CLOCK_CIRCUMFERENCE = 2 * Math.PI * 96;

  function setTrialState(key) {
    const config = CLOCK_STATES[key];
    if (!config) return;
    const status = $('#trialStatus');
    status.textContent = config.status;
    status.className = `fc-trial-status ${config.tone}`.trim();
    $('#clockDay').textContent = config.day;
    $('#clockProgress').style.strokeDashoffset = String(CLOCK_CIRCUMFERENCE * (1 - config.progress));
    $('#clockProgress').style.stroke = key === 'overdue' ? '#ffca54' : key === 'ended' ? 'rgba(220,225,213,.55)' : '#b7ff3f';
    $('#clockDesc').textContent = config.desc;
    $('#clockCheckins').querySelectorAll('circle').forEach((dot, index) => {
      dot.classList.toggle('is-done', index < config.checkins);
    });
    const metaEnds = $('#clockMetaEnds');
    if (metaEnds) metaEnds.textContent = config.ends;
    $$('.fc-clock-states button').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.trial === key);
      button.setAttribute('aria-pressed', String(button.dataset.trial === key));
    });
  }

  /* ------------------------------------------------------- post a venture */

  function openPost() {
    $('#postForm').reset();
    $('#postForm').querySelectorAll('[aria-invalid]').forEach((field) => field.removeAttribute('aria-invalid'));
    $('#postNote').textContent = 'Reviewed manually during the pilot';
    openLayer($('#postModal'));
    setTimeout(() => $('#postName').focus({ preventScroll: true }), 120);
  }

  function publishVenture() {
    const value = (selector) => $(selector).value.trim();
    const required = ['#postName', '#postProblem', '#postMilestone', '#postRole', '#postArrangement'];
    let firstInvalid = null;
    required.forEach((selector) => {
      const field = $(selector);
      const empty = !field.value.trim();
      field.toggleAttribute('aria-invalid', empty);
      if (empty && !firstInvalid) firstInvalid = field;
    });
    if (firstInvalid) {
      firstInvalid.focus();
      toast('A brief needs a name, a problem, a milestone, a role and what you can offer.');
      return;
    }

    const venture = {
      id: `local-${Date.now()}`,
      name: value('#postName'),
      problem: value('#postProblem'),
      customer: value('#postCustomer') || 'To be confirmed with the first teammate.',
      stage: $('#postStage').value,
      sector: $('#postSector').value,
      location: $('#postLocation').value,
      mode: $('#postMode').value,
      commitment: $('#postHours').value,
      nextMilestone: value('#postMilestone'),
      workThisMonth: value('#postWork') || 'To be scoped together in the first conversation.',
      roles: [{ title: value('#postRole'), skills: 'To be discussed in the first conversation', hours: $('#postHours').value }],
      arrangement: value('#postArrangement'),
      milestones: [
        { label: $('#postStage').value, state: 'checked' },
        { label: 'First users', state: 'claim' },
        { label: 'Evidence', state: 'claim' },
        { label: 'Repeat use', state: 'claim' },
      ],
      evidence: [
        { label: value('#postEvidence') || 'Brief written by the founder', kind: 'claim', note: 'Self-declared, not yet checked' },
        { label: 'Founder identity', kind: 'checked', note: 'Email confirmed for this session' },
      ],
      workingStyle: 'Not written yet. The first conversation decides, and it is written down after.',
      updated: '17 Oct 2026',
      updatedAt: 20261017,
      local: true,
    };

    ventures.unshift(venture);
    closeLayer(layers.find((layer) => layer.el === $('#postModal')));

    Object.assign(state, { view: 'ventures', q: '', role: '', skill: '', stage: '', sector: '', commitment: '', mode: '', location: '', preview: 'live' });
    searchInput.value = '';
    $('#searchClear').hidden = true;
    Object.keys(fieldMap).forEach((id) => ($('#' + id).value = ''));
    selectTab('ventures');
    toast('Draft added locally. It stays self-declared until a person reviews it.');
    setTimeout(() => openVenture(venture.id), prefersReduced() ? 40 : 320);
  }

  /* ----------------------------------------------------------------- report */

  let reportContext = '';

  function openReport(context) {
    reportContext = context || '';
    $('#reportForm').hidden = false;
    $('#reportReceipt').hidden = true;
    $('#reportSubmit').hidden = false;
    $('#reportSubmit').dataset.mode = '';
    $('#reportSubmit').querySelector('span').textContent = 'Send report';
    $('#reportSubmit').querySelector('b').textContent = '↗';
    $('#reportSub').textContent = reportContext
      ? `About: ${reportContext}. A person reads every report.`
      : 'Tell us what happened. A person reads every report.';
    $('#reportDetail').value = '';
    openLayer($('#reportModal'));
  }

  function submitReport() {
    const reason = $('input[name="reason"]:checked').value;
    const labels = {
      impersonation: 'Impersonation or a false identity',
      claims: 'Misleading claims or copied work',
      money: 'An investment offer or payment request',
      harassment: 'Harassment or unsafe behaviour',
      spam: 'Spam',
    };
    const reference = `MDI-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 9000) + 1000)}`;
    $('#reportForm').hidden = true;
    $('#reportReceipt').hidden = false;
    $('#reportReceiptText').textContent = `${labels[reason]} — logged. It is now with a person, not a queue that says "reviewed". Both sides are heard before anything is published.`;
    $('#reportRef').textContent = `REFERENCE ${reference} · UNDER REVIEW`;
    $('#reportSubmit').querySelector('span').textContent = 'Done';
    $('#reportSubmit').querySelector('b').textContent = '✓';
    $('#reportSubmit').dataset.mode = 'done';
    toast('Report received. A person reviews it.');
  }

  /* ------------------------------------------------------- privacy / info UI */

  let infoModal = null;
  function openInfo() {
    if (!infoModal) {
      infoModal = document.createElement('div');
      infoModal.className = 'fc-modal';
      infoModal.id = 'infoModal';
      infoModal.hidden = true;
      infoModal.innerHTML = `
        <div class="fc-modal-backdrop" data-close-info></div>
        <div class="fc-dialog fc-dialog-small" role="dialog" aria-modal="true" aria-labelledby="infoTitle">
          <div class="fc-dialog-head">
            <div class="fc-dialog-head-row">
              <span class="fc-mono">PRIVACY, IN PLAIN LANGUAGE</span>
              <button class="fc-icon-button" type="button" data-close-info aria-label="Close privacy notice">✕</button>
            </div>
            <h2 id="infoTitle">What we collect, and why</h2>
            <p class="fc-dialog-sub">Four fields are required. Everything else is your choice.</p>
          </div>
          <div class="fc-dialog-body">
            <ul class="fc-check-list" style="margin-top:0">
              <li>Email and mobile — to confirm you are a person, and to send a request you asked for.</li>
              <li>Display name and work links — shown to the cohort. Your legal name is never on a card.</li>
              <li>Venture brief and evidence — shown only while you keep it published.</li>
              <li>Messages — readable by both people and by a moderator reviewing a report.</li>
            </ul>
            <p class="fc-trial-terms" style="margin-top:14px">Retention: profile data while your account is open, reports for 12 months, and nothing sold or used for advertising. Export and delete requests are answered within 30 days. Legal review of the DPDP Act and Rules timing is scheduled before public launch.</p>
            <div class="fc-done-actions" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px">
              <button class="fc-ghost-button" type="button" data-export>Export my data</button>
              <button class="fc-ghost-button" type="button" data-delete>Delete my data</button>
            </div>
          </div>
          <div class="fc-dialog-foot">
            <span class="fc-dialog-foot-note">Prototype copy, pending counsel review</span>
            <button class="ghost-button fc-ghost-button" type="button" data-close-info>Close</button>
          </div>
        </div>`;
      document.body.appendChild(infoModal);
      infoModal.addEventListener('click', (event) => {
        if (event.target.closest('[data-close-info]')) closeLayer(layers.find((layer) => layer.el === infoModal));
        if (event.target.closest('[data-export]')) toast('Export queued. In the pilot build it arrives by email within a day.');
        if (event.target.closest('[data-delete]')) toast('Deletion scheduled for 30 days from today, as the notice says.');
      });
    }
    openLayer(infoModal);
  }

  /* --------------------------------------------------------------- listeners */

  // hero draw
  requestAnimationFrame(() => {
    document.body.classList.add('is-drawn');
  });

  // search
  const searchInput = $('#searchInput');
  let searchTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    $('#searchClear').hidden = !searchInput.value;
    searchTimer = setTimeout(() => {
      state.q = searchInput.value;
      state.preview = 'live';
      render();
    }, 110);
  });
  $('#searchClear').addEventListener('click', () => {
    searchInput.value = '';
    $('#searchClear').hidden = true;
    state.q = '';
    state.preview = 'live';
    render();
    searchInput.focus();
  });

  // tabs
  const tabs = $$('#filterBar [role="tab"]');
  function selectTab(view) {
    state.view = view;
    tabs.forEach((tab) => {
      const active = tab.dataset.view === view;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    // stage belongs to ventures only
    $('#stageFilter').disabled = view === 'people';
    $('#stageFilter').closest('.fc-field').style.opacity = view === 'people' ? '0.45' : '';
    state.preview = 'live';
    render();
  }
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => selectTab(tab.dataset.view));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'ArrowRight' ? (tabs.indexOf(tab) + 1) % tabs.length : (tabs.indexOf(tab) - 1 + tabs.length) % tabs.length;
      tabs[next].focus();
      selectTab(tabs[next].dataset.view);
    });
  });

  // filter fields
  const fieldMap = {
    roleFilter: 'role',
    skillFilter: 'skill',
    stageFilter: 'stage',
    sectorFilter: 'sector',
    commitmentFilter: 'commitment',
    modeFilter: 'mode',
    locationFilter: 'location',
  };
  Object.entries(fieldMap).forEach(([id, key]) => {
    $('#' + id).addEventListener('change', (event) => {
      state[key] = event.target.value;
      state.preview = 'live';
      render();
    });
  });

  function clearFilters() {
    state.q = '';
    state.role = '';
    state.skill = '';
    state.stage = '';
    state.sector = '';
    state.commitment = '';
    state.mode = '';
    state.location = '';
    state.preview = 'live';
    searchInput.value = '';
    $('#searchClear').hidden = true;
    Object.keys(fieldMap).forEach((id) => ($('#' + id).value = ''));
    render();
    toast('Filters cleared.');
    searchInput.focus();
  }
  $('#clearFilters').addEventListener('click', clearFilters);

  // filter drawer
  const filterToggle = $('#filterToggle');
  const filterFields = $('#filterFields');
  filterToggle.addEventListener('click', () => {
    const open = filterToggle.getAttribute('aria-expanded') === 'true';
    filterToggle.setAttribute('aria-expanded', String(!open));
    filterFields.hidden = open;
  });

  // legend
  const legendButton = $('#legendButton');
  const legendPanel = $('#legendPanel');
  legendButton.addEventListener('click', () => {
    const open = legendButton.getAttribute('aria-expanded') === 'true';
    legendButton.setAttribute('aria-expanded', String(!open));
    legendPanel.hidden = open;
  });

  // preview states
  const stateButton = $('#stateButton');
  const statePopover = $('#statePopover');
  function setPreview(kind) {
    state.preview = kind;
    $$('.fc-state-popover .is-choice').forEach((button) => button.classList.toggle('is-active', button.dataset.state === kind));
    render();
    statePopover.hidden = true;
    stateButton.setAttribute('aria-expanded', 'false');
  }
  stateButton.addEventListener('click', () => {
    const open = stateButton.getAttribute('aria-expanded') === 'true';
    stateButton.setAttribute('aria-expanded', String(!open));
    statePopover.hidden = open;
  });
  $$('.fc-state-popover .is-choice').forEach((button) => {
    button.addEventListener('click', () => setPreview(button.dataset.state));
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.fc-states-menu')) {
      statePopover.hidden = true;
      stateButton.setAttribute('aria-expanded', 'false');
    }
  });

  // hero + section CTAs
  $('#postVentureButton').addEventListener('click', openPost);
  $('#postSubmit').addEventListener('click', publishVenture);
  $('#postForm').addEventListener('submit', (event) => {
    event.preventDefault();
    publishVenture();
  });
  $('#postForm').addEventListener('input', (event) => {
    if (event.target.matches('input, textarea')) event.target.removeAttribute('aria-invalid');
  });
  $('#requestForm').addEventListener('submit', (event) => event.preventDefault());
  $('#trialForm').addEventListener('submit', (event) => event.preventDefault());
  $('#reportForm').addEventListener('submit', (event) => event.preventDefault());
  $('#completeProfileButton').addEventListener('click', () => openPerson('ananya-r'));
  $('#openTrialButton').addEventListener('click', () => openConnect('campus-split'));

  // nav mobile
  const menuButton = $('#menuButton');
  const mobileMenu = $('#fcMobileMenu');
  const closeMenu = () => {
    if (mobileMenu.hidden) return;
    mobileMenu.hidden = true;
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', 'Open menu');
  };
  menuButton.addEventListener('click', () => {
    const open = menuButton.getAttribute('aria-expanded') === 'true';
    menuButton.setAttribute('aria-expanded', String(!open));
    mobileMenu.hidden = open;
    menuButton.setAttribute('aria-label', open ? 'Open menu' : 'Close menu');
    if (!open) setTimeout(() => mobileMenu.querySelector('a')?.focus({ preventScroll: true }), 40);
  });
  mobileMenu.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeMenu();
  });
  document.addEventListener('click', (event) => {
    if (!mobileMenu.hidden && !event.target.closest('.fc-nav-shell')) closeMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !mobileMenu.hidden) {
      closeMenu();
      menuButton.focus();
    }
  });

  $$('[data-soon]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      toast(`${link.dataset.soon} is part of the pilot build. This prototype covers Discover, briefs, profiles, connect and the trial clock.`);
    });
  });

  $('#profileButton').addEventListener('click', () => openPerson('ananya-r'));

  // delegation inside cards, grids, sheets
  document.addEventListener('click', (event) => {
    const open = event.target.closest('[data-open-venture]');
    if (open) return openVenture(open.dataset.openVenture);
    const person = event.target.closest('[data-open-person]');
    if (person) return openPerson(person.dataset.openPerson);
    const save = event.target.closest('[data-save]');
    if (save) {
      event.preventDefault();
      const id = save.dataset.save;
      const venture = ventures.find((item) => item.id === id);
      if (savedVentures.has(id)) {
        savedVentures.delete(id);
        toast(`${venture.name} removed from saved.`);
      } else {
        savedVentures.add(id);
        toast(`${venture.name} saved. Saved briefs sit in My ventures.`);
      }
      save.setAttribute('aria-pressed', String(savedVentures.has(id)));
      save.textContent = savedVentures.has(id) ? '★' : '☆';
      return;
    }
    const savePanel = event.target.closest('[data-save-panel]');
    if (savePanel) {
      const id = savePanel.dataset.savePanel;
      savedVentures.has(id) ? savedVentures.delete(id) : savedVentures.add(id);
      savePanel.textContent = savedVentures.has(id) ? 'Saved ★' : 'Save ☆';
      savePanel.setAttribute('aria-pressed', String(savedVentures.has(id)));
      toast(savedVentures.has(id) ? 'Brief saved.' : 'Removed from saved.');
      return;
    }
    const report = event.target.closest('[data-report]');
    if (report) {
      event.preventDefault();
      return openReport(report.dataset.report);
    }
    const connectButton = event.target.closest('[data-connect]');
    if (connectButton) return openConnect(connectButton.dataset.connect);
    const askButton = event.target.closest('[data-ask]');
    if (askButton) return openConnect(askButton.dataset.ask, { question: true });
    const conversation = event.target.closest('[data-conversation]');
    if (conversation) {
      const person = people.find((item) => item.id === conversation.dataset.conversation);
      const venture = ventures.find((item) => person && person.interests.includes(item.sector)) || ventures[0];
      return openConnect(venture.id);
    }
    const clear = event.target.closest('[data-clear-filters]');
    if (clear) return clearFilters();
    const retry = event.target.closest('[data-retry]');
    if (retry) {
      state.preview = 'live';
      $$('.fc-state-popover .is-choice').forEach((button) => button.classList.toggle('is-active', button.dataset.state === 'live'));
      render();
      return toast('Reconnected. The cohort is here.');
    }
    const post = event.target.closest('[data-post-venture]');
    if (post) return openPost();
    const closePost = event.target.closest('[data-close-post]');
    if (closePost) return closeLayer(layers.find((layer) => layer.el === $('#postModal')));
    const how = event.target.closest('[data-scroll-how]');
    if (how) return $('#how-it-works').scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth' });
    const closePanel = event.target.closest('[data-close-panel]');
    if (closePanel) return closeLayer(layers.find((layer) => layer.el === $('#detailPanel')));
    const closeConnect = event.target.closest('[data-close-connect]');
    if (closeConnect) return closeLayer(layers.find((layer) => layer.el === $('#connectModal')));
    const closeReport = event.target.closest('[data-close-report]');
    if (closeReport) return closeLayer(layers.find((layer) => layer.el === $('#reportModal')));
  });

  $('#panelScrim').addEventListener('click', () => closeLayer(layers.find((layer) => layer.el === $('#detailPanel'))));

  // visibility select
  document.addEventListener('change', (event) => {
    const select = event.target.closest('[data-visibility]');
    if (!select) return;
    const person = people.find((item) => item.id === select.dataset.visibility);
    if (person) person.visibility = select.value;
    const note = $('#visibilityNote');
    if (note) note.textContent = visibilityNote(select.value);
    toast(`Visibility set to “${select.value}”.`);
  });

  // connect controls
  $('#requestMessage').addEventListener('input', (event) => {
    $('#messageCount').textContent = `${event.target.value.length} / 400`;
    if (event.target.value.trim().length >= 40) event.target.removeAttribute('aria-invalid');
  });

  $('#handshakeButton').addEventListener('click', runHandshake);

  $('#connectNext').addEventListener('click', () => {
    if (connect.step === 1) {
      if (!stepOneValid()) return;
      connect.role = $('#requestRole').value;
      setStep(2);
      const stage = $('#handshakeStage');
      if (stage) setTimeout(() => stage.scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'center' }), 60);
      return;
    }
    if (connect.step === 2) {
      setStep(3);
      return;
    }
    if (connect.step === 3) {
      if ($('#trialOutput').hidden) {
        if (draftBrief()) {
          $('#connectNext').querySelector('span').textContent = 'Looks right';
        }
        return;
      }
      finishFlow();
    }
  });

  $('#connectBack').addEventListener('click', () => {
    if (connect.step === 1) return;
    if (connect.step === 3 && !$('#trialOutput').hidden) {
      $('#trialOutput').hidden = true;
      $('#connectNext').querySelector('span').textContent = 'Draft the brief';
      return;
    }
    setStep(connect.step - 1);
  });

  $('#restartFlow').addEventListener('click', resetFlow);

  // copy brief
  $('#copyBriefButton').addEventListener('click', async () => {
    if (!connect.brief) return;
    const strip = (value) => value.replace(/\s+/g, ' ').trim();
    const text = [
      `TRIAL BRIEF — ${strip(connect.brief.venture)} × ${strip(connect.brief.role)}`,
      `Goal: ${strip(connect.brief.goal)}`,
      `Deliverable: ${strip(connect.brief.deliverable)}`,
      `Time box: ${strip(connect.brief.timebox)}. Check-ins: ${strip(connect.brief.checkins)}.`,
      `At the end: ${strip(connect.brief.end)}`,
      'Not employment, equity or an IP transfer unless agreed separately in writing.',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      $('#copyStatus').textContent = 'Copied.';
    } catch (error) {
      $('#copyStatus').textContent = 'Select the brief and copy it manually.';
    }
  });

  // trial clock
  $$('.fc-clock-states button').forEach((button) => {
    button.addEventListener('click', () => setTrialState(button.dataset.trial));
  });

  // report
  $('#openReportButton').addEventListener('click', () => openReport('Safety and reporting'));
  $('#footerReport').addEventListener('click', (event) => {
    event.preventDefault();
    openReport('');
  });
  $('#reportSubmit').addEventListener('click', () => {
    if ($('#reportSubmit').dataset.mode === 'done') {
      closeLayer(layers.find((layer) => layer.el === $('#reportModal')));
      $('#reportSubmit').dataset.mode = '';
      return;
    }
    submitReport();
  });
  $('#privacyLink').addEventListener('click', (event) => {
    event.preventDefault();
    openInfo();
  });
  $('#contactLink').addEventListener('click', (event) => {
    event.preventDefault();
    toast('Contact details are being confirmed before the pilot. Reports reach the team today.');
  });

  // cursor orb, light touch
  const cursor = $('.cursor-orb');
  if (cursor && !prefersReduced() && window.matchMedia('(pointer:fine)').matches) {
    window.addEventListener('pointermove', (event) => {
      cursor.style.left = `${event.clientX}px`;
      cursor.style.top = `${event.clientY}px`;
    }, { passive: true });
    document.addEventListener('pointerover', (event) => {
      const interactive = event.target.closest('a, button, input, select, textarea');
      cursor.style.width = interactive ? '22px' : '11px';
      cursor.style.height = interactive ? '22px' : '11px';
    });
  } else if (cursor) {
    cursor.style.display = 'none';
  }

  // on wider screens the filter fields are open by default
  const wideQuery = window.matchMedia('(min-width: 861px)');
  const syncFilterDrawer = () => {
    if (wideQuery.matches) {
      filterFields.hidden = false;
      filterToggle.setAttribute('aria-expanded', 'true');
    }
  };
  syncFilterDrawer();
  if (wideQuery.addEventListener) wideQuery.addEventListener('change', syncFilterDrawer);

  // Escape closes the state popover before it reaches a layer
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !statePopover.hidden) {
      statePopover.hidden = true;
      stateButton.setAttribute('aria-expanded', 'false');
      stateButton.focus();
    }
  });

  // init
  updateCounts();
  setTrialState('active');
  render();
  motionQuery.addEventListener('change', () => {
    if (cursor) cursor.style.display = prefersReduced() ? 'none' : '';
  });
})();
