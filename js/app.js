import { openProjectForm, isWizardOpen, handleWizardPopState } from './project-form.js';
import { sb } from './supabase-client.js';
import { residentialProjectsPage, commercialProjectsPage, featuredBadge } from './residential-projects.js';
import { PROJECT_KINDS, KIND_KEYS, projectKind, queryAllKinds, localityEmbed, kindPill } from './project-kinds.js';
import { attachProjectThumbs, projectThumbHtml, bindThumbFallbacks } from './project-thumbs.js';
import { attachListFilters, dateRangeOptions } from './list-filters.js';
import { openEntityForm, confirmDeleteEntity } from './entity-form.js';
import { enhanceSelects } from './custom-select.js';
import {
  escapeHtml, pill, fmtPrice, fmtDate, fmtTime, fmtDateTime, timeAgo, count, initials,
  pageHead, tablePanel, emptyRow, icon, rowActions, bindStubs, toast, customConfirm,
  confirmArchiveProject, chooseProjectKind, safeUrl
} from './utils.js';
import { archivePage } from './archive.js';
import { reportsPage } from './reports.js';
import { analyticsPage } from './analytics.js';
import { rentalsPage, pendingRentalCount } from './rentals.js';
import { rentalEnquiriesPage, newRentalEnquiryCount } from './rental-enquiries.js';
import { bindLiveTile } from './live-visitors.js';
import { signedInWithEmailCode } from './session-check.js';
import { sessionExpiredReason, startSessionTimeout, clearActivity } from './session-timeout.js';
import { adminsPage } from './admins.js';
import { testimonialsPage } from './testimonials.js';
import { profilePage as renderProfile } from './profile.js';
import { blogPage } from './blog.js';
import { newsletterPage } from './newsletter.js';
import { settingsPage } from './settings.js';

const $ = s => document.querySelector(s);
const content = $('#content');

let currentUser = null;
let currentSession = null;
let currentRoles = [];
let isSuperAdmin = false;

// Wraps the shared bindStubs() with this app's edit-project wiring — used by every page
// rendered here that can show project rows (Dashboard's "Recent Projects" table, etc.);
// the project lists themselves live in residential-projects.js and do their own. Each row
// carries its kind, so edits open the right wizard and archives hit the right table.
function bindPageStubs() {
  bindStubs(content, {
    onEditProject: (id, kind) => openProjectForm(content, currentUser, id, () => navigate(projectKind(kind).routeBase), undefined, kind),
    onDeleteProject: (id, name, kind) => confirmArchiveProject(id, name, currentUser.id, () => dashboardPage(), kind)
  });
}

// "Add Project" entry points shared by both kinds ask which kind first.
async function addProjectFlow(prefill, exitPage) {
  const kind = await chooseProjectKind();
  if (!kind) return;
  if (prefill) openProjectForm(content, currentUser, null, () => navigate(exitPage || kind), prefill, kind);
  else navigate(kind, { openAdd: true });
}

/* ---------------- auth guard ---------------- */

// Signs out (never waiting more than 4s on the network) and returns to the login page, which
// explains why when `reason` is 'idle' (1 hour inactive) or 'max' (12-hour limit).
async function endSession(reason) {
  clearActivity();
  await Promise.race([sb.auth.signOut({ scope: 'local' }).catch(() => {}), new Promise(r => setTimeout(r, 4000))]);
  location.replace(reason ? `./login.html?signed_out=${reason}` : './login.html');
}

async function guard() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { location.replace('./login.html'); return false; }
  // Admin sign-in ends with the emailed code (login.html); a session from the password alone
  // isn't accepted here.
  if (!signedInWithEmailCode(session)) { await endSession(); return false; }
  // 1 hour idle / 12 hours since sign-in (js/session-timeout.js), checked again on every open.
  const expired = sessionExpiredReason(session);
  if (expired) { await endSession(expired); return false; }
  currentSession = session;

  const { data: roles, error } = await sb.from('user_roles').select('role').eq('user_id', session.user.id);
  if (error) { console.error(error); }
  const roleList = (roles || []).map(r => r.role);
  const allowed = roleList.some(r => ['super_admin', 'admin', 'editor', 'agent', 'moderator'].includes(r));
  if (!allowed) { await sb.auth.signOut(); location.replace('./login.html'); return false; }

  currentUser = session.user;
  currentRoles = roleList;
  isSuperAdmin = roleList.includes('super_admin');

  const label = session.user.email || 'Admin';
  $('#user-name').textContent = label;
  const roleLabel = isSuperAdmin ? 'super admin' : roleList.includes('admin') ? 'admin' : (roleList[0] || 'admin');
  $('#user-role').textContent = roleLabel.toUpperCase();
  $('#user-avatar').textContent = initials(label);
  // Show the admin's own name (Profile → Edit profile) instead of the email once it's known.
  sb.from('profiles').select('full_name').eq('id', session.user.id).maybeSingle().then(({ data }) => {
    if (!data?.full_name) return;
    $('#user-name').textContent = data.full_name;
    $('#user-avatar').textContent = initials(data.full_name);
  }, () => {});
  $('#sb-admins-section').hidden = !isSuperAdmin;
  $('#sb-admins-nav').hidden = !isSuperAdmin;
  $('#sb-archive-item').hidden = !isSuperAdmin;
  return true;
}

/* ---------------- build label ---------------- */

// Which build is live (stamped by scripts/stamp-build.sh) — lets anyone confirm at a glance
// that staging is running the latest deploy rather than a cached copy.
const buildEl = document.getElementById('sb-build');
if (buildEl) buildEl.textContent = `Build ${document.querySelector('meta[name="build"]')?.content || 'unknown'}`;

/* ---------------- sidebar counts ---------------- */

async function loadSidebarCounts() {
  const T = k => PROJECT_KINDS[k].tables;
  const sum = arr => arr.reduce((a, b) => a + b, 0);
  const [residential, commercial, enquiriesByKind, moderationByKind, rentalsPending, rentalEnquiriesNew] = await Promise.all([
    count(T('residential').project, q => q.is('deleted_at', null).eq('moderation_status', 'published')),
    count(T('commercial').project, q => q.is('deleted_at', null).eq('moderation_status', 'published')),
    Promise.all(KIND_KEYS.map(k => count(T(k).enquiries, q => q.in('status', ['new', 'contacted', 'follow_up'])))),
    Promise.all(KIND_KEYS.map(k => count(T(k).project, q => q.is('deleted_at', null).in('moderation_status', ['pending_verification', 'under_review', 'changes_required', 'resubmitted'])))),
    pendingRentalCount(),
    newRentalEnquiryCount()
  ]);
  const enquiriesOpen = sum(enquiriesByKind);
  const moderationPending = sum(moderationByKind);
  $('#count-residential').textContent = residential;
  $('#count-commercial').textContent = commercial;
  $('#count-enquiries').textContent = enquiriesOpen;
  $('#count-moderation').textContent = moderationPending;
  $('#count-rentals').textContent = rentalsPending;
  $('#count-rental-enquiries').textContent = rentalEnquiriesNew;
  $('#notif-dot').hidden = moderationPending + rentalsPending === 0;
}

/* ---------------- chart helpers ---------------- */

function smoothPath(ys, x0 = 44, dx = 90) {
  const pts = ys.map((y, i) => [x0 + dx * i, y]);
  let d = `M${pts[0][0]},${pts[0][1]} C${pts[0][0] + dx / 2},${pts[0][1]} ${pts[1][0] - dx / 2},${pts[1][1]} ${pts[1][0]},${pts[1][1]}`;
  for (let i = 2; i < pts.length; i++) {
    d += ` S${pts[i][0] - dx / 2},${pts[i][1]} ${pts[i][0]},${pts[i][1]}`;
  }
  return d;
}

const CHART_POINTS = 6;

// Turns a period-select label into an ordered list of { end: Date, label: string } points —
// the chart always shows CHART_POINTS evenly-spaced samples across the chosen range, each
// plotting the cumulative project count as of that moment. The date-math and label format
// scale with the range so "Today" reads in hours while "Last 5 Years" reads in years.
function periodBuckets(period) {
  const now = new Date();
  let start, end = now;
  switch (period) {
    case 'Today': start = new Date(now.getFullYear(), now.getMonth(), now.getDate()); break;
    case 'Yesterday':
      end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
      break;
    case 'Last Week': start = new Date(now - 7 * 86400000); break;
    case 'Last 15 Days': start = new Date(now - 15 * 86400000); break;
    case 'Last 30 Days': start = new Date(now - 30 * 86400000); break;
    case 'Last 3 Months': start = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate()); break;
    case 'Last 1 Year': start = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()); break;
    case 'Last 3 Years': start = new Date(now.getFullYear() - 3, now.getMonth(), now.getDate()); break;
    case 'Last 5 Years': start = new Date(now.getFullYear() - 5, now.getMonth(), now.getDate()); break;
    case 'Last 6 Months':
    default: start = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate());
  }

  const spanMs = end - start;
  const fmt = spanMs <= 2 * 86400000
    ? (d) => d.toLocaleTimeString('en-IN', { hour: 'numeric' })
    : spanMs <= 400 * 86400000
      ? (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
      : (d) => d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });

  const points = [];
  for (let i = 0; i < CHART_POINTS; i++) {
    const t = new Date(start.getTime() + (spanMs * (i + 1)) / CHART_POINTS);
    points.push({ end: t, label: fmt(t) });
  }
  return points;
}

function buildOverviewChart(residentialSeries, commercialSeries, labels) {
  const n = residentialSeries.length;
  const dx = n > 1 ? (494 - 44) / (n - 1) : 0;
  const x = i => 44 + i * dx;

  const maxVal = Math.max(1, ...residentialSeries, ...commercialSeries);
  const niceMax = Math.max(10, Math.ceil((maxVal * 1.15) / 5) * 5);
  const y = v => 160 - (v / niceMax) * 140;

  const rYs = residentialSeries.map(y);
  const cYs = commercialSeries.map(y);
  const rPath = smoothPath(rYs, 44, dx);
  const cPath = smoothPath(cYs, 44, dx);
  const areaPath = `${rPath} L${x(n - 1)},160 L44,160 Z`;
  const lastR = residentialSeries[n - 1];
  const lastC = commercialSeries[n - 1];

  const dotsR = residentialSeries.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="${i === n - 1 ? 5 : 4}" stroke="#fff" stroke-width="2"/>`).join('');
  const dotsC = commercialSeries.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="${i === n - 1 ? 4 : 3.5}" stroke="#fff" stroke-width="2"/>`).join('');
  const labelText = labels.map((l, i) => `<text x="${x(i)}" y="180">${escapeHtml(l)}</text>`).join('');

  const g0 = niceMax, g1 = niceMax * 0.75, g2 = niceMax * 0.5, g3 = niceMax * 0.25;

  return `<svg viewBox="0 0 500 190" width="100%" height="190">
    <defs>
      <linearGradient id="fillGreen" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#046b5e" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#046b5e" stop-opacity="0"/>
      </linearGradient>
      <filter id="lineShadow" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#046b5e" flood-opacity="0.35"/>
      </filter>
    </defs>
    <g stroke="#eef3f2" stroke-width="1">
      <line x1="34" y1="20" x2="500" y2="20"/><line x1="34" y1="55" x2="500" y2="55"/>
      <line x1="34" y1="90" x2="500" y2="90"/><line x1="34" y1="125" x2="500" y2="125"/>
      <line x1="34" y1="160" x2="500" y2="160"/>
    </g>
    <g font-size="10" fill="#9fb0af" font-family="Inter" text-anchor="end">
      <text x="28" y="23">${Math.round(g0)}</text><text x="28" y="58">${Math.round(g1)}</text>
      <text x="28" y="93">${Math.round(g2)}</text><text x="28" y="128">${Math.round(g3)}</text><text x="28" y="163">0</text>
    </g>
    <path d="${areaPath}" fill="url(#fillGreen)"/>
    <path d="${rPath}" fill="none" stroke="#046b5e" stroke-width="3" stroke-linecap="round" filter="url(#lineShadow)"/>
    <path d="${cPath}" fill="none" stroke="#f0ab1c" stroke-width="2.5" stroke-linecap="round"/>
    <g fill="#046b5e">${dotsR}</g>
    <g fill="#f0ab1c">${dotsC}</g>
    <g font-size="9.5" font-weight="700" fill="#046b5e"><text x="${x(n - 1)}" y="${y(lastR) - 8}" text-anchor="end">${lastR}</text></g>
    <g font-size="9.5" font-weight="700" fill="#b7791f"><text x="${x(n - 1)}" y="${y(lastC) - 8}" text-anchor="end">${lastC}</text></g>
    <g font-size="10.5" fill="#6b7f85" font-family="Inter">${labelText}</g>
  </svg>`;
}

async function loadOverviewChart(period) {
  const buckets = periodBuckets(period);
  // Published, non-archived listings as of each bucket's end time — matches what "Residential"
  // means everywhere else on this dashboard (the sidebar count, the Moderation Status donut),
  // not every project regardless of draft/archived state. A flat line is correct, not a bug:
  // it means no project was newly published within that window, which for "Today" on a
  // catalog that hasn't changed today is the honest answer.
  const series = table => Promise.all(buckets.map(b => count(table, q =>
    q.is('deleted_at', null).eq('moderation_status', 'published').lte('published_at', b.end.toISOString()))));
  const [residentialSeries, commercialSeries] = await Promise.all([
    series(PROJECT_KINDS.residential.tables.project), series(PROJECT_KINDS.commercial.tables.project)
  ]);
  return buildOverviewChart(residentialSeries, commercialSeries, buckets.map(b => b.label));
}

function donut(segments, centerValue, centerLabel, size) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  let bg;
  if (total === 0) {
    bg = 'var(--line)';
  } else {
    let acc = 0;
    const stops = segments.map(seg => {
      const start = (acc / total) * 360;
      acc += seg.value;
      const end = (acc / total) * 360;
      return `${seg.color} ${start.toFixed(1)}deg ${end.toFixed(1)}deg`;
    });
    bg = `conic-gradient(${stops.join(',')})`;
  }
  const cls = size === 'sm' ? ' stacked' : '';
  return `<div class="donut-wrap${cls}">
    <div class="donut" style="background:${bg}"><div class="donut-center"><strong>${centerValue}</strong><span>${centerLabel}</span></div></div>
    <div class="donut-legend">
      ${segments.map(seg => `<div class="donut-legend-item"><i class="legend-dot" style="background:${seg.color}"></i>${escapeHtml(seg.label)}<b>${seg.text ?? seg.value}</b></div>`).join('')}
    </div>
  </div>`;
}

/* ---------------- Dashboard ---------------- */

async function dashboardPage() {
  content.innerHTML = `<div class="empty">Loading dashboard…</div>`;

  const MOD_STATUSES = ['published', 'under_review', 'pending_verification', 'changes_required', 'draft'];

  // Every project/enquiry figure below covers both kinds — a count per kind's table, summed.
  const sumKinds = (tableKey, modifier) => Promise.all(KIND_KEYS.map(k => count(PROJECT_KINDS[k].tables[tableKey], modifier))).then(ns => ns.reduce((a, b) => a + b, 0));
  const newestFirst = (rows, col, n) => rows.sort((a, b) => new Date(b[col]) - new Date(a[col])).slice(0, n);

  const [
    residentialTotal, commercialTotal, developersTotal, agentsTotal, agentsVerified,
    enquiriesTotal, enquiriesNew, citiesTotal, localitiesTotal,
    pendingModeration, [published, underReview, pendingVerification, changesRequired, draft], residentialDrafts,
    recentProjects, recentEnquiries, recentHistory
  ] = await Promise.all([
    count(PROJECT_KINDS.residential.tables.project, q => q.is('deleted_at', null)),
    count(PROJECT_KINDS.commercial.tables.project, q => q.is('deleted_at', null)),
    count('developers'),
    count('agents'),
    count('agents', q => q.eq('verified', true)),
    sumKinds('enquiries'),
    sumKinds('enquiries', q => q.eq('status', 'new')),
    count('cities'),
    count('localities'),
    sumKinds('project', q => q.is('deleted_at', null).in('moderation_status', ['pending_verification', 'under_review', 'changes_required', 'resubmitted'])),
    Promise.all(MOD_STATUSES.map(s => sumKinds('project', q => q.is('deleted_at', null).eq('moderation_status', s)))),
    count(PROJECT_KINDS.residential.tables.project, q => q.is('deleted_at', null).eq('moderation_status', 'draft')),
    queryAllKinds(K => sb.from(K.tables.project).select(`id,project_code,project_name,project_type,status,moderation_status,starting_price,price_on_request,updated_at,is_featured,featured_until,cities(name),${localityEmbed(K.key)}`).is('deleted_at', null).order('updated_at', { ascending: false }).limit(4)),
    queryAllKinds(K => sb.from(K.tables.enquiries).select(`id,contact_person,phone,enquiry_type,status,created_at,project:${K.tables.project}(project_name)`).order('created_at', { ascending: false }).limit(4)),
    queryAllKinds(K => sb.from(K.tables.history).select(`id,to_status,action,changed_at,project:${K.tables.project}(project_name)`).order('changed_at', { ascending: false }).limit(5))
  ]);
  recentProjects.data = newestFirst(recentProjects.data, 'updated_at', 4);
  await attachProjectThumbs(recentProjects.data);
  recentEnquiries.data = newestFirst(recentEnquiries.data, 'created_at', 4);
  recentHistory.data = newestFirst(recentHistory.data, 'changed_at', 5);

  const chartHtml = await loadOverviewChart('Last 6 Months');
  const totalProjects = residentialTotal + commercialTotal;
  const pct = n => (totalProjects ? ' · ' + Math.round(n / totalProjects * 100) + '%' : '');
  const now2 = new Date();

  content.innerHTML = `
    <div class="welcome">
      <div><h1>Welcome, ${escapeHtml((currentUser.email || 'Admin').split('@')[0])}!</h1><p>Here's what's happening on Keys99 today.</p></div>
      <div class="welcome-date"><strong>${now2.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}</strong>${now2.toLocaleDateString('en-IN', { weekday: 'long' })}, ${now2.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
    </div>

    <div class="kpi-row">
      <div class="kpi kpi-link kpi-live" data-nav="analytics" id="kpi-live"><span class="kpi-icon green"><span class="live-dot" aria-hidden="true"></span></span><div class="value">–</div><div class="label">Live Visitors</div><div class="trend"><span>Connecting…</span></div></div>
      <div class="kpi kpi-link" data-nav="residential"><span class="kpi-icon green">${icon('home', 17)}</span><div class="value">${residentialTotal}</div><div class="label">Residential Projects</div><div class="trend"><span>All time</span></div></div>
      <div class="kpi kpi-link" data-nav="commercial"><span class="kpi-icon blue">${icon('building', 17)}</span><div class="value">${commercialTotal}</div><div class="label">Commercial Projects</div><div class="trend"><span>All time</span></div></div>
      <div class="kpi kpi-link" data-nav="developers"><span class="kpi-icon teal">${icon('developer', 17)}</span><div class="value">${developersTotal}</div><div class="label">Developers</div><div class="trend"><span>All time</span></div></div>
      <div class="kpi kpi-link" data-nav="agents"><span class="kpi-icon purple">${icon('agent', 17)}</span><div class="value">${agentsTotal}</div><div class="label">Agents</div><div class="trend">${agentsVerified} <span>verified</span></div></div>
      <div class="kpi kpi-link" data-nav="moderation"><span class="kpi-icon warn">${icon('clock', 17)}</span><div class="value">${pendingModeration}</div><div class="label">Pending Moderation</div><div class="trend flat">Needs <span>review</span></div></div>
      <div class="kpi kpi-link" data-nav="enquiries"><span class="kpi-icon gold">${icon('mail', 17)}</span><div class="value">${enquiriesTotal}</div><div class="label">Enquiries</div><div class="trend">${enquiriesNew} <span>new</span></div></div>
      <div class="kpi kpi-link" data-nav="${residentialDrafts || draft === 0 ? 'residential' : 'commercial'}" data-filter="draft"><span class="kpi-icon muted">${icon('edit', 17)}</span><div class="value">${draft}</div><div class="label">Draft Projects</div><div class="trend flat"><span>Continue editing</span></div></div>
      <div class="kpi kpi-link" data-nav="cities"><span class="kpi-icon pink">${icon('pin', 17)}</span><div class="value">${citiesTotal}</div><div class="label">Cities</div><div class="trend"><span>Coverage areas</span></div></div>
      <div class="kpi kpi-link" data-nav="cities"><span class="kpi-icon cyan">${icon('layers', 17)}</span><div class="value">${localitiesTotal}</div><div class="label">Localities</div><div class="trend"><span>All cities</span></div></div>
    </div>

    <div class="body-grid">
      <div class="left-col">
        <div class="chart-row">
          <div class="panel chart-panel">
            <div class="panel-head">
              <h2>Project Listings Overview</h2>
              <div class="period-select">
                <select id="period-select">
                  <option>Today</option><option>Yesterday</option><option>Last Week</option>
                  <option>Last 15 Days</option><option>Last 30 Days</option><option>Last 3 Months</option>
                  <option selected>Last 6 Months</option><option>Last 1 Year</option>
                  <option>Last 3 Years</option><option>Last 5 Years</option>
                </select>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
              </div>
            </div>
            <div class="chart-legend"><span><i class="legend-dot" style="background:var(--green)"></i>Residential</span><span><i class="legend-dot" style="background:var(--gold)"></i>Commercial</span></div>
            <div class="chart-body" id="chart-body">${chartHtml}</div>
          </div>

          <div class="panel donut-panel">
            <div class="panel-head"><h2>Project Mix</h2></div>
            ${donut(
              [{ label: 'Residential', value: residentialTotal, color: 'var(--green)', text: `${residentialTotal}${pct(residentialTotal)}` },
               { label: 'Commercial', value: commercialTotal, color: 'var(--gold)', text: `${commercialTotal}${pct(commercialTotal)}` }],
              totalProjects, 'TOTAL', 'sm'
            )}
          </div>

          <div class="panel donut-panel">
            <div class="panel-head"><h2>Moderation Status</h2></div>
            ${donut(
              [{ label: 'Published', value: published, color: 'var(--green)' },
               { label: 'Under Review', value: underReview, color: 'var(--blue)' },
               { label: 'Pending', value: pendingVerification, color: 'var(--gold)' },
               { label: 'Changes Req.', value: changesRequired, color: 'var(--rose)' },
               { label: 'Draft', value: draft, color: 'var(--muted)' }],
              totalProjects, 'PROJECTS', 'sm'
            )}
          </div>
        </div>

        <div class="dash-tabs" id="dash-tabs">
          <button class="dash-tab active" data-tab="projects">Projects</button>
          <button class="dash-tab" data-tab="enquiries">Enquiries</button>
          <button class="dash-tab" data-tab="activity">Activity</button>
        </div>

        <div class="panel dash-tab-panel active" data-tab-panel="projects">
          <div class="panel-head"><h2>Recent Projects</h2><button class="panel-link" data-nav="residential">View All →</button></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Project</th><th>Type</th><th>Location</th><th>Starting Price</th><th>Status</th><th>Moderation</th><th>Actions</th></tr></thead>
            <tbody>${(recentProjects.data || []).length ? recentProjects.data.map(p => `
              <tr>
                <td><div class="proj-cell"><span class="proj-thumb">${projectThumbHtml(p._thumb, p._kind === 'commercial' ? 'building' : 'home')}</span><div><div class="proj-name">${escapeHtml(p.project_name)}${featuredBadge(p)}</div><div class="proj-code">${escapeHtml(p.project_code)}</div></div></div></td>
                <td>${kindPill(p._kind)} ${escapeHtml((p.project_type || '—').replace(/_/g, ' '))}</td>
                <td>${escapeHtml(p.localities?.name || '—')}${p.cities?.name ? ', ' + escapeHtml(p.cities.name) : ''}</td>
                <td>${fmtPrice(p.starting_price, p.price_on_request)}</td>
                <td>${escapeHtml((p.status || '—').replace(/_/g, ' '))}</td>
                <td>${pill(p.moderation_status)}</td>
                <td>${rowActions('project', p.id, p.project_name, isSuperAdmin, p._kind)}</td>
              </tr>`).join('') : emptyRow(7, 'No projects yet.')}
            </tbody>
          </table></div>
        </div>

        <div class="panel dash-tab-panel" data-tab-panel="enquiries">
          <div class="panel-head"><h2>Recent Enquiries</h2><button class="panel-link" data-nav="enquiries">View All →</button></div>
          <div class="table-wrap"><table>
            <thead><tr><th>Name</th><th>Phone</th><th>Project</th><th>Type</th><th>Received</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${(recentEnquiries.data || []).length ? recentEnquiries.data.map(e => `
              <tr>
                <td>${escapeHtml(e.contact_person)}</td><td>${escapeHtml(e.phone)}</td>
                <td>${escapeHtml(e.project?.project_name || '—')}</td>
                <td>${escapeHtml((e.enquiry_type || '—').replace(/_/g, ' '))}</td>
                <td class="enq-when"><span>${fmtDate(e.created_at)}</span><small>${escapeHtml(fmtTime(e.created_at))}</small></td><td>${pill(e.status)}</td>
                <td><button class="icon-btn" data-stub="view">${icon('eye', 13)}</button></td>
              </tr>`).join('') : emptyRow(7, 'No enquiries yet.')}
            </tbody>
          </table></div>
        </div>
      </div>

      <div class="right-col">
        <div class="panel dash-tab-panel" data-tab-panel="activity">
          <div class="panel-head"><h2>Recent Activity</h2></div>
          <div class="activity">
            ${buildActivity(recentHistory.data, recentEnquiries.data)}
          </div>
        </div>
      </div>
    </div>
  `;

  bindThumbFallbacks(content);
  enhanceSelects(content);
  content.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => navigate(b.dataset.nav, { filter: b.dataset.filter })));
  bindLiveTile(content.querySelector('#kpi-live'));
  content.querySelectorAll('.dash-tab').forEach(btn => btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    content.querySelectorAll('.dash-tab').forEach(b => b.classList.toggle('active', b === btn));
    content.querySelectorAll('.dash-tab-panel').forEach(p => p.classList.toggle('active', p.dataset.tabPanel === tab));
  }));
  $('#period-select')?.addEventListener('change', async (e) => {
    const chartBody = $('#chart-body');
    const trigger = e.target.closest('.cs-wrap')?.querySelector('.cs-trigger');
    e.target.disabled = true;
    if (trigger) trigger.disabled = true;
    chartBody.innerHTML = `<div class="empty">Loading…</div>`;
    chartBody.innerHTML = await loadOverviewChart(e.target.value);
    e.target.disabled = false;
    if (trigger) trigger.disabled = false;
  });
  bindPageStubs();
}

function buildActivity(historyRows, enquiryRows) {
  const items = [];
  (historyRows || []).forEach(h => items.push({
    time: h.changed_at,
    text: `<b>${escapeHtml(h.project?.project_name || 'A project')}</b> moved to ${escapeHtml((h.to_status || '').replace(/_/g, ' '))}`,
    color: h.to_status === 'changes_required' ? 'var(--danger)' : h.to_status === 'under_review' ? 'var(--warn)' : 'var(--green)'
  }));
  (enquiryRows || []).forEach(e => items.push({
    time: e.created_at,
    text: `<b>${escapeHtml(e.contact_person)}</b> submitted enquiry for <b>${escapeHtml(e.project?.project_name || 'a project')}</b>`,
    color: 'var(--green)'
  }));
  items.sort((a, b) => new Date(b.time) - new Date(a.time));
  const top = items.slice(0, 5);
  if (!top.length) return `<div class="empty">No activity yet.</div>`;
  return top.map(i => `<div class="activity-item"><span class="activity-dot" style="background:${i.color}"></span><div><div class="activity-text">${i.text}</div><div class="activity-time">${timeAgo(i.time)}</div></div></div>`).join('');
}

/* ---------------- Developers ---------------- */

// Name cell with the record's image (developer logo, city photo, agent / RM photo), or its
// initials when there's none.
function nameWithImage(name, url, shape) {
  const initials = String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase();
  const img = url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<div class="name-img"><span class="name-img-pic ${shape}">${escapeHtml(initials)}${img}</span><strong>${escapeHtml(name || '—')}</strong></div>`;
}

async function developersPage() {
  content.innerHTML = pageHead('Developers', 'Builder and developer master data') + `<div class="empty">Loading…</div>`;
  const { data, error } = await sb.from('developers').select('id,name,logo_url,rera_id,contact_email,contact_phone,verified,status,created_at').order('created_at', { ascending: false }).limit(200);

  const toolbar = `<div class="toolbar"><button class="btn-primary" id="add-developer">+ Add Developer</button></div>`;
  const rows = error
    ? emptyRow(6, error.message)
    : (data.length ? data.map(d => `
      <tr>
        <td>${nameWithImage(d.name, d.logo_url, 'logo')}</td>
        <td>${escapeHtml(d.rera_id || '—')}</td>
        <td>${escapeHtml(d.contact_email || '—')}</td>
        <td>${escapeHtml(d.contact_phone || '—')}</td>
        <td>${d.verified ? pill('verified') : pill('unverified')}</td>
        <td>${rowActions('developer', d.id)}</td>
      </tr>`).join('') : emptyRow(6, 'No developers added yet.'));

  content.innerHTML = pageHead('Developers', 'Builder and developer master data') +
    tablePanel('All Developers', toolbar, ['Name', 'RERA ID', 'Email', 'Phone', 'Verified', 'Actions'], rows);

  if (!error) attachListFilters({
    panel: content.querySelector('.panel'), items: data, rows: [...content.querySelectorAll('tbody tr')],
    stateKey: 'developers', title: 'Filter Developers', noun: ['developer', 'developers'],
    searchText: d => [d.name, d.rera_id, d.contact_email, d.contact_phone].filter(Boolean).join(' '),
    searchPlaceholder: 'Search developers',
    filters: [
      { key: 'verified', label: 'Verification', get: d => d.verified ? 'verified' : 'unverified' },
      { key: 'status', label: 'Status', get: d => d.status },
      { key: 'rera', label: 'RERA ID', get: d => d.rera_id ? 'yes' : 'no', labels: { yes: 'Has RERA ID', no: 'No RERA ID' } },
      { key: 'added', label: 'Added', options: dateRangeOptions(d => d.created_at) }
    ]
  });

  $('#add-developer')?.addEventListener('click', () => openDeveloperForm(null));
  content.querySelectorAll('[data-add-project-for]').forEach(btn => {
    btn.addEventListener('click', () => addProjectFlow({ developer_id: btn.dataset.addProjectFor }, 'developers'));
  });
  bindStubs(content, {
    onEditEntity: (kind, id) => kind === 'developer' && openDeveloperForm(id),
    onDeleteEntity: (kind, id) => kind === 'developer' && confirmDeleteEntity('developers', id, 'this developer', developersPage)
  });
}

const DEVELOPER_FIELDS = [
  { key: 'name', label: 'Developer Name', req: true, full: true },
  { key: 'logo_url', label: 'Developer Logo', type: 'image', folder: 'developers', shape: 'logo', cta: 'Upload logo', hint: 'Square or wide logo on a plain background · auto-compressed to WebP (max 100 KB)' },
  { key: 'rera_id', label: 'RERA ID' },
  { key: 'website', label: 'Website', type: 'url' },
  { key: 'contact_email', label: 'Contact Email', type: 'email' },
  { key: 'contact_phone', label: 'Contact Phone', type: 'tel' },
  { key: 'description', label: 'Description', type: 'textarea', full: true },
  { key: 'status', label: 'Status', type: 'select', options: [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }], default: 'active' },
  { key: 'verified', label: 'Verified developer', type: 'checkbox', full: true }
];

function openDeveloperForm(id) {
  openEntityForm({
    title: id ? 'Edit Developer' : 'Add Developer',
    table: 'developers',
    fields: DEVELOPER_FIELDS,
    existingId: id,
    onSaved: developersPage
  });
}

/* ---------------- Cities & Localities ---------------- */

async function citiesPage() {
  content.innerHTML = pageHead('Cities & Localities', 'Coverage areas for project listings') + `<div class="empty">Loading…</div>`;
  const { data, error } = await sb.from('cities').select('id,name,state,is_active,city_image,localities(id)').order('name', { ascending: true }).limit(200);

  const toolbar = `<div class="toolbar"><button class="btn-primary" id="add-city">+ Add City</button></div>`;
  const rows = error
    ? emptyRow(5, error.message)
    : (data.length ? data.map(c => `
      <tr>
        <td>${nameWithImage(c.name, c.city_image, 'wide')}</td>
        <td>${escapeHtml(c.state || '—')}</td>
        <td><button class="link-btn" data-localities="${c.id}">${(c.localities || []).length} localities</button></td>
        <td>${c.is_active ? pill('active') : pill('inactive')}</td>
        <td>${rowActions('city', c.id)}</td>
      </tr>`).join('') : emptyRow(5, 'No cities added yet.'));

  content.innerHTML = pageHead('Cities & Localities', 'Coverage areas for project listings') +
    tablePanel('All Cities', toolbar, ['City', 'State', 'Localities', 'Status', 'Actions'], rows);

  $('#add-city')?.addEventListener('click', () => openCityForm(null));
  content.querySelectorAll('[data-localities]').forEach(btn => {
    btn.addEventListener('click', () => manageLocalities(btn.dataset.localities, btn.closest('tr').querySelector('strong').textContent));
  });
  bindStubs(content, {
    onEditEntity: (kind, id) => kind === 'city' && openCityForm(id),
    onDeleteEntity: (kind, id) => kind === 'city' && confirmDeleteEntity('cities', id, 'this city (and its localities)', citiesPage)
  });
}

const CITY_FIELDS = [
  { key: 'name', label: 'City Name', req: true },
  { key: 'state', label: 'State', req: true },
  { key: 'is_active', label: 'Active', type: 'checkbox', full: true, default: true },
  { key: 'city_image', label: 'City Photo', type: 'image', folder: 'cities', shape: 'wide', cta: 'Upload city photo', hint: 'A landmark or skyline · 16:9 works best · auto-compressed to WebP (max 100 KB)' }
];

function openCityForm(id) {
  openEntityForm({
    title: id ? 'Edit City' : 'Add City',
    table: 'cities',
    fields: CITY_FIELDS,
    existingId: id,
    onSaved: citiesPage
  });
}

async function manageLocalities(cityId, cityName) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box">
      <div class="modal-head">
        <div><h2>Localities</h2><p>${escapeHtml(cityName || '')}</p></div>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <div class="modal-body">
        <div class="modal-list" id="locality-list"><div class="modal-list-empty">Loading…</div></div>
        <div class="field full">
          <label>Add Locality</label>
          <div style="display:flex;gap:8px">
            <input id="new-locality-name" type="text" placeholder="Locality name" style="flex:1">
            <button type="button" class="btn-primary" id="add-locality-btn">+ Add</button>
          </div>
        </div>
      </div>
      <div class="modal-footer"><button type="button" class="btn-outline" data-close>Close</button></div>
    </div>`;
  document.body.appendChild(overlay);

  const closeModal = () => { overlay.remove(); document.removeEventListener('keydown', escHandler); };
  const escHandler = (e) => { if (e.key === 'Escape') closeModal(); };
  document.addEventListener('keydown', escHandler);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
  overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeModal));

  async function reload() {
    const listEl = overlay.querySelector('#locality-list');
    const { data, error } = await sb.from('localities').select('id,name,is_active').eq('city_id', cityId).order('name', { ascending: true });
    if (error) { listEl.innerHTML = `<div class="modal-list-empty">${escapeHtml(error.message)}</div>`; return; }
    listEl.innerHTML = data.length
      ? data.map(l => `<div class="modal-list-row"><span>${escapeHtml(l.name)} ${l.is_active ? '' : pill('inactive')}</span><button type="button" class="icon-btn danger" data-remove-locality="${l.id}">${icon('trash', 13)}</button></div>`).join('')
      : `<div class="modal-list-empty">No localities in ${escapeHtml(cityName || 'this city')} yet.</div>`;
    listEl.querySelectorAll('[data-remove-locality]').forEach(b => b.addEventListener('click', async () => {
      if (!(await customConfirm('This cannot be undone.', { title: 'Delete this locality?', confirmLabel: 'Delete', danger: true }))) return;
      const { error } = await sb.from('localities').delete().eq('id', b.dataset.removeLocality);
      if (error) { toast(error.message, true); return; }
      toast('Deleted');
      reload();
    }));
  }

  overlay.querySelector('#add-locality-btn').addEventListener('click', async () => {
    const input = overlay.querySelector('#new-locality-name');
    const name = input.value.trim();
    if (!name) { toast('Enter a locality name', true); return; }
    const { error } = await sb.from('localities').insert({ city_id: cityId, name });
    if (error) { toast(error.message, true); return; }
    input.value = '';
    toast('Added');
    reload();
  });

  reload();
}

/* ---------------- Agents ---------------- */

async function agentsPage() {
  content.innerHTML = pageHead('Agents', 'Agent profiles and verification') + `<div class="empty">Loading…</div>`;
  const { data, error } = await sb.from('agents').select('id,full_name,photo_url,company_name,email,phone,verified,status,created_at').order('created_at', { ascending: false }).limit(200);

  const toolbar = `<div class="toolbar"><button class="btn-primary" id="add-agent">+ Add Agent</button></div>`;
  const rows = error
    ? emptyRow(6, error.message)
    : (data.length ? data.map(a => `
      <tr>
        <td>${nameWithImage(a.full_name, a.photo_url, 'round')}</td>
        <td>${escapeHtml(a.company_name || '—')}</td>
        <td>${escapeHtml(a.email || '—')}</td>
        <td>${escapeHtml(a.phone || '—')}</td>
        <td>${a.verified ? pill('verified') : pill('unverified')}</td>
        <td>${rowActions('agent', a.id)}</td>
      </tr>`).join('') : emptyRow(6, 'No agents added yet.'));

  content.innerHTML = pageHead('Agents', 'Agent profiles and verification') +
    tablePanel('All Agents', toolbar, ['Name', 'Company', 'Email', 'Phone', 'Verified', 'Actions'], rows);

  if (!error) attachListFilters({
    panel: content.querySelector('.panel'), items: data, rows: [...content.querySelectorAll('tbody tr')],
    stateKey: 'agents', title: 'Filter Agents', noun: ['agent', 'agents'],
    searchText: a => [a.full_name, a.company_name, a.email, a.phone].filter(Boolean).join(' '),
    searchPlaceholder: 'Search agents',
    filters: [
      { key: 'verified', label: 'Verification', get: a => a.verified ? 'verified' : 'unverified' },
      { key: 'status', label: 'Status', get: a => a.status },
      { key: 'company', label: 'Company', get: a => a.company_name, raw: true },
      { key: 'added', label: 'Added', options: dateRangeOptions(a => a.created_at) }
    ]
  });

  $('#add-agent')?.addEventListener('click', () => openAgentForm(null));
  bindStubs(content, {
    onEditEntity: (kind, id) => kind === 'agent' && openAgentForm(id),
    onDeleteEntity: (kind, id) => kind === 'agent' && confirmDeleteEntity('agents', id, 'this agent', agentsPage)
  });
}

const AGENT_FIELDS = [
  { key: 'full_name', label: 'Full Name', req: true, full: true },
  { key: 'photo_url', label: 'Photo', type: 'image', folder: 'agents', shape: 'round', cta: 'Upload photo', hint: 'Clear face photo · auto-compressed to WebP (max 100 KB)' },
  { key: 'company_name', label: 'Company Name' },
  { key: 'rera_id', label: 'RERA ID' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone', label: 'Phone', type: 'tel' },
  { key: 'whatsapp', label: 'WhatsApp', type: 'tel' },
  { key: 'bio', label: 'Bio', type: 'textarea', full: true },
  { key: 'status', label: 'Status', type: 'select', options: [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }], default: 'active' },
  { key: 'verified', label: 'Verified agent', type: 'checkbox', full: true }
];

function openAgentForm(id) {
  openEntityForm({
    title: id ? 'Edit Agent' : 'Add Agent',
    table: 'agents',
    fields: AGENT_FIELDS,
    existingId: id,
    onSaved: agentsPage
  });
}

/* ---------------- Relationship Managers ---------------- */

// Same shape as Agents above, but its own table (relationship_managers) — a relationship
// manager is an internal point of contact for a project, not a public-facing agent, and gets
// its own unique rm_code (K99-###AAA) generated by a DB trigger on insert, never typed in here.
async function relationshipManagersPage() {
  content.innerHTML = pageHead('Relationship Managers', 'Internal relationship managers assigned to projects') + `<div class="empty">Loading…</div>`;
  const { data, error } = await sb.from('relationship_managers').select('id,rm_code,full_name,photo_url,company_name,email,phone,status').order('created_at', { ascending: false }).limit(200);

  const toolbar = `<div class="toolbar"><button class="btn-primary" id="add-rm">+ Add Relationship Manager</button></div>`;
  const rows = error
    ? emptyRow(6, error.message)
    : (data.length ? data.map(r => `
      <tr>
        <td>${nameWithImage(r.full_name, r.photo_url, 'round')}</td>
        <td>${escapeHtml(r.rm_code)}</td>
        <td>${escapeHtml(r.company_name || '—')}</td>
        <td>${escapeHtml(r.email || '—')}</td>
        <td>${escapeHtml(r.phone || '—')}</td>
        <td>${rowActions('relationship_manager', r.id)}</td>
      </tr>`).join('') : emptyRow(6, 'No relationship managers added yet.'));

  content.innerHTML = pageHead('Relationship Managers', 'Internal relationship managers assigned to projects') +
    tablePanel('All Relationship Managers', toolbar, ['Name', 'RM Code', 'Company', 'Email', 'Phone', 'Actions'], rows);

  $('#add-rm')?.addEventListener('click', () => openRelationshipManagerForm(null));
  bindStubs(content, {
    onEditEntity: (kind, id) => kind === 'relationship_manager' && openRelationshipManagerForm(id),
    onDeleteEntity: (kind, id) => kind === 'relationship_manager' && confirmDeleteEntity('relationship_managers', id, 'this relationship manager', relationshipManagersPage)
  });
}

const RM_FIELDS = [
  { key: 'full_name', label: 'Full Name', req: true, full: true },
  { key: 'photo_url', label: 'Photo', type: 'image', folder: 'relationship-managers', shape: 'round', cta: 'Upload photo', hint: 'Clear face photo · auto-compressed to WebP (max 100 KB)' },
  { key: 'company_name', label: 'Company Name' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone', label: 'Phone', type: 'tel' },
  { key: 'whatsapp', label: 'WhatsApp', type: 'tel' },
  { key: 'bio', label: 'Bio', type: 'textarea', full: true },
  { key: 'status', label: 'Status', type: 'select', options: [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }], default: 'active' }
];

function openRelationshipManagerForm(id) {
  openEntityForm({
    title: id ? 'Edit Relationship Manager' : 'Add Relationship Manager',
    subtitle: id ? undefined : 'A unique RM code (K99-###AAA) is generated automatically on save.',
    table: 'relationship_managers',
    fields: RM_FIELDS,
    existingId: id,
    onSaved: relationshipManagersPage
  });
}

/* ---------------- Advertisements ---------------- */

async function advertisementsPage() {
  content.innerHTML = pageHead('Advertisements', 'Banner images promoting residential or commercial projects') + `<div class="empty">Loading…</div>`;
  const { data, error } = await sb.from('advertisements').select('id,title,category,image_url,link_url,is_active,placement,sort_order').order('created_at', { ascending: false }).limit(200);

  // Homepage order: by slot (top of the page first), then each ad's display order.
  const slotRank = key => Math.max(0, AD_PLACEMENTS.findIndex(p => p.value === key));
  const list = (data || []).slice().sort((a, b) => slotRank(a.placement) - slotRank(b.placement) || (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const toolbar = `<div class="toolbar"><button class="btn-primary" id="add-advertisement">+ Add Advertisement</button></div>`;
  const rows = error
    ? emptyRow(6, error.message)
    : (list.length ? list.map(a => `
      <tr>
        <td>${nameWithImage(a.title, a.image_url, 'wide')}</td>
        <td>${escapeHtml(a.category === 'commercial' ? 'Commercial' : 'Residential')}</td>
        <td>${a.category === 'commercial'
          ? '<span class="hint">Not on the homepage (it shows residential ads)</span>'
          : `${escapeHtml(adPlacementLabel(a.placement))}<div class="hint">Order ${Number(a.sort_order) || 0}</div>`}</td>
        <td>${safeUrl(a.link_url) ? `<a href="${escapeHtml(safeUrl(a.link_url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.link_url)}</a>` : escapeHtml(a.link_url || '—')}</td>
        <td>${a.is_active ? pill('active') : pill('inactive')}</td>
        <td>${rowActions('advertisement', a.id)}</td>
      </tr>`).join('') : emptyRow(6, 'No advertisements added yet.'));

  content.innerHTML = pageHead('Advertisements', 'Banner images promoting residential or commercial projects') +
    tablePanel('All Advertisements', toolbar, ['Advertisement', 'Category', 'Homepage placement', 'Link', 'Status', 'Actions'], rows);

  $('#add-advertisement')?.addEventListener('click', () => openAdvertisementForm(null));
  bindStubs(content, {
    onEditEntity: (kind, id) => kind === 'advertisement' && openAdvertisementForm(id),
    onDeleteEntity: (kind, id) => kind === 'advertisement' && confirmDeleteEntity('advertisements', id, 'this advertisement', advertisementsPage)
  });
}

// Homepage slots for a banner, in page order (keys99.com js/ad-banner.js fills each one; the
// database allows exactly these). Several ads in one slot slide as a carousel.
const AD_PLACEMENTS = [
  { value: 'top', label: 'Top — below the search & stats' },
  { value: 'after_featured', label: 'After "Featured projects" (narrow strip, 728 px wide)' },
  { value: 'after_types', label: 'After "Property types"' },
  { value: 'after_new_launches', label: 'After "New launches"' },
  { value: 'after_projects', label: 'After "Popular projects"' },
  { value: 'after_localities', label: 'After "Top cities & localities"' },
  { value: 'before_testimonials', label: 'Before "Testimonials"' },
  { value: 'before_guide', label: 'Before "Buyer\'s guide"' }
];
const adPlacementLabel = key => (AD_PLACEMENTS.find(p => p.value === key) || AD_PLACEMENTS[0]).label;

const ADVERTISEMENT_FIELDS = [
  { key: 'title', label: 'Title', req: true, full: true },
  { key: 'image_url', label: 'Advertisement Image', type: 'image', folder: 'advertisements', shape: 'wide', cta: 'Upload advertisement image', hint: '16:9 works best · auto-compressed to WebP (max 100 KB)' },
  { key: 'category', label: 'Category', type: 'select', options: [{ value: 'residential', label: 'Residential' }, { value: 'commercial', label: 'Commercial' }], default: 'residential' },
  { key: 'placement', label: 'Placement on homepage', type: 'select', options: AD_PLACEMENTS, default: 'top', hint: 'Where the banner appears on keys99.com (homepage shows Residential ads).' },
  { key: 'sort_order', label: 'Display order', type: 'number', default: 0, placeholder: '0', hint: 'Lower shows first among ads in the same place.' },
  { key: 'link_url', label: 'Link URL', type: 'url', placeholder: 'Where this ad should lead when clicked' },
  { key: 'is_active', label: 'Active', type: 'checkbox', full: true, default: true }
];

function openAdvertisementForm(id) {
  openEntityForm({
    title: id ? 'Edit Advertisement' : 'Add Advertisement',
    table: 'advertisements',
    fields: ADVERTISEMENT_FIELDS,
    existingId: id,
    onSaved: advertisementsPage,
    validate: p => (p.sort_order != null && !/^-?\d+$/.test(String(p.sort_order)) ? 'Display order must be a whole number.' : null),
    prepare: p => { p.sort_order = Number(p.sort_order) || 0; p.placement = p.placement || 'top'; }
  });
}

/* ---------------- Enquiries ---------------- */

const ENQUIRY_STATUSES = ['new', 'contacted', 'follow_up', 'site_visit_scheduled', 'converted', 'closed', 'spam'];
const ENQUIRY_CLOSING_STATUSES = ['converted', 'closed', 'spam'];

async function enquiriesPage(openId) {
  content.innerHTML = pageHead('Enquiries', 'Residential and commercial project leads') + `<div class="empty">Loading…</div>`;
  const [{ data, error }, { data: agentsList }] = await Promise.all([
    queryAllKinds(K => sb.from(K.tables.enquiries)
      .select(`id,contact_person,phone,whatsapp,email,enquiry_type,message,preferred_contact_method,preferred_visit_date,assigned_agent_id,source,status,admin_notes,contacted_at,closed_at,created_at,project:${K.tables.project}(project_name),agents(full_name)`)
      .order('created_at', { ascending: false }).limit(200)),
    sb.from('agents').select('id,full_name').order('full_name', { ascending: true })
  ]);
  data.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const rows = error
    ? emptyRow(8, error.message)
    : (data.length ? data.map(e => `
      <tr>
        <td>${escapeHtml(e.contact_person)}</td>
        <td>${escapeHtml(e.phone)}</td>
        <td>${escapeHtml(e.project?.project_name || '—')}</td>
        <td>${kindPill(e._kind)}</td>
        <td>${escapeHtml(e.agents?.full_name || 'Unassigned')}</td>
        <td class="enq-when"><span>${fmtDate(e.created_at)}</span><small>${escapeHtml(fmtTime(e.created_at))}</small></td>
        <td>${pill(e.status)}</td>
        <td><button type="button" class="icon-btn" data-view-enquiry="${e.id}">${icon('eye', 13)}</button></td>
      </tr>`).join('') : emptyRow(8, 'No enquiries yet.'));

  content.innerHTML = pageHead('Enquiries', 'Residential and commercial project leads') +
    tablePanel('All Enquiries', '', ['Name', 'Phone', 'Project', 'Type', 'Assigned', 'Received', 'Status', 'Actions'], rows);

  if (!error) attachListFilters({
    panel: content.querySelector('.panel'), items: data, rows: [...content.querySelectorAll('tbody tr')],
    stateKey: 'enquiries', title: 'Filter Enquiries', noun: ['enquiry', 'enquiries'],
    searchText: e => [e.contact_person, e.phone, e.whatsapp, e.email, e.project?.project_name].filter(Boolean).join(' '),
    searchPlaceholder: 'Search name, phone, email, project',
    filters: [
      { key: 'status', label: 'Status', get: e => e.status },
      { key: 'kind', label: 'Project Kind', get: e => e._kind },
      { key: 'project', label: 'Project', get: e => e.project?.project_name, raw: true },
      { key: 'enquiry_type', label: 'Enquiry Type', get: e => e.enquiry_type },
      { key: 'assigned', label: 'Assigned Agent', get: e => e.agents?.full_name || 'Unassigned', raw: true },
      { key: 'source', label: 'Source', get: e => e.source },
      { key: 'received', label: 'Received', options: dateRangeOptions(e => e.created_at) }
    ]
  });

  const byId = Object.fromEntries((data || []).map(e => [e.id, e]));
  content.querySelectorAll('[data-view-enquiry]').forEach(btn => {
    btn.addEventListener('click', () => viewEnquiry(byId[btn.dataset.viewEnquiry], agentsList || [], () => enquiriesPage()));
  });

  if (openId && byId[openId]) viewEnquiry(byId[openId], agentsList || [], () => enquiriesPage());
}

function viewEnquiry(e, agentsList, onSaved) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box" style="max-width:560px">
      <div class="modal-head">
        <div><h2>${escapeHtml(e.contact_person)}</h2><p>${escapeHtml(e.project?.project_name || 'Project deleted')} · ${escapeHtml(projectKind(e._kind).label)}</p></div>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <div class="modal-body">
        <div class="detail-grid" style="margin-bottom:16px">
          <div><b>Phone</b><div>${escapeHtml(e.phone)}</div></div>
          <div><b>WhatsApp</b><div>${escapeHtml(e.whatsapp || '—')}</div></div>
          <div><b>Email</b><div>${escapeHtml(e.email || '—')}</div></div>
          <div><b>Enquiry Type</b><div>${escapeHtml((e.enquiry_type || '—').replace(/_/g, ' '))}</div></div>
          <div><b>Preferred Contact</b><div>${escapeHtml((e.preferred_contact_method || '—').replace(/_/g, ' '))}</div></div>
          <div><b>Preferred Visit Date</b><div>${fmtDate(e.preferred_visit_date)}</div></div>
          <div><b>Source</b><div>${escapeHtml(e.source || '—')}</div></div>
          <div><b>Received</b><div>${escapeHtml(fmtDateTime(e.created_at))} <span class="hint">(${escapeHtml(timeAgo(e.created_at))})</span></div></div>
        </div>
        ${e.message ? `<div class="field full" style="margin-bottom:16px"><label>Message</label><p class="confirm-message" style="background:var(--bg);padding:10px 12px;border-radius:9px">${escapeHtml(e.message)}</p></div>` : ''}
        <div class="form-grid">
          <div class="field"><label>Status</label>
            <select data-field="status">${ENQUIRY_STATUSES.map(s => `<option value="${s}"${s === e.status ? ' selected' : ''}>${escapeHtml(s.replace(/_/g, ' '))}</option>`).join('')}</select>
          </div>
          <div class="field"><label>Assign Agent</label>
            <select data-field="assigned_agent_id"><option value="">Unassigned</option>${agentsList.map(a => `<option value="${a.id}"${a.id === e.assigned_agent_id ? ' selected' : ''}>${escapeHtml(a.full_name)}</option>`).join('')}</select>
          </div>
          <div class="field full"><label>Admin Notes</label>
            <textarea data-field="admin_notes" placeholder="Internal notes about this lead…">${escapeHtml(e.admin_notes || '')}</textarea>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn-outline" data-close>Cancel</button>
        <button type="button" class="btn-primary" data-save>Save Changes</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  enhanceSelects(overlay);

  const close = () => { overlay.remove(); document.removeEventListener('keydown', escHandler); };
  const escHandler = (ev) => { if (ev.key === 'Escape') close(); };
  document.addEventListener('keydown', escHandler);
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
  overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));

  overlay.querySelector('[data-save]').addEventListener('click', async () => {
    const status = overlay.querySelector('[data-field="status"]').value;
    const assignedAgentId = overlay.querySelector('[data-field="assigned_agent_id"]').value || null;
    const adminNotes = overlay.querySelector('[data-field="admin_notes"]').value.trim() || null;

    const payload = { status, assigned_agent_id: assignedAgentId, admin_notes: adminNotes };
    if (status === 'contacted' && !e.contacted_at) payload.contacted_at = new Date().toISOString();
    if (ENQUIRY_CLOSING_STATUSES.includes(status) && !e.closed_at) payload.closed_at = new Date().toISOString();

    const saveBtn = overlay.querySelector('[data-save]');
    saveBtn.disabled = true;
    const { error } = await sb.from(projectKind(e._kind).tables.enquiries).update(payload).eq('id', e.id);
    saveBtn.disabled = false;
    if (error) { toast(error.message, true); return; }

    toast('Enquiry updated');
    close();
    onSaved && onSaved();
  });
}

/* ---------------- Moderation Queue ---------------- */

const MOD_TABS = [
  { key: 'awaiting', label: 'Awaiting Action', statuses: ['pending_verification', 'under_review', 'resubmitted', 'changes_required'] },
  { key: 'published', label: 'Published', statuses: ['published'] },
  { key: 'rejected', label: 'Rejected', statuses: ['rejected'] },
  { key: 'suspended', label: 'Suspended', statuses: ['suspended'] },
  { key: 'archived', label: 'Archived', statuses: ['archived'] },
  { key: 'all', label: 'All', statuses: null }
];

const MOD_ACTIONS = {
  // `action` must be one of the moderation-history table's allowed action values.
  startReview: { label: 'Start Review', icon: 'refresh', toStatus: 'under_review', action: 'started_review' },
  approve: { label: 'Approve & Publish', icon: 'check', toStatus: 'published', setApprovedAt: true, setPublishedAt: true, action: 'approved' },
  requestChanges: { label: 'Request Changes', icon: 'edit', toStatus: 'changes_required', requireComment: true, action: 'requested_changes' },
  reject: { label: 'Reject', icon: 'close', toStatus: 'rejected', requireComment: true, action: 'rejected' },
  suspend: { label: 'Suspend', icon: 'pause', toStatus: 'suspended', requireComment: true, action: 'suspended' },
  republish: { label: 'Republish', icon: 'check', toStatus: 'published', setPublishedAt: true, action: 'published' },
  archive: { label: 'Archive', icon: 'archive', toStatus: 'archived', action: 'archived' },
  restore: { label: 'Restore to Draft', icon: 'refresh', toStatus: 'draft', action: 'restored' }
};

function actionKeysForStatus(status) {
  switch (status) {
    case 'pending_verification':
    case 'resubmitted': return ['startReview', 'approve', 'requestChanges', 'reject'];
    case 'under_review': return ['approve', 'requestChanges', 'reject'];
    case 'changes_required': return ['reject'];
    case 'published': return ['suspend', 'archive'];
    case 'suspended': return ['republish', 'archive'];
    case 'rejected': return ['restore', 'archive'];
    case 'archived': return ['restore'];
    default: return [];
  }
}

// A small modal to collect the required reason/comment for actions like Request Changes,
// Reject and Suspend — resolves with the trimmed comment, or null if cancelled.
function promptComment(actionLabel, projectName) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-box">
        <div class="modal-head">
          <div><h2>${escapeHtml(actionLabel)}</h2><p>${escapeHtml(projectName)}</p></div>
          <button type="button" class="modal-close" data-close>✕</button>
        </div>
        <div class="modal-body">
          <div class="field full">
            <label>Reason <span class="req">*</span></label>
            <textarea id="mod-comment" placeholder="Explain why, so the submitter knows what to fix…"></textarea>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn-outline" data-close>Cancel</button>
          <button type="button" class="btn-primary" id="mod-comment-submit">${escapeHtml(actionLabel)}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const finish = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', escHandler);
      resolve(value);
    };
    const escHandler = (e) => { if (e.key === 'Escape') finish(null); };
    document.addEventListener('keydown', escHandler);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });
    overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => finish(null)));
    overlay.querySelector('#mod-comment-submit').addEventListener('click', () => {
      const val = overlay.querySelector('#mod-comment').value.trim();
      if (!val) { toast('Please enter a reason', true); return; }
      finish(val);
    });
  });
}

async function viewModerationHistory(project) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box">
      <div class="modal-head">
        <div><h2>Moderation History</h2><p>${escapeHtml(project.project_name)}</p></div>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <div class="modal-body"><div class="modal-list" id="mod-history-list"><div class="modal-list-empty">Loading…</div></div></div>
      <div class="modal-footer"><button type="button" class="btn-outline" data-close>Close</button></div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); document.removeEventListener('keydown', escHandler); };
  const escHandler = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escHandler);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));

  const { data, error } = await sb.from(projectKind(project._kind).tables.history)
    .select('id,from_status,to_status,action,comment,changed_at')
    .eq('project_id', project.id).order('changed_at', { ascending: false });

  const listEl = overlay.querySelector('#mod-history-list');
  if (error) { listEl.innerHTML = `<div class="modal-list-empty">${escapeHtml(error.message)}</div>`; return; }
  listEl.innerHTML = data.length ? data.map(h => `
    <div class="modal-list-row" style="align-items:flex-start;flex-direction:column;gap:6px">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        ${h.from_status ? pill(h.from_status) + ' →' : ''} ${pill(h.to_status)}
        <span style="font-size:11px;color:var(--muted)">${fmtDate(h.changed_at)}</span>
      </div>
      ${h.comment ? `<div style="font-size:12.5px;color:var(--ink-soft)">${escapeHtml(h.comment)}</div>` : ''}
    </div>`).join('') : `<div class="modal-list-empty">No moderation history yet.</div>`;
}

async function runModAction(project, actionKey, reload) {
  const cfg = MOD_ACTIONS[actionKey];
  let comment = null;
  if (cfg.requireComment) {
    comment = await promptComment(cfg.label, project.project_name);
    if (comment === null) return;
  } else if (!(await customConfirm(project.project_name, { title: `${cfg.label}?`, confirmLabel: cfg.label }))) {
    return;
  }

  const payload = { moderation_status: cfg.toStatus };
  if (cfg.setApprovedAt) payload.approved_at = new Date().toISOString();
  if (cfg.setPublishedAt) payload.published_at = new Date().toISOString();

  const T = projectKind(project._kind).tables;
  const { error } = await sb.from(T.project).update(payload).eq('id', project.id);
  if (error) { toast(error.message, true); return; }

  const { error: histError } = await sb.from(T.history).insert({
    project_id: project.id, from_status: project.moderation_status, to_status: cfg.toStatus,
    action: cfg.action, comment, changed_by: currentUser.id
  });
  if (histError) console.error('moderation history insert failed', histError);

  toast(cfg.label + ' — done');
  reload();
}

async function moderationPage() {
  let activeTab = 'awaiting';

  async function render() {
    const tabsHtml = `<div class="tab-row">${MOD_TABS.map(t =>
      `<button type="button" class="tab-pill${t.key === activeTab ? ' active' : ''}" data-mod-tab="${t.key}">${t.label}</button>`
    ).join('')}</div>`;
    content.innerHTML = pageHead('Moderation Queue', 'Review, approve and publish projects') + tabsHtml + `<div class="empty">Loading…</div>`;

    const tab = MOD_TABS.find(t => t.key === activeTab);
    const { data, error } = await queryAllKinds(K => {
      let q = sb.from(K.tables.project).select('id,project_code,project_name,project_type,moderation_status,updated_at').is('deleted_at', null).order('updated_at', { ascending: false }).limit(200);
      if (tab.statuses) q = q.in('moderation_status', tab.statuses);
      return q;
    });
    data.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));

    const rows = error
      ? emptyRow(5, error.message)
      : (data.length ? data.map(p => {
        const actions = actionKeysForStatus(p.moderation_status).map(key =>
          `<button class="icon-btn" data-mod-action="${key}" data-id="${p.id}" title="${escapeHtml(MOD_ACTIONS[key].label)}">${icon(MOD_ACTIONS[key].icon, 13)}</button>`
        ).join('');
        return `
      <tr>
        <td><div class="proj-name">${escapeHtml(p.project_name)}</div><div class="proj-code">${escapeHtml(p.project_code)}</div></td>
        <td>${kindPill(p._kind)}</td>
        <td>${pill(p.moderation_status)}</td>
        <td>${fmtDate(p.updated_at)}</td>
        <td><div class="row-actions">
          <button class="icon-btn" data-edit-project="${p.id}" data-project-kind="${p._kind}" title="Edit">${icon('edit', 13)}</button>
          <button class="icon-btn" data-mod-history="${p.id}" title="History">${icon('history', 13)}</button>
          ${actions}
        </div></td>
      </tr>`;
      }).join('') : emptyRow(5, 'Nothing here.'));

    content.innerHTML = pageHead('Moderation Queue', 'Review, approve and publish residential and commercial projects') + tabsHtml +
      tablePanel(tab.label, '', ['Project', 'Type', 'Status', 'Updated', 'Actions'], rows);

    if (!error) attachListFilters({
      panel: content.querySelector('.panel'), items: data, rows: [...content.querySelectorAll('tbody tr')],
      stateKey: 'moderation', title: 'Filter Moderation Queue', noun: ['project', 'projects'],
      searchText: p => `${p.project_name} ${p.project_code}`,
      searchPlaceholder: 'Search projects',
      filters: [
        { key: 'kind', label: 'Project Kind', get: p => p._kind },
        { key: 'moderation_status', label: 'Status', get: p => p.moderation_status },
        { key: 'project_type', label: 'Property Type', get: p => p.project_type },
        { key: 'updated', label: 'Updated', options: dateRangeOptions(p => p.updated_at) }
      ]
    });

    const byId = Object.fromEntries((data || []).map(p => [p.id, p]));
    content.querySelectorAll('[data-mod-tab]').forEach(btn => btn.addEventListener('click', () => { activeTab = btn.dataset.modTab; render(); }));
    content.querySelectorAll('[data-mod-action]').forEach(btn => btn.addEventListener('click', () => runModAction(byId[btn.dataset.id], btn.dataset.modAction, render)));
    content.querySelectorAll('[data-mod-history]').forEach(btn => btn.addEventListener('click', () => viewModerationHistory(byId[btn.dataset.modHistory])));
    bindPageStubs();
  }

  await render();
}

/* ---------------- Settings & Profile ---------------- */

function profilePage() {
  return renderProfile(content, {
    currentUser,
    currentRoles,
    onProfileChange: ({ full_name }) => {
      $('#user-name').textContent = full_name || currentUser.email || 'Admin';
      $('#user-avatar').textContent = initials(full_name || currentUser.email || 'Admin');
    }
  });
}

/* ---------------- navigation ---------------- */

const PAGES = {
  dashboard: dashboardPage,
  residential: (filter, openAdd, openEditId) => residentialProjectsPage(content, currentUser, navigate, filter, openAdd, isSuperAdmin, openEditId),
  commercial: (filter, openAdd, openEditId) => commercialProjectsPage(content, currentUser, navigate, filter, openAdd, isSuperAdmin, openEditId),
  developers: developersPage,
  cities: citiesPage,
  agents: agentsPage,
  'relationship-managers': relationshipManagersPage,
  enquiries: (openId) => enquiriesPage(openId),
  moderation: moderationPage,
  rentals: () => rentalsPage(content, { currentUser, onCountChange: loadSidebarCounts }),
  'rental-enquiries': () => rentalEnquiriesPage(content, { onCountChange: loadSidebarCounts }),
  archive: () => archivePage(content, navigate, isSuperAdmin),
  analytics: () => analyticsPage(content),
  'report-projects': () => reportsPage(content, navigate, 'projects'),
  'report-enquiries': () => reportsPage(content, navigate, 'enquiries'),
  'report-developers': () => reportsPage(content, navigate, 'developers'),
  'report-agents': () => reportsPage(content, navigate, 'agents'),
  'report-moderation': () => reportsPage(content, navigate, 'moderation'),
  admins: () => adminsPage(content, navigate, isSuperAdmin),
  blog: () => blogPage(content, currentUser),
  advertisements: advertisementsPage,
  testimonials: () => testimonialsPage(content),
  newsletter: () => newsletterPage(content, currentUser),
  settings: () => settingsPage(content, currentUser, isSuperAdmin),
  profile: profilePage
};

// Every top-level page navigation pushes (or, on first load, replaces) a browser history
// entry, so the phone/browser back button steps back through previously opened pages
// instead of leaving the app entirely. popstate ignores wizard-internal states — those are
// handled by project-form.js's own listener while the project form is open.
async function navigate(page, opts = {}) {
  if (!PAGES[page]) page = 'dashboard';
  // "Add Project" is a shortcut button that happens to share data-page="residential" with
  // the real Residential Projects nav tab — excluded here so only the actual nav tab lights
  // up (otherwise both show the active/hover highlight at once).
  document.querySelectorAll('.sb-item[data-page]:not([data-add])').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  closeSidebar();
  window.scrollTo(0, 0);
  if (!opts.fromPopstate) {
    const hash = '#/' + page;
    if (opts.replace) history.replaceState({ page }, '', hash);
    else if (location.hash !== hash) history.pushState({ page }, '', hash);
  }
  // openProjectForm() (called from residentialProjectsPage below when opts.openAdd/openEditId
  // is set) pushes its own more specific #/residential/add or #/residential/edit/<id> entry
  // right on top of the plain #/residential one this function just pushed/replaced above.
  await PAGES[page](opts.filter ?? opts.openId, opts.openAdd, opts.openEditId);
}

// Recovers which page (and, for the Residential Projects wizard, which add/edit mode) a URL
// hash names — shared by the boot sequence below and the popstate fallback, so a refresh and
// a back/forward land on the same page either way. The wizard stamps its own hash shape
// (#/residential/add or #/residential/edit/<id>) on itself while open (see project-form.js's
// pushWizardState()) specifically so this can reopen it instead of falling through to
// whatever plain page last had a pushed/replaced history entry — previously a refresh while
// the wizard was open had nothing to recover it from and silently dropped back to Dashboard.
function resolveHashRoute() {
  const raw = location.hash.replace(/^#\//, '');
  const editMatch = raw.match(/^(residential|commercial)\/edit\/(.+)$/);
  if (editMatch) return { page: editMatch[1], openEditId: decodeURIComponent(editMatch[2]) };
  const addMatch = raw.match(/^(residential|commercial)\/add$/);
  if (addMatch) return { page: addMatch[1], openAdd: true };
  return { page: raw || 'dashboard' };
}

window.addEventListener('popstate', (e) => {
  if (isWizardOpen() && handleWizardPopState(e)) return; // fully handled inside the wizard (step change, or a cancelled exit)
  const st = e.state;
  const route = resolveHashRoute();
  const page = (st && st.page) || route.page;
  navigate(page, { fromPopstate: true, openAdd: route.openAdd, openEditId: route.openEditId });
});

function closeSidebar() {
  $('#sidebar').classList.remove('open');
  $('#sidebar-backdrop').classList.remove('open');
}

document.querySelectorAll('.sb-item[data-page]').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.add === '1') addProjectFlow();
  else navigate(b.dataset.page);
}));
$('#logout-btn').addEventListener('click', () => endSession());
$('#menu-btn').addEventListener('click', () => {
  $('#sidebar').classList.toggle('open');
  $('#sidebar-backdrop').classList.toggle('open');
});
$('#sidebar-backdrop').addEventListener('click', closeSidebar);

/* ---------------- global search ---------------- */

function initGlobalSearch() {
  const input = $('#tb-search-input');
  const results = $('#tb-search-results');
  if (!input) return;

  let debounceTimer;
  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const q = input.value.trim();
    if (!q) { results.hidden = true; results.innerHTML = ''; return; }
    debounceTimer = setTimeout(() => runGlobalSearch(q), 250);
  });
  input.addEventListener('focus', () => { if (input.value.trim()) results.hidden = false; });
  document.addEventListener('click', (e) => { if (!$('#tb-search-wrap').contains(e.target)) results.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') results.hidden = true; });
}

function searchResultGroup(label, iconName, items) {
  if (!items.length) return '';
  return `<div class="sr-group-label">${escapeHtml(label)}</div>${items.map(it =>
    `<div class="sr-item" data-sr-idx="${it.idx}"><span class="sr-item-icon">${icon(iconName, 14)}</span><div class="sr-item-text"><div class="sr-item-title">${escapeHtml(it.title)}</div><div class="sr-item-sub">${escapeHtml(it.sub)}</div></div></div>`
  ).join('')}`;
}

async function runGlobalSearch(q) {
  const input = $('#tb-search-input');
  const results = $('#tb-search-results');
  results.hidden = false;
  results.innerHTML = `<div class="sr-empty">Searching…</div>`;

  // Commas and brackets would add clauses to the .or() filter below; they never appear in
  // project names or codes worth matching, so drop them.
  const like = `%${q.replace(/[,()]/g, ' ').trim()}%`;
  const [residentialProjects, commercialProjects, developers, enquiries] = await Promise.all([
    sb.from(PROJECT_KINDS.residential.tables.project).select('id,project_name,project_code').is('deleted_at', null).or(`project_name.ilike.${like},project_code.ilike.${like}`).limit(5),
    sb.from(PROJECT_KINDS.commercial.tables.project).select('id,project_name,project_code').is('deleted_at', null).or(`project_name.ilike.${like},project_code.ilike.${like}`).limit(5),
    sb.from('developers').select('id,name').ilike('name', like).limit(5),
    queryAllKinds(K => sb.from(K.tables.enquiries).select('id,contact_person,phone').ilike('contact_person', like).limit(5))
  ]);

  const actions = [];
  const mkItem = (title, sub, action) => { actions.push(action); return { idx: actions.length - 1, title, sub }; };

  const projectItems = kind => ((kind === 'commercial' ? commercialProjects : residentialProjects).data || []).map(p => mkItem(p.project_name, p.project_code, async () => {
    results.hidden = true; input.value = '';
    openProjectForm(content, currentUser, p.id, () => navigate(kind), undefined, kind);
  }));
  const developerItems = (developers.data || []).map(d => mkItem(d.name, 'Developer', async () => {
    results.hidden = true; input.value = '';
    await navigate('developers');
    openDeveloperForm(d.id);
  }));
  const enquiryItems = (enquiries.data || []).map(e => mkItem(e.contact_person, e.phone, async () => {
    results.hidden = true; input.value = '';
    await navigate('enquiries', { openId: e.id });
  }));

  const html = searchResultGroup('Residential Projects', 'home', projectItems('residential'))
    + searchResultGroup('Commercial Projects', 'building', projectItems('commercial'))
    + searchResultGroup('Developers', 'developer', developerItems)
    + searchResultGroup('Enquiries', 'mail', enquiryItems);

  results.innerHTML = html || `<div class="sr-empty">No results for "${escapeHtml(q)}"</div>`;
  results.querySelectorAll('[data-sr-idx]').forEach(el => {
    el.addEventListener('click', () => actions[Number(el.dataset.srIdx)]());
  });
}

/* ---------------- notification panel ---------------- */

function initNotifPanel() {
  const btn = $('#notif-btn');
  const panel = $('#notif-panel');
  if (!btn) return;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const opening = panel.hidden;
    panel.hidden = !panel.hidden;
    if (opening) await loadNotifPanel();
  });
  document.addEventListener('click', (e) => { if (!panel.hidden && !$('#notif-wrap').contains(e.target)) panel.hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') panel.hidden = true; });
}

function notifItem(navKey, id, dotColor, title, sub) {
  return `<div class="notif-item" data-notif-nav="${navKey}"${id ? ` data-notif-id="${id}"` : ''}>
    <span class="notif-item-dot"${dotColor ? ` style="background:${dotColor}"` : ''}></span>
    <div class="notif-item-text"><div class="notif-item-title">${escapeHtml(title)}</div><div class="notif-item-sub">${escapeHtml(sub)}</div></div>
  </div>`;
}

async function loadNotifPanel() {
  const panel = $('#notif-panel');
  panel.innerHTML = `<div class="notif-panel-head">Notifications</div><div class="notif-empty">Loading…</div>`;

  const [{ data: pendingAll }, { data: newEnquiriesAll }, { data: pendingRentals }] = await Promise.all([
    queryAllKinds(K => sb.from(K.tables.project).select('id,project_name,moderation_status,updated_at')
      .is('deleted_at', null)
      .in('moderation_status', ['pending_verification', 'under_review', 'resubmitted', 'changes_required'])
      .order('updated_at', { ascending: false }).limit(5)),
    queryAllKinds(K => sb.from(K.tables.enquiries).select('id,contact_person,phone,created_at').eq('status', 'new').order('created_at', { ascending: false }).limit(5)),
    sb.from('rental_properties').select('id,listing_title,property_category,updated_at').eq('status', 'pending').order('updated_at', { ascending: false }).limit(5)
  ]);
  const pending = pendingAll.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 5);
  const newEnquiries = newEnquiriesAll.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 5);

  const sections = [];
  if (pending?.length) sections.push(`<div class="notif-section"><div class="notif-section-label">Pending Moderation</div>${
    pending.map(p => notifItem('moderation', null, 'var(--gold)', p.project_name, `${projectKind(p._kind).label} · ${(p.moderation_status || '').replace(/_/g, ' ')} · ${timeAgo(p.updated_at)}`)).join('')
  }</div>`);
  if (pendingRentals?.length) sections.push(`<div class="notif-section"><div class="notif-section-label">Rentals Awaiting Approval</div>${
    pendingRentals.map(r => notifItem('rentals', null, 'var(--gold)', r.listing_title, `${r.property_category === 'commercial' ? 'Commercial' : 'Residential'} rental · ${timeAgo(r.updated_at)}`)).join('')
  }</div>`);
  if (newEnquiries?.length) sections.push(`<div class="notif-section"><div class="notif-section-label">New Enquiries</div>${
    newEnquiries.map(e => notifItem('enquiries', e.id, 'var(--blue)', e.contact_person, `${e.phone} · ${timeAgo(e.created_at)}`)).join('')
  }</div>`);

  panel.innerHTML = `<div class="notif-panel-head">Notifications</div>`
    + (sections.length ? sections.join('') : `<div class="notif-empty">You're all caught up.</div>`)
    + `<div class="notif-panel-foot"><button type="button" data-notif-nav="moderation">Moderation Queue</button><button type="button" data-notif-nav="enquiries">All Enquiries</button></div>`;

  panel.querySelectorAll('[data-notif-nav]').forEach(el => {
    el.addEventListener('click', () => {
      panel.hidden = true;
      const id = el.dataset.notifId;
      navigate(el.dataset.notifNav, id ? { openId: id } : {});
    });
  });
}

/* ---------------- boot ---------------- */

if (await guard()) {
  startSessionTimeout(currentSession, endSession);
  initGlobalSearch();
  initNotifPanel();
  loadSidebarCounts();
  // Reopen whatever page (and, for the wizard, add/edit mode) the URL points to instead of
  // always bouncing back to the dashboard on a refresh — same resolveHashRoute() the popstate
  // handler above uses for back/forward, applied once here for the initial load.
  const bootRoute = resolveHashRoute();
  navigate(bootRoute.page, { replace: true, openAdd: bootRoute.openAdd, openEditId: bootRoute.openEditId });
}
