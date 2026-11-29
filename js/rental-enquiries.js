import { sb } from './supabase-client.js';
import { escapeHtml, pill, fmtDate, fmtTime, fmtDateTime, timeAgo, pageHead, tablePanel, emptyRow, icon, toast } from './utils.js';
import { attachListFilters, dateRangeOptions } from './list-filters.js';
import { enhanceSelects } from './custom-select.js';

// Rental Enquiries: the leads visitors send from a rental listing on keys99.com
// (rental_property_enquiries, written by rental_contact_request() when someone asks for the
// owner's number). RLS lets admins / moderators read and update every row; the table only
// allows the statuses below.

const STATUSES = ['new', 'contacted', 'closed', 'spam'];

const TABS = [
  { key: 'new', label: 'New', statuses: ['new'] },
  { key: 'contacted', label: 'Contacted', statuses: ['contacted'] },
  { key: 'closed', label: 'Closed', statuses: ['closed'] },
  { key: 'spam', label: 'Spam', statuses: ['spam'] },
  { key: 'all', label: 'All', statuses: null }
];

const SELECT = 'id,name,phone,email,message,preferred_contact_method,status,created_at,updated_at,' +
  'listing:rental_properties(id,listing_title,property_category,status,cities(name),localities!rental_properties_city_locality_fk(name))';

export async function newRentalEnquiryCount() {
  const { count, error } = await sb.from('rental_property_enquiries').select('id', { count: 'exact', head: true }).eq('status', 'new');
  return error ? 0 : (count || 0);
}

const place = l => [l?.localities?.name, l?.cities?.name].filter(Boolean).join(', ');
const digits = p => String(p || '').replace(/\D/g, '');
const categoryLabel = c => (c === 'commercial' ? 'Commercial' : 'Residential');
const methodLabel = m => (m === 'whatsapp' ? 'WhatsApp' : m === 'email' ? 'Email' : 'Phone');

export async function rentalEnquiriesPage(content, { onCountChange } = {}) {
  let activeTab = 'new';

  async function render() {
    const tabsHtml = `<div class="tab-row">${TABS.map(t =>
      `<button type="button" class="tab-pill${t.key === activeTab ? ' active' : ''}" data-renq-tab="${t.key}">${t.label}</button>`
    ).join('')}</div>`;
    const head = pageHead('Rental Enquiries', 'Leads from rental listings on keys99.com');
    content.innerHTML = head + tabsHtml + `<div class="empty">Loading…</div>`;

    const tab = TABS.find(t => t.key === activeTab);
    let q = sb.from('rental_property_enquiries').select(SELECT).order('created_at', { ascending: false }).limit(500);
    if (tab.statuses) q = q.in('status', tab.statuses);
    const { data, error } = await q;
    const rows = data || [];

    const body = error
      ? emptyRow(7, error.message)
      : (rows.length ? rows.map(e => `
      <tr>
        <td>${escapeHtml(e.name || '—')}${e.email ? `<div class="proj-code">${escapeHtml(e.email)}</div>` : ''}</td>
        <td>${escapeHtml(e.phone || '—')}</td>
        <td>${e.listing
          ? `<div>${escapeHtml(e.listing.listing_title)}</div><div class="proj-code"><span class="pill kind-${e.listing.property_category === 'commercial' ? 'commercial' : 'residential'}">${escapeHtml(categoryLabel(e.listing.property_category))}</span> ${escapeHtml(place(e.listing))}</div>`
          : '<span class="hint">Listing deleted</span>'}</td>
        <td>${escapeHtml(methodLabel(e.preferred_contact_method))}</td>
        <td class="enq-when"><span>${fmtDate(e.created_at)}</span><small>${escapeHtml(fmtTime(e.created_at))}</small></td>
        <td>${pill(e.status)}</td>
        <td><button type="button" class="icon-btn" data-view-renq="${escapeHtml(e.id)}" title="View" aria-label="View enquiry from ${escapeHtml(e.name || 'visitor')}">${icon('eye', 13)}</button></td>
      </tr>`).join('') : emptyRow(7, activeTab === 'new' ? 'No new rental enquiries.' : 'Nothing here.'));

    content.innerHTML = head + tabsHtml +
      tablePanel(tab.key === 'all' ? 'All Rental Enquiries' : `${tab.label} Rental Enquiries`, '', ['Name', 'Phone', 'Listing', 'Prefers', 'Received', 'Status', 'Actions'], body);

    if (!error) attachListFilters({
      panel: content.querySelector('.panel'), items: rows, rows: [...content.querySelectorAll('tbody tr')],
      stateKey: 'rental-enquiries', title: 'Filter Rental Enquiries', noun: ['enquiry', 'enquiries'],
      searchText: e => [e.name, e.phone, e.email, e.listing?.listing_title, place(e.listing)].filter(Boolean).join(' '),
      searchPlaceholder: 'Search name, phone, email, listing',
      filters: [
        { key: 'status', label: 'Status', get: e => e.status },
        { key: 'category', label: 'Category', get: e => e.listing?.property_category },
        { key: 'city', label: 'City', get: e => e.listing?.cities?.name, raw: true },
        { key: 'listing', label: 'Listing', get: e => e.listing?.listing_title, raw: true },
        { key: 'received', label: 'Received', options: dateRangeOptions(e => e.created_at) }
      ]
    });

    const byId = Object.fromEntries(rows.map(e => [e.id, e]));
    const afterSave = async () => { await render(); onCountChange && onCountChange(); };
    content.querySelectorAll('[data-renq-tab]').forEach(btn => btn.addEventListener('click', () => { activeTab = btn.dataset.renqTab; render(); }));
    content.querySelectorAll('[data-view-renq]').forEach(btn => btn.addEventListener('click', () => viewRentalEnquiry(byId[btn.dataset.viewRenq], afterSave)));
  }

  await render();
}

function viewRentalEnquiry(e, onSaved) {
  const phone = digits(e.phone);
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box" style="max-width:560px">
      <div class="modal-head">
        <div><h2>${escapeHtml(e.name || 'Rental enquiry')}</h2><p>${escapeHtml(e.listing?.listing_title || 'Listing deleted')}${e.listing ? ` · ${escapeHtml(categoryLabel(e.listing.property_category))} rental` : ''}</p></div>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <div class="modal-body">
        <div class="detail-grid" style="margin-bottom:16px">
          <div><b>Phone</b><div>${phone ? `<a href="tel:+${escapeHtml(phone)}">${escapeHtml(e.phone)}</a>` : '—'}</div></div>
          <div><b>WhatsApp</b><div>${phone ? `<a href="https://wa.me/${escapeHtml(phone)}" target="_blank" rel="noopener noreferrer">Open chat</a>` : '—'}</div></div>
          <div><b>Email</b><div>${e.email ? `<a href="mailto:${escapeHtml(e.email)}">${escapeHtml(e.email)}</a>` : '—'}</div></div>
          <div><b>Preferred Contact</b><div>${escapeHtml(methodLabel(e.preferred_contact_method))}</div></div>
          <div><b>Location</b><div>${escapeHtml(place(e.listing) || '—')}</div></div>
          <div><b>Listing Status</b><div>${e.listing ? pill(e.listing.status) : '—'}</div></div>
          <div><b>Received</b><div>${escapeHtml(fmtDateTime(e.created_at))} <span class="hint">(${escapeHtml(timeAgo(e.created_at))})</span></div></div>
        </div>
        ${e.message ? `<div class="field full" style="margin-bottom:16px"><label>Message</label><p class="confirm-message" style="background:var(--bg);padding:10px 12px;border-radius:9px">${escapeHtml(e.message)}</p></div>` : ''}
        <div class="form-grid">
          <div class="field"><label>Status</label>
            <select data-field="status">${STATUSES.map(s => `<option value="${s}"${s === e.status ? ' selected' : ''}>${escapeHtml(s.replace(/^\w/, c => c.toUpperCase()))}</option>`).join('')}</select>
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
    if (status === e.status) { close(); return; }
    const saveBtn = overlay.querySelector('[data-save]');
    saveBtn.disabled = true;
    const { error } = await sb.from('rental_property_enquiries').update({ status }).eq('id', e.id);
    saveBtn.disabled = false;
    if (error) { toast(error.message, true); return; }
    toast('Enquiry updated');
    close();
    onSaved && onSaved();
  });
}
