const loginOverlay = document.getElementById('login-overlay');
document.querySelectorAll('.table-wrap').forEach((wrapper) => wrapper.classList.add('table-responsive-wrapper'));
const nfcForm = document.getElementById('nfc-form');
const nfcInput = document.getElementById('nfc-input');
const activeEventSelect = document.getElementById('active-event-select');
const feedback = document.getElementById('scan-feedback');
const GUILD_TIME_ZONE = 'Asia/Manila';
const ANNOUNCEMENT_REACTIONS = ['👍', '❤️', '🎮', '🔥', '🎉', '👏', '🙌', '😂', '😍', '🤩', '😮', '😢', '🙏', '💯', '🚀', '✅', '👀', '💡', '🏆', '💪'];
const emojiReactionSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function isEmojiReaction(value) {
    return value.length <= 32 && [...emojiReactionSegmenter.segment(value)].length === 1 &&
        /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(value);
}

function getGuildDateParts(date = new Date()) {
    return Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: GUILD_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function getGuildDateString(date = new Date()) {
    const { year, month, day } = getGuildDateParts(date);
    return `${year}-${month}-${day}`;
}

function getGuildCalendarStart(date = new Date()) {
    const { year, month } = getGuildDateParts(date);
    return new Date(Number(year), Number(month) - 1, 1);
}

function formatGuildDate(dateString) {
    const [year, month, day] = dateString.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString(undefined, {
        timeZone: GUILD_TIME_ZONE,
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });

    document.getElementById('events-table-body').addEventListener('change', async (event) => {
        const select = event.target.closest('[data-event-committee]');
        if (!select) return;
        if (!['executive', 'admin'].includes(currentView)) {
            showToast('Only executives and the administrator can edit events.', true);
            await refreshData();
            return;
        }
        const workspaceId = Number(select.value);
        if (!workspaceId) {
            await refreshData();
            showToast('Choose a committee for this event.', true);
            return;
        }
        const reason = promptTaskChangeReason('assigning this event to a committee');
        if (!reason) {
            await refreshData();
            return;
        }
        select.disabled = true;
        try {
            await api(`/api/events/${select.dataset.eventCommittee}`, {
                method: 'PATCH',
                body: JSON.stringify({ workspace_id: workspaceId, reason })
            });
            await refreshData();
            await loadProjectWorkspaceOptions();
            showToast('Event committee updated.');
        } catch (error) {
            showToast(error.message, true);
            await refreshData();
        }
    });
}

let members = [];
let events = [];
let attendance = [];
const attendanceReports = new WeakMap();
let profileAttendance = [];
let profileTasks = [];
let profileTaskPollTimer = null;
let merchItems = [];
let posOrders = [];
const merchCart = new Map();
const formatMerchPrice = (priceCents) => new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'PHP'
}).format(Number(priceCents) / 100);
let pointAdjustments = [];
let repositoryResources = [];
let reimbursementClaims = [];
let repositoryTab = 'templates';
let repositoryCategory = '';
let announcements = [];
const expandedAnnouncementIds = new Set();
let eventTasks = [];
let projectWorkspaces = [];
let projectBoards = [];
let projectBoard = null;
let taskCalendarDate = getGuildCalendarStart();
let archivedTasksView = false;
let pendingTaskStatusChange = null;
let taskFilterMine = false;
let taskFilterOverdue = false;
let taskInspectorTaskId = null;
let taskInspectorDirty = false;
let taskNotifications = [];
let activityCalendarDate = getGuildCalendarStart();
let activityCalendarSelectedDate = getGuildDateString();
let activityCalendarView = 'month';
let taskView = 'table';
let taskInspectorCreateMode = false;
let eventScope = 'active';
let currentView = 'member';
let authenticatedStaff = null;
const pendingAnnouncementReactions = new Set();
const openAnnouncementReactionPickers = new Set();
let scanTimer = null;
let scanInProgress = false;
let syncInProgress = false;
let databaseMode = 'cloud';
let cloudReachable = true;
let offlineCacheWarningShown = false;

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/service-worker.js').catch((error) => {
        console.error('Could not enable offline dashboard support:', error);
    });
}

async function api(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: { 'Content-Type': 'application/json', ...options.headers }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || 'The request could not be completed.');
        error.status = response.status;
        throw error;
    }
    return data;
}

function isNetworkError(error) {
    const offline = !navigator.onLine || error instanceof TypeError;
    if (offline) cloudReachable = false;
    return offline;
}

function normalizeUid(uid) {
    return String(uid || '').trim().replace(/^0x/i, '').replace(/[\s:-]/g, '').toUpperCase();
}

function getAnnouncementReactorId() {
    const key = 'ncgg-announcement-reactor';
    const saved = window.localStorage.getItem(key);
    if (saved && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saved)) {
        return saved.toLowerCase();
    }
    if (!window.crypto?.randomUUID) throw new Error('This browser cannot create a reaction identity. Update your browser and try again.');
    const id = window.crypto.randomUUID();
    window.localStorage.setItem(key, id);
    return id;
}

async function loadAnnouncements() {
    const reactorId = getAnnouncementReactorId();
    return api(`/api/announcements?reactor_id=${encodeURIComponent(reactorId)}`);
}

async function updateNetworkStatus() {
    const queued = await window.offlineStore.listCheckins();
    const badge = document.getElementById('database-status');
    const mobileBadge = document.getElementById('mobile-sync-status');
    if (!navigator.onLine || !cloudReachable) {
        const pending = queued.filter((item) => item.status === 'pending').length;
        const failed = queued.filter((item) => item.status === 'failed').length;
        badge.textContent = `Offline · ${pending} check-ins waiting${failed ? ` · ${failed} need review` : ''}`;
        mobileBadge.innerHTML = `<span class="status-dot offline"></span>Offline${pending ? ` · ${pending} pending` : ''}`;
    } else {
        badge.textContent = databaseMode === 'cloud' ? 'Shared cloud database' : 'Local database';
        mobileBadge.innerHTML = `<span class="status-dot"></span>${databaseMode === 'cloud' ? 'Cloud synced' : 'Local database'}`;
        const failed = queued.filter((item) => item.status === 'failed').length;
        if (failed) badge.textContent += ` · ${failed} need review`;
        else if (queued.some((item) => item.status === 'pending')) badge.textContent += ' · syncing check-ins';
    }
}

async function renderAttendanceWithQueuedCheckins() {
    const queue = await window.offlineStore.listCheckins();
    const pendingLogs = queue.map((item) => ({
        id: `offline-${item.id}`,
        timestamp: item.createdAt,
        event_name: item.eventName,
        points_awarded: item.points,
        member_name: item.memberName,
        custom_id: item.customId,
        offlineStatus: item.status === 'failed' ? `Sync failed: ${item.error}` : 'Waiting to sync'
    }));
    attendance = [...pendingLogs, ...attendance.filter((item) => !String(item.id).startsWith('offline-'))];
    renderAttendance();
    await updateNetworkStatus();
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
}

function canVerifyTaskPoints() {
    return ['executive', 'admin'].includes(currentView);
}

function renderTaskVerificationBadge(task) {
    if (getTaskWorkflowStatus(task) !== 'done') return '';
    const verified = task.points_verified === true || Number(task.points_verified) === 1;
    return `<span class="task-verification-badge ${verified ? 'verified' : 'pending'}">${verified ? 'Verified (+2 pts)' : 'Pending Verification (+2 pts)'}</span>`;
}

function renderTaskVerificationAction(task) {
    if (!canVerifyTaskPoints() || getTaskWorkflowStatus(task) !== 'done' ||
        task.points_verified === true || Number(task.points_verified) === 1) return '';
    return `<button class="button button-secondary task-verify-button" type="button" data-verify-task="${Number(task.id)}">Verify &amp; Award 2 Pts</button>`;
}

function parseGoogleWorkspaceUrl(rawUrl) {
    let url;
    try {
        url = new URL(String(rawUrl || '').trim());
    } catch {
        return null;
    }
    const hostname = url.hostname.toLowerCase();
    if (!['docs.google.com', 'drive.google.com', 'forms.gle'].includes(hostname)) return null;
    const patterns = [
        ['doc', /\/document\/d\/([^/]+)/],
        ['sheet', /\/spreadsheets\/d\/([^/]+)/],
        ['slide', /\/presentation\/d\/([^/]+)/],
        ['form', /\/forms\/d\/(?:e\/)?([^/]+)/],
        ['folder', /\/folders\/([^/?#]+)/],
        ['file', /\/file\/d\/([^/]+)/]
    ];
    const match = patterns.map(([type, pattern]) => [type, url.pathname.match(pattern)]).find(([, result]) => result);
    if (!match) {
        if (hostname !== 'forms.gle') return null;
        const fileId = url.pathname.replace(/^\/+/, '');
        if (!fileId) return null;
        return {
            type: 'form',
            fileId,
            sourceUrl: url.toString(),
            previewUrl: `${url.toString().replace(/[?#].*$/, '')}?embedded=true`,
            copyUrl: '',
            downloadUrl: ''
        };
    }
    const [type, result] = match;
    const fileId = result[1];
    const parsed = { type, fileId, sourceUrl: url.toString(), previewUrl: '', copyUrl: '', downloadUrl: '' };
    if (type === 'doc') {
        parsed.previewUrl = `https://docs.google.com/document/d/${fileId}/preview`;
        parsed.copyUrl = `https://docs.google.com/document/d/${fileId}/copy`;
        parsed.downloadUrl = `https://docs.google.com/document/d/${fileId}/export?format=docx`;
    } else if (type === 'sheet') {
        parsed.previewUrl = `https://docs.google.com/spreadsheets/d/${fileId}/preview`;
        parsed.copyUrl = `https://docs.google.com/spreadsheets/d/${fileId}/copy`;
        parsed.downloadUrl = `https://docs.google.com/spreadsheets/d/${fileId}/export?format=xlsx`;
    } else if (type === 'slide') {
        parsed.previewUrl = `https://docs.google.com/presentation/d/${fileId}/preview`;
        parsed.copyUrl = `https://docs.google.com/presentation/d/${fileId}/copy`;
        parsed.downloadUrl = `https://docs.google.com/presentation/d/${fileId}/export?format=pptx`;
    } else if (type === 'form') {
        parsed.previewUrl = `https://docs.google.com/forms/d/e/${fileId}/viewform?embedded=true`;
    } else if (type === 'folder') {
        parsed.previewUrl = `https://drive.google.com/drive/folders/${fileId}`;
        parsed.downloadUrl = parsed.previewUrl;
    } else {
        parsed.previewUrl = `https://drive.google.com/file/d/${fileId}/preview`;
        parsed.downloadUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
    }
    return parsed;
}

function formatRepositoryDate(value) {
    const date = parseServerTimestamp(value);
    return Number.isNaN(date.valueOf()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatPhpAmount(cents) {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'PHP' }).format(Number(cents || 0) / 100);
}

function showToast(message, isError = false) {
    const toast = document.createElement('div');
    toast.className = `toast${isError ? ' toast-error' : ''}`;
    toast.textContent = message;
    document.getElementById('toast-container').appendChild(toast);
    window.setTimeout(() => toast.remove(), 3600);
}

const repositoryTypeNames = {
    doc: 'Google Doc',
    sheet: 'Google Sheet',
    slide: 'Google Slides',
    form: 'Google Form',
    folder: 'Drive Folder',
    file: 'Drive File'
};

const repositoryTypeIcons = {
    doc: 'D',
    sheet: 'S',
    slide: 'P',
    form: 'F',
    folder: '▰',
    file: '↗'
};

function canManageRepositoryResource(resource) {
    return ['executive', 'admin'].includes(currentView) || resource.created_by_uid === authenticatedStaff?.nfc_uid;
}

function getVisibleRepositoryResources() {
    const search = document.getElementById('repo-search-input').value.trim().toLowerCase();
    return repositoryResources.filter((resource) => {
        const tabMatches = repositoryTab === 'templates'
            ? ['doc', 'sheet', 'slide', 'file'].includes(resource.resource_type)
            : repositoryTab === 'assets'
                ? ['folder', 'file'].includes(resource.resource_type)
                : resource.resource_type === 'form';
        const categoryMatches = !repositoryCategory || resource.category === repositoryCategory;
        const typeMatches = !document.getElementById('repo-type-filter').value ||
            resource.resource_type === document.getElementById('repo-type-filter').value;
        const searchable = `${resource.title} ${resource.description} ${resource.category} ${resource.resource_type}`.toLowerCase();
        return tabMatches && categoryMatches && typeMatches && (!search || searchable.includes(search));
    });
}

function resourceDownloadLinks(resource) {
    if (resource.resource_type === 'folder') {
        return `<a class="button button-secondary" href="${escapeHtml(resource.download_url)}" target="_blank" rel="noopener">Open folder</a>`;
    }
    if (resource.resource_type === 'file') {
        return `<a class="button button-secondary" href="${escapeHtml(resource.download_url)}" target="_blank" rel="noopener">Download</a>`;
    }
    if (resource.resource_type === 'doc') {
        const base = resource.download_url.replace(/format=[^&]+/, 'format=');
        return `<a class="button button-secondary" href="${escapeHtml(base)}docx" target="_blank" rel="noopener">DOCX</a>
            <a class="button button-secondary" href="${escapeHtml(base)}pdf" target="_blank" rel="noopener">PDF</a>`;
    }
    if (resource.resource_type === 'sheet') {
        return `<a class="button button-secondary" href="${escapeHtml(resource.download_url)}" target="_blank" rel="noopener">XLSX</a>`;
    }
    if (resource.resource_type === 'slide') {
        return `<a class="button button-secondary" href="${escapeHtml(resource.download_url)}" target="_blank" rel="noopener">PPTX</a>`;
    }
    return '';
}

function renderRepositoryResources() {
    const grid = document.getElementById(repositoryTab === 'assets' ? 'repo-assets-grid' : 'repo-resource-grid');
    const resources = getVisibleRepositoryResources();
    if (!resources.length) {
        grid.innerHTML = '<p class="empty-state">No repository resources match these filters.</p>';
        return;
    }
    grid.innerHTML = resources.map((resource) => {
        const manage = canManageRepositoryResource(resource);
        const date = formatRepositoryDate(resource.updated_at || resource.created_at);
        return `<article class="repo-resource-card">
            <div class="repo-resource-card-header">
                <span class="repo-resource-type" data-type="${escapeHtml(resource.resource_type)}">${escapeHtml(repositoryTypeIcons[resource.resource_type] || '•')} ${escapeHtml(repositoryTypeNames[resource.resource_type] || resource.resource_type)}</span>
                <span class="repo-category-tag">${escapeHtml(resource.category)}</span>
            </div>
            <h3>${escapeHtml(resource.title)}</h3>
            <p>${escapeHtml(resource.description || 'No description provided.')}</p>
            <span class="repo-resource-meta">Added by ${escapeHtml(resource.created_by_name)}${date ? ` · ${escapeHtml(date)}` : ''}</span>
            <div class="repo-resource-actions">
                <button class="button button-secondary" type="button" data-repo-preview="${escapeHtml(resource.preview_url)}">Preview</button>
                ${resource.copy_url ? `<a class="button button-secondary" href="${escapeHtml(resource.copy_url)}" target="_blank" rel="noopener">Use Template</a>` : ''}
                ${resourceDownloadLinks(resource)}
                ${manage ? `<button class="button button-quiet" type="button" data-repo-edit="${resource.id}">Edit</button>
                    <button class="button button-delete" type="button" data-repo-delete="${resource.id}">Delete</button>` : ''}
            </div>
        </article>`;
    }).join('');
}

function renderPinnedForms() {
    const forms = getVisibleRepositoryResources().filter((resource) => resource.resource_type === 'form');
    const officialForm = forms.find((resource) => resource.title.toLowerCase().includes('financial reimbursement'));
    const cards = [];
    if (officialForm) {
        cards.push(officialForm);
    } else {
        cards.push({
            id: null,
            title: 'Official NCGG Financial Reimbursement Form',
            description: 'Link the official reimbursement form so officers can complete it without leaving the dashboard.',
            preview_url: '',
            source_url: ''
        });
    }
    cards.push(...forms.filter((resource) => resource.id !== officialForm?.id));
    document.getElementById('repo-pinned-forms').innerHTML = cards.map((form) => `<article class="repo-pinned-form">
        <span class="repo-resource-type" data-type="form">F Google Form</span>
        <h3>${escapeHtml(form.title)}</h3>
        <p>${escapeHtml(form.description || 'Linked officer form.')}</p>
        <div class="repo-pinned-form-actions">
            ${form.preview_url
                ? `<button class="button button-primary" type="button" data-repo-preview="${escapeHtml(form.preview_url)}">Open Embedded Form</button>
                    <a class="button button-secondary" href="${escapeHtml(form.source_url)}" target="_blank" rel="noopener">Open in New Tab</a>`
                : '<button class="button button-primary" type="button" data-repo-configure-form>Configure Official Link</button>'}
        </div>
    </article>`).join('');
}

function renderReimbursements() {
    const total = reimbursementClaims.reduce((sum, claim) => sum + Number(claim.amount_cents || 0), 0);
    const pending = reimbursementClaims.filter((claim) => claim.status === 'pending_audit').length;
    const completed = reimbursementClaims.filter((claim) => ['approved', 'disbursed'].includes(claim.status)).length;
    document.getElementById('reimbursement-total').textContent = formatPhpAmount(total);
    document.getElementById('reimbursement-pending').textContent = String(pending);
    document.getElementById('reimbursement-approved').textContent = String(completed);
    document.getElementById('reimbursement-table-body').innerHTML = reimbursementClaims.length
        ? reimbursementClaims.map((claim) => {
            const status = claim.status || 'pending_audit';
            const statusControl = ['executive', 'admin'].includes(currentView)
                ? `<select class="reimbursement-status-select" data-reimbursement-status="${claim.id}" aria-label="Update reimbursement status">
                    ${['pending_audit', 'approved', 'disbursed', 'rejected'].map((value) =>
                        `<option value="${value}"${value === status ? ' selected' : ''}>${escapeHtml(value.replaceAll('_', ' '))}</option>`).join('')}
                </select>`
                : `<span class="reimbursement-status" data-status="${escapeHtml(status)}">${escapeHtml(status.replaceAll('_', ' '))}</span>`;
            return `<tr>
                <td><strong>${escapeHtml(claim.purpose)}</strong><small class="table-subtext">${escapeHtml(claim.account_details)}</small></td>
                <td>${escapeHtml(claim.expense_category)}</td>
                <td><strong>${escapeHtml(formatPhpAmount(claim.amount_cents))}</strong></td>
                <td>${escapeHtml(claim.created_by_name)}<small class="table-subtext">${escapeHtml(claim.created_by_role)}</small></td>
                <td><a href="${escapeHtml(claim.receipt_url)}" target="_blank" rel="noopener">Open receipt</a></td>
                <td>${statusControl}</td>
            </tr>`;
        }).join('')
        : '<tr><td colspan="6" class="empty-cell">No reimbursement claims have been logged.</td></tr>';
}

function renderRepositoryHub() {
    const templates = repositoryResources.filter((resource) => !['form', 'folder'].includes(resource.resource_type)).length;
    const forms = repositoryResources.filter((resource) => resource.resource_type === 'form').length;
    const pending = reimbursementClaims.filter((claim) => claim.status === 'pending_audit').length;
    document.getElementById('repo-kpi-templates').textContent = String(templates);
    document.getElementById('repo-kpi-forms').textContent = String(forms);
    document.getElementById('repo-kpi-pending').textContent = String(pending);
    renderRepositoryResources();
    renderPinnedForms();
    renderReimbursements();
}

async function loadRepositoryData() {
    try {
        const [resources, claims] = await Promise.all([
            api('/api/repository/resources'),
            api('/api/repository/reimbursements')
        ]);
        repositoryResources = resources;
        reimbursementClaims = claims;
        if (typeof window.offlineStore?.replaceRepositoryCache === 'function') {
            await Promise.all([
                window.offlineStore.replaceRepositoryCache('ncgg_repo_cache', resources),
                window.offlineStore.replaceRepositoryCache('ncgg_reimbursements_cache', claims)
            ]);
        }
    } catch (error) {
        if (!isNetworkError(error)) {
            showToast(error.message, true);
            return;
        }
        if (typeof window.offlineStore?.listRepositoryCache === 'function') {
            repositoryResources = await window.offlineStore.listRepositoryCache('ncgg_repo_cache').catch(() => []);
            reimbursementClaims = await window.offlineStore.listRepositoryCache('ncgg_reimbursements_cache').catch(() => []);
            showToast('Offline repository data loaded from this device.', true);
        } else {
            showToast('The repository is unavailable while offline. Reconnect and try again.', true);
        }
    }
    renderRepositoryHub();
}

async function refreshData(syncQueue = true) {
    try {
        const [nextMembers, nextEvents, nextAttendance, nextAnnouncements] = await Promise.all([
            api('/api/members'), api('/api/events'),
            ['officer', 'executive', 'admin'].includes(currentView) ? api('/api/attendance') : Promise.resolve([]),
            loadAnnouncements()
        ]);
        cloudReachable = true;
        members = nextMembers;
        events = nextEvents;
        attendance = nextAttendance;
        announcements = nextAnnouncements;
        pointAdjustments = ['executive', 'admin'].includes(currentView) ? await api('/api/points/adjustments') : [];
        const snapshots = { events, attendance };
        if (currentView === 'admin') {
            snapshots.members = members.filter((member) =>
                member.has_nfc_card !== false && typeof member.nfc_uid === 'string'
            );
        }
        await window.offlineStore.saveSnapshots(snapshots);
        renderDashboard();
        renderMembers();
        renderEvents();
        renderAttendanceReportOptions();
        if (['officer', 'executive', 'admin'].includes(currentView)) await loadEventAttendanceReport();
        renderEventOptions();
        renderPointsMemberOptions();
        renderPointHistory();
        renderStaffPasswordOptions();
        renderAnnouncements();
        renderTaskEventOptions();
        renderTaskAssigneeOptions();
        try {
            await loadMerch();
        } catch (error) {
            if (!isNetworkError(error)) showToast(error.message, true);
        }
        if (authenticatedStaff) {
            try {
                await loadProfile();
            } catch (error) {
                if (!isNetworkError(error)) showToast(error.message, true);
            }
        }
        if (currentView !== 'member' && document.getElementById('tab-tasks').classList.contains('hidden') === false) {
            await loadEventTasks();
        }
        await renderAttendanceWithQueuedCheckins();
        if (syncQueue) void syncOfflineCheckins();
    } catch (error) {
        if (error.message.includes('Sign in with a staff')) setView('member');
        if (!isNetworkError(error)) {
            showToast(error.message || 'Could not connect to the dashboard database.', true);
            return;
        }
        try {
            const [cachedMembers, cachedEvents, cachedAttendance] = await Promise.all([
                window.offlineStore.getSnapshot('members'),
                window.offlineStore.getSnapshot('events'),
                window.offlineStore.getSnapshot('attendance')
            ]);
            members = cachedMembers || [];
            events = cachedEvents || [];
            attendance = cachedAttendance || [];
            pointAdjustments = [];
            renderDashboard();
            renderMembers();
            renderEvents();
            renderEventOptions();
            renderPointsMemberOptions();
            renderPointHistory();
            renderStaffPasswordOptions();
            announcements = [];
            renderAnnouncements();
            renderTaskEventOptions();
            renderTaskAssigneeOptions();
            await renderAttendanceWithQueuedCheckins();
            if ((!cachedMembers || !cachedEvents) && !offlineCacheWarningShown) {
                offlineCacheWarningShown = true;
                showToast('Offline. Open the dashboard online once while signed in to cache the roster and events for offline check-ins.', true);
            }
        } catch (storageError) {
            console.error('Could not load the offline dashboard cache:', storageError);
            showToast('Offline data could not be loaded on this device.', true);
        }
    }
}

function parseServerTimestamp(value) {
    if (!value) return null;
    const text = String(value);
    return new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(text) ? text : `${text}Z`);
}

function renderStaffPasswordOptions() {
    const selects = [
        document.getElementById('staff-password-guild-id'),
        document.getElementById('nfc-card-guild-id')
    ].filter(Boolean);
    const accounts = members.filter((member) => member.role !== 'Admin' || member.custom_id === 'NCGG-001');
    for (const select of selects) {
        const selected = select.value;
        select.innerHTML = '<option value="">Select an account</option>' + accounts.map((member) =>
            `<option value="${escapeHtml(member.custom_id)}">${escapeHtml(member.name)} · ${escapeHtml(member.custom_id)} · ${escapeHtml(member.role)}${select.id === 'nfc-card-guild-id' ? (member.has_nfc_card ? ' · card linked' : ' · no card yet') : ''}</option>`
        ).join('');
        if (accounts.some((member) => member.custom_id === selected)) select.value = selected;
    }
}

function renderAnnouncements() {
    const container = document.getElementById('announcements-list');
    const countLabel = document.getElementById('announcement-count');
    const searchTerm = document.getElementById('announcement-search').value.trim().toLocaleLowerCase();
    const selectedRole = document.getElementById('announcement-role-filter').value.toLocaleLowerCase();
    const fromDate = document.getElementById('announcement-date-from').value;
    const toDate = document.getElementById('announcement-date-to').value;
    const sortOrder = document.getElementById('announcement-sort').value;
    const visibleAnnouncements = announcements.filter((announcement) => {
        const content = `${announcement.title} ${announcement.body} ${announcement.author_name} ${announcement.author_role} ${announcement.media_filename || ''}`.toLocaleLowerCase();
        const createdAt = parseServerTimestamp(announcement.created_at);
        const announcementDate = createdAt && !Number.isNaN(createdAt.valueOf()) ? getGuildDateString(createdAt) : '';
        return (!searchTerm || content.includes(searchTerm))
            && (!selectedRole || String(announcement.author_role).toLocaleLowerCase() === selectedRole)
            && (!fromDate || (announcementDate && announcementDate >= fromDate))
            && (!toDate || (announcementDate && announcementDate <= toDate));
    }).sort((left, right) => {
        const leftTime = parseServerTimestamp(left.created_at)?.valueOf() || 0;
        const rightTime = parseServerTimestamp(right.created_at)?.valueOf() || 0;
        return (sortOrder === 'oldest' ? leftTime - rightTime : rightTime - leftTime) || Number(right.id) - Number(left.id);
    });
    countLabel.textContent = visibleAnnouncements.length === announcements.length
        ? `${announcements.length} ${announcements.length === 1 ? 'POST' : 'POSTS'}`
        : `${visibleAnnouncements.length} OF ${announcements.length} POSTS`;
    if (!announcements.length) {
        container.innerHTML = '<div class="empty-state">No announcements yet.</div>';
        return;
    }
    if (!visibleAnnouncements.length) {
        container.innerHTML = '<div class="empty-state announcement-empty">No announcements match these filters. Try changing your search or date range.</div>';
        return;
    }
    container.innerHTML = visibleAnnouncements.map((announcement) => {
        const date = parseServerTimestamp(announcement.created_at);
        const dateText = date && !Number.isNaN(date.valueOf())
            ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
            : '';
        const announcementId = Number(announcement.id);
        const expanded = expandedAnnouncementIds.has(announcementId);
        const reactionCounts = announcement.reaction_counts || {};
        const visibleReactions = [...new Set([
            ...ANNOUNCEMENT_REACTIONS.filter((reaction) =>
                ['👍', '❤️', '🎮', '🔥'].includes(reaction)
                || Number(reactionCounts[reaction] || 0) > 0
                || announcement.user_reaction === reaction
            ),
            ...Object.keys(reactionCounts).filter((reaction) => Number(reactionCounts[reaction]) > 0),
            ...(announcement.user_reaction ? [announcement.user_reaction] : [])
        ])];
        const pickerOpen = openAnnouncementReactionPickers.has(announcementId);
        const preview = String(announcement.body || '').replace(/\s+/g, ' ').trim();
        return `<article class="panel announcement-card" data-announcement-id="${announcementId}">
            <button class="announcement-summary" type="button" data-toggle-announcement="${announcementId}" aria-expanded="${expanded}">
                <span class="announcement-heading">
                    <span class="announcement-title">${escapeHtml(announcement.title)}</span>
                    <span class="announcement-meta"><span class="announcement-role-pill">${escapeHtml(announcement.author_role)}</span><span>${escapeHtml(announcement.author_name)}${dateText ? ` · ${escapeHtml(dateText)}` : ''}</span></span>
                    <span class="announcement-preview">${escapeHtml(preview)}</span>
                </span>
                <span class="announcement-expand${expanded ? ' expanded' : ''}" aria-hidden="true"></span>
            </button>
            <div class="announcement-reactions" role="group" aria-label="Reactions">
                ${visibleReactions.map((reaction) => {
                    const count = Number(reactionCounts[reaction] || 0);
                    const selected = announcement.user_reaction === reaction;
                    return `<button class="announcement-reaction${selected ? ' selected' : ''}" type="button" data-announcement-reaction="${announcementId}" data-reaction="${reaction}" aria-pressed="${selected}" aria-label="${reaction} reaction, ${count} ${count === 1 ? 'reaction' : 'reactions'}"${pendingAnnouncementReactions.has(announcementId) ? ' disabled' : ''}>
                        <span aria-hidden="true">${reaction}</span><span>${count}</span>
                    </button>`;
                }).join('')}
                <button class="announcement-add-reaction" type="button" data-reaction-picker="${announcementId}" aria-expanded="${pickerOpen}" aria-label="${pickerOpen ? 'Close' : 'Add'} an emoji reaction">＋</button>
            </div>
            ${pickerOpen ? `<div class="announcement-emoji-picker" role="group" aria-label="Choose an emoji reaction">${ANNOUNCEMENT_REACTIONS.map((reaction) =>
                `<button class="announcement-emoji-option${announcement.user_reaction === reaction ? ' selected' : ''}" type="button" data-announcement-reaction="${announcementId}" data-reaction="${reaction}" aria-label="React with ${reaction}" aria-pressed="${announcement.user_reaction === reaction}"${pendingAnnouncementReactions.has(announcementId) ? ' disabled' : ''}>${reaction}</button>`
            ).join('')}
                <div class="announcement-custom-reaction">
                    <label for="announcement-custom-reaction-${announcementId}">Use any emoji</label>
                    <div><input class="field" id="announcement-custom-reaction-${announcementId}" type="text" maxlength="32" inputmode="text" placeholder="Paste an emoji" aria-label="Enter a custom emoji reaction" data-custom-reaction-input="${announcementId}">
                    <button class="button button-secondary" type="button" data-custom-reaction="${announcementId}"${pendingAnnouncementReactions.has(announcementId) ? ' disabled' : ''}>React</button></div>
                </div>
            </div>` : ''}
            <div class="announcement-expanded${expanded ? '' : ' hidden'}">
                <p class="announcement-body">${escapeHtml(announcement.body)}</p>
                ${announcement.media_type?.startsWith('image/')
        ? `<img class="announcement-media" src="/api/announcements/${announcementId}/media" alt="${escapeHtml(announcement.media_filename || 'Announcement image')}" loading="lazy">`
        : announcement.media_type?.startsWith('video/')
            ? `<video class="announcement-media" controls preload="metadata"><source src="/api/announcements/${announcementId}/media" type="${escapeHtml(announcement.media_type)}">Your browser cannot play this video.</video>`
            : ''}
            </div>
        </article>`;
    }).join('');
}

function projectStatusOptions(selected) {
    return ['Not started', 'Working on it', 'Stuck', 'Done'].map((status) =>
        `<option value="${status}"${status === selected ? ' selected' : ''}>${status}</option>`
    ).join('');
}

function renderProjectBoard() {
    const container = document.getElementById('project-group-list');
    const staffOptions = members
        .filter((member) => ['Officer', 'Executive', 'Admin'].includes(member.role) && member.custom_id)
        .map((member) => `<option value="${escapeHtml(member.custom_id)}">${escapeHtml(member.name)} · ${escapeHtml(member.custom_id)}</option>`)
        .join('');
    container.innerHTML = projectBoard.groups.length ? projectBoard.groups.map((group) => `
        <section class="project-group panel" data-project-group="${Number(group.id)}">
            <div class="project-group-heading"><h3>${escapeHtml(group.name)}</h3><span>${group.items.length} ${group.items.length === 1 ? 'item' : 'items'}</span></div>
            <div class="project-table-wrap">
                <table class="project-table">
                    <thead><tr><th>Item</th><th>Status</th><th>Assignee</th><th>Due date</th></tr></thead>
                    <tbody>${group.items.map((item) => `<tr data-project-item="${Number(item.id)}">
                        <td><input class="field project-cell-title" data-project-field="title" aria-label="Item name" value="${escapeHtml(item.title)}" maxlength="160"></td>
                        <td><select class="field project-status status-${item.status.toLowerCase().replace(/\s+/g, '-')}" data-project-field="status" aria-label="Status">${projectStatusOptions(item.status)}</select></td>
                        <td><select class="field" data-project-field="assignee" aria-label="Assignee"><option value="">Unassigned</option>${staffOptions.replace(`value="${escapeHtml(item.assignee)}"`, `value="${escapeHtml(item.assignee)}" selected`)}</select></td>
                        <td><input class="field project-date-field" type="date" data-project-field="due_date" aria-label="Due date" value="${escapeHtml(item.due_date || '')}"></td>
                    </tr>`).join('')}</tbody>
                </table>
            </div>
            <form class="project-add-item-form" data-project-add-item="${Number(group.id)}">
                <input class="field" name="title" maxlength="160" required placeholder="Add an item to ${escapeHtml(group.name)}">
                <button class="button button-secondary" type="submit">＋ Add item</button>
            </form>
        </section>
    `).join('') : '<div class="empty-state">No groups yet. Add a group to begin organizing items.</div>';
}

async function loadProjectBoard(boardId) {
    if (!boardId) {
        projectBoard = null;
        document.getElementById('project-board-view').classList.add('hidden');
        document.getElementById('project-empty-state').classList.toggle('hidden', projectWorkspaces.length === 0);
        return;
    }
    projectBoard = await api(`/api/project-boards/${encodeURIComponent(boardId)}`);
    const workspace = projectWorkspaces.find((item) => String(item.id) === String(projectBoard.workspace_id));
    document.getElementById('project-workspace-name').textContent = workspace?.name || '';
    document.getElementById('project-board-name').textContent = projectBoard.name;
    document.getElementById('project-board-view').classList.remove('hidden');
    document.getElementById('project-empty-state').classList.add('hidden');
    renderProjectBoard();
}

async function loadProjectBoards(workspaceId, selectedBoardId = '') {
    const select = document.getElementById('project-board-select');
    const createButton = document.getElementById('project-new-board');
    if (!workspaceId) {
        projectBoards = [];
        select.innerHTML = '<option value="">Select board</option>';
        select.disabled = true;
        createButton.disabled = true;
        document.getElementById('project-empty-state-title').textContent = 'Start a project workspace';
        document.getElementById('project-empty-state-description').textContent = 'Create a workspace for a team, then add a board to organize its work.';
        document.querySelector('[data-create-workspace]').classList.remove('hidden');
        document.querySelector('[data-create-board]').classList.add('hidden');
        await loadProjectBoard('');
        return;
    }
    projectBoards = await api(`/api/project-workspaces/${encodeURIComponent(workspaceId)}/boards`);
    select.innerHTML = '<option value="">Select board</option>' + projectBoards.map((board) =>
        `<option value="${Number(board.id)}">${escapeHtml(board.name)}</option>`
    ).join('');
    select.disabled = false;
    createButton.disabled = false;
    if (!projectBoards.length) {
        projectBoard = null;
        document.getElementById('project-board-view').classList.add('hidden');
        document.getElementById('project-empty-state').classList.remove('hidden');
        document.getElementById('project-empty-state-title').textContent = 'Workspace created';
        document.getElementById('project-empty-state-description').textContent = 'Add a board to organize project work and create quests linked to this workspace.';
        document.querySelector('[data-create-workspace]').classList.add('hidden');
        document.querySelector('[data-create-board]').classList.remove('hidden');
        return;
    }
    document.getElementById('project-empty-state').classList.add('hidden');
    const nextBoardId = projectBoards.some((board) => String(board.id) === String(selectedBoardId))
        ? String(selectedBoardId)
        : projectBoards.length ? String(projectBoards[0].id) : '';
    select.value = nextBoardId;
    await loadProjectBoard(nextBoardId);
}

async function loadProjectWorkspaces(selectedWorkspaceId = '') {
    projectWorkspaces = await api('/api/project-workspaces');
    updateTaskWorkspaceOptions();
    renderEvents();
    const select = document.getElementById('project-workspace-select');
    select.innerHTML = '<option value="">Select workspace</option>' + projectWorkspaces.map((workspace) =>
        `<option value="${Number(workspace.id)}">${escapeHtml(workspace.name)}</option>`
    ).join('');
    const nextWorkspaceId = projectWorkspaces.some((workspace) => String(workspace.id) === String(selectedWorkspaceId))
        ? String(selectedWorkspaceId)
        : projectWorkspaces.length ? String(projectWorkspaces[0].id) : '';
    select.value = nextWorkspaceId;
    await loadProjectBoards(nextWorkspaceId);
    if (!projectWorkspaces.length) {
        document.getElementById('project-board-view').classList.add('hidden');
        document.getElementById('project-empty-state').classList.remove('hidden');
    }
}

async function loadProjectWorkspaceOptions() {
    projectWorkspaces = await api('/api/project-workspaces');
    updateTaskWorkspaceOptions();
    renderEvents();
}

function updateTaskWorkspaceOptions() {
    const filter = document.getElementById('task-workspace-filter');
    if (filter) {
        const selectedFilter = filter.value;
        filter.innerHTML = '<option value="">All committees</option>' + projectWorkspaces.map((workspace) =>
            `<option value="${Number(workspace.id)}">${escapeHtml(workspace.name)}</option>`
        ).join('');
        if (projectWorkspaces.some((workspace) => String(workspace.id) === selectedFilter)) filter.value = selectedFilter;
    }
    const eventWorkspace = document.getElementById('event-workspace');
    if (eventWorkspace) {
        const selectedEventWorkspace = eventWorkspace.value;
        eventWorkspace.innerHTML = '<option value="">Select a committee</option>' + projectWorkspaces.map((workspace) =>
            `<option value="${Number(workspace.id)}">${escapeHtml(workspace.name)}</option>`
        ).join('');
        if (projectWorkspaces.some((workspace) => String(workspace.id) === selectedEventWorkspace)) eventWorkspace.value = selectedEventWorkspace;
        else if (!selectedEventWorkspace) {
            const general = projectWorkspaces.find((workspace) => workspace.name.toLowerCase() === 'general');
            if (general) eventWorkspace.value = String(general.id);
        }
    }
    renderTaskEventOptions();
}

function renderTaskEventOptions() {
    const select = document.getElementById('task-event-select');
    if (!select) return;
    const selected = select.value;
    const workspaceFilter = document.getElementById('task-workspace-filter').value;
    const visibleEvents = events.filter((event) =>
        !workspaceFilter || String(event.workspace_id) === workspaceFilter
    );
    select.innerHTML = '<option value="">All events</option>' + visibleEvents.map((event) =>
        `<option value="${Number(event.id)}">${escapeHtml(event.workspace_name || 'Unassigned committee')} / ${escapeHtml(event.name)} · ${escapeHtml(event.event_date)}</option>`
    ).join('');
    if (visibleEvents.some((event) => String(event.id) === selected)) select.value = selected;
    else select.value = '';
    const selectedEvent = events.find((event) => String(event.id) === select.value);
    const note = document.getElementById('task-selected-event-note');
    if (note) note.textContent = selectedEvent
        ? `${selectedEvent.workspace_name || 'Unassigned committee'} / ${selectedEvent.name} · ${selectedEvent.event_date}`
        : 'All events · committee-level tasks included';
}

function renderTaskAssigneeOptions() {
    const guildMembers = members.filter((member) => member.custom_id);
    const options = guildMembers.map((member) =>
        `<option value="${escapeHtml(member.custom_id)}">${escapeHtml(member.name)} · ${escapeHtml(member.custom_id)} · ${escapeHtml(member.role)}</option>`
    ).join('');
    const filterSelect = document.getElementById('task-filter-assignee');
    if (filterSelect) {
        const selected = filterSelect.value;
        filterSelect.innerHTML = '<option value="">All assignees</option>' + options;
        if (guildMembers.some((member) => member.custom_id === selected)) filterSelect.value = selected;
    }
}

async function loadEventTasks() {
    const eventId = document.getElementById('task-event-select').value;
    const container = document.getElementById('event-task-list');
    try {
        const params = new URLSearchParams({ archived: String(archivedTasksView) });
        if (eventId) params.set('event_id', eventId);
        const workspaceId = document.getElementById('task-workspace-filter').value;
        if (workspaceId) params.set('workspace_id', workspaceId);
        eventTasks = await api(`/api/tasks?${params.toString()}`);
        const archiveButton = document.getElementById('task-toggle-archived');
        archiveButton.textContent = archivedTasksView ? 'View active tasks' : 'View archived';
        archiveButton.setAttribute('aria-pressed', String(archivedTasksView));
        renderEventTasks();
        void loadTaskAuditLog();
    } catch (error) {
        container.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    }


    async function loadTaskNotifications() {
        const role = String(authenticatedStaff?.role || '').toLowerCase();
        const wrap = document.getElementById('task-notification-wrap');
        if (!['admin', 'executive'].includes(role)) {
            wrap.classList.add('hidden');
            return;
        }
        wrap.classList.remove('hidden');
        try {
            taskNotifications = await api('/api/notifications');
            const unread = taskNotifications.filter((item) => !item.is_read).length;
            const badge = document.getElementById('task-notification-count');
            badge.textContent = String(unread);
            badge.classList.toggle('hidden', unread === 0);
            document.getElementById('task-notification-dropdown').innerHTML = taskNotifications.length
                ? taskNotifications.map((item) => `<button type="button" class="task-notification-item${item.is_read ? '' : ' unread'}" data-task-notification="${Number(item.task_id)}"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.message)}</span></button>`).join('')
                : '<p class="task-notification-empty">No review requests.</p>';
        } catch (error) {
            console.error('Could not load task notifications:', error);
        }
    }

    document.getElementById('task-notification-bell').addEventListener('click', (event) => {
        event.stopPropagation();
        document.getElementById('task-notification-dropdown').classList.toggle('hidden');
    });
    document.getElementById('task-notification-dropdown').addEventListener('click', (event) => {
        const item = event.target.closest('[data-task-notification]');
        if (!item) return;
        openTab('tab-tasks');
        openTaskInspector(Number(item.dataset.taskNotification));
        document.getElementById('task-notification-dropdown').classList.add('hidden');
    });
    document.addEventListener('click', (event) => {
        if (!event.target.closest('#task-notification-wrap')) {
            document.getElementById('task-notification-dropdown').classList.add('hidden');
        }
    });
}

const TASK_WORKFLOW_STATUSES = [
    { value: 'in_progress', label: 'Working on it', legacy: 'Open' },
    { value: 'todo', label: 'To Do', legacy: 'Not started' },
    { value: 'review', label: 'In Review', legacy: 'Open' },
    { value: 'done', label: 'Done', legacy: 'Complete' },
    { value: 'stuck', label: 'Stuck', legacy: 'Open' }
];
const TASK_WORKFLOW_PRIORITIES = [
    { value: 'urgent', label: 'Critical', legacy: 'High' },
    { value: 'high', label: 'High', legacy: 'High' },
    { value: 'medium', label: 'Medium', legacy: 'Medium' },
    { value: 'low', label: 'Low', legacy: 'Low' }
];

function getTaskWorkflowStatus(task) {
    const raw = String(task.workflow_status || task.status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const aliases = {
        not_started: 'todo',
        to_do: 'todo',
        open: 'in_progress',
        working_on_it: 'in_progress',
        in_review: 'review',
        complete: 'done',
        completed: 'done'
    };
    const status = aliases[raw] || raw;
    if (TASK_WORKFLOW_STATUSES.some((item) => item.value === status)) return status;
    return Number(task.progress) >= 100 ? 'done' : Number(task.progress) > 0 ? 'in_progress' : 'todo';
}

function getTaskWorkflowPriority(task) {
    const raw = String(task.workflow_priority || task.priority || 'medium').trim().toLowerCase();
    return raw === 'critical' ? 'urgent'
        : TASK_WORKFLOW_PRIORITIES.some((item) => item.value === raw) ? raw
            : raw === 'high' ? 'high' : raw === 'low' ? 'low' : 'medium';
}

function taskStatusLabel(status) {
    return TASK_WORKFLOW_STATUSES.find((item) => item.value === status)?.label || 'To Do';
}

function taskLegacyStatus(status) {
    return TASK_WORKFLOW_STATUSES.find((item) => item.value === status)?.legacy || 'Not started';
}

function taskLegacyPriority(priority) {
    return TASK_WORKFLOW_PRIORITIES.find((item) => item.value === priority)?.legacy || 'Medium';
}

function promptTaskChangeReason(action) {
    const entered = window.prompt(`Why are you ${action}?`);
    if (entered === null) return null;
    const reason = entered.trim();
    if (!reason || reason.length > 500) {
        showToast('Enter a reason of 1 to 500 characters.', true);
        return null;
    }
    return reason;
}

function openTaskStatusDialog(task, nextStatus) {
    const currentStatus = getTaskWorkflowStatus(task);
    pendingTaskStatusChange = { taskId: Number(task.id), nextStatus };
    document.getElementById('task-status-dialog-summary').textContent =
        `${task.title} · ${taskStatusLabel(currentStatus)} → ${taskStatusLabel(nextStatus)}`;
    document.getElementById('task-status-reason').value = '';
    document.getElementById('task-status-dialog').showModal();
    document.getElementById('task-status-reason').focus();
}

function formatTaskAuditChanges(entry) {
    let changes;
    try {
        changes = JSON.parse(entry.changes_json || '[]');
    } catch {
        return escapeHtml(entry.changes_json || '');
    }
    return changes.map((change) => {
        const formatValue = (value) => Array.isArray(value)
            ? value.join(', ') || '—'
            : value === null || value === '' ? '—' : String(value);
        return `${escapeHtml(change.field)}: ${escapeHtml(formatValue(change.before))} → ${escapeHtml(formatValue(change.after))}`;
    }).join('<br>');
}

async function loadTaskAuditLog() {
    const tbody = document.getElementById('task-audit-body');
    try {
        const logs = await api('/api/task-audit');
        tbody.innerHTML = logs.length ? logs.map((entry) => {
            const timestamp = parseServerTimestamp(entry.created_at);
            const time = timestamp && !Number.isNaN(timestamp.valueOf()) ? timestamp.toLocaleString() : entry.created_at;
            let action = { updated: 'Updated', resolved: 'Resolved', deleted: 'Deleted' }[entry.action] || entry.action;
            if (entry.action === 'updated') {
                try {
                    const archivedChange = JSON.parse(entry.changes_json || '[]').find((change) => change.field === 'archived');
                    if (archivedChange) action = archivedChange.after ? 'Archived' : 'Restored';
                } catch {
                    action = 'Updated';
                }
            }
            return `<tr><td>${escapeHtml(String(time || ''))}</td><td><strong>${escapeHtml(entry.task_title)}</strong><small class="table-subtext">Task #${Number(entry.task_id)}</small></td>
                <td>${escapeHtml(action)}</td><td>${escapeHtml(entry.actor_name)}<small class="table-subtext">${escapeHtml(entry.actor_id)} · ${escapeHtml(entry.actor_role)}</small></td>
                <td>${escapeHtml(entry.reason)}</td><td class="task-audit-changes">${formatTaskAuditChanges(entry)}</td></tr>`;
        }).join('') : '<tr><td class="empty-cell" colspan="6">No task changes have been recorded.</td></tr>';
    } catch (error) {
        tbody.innerHTML = `<tr><td class="empty-cell" colspan="6">${escapeHtml(error.message)}</td></tr>`;
    }
}

function renderEventTasksLegacy() {
    const container = document.getElementById('event-task-list');
    const collapsedLaneKeys = new Set(Array.from(
        container.querySelectorAll('.task-assignee-lane:not([open])'),
        (lane) => lane.dataset.assigneeKey
    ));
    const waitingListWasOpen = container.querySelector('.task-waiting-list')?.open ?? false;
    const expandedTaskIds = new Set(Array.from(
        container.querySelectorAll('.task-details[open]'),
        (details) => details.closest('[data-task-card]')?.dataset.taskCard
    ).filter(Boolean));
    const statusFilter = document.getElementById('task-filter-status').value;
    const priorityFilter = document.getElementById('task-filter-priority').value;
    const assigneeFilter = document.getElementById('task-filter-assignee').value;
    const search = document.getElementById('task-search').value.trim().toLowerCase();
    const statusForTask = (task) => task.status || (Number(task.progress) >= 100 ? 'Complete' : Number(task.progress) > 0 ? 'Open' : 'Not started');
    const visibleTasks = eventTasks.filter((task) => {
        const assignees = task.assignees || [];
        const assigneeMembers = members.filter((member) => assignees.includes(member.custom_id));
        const searchable = `${task.title} ${task.committee} ${task.description} ${assigneeMembers.map((member) => `${member.name} ${member.custom_id}`).join(' ')}`.toLowerCase();
        return (!statusFilter || statusForTask(task) === statusFilter)
            && (!priorityFilter || task.priority === priorityFilter)
            && (!assigneeFilter || assignees.includes(assigneeFilter))
            && (!search || searchable.includes(search));
    });
    const filterValues = [
        ['task-search', 'Search', (value) => value],
        ['task-filter-status', 'Status', (value) => ({ 'Not started': 'Not started', Open: 'In progress', Complete: 'Completed' })[value] || value],
        ['task-filter-priority', 'Priority', (value) => value],
        ['task-filter-assignee', 'Assignee', (value) => members.find((member) => member.custom_id === value)?.name || value]
    ];
    const activeFilters = filterValues
        .map(([id, label, format]) => {
            const value = document.getElementById(id).value.trim();
            return value ? { id, label, value: format(value) } : null;
        })
        .filter(Boolean);
    const activeFilterCount = document.getElementById('task-active-filter-count');
    activeFilterCount.textContent = String(activeFilters.length);
    activeFilterCount.classList.toggle('hidden', activeFilters.length === 0);
    document.getElementById('task-active-filters').innerHTML = activeFilters.map(({ id, label, value }) =>
        `<button class="task-active-filter" type="button" data-task-clear-filter="${id}" aria-label="Clear ${label} filter">${escapeHtml(label)}: ${escapeHtml(value)} <span aria-hidden="true">×</span></button>`
    ).join('');
    document.getElementById('task-active-filters').classList.toggle('hidden', activeFilters.length === 0);
    const completedCount = visibleTasks.filter((task) => statusForTask(task) === 'Complete').length;
    const totalProgress = visibleTasks.length
        ? Math.round(visibleTasks.reduce((total, task) => total + (statusForTask(task) === 'Complete' ? 100 : Number(task.progress || 0)), 0) / visibleTasks.length)
        : 0;
    document.getElementById('task-summary-pill').textContent =
        `${totalProgress}% · ${visibleTasks.length} ${visibleTasks.length === 1 ? 'task' : 'tasks'}`;
    const selectedWorkspace = projectWorkspaces.find((workspace) =>
        String(workspace.id) === document.getElementById('task-workspace-filter').value
    );
    const selectedEvent = events.find((item) => String(item.id) === document.getElementById('task-event-select').value);
    document.getElementById('task-breadcrumb').textContent =
        `NCGG / ${selectedWorkspace?.name || 'All committees'} / ${selectedEvent?.name || 'All events'}`;
    const lanes = [
        { status: 'Not started', label: 'To Do', className: 'todo' },
        { status: 'Open', label: 'In progress', className: 'in-progress' },
        { status: 'Complete', label: 'Done', className: 'done' }
    ];
    const renderTaskCard = (task, waiting = false, laneKey = 'waiting') => {
            const taskId = Number(task.id);
            const cardKey = encodeURIComponent(String(laneKey));
            const formId = `task-update-${taskId}-${cardKey}`;
            const priority = String(task.priority || 'Medium');
            const status = statusForTask(task);
            const taskAssigneeIds = task.assignees || [];
            const taskMembers = members.filter((member) => member.custom_id);
            const subtasks = task.subtasks || [];
            const comments = task.comments || [];
            const attachments = task.attachments || [];
            const completedSubtasks = subtasks.filter((subtask) => subtask.completed === true || Number(subtask.completed) === 1).length;
            const progress = status === 'Complete' ? 100 : Math.max(0, Math.min(100, Number(task.progress || 0)));
            const isOverdue = task.deadline && task.deadline < getGuildDateString() && status !== 'Complete';
            const lastUpdated = parseServerTimestamp(task.progress_updated_at || task.updated_at);
            const lastUpdatedText = lastUpdated && !Number.isNaN(lastUpdated.valueOf())
                ? lastUpdated.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
                : '—';
            const detailCount = `${completedSubtasks}/${subtasks.length} steps · ${comments.length} comments · ${attachments.length + (task.link_url ? 1 : 0)} files`;
            const assigneeDisplay = taskMembers.filter((member) => taskAssigneeIds.includes(member.custom_id));
            const stepCount = Math.max(3, Math.min(5, subtasks.length || 3));
            const completeSteps = subtasks.length
                ? Math.round(completedSubtasks / subtasks.length * stepCount)
                : Math.round(progress / 100 * stepCount);

            return `<article class="task-board-card${waiting ? ' task-waiting-card' : ''}" id="task-row-${taskId}-${cardKey}" data-task-card="${taskId}" draggable="true" aria-label="Task: ${escapeHtml(task.title)}">
                <form id="${formId}" data-task-update="${taskId}"></form>
                <div class="task-card-topline">
                    <span class="task-committee-label">${escapeHtml(task.committee)}</span>
                    <span class="task-card-badges">
                        <button class="task-status-pill status-${status.toLowerCase().replace(/\s+/g, '-')}" type="button" data-task-status-action="${taskId}" aria-label="Change status from ${escapeHtml(status)} for ${escapeHtml(task.title)}" title="Click to move this task to the next status">${status === 'Complete' ? 'Done' : status === 'Open' ? 'In progress' : 'To Do'}</button>
                        <span class="task-priority-badge priority-${priority.toLowerCase()}"><span aria-hidden="true"></span>${escapeHtml(priority)}</span>
                    </span>
                </div>
                <h3 class="task-card-title">${escapeHtml(task.title)}</h3>
                <p class="task-card-context">${escapeHtml(task.workspace_name || task.committee || 'General')} / ${escapeHtml(task.event_name || 'Committee-level task')}</p>
                ${task.description ? `<p class="task-card-description">${escapeHtml(task.description)}</p>` : ''}
                <div class="task-card-progress"><div><span>${subtasks.length ? `${completedSubtasks}/${subtasks.length} steps` : 'Progress'}</span><strong>${progress}%</strong></div><span class="task-step-indicator" role="img" aria-label="${progress}% progress">${Array.from({ length: stepCount }, (_, index) => `<i${index < completeSteps ? ' class="complete"' : ''}></i>`).join('')}</span></div>
                <div class="task-card-meta">
                    <span class="task-card-deadline${isOverdue ? ' overdue' : ''}">${task.deadline ? `${isOverdue ? 'Overdue · ' : 'Due '}${escapeHtml(formatGuildDate(task.deadline))}` : 'No deadline'}</span>
                    <span class="task-card-assignees" aria-label="${assigneeDisplay.length ? 'Assigned to ' + assigneeDisplay.map((member) => member.name).join(', ') : 'Unassigned'}">
                        ${assigneeDisplay.length ? assigneeDisplay.slice(0, 3).map((member) => `<span class="task-assignee-avatar" title="${escapeHtml(member.name)}">${escapeHtml(member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span>`).join('') : '<span class="task-unassigned">Unassigned</span>'}
                        ${assigneeDisplay.length > 3 ? `<span class="task-assignee-extra">+${assigneeDisplay.length - 3}</span>` : ''}
                    </span>
                </div>
                <details class="task-details"${expandedTaskIds.has(String(taskId)) ? ' open' : ''}>
                    <summary><span>${detailCount}</span><span class="task-card-details-toggle">Details</span></summary>
                    <div class="task-details-content">
                        <section class="task-card-settings">
                            <h4>Schedule &amp; ownership</h4>
                            <div class="task-card-settings-grid">
                                <label>PRIORITY<select class="field task-priority-select priority-${priority.toLowerCase()}" name="priority" form="${formId}" aria-label="Priority for ${escapeHtml(task.title)}">
                                    <option${priority === 'Low' ? ' selected' : ''}>Low</option>
                                    <option${priority === 'Medium' ? ' selected' : ''}>Medium</option>
                                    <option${priority === 'High' ? ' selected' : ''}>High</option>
                                </select></label>
                                <label>DEADLINE<input class="field task-deadline-input${isOverdue ? ' overdue' : ''}" type="date" name="deadline" form="${formId}" value="${escapeHtml(task.deadline || '')}" aria-label="Deadline for ${escapeHtml(task.title)}"></label>
                                <label class="task-assignees-field">ASSIGNED MEMBERS<select class="field task-assignees-select" name="assignees" form="${formId}" multiple aria-label="Assigned members for ${escapeHtml(task.title)}" size="4">
                                    ${taskMembers.map((member) => `<option value="${escapeHtml(member.custom_id)}"${taskAssigneeIds.includes(member.custom_id) ? ' selected' : ''}>${escapeHtml(member.name)} · ${escapeHtml(member.custom_id)} · ${escapeHtml(member.role)}</option>`).join('')}
                                </select><small>Hold Ctrl (Windows) or Command (Mac) to select more than one.</small></label>
                            </div>
                            <p class="task-card-updated">Progress updated by ${escapeHtml(task.progress_updated_by || task.created_by || '—')} · ${escapeHtml(lastUpdatedText)}</p>
                            <button class="button button-secondary task-save-settings" type="submit" form="${formId}">Save schedule &amp; ownership</button>
                        </section>
                        <section class="task-edit-section"><h4>Edit task</h4>
                            <form class="task-edit-form" data-task-edit="${taskId}">
                                <label>TASK TITLE<input class="field" name="title" maxlength="160" required value="${escapeHtml(task.title)}"></label>
                                <label>COMMITTEE<select class="field" name="workspace_id"${['executive', 'admin'].includes(currentView) ? '' : ' disabled'}><option value="">Select a committee</option>${projectWorkspaces.map((workspace) =>
                                    `<option value="${Number(workspace.id)}"${String(task.workspace_id) === String(workspace.id) ? ' selected' : ''}>${escapeHtml(workspace.name)}</option>`
                                ).join('')}</select></label>
                                <label>EVENT<select class="field" name="event_id"><option value="">Committee-level task</option>${events.filter((item) =>
                                    String(item.workspace_id) === String(task.workspace_id)
                                ).map((item) => `<option value="${Number(item.id)}"${String(task.event_id) === String(item.id) ? ' selected' : ''}>${escapeHtml(item.name)} · ${escapeHtml(item.event_date)}</option>`).join('')}</select></label>
                                <label>GUILD POINTS<input class="field" type="text" value="2 pts (fixed)" readonly></label>
                                <label class="task-edit-wide">DETAILS<textarea class="field reason-field" name="description" maxlength="5000">${escapeHtml(task.description || '')}</textarea></label>
                                <label class="task-edit-wide">LINK<input class="field" name="link_url" type="url" maxlength="2000" value="${escapeHtml(task.link_url || '')}" placeholder="https://…"></label>
                                <button class="button button-secondary" type="submit">Save task details</button>
                                <button class="button button-secondary" type="button" data-toggle-task-archive="${taskId}" data-archived="${task.archived ? 'true' : 'false'}">${task.archived ? 'Restore task' : 'Archive task'}</button>
                                <button class="button button-delete task-delete-button" type="button" data-delete-task="${taskId}">Delete task</button>
                            </form>
                        </section>
                        <section class="task-subtasks"><h4>Subtasks (${completedSubtasks}/${subtasks.length} complete)</h4>
                            ${subtasks.length ? subtasks.map((subtask) => `<div class="task-subtask${subtask.completed === true || Number(subtask.completed) === 1 ? ' completed' : ''}">
                                <label><input type="checkbox" data-subtask-toggle="${Number(subtask.id)}" data-task-id="${taskId}"${subtask.completed === true || Number(subtask.completed) === 1 ? ' checked' : ''}> <span>${escapeHtml(subtask.title)}</span></label>
                                <button class="button button-delete" type="button" data-delete-subtask="${Number(subtask.id)}" data-task-id="${taskId}" aria-label="Delete subtask ${escapeHtml(subtask.title)}">Delete</button>
                            </div>`).join('') : '<p class="muted task-no-comments">No subtasks yet.</p>'}
                            <form class="task-subtask-form" data-task-subtask="${taskId}"><input class="field" name="title" maxlength="160" required placeholder="Add a subtask"><button class="button button-secondary" type="submit">Add subtask</button></form>
                        </section>
                        <section class="task-comments"><h4>Comments (${comments.length})</h4>
                            ${comments.length ? comments.map((comment) => {
                                const date = parseServerTimestamp(comment.created_at);
                                const dateText = date && !Number.isNaN(date.valueOf()) ? date.toLocaleString() : '';
                                return `<p class="task-comment"><strong>${escapeHtml(comment.author_name)}</strong>${dateText ? `<small>${escapeHtml(dateText)}</small>` : ''}<span>${escapeHtml(comment.body)}</span></p>`;
                            }).join('') : '<p class="muted task-no-comments">No comments yet.</p>'}
                            <form class="task-comment-form" data-task-comment="${taskId}"><input class="field" name="body" maxlength="2000" required placeholder="Add a comment"><button class="button button-secondary" type="submit">Comment</button></form>
                        </section>
                        <section class="task-attachments"><h4>Files and links</h4>
                            ${task.link_url ? `<a class="task-attachment" href="${escapeHtml(task.link_url)}" target="_blank" rel="noopener noreferrer">↗ Open task link</a>` : ''}
                            ${attachments.map((attachment) => {
                                const attachmentUrl = `/api/tasks/${taskId}/attachments/${Number(attachment.id)}`;
                                return attachment.mime_type?.startsWith('image/')
                                    ? `<a class="task-image-attachment" href="${attachmentUrl}" target="_blank" rel="noopener noreferrer"><img src="${attachmentUrl}" alt="${escapeHtml(attachment.filename)}" loading="lazy"><span>${escapeHtml(attachment.filename)}</span></a>`
                                    : `<a class="task-attachment" href="${attachmentUrl}" target="_blank" rel="noopener noreferrer">↗ ${escapeHtml(attachment.filename)}</a>`;
                            }).join('')}
                            ${!task.link_url && !attachments.length ? '<p class="muted task-no-comments">No files or links attached.</p>' : ''}
                            <form class="task-attachment-form" data-task-attachment="${taskId}">
                                <input class="field" type="file" name="files" accept="application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png,image/gif,.gif,image/webp,.webp" multiple required>
                                <span class="task-upload-hint">Add images or PDFs · up to 5 MB each</span>
                                <button class="button button-secondary" type="submit">Upload files</button>
                            </form>
                        </section>
                    </div>
                </details>
            </article>`;
    };
    const assignedGroups = new Map();
    for (const task of visibleTasks) {
        const assigneeIds = [...new Set(task.assignees || [])]
            .filter((id) => members.some((member) => member.custom_id === id));
        if (!assigneeIds.length) continue;
        assigneeIds.forEach((id) => {
            if (!assignedGroups.has(id)) assignedGroups.set(id, { ids: [id], tasks: [] });
            assignedGroups.get(id).tasks.push(task);
        });
    }
    const assigneeLanes = Array.from(assignedGroups.entries())
        .sort(([, left], [, right]) => {
            const leftName = members.find((member) => member.custom_id === left.ids[0])?.name || '';
            const rightName = members.find((member) => member.custom_id === right.ids[0])?.name || '';
            return leftName.localeCompare(rightName);
        })
        .map(([key, group]) => {
        const assignedMembers = group.ids.map((id) => members.find((member) => member.custom_id === id)).filter(Boolean);
        const member = assignedMembers[0];
        const done = group.tasks.filter((task) => statusForTask(task) === 'Complete').length;
        const percentage = Math.round(done / group.tasks.length * 100);
        const columns = lanes.map((lane) => {
            const laneTasks = group.tasks.filter((task) => statusForTask(task) === lane.status);
            return `<section class="task-swimlane-column task-column-${lane.className}" data-task-drop-status="${lane.status}" aria-label="Drop tasks in ${lane.label}">
                <header class="task-lane-header"><span class="task-lane-indicator" aria-hidden="true"></span><h4>${lane.label}</h4><span class="task-lane-count">${laneTasks.length}</span></header>
                <div class="task-lane-cards">${laneTasks.map((task) => renderTaskCard(task, false, `assignee-${key}`)).join('') || '<p class="task-lane-empty">Drop a task here</p>'}</div>
            </section>`;
        }).join('');
        const avatarMarkup = member
            ? `<span class="task-assignee-avatar" title="${escapeHtml(member.name)}">${escapeHtml(member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span>`
            : '';
        return `<details class="task-assignee-lane" data-assignee-key="${escapeHtml(key)}"${collapsedLaneKeys.has(key) ? '' : ' open'}>
            <summary class="task-assignee-lane-summary"><span class="task-assignee-lane-identity"><span class="task-card-assignees">${avatarMarkup}</span><span><strong>${escapeHtml(member?.name || 'Assigned member')}</strong><small>${group.tasks.length} ${group.tasks.length === 1 ? 'task' : 'tasks'}</small></span></span><span class="task-assignee-lane-progress">${percentage}% done</span></summary>
            <div class="task-swimlane-columns">${columns}</div>
        </details>`;
    }).join('');
    const waitingTasks = visibleTasks.filter((task) =>
        !(task.assignees || []).some((id) => members.some((member) => member.custom_id === id))
    );
    const emptyMessage = eventTasks.length
        ? 'No tasks match the selected filters.'
        : archivedTasksView ? 'No archived tasks yet.' : 'No tasks in this committee yet.';
    container.innerHTML = `<div class="task-board-workspace">
        <section class="task-assignee-swimlanes" aria-label="Tasks by assignee">
            ${assigneeLanes || `<div class="task-swimlane-empty">${waitingTasks.length ? 'Assign a member to a task to start an assignee swimlane.' : emptyMessage}</div>`}
        </section>
        <details class="task-waiting-list"${waitingListWasOpen ? ' open' : ''}>
            <summary><span><strong>Waiting List</strong><small>Tasks without an assignee</small></span><span class="task-waiting-count">${waitingTasks.length}</span></summary>
            <div class="task-waiting-list-items">${waitingTasks.map((task) => renderTaskCard(task, true)).join('') || `<p class="task-lane-empty">${visibleTasks.length ? 'No unassigned tasks.' : emptyMessage}</p>`}</div>
        </details>
    </div>`;
    document.getElementById('task-list-body').innerHTML = visibleTasks.length ? visibleTasks.map((task) => {
        const assignedNames = members.filter((member) => (task.assignees || []).includes(member.custom_id))
            .map((member) => member.name).join(', ');
        const status = statusForTask(task);
        const lastUpdated = parseServerTimestamp(task.progress_updated_at || task.updated_at);
        const lastUpdatedText = lastUpdated && !Number.isNaN(lastUpdated.valueOf())
            ? lastUpdated.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
            : '—';
        return `<tr><td><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.event_name || 'General task')}</small></td><td>${escapeHtml(task.committee)}</td>
            <td><select class="field task-list-status status-${status.toLowerCase().replace(/\s+/g, '-')}" data-task-list-status="${Number(task.id)}" aria-label="Status for ${escapeHtml(task.title)}">
                ${[['Not started', 'Not started'], ['Open', 'In progress'], ['Complete', 'Completed']].map(([value, label]) => `<option value="${value}"${status === value ? ' selected' : ''}>${label}</option>`).join('')}
            </select></td><td><span class="task-priority-badge priority-${String(task.priority || 'Medium').toLowerCase()}"><span aria-hidden="true"></span>${escapeHtml(task.priority || 'Medium')}</span></td>
            <td>${escapeHtml(assignedNames || 'Unassigned')}</td>
            <td>${task.deadline ? escapeHtml(formatGuildDate(task.deadline)) : '—'}</td>
            <td><strong>${escapeHtml(task.progress_updated_by || task.created_by || '—')}</strong><small>${escapeHtml(lastUpdatedText)}</small></td>
            <td><button class="button task-list-save" type="button" data-task-list-save="${Number(task.id)}">Save</button>
                <button class="button button-secondary" type="button" data-toggle-task-archive="${Number(task.id)}" data-archived="${task.archived ? 'true' : 'false'}">${task.archived ? 'Restore' : 'Archive'}</button>
                <button class="button button-delete" type="button" data-delete-task="${Number(task.id)}">Delete</button></td></tr>`;
    }).join('') : '<tr><td class="empty-cell" colspan="8">No tasks match the selected filters.</td></tr>';
    renderTaskCalendar(visibleTasks);
}

function renderTaskStatusSelect(task, className = '') {
    const selected = getTaskWorkflowStatus(task);
    return `<select class="task-inline-select task-inline-status status-${selected} ${className}" data-task-inline-status="${Number(task.id)}" aria-label="Status for ${escapeHtml(task.title)}">
        ${TASK_WORKFLOW_STATUSES.map((status) => `<option value="${status.value}"${selected === status.value ? ' selected' : ''}>${status.label}</option>`).join('')}
    </select>`;
}

function renderTaskPrioritySelect(task) {
    const selected = getTaskWorkflowPriority(task);
    return `<select class="task-inline-select task-inline-priority priority-${selected}" data-task-inline-priority="${Number(task.id)}" aria-label="Priority for ${escapeHtml(task.title)}">
        ${TASK_WORKFLOW_PRIORITIES.map((priority) => `<option value="${priority.value}"${selected === priority.value ? ' selected' : ''}>${priority.label}</option>`).join('')}
    </select>`;
}

function renderTaskPersonStack(task, limit = 3) {
    const assigned = members.filter((member) => (task.assignees || []).includes(member.custom_id));
    if (!assigned.length) return '<span class="task-unassigned">Unassigned</span>';
    return `<span class="task-person-stack" aria-label="${escapeHtml(assigned.map((member) => member.name).join(', '))}">
        ${assigned.slice(0, limit).map((member) => {
            const initials = member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();
            return `<span class="task-person-avatar" title="${escapeHtml(member.name)}">${escapeHtml(initials)}</span>`;
        }).join('')}${assigned.length > limit ? `<span class="task-person-more">+${assigned.length - limit}</span>` : ''}
    </span>`;
}

function renderTaskWorkspaceCard(task) {
    const status = getTaskWorkflowStatus(task);
    const priority = getTaskWorkflowPriority(task);
    const isOverdue = task.deadline && task.deadline < getGuildDateString() && status !== 'done';
    const subtasks = task.subtasks || [];
    const completedSubtasks = subtasks.filter((item) => item.completed === true || Number(item.completed) === 1).length;
    return `<article class="task-workspace-card" draggable="true" data-task-card="${Number(task.id)}" data-task-card-id="${Number(task.id)}">
        <div class="task-workspace-card-topline">
            <span class="task-category-tag">${escapeHtml(task.committee || 'General')}</span>
            <span class="task-workspace-card-priority priority-${priority}">${TASK_WORKFLOW_PRIORITIES.find((item) => item.value === priority)?.label || 'Medium'}</span>
        </div>
        <button class="task-workspace-card-title" type="button" data-open-task="${Number(task.id)}">${escapeHtml(task.title)}</button>
        ${renderTaskVerificationBadge(task)}
        <div class="task-workspace-card-meta">
            <span class="task-workspace-card-due${isOverdue ? ' overdue' : ''}">${task.deadline ? `${isOverdue ? 'Overdue · ' : 'Due '}${escapeHtml(formatGuildDate(task.deadline))}` : 'No due date'}</span>
            <span class="task-workspace-card-comments">${subtasks.length ? `${completedSubtasks}/${subtasks.length} subtasks · ` : ''}${(task.comments || []).length} updates</span>
        </div>
        <div class="task-workspace-card-footer">${renderTaskPersonStack(task)}${renderTaskStatusSelect(task, 'task-card-status')}</div>
    </article>`;
}

function renderTaskEventTasks() {
    const container = document.getElementById('event-task-list');
    const statusFilter = document.getElementById('task-filter-status').value;
    const priorityFilter = document.getElementById('task-filter-priority').value;
    const assigneeFilter = document.getElementById('task-filter-assignee').value;
    const search = document.getElementById('task-search').value.trim().toLocaleLowerCase();
    const myId = authenticatedStaff?.custom_id;
    const today = getGuildDateString();
    const visibleTasks = eventTasks.filter((task) => {
        const status = getTaskWorkflowStatus(task);
        const priority = getTaskWorkflowPriority(task);
        const assignees = task.assignees || [];
        const assignedNames = members.filter((member) => assignees.includes(member.custom_id))
            .map((member) => `${member.name} ${member.custom_id}`).join(' ');
        const searchable = `${task.title} ${task.description || ''} ${task.workspace_name || ''} ${task.event_name || ''} ${task.committee || ''} ${assignedNames}`.toLocaleLowerCase();
        const overdue = Boolean(task.deadline && task.deadline < today && status !== 'done');
        return (!statusFilter || status === statusFilter)
            && (!priorityFilter || priority === priorityFilter)
            && (!assigneeFilter || assignees.includes(assigneeFilter))
            && (!taskFilterMine || Boolean(myId && assignees.includes(myId)))
            && (!taskFilterOverdue || overdue)
            && (!search || searchable.includes(search));
    });
    const doneCount = visibleTasks.filter((task) => getTaskWorkflowStatus(task) === 'done').length;
    const workingCount = visibleTasks.filter((task) => getTaskWorkflowStatus(task) === 'in_progress').length;
    const reviewCount = visibleTasks.filter((task) => getTaskWorkflowStatus(task) === 'review').length;
    const overdueCount = visibleTasks.filter((task) => {
        const status = getTaskWorkflowStatus(task);
        return task.deadline && task.deadline < today && status !== 'done';
    }).length;
    const percent = (count) => visibleTasks.length ? Math.round(count / visibleTasks.length * 100) : 0;
    document.getElementById('task-kpi-total').textContent = String(visibleTasks.length);
    document.getElementById('task-kpi-working').textContent = String(workingCount);
    document.getElementById('task-kpi-done').textContent = String(doneCount);
    document.getElementById('task-kpi-overdue').textContent = String(overdueCount);
    document.getElementById('task-summary-pill').textContent =
        `${percent(doneCount)}% · ${doneCount} of ${visibleTasks.length} done`;
    const progress = document.getElementById('task-sprint-progress');
    for (const [status, count] of [['done', doneCount], ['in_progress', workingCount], ['review', reviewCount]]) {
        const segment = progress.querySelector(`[data-sprint-status="${status}"]`);
        segment.style.width = `${percent(count)}%`;
        segment.setAttribute('aria-label', `${count} ${taskStatusLabel(status)} tasks`);
    }
    progress.setAttribute('aria-label', `${doneCount} done, ${workingCount} working on it, ${reviewCount} in review`);
    const selectedWorkspace = projectWorkspaces.find((workspace) =>
        String(workspace.id) === document.getElementById('task-workspace-filter').value
    );
    const selectedEvent = events.find((item) => String(item.id) === document.getElementById('task-event-select').value);
    document.getElementById('task-breadcrumb').textContent =
        selectedEvent
            ? `${selectedEvent.workspace_name || selectedWorkspace?.name || 'Committee'} / ${selectedEvent.name}`
            : selectedWorkspace?.name || 'Sprint Board';
    const activeStaffIds = new Set(visibleTasks.flatMap((task) => task.assignees || []));
    if (myId) activeStaffIds.add(myId);
    const activePeople = members.filter((member) =>
        member.role !== 'Member' && activeStaffIds.has(member.custom_id)
    ).slice(0, 6);
    document.getElementById('workspace-active-members').innerHTML = activePeople.map((member) => {
        const initials = member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();
        return `<span class="workspace-active-avatar" title="${escapeHtml(member.name)}">${escapeHtml(initials)}</span>`;
    }).join('') || '<span class="workspace-active-empty">Team members</span>';
    document.getElementById('task-filter-my').setAttribute('aria-pressed', String(taskFilterMine));
    document.getElementById('task-filter-overdue-toggle').setAttribute('aria-pressed', String(taskFilterOverdue));

    const currentFilters = [
        ['task-search', 'Search', (value) => value],
        ['task-filter-status', 'Status', taskStatusLabel],
        ['task-filter-priority', 'Priority', (value) => TASK_WORKFLOW_PRIORITIES.find((item) => item.value === value)?.label || value],
        ['task-filter-assignee', 'Assignee', (value) => members.find((member) => member.custom_id === value)?.name || value]
    ].map(([id, label, format]) => {
        const value = document.getElementById(id).value.trim();
        return value ? { id, label, value: format(value) } : null;
    }).filter(Boolean);
    if (taskFilterMine) currentFilters.push({ id: 'mine', label: 'My Tasks', value: 'On' });
    if (taskFilterOverdue) currentFilters.push({ id: 'overdue', label: 'Overdue', value: 'On' });
    document.getElementById('task-active-filter-count').textContent = String(currentFilters.length);
    document.getElementById('task-active-filter-count').classList.toggle('hidden', currentFilters.length === 0);
    document.getElementById('task-active-filters').innerHTML = currentFilters.map(({ id, label, value }) =>
        `<button class="task-active-filter" type="button" data-task-clear-filter="${id}" aria-label="Clear ${escapeHtml(label)} filter">${escapeHtml(label)}: ${escapeHtml(value)} <span aria-hidden="true">×</span></button>`
    ).join('');
    document.getElementById('task-active-filters').classList.toggle('hidden', currentFilters.length === 0);

    const noMatches = eventTasks.length
        ? 'No items match these filters.'
        : archivedTasksView ? 'No archived items yet.' : 'No tasks yet. Create an item to start your sprint.';
    const renderQuickAdd = (status) => `<form class="task-quick-add-form" data-task-quick-add-form="${status}">
        <span aria-hidden="true">＋</span><input class="field" name="title" maxlength="160" required placeholder="Add item to ${taskStatusLabel(status)} (press Enter)…" aria-label="Add item to ${taskStatusLabel(status)}">
    </form>`;
    if (taskView === 'table') {
        if (!visibleTasks.length) {
            container.innerHTML = `<div class="task-empty-workspace compact">
                <strong>${escapeHtml(noMatches)}</strong>
                <button class="button button-primary" type="button" data-task-create-empty>＋ Create first task</button>
            </div>`;
            renderTaskCalendar(visibleTasks);
            return;
        }
        const groups = TASK_WORKFLOW_STATUSES.map((status) => {
            const tasks = visibleTasks.filter((task) => getTaskWorkflowStatus(task) === status.value);
            const hasTasks = tasks.length > 0;
            return `<details class="task-status-group group-${status.value}"${hasTasks ? ' open' : ''}>
                <summary><span class="task-group-marker"></span><strong>${status.label}</strong><span class="task-group-count">${tasks.length}</span>
                    <button class="task-group-add" type="button" data-task-add-status="${status.value}" aria-label="Add item to ${status.label}" title="Add item">＋</button></summary>
                <div class="task-table-scroll"><table class="task-main-table">
                    <thead><tr><th>Item</th><th>Person</th><th>Due Date</th><th>Priority</th><th>Status</th></tr></thead>
                    <tbody>${tasks.map((task) => {
                        const taskStatus = getTaskWorkflowStatus(task);
                        const isOverdue = task.deadline && task.deadline < today && taskStatus !== 'done';
                        const subtasks = task.subtasks || [];
                        const completed = subtasks.filter((item) => item.completed === true || Number(item.completed) === 1).length;
                        return `<tr data-task-row="${Number(task.id)}">
                                            <td><div class="task-item-cell"><button type="button" class="task-table-title" data-open-task="${Number(task.id)}">${escapeHtml(task.title)}</button>
                                                <span class="task-item-details"><span class="task-category-tag">${escapeHtml(task.workspace_name || task.committee || 'General')}</span>
                                                ${task.event_name ? `<span class="task-item-count">${escapeHtml(task.event_name)}</span>` : ''}
                                ${subtasks.length ? `<span class="task-item-count">${completed}/${subtasks.length} subtasks</span>` : ''}
                                ${(task.comments || []).length ? `<span class="task-item-count">▤ ${(task.comments || []).length}</span>` : ''}</span></div></td>
                            <td>${renderTaskPersonStack(task)}</td>
                            <td class="task-table-due${isOverdue ? ' overdue' : ''}">${task.deadline ? escapeHtml(formatGuildDate(task.deadline)) : '—'}</td>
                            <td>${renderTaskPrioritySelect(task)}</td>
                            <td>${renderTaskStatusSelect(task)}</td>
                        </tr>`;
                    }).join('') || `<tr><td class="task-group-empty" colspan="5">No items in ${escapeHtml(status.label)}.</td></tr>`}
                    </tbody>
                </table></div>
            </details>`;
        }).join('');
        container.innerHTML = `<div class="task-main-table-groups">${groups}</div>`;
    } else if (taskView === 'board') {
        const columns = TASK_WORKFLOW_STATUSES.map((status) => {
            const tasks = visibleTasks.filter((task) => getTaskWorkflowStatus(task) === status.value);
            return `<section class="task-kanban-column group-${status.value}" data-task-drop-status="${status.value}">
                <header class="task-kanban-column-header"><span class="task-group-marker"></span><strong>${status.label}</strong><span class="task-group-count">${tasks.length}</span>
                    <button class="task-column-add" type="button" data-task-add-status="${status.value}" aria-label="Add item to ${status.label}">＋</button></header>
                <div class="task-kanban-cards">${tasks.map(renderTaskWorkspaceCard).join('') || `<p class="task-column-empty">${escapeHtml(noMatches)}</p>`}</div>
                ${renderQuickAdd(status.value)}
            </section>`;
        }).join('');
        container.innerHTML = `<div class="task-kanban-board">${columns}</div>`;
    } else if (taskView === 'person') {
        const collapsedPersonKeys = new Set(Array.from(
            container.querySelectorAll('.task-person-lane:not([open])'),
            (lane) => lane.dataset.personKey
        ));
        const people = new Map(members.filter((member) => member.role !== 'Member' && member.custom_id)
            .map((member) => [member.custom_id, { member, tasks: [] }]));
        const unassigned = [];
        for (const task of visibleTasks) {
            const assigneeIds = [...new Set(task.assignees || [])].filter((id) => members.some((member) => member.custom_id === id));
            if (!assigneeIds.length) {
                unassigned.push(task);
                continue;
            }
            for (const id of assigneeIds) {
                if (!people.has(id)) {
                    const member = members.find((item) => item.custom_id === id);
                    if (member) people.set(id, { member, tasks: [] });
                }
                people.get(id)?.tasks.push(task);
            }
        }
        const assignedPeople = [...people.values()].sort((left, right) => left.member.name.localeCompare(right.member.name))
            .filter(({ tasks }) => tasks.length);
        const emptyPeople = [...people.values()].sort((left, right) => left.member.name.localeCompare(right.member.name))
            .filter(({ tasks }) => !tasks.length);
        const personLanes = assignedPeople
            .map(({ member, tasks }) => `<details class="task-person-lane" data-person-key="${escapeHtml(member.custom_id)}"${collapsedPersonKeys.has(member.custom_id) || tasks.length > 8 ? '' : ' open'}>
                <summary><span class="workspace-active-avatar">${escapeHtml(member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span>
                    <span><strong>${escapeHtml(member.name)}</strong><small>${tasks.length} ${tasks.length === 1 ? 'item' : 'items'}</small></span></summary>
                <div class="task-person-lane-items">${tasks.map(renderTaskWorkspaceCard).join('') || '<p class="task-column-empty">No assigned items</p>'}</div>
            </details>`).join('');
        container.innerHTML = `<div class="task-by-person-board">${personLanes || '<p class="task-column-empty">No assigned items in this view.</p>'}
            ${unassigned.length ? `<details class="task-person-lane task-unassigned-lane" data-person-key="unassigned">
                <summary><span class="task-unassigned-avatar">＋</span><span><strong>Unassigned Items</strong><small>${unassigned.length} ${unassigned.length === 1 ? 'item' : 'items'}</small></span></summary>
                <div class="task-person-lane-items">${unassigned.map(renderTaskWorkspaceCard).join('')}</div>
            </details>` : ''}
            ${emptyPeople.length ? `<details class="task-person-lane task-empty-members">
                <summary><span class="task-unassigned-avatar">＋</span><span><strong>Show unassigned members (${emptyPeople.length})</strong><small>Members with no assigned items</small></span></summary>
                <div class="task-person-lane-items task-empty-member-list">${emptyPeople.map(({ member }) => `<div><span class="workspace-active-avatar">${escapeHtml(member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span><strong>${escapeHtml(member.name)}</strong><small>0 items</small></div>`).join('')}</div>
            </details>` : ''}
        </div>`;
    } else {
        container.innerHTML = '';
    }
    renderTaskCalendar(visibleTasks);
}

function renderEventTasks() {
    renderTaskEventTasks();
}

function openTaskInspector(taskId) {
    if (taskId === null || taskId === undefined) {
        taskInspectorCreateMode = true;
        taskInspectorTaskId = null;
        taskInspectorDirty = false;
        renderTaskInspector();
        const drawer = document.getElementById('task-inspector-drawer');
        if (!drawer.open) drawer.showModal();
        document.getElementById('task-inspector-title-input').focus({ preventScroll: true });
        return;
    }
    const task = eventTasks.find((item) => Number(item.id) === Number(taskId));
    if (!task) return;
    taskInspectorCreateMode = false;
    taskInspectorTaskId = Number(task.id);
    taskInspectorDirty = false;
    renderTaskInspector();
    const drawer = document.getElementById('task-inspector-drawer');
    if (!drawer.open) drawer.showModal();
    document.getElementById('task-inspector-title-input').focus({ preventScroll: true });
}

function populateTaskEventSelect(select, workspaceId, selectedEventId, canUseNoEvent) {
    const committeeEvents = events.filter((item) => String(item.workspace_id) === String(workspaceId));
    select.innerHTML = `<option value=""${canUseNoEvent ? '' : ' disabled'}>Committee-level task</option>` + committeeEvents.map((item) =>
        `<option value="${Number(item.id)}"${String(selectedEventId) === String(item.id) ? ' selected' : ''}>${escapeHtml(item.name)} · ${escapeHtml(item.event_date)}</option>`
    ).join('');
    if (committeeEvents.some((item) => String(item.id) === String(selectedEventId))) {
        select.value = String(selectedEventId);
    } else {
        select.value = '';
    }
}

function renderTaskAssigneePicker(selectedIds = []) {
    const membersByName = members
        .filter((member) => member.custom_id)
        .sort((left, right) => left.name.localeCompare(right.name));
    const selected = new Set(selectedIds);
    const options = membersByName.map((member) => {
        const initials = member.name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();
        return `<label class="task-assignee-option${selected.has(member.custom_id) ? ' selected' : ''}" data-assignee-name="${escapeHtml(member.name.toLocaleLowerCase())}" data-assignee-role="${escapeHtml(member.role || 'Member').toLocaleLowerCase()}">
            <input type="checkbox" name="assignees" value="${escapeHtml(member.custom_id)}"${selected.has(member.custom_id) ? ' checked' : ''}>
            <span class="task-person-avatar">${escapeHtml(initials)}</span>
            <span class="task-assignee-option-text"><strong>${escapeHtml(member.name)}</strong><small>${escapeHtml(member.role || 'Member')}</small></span>
        </label>`;
    }).join('');
    return `<fieldset class="task-assignee-picker" data-task-assignee-picker>
        <legend>ASSIGNED MEMBERS</legend>
        <button class="task-assignee-dropdown-trigger" type="button" aria-expanded="false">
            <span class="task-assignee-trigger-text">${selected.size ? `${selected.size} selected` : 'Select assignee(s)…'}</span>
            <span class="task-assignee-selected-count">${selected.size} selected</span>
        </button>
        <div class="task-assignee-popover" hidden>
            <div class="task-assignee-search-wrap">
                <span class="task-assignee-search-icon" aria-hidden="true">⌕</span>
                <input class="field task-assignee-popover-search" type="search" placeholder="Search name or role…" aria-label="Search assignees">
                <button class="task-assignee-search-clear" type="button" aria-label="Clear assignee search" hidden>×</button>
            </div>
            <div class="task-assignee-options">${options || '<p class="task-assignee-empty">No matching assignees found</p>'}</div>
            <div class="task-assignee-popover-actions"><button class="button button-quiet" type="button" data-assignee-clear>Clear</button><button class="button button-secondary" type="button" data-assignee-done>Done</button></div>
        </div>
    </fieldset>`;
}

function syncTaskAssigneePicker(picker) {
    const checked = [...picker.querySelectorAll('input[name="assignees"]:checked')];
    const triggerText = picker.querySelector('.task-assignee-trigger-text');
    const count = picker.querySelector('.task-assignee-selected-count');
    if (triggerText) triggerText.textContent = checked.length ? `${checked.length} selected` : 'Select assignee(s)…';
    if (count) count.textContent = `${checked.length} selected`;
}

function renderTaskInspector() {
    const container = document.getElementById('task-inspector-content');
    if (taskInspectorCreateMode) {
        const general = projectWorkspaces.find((workspace) => workspace.name.toLowerCase() === 'general');
        const selectedWorkspaceId = document.getElementById('task-workspace-filter').value;
        const selectedWorkspace = projectWorkspaces.find((workspace) => String(workspace.id) === selectedWorkspaceId);
        container.innerHTML = `<div class="task-inspector-shell">
            <header class="task-inspector-header">
                <div><p class="eyebrow">NEW TASK</p><h2>Create New Task</h2><p class="muted">Create an item with a fixed reward of 2 guild points.</p></div>
                <button class="task-inspector-close" type="button" data-inspector-close aria-label="Close task details">×</button>
            </header>
            <div class="task-inspector-scroll">
                <form id="task-inspector-edit-form" class="task-inspector-edit-form">
                    <label class="task-inspector-title-label">ITEM TITLE<input id="task-inspector-title-input" class="field" name="title" maxlength="160" required></label>
                    <div class="task-inspector-field-grid">
                        <label>STATUS<select class="field task-inspector-status status-todo" name="workflow_status">${TASK_WORKFLOW_STATUSES.map((item) => `<option value="${item.value}"${item.value === 'todo' ? ' selected' : ''}>${item.label}</option>`).join('')}</select></label>
                        <label>PRIORITY<select class="field task-inspector-priority priority-medium" name="workflow_priority">${TASK_WORKFLOW_PRIORITIES.map((item) => `<option value="${item.value}"${item.value === 'medium' ? ' selected' : ''}>${item.label}</option>`).join('')}</select></label>
                        <label>DUE DATE<input class="field" name="deadline" type="date"></label>
                        <label>COMMITTEE<select class="field" name="workspace_id" required${['executive', 'admin'].includes(currentView) ? '' : ' disabled'}><option value="">Select a committee</option>${projectWorkspaces.map((workspace) =>
                            `                            <option value="${Number(workspace.id)}"${String((selectedWorkspace || general)?.id) === String(workspace.id) ? ' selected' : ''}>${escapeHtml(workspace.name)}</option>`
                        ).join('')}</select></label>
                        <label>GUILD POINTS<input class="field" type="text" value="2 pts (fixed)" readonly></label>
                        <label>EVENT<select class="field" name="event_id"></select></label>
                    </div>
                    <label class="task-inspector-description-label">DESCRIPTION<textarea class="field reason-field" name="description" maxlength="5000"></textarea></label>
                    <label class="task-inspector-link-label">REFERENCE LINK<input class="field" name="link_url" type="url" maxlength="2000" placeholder="https://…"></label>
                    ${renderTaskAssigneePicker()}
                </form>
            </div>
            <footer class="task-inspector-footer">
                <span></span><button class="button button-quiet" type="button" data-inspector-close>Cancel</button>
                <button class="button button-primary" type="submit" form="task-inspector-edit-form">Create task</button>
            </footer>
        </div>`;
        const workspaceSelect = container.querySelector('[name="workspace_id"]');
        const eventSelect = container.querySelector('[name="event_id"]');
        populateTaskEventSelect(eventSelect, workspaceSelect.value, null, ['executive', 'admin'].includes(currentView) || general?.name.toLowerCase() === 'general');
        return;
    }
    const task = eventTasks.find((item) => Number(item.id) === Number(taskInspectorTaskId));
    if (!task) {
        container.innerHTML = '<div class="task-inspector-empty">This item is no longer available.</div>';
        return;
    }
    const status = getTaskWorkflowStatus(task);
    const priority = getTaskWorkflowPriority(task);
    const canEditCommittee = ['executive', 'admin'].includes(currentView);
    const taskWorkspace = projectWorkspaces.find((item) => String(item.id) === String(task.workspace_id));
    const canUseNoEvent = canEditCommittee || !task.event_id || taskWorkspace?.name.toLowerCase() === 'general';
    const subtasks = task.subtasks || [];
    const completedSubtasks = subtasks.filter((item) => item.completed === true || Number(item.completed) === 1).length;
    const comments = task.comments || [];
    const attachments = task.attachments || [];
    const assignees = task.assignees || [];
    const submissions = task.submissions || [];
    const submittedAssignees = assignees.filter((guildId) =>
        submissions.some((submission) => submission.guild_id === guildId && submission.submitted_at)
    );
    const attachmentRows = attachments.map((attachment) => {
        const url = `/api/tasks/${Number(task.id)}/attachments/${Number(attachment.id)}`;
        return attachment.mime_type?.startsWith('image/')
            ? `<a class="task-inspector-attachment" href="${url}" target="_blank" rel="noopener noreferrer"><img src="${url}" alt="${escapeHtml(attachment.filename)}" loading="lazy"><span>${escapeHtml(attachment.filename)}</span></a>`
            : `<a class="task-inspector-attachment" href="${url}" target="_blank" rel="noopener noreferrer">↗ ${escapeHtml(attachment.filename)}</a>`;
    }).join('');
    container.innerHTML = `<div class="task-inspector-shell">
        <header class="task-inspector-header">
            <div><p class="eyebrow">${escapeHtml(task.committee || 'General')} · ${escapeHtml(task.event_name || 'General task')}</p>
                <h2>Item details</h2><p class="muted">Update fields, share progress, and coordinate the team.</p></div>
            <button class="task-inspector-close" type="button" data-inspector-close aria-label="Close task details">×</button>
        </header>
        <div class="task-inspector-scroll">
        <form id="task-inspector-edit-form" class="task-inspector-edit-form">
            <label class="task-inspector-title-label">ITEM TITLE<input id="task-inspector-title-input" class="field" name="title" maxlength="160" required value="${escapeHtml(task.title)}"></label>
            <div class="task-inspector-field-grid">
                <label>STATUS<select class="field task-inspector-status status-${status}" name="workflow_status">${TASK_WORKFLOW_STATUSES.map((item) => `<option value="${item.value}"${status === item.value ? ' selected' : ''}>${item.label}</option>`).join('')}</select></label>
                <label>PRIORITY<select class="field task-inspector-priority priority-${priority}" name="workflow_priority">${TASK_WORKFLOW_PRIORITIES.map((item) => `<option value="${item.value}"${priority === item.value ? ' selected' : ''}>${item.label}</option>`).join('')}</select></label>
                <label>DUE DATE<input class="field" name="deadline" type="date" value="${escapeHtml(task.deadline || '')}"></label>
                <label>COMMITTEE<select class="field" name="workspace_id" required${canEditCommittee ? '' : ' disabled'}><option value="">Select a committee</option>${projectWorkspaces.map((workspace) =>
                    `<option value="${Number(workspace.id)}"${String(task.workspace_id) === String(workspace.id) ? ' selected' : ''}>${escapeHtml(workspace.name)}</option>`
                ).join('')}</select></label>
                <label>GUILD POINTS<input class="field" type="text" value="2 pts (fixed)" readonly></label>
                <label>EVENT<select class="field" name="event_id"></select></label>
            </div>
            ${renderTaskVerificationBadge(task)}
            <label class="task-inspector-description-label">DESCRIPTION<textarea class="field reason-field" name="description" maxlength="5000">${escapeHtml(task.description || '')}</textarea></label>
            <label class="task-inspector-link-label">REFERENCE LINK<input class="field" name="link_url" type="url" maxlength="2000" value="${escapeHtml(task.link_url || '')}" placeholder="https://…"></label>
            ${renderTaskAssigneePicker(assignees)}
        </form>
        <section class="task-inspector-section task-inspector-submissions">
            <header><div><h3>Officer submissions</h3><span>${submittedAssignees.length}/${assignees.length} submitted</span></div></header>
            ${assignees.length ? assignees.map((guildId) => {
                const member = members.find((item) => item.custom_id === guildId);
                const submission = submissions.find((item) => item.guild_id === guildId);
                const submitted = Boolean(submission?.submitted_at);
                const submittedAt = submitted ? parseServerTimestamp(submission.submitted_at) : null;
                const submittedDate = submittedAt && !Number.isNaN(submittedAt.valueOf())
                    ? submittedAt.toLocaleString()
                    : 'Date unavailable';
                const awardState = Number(submission?.points_awarded || 0) > 0
                    ? 'Verified · 2 pts'
                    : submitted ? 'Pending verification · 2 pts' : 'Not submitted';
                return `<div class="task-inspector-submission${submitted ? ' submitted' : ''}">
                    <span><strong>${escapeHtml(member?.name || guildId)}</strong><small>${escapeHtml(guildId)}</small></span>
                    <span><strong>${awardState}</strong>${submitted ? `<small>${escapeHtml(submittedDate)}</small>` : ''}</span>
                </div>`;
            }).join('') : '<p class="muted">No officers are assigned to this task.</p>'}
        </section>
        <section class="task-inspector-section task-inspector-subitems">
            <header><div><h3>Subitems / checklist</h3><span>${completedSubtasks}/${subtasks.length} complete</span></div></header>
            <div class="task-inspector-checklist">${subtasks.map((item) => {
                const done = item.completed === true || Number(item.completed) === 1;
                return `<div class="task-inspector-check-item${done ? ' completed' : ''}"><label><input type="checkbox" data-inspector-subtask-toggle="${Number(item.id)}" data-task-id="${Number(task.id)}"${done ? ' checked' : ''}><span>${escapeHtml(item.title)}</span></label><button class="button button-quiet" type="button" data-delete-subtask="${Number(item.id)}" data-task-id="${Number(task.id)}" aria-label="Delete ${escapeHtml(item.title)}">×</button></div>`;
            }).join('') || '<p class="muted">No checklist items yet.</p>'}</div>
            <form class="task-inspector-add-form" data-inspector-add-subtask="${Number(task.id)}"><input class="field" name="title" maxlength="160" required placeholder="Add a checklist item"><button class="button button-secondary" type="submit">Add</button></form>
        </section>
        <section class="task-inspector-section task-inspector-updates">
            <header><div><h3>Updates &amp; activity</h3><span>${comments.length} ${comments.length === 1 ? 'update' : 'updates'}</span></div></header>
            <div class="task-inspector-comment-list">${comments.map((comment) => {
                const date = parseServerTimestamp(comment.created_at);
                const dateText = date && !Number.isNaN(date.valueOf()) ? date.toLocaleString() : '';
                return `<article class="task-inspector-comment"><span class="task-comment-avatar">${escapeHtml(String(comment.author_name || '?').trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span><div><header><strong>${escapeHtml(comment.author_name || 'Team member')}</strong><time>${escapeHtml(dateText)}</time></header><p>${escapeHtml(comment.body)}</p></div></article>`;
            }).join('') || '<p class="muted">No updates yet. Start the conversation.</p>'}</div>
            <form class="task-inspector-comment-form" data-inspector-comment="${Number(task.id)}"><textarea class="field" name="body" maxlength="2000" required placeholder="Write an update…"></textarea><button class="button button-secondary" type="submit">Post update</button></form>
        </section>
        <section class="task-inspector-section task-inspector-files">
            <header><div><h3>Files &amp; links</h3><span>${attachments.length + (task.link_url ? 1 : 0)} attached</span></div></header>
            ${task.link_url ? `<a class="task-inspector-attachment" href="${escapeHtml(task.link_url)}" target="_blank" rel="noopener noreferrer">↗ Open reference link</a>` : ''}
            ${attachmentRows || (!task.link_url ? '<p class="muted">No files attached.</p>' : '')}
            <form class="task-inspector-upload-form" data-inspector-upload="${Number(task.id)}"><input class="field" type="file" name="files" accept="application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png,image/gif,.gif,image/webp,.webp" multiple required><small>PDF or image · up to 5 MB each</small><button class="button button-quiet" type="submit">Upload files</button></form>
        </section>
        </div>
        <section class="task-inspector-section task-submission-work">
            <header><div><h3>Work output &amp; submissions</h3><span>File or external output required</span></div></header>
            <div class="task-submission-upload" data-task-drop-zone>
                <strong>Drop work files here</strong><span>PDF, DOCX, PNG, JPG, or ZIP · up to 5 MB each</span>
                <input id="task-review-files" class="field" type="file" multiple accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.zip">
            </div>
            <label>EXTERNAL OUTPUT LINK<input id="task-review-link" class="field" type="url" placeholder="Google Drive, Canva, Figma, GitHub…"></label>
            <label>SUBMISSION NOTE<textarea id="task-review-note" class="field reason-field" maxlength="2000" placeholder="Summary of changes or completed work"></textarea></label>
            <p class="task-review-warning hidden" id="task-review-warning">Add a file or external output link before submitting.</p>
        </section>
        <footer class="task-inspector-footer">
            ${renderTaskVerificationAction(task)}
            ${['todo', 'in_progress', 'stuck'].includes(status) ? '<button class="button button-primary" type="button" data-submit-review>Submit for Review</button>' : ''}
            ${status === 'review' && ['admin', 'executive'].includes(String(currentView)) ? '<button class="button button-primary" type="button" data-approve-review>Approve & Mark Done</button><button class="button button-secondary" type="button" data-request-revision>Request Revision</button>' : ''}
            <button class="button button-delete" type="button" data-delete-task="${Number(task.id)}">Delete item</button>
            <button class="button button-quiet" type="button" data-toggle-task-archive="${Number(task.id)}" data-archived="${task.archived ? 'true' : 'false'}">${task.archived ? 'Restore' : 'Archive'}</button>
            <button class="button button-quiet" type="button" data-inspector-close>Cancel</button>
            <button class="button button-primary" type="submit" form="task-inspector-edit-form">Save changes</button>
        </footer>
    </div>`;
    const eventSelect = container.querySelector('#task-inspector-edit-form [name="event_id"]');
    populateTaskEventSelect(eventSelect, task.workspace_id, task.event_id, canUseNoEvent);
}

function renderTaskCalendar(tasks = eventTasks) {
    const calendar = document.getElementById('task-calendar');
    const year = taskCalendarDate.getFullYear();
    const month = taskCalendarDate.getMonth();
    document.getElementById('task-calendar-month').textContent =
        taskCalendarDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const slotCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const todayString = getGuildDateString();
    const tasksByDeadline = new Map();
    tasks.filter((task) => task.deadline).forEach((task) => {
        if (!tasksByDeadline.has(task.deadline)) tasksByDeadline.set(task.deadline, []);
        tasksByDeadline.get(task.deadline).push(task);
    });
    const dayCells = Array.from({ length: slotCount }, (_, index) => {
        const day = index - firstWeekday + 1;
        if (day < 1 || day > daysInMonth) return '<div class="calendar-day outside-month" aria-hidden="true"></div>';
        const dateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const dayTasks = tasksByDeadline.get(dateKey) || [];
        return `<div class="calendar-day${dateKey === todayString ? ' today' : ''}" aria-label="${dateKey}, ${dayTasks.length} tasks">
            <span class="calendar-day-number">${day}</span>
            <div class="calendar-day-tasks">${dayTasks.map((task) =>
                `<button class="calendar-task-chip priority-${String(task.priority).toLowerCase()}${Number(task.progress) === 100 ? ' completed' : ''}" type="button" data-calendar-task="${Number(task.id)}" title="${escapeHtml(task.committee)} · ${escapeHtml(task.title)} · Due ${escapeHtml(formatGuildDate(task.deadline))}" aria-label="${escapeHtml(task.title)}, due ${escapeHtml(formatGuildDate(task.deadline))}">
                    <span>${escapeHtml(task.committee)}</span>${escapeHtml(task.title)}
                </button>`
            ).join('')}</div>
        </div>`;
    }).join('');
    calendar.innerHTML = `<div class="calendar-weekdays">${weekdays.map((weekday) => `<span>${weekday}</span>`).join('')}</div>
        <div class="calendar-days">${dayCells}</div>
        ${!tasksByDeadline.size ? '<p class="calendar-empty-note">No tasks have deadlines yet. Add a deadline to a task to see it on this calendar.</p>' : ''}`;
}

function setTaskView(view) {
    taskView = view;
    const showProjects = view === 'projects';
    const showCalendar = view === 'calendar';
    const calendarView = document.getElementById('task-calendar-view');
    calendarView.classList.toggle('hidden', !showCalendar);
    if (showCalendar) calendarView.open = true;
    document.getElementById('task-kanban-view').classList.toggle('hidden', showCalendar || showProjects);
    document.getElementById('project-mode-content').classList.toggle('hidden', !showProjects);
    document.getElementById('task-workspace-filter').classList.toggle('hidden', showProjects);
    document.getElementById('task-event-select').classList.toggle('hidden', showProjects);
    document.querySelectorAll('.task-project-context').forEach((select) => select.classList.toggle('hidden', !showProjects));
    document.getElementById('task-toggle-archived').classList.toggle('hidden', showProjects || showCalendar);
    document.querySelector('.task-toolbar').dataset.view = view;
    document.querySelectorAll('[data-task-view]').forEach((button) => {
        const selected = button.dataset.taskView === view;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
    });
    document.getElementById('task-open-timeline').classList.toggle('active', showCalendar);
    document.getElementById('task-open-projects').classList.toggle('active', showProjects);
    renderEventTasks();
    if (showCalendar) renderTaskCalendar();
    if (showProjects) {
        void loadProjectWorkspaces(document.getElementById('project-workspace-select').value)
            .catch((error) => showToast(error.message, true));
    }
}

function renderDashboard() {
    const today = getGuildDateString();
    const regularMembers = members.filter((member) => member.role === 'Member');
    const staff = members.filter((member) => member.role !== 'Member');
    const tierClass = (tier) => {
        const normalized = String(tier || '').toLowerCase();
        return normalized === 'vip' ? 'vip' : normalized.includes('plus') ? 'plus' : 'basic';
    };
    const visibleMembers = regularMembers.filter((member) => {
        const search = document.getElementById('dashboard-member-search').value.trim().toLowerCase();
        return !search || `${member.name} ${member.custom_id || ''} ${member.tier || ''}`.toLowerCase().includes(search);
    });
    document.getElementById('stat-members').textContent = regularMembers.length;
    const upcomingEvents = events.filter((event) => !event.closed_at && event.event_date >= today)
        .sort((a, b) => String(a.event_date).localeCompare(String(b.event_date)));
    document.getElementById('stat-events').textContent = upcomingEvents.length;
    document.getElementById('stat-points').textContent = members.reduce((total, member) => total + Number(member.points || 0), 0).toLocaleString();
    const tierCounts = regularMembers.reduce((counts, member) => {
        const tier = tierClass(member.tier);
        counts[tier] += 1;
        return counts;
    }, { vip: 0, plus: 0, basic: 0 });
    document.getElementById('stat-member-breakdown').innerHTML =
        `<span class="tier-legend tier-vip"><i></i>${tierCounts.vip} VIP</span><span class="tier-legend tier-plus"><i></i>${tierCounts.plus} Plus</span><span class="tier-legend tier-basic"><i></i>${tierCounts.basic} Basic</span>`;

    const renderLeaderboard = (rows, tbodyId, emptyText, detail) => {
        const tbody = document.getElementById(tbodyId);
        const isMemberLeaderboard = tbodyId === 'leaderboard-body';
        const filteredRows = isMemberLeaderboard
            ? rows.filter((member) => visibleMembers.includes(member))
            : rows;
        const leaderboard = [...filteredRows].sort((a, b) => Number(b.points || 0) - Number(a.points || 0)).slice(0, 10);
        tbody.innerHTML = leaderboard.length ? leaderboard.map((member, index) => `
        <tr>
            <td><span class="rank ${index < 3 ? 'rank-highlight' : ''}">#${index + 1}</span></td>
            <td><strong>${escapeHtml(member.name)}</strong><small class="table-subtext">${escapeHtml(member.custom_id || '—')}</small></td>
            <td><span class="member-tier-pill tier-${isMemberLeaderboard ? tierClass(detail(member)) : 'staff'}">${escapeHtml(isMemberLeaderboard && detail(member) === 'Regular' ? 'Basic' : detail(member))}</span></td>
            <td class="align-right points-cell"><strong>${Number(member.points || 0).toLocaleString()}</strong><span class="leaderboard-points-meter"><i style="width:${Math.max(4, Math.round(Number(member.points || 0) / Math.max(1, Number(leaderboard[0].points || 0)) * 100))}%"></i></span></td>
        </tr>`).join('') : `<tr><td colspan="4" class="empty-cell">${emptyText}</td></tr>`;
    };
    renderLeaderboard(regularMembers, 'leaderboard-body', visibleMembers.length ? 'No members registered yet.' : 'No members match this search.', (member) => member.tier || 'Regular');
    renderLeaderboard(staff, 'staff-leaderboard-body', 'No officers registered yet.', (member) => member.role);
    document.getElementById('dashboard-upcoming-events').innerHTML = upcomingEvents.length
        ? upcomingEvents.slice(0, 4).map((event) => `<article class="dashboard-event-item">
            <span class="dashboard-event-status">${event.closed_at ? 'Closed' : 'Check-in open'}</span>
            <strong>${escapeHtml(event.name)}</strong>
            <span>${escapeHtml(event.event_date)}${event.points ? ` · ${Number(event.points)} pts` : ''}</span>
        </article>`).join('')
        : '<p class="empty-cell">No upcoming events.</p>';
    const recentAwards = [...attendance.map((item) => ({
        member_name: item.member_name || 'Guild member',
        description: item.event_name || 'Event attendance',
        points: Number(item.points_awarded || 0),
        timestamp: item.timestamp
    })), ...pointAdjustments.filter((item) => Number(item.delta) > 0).map((item) => ({
        member_name: item.member_name || 'Guild member',
        description: item.reason || 'Points adjustment',
        points: Number(item.delta),
        timestamp: item.created_at
    }))].sort((a, b) =>
        (parseServerTimestamp(b.timestamp)?.valueOf() || 0) - (parseServerTimestamp(a.timestamp)?.valueOf() || 0)
    ).slice(0, 5);
    document.getElementById('dashboard-recent-awards').innerHTML = recentAwards.length
        ? recentAwards.map((award) => `<article class="dashboard-award-item">
            <span class="dashboard-award-avatar" aria-hidden="true">${escapeHtml(award.member_name.trim().split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase())}</span>
            <span><strong>${escapeHtml(award.member_name)}</strong><small>+${award.points} pts · ${escapeHtml(award.description)}</small></span>
        </article>`).join('')
        : '<p class="empty-cell">Sign in as staff to view recent point awards.</p>';
}

async function loadProfile() {
    const result = await api('/api/profile');
    profileAttendance = result.attendance;
    document.getElementById('profile-name').textContent = result.profile.name;
    document.getElementById('profile-role').textContent = result.profile.role.toUpperCase();
    document.getElementById('profile-points').textContent = Number(result.profile.points || 0).toLocaleString();
    const pointsActivity = result.points_activity || [];
    document.getElementById('profile-earned-points').textContent = Number(result.earned_points || 0).toLocaleString();
    document.getElementById('profile-points-body').innerHTML = pointsActivity.length
        ? pointsActivity.map((item) => {
            const date = parseServerTimestamp(item.created_at);
            const dateText = date && !Number.isNaN(date.valueOf())
                ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
                : '—';
            const delta = Number(item.points_delta || 0);
            return `<tr><td><strong>${escapeHtml(item.source)}</strong></td><td>${escapeHtml(item.description || '')}</td><td>${escapeHtml(dateText)}</td><td class="align-right ${delta >= 0 ? 'adjustment-add' : 'adjustment-deduct'}">${delta > 0 ? '+' : ''}${delta.toLocaleString()} pts</td></tr>`;
        }).join('')
        : '<tr><td colspan="4" class="empty-cell">No points activity yet.</td></tr>';
    document.getElementById('profile-attendance-count').textContent = result.attendance.length.toLocaleString();
    document.getElementById('profile-guild-id').textContent = result.profile.custom_id || '—';
    document.getElementById('profile-tier').textContent = result.profile.role === 'member'
        ? (result.profile.tier || 'Regular')
        : 'Guild staff';
    document.getElementById('profile-attendance-body').innerHTML = result.attendance.length
        ? result.attendance.map((item) => {
            const date = parseServerTimestamp(item.timestamp);
            const dateText = date && !Number.isNaN(date.valueOf())
                ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
                : '—';
            return `<tr><td><strong>${escapeHtml(item.event_name)}</strong></td><td>${escapeHtml(dateText)}</td><td class="align-right points-cell">+${Number(item.points_awarded || 0).toLocaleString()}</td></tr>`;
        }).join('')
        : '<tr><td colspan="3" class="empty-cell">No attendance records yet.</td></tr>';

    await loadProfileTasks();
    if (!profileTaskPollTimer) {
        profileTaskPollTimer = window.setInterval(() => {
            if (!authenticatedStaff) return;
            void loadProfileTasks(true).catch((error) => {
                if (!isNetworkError(error)) showToast(error.message, true);
            });
        }, 30000);
    }
}

async function loadProfileTasks(notifyNewAssignments = false) {
    const tasks = await api('/api/profile/tasks');
    const previousIds = new Set(profileTasks.map((task) => String(task.id)));
    const newAssignments = tasks.filter((task) => !previousIds.has(String(task.id)));
    profileTasks = tasks;
    const submittedCount = tasks.filter((task) => task.submitted === true || Number(task.submitted) === 1).length;
    const earnedPoints = tasks.reduce((total, task) => total +
        (task.points_verified === true || Number(task.points_verified) === 1 ? Number(task.points_awarded ?? 2) : 0), 0);
    const notice = document.getElementById('profile-task-notice');
    notice.textContent = tasks.length
        ? `${tasks.length} quest${tasks.length === 1 ? '' : 's'} · ${submittedCount} submitted · ${earnedPoints.toLocaleString()} quest points earned.`
        : 'No quests are currently assigned to your guild ID.';
    document.getElementById('profile-task-list').innerHTML = tasks.length ? tasks.map((task) =>
        `<article class="profile-task">
            <div class="profile-task-copy">
                <strong>${escapeHtml(task.title)}</strong>
                <small>${escapeHtml(task.workspace_name || task.committee || 'General')} · ${escapeHtml(task.event_name || 'Committee-level task')}</small>
                ${task.description ? `<small class="profile-task-description">${escapeHtml(task.description)}</small>` : ''}
                <div class="profile-task-details">
                    <span><b>Committee</b>${escapeHtml(task.workspace_name || task.committee || 'General')}</span>
                    <span><b>Event</b>${escapeHtml(task.event_name || 'None')}</span>
                    <span><b>Priority</b>${escapeHtml(TASK_WORKFLOW_PRIORITIES.find((item) => item.value === getTaskWorkflowPriority(task))?.label || 'Medium')}</span>
                    <span><b>Due</b>${task.deadline ? escapeHtml(formatGuildDate(task.deadline)) : 'No deadline'}</span>
                    <span><b>Points</b>${Number(task.points_reward || 2)} pts</span>
                    <span><b>Progress</b>${Number(task.progress || 0)}%</span>
                    <span><b>Assignees</b>${task.assignees?.length ? escapeHtml(task.assignees.map((guildId) =>
                        members.find((member) => member.custom_id === guildId)?.name || guildId
                    ).join(', ')) : 'Unassigned'}</span>
                    <span><b>Checklist</b>${(task.subtasks || []).filter((item) => item.completed === true || Number(item.completed) === 1).length}/${(task.subtasks || []).length} complete</span>
                    <span><b>Updates</b>${Number(task.comment_count || 0)}</span>
                    <span><b>Attachments</b>${Number(task.attachment_count || 0)}</span>
                </div>
                ${task.link_url ? `<a class="profile-task-link" href="${escapeHtml(task.link_url)}" target="_blank" rel="noopener noreferrer">Open task reference link</a>` : ''}
            </div>
            <span class="role-pill">${escapeHtml(taskStatusLabel(getTaskWorkflowStatus(task)))}</span>
            <button class="button button-secondary profile-task-submit" type="button" data-task-submission="${Number(task.id)}" data-submitted="${task.submitted ? 'true' : 'false'}">
                ${task.submitted ? 'Undo submission' : 'Submit for verification'}
            </button>
        </article>`
    ).join('') : '<p class="empty-state">No tasks assigned to you.</p>';
    if (notifyNewAssignments && newAssignments.length) {
        showToast(`You have ${newAssignments.length} new task assignment${newAssignments.length === 1 ? '' : 's'}.`);
    }
}

function clearPrivateProfileData() {
    profileAttendance = [];
    profileTasks = [];
    document.getElementById('profile-name').textContent = 'My guild profile';
    document.getElementById('profile-role').textContent = 'MEMBER';
    document.getElementById('profile-points').textContent = '0';
    document.getElementById('profile-earned-points').textContent = '0';
    document.getElementById('profile-attendance-count').textContent = '0';
    document.getElementById('profile-guild-id').textContent = '—';
    document.getElementById('profile-tier').textContent = 'Guild member';
    document.getElementById('profile-attendance-body').innerHTML = '<tr><td colspan="3" class="empty-cell">No attendance records yet.</td></tr>';
    document.getElementById('profile-points-body').innerHTML = '<tr><td colspan="4" class="empty-cell">No points activity yet.</td></tr>';
    document.getElementById('profile-task-notice').textContent = '';
    document.getElementById('profile-task-list').replaceChildren();
}

async function loadMerch() {
    merchItems = await api('/api/merch');
    renderPosMemberOptions();
    renderMerch();
    renderInventoryManager();
}

function addMerchVariantRow(name = '', inventory = 0) {
    const editor = document.getElementById('merch-variants-editor');
    const row = document.createElement('div');
    row.className = 'merch-variant-row';
    row.innerHTML = `
        <input class="field merch-variant-name" type="text" maxlength="60" required placeholder="Variant name" aria-label="Variant name">
        <input class="field merch-variant-stock" type="number" min="0" step="1" required value="0" aria-label="Variant stock">
        <button class="button button-quiet merch-remove-variant" type="button" aria-label="Remove variant">Remove</button>`;
    row.querySelector('.merch-variant-name').value = name;
    row.querySelector('.merch-variant-stock').value = Number.isSafeInteger(Number(inventory)) ? Number(inventory) : 0;
    row.querySelector('.merch-remove-variant').addEventListener('click', () => {
        row.remove();
        if (!editor.querySelector('.merch-variant-row')) addMerchVariantRow('Standard', 0);
    });
    editor.appendChild(row);
}

function setMerchVariantRows(variants) {
    const editor = document.getElementById('merch-variants-editor');
    editor.replaceChildren();
    const rows = variants?.length ? variants : [{ variant: 'Standard', inventory: 0 }];
    rows.forEach((variant) => addMerchVariantRow(variant.variant, Number(variant.inventory) || 0));
}

function readMerchVariantRows() {
    return Array.from(document.querySelectorAll('#merch-variants-editor .merch-variant-row')).map((row) => ({
        variant: row.querySelector('.merch-variant-name').value.trim(),
        inventory: Number(row.querySelector('.merch-variant-stock').value)
    }));
}

setMerchVariantRows([{ variant: 'Standard', inventory: 0 }]);

function renderMerch() {
    const container = document.getElementById('merch-list');
    const isAdmin = currentView === 'admin';
    const searchTerm = document.getElementById('merch-search').value.trim().toLocaleLowerCase();
    const stockFilter = document.getElementById('merch-stock-filter').value;
    const categoryFilter = document.getElementById('merch-category-filter').value;
    document.getElementById('merch-add-product-button').classList.toggle('hidden', !isAdmin);
    document.getElementById('merch-intro').textContent = isAdmin
        ? 'Process counter sales, update variant inventory, and fulfill guild merchandise orders.'
        : 'Browse available guild merchandise and current stock.';
    container.classList.toggle('merch-admin-view', isAdmin);
    const categorySelect = document.getElementById('merch-category-filter');
    const savedCategory = categorySelect.value;
    const categories = [...new Set(merchItems.map((item) => item.category || 'Accessories'))].sort();
    categorySelect.innerHTML = '<option value="">All categories</option>' +
        categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join('');
    if (categories.includes(savedCategory)) categorySelect.value = savedCategory;
    const visibleItems = merchItems.filter((item) => {
        const searchable = `${item.name} ${item.description || ''}`.toLocaleLowerCase();
        const totalInventory = (item.variants || []).reduce((total, variant) => total + Number(variant.inventory), 0);
        return (isAdmin || item.is_active)
            && (!searchTerm || searchable.includes(searchTerm))
            && (!categoryFilter || (item.category || 'Accessories') === categoryFilter)
            && (stockFilter === 'all'
                || (stockFilter === 'available' && totalInventory > 0)
                || (stockFilter === 'sold-out' && totalInventory === 0));
    });
    document.getElementById('merch-results-count').textContent =
        `${visibleItems.length} ${visibleItems.length === 1 ? 'item' : 'items'}`;
    container.innerHTML = visibleItems.length ? visibleItems.map((item) => {
        const variants = item.variants?.length ? item.variants : [{ variant: 'Standard', inventory: Number(item.inventory) || 0 }];
        const totalInventory = variants.reduce((total, variant) => total + Number(variant.inventory), 0);
        const variantOptions = variants.map((variant) => `<option value="${escapeHtml(variant.variant)}"${Number(variant.inventory) < 1 ? ' disabled' : ''}>${escapeHtml(variant.variant)} · ${Number(variant.inventory)} in stock</option>`).join('');
        const variantList = variants.map((variant) => `<span class="merch-variant-chip ${Number(variant.inventory) < 1 ? 'sold-out' : ''}" title="${Number(variant.inventory)} in stock">${escapeHtml(variant.variant)}<small>${Number(variant.inventory)} in stock</small></span>`).join('');
        return `<article class="panel merch-card${totalInventory === 0 ? ' merch-sold-out' : ''}">
            ${item.image_type ? `<img class="merch-product-image" src="/api/merch/${Number(item.id)}/image" alt="${escapeHtml(item.name)}" loading="lazy">` : '<div class="merch-image-placeholder" aria-hidden="true">NCGG</div>'}
            <div class="merch-card-body">
                <span class="merch-stock ${totalInventory > 0 ? 'in-stock' : 'out-of-stock'}">${totalInventory > 0 ? `${totalInventory} ${isAdmin ? 'IN STOCK' : 'available'}` : 'Out of stock'}</span>
                <span class="merch-category-label">${escapeHtml(item.category || 'Accessories')}${item.is_active ? '' : ' · INACTIVE'}</span>
                <h2>${escapeHtml(item.name)}</h2><p>${escapeHtml(item.description || 'Guild merchandise')}</p>
                <strong class="merch-price">${formatMerchPrice(item.price_cents)}</strong>
                <div class="merch-variant-list" aria-label="Variants">${variantList}</div>
                <label class="merch-variant-picker">VARIANT<select class="field" data-product-variant="${Number(item.id)}">${variantOptions}</select></label>
                <button class="button button-primary pos-add-button" type="button" data-add-to-cart="${Number(item.id)}"${totalInventory < 1 ? ' disabled' : ''}>
                    ${totalInventory < 1 ? 'Unavailable' : '＋ Add to order'}
                </button>
            </div>
            ${isAdmin ? `<div class="merch-admin-actions"><button class="button button-secondary" type="button" data-edit-merch="${Number(item.id)}">Edit</button><button class="button button-delete" type="button" data-delete-merch="${Number(item.id)}">Remove</button></div>` : ''}
        </article>`
    }).join('') : `<div class="empty-state">${merchItems.length ? 'No products match your search or stock filter.' : 'No merchandise listed yet.'}</div>`;
    renderMerchCart();
}

function renderMerchCart() {
    const container = document.getElementById('pos-cart-items');
    let totalCents = 0;
    const lines = Array.from(merchCart, ([cartKey, quantity]) => {
        const separatorIndex = cartKey.indexOf('::');
        const itemId = Number(cartKey.slice(0, separatorIndex));
        const variantName = cartKey.slice(separatorIndex + 2);
        const item = merchItems.find((row) => Number(row.id) === itemId);
        const variant = item?.variants?.find((row) => row.variant === variantName);
        if (!item || !variant || Number(variant.inventory) < 1) {
            merchCart.delete(cartKey);
            return '';
        }
        const availableQuantity = Math.min(quantity, Number(variant.inventory));
        if (availableQuantity !== quantity) merchCart.set(cartKey, availableQuantity);
        const lineTotal = Number(item.price_cents) * availableQuantity;
        totalCents += lineTotal;
        return `<article class="pos-cart-line">
            <div class="pos-cart-line-info"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(variantName)} · ${formatMerchPrice(item.price_cents)} each</small></div>
            <div class="pos-quantity-control" aria-label="${escapeHtml(item.name)} quantity">
                <button type="button" data-cart-change="${escapeHtml(cartKey)}" data-quantity-delta="-1" aria-label="Decrease ${escapeHtml(item.name)} quantity">−</button>
                <span>${availableQuantity}</span>
                <button type="button" data-cart-change="${escapeHtml(cartKey)}" data-quantity-delta="1" aria-label="Increase ${escapeHtml(item.name)} quantity"${availableQuantity >= Number(variant.inventory) ? ' disabled' : ''}>＋</button>
            </div>
            <strong class="pos-line-total">${formatMerchPrice(lineTotal)}</strong>
            <button type="button" class="pos-remove-line" data-cart-remove="${escapeHtml(cartKey)}" aria-label="Remove ${escapeHtml(item.name)} from order">Remove</button>
        </article>`;
    }).filter(Boolean);
    container.innerHTML = lines.length ? lines.join('') : '<p class="pos-cart-empty">Add products to start an order preview.</p>';
    const discountPercent = Number(document.getElementById('pos-discount').value || 0);
    const discountCents = Math.round(totalCents * discountPercent / 100);
    document.getElementById('pos-cart-subtotal').textContent = formatMerchPrice(totalCents);
    document.getElementById('pos-cart-discount').textContent = `−${formatMerchPrice(discountCents)}`;
    document.getElementById('pos-cart-total').textContent = formatMerchPrice(totalCents - discountCents);
    const itemCount = Array.from(merchCart.values()).reduce((total, quantity) => total + quantity, 0);
    document.getElementById('mobile-pos-cart-count').textContent = `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
    document.getElementById('mobile-pos-cart-total').textContent = formatMerchPrice(totalCents - discountCents);
    document.getElementById('pos-amount-paid').placeholder = `Leave blank to pay in full (${(totalCents / 100).toFixed(2)})`;
    renderPosPaymentControls(totalCents - discountCents);
}

document.getElementById('mobile-pos-cart-bar').addEventListener('click', () => {
    document.querySelector('.pos-cart')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function renderPosPaymentControls(totalCents) {
    const isTab = document.getElementById('pos-payment-method').value === 'tab_utang';
    const paymentMethod = document.getElementById('pos-payment-method').value;
    const isWalkIn = document.getElementById('pos-buyer-type').value === 'walk-in';
    const buyer = members.find((member) => member.custom_id === document.getElementById('pos-member-buyer').value);
    const canTab = !isWalkIn && buyer && ['Officer', 'Executive'].includes(buyer.role);
    document.querySelector('#pos-payment-method option[value="tab_utang"]').disabled = !canTab;
    if (isTab && !canTab) document.getElementById('pos-payment-method').value = 'cash';
    const tabSelected = document.getElementById('pos-payment-method').value === 'tab_utang';
    document.getElementById('pos-amount-paid-wrap').classList.toggle('hidden', tabSelected);
    const amount = Number(document.getElementById('pos-amount-paid').value);
    document.getElementById('pos-due-date-wrap').classList.toggle('hidden', !tabSelected && (!amount || amount >= totalCents));
    const referenceInput = document.getElementById('pos-reference-number');
    const requiresReference = totalCents > 0 && paymentMethod !== 'tab_utang' &&
        ['gcash', 'qr', 'online'].includes(paymentMethod);
    document.getElementById('pos-reference-wrap').classList.toggle('hidden', !requiresReference);
    referenceInput.required = requiresReference;
    if (!requiresReference) referenceInput.value = '';
    document.getElementById('pos-award-points').disabled = tabSelected || totalCents < 10000;
    document.getElementById('pos-award-points').closest('label').classList.toggle('muted', tabSelected || totalCents < 10000);
    document.getElementById('pos-member-buyer-wrap').classList.toggle('hidden', isWalkIn);
    document.getElementById('pos-walkin-buyer-wrap').classList.toggle('hidden', !isWalkIn);
}

async function processPosCheckout() {
    if (!merchCart.size) {
        showToast('Add merchandise to the cart before checkout.', true);
        return;
    }
    const buyerType = document.getElementById('pos-buyer-type').value;
    const paymentMethod = document.getElementById('pos-payment-method').value;
    if (['gcash', 'qr', 'online'].includes(paymentMethod) &&
        Number(document.getElementById('pos-cart-total').textContent.replace(/[^\d.]/g, '')) > 0 &&
        !document.getElementById('pos-reference-number').value.trim()) {
        showToast('Enter the payment reference number for GCash, QR, or online payments.', true);
        document.getElementById('pos-reference-number').focus();
        return;
    }
    const items = Array.from(merchCart, ([key, quantity]) => {
        const [productId, ...variantParts] = key.split('::');
        return { product_id: Number(productId), variant: variantParts.join('::'), quantity };
    });
    const payload = {
        buyer_type: buyerType,
        buyer_id: buyerType === 'member' ? document.getElementById('pos-member-buyer').value : undefined,
        buyer_name: buyerType === 'walk-in' ? document.getElementById('pos-walkin-name').value.trim() : undefined,
        items,
        discount_percent: Number(document.getElementById('pos-discount').value),
        payment_method: paymentMethod,
        reference_number: document.getElementById('pos-reference-number').value.trim() || undefined,
        amount_paid_cents: paymentMethod === 'tab_utang'
            ? 0
            : document.getElementById('pos-amount-paid').value === ''
                ? undefined
                : Math.round(Number(document.getElementById('pos-amount-paid').value) * 100),
        due_date: document.getElementById('pos-due-date').value || undefined,
        award_points: document.getElementById('pos-award-points').checked
    };
    const total = document.getElementById('pos-cart-total').textContent;
    if (!window.confirm(`Process this order for ${total} and deduct the selected stock?`)) return;
    const button = document.getElementById('pos-checkout');
    button.disabled = true;
    try {
        const result = await api('/api/pos/orders', { method: 'POST', body: JSON.stringify(payload) });
        merchCart.clear();
        document.getElementById('pos-amount-paid').value = '';
        document.getElementById('pos-reference-number').value = '';
        document.getElementById('pos-due-date').value = '';
        document.getElementById('pos-discount').value = '0';
        document.getElementById('pos-award-points').checked = false;
        renderMerch();
        showPosReceipt(result);
        showToast(`Order ${result.order_code} recorded · ${formatMerchPrice(result.total_cents)}.`);
        await loadMerch();
        if (document.querySelector('[data-pos-panel="orders"]').classList.contains('hidden') === false) await loadPosOrders();
    } catch (error) {
        showToast(error.message, true);
    } finally {
        button.disabled = false;
    }
}

function renderPosMemberOptions() {
    const select = document.getElementById('pos-member-buyer');
    const selected = select.value;
    select.innerHTML = '<option value="">Select a member</option>' + members.filter((member) => member.custom_id).map((member) =>
        `<option value="${escapeHtml(member.custom_id)}">${escapeHtml(member.name)} · ${escapeHtml(member.custom_id)} · ${escapeHtml(member.role)}</option>`
    ).join('');
    if (members.some((member) => member.custom_id === selected)) select.value = selected;
}

function renderInventoryManager() {
    const container = document.getElementById('inventory-list');
    if (!container) return;
    container.innerHTML = merchItems.length ? `<table><thead><tr><th>PRODUCT</th><th>CATEGORY</th><th>VARIANT STOCK</th><th>ALERT</th><th>STATUS</th></tr></thead><tbody>${merchItems.map((item) => {
        const variants = item.variants?.length ? item.variants : [{ variant: 'Standard', inventory: Number(item.inventory) || 0 }];
        const total = variants.reduce((sum, variant) => sum + Number(variant.inventory), 0);
        const low = total <= Number(item.low_stock_threshold ?? 5);
        return `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td>${escapeHtml(item.category || 'Accessories')}</td><td>${variants.map((variant) => `<span class="inventory-variant${Number(variant.inventory) <= Number(item.low_stock_threshold ?? 5) ? ' low-stock' : ''}">${escapeHtml(variant.variant)}: ${Number(variant.inventory)}</span>`).join(' ')}</td><td>${Number(item.low_stock_threshold ?? 5)}</td><td><span class="role-pill${low ? ' low-stock' : ''}">${low ? 'LOW STOCK' : item.is_active ? 'Active' : 'Inactive'}</span></td></tr>`;
    }).join('')}</tbody></table>` : '<div class="empty-state">No products in the catalog yet.</div>';
}

async function loadPosOrders() {
    posOrders = await api('/api/pos/orders');
    renderPosOrders(posOrders);
}

function renderPosOrders(orders) {
    const filter = document.getElementById('pos-order-filter').value;
    const filtered = orders.filter((order) => !filter || order.payment_status === filter || order.fulfillment_status === filter);
    const tbody = document.getElementById('pos-orders-body');
    const canTransact = authenticatedStaff?.can_pos_transact === true;
    tbody.innerHTML = filtered.length ? filtered.map((order) => {
        const items = order.items.map((item) => `${escapeHtml(item.product_name)} (${escapeHtml(item.variant)}) ×${Number(item.quantity)}`).join('<br>');
        const payments = (order.payments || []).map((payment) =>
            `<small class="table-subtext">${escapeHtml(payment.payment_channel)}${payment.reference_number ? ` · Ref ${escapeHtml(payment.reference_number)}` : ''}</small>`
        ).join('');
        const paymentChannel = order.payments?.length
            ? order.payments.map((payment) => escapeHtml(payment.payment_channel)).join(', ')
            : escapeHtml(order.payment_channel || order.payment_method);
        const state = order.voided_at ? 'VOIDED' : escapeHtml(order.fulfillment_status);
        const actions = `<button class="button button-secondary" type="button" data-pos-receipt="${Number(order.id)}">Receipt</button>${!canTransact || order.fulfillment_status !== 'pending_pickup' ? state : `
            ${order.payment_status !== 'paid' ? `<form class="pos-payment-form" data-pos-payment="${Number(order.id)}"><input class="field" name="amount" type="number" min="0.01" step="0.01" required placeholder="Payment ₱"><select class="field" name="method"><option value="cash">Cash</option><option value="gcash">GCash</option><option value="qr">QR payment</option><option value="online">Online payment</option></select><label class="pos-payment-reference hidden">Reference #<input class="field" name="reference_number" type="text" maxlength="120" autocomplete="off"></label><button class="button button-secondary" type="submit">Record</button></form>` : ''}
            ${order.payment_status === 'paid' ? `<button class="button button-secondary" type="button" data-pos-complete="${Number(order.id)}">Complete pickup</button>` : ''}
            <button class="button button-delete" type="button" data-pos-void="${Number(order.id)}">Void receipt</button>`}`;
        return `<tr><td><strong>${escapeHtml(order.order_code)}</strong><small class="table-subtext">${escapeHtml(String(order.created_at || '').slice(0, 16))}</small></td><td>${escapeHtml(order.buyer_name)}<small class="table-subtext">${escapeHtml(order.buyer_id || 'Walk-in')}</small></td><td>${items}</td><td>${formatMerchPrice(order.total_cents)}<small class="table-subtext">Paid ${formatMerchPrice(order.amount_paid_cents)}${order.due_date ? ` · Due ${escapeHtml(order.due_date)}` : ''}</small></td><td><span class="role-pill">${escapeHtml(order.payment_status)} · ${paymentChannel}</span>${payments}</td><td>${escapeHtml(order.cashier_name)}<small class="table-subtext">${escapeHtml(order.cashier_id)}</small></td><td>${state}</td><td>${actions}</td></tr>`;
    }).join('') : '<tr><td class="empty-cell" colspan="8">No orders match this filter.</td></tr>';
}

async function loadPosAccessList() {
    const officers = await api('/api/admin/pos-access');
    const list = document.getElementById('pos-access-list');
    list.innerHTML = officers.length ? officers.map((officer) => `
        <form class="pos-access-row" data-pos-access="${escapeHtml(officer.custom_id)}">
            <div><strong>${escapeHtml(officer.name)}</strong><span class="muted">${escapeHtml(officer.custom_id)}</span></div>
            <label class="pos-access-toggle"><input type="checkbox" name="enabled"${officer.pos_access ? ' checked' : ''}> Allow POS transactions</label>
            <button class="button button-secondary" type="submit">Save</button>
        </form>`).join('') : '<p class="muted">No Officers are registered yet.</p>';
}

function showPosReceipt(order) {
    const balanceCents = Math.max(0, Number(order.total_cents) - Number(order.amount_paid_cents));
    const items = (order.items || []).map((item) => `
        <tr><td>${escapeHtml(item.product_name)}<small>${escapeHtml(item.variant)}</small></td>
        <td>${Number(item.quantity)}</td><td>${formatMerchPrice(item.unit_price_cents)}</td>
        <td>${formatMerchPrice(item.subtotal_cents)}</td></tr>`).join('');
    document.getElementById('pos-receipt-content').innerHTML = `
        <article class="pos-receipt">
            <header><p class="eyebrow">NU CEBU GAMING GUILD</p><h2>Purchase receipt</h2><strong class="pos-receipt-code">${escapeHtml(order.order_code)}</strong></header>
            <dl class="pos-receipt-details">
                <div><dt>Confirmed</dt><dd>${escapeHtml(order.created_at)}</dd></div>
                <div><dt>Generated by</dt><dd>${escapeHtml(order.cashier_name)} · ${escapeHtml(order.cashier_id)}</dd></div>
                <div><dt>Buyer</dt><dd>${escapeHtml(order.buyer_name)}${order.buyer_id ? ` · ${escapeHtml(order.buyer_id)}` : ' · Walk-in'}</dd></div>
            </dl>
            <div class="table-wrap"><table><thead><tr><th>ITEM</th><th>QTY</th><th>PRICE</th><th>AMOUNT</th></tr></thead><tbody>${items}</tbody></table></div>
            <dl class="pos-receipt-totals">
                <div><dt>Subtotal</dt><dd>${formatMerchPrice(order.subtotal_cents)}</dd></div>
                <div><dt>Discount (${Number(order.discount_percent)}%)</dt><dd>−${formatMerchPrice(order.discount_cents)}</dd></div>
                <div class="pos-receipt-grand-total"><dt>Total</dt><dd>${formatMerchPrice(order.total_cents)}</dd></div>
                <div><dt>Paid</dt><dd>${formatMerchPrice(order.amount_paid_cents)}</dd></div>
                ${(order.payments || []).map((payment) => `<div><dt>${escapeHtml(payment.payment_channel)}${payment.reference_number ? ` · Ref ${escapeHtml(payment.reference_number)}` : ''}</dt><dd>${formatMerchPrice(payment.amount_cents)}</dd></div>`).join('')}
                <div><dt>Balance · ${escapeHtml(order.payment_status)}</dt><dd>${formatMerchPrice(balanceCents)}</dd></div>
                ${order.due_date ? `<div><dt>Due date</dt><dd>${escapeHtml(order.due_date)}</dd></div>` : ''}
            </dl>
            ${order.voided_at ? `<section class="pos-receipt-void"><strong>VOIDED</strong><p>${escapeHtml(order.voided_at)} · ${escapeHtml(order.voided_by_name)} (${escapeHtml(order.voided_by_id)})</p><p>${escapeHtml(order.void_reason)}</p><p>Refunded ${formatMerchPrice(order.refund_amount_cents)}${order.refund_method ? ` via ${escapeHtml(order.refund_method)}` : ''}${order.refund_reference_number ? ` · Ref ${escapeHtml(order.refund_reference_number)}` : ''}</p></section>` : ''}
            <p class="pos-receipt-thanks">Thank you for supporting NCGG.</p>
        </article>`;
    document.getElementById('pos-receipt-dialog').showModal();
}

function openPosVoidDialog(order) {
    document.getElementById('pos-void-order-id').value = order.id;
    document.getElementById('pos-void-reason').value = '';
    document.getElementById('pos-void-summary').textContent =
        `${order.order_code} · only pending-pickup purchases can be voided.`;
    const refundPanel = document.getElementById('pos-void-refund-panel');
    const refundAmount = Number(order.amount_paid_cents);
    refundPanel.classList.toggle('hidden', refundAmount === 0);
    document.getElementById('pos-void-refund-amount').textContent = refundAmount > 0
        ? `A full refund of ${formatMerchPrice(refundAmount)} is required before this receipt is voided.`
        : 'No payment has been recorded for this purchase.';
    document.getElementById('pos-void-refund-method').value = 'cash';
    document.getElementById('pos-void-refund-reference').value = '';
    renderPosVoidRefundReference();
    document.getElementById('pos-void-dialog').showModal();
}

function renderPosVoidRefundReference() {
    const method = document.getElementById('pos-void-refund-method').value;
    const referenceInput = document.getElementById('pos-void-refund-reference');
    const required = ['gcash', 'qr', 'online'].includes(method) &&
        !document.getElementById('pos-void-refund-panel').classList.contains('hidden');
    document.getElementById('pos-void-refund-reference-wrap').classList.toggle('hidden', !required);
    referenceInput.required = required;
    if (!required) referenceInput.value = '';
}

function renderPosOrderPaymentReference(form) {
    const method = form.querySelector('[name="method"]').value;
    const referenceInput = form.querySelector('[name="reference_number"]');
    const required = ['gcash', 'qr', 'online'].includes(method);
    form.querySelector('.pos-payment-reference').classList.toggle('hidden', !required);
    referenceInput.required = required;
    if (!required) referenceInput.value = '';
}

async function loadPosAnalytics() {
    const result = await api('/api/pos/analytics');
    document.getElementById('pos-revenue').textContent = formatMerchPrice(result.revenue_cents);
    document.getElementById('pos-order-count').textContent = Number(result.orders_count || 0).toLocaleString();
    document.getElementById('pos-outstanding').textContent = formatMerchPrice(result.outstanding_cents);
    document.getElementById('pos-best-sellers').innerHTML = result.best_sellers.length
        ? result.best_sellers.map((item) => `<tr><td><strong>${escapeHtml(item.product_name)}</strong></td><td>${Number(item.quantity_sold)}</td><td>${formatMerchPrice(item.gross_cents)}</td></tr>`).join('')
        : '<tr><td class="empty-cell" colspan="3">No sales recorded.</td></tr>';
    document.getElementById('pos-low-stock').innerHTML = result.low_stock.length
        ? result.low_stock.map((item) => `<div class="pos-low-stock-item"><strong>${escapeHtml(item.name)}</strong><span>${Number(item.inventory)} in stock · threshold ${Number(item.low_stock_threshold)}</span></div>`).join('')
        : '<p class="empty-state">No products are below their stock threshold.</p>';
    if (currentView === 'admin') await loadPosAdminSummary();
}

async function loadPosAdminSummary() {
    const params = new URLSearchParams();
    const startDate = document.getElementById('pos-summary-start-date').value;
    const endDate = document.getElementById('pos-summary-end-date').value;
    const buyerType = document.getElementById('pos-summary-buyer-type').value;
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    if (buyerType) params.set('buyer_type', buyerType);
    const query = params.toString();
    const summary = await api(`/api/pos/admin-summary${query ? `?${query}` : ''}`);
    document.getElementById('pos-category-summary-body').innerHTML = summary.categories.length
        ? summary.categories.map((category) => `<tr><td><strong>${escapeHtml(category.category)}</strong></td><td>${Number(category.quantity_sold).toLocaleString()}</td><td>${formatMerchPrice(category.gross_cents)}</td><td>−${formatMerchPrice(category.discount_cents)}</td><td>${formatMerchPrice(category.net_sales_cents)}</td><td>${formatMerchPrice(category.production_cost_cents)}</td><td class="pos-profit-cell">${formatMerchPrice(category.profit_cents)}</td></tr>`).join('')
        : '<tr><td class="empty-cell" colspan="7">No sales match these filters.</td></tr>';
    document.getElementById('pos-category-summary-total').innerHTML = summary.categories.length
        ? `<tr><th>Total</th><th>${Number(summary.totals.quantity_sold).toLocaleString()}</th><th>${formatMerchPrice(summary.totals.gross_cents)}</th><th>−${formatMerchPrice(summary.totals.discount_cents)}</th><th>${formatMerchPrice(summary.totals.net_sales_cents)}</th><th>${formatMerchPrice(summary.totals.production_cost_cents)}</th><th>${formatMerchPrice(summary.totals.profit_cents)}</th></tr>`
        : '';
}

async function setPosTab(tab) {
    document.querySelectorAll('[data-pos-tab]').forEach((button) => {
        const selected = button.dataset.posTab === tab;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
    });
    document.querySelectorAll('[data-pos-panel]').forEach((panel) => panel.classList.toggle('hidden', panel.dataset.posPanel !== tab));
    if (tab === 'inventory') await loadMerch();
    if (tab === 'movements') await loadPosMovements();
    if (tab === 'reports') {
        await loadPosOrders();
        renderPosReports();
    }
}

let posMovements = [];
let posReportRange = 'today';
let posSelectedCategory = '';
let posSelectedProductId = null;
let posMember = null;
const posCartMeta = new Map();
const POS_QUEUE_ID = 'ncgg_pos_queue';

function posCanManage() {
    const role = String(authenticatedStaff?.role || currentView || '').toLowerCase();
    return ['admin', 'executive', 'president', 'vice president', 'treasurer', 'auditor', 'logistics', 'merch head'].includes(role);
}

function posCanVoid() {
    const role = String(authenticatedStaff?.role || currentView || '').toLowerCase();
    return ['admin', 'executive', 'treasurer'].includes(role);
}

function normalizePosProducts(items) {
    return (items || []).map((item) => {
        const variants = (item.variants || []).map((variant, index) => ({
            variant_id: String(variant.variant_id || variant.id || `v-${item.id}-${index}`),
            sku: variant.sku || `${item.sku || item.id}-${index + 1}`,
            label: variant.label || variant.variant || 'Standard',
            price_override: variant.price_override ?? null,
            inventory: Number(variant.inventory || 0)
        }));
        return {
            ...item,
            sku: item.sku || `NCGG-${item.id}`,
            base_price: Number(item.base_price ?? item.price_cents ?? 0),
            cost_price: Number(item.cost_price ?? item.cost_price_cents ?? 0),
            variants,
            addons: (item.addons || []).map((addon, index) => ({
                addon_id: String(addon.addon_id || `a-${item.id}-${index}`),
                label: addon.label || addon.name || 'Add-on',
                price_cents: Number(addon.price_cents || 0)
            })),
            bundle_components: item.bundle_components || [],
            has_variants: item.has_variants !== false,
            low_stock_threshold: Number(item.low_stock_threshold ?? 5)
        };
    });
}

function posProductStock(item) {
    return item.variants.length
        ? item.variants.reduce((sum, variant) => sum + Number(variant.inventory), 0)
        : Number(item.inventory || 0);
}

function posStockLabel(item) {
    const stock = posProductStock(item);
    if (stock <= 0) return { label: 'Out of Stock', className: 'out-of-stock' };
    if (stock <= item.low_stock_threshold) return { label: 'Low Stock', className: 'low-stock' };
    return { label: 'In Stock', className: 'in-stock' };
}

function posVariantPrice(item, variant) {
    return variant?.price_override == null ? Number(item.base_price) : Number(variant.price_override);
}

function posCartKey(itemId, variantId) {
    return `${itemId}::${variantId || 'standard'}`;
}

function posCartItemDetails(key) {
    const [itemId, variantId] = key.split('::');
    const item = merchItems.find((row) => Number(row.id) === Number(itemId));
    const variant = item?.variants.find((row) => String(row.variant_id) === variantId);
    return { item, variant };
}

function posCartSubtotal() {
    let total = 0;
    for (const [key, quantity] of merchCart) {
        const { item, variant } = posCartItemDetails(key);
        if (!item) continue;
        const meta = posCartMeta.get(key) || {};
        const addons = (meta.addons || []).reduce((sum, addonId) => {
            const addon = item.addons.find((row) => String(row.addon_id) === String(addonId));
            return sum + Number(addon?.price_cents || 0);
        }, 0);
        total += (posVariantPrice(item, variant) + addons) * quantity;
    }
    return total;
}

function posDiscountCents(subtotal) {
    const amount = Number(document.getElementById('pos-discount').value || 0);
    if (document.getElementById('pos-discount-type').value === 'fixed') {
        return Math.min(subtotal, Math.round(amount * 100));
    }
    return Math.min(subtotal, Math.round(subtotal * Math.min(100, amount) / 100));
}

function renderPosCategoryChips() {
    const categories = ['All', 'Apparel', 'Lanyards & Pins', 'Stickers', 'Bundles', 'Refreshments'];
    const container = document.getElementById('pos-category-chips');
    container.innerHTML = categories.map((category) => {
        const selected = category === 'All' ? !posSelectedCategory : posSelectedCategory === category;
        return `<button class="pos-category-chip${selected ? ' active' : ''}" type="button" data-pos-category="${escapeHtml(category)}">${escapeHtml(category)}</button>`;
    }).join('');
}

function renderMerch() {
    const search = document.getElementById('merch-search').value.trim().toLowerCase();
    const stockFilter = document.getElementById('merch-stock-filter').value;
    const categoryFilter = document.getElementById('merch-category-filter').value || posSelectedCategory;
    const categories = [...new Set(merchItems.map((item) => item.category).filter(Boolean))].sort();
    const categorySelect = document.getElementById('merch-category-filter');
    const savedCategory = categorySelect.value;
    categorySelect.innerHTML = '<option value="">All categories</option>' + categories.map((category) =>
        `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`
    ).join('');
    if (categories.includes(savedCategory)) categorySelect.value = savedCategory;
    const items = merchItems.filter((item) => {
        const stock = posProductStock(item);
        const stockState = posStockLabel(item).className;
        return item.is_active !== false &&
            (!search || `${item.name} ${item.sku} ${item.description || ''}`.toLowerCase().includes(search)) &&
            (!categoryFilter || item.category === categoryFilter) &&
            (stockFilter === 'all' || (stockFilter === 'available' && stock > 0) ||
                (stockFilter === 'low' && stockState === 'low-stock') ||
                (stockFilter === 'sold-out' && stock <= 0));
    });
    document.getElementById('merch-results-count').textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;
    document.getElementById('merch-list').innerHTML = items.length ? items.map((item) => {
        const stock = posStockLabel(item);
        const variantCount = item.variants.length;
        return `<article class="panel merch-card${stock.className === 'out-of-stock' ? ' merch-sold-out' : ''}">
            ${item.image_type ? `<img class="merch-product-image" src="/api/merch/${Number(item.id)}/image" alt="${escapeHtml(item.name)}" loading="lazy">` : '<div class="merch-image-placeholder" aria-hidden="true">NCGG</div>'}
            <div class="merch-card-body">
                <span class="merch-stock ${stock.className}">${escapeHtml(stock.label)}</span>
                <span class="merch-category-label">${escapeHtml(item.category)} · ${escapeHtml(item.sku)}</span>
                <h2>${escapeHtml(item.name)}</h2><p>${escapeHtml(item.description || 'Guild merchandise')}</p>
                <strong class="merch-price">${formatMerchPrice(item.base_price)}</strong>
                <small class="muted">${stock.className === 'out-of-stock' ? 'No stock available' : `${stock === 'Low Stock' ? '' : ''}${posProductStock(item)} units · ${variantCount ? `${variantCount} variants` : 'Standard item'}`}</small>
                <button class="button button-primary pos-add-button" type="button" data-pos-option="${Number(item.id)}"${stock.className === 'out-of-stock' ? ' disabled' : ''}>
                    ${stock.className === 'out-of-stock' ? 'Unavailable' : variantCount || item.addons.length ? 'Choose options' : '＋ Add to cart'}
                </button>
            </div>
        </article>`;
    }).join('') : '<div class="empty-state">No products match this view.</div>';
    renderPosCategoryChips();
    renderMerchCart();
}

function renderMerchCart() {
    const container = document.getElementById('pos-cart-items');
    const lines = [];
    for (const [key, quantity] of merchCart) {
        const { item, variant } = posCartItemDetails(key);
        if (!item) {
            merchCart.delete(key);
            posCartMeta.delete(key);
            continue;
        }
        const maxStock = Number(variant?.inventory || item.inventory || 0);
        const safeQuantity = Math.min(quantity, maxStock);
        if (safeQuantity !== quantity) merchCart.set(key, safeQuantity);
        if (!safeQuantity) {
            merchCart.delete(key);
            posCartMeta.delete(key);
            continue;
        }
        const meta = posCartMeta.get(key) || {};
        const addonNames = (meta.addons || []).map((id) => item.addons.find((addon) => String(addon.addon_id) === String(id))?.label).filter(Boolean);
        const unitPrice = posVariantPrice(item, variant) + (meta.addons || []).reduce((sum, id) =>
            sum + Number(item.addons.find((addon) => String(addon.addon_id) === String(id))?.price_cents || 0), 0);
        lines.push(`<article class="pos-cart-line">
            <div class="pos-cart-line-info"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(variant?.label || 'Standard')}${addonNames.length ? ` · ${escapeHtml(addonNames.join(', '))}` : ''} · ${formatMerchPrice(unitPrice)} each</small></div>
            <div class="pos-quantity-control"><button type="button" data-cart-change="${escapeHtml(key)}" data-quantity-delta="-1">−</button><span>${safeQuantity}</span><button type="button" data-cart-change="${escapeHtml(key)}" data-quantity-delta="1"${safeQuantity >= maxStock ? ' disabled' : ''}>＋</button></div>
            <strong class="pos-line-total">${formatMerchPrice(unitPrice * safeQuantity)}</strong>
            <button type="button" class="pos-remove-line" data-cart-remove="${escapeHtml(key)}">Remove</button>
            <input class="pos-cart-line-note" data-cart-note="${escapeHtml(key)}" maxlength="120" value="${escapeHtml(meta.note || '')}" placeholder="Item note">
        </article>`);
    }
    container.innerHTML = lines.length ? lines.join('') : '<p class="pos-cart-empty">Add products to start an order.</p>';
    const subtotal = posCartSubtotal();
    const discount = posDiscountCents(subtotal);
    const total = subtotal - discount;
    document.getElementById('pos-cart-subtotal').textContent = formatMerchPrice(subtotal);
    document.getElementById('pos-cart-discount').textContent = `−${formatMerchPrice(discount)}`;
    document.getElementById('pos-cart-total').textContent = formatMerchPrice(total);
    const count = [...merchCart.values()].reduce((sum, quantity) => sum + quantity, 0);
    document.getElementById('mobile-pos-cart-count').textContent = `${count} ${count === 1 ? 'item' : 'items'}`;
    document.getElementById('mobile-pos-cart-total').textContent = formatMerchPrice(total);
    renderPosPaymentControls(total);
}

function renderPosPaymentControls(totalCents = posCartSubtotal() - posDiscountCents(posCartSubtotal())) {
    const method = document.getElementById('pos-payment-method').value;
    document.getElementById('pos-cash-controls').classList.toggle('hidden', method !== 'cash');
    document.getElementById('pos-reference-wrap').classList.toggle('hidden', method !== 'gcash');
    document.getElementById('pos-online-note').classList.toggle('hidden', method !== 'online');
    document.getElementById('pos-reference-number').required = method === 'gcash';
    const tendered = Math.round(Number(document.getElementById('pos-cash-tendered').value || 0) * 100);
    const change = Math.max(0, tendered - totalCents);
    document.getElementById('pos-change-due').textContent = formatMerchPrice(change);
    document.getElementById('pos-checkout').disabled = !merchCart.size || (method === 'cash' && tendered < totalCents);
}

function openPosVariantDialog(itemId) {
    const item = merchItems.find((row) => Number(row.id) === Number(itemId));
    if (!item) return;
    posSelectedProductId = item.id;
    document.getElementById('pos-variant-product-id').value = item.id;
    document.getElementById('pos-variant-title').textContent = item.name;
    document.getElementById('pos-variant-product').textContent = `${item.sku} · ${item.category}`;
    document.getElementById('pos-variant-options').innerHTML = item.variants.length
        ? item.variants.map((variant) => `<label class="pos-option-choice${variant.inventory <= 0 ? ' disabled' : ''}">
            <span><strong>${escapeHtml(variant.label)}</strong><small>${escapeHtml(variant.sku)} · ${Number(variant.inventory)} in stock</small></span>
            <span>${formatMerchPrice(posVariantPrice(item, variant))}</span>
            <input type="radio" name="variant" value="${escapeHtml(variant.variant_id)}"${variant.inventory <= 0 ? ' disabled' : ''}${item.variants.findIndex((row) => row.inventory > 0) === item.variants.indexOf(variant) ? ' checked' : ''}>
        </label>`).join('')
        : '<p class="muted">Standard item · no variants required.</p>';
    document.getElementById('pos-addon-options').innerHTML = item.addons.length
        ? `<p class="eyebrow">ADD-ONS</p>${item.addons.map((addon) =>
            `<label class="pos-option-choice"><span>${escapeHtml(addon.label)}</span><span>+${formatMerchPrice(addon.price_cents)}</span><input type="checkbox" name="addon" value="${escapeHtml(addon.addon_id)}"></label>`
        ).join('')}` : '';
    document.getElementById('pos-item-note').value = '';
    document.getElementById('pos-option-total').textContent = formatMerchPrice(item.base_price);
    document.getElementById('pos-variant-dialog').showModal();
}

function updatePosOptionTotal() {
    const item = merchItems.find((row) => Number(row.id) === Number(posSelectedProductId));
    if (!item) return;
    const variantId = document.querySelector('#pos-variant-form input[name="variant"]:checked')?.value;
    const variant = item.variants.find((row) => String(row.variant_id) === String(variantId));
    const addons = [...document.querySelectorAll('#pos-variant-form input[name="addon"]:checked')].map((input) =>
        item.addons.find((addon) => String(addon.addon_id) === input.value)?.price_cents || 0);
    document.getElementById('pos-option-total').textContent = formatMerchPrice(posVariantPrice(item, variant) + addons.reduce((sum, value) => sum + value, 0));
}

function addPosItemToCart(itemId, variantId, addonIds = [], note = '') {
    const item = merchItems.find((row) => Number(row.id) === Number(itemId));
    const variant = item?.variants.find((row) => String(row.variant_id) === String(variantId));
    if (!item || (variant && variant.inventory <= 0)) return;
    const key = posCartKey(item.id, variant?.variant_id);
    const maxStock = Number(variant?.inventory ?? item.inventory ?? 0);
    if ((merchCart.get(key) || 0) >= maxStock) {
        showToast('The cart already contains all available stock.', true);
        return;
    }
    merchCart.set(key, (merchCart.get(key) || 0) + 1);
    posCartMeta.set(key, { addons: addonIds, note });
    renderMerchCart();
}

function lookupPosMember() {
    const query = document.getElementById('pos-member-buyer').value.trim().toLowerCase();
    posMember = members.find((member) =>
        member.custom_id?.toLowerCase() === query ||
        member.nfc_uid?.toLowerCase() === query ||
        `${member.name} ${member.custom_id || ''}`.toLowerCase().includes(query)
    ) || null;
    document.getElementById('pos-member-status').textContent = posMember
        ? `${posMember.name} · ${posMember.points || 0} loyalty points`
        : query ? 'Member not found.' : 'Optional · purchases can earn loyalty points.';
}

function getPosCartPayload() {
    return [...merchCart].map(([key, quantity]) => {
        const { item, variant } = posCartItemDetails(key);
        const meta = posCartMeta.get(key) || {};
        return {
            product_id: item.id,
            variant_id: variant?.variant_id || null,
            variant: variant?.label || 'Standard',
            quantity,
            addons: meta.addons || [],
            note: meta.note || ''
        };
    });
}

function generatePosOrderCode() {
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return `ORD-${date}-${crypto.randomInt(1000, 10000)}`;
}

function applyLocalPosStock(items, direction) {
    for (const line of items) {
        const item = merchItems.find((row) => Number(row.id) === Number(line.product_id));
        if (!item) continue;
        const variant = item.variants.find((row) => String(row.variant_id) === String(line.variant_id));
        if (variant) variant.inventory = Math.max(0, variant.inventory + direction * Number(line.quantity));
        else item.inventory = Math.max(0, Number(item.inventory || 0) + direction * Number(line.quantity));
        if (item.bundle_components?.length && direction < 0) {
            item.bundle_components.forEach((component) => {
                const linked = merchItems.find((row) => Number(row.id) === Number(component.product_id));
                const linkedVariant = linked?.variants.find((row) => String(row.variant_id) === String(component.variant_id));
                if (linkedVariant) linkedVariant.inventory = Math.max(0, linkedVariant.inventory - Number(component.qty) * line.quantity);
                else if (linked) linked.inventory = Math.max(0, Number(linked.inventory || 0) - Number(component.qty) * line.quantity);
            });
        }
    }
}

async function startOnlineCheckout(order) {
    const result = await api('/api/paymongo/checkout', {
        method: 'POST',
        body: JSON.stringify({ order_code: order.order_code, amount_cents: order.total_cents })
    });
    if (!result.checkout_url) throw new Error('PayMongo did not return a checkout link.');
    window.open(result.checkout_url, '_blank', 'noopener,noreferrer');
}

async function processPosCheckout() {
    if (!merchCart.size) return showToast('Add merchandise before checkout.', true);
    const method = document.getElementById('pos-payment-method').value;
    const subtotal = posCartSubtotal();
    const discount = posDiscountCents(subtotal);
    const total = subtotal - discount;
    const tendered = Math.round(Number(document.getElementById('pos-cash-tendered').value || 0) * 100);
    if (method === 'cash' && tendered < total) return showToast('Cash tendered is less than the total due.', true);
    if (method === 'gcash' && !document.getElementById('pos-reference-number').value.trim()) {
        return showToast('Enter the manual GCash / Maya reference.', true);
    }
    const items = getPosCartPayload();
    const order = {
        id: `local-${crypto.randomUUID()}`,
        order_code: generatePosOrderCode(),
        buyer_type: posMember ? 'member' : 'walk-in',
        buyer_id: posMember?.custom_id || null,
        buyer_name: posMember?.name || 'Walk-in',
        items,
        subtotal_cents: subtotal,
        discount_cents: discount,
        discount_percent: document.getElementById('pos-discount-type').value === 'percent'
            ? Number(document.getElementById('pos-discount').value || 0) : 0,
        discount_reason: document.getElementById('pos-discount-reason').value,
        total_cents: total,
        payment_method: method,
        payment_channel: method,
        amount_paid_cents: method === 'cash' ? tendered : total,
        change_cents: method === 'cash' ? Math.max(0, tendered - total) : 0,
        reference_number: document.getElementById('pos-reference-number').value.trim() || null,
        cashier_id: authenticatedStaff?.custom_id || '',
        cashier_name: authenticatedStaff?.name || '',
        created_at: new Date().toISOString(),
        status: method === 'online' ? 'pending_online' : 'completed',
        points_awarded: posMember && document.getElementById('pos-award-points').checked ? Math.floor(total / 10000) : 0
    };
    const queueEntry = {
        id: order.id,
        kind: 'sale',
        createdAt: order.created_at,
        status: navigator.onLine ? 'pending' : 'pending',
        attempts: 0,
        payload: {
            buyer_type: order.buyer_type,
            buyer_id: order.buyer_id,
            buyer_name: order.buyer_name,
            items,
            discount_percent: order.discount_percent,
            discount_cents: discount,
            discount_reason: order.discount_reason,
            payment_method: method,
            reference_number: order.reference_number,
            amount_paid_cents: order.amount_paid_cents,
            award_points: Boolean(order.points_awarded),
            client_order_code: order.order_code
        },
        order
    };
    applyLocalPosStock(items, -1);
    posOrders.unshift(order);
    await window.offlineStore.putPosQueue(queueEntry);
    merchCart.clear();
    posCartMeta.clear();
    document.getElementById('pos-cash-tendered').value = '';
    document.getElementById('pos-reference-number').value = '';
    document.getElementById('pos-discount').value = '0';
    renderMerch();
    showPosReceipt(order);
    showToast(`${order.order_code} recorded${navigator.onLine ? ' · syncing' : ' offline'}.`);
    if (method === 'online') {
        try {
            await startOnlineCheckout(order);
        } catch (error) {
            showToast(`${error.message} The sale remains queued.`, true);
        }
    }
    if (navigator.onLine) await syncPosQueue();
}

async function syncPosQueue() {
    if (!navigator.onLine || syncInProgress) return;
    syncInProgress = true;
    try {
        const queue = await window.offlineStore.listPosQueue();
        for (const entry of queue) {
            try {
                const result = await api('/api/pos/orders', {
                    method: 'POST',
                    body: JSON.stringify(entry.payload)
                });
                const local = posOrders.find((order) => order.id === entry.id);
                if (local) Object.assign(local, result, { id: entry.id, status: 'completed' });
                await window.offlineStore.removePosQueue(entry.id);
            } catch (error) {
                entry.status = 'failed';
                entry.error = error.message;
                entry.attempts = Number(entry.attempts || 0) + 1;
                await window.offlineStore.putPosQueue(entry);
            }
        }
        renderPosOrders(posOrders);
        renderPosReports();
        updatePosSyncBadge();
    } finally {
        syncInProgress = false;
    }
}

async function updatePosSyncBadge() {
    const queue = await window.offlineStore.listPosQueue();
    const pending = queue.filter((entry) => entry.status !== 'failed').length;
    const failed = queue.filter((entry) => entry.status === 'failed').length;
    const badge = document.getElementById('pos-sync-badge');
    badge.textContent = !navigator.onLine ? `OFFLINE · ${pending} QUEUED` : failed ? `${failed} SYNC FAILED` : pending ? `${pending} SYNCING` : 'ONLINE';
    badge.classList.toggle('pos-status-voided', !navigator.onLine || failed > 0);
}

function renderInventoryManager() {
    const container = document.getElementById('inventory-list');
    const lowItems = merchItems.filter((item) => posProductStock(item) <= item.low_stock_threshold);
    const banner = document.getElementById('pos-inventory-banner');
    banner.classList.toggle('hidden', !lowItems.length);
    banner.textContent = lowItems.length ? `${lowItems.length} product${lowItems.length === 1 ? '' : 's'} require attention: ${lowItems.map((item) => item.name).join(', ')}` : '';
    container.innerHTML = merchItems.length ? `<table><thead><tr><th>PRODUCT / SKU</th><th>CATEGORY</th><th>VARIANTS / STOCK</th><th>PRICE / COST</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>${merchItems.map((item) => {
        const stock = posStockLabel(item);
        const variants = item.variants.length ? item.variants.map((variant) =>
            `<span class="pos-variant-stock ${variant.inventory <= 0 ? 'out' : variant.inventory <= item.low_stock_threshold ? 'low' : ''}">${escapeHtml(variant.label)} · ${variant.inventory}</span>`
        ).join('') : `<span class="pos-variant-stock">${item.inventory || 0}</span>`;
        return `<tr><td><strong>${escapeHtml(item.name)}</strong><small class="table-subtext">${escapeHtml(item.sku)}</small></td><td>${escapeHtml(item.category)}</td><td>${variants}</td><td>${formatMerchPrice(item.base_price)}<small class="table-subtext">Cost ${formatMerchPrice(item.cost_price)}</small></td><td><span class="pos-status ${stock.className}">${escapeHtml(stock.label)}</span></td><td><div class="pos-inventory-actions">${posCanManage() ? `<button class="button button-secondary" type="button" data-pos-edit="${item.id}">Edit</button>` : ''}${item.variants.map((variant) => `<button class="button button-quiet" type="button" data-pos-stock="${item.id}" data-pos-variant="${escapeHtml(variant.variant_id)}">Adjust ${escapeHtml(variant.label)}</button>`).join('')}</div></td></tr>`;
    }).join('')}</tbody></table>` : '<div class="empty-state">No products in the catalog yet.</div>';
}

function openPosProductEditor(item = null) {
    if (!posCanManage()) return showToast('You are not authorized to edit POS inventory.', true);
    document.getElementById('merch-item-id').value = item?.id || '';
    document.getElementById('merch-sku').value = item?.sku || '';
    document.getElementById('merch-name').value = item?.name || '';
    document.getElementById('merch-category').value = item?.category || 'Apparel';
    document.getElementById('merch-price').value = item ? (item.base_price / 100).toFixed(2) : '';
    document.getElementById('merch-cost-price').value = item ? (item.cost_price / 100).toFixed(2) : '0';
    document.getElementById('merch-low-stock').value = item?.low_stock_threshold ?? 5;
    document.getElementById('merch-has-variants').checked = item?.has_variants !== false;
    document.getElementById('merch-description').value = item?.description || '';
    document.getElementById('merch-active').checked = item ? item.is_active !== false : true;
    setMerchVariantRows(item?.variants || [{ variant_id: '', sku: '', label: 'Standard', price_override: null, inventory: 0 }]);
    setMerchAddonRows(item?.addons || []);
    setMerchBundleRows(item?.bundle_components || []);
    document.getElementById('pos-product-dialog').showModal();
}

function addMerchVariantRow(variant = {}) {
    const row = document.createElement('div');
    row.className = 'merch-variant-row pos-extended-row';
    row.innerHTML = `<input class="field merch-variant-id" type="hidden" value="${escapeHtml(variant.variant_id || '')}">
        <input class="field merch-variant-sku" maxlength="60" required placeholder="SKU" value="${escapeHtml(variant.sku || '')}">
        <input class="field merch-variant-name" maxlength="60" required placeholder="Label" value="${escapeHtml(variant.label || '')}">
        <input class="field merch-variant-price" type="number" min="0" step="0.01" placeholder="Price override" value="${variant.price_override == null ? '' : Number(variant.price_override) / 100}">
        <input class="field merch-variant-stock" type="number" min="0" step="1" required value="${Number(variant.inventory || 0)}">
        <button class="button button-quiet merch-remove-variant" type="button">Remove</button>`;
    row.querySelector('.merch-remove-variant').addEventListener('click', () => row.remove());
    document.getElementById('merch-variants-editor').appendChild(row);
}

function setMerchVariantRows(variants) {
    document.getElementById('merch-variants-editor').replaceChildren();
    (variants.length ? variants : [{ label: 'Standard', inventory: 0 }]).forEach(addMerchVariantRow);
}

function readMerchVariantRows() {
    return [...document.querySelectorAll('#merch-variants-editor .merch-variant-row')].map((row) => ({
        variant_id: row.querySelector('.merch-variant-id').value || undefined,
        sku: row.querySelector('.merch-variant-sku').value.trim(),
        label: row.querySelector('.merch-variant-name').value.trim(),
        price_override: row.querySelector('.merch-variant-price').value === '' ? null : Math.round(Number(row.querySelector('.merch-variant-price').value) * 100),
        inventory: Number(row.querySelector('.merch-variant-stock').value)
    }));
}

function addMerchAddonRow(addon = {}) {
    const row = document.createElement('div');
    row.className = 'merch-variant-row pos-extended-row';
    row.innerHTML = `<input class="field merch-addon-id" type="hidden" value="${escapeHtml(addon.addon_id || '')}">
        <input class="field merch-addon-label" maxlength="80" required placeholder="Add-on name" value="${escapeHtml(addon.label || '')}">
        <input class="field merch-addon-price" type="number" min="0" step="0.01" required placeholder="Price" value="${Number(addon.price_cents || 0) / 100}">
        <button class="button button-quiet merch-remove-variant" type="button">Remove</button>`;
    row.querySelector('.merch-remove-variant').addEventListener('click', () => row.remove());
    document.getElementById('merch-addons-editor').appendChild(row);
}

function setMerchAddonRows(addons) {
    document.getElementById('merch-addons-editor').replaceChildren();
    addons.forEach(addMerchAddonRow);
}

function readMerchAddonRows() {
    return [...document.querySelectorAll('#merch-addons-editor .merch-variant-row')].map((row) => ({
        addon_id: row.querySelector('.merch-addon-id').value || undefined,
        label: row.querySelector('.merch-addon-label').value.trim(),
        price_cents: Math.round(Number(row.querySelector('.merch-addon-price').value) * 100)
    }));
}

function addMerchBundleRow(component = {}) {
    const row = document.createElement('div');
    row.className = 'merch-variant-row pos-bundle-row';
    const options = merchItems.map((item) => `<option value="${item.id}"${Number(component.product_id) === Number(item.id) ? ' selected' : ''}>${escapeHtml(item.name)}</option>`).join('');
    row.innerHTML = `<select class="field merch-bundle-product">${options}</select>
        <select class="field merch-bundle-variant"><option value="">Standard</option></select>
        <input class="field merch-bundle-qty" type="number" min="1" step="1" value="${Number(component.qty || 1)}">
        <button class="button button-quiet merch-remove-variant" type="button">Remove</button>`;
    const productSelect = row.querySelector('.merch-bundle-product');
    const variantSelect = row.querySelector('.merch-bundle-variant');
    const updateVariants = () => {
        const item = merchItems.find((rowItem) => Number(rowItem.id) === Number(productSelect.value));
        variantSelect.innerHTML = item?.variants.length
            ? item.variants.map((variant) => `<option value="${escapeHtml(variant.variant_id)}"${String(component.variant_id) === String(variant.variant_id) ? ' selected' : ''}>${escapeHtml(variant.label)}</option>`).join('')
            : '<option value="">Standard</option>';
    };
    productSelect.addEventListener('change', updateVariants);
    updateVariants();
    row.querySelector('.merch-remove-variant').addEventListener('click', () => row.remove());
    document.getElementById('merch-bundle-editor').appendChild(row);
}

function setMerchBundleRows(components) {
    document.getElementById('merch-bundle-editor').replaceChildren();
    components.forEach(addMerchBundleRow);
}

function readMerchBundleRows() {
    return [...document.querySelectorAll('#merch-bundle-editor .pos-bundle-row')].map((row) => ({
        product_id: Number(row.querySelector('.merch-bundle-product').value),
        variant_id: row.querySelector('.merch-bundle-variant').value || null,
        qty: Number(row.querySelector('.merch-bundle-qty').value)
    }));
}

function openPosStockDialog(productId, variantId) {
    const item = merchItems.find((row) => Number(row.id) === Number(productId));
    const variant = item?.variants.find((row) => String(row.variant_id) === String(variantId));
    if (!item) return;
    document.getElementById('pos-stock-product-id').value = item.id;
    document.getElementById('pos-stock-variant-id').value = variant?.variant_id || '';
    document.getElementById('pos-stock-summary').textContent = `${item.name} · ${variant?.label || 'Standard'} · ${variant?.inventory ?? item.inventory ?? 0} in stock`;
    document.getElementById('pos-stock-quantity').value = '1';
    document.getElementById('pos-stock-dialog').showModal();
}

async function recordPosStockMovement() {
    const productId = Number(document.getElementById('pos-stock-product-id').value);
    const variantId = document.getElementById('pos-stock-variant-id').value || null;
    const action = document.getElementById('pos-stock-action').value;
    const quantity = Number(document.getElementById('pos-stock-quantity').value);
    const reason = document.getElementById('pos-stock-reason').value;
    const item = merchItems.find((row) => Number(row.id) === productId);
    const variant = item?.variants.find((row) => String(row.variant_id) === String(variantId));
    if (!item || !Number.isSafeInteger(quantity) || quantity < 1) return;
    const delta = action === 'restock' ? quantity : -quantity;
    if (variant) variant.inventory = Math.max(0, variant.inventory + delta);
    else item.inventory = Math.max(0, Number(item.inventory || 0) + delta);
    const movement = {
        id: crypto.randomUUID(),
        created_at: new Date().toISOString(),
        product_id: item.id,
        product_name: item.name,
        sku: variant?.sku || item.sku,
        variant: variant?.label || 'Standard',
        movement_type: action,
        quantity: delta,
        reason,
        actor_name: authenticatedStaff?.name || '',
        actor_id: authenticatedStaff?.custom_id || ''
    };
    posMovements.unshift(movement);
    try {
        await api('/api/pos/movements', { method: 'POST', body: JSON.stringify(movement) });
    } catch (error) {
        showToast(`${error.message} Movement is retained locally.`, true);
    }
    document.getElementById('pos-stock-dialog').close();
    renderMerch();
    renderInventoryManager();
    renderPosMovements();
}

async function loadPosMovements() {
    try {
        posMovements = await api('/api/pos/movements');
    } catch (error) {
        showToast(error.message, true);
    }
    renderPosMovements();
}

function renderPosMovements() {
    const search = document.getElementById('pos-movement-search').value.trim().toLowerCase();
    const type = document.getElementById('pos-movement-type').value;
    const rows = posMovements.filter((movement) =>
        (!type || movement.movement_type === type) &&
        (!search || `${movement.product_name} ${movement.sku} ${movement.reason} ${movement.actor_name}`.toLowerCase().includes(search))
    );
    document.getElementById('pos-movement-body').innerHTML = rows.length ? rows.map((movement) => {
        const quantity = Number(movement.quantity);
        return `<tr><td>${escapeHtml(String(movement.created_at).replace('T', ' ').slice(0, 16))}</td><td><strong>${escapeHtml(movement.product_name)}</strong><small class="table-subtext">${escapeHtml(movement.sku)} · ${escapeHtml(movement.variant || 'Standard')}</small></td><td>${escapeHtml(movement.movement_type)}</td><td class="${quantity < 0 ? 'pos-movement-out' : 'pos-movement-in'}">${quantity > 0 ? '+' : ''}${quantity}</td><td>${escapeHtml(movement.reason)}</td><td>${escapeHtml(movement.actor_name)}<small class="table-subtext">${escapeHtml(movement.actor_id)}</small></td></tr>`;
    }).join('') : '<tr><td class="empty-cell" colspan="6">No movements match this view.</td></tr>';
}

function posReportOrders() {
    const now = new Date();
    const start = new Date(now);
    if (posReportRange === 'today') start.setHours(0, 0, 0, 0);
    if (posReportRange === 'week') start.setDate(start.getDate() - 6);
    return posOrders.filter((order) => order.status !== 'voided' && (posReportRange === 'all' || new Date(order.created_at) >= start));
}

function renderPosReports() {
    const orders = posReportOrders();
    const gross = orders.reduce((sum, order) => sum + Number(order.total_cents || 0), 0);
    const discount = orders.reduce((sum, order) => sum + Number(order.discount_cents || 0), 0);
    const cost = orders.reduce((sum, order) => sum + order.items.reduce((lineSum, item) => {
        const product = merchItems.find((row) => Number(row.id) === Number(item.product_id));
        return lineSum + Number(product?.cost_price || 0) * Number(item.quantity || 0);
    }, 0), 0);
    const itemCount = orders.reduce((sum, order) => sum + order.items.reduce((count, item) => count + Number(item.quantity || 0), 0), 0);
    const cash = orders.filter((order) => order.payment_method === 'cash').reduce((sum, order) => sum + Number(order.amount_paid_cents || 0), 0);
    const digital = orders.filter((order) => order.payment_method !== 'cash').reduce((sum, order) => sum + Number(order.amount_paid_cents || 0), 0);
    document.getElementById('pos-report-gross').textContent = formatMerchPrice(gross);
    document.getElementById('pos-report-net').textContent = formatMerchPrice(gross - discount);
    document.getElementById('pos-report-profit').textContent = formatMerchPrice(gross - discount - cost);
    document.getElementById('pos-report-items').textContent = itemCount.toLocaleString();
    document.getElementById('pos-report-payments').textContent = `${formatMerchPrice(cash)} / ${formatMerchPrice(digital)}`;
    const sellers = new Map();
    orders.forEach((order) => order.items.forEach((item) => {
        const current = sellers.get(item.product_id) || { name: item.product_name || item.variant, quantity: 0, net: 0 };
        current.quantity += Number(item.quantity || 0);
        current.net += Number(item.subtotal_cents || item.unit_price_cents || 0) * Number(item.quantity || 0);
        sellers.set(item.product_id, current);
    }));
    document.getElementById('pos-best-sellers').innerHTML = [...sellers.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 10).map((item) =>
        `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td>${item.quantity}</td><td>${formatMerchPrice(item.net)}</td></tr>`
    ).join('') || '<tr><td class="empty-cell" colspan="3">No sales in this range.</td></tr>';
    renderPosOrders(posOrders);
}

function renderPosOrders(orders) {
    const search = document.getElementById('pos-order-search').value.trim().toLowerCase();
    const status = document.getElementById('pos-order-filter').value;
    const rows = orders.filter((order) =>
        (!status || order.status === status || order.fulfillment_status === status) &&
        (!search || `${order.order_code} ${order.buyer_name} ${order.cashier_name}`.toLowerCase().includes(search))
    );
    document.getElementById('pos-orders-body').innerHTML = rows.length ? rows.map((order) => {
        const state = order.status || (order.voided_at ? 'voided' : 'completed');
        const canVoid = posCanVoid() && state !== 'voided';
        return `<tr><td><strong>${escapeHtml(order.order_code)}</strong><small class="table-subtext">${escapeHtml(String(order.created_at).slice(0, 16).replace('T', ' '))}</small></td>
            <td>${escapeHtml(order.buyer_name)}<small class="table-subtext">${escapeHtml(order.buyer_id || 'Walk-in')}</small></td>
            <td>${formatMerchPrice(order.total_cents)}</td><td>${escapeHtml(order.payment_channel || order.payment_method)}${order.reference_number ? `<small class="table-subtext">${escapeHtml(order.reference_number)}</small>` : ''}</td>
            <td><span class="pos-status ${escapeHtml(state)}">${escapeHtml(state.replace('_', ' '))}</span></td>
            <td><button class="button button-secondary" type="button" data-pos-receipt="${escapeHtml(order.id)}">Receipt</button>${canVoid ? `<button class="button button-delete" type="button" data-pos-void="${escapeHtml(order.id)}">Void</button>` : ''}</td></tr>`;
    }).join('') : '<tr><td class="empty-cell" colspan="6">No orders match this view.</td></tr>';
}

function showPosReceipt(order) {
    const items = order.items.map((item) => {
        const product = merchItems.find((row) => Number(row.id) === Number(item.product_id));
        const variant = product?.variants.find((row) => String(row.variant_id) === String(item.variant_id));
        const addons = (item.addons || []).map((id) => product?.addons.find((addon) => String(addon.addon_id) === String(id))?.label).filter(Boolean);
        return `<tr><td>${escapeHtml(product?.name || item.product_name || 'Item')}<small>${escapeHtml(variant?.label || item.variant || 'Standard')}${addons.length ? ` · ${escapeHtml(addons.join(', '))}` : ''}</small></td><td>${Number(item.quantity)}</td><td>${formatMerchPrice(item.unit_price_cents || posVariantPrice(product || {}, variant))}</td><td>${formatMerchPrice(item.subtotal_cents || Number(item.unit_price_cents || 0) * Number(item.quantity))}</td></tr>`;
    }).join('');
    document.getElementById('pos-receipt-content').innerHTML = `<article class="pos-receipt">
        <header><p class="eyebrow">NU CEBU GAMING GUILD</p><h2>Purchase receipt</h2><strong class="pos-receipt-code">${escapeHtml(order.order_code)}</strong></header>
        <dl class="pos-receipt-details"><div><dt>Timestamp</dt><dd>${escapeHtml(String(order.created_at).replace('T', ' ').slice(0, 19))}</dd></div><div><dt>Cashier</dt><dd>${escapeHtml(order.cashier_name)}</dd></div><div><dt>Buyer</dt><dd>${escapeHtml(order.buyer_name)}</dd></div></dl>
        <div class="table-wrap"><table><thead><tr><th>ITEM</th><th>QTY</th><th>PRICE</th><th>AMOUNT</th></tr></thead><tbody>${items}</tbody></table></div>
        <dl class="pos-receipt-totals"><div><dt>Subtotal</dt><dd>${formatMerchPrice(order.subtotal_cents)}</dd></div><div><dt>Discount · ${escapeHtml(order.discount_reason || '')}</dt><dd>−${formatMerchPrice(order.discount_cents)}</dd></div><div class="pos-receipt-grand-total"><dt>Total</dt><dd>${formatMerchPrice(order.total_cents)}</dd></div><div><dt>${escapeHtml(order.payment_method)}</dt><dd>${formatMerchPrice(order.amount_paid_cents)}</dd></div>${order.change_cents ? `<div><dt>Change given</dt><dd>${formatMerchPrice(order.change_cents)}</dd></div>` : ''}${order.reference_number ? `<div><dt>Reference</dt><dd>${escapeHtml(order.reference_number)}</dd></div>` : ''}</dl>
        <p class="pos-receipt-thanks">Thank you for supporting NCGG.</p></article>`;
    document.getElementById('pos-receipt-dialog').showModal();
}

async function voidPosOrder(orderId, reason) {
    if (!posCanVoid()) return showToast('Only Executive, Treasurer, or Admin roles can void sales.', true);
    const order = posOrders.find((row) => String(row.id) === String(orderId));
    if (!order || order.status === 'voided') return;
    if (order.id.startsWith('local-')) {
        order.status = 'voided';
        order.void_reason = reason;
        order.voided_at = new Date().toISOString();
        applyLocalPosStock(order.items, 1);
        posMovements.unshift({
            id: crypto.randomUUID(), created_at: order.voided_at, product_name: 'Multiple products',
            sku: 'VOID', variant: 'Sale', movement_type: 'void', quantity: order.items.reduce((sum, item) => sum + Number(item.quantity), 0),
            reason, actor_name: authenticatedStaff?.name || '', actor_id: authenticatedStaff?.custom_id || ''
        });
    } else {
        await api(`/api/pos/orders/${orderId}/void`, { method: 'POST', body: JSON.stringify({ reason }) });
        order.status = 'voided';
        order.void_reason = reason;
        order.voided_at = new Date().toISOString();
    }
    renderMerch();
    renderInventoryManager();
    renderPosReports();
    renderPosMovements();
    showToast(`Order ${order.order_code} voided and stock restored.`);
}

function exportPosCsv() {
    const orders = posReportOrders();
    const rows = [['Order', 'Timestamp', 'Buyer', 'Payment', 'Status', 'Gross', 'Discount', 'Net', 'Items']];
    orders.forEach((order) => rows.push([
        order.order_code, order.created_at, order.buyer_name, order.payment_method, order.status || 'completed',
        (order.total_cents / 100).toFixed(2), (order.discount_cents / 100).toFixed(2),
        ((order.total_cents - order.discount_cents) / 100).toFixed(2),
        order.items.reduce((sum, item) => sum + Number(item.quantity), 0)
    ]));
    const csv = rows.map((row) => row.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `ncgg-pos-${posReportRange}-${getGuildDateString()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
}

async function loadMerch() {
    merchItems = normalizePosProducts(await api('/api/merch'));
    renderMerch();
    renderInventoryManager();
    renderPosMemberOptions();
}

function renderPosMemberOptions() {
    const input = document.getElementById('pos-member-buyer');
    if (input && posMember) input.value = posMember.custom_id || posMember.nfc_uid || '';
}

async function loadPosOrders() {
    try {
        const orders = await api('/api/pos/orders');
        posOrders = orders.map((order) => ({
            ...order,
            status: order.status || (order.voided_at ? 'voided' : 'completed'),
            items: (order.items || []).map((item) => ({
                ...item,
                product_id: item.product_id || item.item_id,
                product_name: item.product_name,
                variant_id: item.variant_id || null,
                variant: item.variant,
                subtotal_cents: item.subtotal_cents,
                unit_price_cents: item.unit_price_cents
            }))
        }));
    } catch (error) {
        if (!isNetworkError(error)) throw error;
    }
    renderPosOrders(posOrders);
}

document.querySelectorAll('[data-pos-tab]').forEach((button) => {
    button.addEventListener('click', () => {
        if (button.dataset.posTab === 'inventory' && !posCanManage()) {
            showToast('Inventory management is restricted to authorized POS roles.', true);
            return;
        }
        void setPosTab(button.dataset.posTab).catch((error) => showToast(error.message, true));
    });
});

document.getElementById('pos-category-chips').addEventListener('click', (event) => {
    const button = event.target.closest('[data-pos-category]');
    if (!button) return;
    posSelectedCategory = button.dataset.posCategory === 'All' ? '' : button.dataset.posCategory;
    if (posSelectedCategory === 'Bundles') posSelectedCategory = 'Event Bundles';
    document.getElementById('merch-category-filter').value = posSelectedCategory;
    renderMerch();
});

document.getElementById('merch-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-pos-option]');
    if (!button) return;
    const item = merchItems.find((row) => Number(row.id) === Number(button.dataset.posOption));
    if (!item) return;
    if (item.variants.length || item.addons.length) openPosVariantDialog(item.id);
    else addPosItemToCart(item.id, null);
});

document.getElementById('pos-variant-form').addEventListener('change', updatePosOptionTotal);
document.getElementById('pos-variant-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const itemId = Number(document.getElementById('pos-variant-product-id').value);
    const item = merchItems.find((row) => Number(row.id) === itemId);
    const variantId = document.querySelector('#pos-variant-form input[name="variant"]:checked')?.value || null;
    const variant = item?.variants.find((row) => String(row.variant_id) === String(variantId));
    if (item?.variants.length && !variant) {
        showToast('Choose an available variant.', true);
        return;
    }
    const addons = [...document.querySelectorAll('#pos-variant-form input[name="addon"]:checked')].map((input) => input.value);
    addPosItemToCart(itemId, variantId, addons, document.getElementById('pos-item-note').value.trim());
    document.getElementById('pos-variant-dialog').close();
});
document.getElementById('pos-variant-close').addEventListener('click', () => document.getElementById('pos-variant-dialog').close());

document.getElementById('pos-cart-items').addEventListener('click', (event) => {
    if (document.querySelector('[data-pos-panel="reports"]')) return;
    const remove = event.target.closest('[data-cart-remove]');
    const change = event.target.closest('[data-cart-change]');
    if (remove) {
        merchCart.delete(remove.dataset.cartRemove);
        posCartMeta.delete(remove.dataset.cartRemove);
        renderMerchCart();
        return;
    }
    if (!change) return;
    const key = change.dataset.cartChange;
    const next = (merchCart.get(key) || 0) + Number(change.dataset.quantityDelta);
    if (next <= 0) {
        merchCart.delete(key);
        posCartMeta.delete(key);
    } else {
        const { item, variant } = posCartItemDetails(key);
        merchCart.set(key, Math.min(next, Number(variant?.inventory ?? item?.inventory ?? 0)));
    }
    renderMerchCart();
});
document.getElementById('pos-cart-items').addEventListener('input', (event) => {
    const input = event.target.closest('[data-cart-note]');
    if (!input) return;
    const meta = posCartMeta.get(input.dataset.cartNote) || {};
    meta.note = input.value;
    posCartMeta.set(input.dataset.cartNote, meta);
});

document.getElementById('pos-member-lookup').addEventListener('click', lookupPosMember);
document.getElementById('pos-member-buyer').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
        event.preventDefault();
        lookupPosMember();
    }
});
document.getElementById('pos-discount').addEventListener('input', renderMerchCart);
document.getElementById('pos-discount-type').addEventListener('change', renderMerchCart);
document.getElementById('pos-payment-method').addEventListener('change', () => renderPosPaymentControls());
document.getElementById('pos-cash-tendered').addEventListener('input', () => renderPosPaymentControls());
document.querySelectorAll('[data-tender]').forEach((button) => button.addEventListener('click', () => {
    const total = posCartSubtotal() - posDiscountCents(posCartSubtotal());
    document.getElementById('pos-cash-tendered').value = button.dataset.tender === 'exact'
        ? (total / 100).toFixed(2)
        : button.dataset.tender;
    renderPosPaymentControls();
}));
document.getElementById('pos-clear-cart').addEventListener('click', () => {
    merchCart.clear();
    posCartMeta.clear();
    renderMerchCart();
});
document.getElementById('mobile-pos-cart-bar').addEventListener('click', () => document.querySelector('.pos-cart').scrollIntoView({ behavior: 'smooth' }));

document.getElementById('merch-add-product-button').addEventListener('click', () => openPosProductEditor());
document.getElementById('merch-add-variant').addEventListener('click', () => addMerchVariantRow({ label: 'New variant', inventory: 0 }));
document.getElementById('merch-add-addon').addEventListener('click', () => addMerchAddonRow({ label: 'New add-on', price_cents: 0 }));
document.getElementById('merch-add-bundle-component').addEventListener('click', () => addMerchBundleRow({ product_id: merchItems[0]?.id, qty: 1 }));
document.getElementById('pos-product-close').addEventListener('click', () => document.getElementById('pos-product-dialog').close());
document.getElementById('merch-cancel-edit').addEventListener('click', () => document.getElementById('pos-product-dialog').close());
document.getElementById('form-merch').addEventListener('submit', async (event) => {
    event.preventEvent?.();
    event.preventDefault();
    if (!posCanManage()) return showToast('You are not authorized to edit inventory.', true);
    const variants = readMerchVariantRows();
    const addons = readMerchAddonRows();
    const bundleComponents = readMerchBundleRows();
    if (!variants.every((variant) => variant.sku && variant.label && Number.isSafeInteger(variant.inventory) && variant.inventory >= 0)) {
        return showToast('Enter a SKU, label, and valid stock for every variant.', true);
    }
    const payload = {
        sku: document.getElementById('merch-sku').value.trim(),
        name: document.getElementById('merch-name').value.trim(),
        category: document.getElementById('merch-category').value,
        price_cents: Math.round(Number(document.getElementById('merch-price').value) * 100),
        cost_price_cents: Math.round(Number(document.getElementById('merch-cost-price').value) * 100),
        low_stock_threshold: Number(document.getElementById('merch-low-stock').value),
        has_variants: document.getElementById('merch-has-variants').checked,
        description: document.getElementById('merch-description').value.trim(),
        is_active: document.getElementById('merch-active').checked,
        variants,
        addons,
        bundle_components: bundleComponents
    };
    const file = document.getElementById('merch-image').files[0];
    if (file) {
        if (file.size > 5 * 1024 * 1024) return showToast('Images must be 5 MB or smaller.', true);
        payload.image_type = file.type;
        payload.image_filename = file.name;
        payload.image_data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('Could not read the selected image.'));
            reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
            reader.readAsDataURL(file);
        });
    }
    payload.remove_image = document.getElementById('merch-remove-image').checked;
    const itemId = document.getElementById('merch-item-id').value;
    try {
        await api(itemId ? `/api/merch/${itemId}` : '/api/merch', {
            method: itemId ? 'PATCH' : 'POST',
            body: JSON.stringify(payload)
        });
        document.getElementById('pos-product-dialog').close();
        await loadMerch();
        showToast(itemId ? 'Product updated.' : 'Product added.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('inventory-list').addEventListener('click', (event) => {
    const edit = event.target.closest('[data-pos-edit]');
    const stock = event.target.closest('[data-pos-stock]');
    if (edit) openPosProductEditor(merchItems.find((item) => Number(item.id) === Number(edit.dataset.posEdit)));
    if (stock) openPosStockDialog(stock.dataset.posStock, stock.dataset.posVariant);
});
document.getElementById('pos-stock-close').addEventListener('click', () => document.getElementById('pos-stock-dialog').close());
document.getElementById('pos-stock-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void recordPosStockMovement();
});

document.getElementById('pos-movement-search').addEventListener('input', renderPosMovements);
document.getElementById('pos-movement-type').addEventListener('change', renderPosMovements);
document.getElementById('pos-movement-refresh').addEventListener('click', () => void loadPosMovements());
document.getElementById('pos-order-search').addEventListener('input', () => renderPosOrders(posOrders));
document.getElementById('pos-order-filter').addEventListener('change', () => renderPosOrders(posOrders));
document.querySelectorAll('[data-report-range]').forEach((button) => button.addEventListener('click', () => {
    posReportRange = button.dataset.reportRange;
    document.querySelectorAll('[data-report-range]').forEach((item) => item.classList.toggle('active', item === button));
    renderPosReports();
}));
document.getElementById('pos-export-csv').addEventListener('click', exportPosCsv);

document.getElementById('pos-orders-body').addEventListener('click', (event) => {
    const receipt = event.target.closest('[data-pos-receipt]');
    const voidButton = event.target.closest('[data-pos-void]');
    if (receipt) {
        const order = posOrders.find((row) => String(row.id) === receipt.dataset.posReceipt);
        if (order) showPosReceipt(order);
    }
    if (voidButton) {
        const order = posOrders.find((row) => String(row.id) === voidButton.dataset.posVoid);
        if (!order) return;
        const reason = window.prompt(`Void ${order.order_code}. Enter a reason:`);
        if (reason?.trim()) void voidPosOrder(order.id, reason.trim());
    }
});

window.addEventListener('online', () => {
    updatePosSyncBadge();
    void syncPosQueue();
});
window.addEventListener('offline', updatePosSyncBadge);
void updatePosSyncBadge();

function renderMembers() {
    const term = document.getElementById('search-member').value.trim().toLowerCase();
    const roles = Array.from(document.getElementById('member-role-filter').selectedOptions, (option) => option.value);
    const tiers = Array.from(document.getElementById('member-tier-filter').selectedOptions, (option) => option.value);
    const sort = document.getElementById('member-sort').value;
    const matches = members.filter((member) =>
        (!roles.length || roles.includes(member.role)) &&
        (!tiers.length || tiers.includes(member.tier || 'Regular')) &&
        `${member.name} ${member.custom_id || ''} ${member.role} ${member.tier || ''}`.toLowerCase().includes(term)
    ).sort((left, right) => {
        if (sort === 'points') return Number(right.points || 0) - Number(left.points || 0) || left.name.localeCompare(right.name);
        if (sort === 'guild-id') return String(left.custom_id || '').localeCompare(String(right.custom_id || ''), undefined, { numeric: true }) || left.name.localeCompare(right.name);
        return left.name.localeCompare(right.name);
    });
    const regularMembers = matches.filter((member) => member.role === 'Member');
    const officers = matches.filter((member) => member.role !== 'Member');
    document.getElementById('member-filter-count').textContent = `Showing ${matches.length} of ${members.length} accounts`;
    const uidCell = (member) => currentView === 'admin'
        ? `<td>${member.has_nfc_card !== false && member.nfc_uid ? `<span class="uid-text" title="${escapeHtml(member.nfc_uid)}">${escapeHtml(member.nfc_uid)}</span>` : '<span class="role-pill">Not linked</span>'}</td>`
        : '';
    const canEditMembers = ['executive', 'admin'].includes(currentView);
    const editButton = (member) => canEditMembers && member.role !== 'Admin'
        ? `<td><button class="button button-secondary member-edit-button" type="button" data-edit-member="${escapeHtml(member.custom_id)}">Edit</button></td>`
        : '<td>—</td>';
    const memberColumnCount = currentView === 'admin' ? 6 : 5;
    document.getElementById('members-table-body').innerHTML = regularMembers.length ? regularMembers.map((member) => `
        <tr>
            <td><span class="guild-id">${escapeHtml(member.custom_id || '—')}</span></td>
            <td><strong>${escapeHtml(member.name)}</strong></td>
            <td><span class="role-pill">${escapeHtml(member.tier || 'Regular')}</span></td>
            ${uidCell(member)}
            <td class="align-right points-cell">${Number(member.points || 0).toLocaleString()}</td>
            ${editButton(member)}
        </tr>`).join('') : `<tr><td colspan="${memberColumnCount}" class="empty-cell">${members.some((member) => member.role === 'Member') ? 'No matching members.' : 'No members registered yet.'}</td></tr>`;
    document.getElementById('officers-table-body').innerHTML = officers.length ? officers.map((member) => `
        <tr>
            <td><span class="guild-id">${escapeHtml(member.custom_id || '—')}</span></td>
            <td><strong>${escapeHtml(member.name)}</strong></td>
            <td><span class="role-pill">${escapeHtml(member.role)}</span></td>
            ${uidCell(member)}
            <td class="align-right points-cell">${Number(member.points || 0).toLocaleString()}</td>
            ${editButton(member)}
        </tr>`).join('') : `<tr><td colspan="${memberColumnCount}" class="empty-cell">${members.some((member) => member.role !== 'Member') ? 'No matching officers.' : 'No officers registered yet.'}</td></tr>`;
}

function renderEvents() {
    renderActivityCalendar();
    const tbody = document.getElementById('events-table-body');
    const search = document.getElementById('event-search').value.trim().toLowerCase();
    const sort = document.getElementById('event-sort').value;
    document.querySelectorAll('[data-event-scope]').forEach((button) => {
        const selected = button.dataset.eventScope === eventScope;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    const filteredEvents = events.filter((event) =>
        (eventScope === 'all' ||
            (eventScope === 'active' && !event.closed_at && event.event_date >= getGuildDateString()) ||
            (eventScope === 'archived' && (Boolean(event.closed_at) || event.event_date < getGuildDateString()))) &&
        `${event.name} ${event.workspace_name || ''} ${event.event_date}`.toLowerCase().includes(search)
    ).sort((left, right) => {
        if (sort === 'name') return left.name.localeCompare(right.name);
        const byDate = String(left.event_date).localeCompare(String(right.event_date)) || Number(left.id) - Number(right.id);
        return sort === 'oldest' ? byDate : -byDate;
    });
    document.getElementById('event-filter-count').textContent = `Showing ${filteredEvents.length} of ${events.length} events`;
    if (!events.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No events created yet.</td></tr>';
        return;
    }
    if (!filteredEvents.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">No events match these filters.</td></tr>';
        return;
    }
    tbody.innerHTML = filteredEvents.map((event) => `
        <tr>
            <td><strong>${escapeHtml(event.name)}</strong></td>
            <td>${['executive', 'admin'].includes(currentView)
                ? `<select class="field event-committee-select" data-event-committee="${Number(event.id)}" aria-label="Committee for ${escapeHtml(event.name)}">
                    <option value="">Unassigned committee</option>${projectWorkspaces.map((workspace) =>
                        `<option value="${Number(workspace.id)}"${String(event.workspace_id) === String(workspace.id) ? ' selected' : ''}>${escapeHtml(workspace.name)}</option>`
                    ).join('')}
                </select>`
                : escapeHtml(event.workspace_name || 'Unassigned committee')}</td>
            <td>${escapeHtml(event.event_date)}</td>
            <td><span class="event-points">+${Number(event.points)} pts</span></td>
            <td><span class="event-status${event.closed_at ? ' closed' : ''}">${event.closed_at ? 'Closed' : 'Open'}</span></td>
            <td class="align-right event-actions">${['executive', 'admin'].includes(currentView) ? `${!event.closed_at ? `<button class="button button-close-event" type="button" data-close-event="${Number(event.id)}">Close</button>` : ''}<button class="button button-delete" type="button" data-delete-event="${Number(event.id)}">Delete</button>` : 'Read-only'}</td>
        </tr>`).join('');
}

function renderAttendanceReportOptions() {
    document.querySelectorAll('.attendance-report-event-select').forEach((select) => {
        const selected = select.value;
        select.innerHTML = '<option value="">Select an event</option>' + events.map((event) =>
            `<option value="${Number(event.id)}">${escapeHtml(event.name)} · ${escapeHtml(event.event_date)}</option>`
        ).join('');
        if (events.some((event) => String(event.id) === selected)) select.value = selected;
        else if (events.length) select.value = String(events[0].id);
    });
}

async function loadEventAttendanceReport(select) {
    if (!select) {
        await Promise.all(Array.from(
            document.querySelectorAll('.attendance-report-event-select'),
            (reportSelect) => loadEventAttendanceReport(reportSelect)
        ));
        return;
    }

    const reportPanel = select.closest('.event-attendance-report');
    const summary = reportPanel.querySelector('.event-report-summary');
    const tbody = reportPanel.querySelector('tbody');
    const eventId = select.value;
    if (!eventId) {
        attendanceReports.delete(reportPanel);
        summary.textContent = 'Select an event to view its attendance report.';
        reportPanel.querySelector('.report-attendee-count').textContent = '';
        tbody.innerHTML = '<tr><td colspan="3" class="empty-cell">Select an event to view attendees.</td></tr>';
        return;
    }

    summary.textContent = 'Loading attendance report...';
    reportPanel.querySelector('.report-attendee-count').textContent = '';
    tbody.innerHTML = '<tr><td colspan="3" class="empty-cell">Loading attendees...</td></tr>';
    try {
        const reportData = await api(`/api/events/${encodeURIComponent(eventId)}/attendance-report`);
        if (select.value !== eventId) return;
        const eventDate = formatGuildDate(String(reportData.event.event_date).slice(0, 10));
        const attendeeCount = Number(reportData.attendee_count);
        summary.textContent = `${reportData.event.name} · ${eventDate} · ${attendeeCount} ${attendeeCount === 1 ? 'attendee' : 'attendees'}`;
        attendanceReports.set(reportPanel, reportData.attendees);
        renderEventAttendanceReport(reportPanel);
    } catch (error) {
        if (select.value !== eventId) return;
        attendanceReports.delete(reportPanel);
        summary.textContent = 'Could not load this attendance report.';
        reportPanel.querySelector('.report-attendee-count').textContent = '';
        tbody.innerHTML = '<tr><td colspan="3" class="empty-cell">Attendance details are unavailable.</td></tr>';
        showToast(error.message, true);
    }
}

function renderEventAttendanceReport(reportPanel) {
    const attendees = attendanceReports.get(reportPanel) || [];
    const search = reportPanel.querySelector('.report-attendee-search').value.trim().toLowerCase();
    const sort = reportPanel.querySelector('.report-attendee-sort').value;
    const filtered = attendees.filter((attendee) =>
        `${attendee.member_name || 'Former member'} ${attendee.custom_id || ''}`.toLowerCase().includes(search)
    ).sort((left, right) => {
        if (sort === 'time-asc' || sort === 'time-desc') {
            const leftTime = parseServerTimestamp(left.timestamp)?.valueOf() || 0;
            const rightTime = parseServerTimestamp(right.timestamp)?.valueOf() || 0;
            return sort === 'time-asc' ? leftTime - rightTime : rightTime - leftTime;
        }
        return String(left.member_name || 'Former member').localeCompare(String(right.member_name || 'Former member'));
    });
    const count = reportPanel.querySelector('.report-attendee-count');
    const tbody = reportPanel.querySelector('tbody');
    count.textContent = `Showing ${filtered.length} of ${attendees.length} attendees`;
    if (!filtered.length) {
        tbody.innerHTML = `<tr><td colspan="3" class="empty-cell">${attendees.length ? 'No attendees match these filters.' : 'No members attended this event.'}</td></tr>`;
        return;
    }
    tbody.innerHTML = filtered.map((attendee) => {
        const timestamp = parseServerTimestamp(attendee.timestamp);
        const checkedIn = timestamp && !Number.isNaN(timestamp.valueOf()) ? timestamp.toLocaleString() : '—';
        return `<tr>
            <td><strong>${escapeHtml(attendee.member_name || 'Former member')}</strong></td>
            <td>${escapeHtml(attendee.custom_id || '—')}</td>
            <td>${escapeHtml(checkedIn)}</td>
        </tr>`;
    }).join('');
}

function renderActivityCalendar() {
    const calendar = document.getElementById('activity-calendar');
    const year = activityCalendarDate.getFullYear();
    const month = activityCalendarDate.getMonth();
    document.getElementById('activity-calendar-month').textContent =
        activityCalendarDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const todayString = getGuildDateString();
    const eventsByDate = new Map();
    events.forEach((guildEvent) => {
        const date = String(guildEvent.event_date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        if (!eventsByDate.has(date)) eventsByDate.set(date, []);
        eventsByDate.get(date).push(guildEvent);
    });
    for (const dayEvents of eventsByDate.values()) {
        dayEvents.sort((left, right) => String(left.name).localeCompare(String(right.name)));
    }

    if (activityCalendarView === 'agenda') {
        const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
        const sortedEvents = events.filter((guildEvent) => String(guildEvent.event_date || '').startsWith(monthPrefix))
            .slice().sort((left, right) => String(left.event_date).localeCompare(String(right.event_date)));
        calendar.innerHTML = sortedEvents.length
            ? `<div class="calendar-agenda-list">${sortedEvents.map((guildEvent) => {
                const date = String(guildEvent.event_date).slice(0, 10);
                return `<article class="calendar-agenda-event${guildEvent.closed_at ? ' closed' : ''}">
                    <time datetime="${escapeHtml(date)}"><span>${escapeHtml(new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' }))}</span><strong>${Number(date.slice(8, 10))}</strong></time>
                    <div class="calendar-agenda-event-copy"><strong>${escapeHtml(guildEvent.name)}</strong><span>${escapeHtml(formatGuildDate(date))} · +${Number(guildEvent.points)} points${guildEvent.closed_at ? ' · Closed' : ''}</span></div>
                </article>`;
            }).join('')}</div>`
            : '<div class="calendar-empty-note">No guild events to show yet.</div>';
        document.getElementById('calendar-agenda').classList.add('hidden');
        return;
    }

    document.getElementById('calendar-agenda').classList.remove('hidden');
    const startDate = new Date(year, month, 1 - firstWeekday);
    const slotCount = Math.ceil((firstWeekday + new Date(year, month + 1, 0).getDate()) / 7) * 7;
    const dayCells = Array.from({ length: slotCount }, (_, index) => {
        const dayDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + index);
        const dateKey = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, '0')}-${String(dayDate.getDate()).padStart(2, '0')}`;
        const isCurrentMonth = dayDate.getMonth() === month;
        const dayEvents = eventsByDate.get(dateKey) || [];
        const dateLabel = dayDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
        return `<button class="calendar-day${dateKey === todayString ? ' today' : ''}${dateKey === activityCalendarSelectedDate ? ' selected' : ''}${isCurrentMonth ? '' : ' outside-month'}${dayEvents.length ? ' has-events' : ''}" type="button" data-calendar-date="${dateKey}" aria-pressed="${dateKey === activityCalendarSelectedDate}" aria-label="${escapeHtml(dateLabel)}, ${dayEvents.length} ${dayEvents.length === 1 ? 'event' : 'events'}">
            <span class="calendar-day-number">${dayDate.getDate()}</span>
            <span class="calendar-day-events">${dayEvents.slice(0, 3).map((guildEvent) =>
                `<span class="activity-calendar-event${guildEvent.closed_at ? ' closed' : ''}" title="${escapeHtml(guildEvent.name)}">
                    <span class="calendar-event-name">${escapeHtml(guildEvent.name)}</span><span class="calendar-event-points">+${Number(guildEvent.points)} pts</span>
                </span>`
            ).join('')}${dayEvents.length > 3 ? `<span class="calendar-more-events">+${dayEvents.length - 3} more</span>` : ''}</span>
        </button>`;
    }).join('');
    calendar.innerHTML = `<div class="calendar-weekdays">${weekdays.map((weekday) => `<span>${weekday}</span>`).join('')}</div>
        <div class="calendar-days">${dayCells}</div>`;
    renderCalendarAgenda(eventsByDate.get(activityCalendarSelectedDate) || []);
}

function renderCalendarAgenda(dayEvents) {
    const agenda = document.getElementById('calendar-agenda');
    const selectedDate = new Date(`${activityCalendarSelectedDate}T12:00:00`);
    const dateLabel = selectedDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    agenda.innerHTML = `<div class="calendar-agenda-heading"><p class="eyebrow">DAY SCHEDULE</p><h3>${escapeHtml(dateLabel)}</h3><span>${dayEvents.length} ${dayEvents.length === 1 ? 'event' : 'events'}</span></div>
        ${dayEvents.length ? `<div class="calendar-agenda-list">${dayEvents.map((guildEvent) => `
            <article class="calendar-agenda-event${guildEvent.closed_at ? ' closed' : ''}">
                <span class="calendar-agenda-marker" aria-hidden="true"></span>
                <div class="calendar-agenda-event-copy"><strong>${escapeHtml(guildEvent.name)}</strong><span>+${Number(guildEvent.points)} points${guildEvent.closed_at ? ' · Closed' : ' · Open for check-in'}</span></div>
            </article>`).join('')}</div>` : '<p class="calendar-agenda-empty">Nothing scheduled for this day.</p>'}`;
}

function renderEventOptions() {
    const selected = activeEventSelect.value;
    const availableEvents = events.filter((event) => !event.closed_at).sort((a, b) => b.event_date.localeCompare(a.event_date));
    activeEventSelect.innerHTML = '<option value="">Select an event for check-in</option>' + availableEvents.map((event) =>
        `<option value="${Number(event.id)}">${escapeHtml(event.name)} · +${Number(event.points)} pts · ${escapeHtml(event.event_date)}</option>`
    ).join('');
    if (availableEvents.some((event) => String(event.id) === selected)) activeEventSelect.value = selected;
    nfcInput.disabled = !availableEvents.length || !activeEventSelect.value;
    if (!availableEvents.length) feedback.textContent = 'An officer needs to create an open event before scanning.';
    else if (!activeEventSelect.value) feedback.textContent = 'Select an event to begin scanning.';
}

function renderAttendance() {
    const container = document.getElementById('scan-log-container');
    const eventFilter = document.getElementById('attendance-event-filter');
    const previousEvent = eventFilter.value;
    const eventNames = [...new Set(attendance.map((log) => log.event_name).filter(Boolean))]
        .sort((left, right) => left.localeCompare(right));
    eventFilter.innerHTML = '<option value="">All events</option>' + eventNames
        .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
    if (eventNames.includes(previousEvent)) eventFilter.value = previousEvent;
    const selectedEvent = eventFilter.value;

    const search = document.getElementById('attendance-search').value.trim().toLowerCase();
    const from = document.getElementById('attendance-date-from').value;
    const to = document.getElementById('attendance-date-to').value;
    const status = document.getElementById('attendance-status-filter').value;
    const filtered = attendance.filter((log) => {
        if (selectedEvent && log.event_name !== selectedEvent) return false;
        if (`${log.member_name || 'Former member'} ${log.custom_id || ''}`.toLowerCase().indexOf(search) < 0) return false;
        const isFailed = log.offlineStatus?.startsWith('Sync failed:');
        if (status === 'failed' && !isFailed) return false;
        if (status === 'pending' && (!log.offlineStatus || isFailed)) return false;
        if (status === 'synced' && log.offlineStatus) return false;
        if (from || to) {
            const timestamp = parseServerTimestamp(log.timestamp);
            if (!timestamp || Number.isNaN(timestamp.valueOf())) return false;
            const date = getGuildDateString(timestamp);
            if ((from && date < from) || (to && date > to)) return false;
        }
        return true;
    });
    document.getElementById('scan-count').textContent = `${filtered.length}/${attendance.length}`;
    if (!filtered.length) {
        container.innerHTML = `<div class="empty-state">${attendance.length ? 'No check-ins match these filters.' : 'No check-ins yet.'}</div>`;
        return;
    }
    container.innerHTML = filtered.map((log) => {
        const time = parseServerTimestamp(log.timestamp);
        const timeText = time && !Number.isNaN(time.valueOf()) ? time.toLocaleString() : 'Just now';
        const queuedId = String(log.id).startsWith('offline-') ? String(log.id).slice('offline-'.length) : '';
        const offlineActions = log.offlineStatus?.startsWith('Sync failed:')
            ? `<button class="button offline-queue-action" type="button" data-retry-offline="${escapeHtml(queuedId)}">Retry</button><button class="button offline-queue-action" type="button" data-dismiss-offline="${escapeHtml(queuedId)}">Dismiss</button>`
            : '';
        return `<article class="scan-entry">
            <span class="scan-check">✓</span>
            <div class="scan-person"><strong>${escapeHtml(log.member_name || 'Former member')}</strong><small>${escapeHtml(log.custom_id || 'Guild member')}</small></div>
            <div class="scan-award"><strong>${log.offlineStatus ? `${Number(log.points_awarded || 0)} pts pending` : `+${Number(log.points_awarded || 0)} pts`}</strong><small>${escapeHtml(log.event_name)}</small><small>${escapeHtml(timeText)}</small>${log.offlineStatus ? `<small class="offline-checkin-status">${escapeHtml(log.offlineStatus)}</small>${offlineActions}` : ''}</div>
        </article>`;
    }).join('');
}

function renderPointsMemberOptions() {
    const select = document.getElementById('points-member');
    const selected = select.value;
    select.innerHTML = '<option value="">Select a member</option>' + members.map((member) =>
        `<option value="${escapeHtml(member.custom_id || '')}">${escapeHtml(member.name)} · ${escapeHtml(member.custom_id || 'No guild ID')} · ${Number(member.points || 0)} pts</option>`
    ).join('');
    if (members.some((member) => member.custom_id === selected)) select.value = selected;
}

function renderPointHistory() {
    const tbody = document.getElementById('points-history-body');
    const search = document.getElementById('points-history-search').value.trim().toLowerCase();
    const type = document.getElementById('points-history-type').value;
    const filteredAdjustments = pointAdjustments.filter((adjustment) => {
        const delta = Number(adjustment.delta);
        return (!type || (delta > 0 ? 'add' : 'deduct') === type) &&
            `${adjustment.member_name} ${adjustment.custom_id || ''} ${adjustment.reason} ${adjustment.actor_role}`.toLowerCase().includes(search);
    });
    document.getElementById('points-history-count').textContent =
        `Showing ${filteredAdjustments.length} of ${pointAdjustments.length} adjustments`;
    if (!pointAdjustments.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">No manual adjustments yet.</td></tr>';
        return;
    }
    if (!filteredAdjustments.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">No adjustments match these filters.</td></tr>';
        return;
    }
    tbody.innerHTML = filteredAdjustments.map((adjustment) => {
        const date = parseServerTimestamp(adjustment.created_at);
        const dateText = Number.isNaN(date.valueOf()) ? adjustment.created_at : date.toLocaleString();
        const delta = Number(adjustment.delta);
        return `<tr>
            <td><strong>${escapeHtml(adjustment.member_name)}</strong><small class="table-subtext">${escapeHtml(adjustment.custom_id || '')}</small></td>
            <td class="${delta > 0 ? 'adjustment-add' : 'adjustment-deduct'}">${delta > 0 ? '+' : ''}${delta} pts</td>
            <td class="reason-cell">${escapeHtml(adjustment.reason)}</td>
            <td><span class="table-subtext">${escapeHtml(dateText)}</span><small class="table-subtext">${escapeHtml(adjustment.actor_role)}</small></td>
        </tr>`;
    }).join('');
}

function openTab(tabId) {
    if (tabId === 'tab-projects') tabId = 'tab-tasks';
    const staffTab = ['tab-members', 'tab-events', 'tab-repository', 'tab-points', 'tab-tasks'].includes(tabId);
    if (staffTab && currentView === 'member') return;
    if (tabId === 'tab-points' && !['executive', 'admin'].includes(currentView)) return;
    if (tabId === 'tab-admin' && currentView !== 'admin') return;
    if (tabId === 'tab-profile' && !authenticatedStaff) return;
    document.body.dataset.activeTab = tabId;

    document.querySelectorAll('.tab-content').forEach((tab) => {
        const selected = tab.id === tabId;
        tab.classList.toggle('hidden', !selected);
        tab.setAttribute('aria-hidden', String(!selected));
    });
    document.querySelectorAll('.nav-item').forEach((item) => {
        const selected = item.dataset.target === tabId;
        item.classList.toggle('active', selected);
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
    });
    const titles = {
        'tab-dashboard': 'Guild overview',
        'tab-attendance': 'NFC check-in',
        'tab-profile': 'My guild profile',
        'tab-calendar': 'Guild activity calendar',
        'tab-merch': 'Guild merch store',
        'tab-members': 'Member database',
        'tab-events': 'Event management',
        'tab-repository': 'Repository & Forms',
        'tab-points': 'Points adjustment',
        'tab-announcements': 'Guild announcements',
        'tab-tasks': 'Operations & Tasks',
        'tab-admin': 'Admin workspace'
    };
    document.getElementById('page-title').textContent = titles[tabId] || 'NCGG dashboard';
    document.getElementById('mobile-page-title').textContent = titles[tabId] || 'NCGG dashboard';
    if (tabId === 'tab-profile' && authenticatedStaff) {
        void loadProfile().catch((error) => showToast(error.message, true));
    }
    if (tabId === 'tab-merch' && currentView !== 'admin') {
        void setPosTab('register').catch((error) => showToast(error.message, true));
    }
    if (tabId === 'tab-tasks' && currentView !== 'member') {
        void loadProjectWorkspaceOptions().then(loadEventTasks).catch((error) => showToast(error.message, true));
    }
    if (tabId === 'tab-events' && currentView !== 'member') {
        void loadProjectWorkspaceOptions().catch((error) => showToast(error.message, true));
    }
    if (tabId === 'tab-repository') void loadRepositoryData();
    if (tabId === 'tab-attendance' && activeEventSelect.value) window.setTimeout(() => nfcInput.focus(), 80);
}

function setView(role) {
    if (currentView === 'admin' && role !== 'admin') {
        members = members.map(({ nfc_uid, ...member }) => member);
    }
    currentView = role;
    const isOfficer = ['officer', 'executive', 'admin'].includes(role);
    const canTransactWithPos = authenticatedStaff?.can_pos_transact === true;
    document.querySelectorAll('.staff-only').forEach((element) => element.classList.toggle('hidden', !isOfficer));
    document.querySelectorAll('.pos-transactor-only').forEach((element) => element.classList.toggle('hidden', !canTransactWithPos));
    document.querySelectorAll('.executive-only').forEach((element) => element.classList.toggle('hidden', !['executive', 'admin'].includes(role)));
    document.querySelectorAll('.admin-only').forEach((element) => element.classList.toggle('hidden', role !== 'admin'));
    document.querySelectorAll('.pos-manager-only').forEach((element) => element.classList.toggle('hidden', !posCanManage()));
    document.querySelectorAll('.task-staff-only').forEach((element) => element.classList.toggle('hidden', !isOfficer));
    renderTaskEventOptions();
    document.querySelectorAll('.signed-in-only').forEach((element) => element.classList.toggle('hidden', !authenticatedStaff));
    document.getElementById('profile-quest-panel').classList.toggle('hidden', !authenticatedStaff);
    renderPosMemberOptions();
    document.querySelectorAll('#member-role option').forEach((option) => {
        option.disabled = isOfficer && !['executive', 'admin'].includes(role) && option.value !== 'Member';
    });
    renderMembers();
    document.getElementById('display-role').textContent = role.charAt(0).toUpperCase() + role.slice(1);
    document.getElementById('user-avatar').textContent = role.charAt(0).toUpperCase();
    document.getElementById('mobile-user-avatar').textContent = role.charAt(0).toUpperCase();
    document.getElementById('mobile-user-avatar').setAttribute('aria-label', `${role} account`);
    document.getElementById('mobile-role-badge').textContent = role.charAt(0).toUpperCase() + role.slice(1);
    document.getElementById('btn-logout').textContent = authenticatedStaff ? 'Sign out' : 'Guild sign in';
    loginOverlay.classList.add('hidden');
    openTab(authenticatedStaff ? 'tab-profile' : 'tab-dashboard');
    if (role === 'admin') {
        void loadPosAccessList().catch((error) => showToast(error.message, true));
    }
}

document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorLabel = document.getElementById('login-error');
    errorLabel.classList.add('hidden');
    const submit = document.getElementById('login-submit');
    if (!submit) {
        showToast('The sign-in button is unavailable. Reload the page and try again.', true);
        return;
    }
    submit.disabled = true;
    try {
        const result = await api('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({
                guild_id: document.getElementById('login-guild-id').value,
                password: document.getElementById('login-password').value
            })
        });
        clearPrivateProfileData();
        authenticatedStaff = result.staff;
        document.getElementById('login-password').value = '';
        setView(authenticatedStaff.role);
        await refreshData();
        showToast(`Signed in as ${authenticatedStaff.name}.`);
    } catch (error) {
        errorLabel.textContent = error.message;
        errorLabel.classList.remove('hidden');
    } finally {
        submit.disabled = false;
    }
});
document.getElementById('project-create-quest').addEventListener('click', async () => {
    try {
        await loadProjectWorkspaceOptions();
        openTab('tab-tasks');
        document.getElementById('task-workspace-filter').value = String(projectBoard.workspace_id);
        openTaskInspector(null);
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('btn-member-view').addEventListener('click', () => {
    clearPrivateProfileData();
    authenticatedStaff = null;
    setView('member');
});
document.getElementById('btn-logout').addEventListener('click', async () => {
    if (authenticatedStaff) {
        try {
            await api('/api/auth/logout', { method: 'POST' });
        } catch (error) {
            showToast(error.message, true);
        }
        clearPrivateProfileData();
        authenticatedStaff = null;
        setView('member');
        await refreshData();
        showToast('Signed out.');
        return;
    }
    clearPrivateProfileData();
    authenticatedStaff = null;
    document.getElementById('login-error').classList.add('hidden');
    loginOverlay.classList.remove('hidden');
    document.getElementById('login-guild-id').focus();
});

const navigation = document.querySelector('.navigation');
const mobileNavigation = window.matchMedia('(max-width: 768px)');
const sidebarToggle = document.getElementById('mobile-sidebar-toggle');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const sidebarCollapseToggle = document.getElementById('sidebar-collapse-toggle');
const globalSearchDialog = document.getElementById('global-search-dialog');
let globalSearchResults = [];
let globalSearchTasks = [];

function renderGlobalSearchResults() {
    const query = document.getElementById('global-search-input').value.trim().toLocaleLowerCase();
    const resultsContainer = document.getElementById('global-search-results');
    if (!query) {
        globalSearchResults = [];
        resultsContainer.innerHTML = '<p class="global-search-hint">Start typing to search the guild workspace.</p>';
        return;
    }
    const results = [
        ...(currentView === 'member' ? [] : globalSearchTasks).map((task) => ({
            kind: 'task',
            title: task.title,
            detail: `${task.committee} · ${task.event_name || 'General task'}`,
            tab: 'tab-tasks',
            search: `${task.title} ${task.committee} ${task.description || ''}`,
            record: task
        })),
        ...events.map((item) => ({
            kind: 'event',
            title: item.name,
            detail: `Event · ${item.event_date}`,
            tab: currentView === 'member' ? 'tab-calendar' : 'tab-events',
            search: `${item.name} ${item.event_date}`
        })),
        ...announcements.map((item) => ({
            kind: 'announcement',
            title: item.title,
            detail: `Announcement · ${item.author_name}`,
            tab: 'tab-announcements',
            search: `${item.title} ${item.body || ''} ${item.author_name}`
        })),
        ...members.map((item) => ({
            kind: 'member',
            title: item.name,
            detail: `${item.role} · ${item.custom_id || ''}`,
            tab: currentView === 'member' ? 'tab-dashboard' : 'tab-members',
            search: `${item.name} ${item.custom_id || ''} ${item.role}`
        }))
    ].filter((item) => item.search.toLocaleLowerCase().includes(query)).slice(0, 12);
    globalSearchResults = results;
    resultsContainer.innerHTML = results.length
        ? results.map((item, index) => `<button class="global-search-result" type="button" role="option" data-global-search-result="${index}">
            <span class="global-search-result-icon" aria-hidden="true">${{ task: '☑', event: '▦', announcement: '▤', member: '♙' }[item.kind]}</span>
            <span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail)}</small></span><span class="global-search-result-type">${escapeHtml(item.kind)}</span>
        </button>`).join('')
        : '<p class="global-search-hint">No matching tasks, events, announcements, or members.</p>';
}

document.getElementById('global-search-open').addEventListener('click', () => {
    if (!globalSearchDialog.open) globalSearchDialog.showModal();
    renderGlobalSearchResults();
    document.getElementById('global-search-input').focus();
    if (currentView !== 'member') {
        void api('/api/tasks?archived=false').then((tasks) => {
            globalSearchTasks = tasks;
            if (globalSearchDialog.open) renderGlobalSearchResults();
        }).catch((error) => showToast(error.message, true));
    }
});
document.getElementById('global-search-close').addEventListener('click', () => globalSearchDialog.close());
globalSearchDialog.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) globalSearchDialog.close();
});
document.getElementById('global-search-input').addEventListener('input', renderGlobalSearchResults);
document.getElementById('global-search-results').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-global-search-result]');
    if (!button) return;
    const result = globalSearchResults[Number(button.dataset.globalSearchResult)];
    if (!result) return;
    globalSearchDialog.close();
    openTab(result.tab);
    if (result.kind === 'task' && result.tab === 'tab-tasks') {
        const task = result.record;
        await loadProjectWorkspaceOptions();
        document.getElementById('task-search').value = result.title;
        if (task?.event_id) document.getElementById('task-event-select').value = String(task.event_id);
        if (task?.workspace_id) document.getElementById('task-workspace-filter').value = String(task.workspace_id);
        renderTaskEventOptions();
        await loadEventTasks();
        eventTaskList.querySelector(`[data-task-card="${Number(task?.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (result.kind === 'announcement') {
        document.getElementById('announcement-search').value = result.title;
        renderAnnouncements();
    } else if (result.kind === 'member') {
        const searchId = result.tab === 'tab-members' ? 'search-member' : 'dashboard-member-search';
        document.getElementById(searchId).value = result.title;
        if (result.tab === 'tab-members') renderMembers();
        else renderDashboard();
    }
});
document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault();
        if (!globalSearchDialog.open) globalSearchDialog.showModal();
        renderGlobalSearchResults();
        document.getElementById('global-search-input').focus();
        if (currentView !== 'member') {
            void api('/api/tasks?archived=false').then((tasks) => {
                globalSearchTasks = tasks;
                if (globalSearchDialog.open) renderGlobalSearchResults();
            }).catch((error) => showToast(error.message, true));
        }
    }
});
sidebarCollapseToggle.addEventListener('click', () => {
    const collapsed = !document.body.classList.contains('sidebar-collapsed');
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    sidebarCollapseToggle.setAttribute('aria-expanded', String(!collapsed));
    sidebarCollapseToggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    sidebarCollapseToggle.querySelector('span').textContent = collapsed ? '›' : '‹';
    sidebarCollapseToggle.querySelectorAll('span')[1].textContent = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
});
function setSidebarOpen(isOpen) {
    if (!mobileNavigation.matches) isOpen = false;
    document.body.classList.toggle('sidebar-open', isOpen);
    sidebarToggle.setAttribute('aria-expanded', String(isOpen));
    sidebarToggle.setAttribute('aria-label', isOpen ? 'Close workspace menu' : 'Open workspace menu');
    sidebarBackdrop.classList.toggle('hidden', !isOpen);
    document.body.style.overflow = isOpen ? 'hidden' : '';
}
const syncNavigationOrientation = () => {
    navigation.setAttribute('aria-orientation', 'vertical');
    if (!mobileNavigation.matches) setSidebarOpen(false);
};
syncNavigationOrientation();
mobileNavigation.addEventListener('change', syncNavigationOrientation);
sidebarToggle.addEventListener('click', () => setSidebarOpen(!document.body.classList.contains('sidebar-open')));
sidebarBackdrop.addEventListener('click', () => setSidebarOpen(false));
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.body.classList.contains('sidebar-open')) {
        setSidebarOpen(false);
        sidebarToggle.focus();
    }
});

navigation.addEventListener('click', (event) => {
    const button = event.target.closest('.nav-item');
    if (button) {
        openTab(button.dataset.target);
        setSidebarOpen(false);
    }
});
navigation.addEventListener('keydown', (event) => {
    const tabs = Array.from(navigation.querySelectorAll('.nav-item:not(.hidden)'));
    const currentIndex = tabs.indexOf(event.target.closest('.nav-item'));
    if (currentIndex < 0) return;
    let nextIndex;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else return;
    event.preventDefault();
    const nextTab = tabs[nextIndex];
    openTab(nextTab.dataset.target);
    nextTab.focus();
});
document.querySelectorAll('[data-open-tab]').forEach((button) => button.addEventListener('click', () => {
    const tabId = button.dataset.openTab;
    openTab(tabId);
    if (button.dataset.posView) void setPosTab(button.dataset.posView).catch((error) => showToast(error.message, true));
    document.getElementById(tabId).focus();
}));
document.querySelectorAll('[data-admin-tab]').forEach((button) => button.addEventListener('click', () => {
    document.querySelectorAll('[data-admin-tab]').forEach((tab) => {
        const selected = tab === button;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
    });
    document.querySelectorAll('[data-admin-panel]').forEach((panel) =>
        panel.classList.toggle('hidden', panel.dataset.adminPanel !== button.dataset.adminTab)
    );
}));
document.querySelectorAll('[data-pos-tab]').forEach((button) => button.addEventListener('click', () => {
    void setPosTab(button.dataset.posTab).catch((error) => showToast(error.message, true));
}));

function updateMemberEditTierVisibility() {
    const role = document.getElementById('member-edit-role').value;
    document.getElementById('member-edit-tier-field').classList.toggle('hidden', role !== 'Member');
}

function openMemberEditor(guildId) {
    const member = members.find((item) => item.custom_id === guildId);
    if (!['executive', 'admin'].includes(currentView) || !member || member.role === 'Admin') {
        showToast('This account cannot be edited here.', true);
        return;
    }
    document.getElementById('member-edit-guild-id').value = member.custom_id;
    document.getElementById('member-edit-guild-id-display').value = member.custom_id;
    document.getElementById('member-edit-name').value = member.name;
    document.getElementById('member-edit-role').value = member.role;
    document.getElementById('member-edit-tier').value =
        ['VIP', 'Member Plus', 'Regular'].includes(member.tier) ? member.tier : 'Regular';
    updateMemberEditTierVisibility();
    document.getElementById('member-edit-dialog').showModal();
    document.getElementById('member-edit-name').focus();
}

for (const tableId of ['members-table-body', 'officers-table-body']) {
    document.getElementById(tableId).addEventListener('click', (event) => {
        const button = event.target.closest('[data-edit-member]');
        if (button) openMemberEditor(button.dataset.editMember);
    });
}

document.getElementById('member-edit-role').addEventListener('change', updateMemberEditTierVisibility);
document.getElementById('member-edit-close').addEventListener('click', () => {
    document.getElementById('member-edit-dialog').close();
});
document.getElementById('member-edit-cancel').addEventListener('click', () => {
    document.getElementById('member-edit-dialog').close();
});
document.getElementById('member-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const guildId = document.getElementById('member-edit-guild-id').value;
    const payload = {
        custom_id: document.getElementById('member-edit-guild-id-display').value.trim().toUpperCase(),
        name: document.getElementById('member-edit-name').value.trim(),
        role: document.getElementById('member-edit-role').value,
        tier: document.getElementById('member-edit-tier').value
    };
    try {
        await api(`/api/members/${encodeURIComponent(guildId)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload)
        });
        document.getElementById('member-edit-dialog').close();
        await refreshData();
        showToast(`${payload.name} updated.`);
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('form-add-member').addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = {
        name: document.getElementById('member-name').value.trim(),
        custom_id: document.getElementById('member-custom-id').value.trim().toUpperCase(),
        role: document.getElementById('member-role').value,
        tier: document.getElementById('member-tier').value,
        nfc_uid: document.getElementById('member-nfc-id').value.trim()
    };
    try {
        await api('/api/members', { method: 'POST', body: JSON.stringify(payload) });
        event.target.reset();
        updateMemberTierVisibility();
        await refreshData();
        showToast(`${payload.name} added to the guild roster.`);
        document.getElementById('member-name').focus();
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('form-replace-nfc-card').addEventListener('submit', async (event) => {
    event.preventDefault();
    const guildId = document.getElementById('nfc-card-guild-id').value;
    const uidInput = document.getElementById('replacement-nfc-uid');
    try {
        await api(`/api/members/${encodeURIComponent(guildId)}/nfc-card`, {
            method: 'PATCH',
            body: JSON.stringify({ nfc_uid: uidInput.value })
        });
        event.target.reset();
        await refreshData();
        showToast('NFC card linked to the account.');
    } catch (error) {
        showToast(error.message, true);
    }
});

function updateMemberTierVisibility(role = document.getElementById('member-role').value) {
    document.getElementById('member-tier-field').classList.toggle('hidden', role !== 'Member');
}

document.getElementById('member-role').addEventListener('change', (event) => updateMemberTierVisibility(event.target.value));

document.getElementById('form-staff-password').addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = {
        guild_id: document.getElementById('staff-password-guild-id').value,
        password: document.getElementById('staff-password-value').value
    };
    try {
        await api('/api/staff/password', { method: 'POST', body: JSON.stringify(payload) });
        event.target.reset();
        showToast('Account password saved. Share it securely with the account holder.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('pos-access-list').addEventListener('submit', async (event) => {
    const form = event.target.closest('[data-pos-access]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
        const enabled = form.querySelector('input[name="enabled"]').checked;
        await api(`/api/admin/pos-access/${encodeURIComponent(form.dataset.posAccess)}`, {
            method: 'PATCH',
            body: JSON.stringify({ enabled })
        });
        await loadPosAccessList();
        showToast(`POS access ${enabled ? 'enabled' : 'disabled'} for this Officer.`);
    } catch (error) {
        showToast(error.message, true);
    } finally {
        button.disabled = false;
    }
});

document.getElementById('form-create-event').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!['executive', 'admin'].includes(currentView)) {
        showToast('Only executives and the administrator can create events.', true);
        return;
    }
    const payload = {
        workspace_id: Number(document.getElementById('event-workspace').value),
        name: document.getElementById('event-name').value.trim(),
        event_date: document.getElementById('event-date').value,
        points: Number(document.getElementById('event-points').value)
    };
    try {
        await api('/api/events', { method: 'POST', body: JSON.stringify(payload) });
        event.target.reset();
        const general = projectWorkspaces.find((workspace) => workspace.name.toLowerCase() === 'general');
        document.getElementById('event-workspace').value = general ? String(general.id) : '';
        document.getElementById('event-date').value = getGuildDateString();
        document.getElementById('event-points').value = '10';
        await refreshData();
        showToast('Event published. It is now available for check-in.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.querySelectorAll('.attendance-report-event-select').forEach((select) => {
    select.addEventListener('change', () => loadEventAttendanceReport(select));
});

document.getElementById('form-merch').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!document.getElementById('merch-admin-panel')) return;
    const itemId = document.getElementById('merch-item-id').value;
    const variants = readMerchVariantRows();
    if (!variants.length || variants.some((variant) =>
        !variant.variant || variant.variant.length > 60 ||
        !Number.isSafeInteger(variant.inventory) || variant.inventory < 0)) {
        showToast('Enter a valid name and stock quantity for every variant.', true);
        return;
    }
    const payload = {
        name: document.getElementById('merch-name').value.trim(),
        description: document.getElementById('merch-description').value.trim(),
        category: document.getElementById('merch-category').value.trim(),
        price_cents: Math.round(Number(document.getElementById('merch-price').value) * 100),
        cost_price_cents: Math.round(Number(document.getElementById('merch-cost-price').value) * 100),
        low_stock_threshold: Number(document.getElementById('merch-low-stock').value),
        is_active: document.getElementById('merch-active').checked,
        variants
    };
    try {
        const imageFile = document.getElementById('merch-image').files[0];
        if (imageFile) {
            if (imageFile.size > 5 * 1024 * 1024) {
                showToast('Product images must be no larger than 5 MB.', true);
                return;
            }
            payload.image_type = imageFile.type;
            payload.image_filename = imageFile.name;
            payload.image_data = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(new Error('Could not read the selected product image.'));
                reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
                reader.readAsDataURL(imageFile);
            });
        }
        payload.remove_image = document.getElementById('merch-remove-image').checked;
        await api(itemId ? `/api/merch/${itemId}` : '/api/merch', {
            method: itemId ? 'PATCH' : 'POST',
            body: JSON.stringify(payload)
        });
        event.target.reset();
        document.getElementById('merch-item-id').value = '';
        setMerchVariantRows([{ variant: 'Standard', inventory: 0 }]);
        document.getElementById('merch-cancel-edit').classList.add('hidden');
        document.getElementById('merch-remove-image-wrap').classList.add('hidden');
        document.getElementById('merch-image-preview').classList.add('hidden');
        document.getElementById('merch-admin-panel').open = false;
        if (!itemId) {
            document.getElementById('merch-search').value = '';
            document.getElementById('merch-stock-filter').value = 'all';
            document.getElementById('merch-category-filter').value = '';
        }
        await loadMerch();
        showToast(itemId ? 'Merchandise item updated.' : 'Merchandise item added.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('merch-cancel-edit').addEventListener('click', () => {
    if (!document.getElementById('merch-admin-panel')) return;
    document.getElementById('form-merch').reset();
    document.getElementById('merch-item-id').value = '';
    setMerchVariantRows([{ variant: 'Standard', inventory: 0 }]);
    document.getElementById('merch-cancel-edit').classList.add('hidden');
    document.getElementById('merch-remove-image-wrap').classList.add('hidden');
    document.getElementById('merch-image-preview').classList.add('hidden');
    document.getElementById('merch-admin-panel').open = false;
});

document.getElementById('merch-add-variant').addEventListener('click', () => {
    if (!document.getElementById('merch-admin-panel')) {
        addMerchVariantRow({ label: 'New variant', inventory: 0 });
        return;
    }
    const existingNames = new Set(readMerchVariantRows().map((variant) => variant.variant.toLocaleLowerCase()));
    let name = 'New variant';
    let suffix = 2;
    while (existingNames.has(name.toLocaleLowerCase())) name = `New variant ${suffix++}`;
    addMerchVariantRow(name, 0);
    const rows = document.querySelectorAll('#merch-variants-editor .merch-variant-name');
    const nameInput = rows[rows.length - 1];
    nameInput.focus();
    nameInput.select();
});

document.getElementById('merch-add-product-button').addEventListener('click', () => {
    if (!document.getElementById('merch-admin-panel')) {
        openPosProductEditor();
        return;
    }
    void setPosTab('inventory').catch((error) => showToast(error.message, true));
    document.getElementById('form-merch').reset();
    document.getElementById('merch-item-id').value = '';
    setMerchVariantRows([{ variant: 'Standard', inventory: 0 }]);
    document.getElementById('merch-cancel-edit').classList.add('hidden');
    document.getElementById('merch-remove-image-wrap').classList.add('hidden');
    document.getElementById('merch-image-preview').classList.add('hidden');
    const panel = document.getElementById('merch-admin-panel');
    panel.open = true;
    panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('merch-name').focus({ preventScroll: true });
});
document.querySelectorAll('[data-open-product-form]').forEach((button) => {
    button.addEventListener('click', () => {
        openTab('tab-merch');
        void setPosTab('inventory').catch((error) => showToast(error.message, true));
        document.getElementById('merch-add-product-button').click();
    });
});

document.getElementById('merch-image').addEventListener('change', (event) => {
    const file = event.target.files[0];
    const preview = document.getElementById('merch-image-preview');
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
        event.target.value = '';
        preview.classList.add('hidden');
        showToast('Choose a JPEG, PNG, or WebP image no larger than 5 MB.', true);
        return;
    }
    preview.src = URL.createObjectURL(file);
    preview.classList.remove('hidden');
});

document.getElementById('merch-search').addEventListener('input', () => renderMerch());
document.getElementById('merch-stock-filter').addEventListener('change', () => renderMerch());
document.getElementById('merch-category-filter').addEventListener('change', () => renderMerch());
document.getElementById('pos-discount').addEventListener('input', () => renderMerchCart());
document.getElementById('pos-checkout').addEventListener('click', () => void processPosCheckout());
document.getElementById('pos-receipt-print').addEventListener('click', () => window.print());
document.getElementById('pos-receipt-close').addEventListener('click', () => {
    document.getElementById('pos-receipt-dialog').close();
});

document.getElementById('pos-order-filter').addEventListener('change', () => {
    void loadPosOrders().catch((error) => showToast(error.message, true));
});
document.getElementById('pos-orders-body').addEventListener('change', (event) => {
    const select = event.target.closest('.pos-payment-form [name="method"]');
    if (select) renderPosOrderPaymentReference(select.form);
});
document.getElementById('pos-orders-body').addEventListener('submit', async (event) => {
    const form = event.target.closest('[data-pos-payment]');
    if (!form) return;
    event.preventDefault();
    const formData = new FormData(form);
    try {
        await api(`/api/pos/orders/${Number(form.dataset.posPayment)}/payments`, {
            method: 'POST',
            body: JSON.stringify({
                amount_cents: Math.round(Number(formData.get('amount')) * 100),
                payment_method: formData.get('method'),
                reference_number: formData.get('reference_number')
            })
        });
        await loadPosOrders();
        await loadPosAnalytics();
        showToast('Order payment recorded.');
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('pos-void-refund-method').addEventListener('change', renderPosVoidRefundReference);
document.getElementById('pos-void-close').addEventListener('click', () => {
    document.getElementById('pos-void-dialog').close();
});
document.getElementById('pos-void-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const orderId = Number(document.getElementById('pos-void-order-id').value);
    const order = posOrders.find((item) => Number(item.id) === orderId);
    if (!order) {
        showToast('Could not find this purchase. Refresh the order history and try again.', true);
        return;
    }
    const refundAmount = Number(order.amount_paid_cents);
    const reason = document.getElementById('pos-void-reason').value.trim();
    if (!reason || reason.length > 500) {
        showToast('Enter a void reason of up to 500 characters.', true);
        return;
    }
    if (!window.confirm(`Void receipt ${order.order_code}${refundAmount ? ` and refund ${formatMerchPrice(refundAmount)}` : ''}? Stock will be returned to inventory.`)) return;
    const button = document.querySelector('#pos-void-form [type="submit"]');
    button.disabled = true;
    try {
        const result = await api(`/api/pos/orders/${orderId}/void`, {
            method: 'POST',
            body: JSON.stringify({
                reason,
                refund_method: refundAmount ? document.getElementById('pos-void-refund-method').value : undefined,
                refund_reference_number: document.getElementById('pos-void-refund-reference').value.trim() || undefined
            })
        });
        document.getElementById('pos-void-dialog').close();
        await Promise.all([loadPosOrders(), loadMerch(), loadPosAnalytics()]);
        showToast(`Receipt ${order.order_code} voided · refunded ${formatMerchPrice(result.refund_amount_cents)}.`);
    } catch (error) {
        showToast(error.message, true);
    } finally {
        button.disabled = false;
    }
});
document.getElementById('form-adjust-points').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!['executive', 'admin'].includes(currentView)) {
        showToast('Only executives and the administrator can adjust points.', true);
        return;
    }

    const memberGuildId = document.getElementById('points-member').value;
    const amount = Number(document.getElementById('points-amount').value);
    const direction = document.getElementById('points-direction').value;
    const reason = document.getElementById('points-reason').value.trim();
    const member = members.find((item) => item.custom_id === memberGuildId);
    if (!member) {
        showToast('Select a registered member first.', true);
        return;
    }
    if (direction === 'deduct' && !window.confirm(`Deduct ${amount} points from ${member.name}?`)) return;

    try {
        const result = await api('/api/points/adjust', {
            method: 'POST',
            body: JSON.stringify({ guild_id: memberGuildId, amount, direction, reason })
        });
        event.target.reset();
        await refreshData();
        const verb = result.delta > 0 ? 'added to' : 'deducted from';
        showToast(`${Math.abs(result.delta)} points ${verb} ${result.member}. New balance: ${result.newPoints}.`);
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('events-table-body').addEventListener('click', async (event) => {
    const closeButton = event.target.closest('[data-close-event]');
    if (closeButton) {
        if (!['executive', 'admin'].includes(currentView)) {
            showToast('Only executives and the administrator can close events.', true);
            return;
        }
        if (!window.confirm('Close this event? It will no longer accept check-ins.')) return;
        try {
            await api(`/api/events/${closeButton.dataset.closeEvent}/close`, {
                method: 'POST'
            });
            await refreshData();
            showToast('Event closed. Check-ins are no longer available.');
        } catch (error) {
            showToast(error.message, true);
        }
        return;
    }
    const button = event.target.closest('[data-delete-event]');
    if (!button) return;
    if (!['executive', 'admin'].includes(currentView)) {
        showToast('Only executives and the administrator can delete events.', true);
        return;
    }
    try {
        await api(`/api/events/${button.dataset.deleteEvent}`, { method: 'DELETE' });
        await refreshData();
        showToast('Event deleted.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('form-announcement').addEventListener('submit', async (event) => {
    event.preventDefault();
    const mediaFile = document.getElementById('announcement-media').files[0];
    if (mediaFile && mediaFile.size > 5 * 1024 * 1024) {
        showToast('Announcement media must be no larger than 5 MB.', true);
        return;
    }
    const payload = {
        title: document.getElementById('announcement-title').value.trim(),
        body: document.getElementById('announcement-body').value.trim()
    };
    try {
        if (mediaFile) {
            payload.media_type = mediaFile.type;
            payload.media_filename = mediaFile.name;
            payload.media_data = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(new Error('Could not read the selected announcement media.'));
                reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
                reader.readAsDataURL(mediaFile);
            });
        }
        await api('/api/announcements', { method: 'POST', body: JSON.stringify(payload) });
        event.target.reset();
        document.getElementById('announcement-composer-dialog').close();
        announcements = await loadAnnouncements();
        renderAnnouncements();
        showToast('Announcement published.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('announcement-open-composer').addEventListener('click', () => {
    const dialog = document.getElementById('announcement-composer-dialog');
    dialog.showModal();
    document.getElementById('announcement-title').focus();
});
['announcement-close-composer', 'announcement-cancel-composer'].forEach((id) => {
    document.getElementById(id).addEventListener('click', () => {
        document.getElementById('announcement-composer-dialog').close();
    });
});
document.getElementById('announcement-composer-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
});

document.getElementById('announcements-list').addEventListener('click', async (event) => {
    const announcementToggle = event.target.closest('[data-toggle-announcement]');
    if (announcementToggle) {
        const announcementId = Number(announcementToggle.dataset.toggleAnnouncement);
        if (expandedAnnouncementIds.has(announcementId)) expandedAnnouncementIds.delete(announcementId);
        else expandedAnnouncementIds.add(announcementId);
        renderAnnouncements();
        return;
    }
    const pickerButton = event.target.closest('[data-reaction-picker]');
    if (pickerButton) {
        const announcementId = Number(pickerButton.dataset.reactionPicker);
        if (openAnnouncementReactionPickers.has(announcementId)) openAnnouncementReactionPickers.delete(announcementId);
        else openAnnouncementReactionPickers.add(announcementId);
        renderAnnouncements();
        return;
    }
    const button = event.target.closest('[data-announcement-reaction]');
    const customButton = event.target.closest('[data-custom-reaction]');
    if (!button && !customButton) return;
    const announcementId = Number(button?.dataset.announcementReaction || customButton?.dataset.customReaction);
    const customInput = customButton
        ? document.querySelector(`[data-custom-reaction-input="${announcementId}"]`)
        : null;
    const reaction = button?.dataset.reaction || customInput?.value.trim() || '';
    if (!isEmojiReaction(reaction)) {
        showToast('Enter one emoji to react.', true);
        return;
    }
    if (pendingAnnouncementReactions.has(announcementId)) return;
    const announcement = announcements.find((item) => Number(item.id) === announcementId);
    if (!announcement) return;

    const previousReaction = announcement.user_reaction || '';
    const nextReaction = previousReaction === reaction ? '' : reaction;
    const previousCounts = { ...(announcement.reaction_counts || {}) };
    const nextCounts = { ...previousCounts };
    if (previousReaction) nextCounts[previousReaction] = Math.max(0, Number(nextCounts[previousReaction] || 0) - 1);
    if (nextReaction) nextCounts[nextReaction] = Number(nextCounts[nextReaction] || 0) + 1;
    announcement.reaction_counts = nextCounts;
    announcement.user_reaction = nextReaction;
    pendingAnnouncementReactions.add(announcementId);
    if (customButton) openAnnouncementReactionPickers.delete(announcementId);
    renderAnnouncements();

    try {
        const result = await api(`/api/announcements/${announcementId}/reactions`, {
            method: 'POST',
            body: JSON.stringify({
                reactor_id: getAnnouncementReactorId(),
                reaction
            })
        });
        const currentAnnouncement = announcements.find((item) => Number(item.id) === announcementId);
        if (currentAnnouncement && result.reaction !== currentAnnouncement.user_reaction) {
            const counts = { ...(currentAnnouncement.reaction_counts || {}) };
            const currentReaction = currentAnnouncement.user_reaction || '';
            if (currentReaction) counts[currentReaction] = Math.max(0, Number(counts[currentReaction] || 0) - 1);
            if (result.reaction) counts[result.reaction] = Number(counts[result.reaction] || 0) + 1;
            currentAnnouncement.reaction_counts = counts;
            currentAnnouncement.user_reaction = result.reaction;
        }
    } catch (error) {
        const currentAnnouncement = announcements.find((item) => Number(item.id) === announcementId);
        if (currentAnnouncement) {
            currentAnnouncement.reaction_counts = previousCounts;
            currentAnnouncement.user_reaction = previousReaction;
        }
        showToast(error.message, true);
    } finally {
        pendingAnnouncementReactions.delete(announcementId);
        renderAnnouncements();
    }
});

document.getElementById('announcement-search').addEventListener('input', () => renderAnnouncements());
document.getElementById('announcement-role-filter').addEventListener('change', () => renderAnnouncements());
document.getElementById('announcement-date-from').addEventListener('change', () => renderAnnouncements());
document.getElementById('announcement-date-to').addEventListener('change', () => renderAnnouncements());
document.getElementById('announcement-sort').addEventListener('change', () => renderAnnouncements());
document.getElementById('announcement-clear-filters').addEventListener('click', () => {
    document.getElementById('announcement-search').value = '';
    document.getElementById('announcement-role-filter').value = '';
    document.getElementById('announcement-date-from').value = '';
    document.getElementById('announcement-date-to').value = '';
    document.getElementById('announcement-sort').value = 'newest';
    renderAnnouncements();
});

document.getElementById('task-event-select').addEventListener('change', () => {
    renderTaskEventOptions();
    void loadEventTasks();
});
document.getElementById('task-workspace-filter').addEventListener('change', () => {
    renderTaskEventOptions();
    void loadEventTasks();
});
document.getElementById('task-toggle-archived').addEventListener('click', () => {
    archivedTasksView = !archivedTasksView;
    void loadEventTasks();
});

document.getElementById('profile-task-list').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-task-submission]');
    if (!button) return;
    button.disabled = true;
    try {
        const submitted = button.dataset.submitted !== 'true';
        const result = await api(`/api/profile/tasks/${button.dataset.taskSubmission}/submission`, {
            method: 'POST',
            body: JSON.stringify({ submitted })
        });
        await loadProfile();
        showToast(submitted
            ? 'Quest submitted. Points await executive or admin verification.'
            : 'Submission undone.');
    } catch (error) {
        button.disabled = false;
        showToast(error.message, true);
    }
});

document.querySelectorAll('[data-task-view]').forEach((button) => {
    button.addEventListener('click', () => setTaskView(button.dataset.taskView));
});
document.getElementById('task-open-timeline').addEventListener('click', () => setTaskView('calendar'));
document.getElementById('task-open-projects').addEventListener('click', () => setTaskView('projects'));
document.getElementById('task-open-create').addEventListener('click', () => {
    openTaskInspector(null);
});
document.getElementById('task-filter-toggle').addEventListener('click', () => {
    const drawer = document.getElementById('task-filter-drawer');
    drawer.open = !drawer.open;
    document.getElementById('task-filter-toggle').setAttribute('aria-expanded', String(drawer.open));
    if (drawer.open) document.getElementById('task-workspace-filter').focus();
});
document.getElementById('task-filter-reset').addEventListener('click', () => {
    document.getElementById('task-search').value = '';
    document.getElementById('task-filter-status').value = '';
    document.getElementById('task-filter-priority').value = '';
    document.getElementById('task-filter-assignee').value = '';
    taskFilterMine = false;
    taskFilterOverdue = false;
    renderEventTasks();
});
document.querySelectorAll('[data-task-toggle-filter]').forEach((button) => {
    button.addEventListener('click', () => {
        if (button.dataset.taskToggleFilter === 'mine') taskFilterMine = !taskFilterMine;
        if (button.dataset.taskToggleFilter === 'overdue') taskFilterOverdue = !taskFilterOverdue;
        renderEventTasks();
    });
});
document.querySelectorAll('[data-task-status-shortcut]').forEach((button) => {
    button.addEventListener('click', () => {
        document.getElementById('task-filter-status').value = button.dataset.taskStatusShortcut;
        renderEventTasks();
    });
});
document.getElementById('task-active-filters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-task-clear-filter]');
    if (!button) return;
    if (button.dataset.taskClearFilter === 'mine') taskFilterMine = false;
    else if (button.dataset.taskClearFilter === 'overdue') taskFilterOverdue = false;
    else document.getElementById(button.dataset.taskClearFilter).value = '';
    renderEventTasks();
});
document.getElementById('task-filter-drawer').addEventListener('toggle', (event) => {
    document.getElementById('task-filter-toggle').setAttribute('aria-expanded', String(event.currentTarget.open));
});
document.getElementById('calendar-previous').addEventListener('click', () => {
    taskCalendarDate = new Date(taskCalendarDate.getFullYear(), taskCalendarDate.getMonth() - 1, 1);
    renderTaskCalendar();
});
document.getElementById('calendar-next').addEventListener('click', () => {
    taskCalendarDate = new Date(taskCalendarDate.getFullYear(), taskCalendarDate.getMonth() + 1, 1);
    renderTaskCalendar();
});
document.getElementById('calendar-today').addEventListener('click', () => {
    taskCalendarDate = getGuildCalendarStart();
    renderTaskCalendar();
});
document.getElementById('activity-calendar-previous').addEventListener('click', () => {
    activityCalendarDate = new Date(activityCalendarDate.getFullYear(), activityCalendarDate.getMonth() - 1, 1);
    activityCalendarSelectedDate = `${activityCalendarDate.getFullYear()}-${String(activityCalendarDate.getMonth() + 1).padStart(2, '0')}-01`;
    renderActivityCalendar();
});
document.getElementById('activity-calendar-next').addEventListener('click', () => {
    activityCalendarDate = new Date(activityCalendarDate.getFullYear(), activityCalendarDate.getMonth() + 1, 1);
    activityCalendarSelectedDate = `${activityCalendarDate.getFullYear()}-${String(activityCalendarDate.getMonth() + 1).padStart(2, '0')}-01`;
    renderActivityCalendar();
});
document.getElementById('activity-calendar-today').addEventListener('click', () => {
    activityCalendarDate = getGuildCalendarStart();
    activityCalendarSelectedDate = getGuildDateString();
    renderActivityCalendar();
});
document.querySelectorAll('[data-activity-view]').forEach((button) => {
    button.addEventListener('click', () => {
        activityCalendarView = button.dataset.activityView;
        document.querySelectorAll('[data-activity-view]').forEach((viewButton) => {
            const selected = viewButton.dataset.activityView === activityCalendarView;
            viewButton.classList.toggle('active', selected);
            viewButton.setAttribute('aria-pressed', String(selected));
        });
        renderActivityCalendar();
    });
});
document.getElementById('activity-calendar').addEventListener('click', (event) => {
    const dayButton = event.target.closest('[data-calendar-date]');
    if (!dayButton) return;
    activityCalendarSelectedDate = dayButton.dataset.calendarDate;
    const [year, month] = activityCalendarSelectedDate.split('-').map(Number);
    if (year !== activityCalendarDate.getFullYear() || month !== activityCalendarDate.getMonth() + 1) {
        activityCalendarDate = new Date(year, month - 1, 1);
    }
    renderActivityCalendar();
});
document.getElementById('task-calendar').addEventListener('click', (event) => {
    const taskButton = event.target.closest('[data-calendar-task]');
    if (!taskButton) return;
    setTaskView('board');
    const row = eventTaskList.querySelector(`[data-task-card="${Number(taskButton.dataset.calendarTask)}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.querySelector('.task-details')?.setAttribute('open', '');
});

const eventTaskList = document.getElementById('event-task-list');
async function createTaskAtStatus(status, title) {
    const eventValue = document.getElementById('task-event-select').value;
    const selectedEvent = events.find((item) => String(item.id) === eventValue);
    const canAssignCommittee = ['executive', 'admin'].includes(currentView);
    const selectedWorkspaceId = document.getElementById('task-workspace-filter').value;
    const selectedWorkspace = projectWorkspaces.find((workspace) => String(workspace.id) === selectedWorkspaceId);
    if (!canAssignCommittee && !selectedEvent && (selectedWorkspace?.name || 'general').toLowerCase() !== 'general') {
        showToast('Choose an event before creating a task outside the General committee.', true);
        return;
    }
    const general = projectWorkspaces.find((workspace) => workspace.name.toLowerCase() === 'general');
    const workspaceValue = selectedEvent?.workspace_id ||
        selectedWorkspaceId ||
        (canAssignCommittee ? general?.id : null);
    if (!workspaceValue) {
        showToast('Select a committee before creating a task.', true);
        return;
    }
    await api('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
            event_id: eventValue ? Number(eventValue) : null,
            workspace_id: Number(workspaceValue),
            title,
            priority: 'medium',
            points_reward: 2,
            workflow_status: status,
            assignees: [],
            deadline: '',
            description: '',
            link_url: ''
        })
    });
    await loadEventTasks();
    showToast('Item added to the sprint.');
}

eventTaskList.addEventListener('click', (event) => {
    const openButton = event.target.closest('[data-open-task]');
    if (openButton) {
        openTaskInspector(openButton.dataset.openTask);
        return;
    }
    const addButton = event.target.closest('[data-task-add-status]');
    if (addButton) {
        addButton.closest('.task-kanban-column')?.querySelector('.task-quick-add-form input')?.focus();
        return;
    }
    if (event.target.closest('button, input, select, textarea, a')) return;
    const row = event.target.closest('[data-task-row]');
    const card = event.target.closest('[data-task-card-id]');
    if (row) openTaskInspector(row.dataset.taskRow);
    else if (card) openTaskInspector(card.dataset.taskCardId);
});
eventTaskList.addEventListener('submit', async (event) => {
    const form = event.target.closest('[data-task-quick-add-form]');
    if (!form) return;
    event.preventDefault();
    const title = form.elements.title.value.trim();
    if (!title) return;
    const submitInput = form.elements.title;
    submitInput.disabled = true;
    try {
        await createTaskAtStatus(form.dataset.taskQuickAddForm, title);
    } catch (error) {
        showToast(error.message, true);
    } finally {
        submitInput.disabled = false;
    }
});
eventTaskList.addEventListener('dragstart', (event) => {
    const card = event.target.closest('[data-task-card]');
    if (!card || event.target.closest('button, input, select, textarea, a, summary')) {
        event.preventDefault();
        return;
    }
    event.dataTransfer.setData('text/plain', card.dataset.taskCard);
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('is-dragging');
});
eventTaskList.addEventListener('dragend', () => {
    eventTaskList.querySelectorAll('.is-dragging, .drop-target').forEach((element) => {
        element.classList.remove('is-dragging', 'drop-target');
    });
});
eventTaskList.addEventListener('dragover', (event) => {
    const dropColumn = event.target.closest('[data-task-drop-status]');
    if (!dropColumn) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    eventTaskList.querySelectorAll('.drop-target').forEach((column) => column.classList.remove('drop-target'));
    dropColumn.classList.add('drop-target');
});
eventTaskList.addEventListener('drop', (event) => {
    const dropColumn = event.target.closest('[data-task-drop-status]');
    if (!dropColumn) return;
    event.preventDefault();
    const taskId = Number(event.dataTransfer.getData('text/plain'));
    const task = eventTasks.find((item) => Number(item.id) === taskId);
    const nextStatus = dropColumn.dataset.taskDropStatus;
    const currentStatus = task && getTaskWorkflowStatus(task);
    if (task && nextStatus !== currentStatus) openTaskStatusDialog(task, nextStatus);
    dropColumn.classList.remove('drop-target');
});
async function handleTaskLifecycleClick(event) {
    const verifyTask = event.target.closest('[data-verify-task]');
    if (verifyTask) {
        verifyTask.disabled = true;
        try {
            const result = await api(`/api/tasks/${verifyTask.dataset.verifyTask}/verify`, { method: 'POST' });
            await loadEventTasks();
            showToast(result.already_verified ? 'Task was already verified.' : `Task verified. ${result.awarded} points awarded.`);
        } catch (error) {
            verifyTask.disabled = false;
            showToast(error.message, true);
        }
        return;
    }
    const deleteTask = event.target.closest('[data-delete-task]');
    const deleteSubtask = event.target.closest('[data-delete-subtask]');
    const archiveTask = event.target.closest('[data-toggle-task-archive]');
    const statusAction = event.target.closest('[data-task-status-action]');
    if (statusAction) {
        const task = eventTasks.find((item) => Number(item.id) === Number(statusAction.dataset.taskStatusAction));
        if (!task) return;
        const currentStatus = getTaskWorkflowStatus(task);
        const nextStatus = {
            todo: 'in_progress',
            in_progress: 'review',
            review: 'done',
            done: 'todo',
            stuck: 'in_progress'
        }[currentStatus];
        openTaskStatusDialog(task, nextStatus);
        return;
    }
    if (!deleteTask && !deleteSubtask && !archiveTask) return;
    const isDeleteTask = Boolean(deleteTask);
    const deletedTaskId = deleteTask ? Number(deleteTask.dataset.deleteTask) : null;
    if ((isDeleteTask || deleteSubtask) &&
        !window.confirm(isDeleteTask ? 'Delete this task and all its comments, attachments, and subtasks?' : 'Delete this subtask?')) return;
    try {
        if (deleteTask) {
            const reason = promptTaskChangeReason('deleting this task');
            if (!reason) return;
            await api(`/api/tasks/${deleteTask.dataset.deleteTask}`, {
                method: 'DELETE',
                body: JSON.stringify({ reason })
            });
            showToast('Task deleted.');
        } else if (archiveTask) {
            const archived = archiveTask.dataset.archived !== 'true';
            const reason = promptTaskChangeReason(archived ? 'archiving this task' : 'restoring this task');
            if (!reason) return;
            await api(`/api/tasks/${archiveTask.dataset.toggleTaskArchive}`, {
                method: 'PATCH',
                body: JSON.stringify({ archived, reason })
            });
            showToast(archived ? 'Task archived.' : 'Task restored.');
        } else {
            await api(`/api/tasks/${deleteSubtask.dataset.taskId}/subtasks/${deleteSubtask.dataset.deleteSubtask}`, { method: 'DELETE' });
            showToast('Subtask deleted.');
        }
        if (deletedTaskId === taskInspectorTaskId) {
            taskInspectorTaskId = null;
            document.getElementById('task-inspector-drawer').close();
        }
        await loadEventTasks();
    } catch (error) {
        showToast(error.message, true);
    }
}

eventTaskList.addEventListener('click', handleTaskLifecycleClick);
eventTaskList.addEventListener('click', (event) => {
    if (event.target.closest('[data-task-create-empty]')) openTaskInspector(null);
    const addStatus = event.target.closest('[data-task-add-status]');
    if (addStatus) {
        event.preventDefault();
        event.stopPropagation();
        openTaskInspector(null);
        const statusSelect = document.querySelector('#task-inspector-edit-form [name="workflow_status"]');
        if (statusSelect) statusSelect.value = addStatus.dataset.taskAddStatus;
    }
});
document.getElementById('task-list-view').addEventListener('click', handleTaskLifecycleClick);
document.getElementById('task-inspector-content').addEventListener('click', handleTaskLifecycleClick);
document.getElementById('task-inspector-content').addEventListener('click', (event) => {
    const trigger = event.target.closest('.task-assignee-dropdown-trigger');
    if (trigger) {
        const picker = trigger.closest('[data-task-assignee-picker]');
        const popover = picker.querySelector('.task-assignee-popover');
        const open = popover.hidden;
        popover.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        if (open) {
            const rect = trigger.getBoundingClientRect();
            const menuWidth = Math.min(420, window.innerWidth - 24);
            const menuHeight = Math.min(260, window.innerHeight - 24);
            popover.style.width = `${menuWidth}px`;
            popover.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12))}px`;
            popover.style.top = `${rect.bottom + 6 + menuHeight <= window.innerHeight - 12
                ? rect.bottom + 6
                : Math.max(12, rect.top - menuHeight - 6)}px`;
            picker.querySelector('.task-assignee-popover-search').focus();
        }
        return;
    }
    const clear = event.target.closest('[data-assignee-clear]');
    if (clear) {
        const picker = clear.closest('[data-task-assignee-picker]');
        picker.querySelectorAll('input[name="assignees"]').forEach((input) => { input.checked = false; });
        syncTaskAssigneePicker(picker);
        taskInspectorDirty = true;
        return;
    }
    const done = event.target.closest('[data-assignee-done]');
    if (done) {
        const picker = done.closest('[data-task-assignee-picker]');
        picker.querySelector('.task-assignee-popover').hidden = true;
        picker.querySelector('.task-assignee-dropdown-trigger').setAttribute('aria-expanded', 'false');
    }
});
document.getElementById('task-inspector-content').addEventListener('input', (event) => {
    taskInspectorDirty = true;
    const picker = event.target.closest('[data-task-assignee-picker]');
    if (!picker) return;
    if (event.target.matches('.task-assignee-popover-search')) {
        const query = event.target.value.trim().toLowerCase();
        const clearButton = picker.querySelector('.task-assignee-search-clear');
        clearButton.hidden = !query;
        const options = [...picker.querySelectorAll('.task-assignee-option')];
        let matches = 0;
        options.forEach((option) => {
            const visible = !query || option.dataset.assigneeName.includes(query) || option.dataset.assigneeRole.includes(query);
            option.hidden = !visible;
            if (visible) matches++;
        });
        let empty = picker.querySelector('.task-assignee-empty');
        if (!matches) {
            if (!empty) {
                empty = document.createElement('p');
                empty.className = 'task-assignee-empty';
                empty.textContent = 'No matching assignees found';
                picker.querySelector('.task-assignee-options').appendChild(empty);
            }
            empty.hidden = false;
        } else if (empty) {
            empty.hidden = true;
        }
    } else if (event.target.matches('input[name="assignees"]')) {
        event.target.closest('.task-assignee-option')?.classList.toggle('selected', event.target.checked);
        syncTaskAssigneePicker(picker);
    }
});
taskInspectorContent.addEventListener('change', (event) => {
    if (event.target.closest('#task-inspector-edit-form')) taskInspectorDirty = true;
});
document.getElementById('task-inspector-content').addEventListener('click', (event) => {
    const clearSearch = event.target.closest('.task-assignee-search-clear');
    if (!clearSearch) return;
    const picker = clearSearch.closest('[data-task-assignee-picker]');
    const search = picker.querySelector('.task-assignee-popover-search');
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    search.focus();
});
document.getElementById('task-inspector-content').addEventListener('keydown', (event) => {
    if (!event.target.matches('.task-assignee-popover-search') || event.key !== 'Enter') return;
    const picker = event.target.closest('[data-task-assignee-picker]');
    const firstMatch = [...picker.querySelectorAll('.task-assignee-option')].find((option) => !option.hidden);
    if (!firstMatch) return;
    event.preventDefault();
    const checkbox = firstMatch.querySelector('input[type="checkbox"]');
    checkbox.checked = !checkbox.checked;
    checkbox.dispatchEvent(new Event('input', { bubbles: true }));
});
document.addEventListener('click', (event) => {
    if (event.target.closest('[data-task-assignee-picker]')) return;
    document.querySelectorAll('[data-task-assignee-picker] .task-assignee-popover').forEach((popover) => {
        popover.hidden = true;
        popover.closest('[data-task-assignee-picker]').querySelector('.task-assignee-dropdown-trigger')?.setAttribute('aria-expanded', 'false');
    });
});
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('[data-task-assignee-picker] .task-assignee-popover').forEach((popover) => {
        popover.hidden = true;
        popover.closest('[data-task-assignee-picker]').querySelector('.task-assignee-dropdown-trigger')?.setAttribute('aria-expanded', 'false');
    });
});
document.getElementById('task-status-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const reason = document.getElementById('task-status-reason').value.trim();
    if (!pendingTaskStatusChange || !reason || reason.length > 500) {
        showToast('Enter a reason of 1 to 500 characters.', true);
        return;
    }
    const task = eventTasks.find((item) => Number(item.id) === pendingTaskStatusChange.taskId);
    if (!task) {
        document.getElementById('task-status-dialog').close();
        pendingTaskStatusChange = null;
        showToast('Task not found. Refresh the board and try again.', true);
        return;
    }
    const { taskId, nextStatus } = pendingTaskStatusChange;
    const previous = {
        status: task.status,
        workflow_status: task.workflow_status,
        progress: task.progress,
        progress_updated_by: task.progress_updated_by,
        progress_updated_at: task.progress_updated_at
    };
    task.workflow_status = nextStatus;
    task.status = taskLegacyStatus(nextStatus);
    task.progress = nextStatus === 'done' ? 100 : nextStatus === 'todo' ? 0 : nextStatus === 'review' ? 75 : 50;
    task.progress_updated_by = authenticatedStaff?.name || task.progress_updated_by;
    task.progress_updated_at = new Date().toISOString();
    document.getElementById('task-status-dialog').close();
    pendingTaskStatusChange = null;
    renderEventTasks();
    try {
        await api(`/api/tasks/${taskId}`, {
            method: 'PATCH',
            body: JSON.stringify({ workflow_status: nextStatus, reason })
        });
        showToast(`Task moved to ${taskStatusLabel(nextStatus)}.`);
        await loadEventTasks();
    } catch (error) {
        Object.assign(task, previous);
        renderEventTasks();
        showToast(error.message, true);
    }
});
document.getElementById('task-status-cancel').addEventListener('click', () => {
    pendingTaskStatusChange = null;
    document.getElementById('task-status-dialog').close();
    renderEventTasks();
});
document.getElementById('task-status-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) {
        pendingTaskStatusChange = null;
        event.currentTarget.close();
        renderEventTasks();
    }
});
document.getElementById('task-status-dialog').addEventListener('cancel', () => {
    pendingTaskStatusChange = null;
    renderEventTasks();
});
document.getElementById('task-list-body').addEventListener('change', (event) => {
    const statusSelect = event.target.closest('[data-task-list-status]');
    if (!statusSelect) return;
    statusSelect.classList.remove('status-not-started', 'status-open', 'status-complete');
    statusSelect.classList.add(`status-${statusSelect.value.toLowerCase().replace(/\s+/g, '-')}`);
});
document.getElementById('task-list-body').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-task-list-save]');
    if (!button) return;
    const taskId = button.dataset.taskListSave;
    const status = document.querySelector(`[data-task-list-status="${taskId}"]`);
    const reason = promptTaskChangeReason('updating this task');
    if (!reason) return;
    button.disabled = true;
    try {
        await api(`/api/tasks/${taskId}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: status.value, reason })
        });
        showToast('Task status updated.');
        await loadEventTasks();
    } catch (error) {
        button.disabled = false;
        showToast(error.message, true);
    }
});
document.getElementById('project-new-workspace').addEventListener('click', () => {
    document.getElementById('project-create-workspace-form').classList.remove('hidden');
    document.getElementById('project-workspace-name-input').focus();
});
document.getElementById('project-new-board').addEventListener('click', () => {
    document.getElementById('project-create-board-form').classList.remove('hidden');
    document.getElementById('project-board-name-input').focus();
});
document.getElementById('project-new-group').addEventListener('click', () => {
    const form = document.getElementById('project-create-group-form');
    form.classList.remove('hidden');
    document.getElementById('project-group-name-input').focus();
});
document.querySelectorAll('[data-create-workspace]').forEach((button) => {
    button.addEventListener('click', () => document.getElementById('project-new-workspace').click());
});
document.querySelectorAll('[data-create-board]').forEach((button) => {
    button.addEventListener('click', () => document.getElementById('project-new-board').click());
});
document.querySelectorAll('[data-cancel-project-form]').forEach((button) => {
    button.addEventListener('click', () => {
        const form = button.closest('form');
        form.reset();
        form.classList.add('hidden');
    });
});
document.getElementById('project-workspace-select').addEventListener('change', async (event) => {
    try {
        await loadProjectBoards(event.target.value);
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('project-board-select').addEventListener('change', async (event) => {
    try {
        await loadProjectBoard(event.target.value);
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('project-create-workspace-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
        const result = await api('/api/project-workspaces', {
            method: 'POST',
            body: JSON.stringify({ name: document.getElementById('project-workspace-name-input').value.trim() })
        });
        event.target.reset();
        event.target.classList.add('hidden');
        await loadProjectWorkspaces(result.id);
        showToast('Workspace created.');
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('project-create-board-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const workspaceId = document.getElementById('project-workspace-select').value;
    try {
        const result = await api(`/api/project-workspaces/${encodeURIComponent(workspaceId)}/boards`, {
            method: 'POST',
            body: JSON.stringify({ name: document.getElementById('project-board-name-input').value.trim() })
        });
        event.target.reset();
        event.target.classList.add('hidden');
        await loadProjectBoards(workspaceId, result.id);
        showToast('Board created with a starter group.');
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('project-create-group-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!projectBoard) return;
    try {
        await api(`/api/project-boards/${projectBoard.id}/groups`, {
            method: 'POST',
            body: JSON.stringify({ name: document.getElementById('project-group-name-input').value.trim() })
        });
        event.target.reset();
        event.target.classList.add('hidden');
        await loadProjectBoard(projectBoard.id);
        showToast('Group added.');
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('project-group-list').addEventListener('submit', async (event) => {
    const form = event.target.closest('[data-project-add-item]');
    if (!form) return;
    event.preventDefault();
    try {
        await api(`/api/project-groups/${form.dataset.projectAddItem}/items`, {
            method: 'POST',
            body: JSON.stringify({ title: form.elements.title.value.trim() })
        });
        await loadProjectBoard(projectBoard.id);
        showToast('Item added.');
    } catch (error) {
        showToast(error.message, true);
    }
});
document.getElementById('project-group-list').addEventListener('change', async (event) => {
    const field = event.target.closest('[data-project-field]');
    if (!field) return;
    const row = field.closest('[data-project-item]');
    const value = field.value;
    try {
        await api(`/api/project-items/${row.dataset.projectItem}`, {
            method: 'PATCH',
            body: JSON.stringify({ [field.dataset.projectField]: value })
        });
        if (field.dataset.projectField === 'status') {
            field.className = `field project-status status-${value.toLowerCase().replace(/\s+/g, '-')}`;
        }
        showToast('Item updated.');
    } catch (error) {
        showToast(error.message, true);
        await loadProjectBoard(projectBoard.id);
    }
});

eventTaskList.addEventListener('change', (event) => {
    const editWorkspace = event.target.closest('[data-task-edit] [name="workspace_id"]');
    if (editWorkspace) {
        const form = editWorkspace.closest('[data-task-edit]');
        const workspace = projectWorkspaces.find((item) => String(item.id) === editWorkspace.value);
        const noEventAllowed = ['executive', 'admin'].includes(currentView) || workspace?.name.toLowerCase() === 'general';
        populateTaskEventSelect(form.elements.event_id, editWorkspace.value, '', noEventAllowed);
        return;
    }
    const editEvent = event.target.closest('[data-task-edit] [name="event_id"]');
    if (editEvent) return;
    const statusSelect = event.target.closest('[data-task-inline-status]');
    if (statusSelect) {
        const task = eventTasks.find((item) => Number(item.id) === Number(statusSelect.dataset.taskInlineStatus));
        if (task && statusSelect.value !== getTaskWorkflowStatus(task)) openTaskStatusDialog(task, statusSelect.value);
        else renderEventTasks();
        return;
    }
    const prioritySelect = event.target.closest('[data-task-inline-priority]');
    if (prioritySelect) {
        const task = eventTasks.find((item) => Number(item.id) === Number(prioritySelect.dataset.taskInlinePriority));
        if (!task || prioritySelect.value === getTaskWorkflowPriority(task)) return;
        const reason = promptTaskChangeReason('changing this task priority');
        if (!reason) {
            renderEventTasks();
            return;
        }
        void (async () => {
            try {
                await api(`/api/tasks/${Number(task.id)}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ workflow_priority: prioritySelect.value, reason })
                });
                await loadEventTasks();
                showToast('Priority updated.');
            } catch (error) {
                showToast(error.message, true);
                await loadEventTasks();
            }
        })();
        return;
    }
    if (event.target.matches('.task-priority-select')) {
        event.target.classList.remove('priority-low', 'priority-medium', 'priority-high');
        event.target.classList.add(`priority-${event.target.value.toLowerCase()}`);
        return;
    }
    if (event.target.matches('.task-status-select')) {
        event.target.classList.remove('status-not-started', 'status-open', 'status-complete');
        event.target.classList.add(`status-${event.target.value.toLowerCase().replace(/\s+/g, '-')}`);
        return;
    }
    const subtaskToggle = event.target.closest('[data-subtask-toggle]');
    if (subtaskToggle) {
        void (async () => {
            try {
                await api(`/api/tasks/${subtaskToggle.dataset.taskId}/subtasks/${subtaskToggle.dataset.subtaskToggle}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ completed: subtaskToggle.checked })
                });
                await loadEventTasks();
            } catch (error) {
                showToast(error.message, true);
                await loadEventTasks();
            }
        })();
    }
});

eventTaskList.addEventListener('submit', async (event) => {
    const updateForm = event.target.closest('[data-task-update]');
    const editForm = event.target.closest('[data-task-edit]');
    const commentForm = event.target.closest('[data-task-comment]');
    const attachmentForm = event.target.closest('[data-task-attachment]');
    const subtaskForm = event.target.closest('[data-task-subtask]');
    if (!updateForm && !editForm && !commentForm && !attachmentForm && !subtaskForm) return;
    event.preventDefault();
    try {
        if (updateForm) {
            const reason = promptTaskChangeReason('updating this task');
            if (!reason) return;
            await api(`/api/tasks/${updateForm.dataset.taskUpdate}`, {
                method: 'PATCH',
                body: JSON.stringify({
                    priority: updateForm.elements.priority.value,
                    deadline: updateForm.elements.deadline.value,
                    assignees: Array.from(updateForm.elements.assignees.selectedOptions, (option) => option.value),
                    reason
                })
            });
            showToast('Task updated.');
        } else if (editForm) {
            const reason = promptTaskChangeReason('updating this task');
            if (!reason) return;
            const taskChanges = {
                title: editForm.elements.title.value.trim(),
                description: editForm.elements.description.value.trim(),
                link_url: editForm.elements.link_url.value.trim(),
                workspace_id: editForm.elements.workspace_id.value ? Number(editForm.elements.workspace_id.value) : null,
                event_id: editForm.elements.event_id.value ? Number(editForm.elements.event_id.value) : null,
                reason
            };
            await api(`/api/tasks/${editForm.dataset.taskEdit}`, {
                method: 'PATCH',
                body: JSON.stringify(taskChanges)
            });
            showToast('Task details saved.');
        } else if (commentForm) {
            await api(`/api/tasks/${commentForm.dataset.taskComment}/comments`, {
                method: 'POST',
                body: JSON.stringify({ body: commentForm.elements.body.value.trim() })
            });
            showToast('Comment added.');
        } else if (subtaskForm) {
            await api(`/api/tasks/${subtaskForm.dataset.taskSubtask}/subtasks`, {
                method: 'POST',
                body: JSON.stringify({ title: subtaskForm.elements.title.value.trim() })
            });
            showToast('Subtask added.');
        } else {
            const files = Array.from(attachmentForm.elements.files.files);
            if (!files.length) return;
            const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp'];
            for (const file of files) {
                if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than 5 MB.`);
                if (!allowedTypes.includes(file.type)) throw new Error(`${file.name}: only PDF, JPEG, PNG, GIF, and WebP files are supported.`);
                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}.`));
                    reader.readAsDataURL(file);
                });
                await api(`/api/tasks/${attachmentForm.dataset.taskAttachment}/attachments`, {
                    method: 'POST',
                    body: JSON.stringify({
                        filename: file.name,
                        mime_type: file.type,
                        content_base64: String(dataUrl).split(',')[1]
                    })
                });
            }
            showToast(`${files.length} file${files.length === 1 ? '' : 's'} uploaded.`);
        }
        await loadEventTasks();
    } catch (error) {
        showToast(error.message, true);
    }
});

const taskInspectorDrawer = document.getElementById('task-inspector-drawer');
const taskInspectorContent = document.getElementById('task-inspector-content');
taskInspectorContent.addEventListener('click', (event) => {
    const approveReview = event.target.closest('[data-approve-review]');
    if (approveReview) {
        const taskId = taskInspectorTaskId;
        void (async () => {
            try {
                await api(`/api/tasks/${taskId}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ workflow_status: 'done', reason: 'Approved submitted work.' })
                });
                await api(`/api/tasks/${taskId}/verify`, { method: 'POST' });
                showToast('Task approved and marked done.');
                await loadEventTasks();
                openTaskInspector(taskId);
            } catch (error) {
                showToast(error.message, true);
            }
        })();
        return;
    }
    const requestRevision = event.target.closest('[data-request-revision]');
    if (requestRevision) {
        const feedback = window.prompt('Describe the requested revision:');
        if (!feedback?.trim()) return;
        const taskId = taskInspectorTaskId;
        void (async () => {
            try {
                await api(`/api/tasks/${taskId}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ workflow_status: 'in_progress', reason: `Revision requested: ${feedback.trim()}` })
                });
                await api(`/api/tasks/${taskId}/comments`, {
                    method: 'POST',
                    body: JSON.stringify({ body: `Revision requested: ${feedback.trim()}` })
                });
                showToast('Revision requested.');
                await loadEventTasks();
                openTaskInspector(taskId);
            } catch (error) {
                showToast(error.message, true);
            }
        })();
        return;
    }
    const submitReview = event.target.closest('[data-submit-review]');
    if (submitReview) {
        const taskId = taskInspectorTaskId;
        const outputLink = document.getElementById('task-review-link').value.trim();
        const note = document.getElementById('task-review-note').value.trim();
        const files = document.getElementById('task-review-files').files;
        const warning = document.getElementById('task-review-warning');
        warning.classList.toggle('hidden', Boolean(outputLink || files.length));
        if (!outputLink && !files.length) return;
        submitReview.disabled = true;
        void (async () => {
            try {
                for (const file of files) {
                    if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than 5 MB.`);
                    const content = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
                        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
                        reader.readAsDataURL(file);
                    });
                    await api(`/api/tasks/${taskId}/attachments`, {
                        method: 'POST',
                        body: JSON.stringify({ filename: file.name, mime_type: file.type || 'application/octet-stream', content_base64: content })
                    });
                }
                await api(`/api/tasks/${taskId}/submit-review`, {
                    method: 'POST',
                    body: JSON.stringify({ output_link: outputLink, submission_note: note })
                });
                showToast('Task submitted for review — Executive Board & Admins have been notified.');
                taskInspectorDirty = false;
                await loadEventTasks();
                openTaskInspector(taskId);
            } catch (error) {
                submitReview.disabled = false;
                showToast(error.message, true);
            }
        })();
        return;
    }
    const verifyButton = event.target.closest('[data-verify-task]');
    if (verifyButton) {
        void (async () => {
            verifyButton.disabled = true;
            try {
                const result = await api(`/api/tasks/${verifyButton.dataset.verifyTask}/verify`, { method: 'POST' });
                await loadEventTasks();
                showToast(result.already_verified ? 'Task was already verified.' : `Task verified. ${result.awarded} points awarded.`);
            } catch (error) {
                verifyButton.disabled = false;
                showToast(error.message, true);
            }
        })();
        return;
    }
    if (!event.target.closest('[data-inspector-close]')) return;
    taskInspectorDirty = false;
    taskInspectorTaskId = null;
    taskInspectorCreateMode = false;
    taskInspectorDrawer.close();
});
taskInspectorDrawer.addEventListener('cancel', () => {
    taskInspectorTaskId = null;
    taskInspectorCreateMode = false;
    taskInspectorDirty = false;
});
taskInspectorDrawer.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) {
        taskInspectorDirty = false;
        taskInspectorTaskId = null;
        taskInspectorCreateMode = false;
        taskInspectorDirty = false;
        taskInspectorDrawer.close();
    }
});
taskInspectorContent.addEventListener('change', (event) => {
    const subtaskToggle = event.target.closest('[data-inspector-subtask-toggle]');
    if (subtaskToggle) {
        void (async () => {
            try {
                await api(`/api/tasks/${subtaskToggle.dataset.taskId}/subtasks/${subtaskToggle.dataset.inspectorSubtaskToggle}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ completed: subtaskToggle.checked })
                });
                await loadEventTasks();
            } catch (error) {
                showToast(error.message, true);
                await loadEventTasks();
            }
        })();
        return;
    }
    const status = event.target.closest('[name="workflow_status"]');
    if (status) status.className = `field task-inspector-status status-${status.value}`;
    const priority = event.target.closest('[name="workflow_priority"]');
    if (priority) priority.className = `field task-inspector-priority priority-${priority.value}`;
    const workspaceSelect = event.target.closest('#task-inspector-edit-form [name="workspace_id"]');
    if (workspaceSelect) {
        const workspace = projectWorkspaces.find((item) => String(item.id) === workspaceSelect.value);
        const canUseNoEvent = ['executive', 'admin'].includes(currentView) || workspace?.name.toLowerCase() === 'general';
        populateTaskEventSelect(
            taskInspectorContent.querySelector('#task-inspector-edit-form [name="event_id"]'),
            workspaceSelect.value,
            '',
            canUseNoEvent
        );
    }
    const assigneeChip = event.target.closest('.task-assignee-chip input');
    if (assigneeChip) assigneeChip.closest('.task-assignee-chip').classList.toggle('selected', assigneeChip.checked);
});
taskInspectorContent.addEventListener('submit', async (event) => {
    const editForm = event.target.closest('#task-inspector-edit-form');
    const subtaskForm = event.target.closest('[data-inspector-add-subtask]');
    const commentForm = event.target.closest('[data-inspector-comment]');
    const uploadForm = event.target.closest('[data-inspector-upload]');
    if (!editForm && !subtaskForm && !commentForm && !uploadForm) return;
    event.preventDefault();
    try {
        if (editForm) {
            const payload = {
                title: editForm.elements.title.value.trim(),
                workflow_status: editForm.elements.workflow_status.value,
                workflow_priority: editForm.elements.workflow_priority.value,
                deadline: editForm.elements.deadline.value,
                workspace_id: editForm.elements.workspace_id.value ? Number(editForm.elements.workspace_id.value) : null,
                event_id: editForm.elements.event_id.value ? Number(editForm.elements.event_id.value) : null,
                description: editForm.elements.description.value.trim(),
                link_url: editForm.elements.link_url.value.trim(),
                assignees: Array.from(editForm.querySelectorAll('input[name="assignees"]:checked'), (input) => input.value)
            };
            if (taskInspectorCreateMode) {
                await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
                showToast('Task created with a fixed 2-point reward.');
            } else {
                const reason = promptTaskChangeReason('updating this item');
                if (!reason) return;
                await api(`/api/tasks/${taskInspectorTaskId}`, { method: 'PATCH', body: JSON.stringify({ ...payload, reason }) });
                showToast('Item changes saved.');
            }
            taskInspectorDirty = false;
            taskInspectorTaskId = null;
            taskInspectorCreateMode = false;
            taskInspectorDrawer.close();
            await loadEventTasks();
        } else if (subtaskForm) {
            await api(`/api/tasks/${subtaskForm.dataset.inspectorAddSubtask}/subtasks`, {
                method: 'POST',
                body: JSON.stringify({ title: subtaskForm.elements.title.value.trim() })
            });
            await loadEventTasks();
            showToast('Checklist item added.');
        } else if (commentForm) {
            await api(`/api/tasks/${commentForm.dataset.inspectorComment}/comments`, {
                method: 'POST',
                body: JSON.stringify({ body: commentForm.elements.body.value.trim() })
            });
            await loadEventTasks();
            showToast('Update posted.');
        } else {
            const files = Array.from(uploadForm.elements.files.files);
            if (!files.length) return;
            const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp'];
            for (const file of files) {
                if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than 5 MB.`);
                if (!allowedTypes.includes(file.type)) throw new Error(`${file.name}: only PDF, JPEG, PNG, GIF, and WebP files are supported.`);
                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}.`));
                    reader.readAsDataURL(file);
                });
                await api(`/api/tasks/${uploadForm.dataset.inspectorUpload}/attachments`, {
                    method: 'POST',
                    body: JSON.stringify({
                        filename: file.name,
                        mime_type: file.type,
                        content_base64: String(dataUrl).split(',')[1]
                    })
                });
            }
            await loadEventTasks();
            showToast(`${files.length} file${files.length === 1 ? '' : 's'} uploaded.`);
        }
    } catch (error) {
        showToast(error.message, true);
    }
});

['task-search', 'task-filter-status', 'task-filter-priority', 'task-filter-assignee'].forEach((id) => {
    document.getElementById(id).addEventListener(id === 'task-search' ? 'input' : 'change', () => renderEventTasks());
});

document.getElementById('search-member').addEventListener('input', renderMembers);
document.getElementById('dashboard-member-search').addEventListener('input', renderDashboard);
document.getElementById('event-search').addEventListener('input', renderEvents);
document.getElementById('event-sort').addEventListener('change', renderEvents);
document.querySelectorAll('[data-event-scope]').forEach((button) => button.addEventListener('click', () => {
    eventScope = button.dataset.eventScope;
    renderEvents();
}));
document.getElementById('event-filter-reset').addEventListener('click', () => {
    document.getElementById('event-search').value = '';
    document.getElementById('event-sort').value = 'newest';
    eventScope = 'all';
    renderEvents();
});
document.getElementById('points-history-search').addEventListener('input', renderPointHistory);
document.getElementById('points-history-type').addEventListener('change', renderPointHistory);
document.getElementById('points-history-reset').addEventListener('click', () => {
    document.getElementById('points-history-search').value = '';
    document.getElementById('points-history-type').value = '';
    renderPointHistory();
});
['member-role-filter', 'member-tier-filter', 'member-sort'].forEach((id) => {
    document.getElementById(id).addEventListener('change', renderMembers);
});
document.getElementById('member-filter-reset').addEventListener('click', () => {
    document.getElementById('search-member').value = '';
    document.getElementById('member-role-filter').selectedIndex = -1;
    document.getElementById('member-tier-filter').selectedIndex = -1;
    document.getElementById('member-sort').value = 'name';
    renderMembers();
});
['attendance-search', 'attendance-date-from', 'attendance-date-to', 'attendance-status-filter', 'attendance-event-filter'].forEach((id) => {
    const input = document.getElementById(id);
    input.addEventListener(input.type === 'search' ? 'input' : 'change', renderAttendance);
});
document.getElementById('attendance-filter-reset').addEventListener('click', () => {
    document.getElementById('attendance-search').value = '';
    document.getElementById('attendance-event-filter').value = '';
    document.getElementById('attendance-date-from').value = '';
    document.getElementById('attendance-date-to').value = '';
    document.getElementById('attendance-status-filter').value = '';
    renderAttendance();
});
document.querySelectorAll('.report-attendee-search, .report-attendee-sort').forEach((input) => {
    input.addEventListener(input.type === 'search' ? 'input' : 'change', () => {
        renderEventAttendanceReport(input.closest('.event-attendance-report'));
    });
});
activeEventSelect.addEventListener('change', () => {
    nfcInput.disabled = !activeEventSelect.value;
    feedback.textContent = activeEventSelect.value ? 'Ready. Tap a registered member card.' : 'Select an event to begin scanning.';
    if (activeEventSelect.value && !document.getElementById('tab-attendance').classList.contains('hidden')) nfcInput.focus();
});

// Some keyboard-wedge reader configurations do not append Enter after the UID.
nfcInput.addEventListener('input', () => {
    window.clearTimeout(scanTimer);
    if (!activeEventSelect.value || !nfcInput.value.trim()) return;
    scanTimer = window.setTimeout(() => nfcForm.requestSubmit(), 350);
});

async function queueOfflineCheckin(uid, eventId) {
    const member = members.find((item) => normalizeUid(item.nfc_uid) === normalizeUid(uid));
    if (!member) throw new Error('This card is not in the cached roster. Connect to Wi-Fi and refresh the dashboard before checking in offline.');
    const selectedEvent = events.find((item) => Number(item.id) === Number(eventId) && !item.closed_at);
    if (!selectedEvent) throw new Error('This open event is not in the offline cache. Connect to Wi-Fi and refresh the dashboard first.');

    const existing = await window.offlineStore.listCheckins();
    if (existing.some((item) => item.status === 'pending'
        && normalizeUid(item.nfc_uid) === normalizeUid(uid)
        && Number(item.eventId) === Number(eventId))) {
        throw new Error(`${member.name} is already queued for this event on this device.`);
    }

    await window.offlineStore.addCheckin({
        id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        nfc_uid: normalizeUid(uid),
        eventId: Number(eventId),
        createdAt: new Date().toISOString(),
        memberName: member.name,
        customId: member.custom_id,
        eventName: selectedEvent.name,
        points: Number(selectedEvent.points),
        status: 'pending',
        error: ''
    });
}

async function syncOfflineCheckins() {
    if (syncInProgress || !navigator.onLine || !cloudReachable) return;
    syncInProgress = true;
    let syncedAny = false;
    try {
        const queue = await window.offlineStore.listCheckins();
        for (const item of queue.filter((checkin) => checkin.status === 'pending')) {
            try {
                await api('/api/attendance', {
                    method: 'POST',
                    body: JSON.stringify({ nfc_uid: item.nfc_uid, event_id: item.eventId })
                });
                await window.offlineStore.removeCheckin(item.id);
                syncedAny = true;
            } catch (error) {
                if (isNetworkError(error)) break;
                if (error.status === 409 && /already checked in|already checked|already recorded/i.test(error.message)) {
                    await window.offlineStore.removeCheckin(item.id);
                    syncedAny = true;
                    continue;
                }
                if (error.status >= 500 || error.status === 429) break;
                item.status = 'failed';
                item.error = error.message;
                await window.offlineStore.updateCheckin(item);
            }
        }
    } catch (error) {
        console.error('Could not sync offline check-ins:', error);
    } finally {
        syncInProgress = false;
        await renderAttendanceWithQueuedCheckins();
    }
    if (syncedAny) await refreshData(false);
}

document.getElementById('scan-log-container').addEventListener('click', async (event) => {
    const retryButton = event.target.closest('[data-retry-offline]');
    const dismissButton = event.target.closest('[data-dismiss-offline]');
    if (!retryButton && !dismissButton) return;
    const id = (retryButton || dismissButton).dataset.retryOffline || (retryButton || dismissButton).dataset.dismissOffline;
    try {
        const item = (await window.offlineStore.listCheckins()).find((checkin) => checkin.id === id);
        if (!item) return;
        if (dismissButton) {
            if (!window.confirm('Remove this failed offline check-in from this device? It will not be sent to the cloud.')) return;
            await window.offlineStore.removeCheckin(id);
        } else {
            item.status = 'pending';
            item.error = '';
            await window.offlineStore.updateCheckin(item);
        }
        await renderAttendanceWithQueuedCheckins();
        if (retryButton) await syncOfflineCheckins();
    } catch (error) {
        showToast(error.message || 'Could not update the offline check-in.', true);
    }
});

nfcForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    window.clearTimeout(scanTimer);
    scanTimer = null;
    if (scanInProgress) return;

    const uid = nfcInput.value.trim();
    const eventId = activeEventSelect.value;
    nfcInput.value = '';
    if (!uid) return;
    if (!eventId) {
        feedback.textContent = 'Select an event before scanning.';
        feedback.className = 'scan-feedback error';
        return;
    }

    scanInProgress = true;
    feedback.className = 'scan-feedback';
    feedback.textContent = 'Recording check-in…';
    try {
        const result = await api('/api/attendance', {
            method: 'POST',
            body: JSON.stringify({ nfc_uid: uid, event_id: Number(eventId) })
        });
        feedback.className = 'scan-feedback success';
        feedback.textContent = `Checked in ${result.member} · +${result.pointsAwarded} points`;
        await refreshData();
        showToast(`${result.member} checked in for ${result.event}.`);
    } catch (error) {
        if (isNetworkError(error)) {
            try {
                await queueOfflineCheckin(uid, eventId);
                feedback.className = 'scan-feedback success';
                feedback.textContent = 'Check-in saved on this device. It will sync when Wi-Fi returns.';
                await renderAttendanceWithQueuedCheckins();
            } catch (queueError) {
                feedback.className = 'scan-feedback error';
                feedback.textContent = queueError.message;
            }
        } else {
            feedback.className = 'scan-feedback error';
            feedback.textContent = error.message;
        }
    } finally {
        scanInProgress = false;
        if (!activeEventSelect.value) nfcInput.disabled = true;
        else nfcInput.focus();
    }
});

const phoneNfcButton = document.getElementById('phone-nfc-scan');
const phoneNfcHint = document.getElementById('phone-nfc-hint');
if ('NDEFReader' in window) {
    phoneNfcButton.classList.remove('hidden');
    phoneNfcHint.textContent = 'Android Chrome over HTTPS: this reads a card NDEF text record containing the registered UID. Web NFC cannot read a card’s hardware UID directly.';
} else {
    phoneNfcHint.textContent = 'Phone NFC scanning requires Android Chrome over HTTPS and an NFC card containing an NDEF text record with its registered UID. Use a PC/SC reader for UID-only cards or unsupported phones.';
}
phoneNfcHint.classList.remove('hidden');
phoneNfcButton.addEventListener('click', async () => {
    if (!activeEventSelect.value) {
        feedback.textContent = 'Select an event before scanning.';
        feedback.className = 'scan-feedback error';
        return;
    }
    if (!('NDEFReader' in window)) return;
    const controller = new AbortController();
    try {
        const reader = new window.NDEFReader();
        await reader.scan({ signal: controller.signal });
        phoneNfcButton.disabled = true;
        phoneNfcButton.textContent = 'Hold card near phone…';
        feedback.textContent = 'Waiting for an NDEF text record…';
        reader.addEventListener('reading', (event) => {
            const textRecord = Array.from(event.message.records).find((record) => record.recordType === 'text');
            if (!textRecord) {
                feedback.textContent = 'This card has no NDEF text record containing a UID.';
                feedback.className = 'scan-feedback error';
                return;
            }
            const uid = new TextDecoder(textRecord.encoding || 'utf-8').decode(textRecord.data).trim();
            if (!uid) {
                feedback.textContent = 'The card’s NDEF text record is empty.';
                feedback.className = 'scan-feedback error';
                return;
            }
            controller.abort();
            nfcInput.value = uid;
            nfcForm.requestSubmit();
        }, { once: true });
        reader.addEventListener('readingerror', () => {
            feedback.textContent = 'Could not read the card. Try again or use the PC/SC reader.';
            feedback.className = 'scan-feedback error';
        }, { once: true });
    } catch (error) {
        showToast(error.message || 'This phone could not start NFC scanning.', true);
    } finally {
        phoneNfcButton.disabled = false;
        phoneNfcButton.textContent = 'Scan card with this phone';
    }
});

function setReaderStatus(connected, readerName = '') {
    const badge = document.getElementById('reader-status');
    const label = document.getElementById('reader-status-text');
    badge.classList.toggle('offline', !connected);
    label.textContent = connected
        ? `PC/SC CONNECTED${readerName ? ` · ${readerName}` : ''}`
        : 'READER BRIDGE OFFLINE';
}

function handleDirectReaderScan(uid) {
    if (document.getElementById('tab-attendance').classList.contains('hidden')) {
        showToast('Card detected. Open NFC check-in and select an event.', true);
        return;
    }
    if (!activeEventSelect.value) {
        feedback.className = 'scan-feedback error';
        feedback.textContent = 'Card detected. Select an event before checking in.';
        return;
    }
    if (scanInProgress) {
        showToast('A check-in is still processing. Please tap again in a moment.', true);
        return;
    }
    nfcInput.value = uid;
    nfcForm.requestSubmit();
}

const localReaderPort = new URLSearchParams(window.location.search).get('localReaderPort');
const readerStreamUrl = localReaderPort ? `http://127.0.0.1:${localReaderPort}/events` : '/api/reader/stream';

function handleReaderMessage(message) {
    try {
        const event = typeof message?.data === 'string'
            ? JSON.parse(message.data)
            : message?.data ?? message;
        if (!event || typeof event !== 'object') throw new Error('Reader event payload is missing.');
        if (event.type === 'status') setReaderStatus(event.connected, event.reader);
        if (event.type === 'scan') handleDirectReaderScan(event.uid);
        if (event.type === 'error' && typeof event.message === 'string') {
            feedback.className = 'scan-feedback error';
            feedback.textContent = event.message;
            showToast(event.message, true);
        }
    } catch (error) {
        console.error('Invalid NFC reader event:', error);
    }
}

if (window.ncggReader) {
    window.ncggReader.onEvent(handleReaderMessage);
} else {
    const readerStream = new EventSource(readerStreamUrl);
    readerStream.onmessage = handleReaderMessage;
    readerStream.onerror = () => setReaderStatus(false);
}

document.getElementById('event-date').value = getGuildDateString();
updateMemberTierVisibility();
api('/api/status').then((status) => {
    databaseMode = status.database;
    return updateNetworkStatus();
}).catch((error) => {
    console.error('Could not check database status:', error);
    updateNetworkStatus();
});
api('/api/auth/me').then((result) => {
    authenticatedStaff = result.staff;
    setView(authenticatedStaff.role);
    void loadTaskNotifications();
}).catch(() => setView('member')).finally(() => {
    refreshData();
    window.setInterval(refreshData, 15000);
});

window.addEventListener('online', () => {
    updateNetworkStatus();
    refreshData();
});
window.addEventListener('offline', () => {
    updateNetworkStatus();
    refreshData();
});

function updateRepositoryUrlPreview() {
    const parsed = parseGoogleWorkspaceUrl(document.getElementById('repo-resource-url').value);
    const preview = document.getElementById('repo-url-preview');
    if (!parsed) {
        preview.innerHTML = '<p class="muted">Paste a supported Google Workspace or Drive link to detect its resource type.</p>';
        return;
    }
    preview.innerHTML = `<p><strong>Detected File Type:</strong> ${escapeHtml(repositoryTypeNames[parsed.type])}</p>
        <p><strong>Extracted File ID:</strong> ${escapeHtml(parsed.fileId)}</p>
        <p><strong>Preview:</strong> ${escapeHtml(parsed.previewUrl)}</p>
        ${parsed.copyUrl ? `<p><strong>Copy:</strong> ${escapeHtml(parsed.copyUrl)}</p>` : ''}
        ${parsed.downloadUrl ? `<p><strong>Download / Open:</strong> ${escapeHtml(parsed.downloadUrl)}</p>` : ''}`;
}

function openResourceDialog(resource = null) {
    document.getElementById('add-repo-resource-title').textContent = resource ? 'Edit repository resource' : 'Add repository resource';
    document.getElementById('repo-resource-edit-id').value = resource?.id ? String(resource.id) : '';
    document.getElementById('repo-resource-title').value = resource?.title || '';
    document.getElementById('repo-resource-description').value = resource?.description || '';
    document.getElementById('repo-resource-category').value = resource?.category || '';
    document.getElementById('repo-resource-url').value = resource?.source_url || '';
    updateRepositoryUrlPreview();
    document.getElementById('add-repo-resource-dialog').showModal();
    document.getElementById('repo-resource-title').focus();
}

function closeResourceDialog() {
    document.getElementById('add-repo-resource-dialog').close();
}

function openRepositoryPreview(url, title = 'Repository preview') {
    if (!url) return;
    document.getElementById('repo-preview-title').textContent = title;
    document.getElementById('repo-preview-frame').src = url;
    document.getElementById('repo-preview-dialog').showModal();
}

function closeRepositoryPreview() {
    const dialog = document.getElementById('repo-preview-dialog');
    const frame = document.getElementById('repo-preview-frame');
    frame.src = 'about:blank';
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else {
        dialog.classList.remove('open', 'active');
        dialog.style.display = 'none';
    }
}

document.querySelectorAll('.repository-tab').forEach((button) => {
    button.addEventListener('click', () => {
        repositoryTab = button.dataset.repoTab;
        document.querySelectorAll('.repository-tab').forEach((tab) => {
            const selected = tab === button;
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
        });
        document.querySelectorAll('[data-repo-panel]').forEach((panel) => {
            panel.classList.toggle('hidden', panel.dataset.repoPanel !== repositoryTab);
        });
        renderRepositoryHub();
    });
});

document.getElementById('repo-search-input').addEventListener('input', renderRepositoryResources);
document.getElementById('repo-type-filter').addEventListener('change', renderRepositoryResources);
document.getElementById('repo-category-filters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-repo-category]');
    if (!button) return;
    repositoryCategory = button.dataset.repoCategory;
    document.querySelectorAll('[data-repo-category]').forEach((pill) => pill.classList.toggle('active', pill === button));
    renderRepositoryResources();
});

document.getElementById('repo-add-resource-button').addEventListener('click', () => openResourceDialog());
document.getElementById('repo-resource-url').addEventListener('input', updateRepositoryUrlPreview);
document.getElementById('repo-resource-close').addEventListener('click', closeResourceDialog);
document.getElementById('repo-resource-cancel').addEventListener('click', closeResourceDialog);
document.getElementById('add-repo-resource-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = document.getElementById('repo-resource-edit-id').value;
    const body = {
        title: document.getElementById('repo-resource-title').value,
        description: document.getElementById('repo-resource-description').value,
        category: document.getElementById('repo-resource-category').value,
        source_url: document.getElementById('repo-resource-url').value
    };
    if (!parseGoogleWorkspaceUrl(body.source_url)) {
        showToast('Paste a supported Google Workspace or Drive URL.', true);
        return;
    }
    try {
        await api(id ? `/api/repository/resources/${id}` : '/api/repository/resources', {
            method: id ? 'PATCH' : 'POST',
            body: JSON.stringify(body)
        });
        closeResourceDialog();
        await loadRepositoryData();
        showToast(id ? 'Repository resource updated.' : 'Repository resource added.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('repo-resource-grid').addEventListener('click', handleRepositoryResourceAction);
document.getElementById('repo-assets-grid').addEventListener('click', handleRepositoryResourceAction);
document.getElementById('repo-pinned-forms').addEventListener('click', (event) => {
    const previewButton = event.target.closest('[data-repo-preview]');
    if (previewButton) {
        openRepositoryPreview(previewButton.dataset.repoPreview, previewButton.closest('.repo-pinned-form')?.querySelector('h3')?.textContent);
        return;
    }
    if (event.target.closest('[data-repo-configure-form]')) {
        openResourceDialog({
            title: 'Official NCGG Financial Reimbursement Form',
            category: 'Finance & Liquidation'
        });
    }
});

async function handleRepositoryResourceAction(event) {
    const previewButton = event.target.closest('[data-repo-preview]');
    if (previewButton) {
        openRepositoryPreview(previewButton.dataset.repoPreview, previewButton.closest('.repo-resource-card')?.querySelector('h3')?.textContent);
        return;
    }
    const editButton = event.target.closest('[data-repo-edit]');
    if (editButton) {
        const resource = repositoryResources.find((item) => item.id === Number(editButton.dataset.repoEdit));
        if (resource) openResourceDialog(resource);
        return;
    }
    const deleteButton = event.target.closest('[data-repo-delete]');
    if (!deleteButton || !window.confirm('Delete this repository resource?')) return;
    try {
        await api(`/api/repository/resources/${deleteButton.dataset.repoDelete}`, { method: 'DELETE' });
        await loadRepositoryData();
        showToast('Repository resource deleted.');
    } catch (error) {
        showToast(error.message, true);
    }
}

document.getElementById('repo-add-reimbursement-button').addEventListener('click', () => {
    document.getElementById('reimbursement-form').reset();
    document.getElementById('reimbursement-modal').showModal();
    document.getElementById('reimbursement-purpose').focus();
});
document.getElementById('reimbursement-close').addEventListener('click', () => document.getElementById('reimbursement-modal').close());
document.getElementById('reimbursement-cancel').addEventListener('click', () => document.getElementById('reimbursement-modal').close());
window.document.getElementById('reimbursement-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = {
        purpose: window.document.getElementById('reimbursement-purpose').value,
        expense_category: window.document.getElementById('reimbursement-category').value,
        amount: Number(window.document.getElementById('reimbursement-amount').value),
        account_details: window.document.getElementById('reimbursement-account').value,
        receipt_url: window.document.getElementById('reimbursement-receipt').value
    };
    if (!parseGoogleWorkspaceUrl(body.receipt_url)) {
        showToast('Use a supported Google Drive receipt link.', true);
        return;
    }
    try {
        await api('/api/repository/reimbursements', { method: 'POST', body: JSON.stringify(body) });
        window.document.getElementById('reimbursement-modal').close();
        await loadRepositoryData();
        showToast('Reimbursement claim logged.');
    } catch (error) {
        showToast(error.message, true);
    }
});

document.getElementById('reimbursement-table-body').addEventListener('change', async (event) => {
    const select = event.target.closest('[data-reimbursement-status]');
    if (!select) return;
    try {
        await api(`/api/repository/reimbursements/${select.dataset.reimbursementStatus}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: select.value })
        });
        await loadRepositoryData();
        showToast('Reimbursement status updated.');
    } catch (error) {
        showToast(error.message, true);
        await loadRepositoryData();
    }
});

document.getElementById('repo-preview-close').addEventListener('click', closeRepositoryPreview);
document.getElementById('repo-preview-dialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeRepositoryPreview();
});
document.getElementById('repo-preview-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeRepositoryPreview();
});
