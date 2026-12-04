// -------------------------------------------------------------
// WEB APP STATE MANAGEMENT
// -------------------------------------------------------------
const state = {
    currentUser: null, // { id: string, username: string, role: 'user' | 'admin' }
    activeView: 'catalog',
    movies: [],
    selectedMovie: null,
    selectedSeats: [],
    bookedSeats: {}, // seat_no -> user_id
    selectedShowtimeId: null,
    showtimes: [],
    cancelShowtimeId: null,
    cancelMoviePrice: 0,
    userBookedSeatsForCancel: [],
    seatsSelectedForCancel: [],
    adminBlockedSeats: [],
    adminCustomerBookedSeats: [],
    adminCarouselImages: [],
    activeAdminTab: 'movies',
};

const DEFAULT_CAROUSEL_IMAGES = [
    'https://res.cloudinary.com/mrfnjg37/image/upload/f_auto,q_auto/image_4158a38a_waurdj',
    'https://res.cloudinary.com/wn7rgdcj/image/upload/f_auto,q_auto/image_708cc54d_jwyiri',
    'https://res.cloudinary.com/mrfnjg37/image/upload/f_auto,q_auto/image_a5564222_nfpzrr',
    'https://res.cloudinary.com/mrfnjg37/image/upload/f_auto,q_auto/image_7cffa155_kzzyae'
];

const BASE_URL = (() => {
    // If served directly by FastAPI (port 8000) or deployed on Render → use relative URLs
    // If opened via Live Server (port 5500), file://, or any other port → point to FastAPI backend
    const port = window.location.port;
    const protocol = window.location.protocol;
    if (protocol === 'file:' || (port && port !== '8000')) {
        return 'http://127.0.0.1:8000';
    }
    return ''; // Same-origin (FastAPI is the server)
})();


// -------------------------------------------------------------
// UTILITY HELPERS
// -------------------------------------------------------------
function showToast(message, type = 'info') {
    const toast = document.getElementById('toast-notification');
    toast.textContent = message;
    toast.className = `toast-notification show ${type}`;

    setTimeout(() => {
        toast.className = 'toast-notification';
    }, 3500);
}

// -------------------------------------------------------------
// UNIVERSAL MODAL ENGINE
// -------------------------------------------------------------
let _modalAction = null;
let _modalCloseAction = null;

/**
 * showModal({ type, icon, title, subtitle, details, confirmLabel, confirmIcon, hideCancel, onConfirm, onClose })
 * type: 'success' | 'danger' | 'warning' | 'info'
 * details: array of { label, value, highlight? }
 */
function showModal({ type = 'info', icon = 'fa-circle-question', title = 'Are you sure?',
    subtitle = '', details = [], confirmLabel = 'Confirm',
    confirmIcon = 'fa-check', hideCancel = false, onConfirm, onClose }) {

    _modalAction = onConfirm;
    _modalCloseAction = onClose || null;

    // Set card type class for themed accent styling
    const card = document.getElementById('modal-card');
    if (card) {
        card.className = `modal-card glass-card type-${type}`;
    }

    // Set icon badge
    const badge = document.getElementById('modal-icon-badge');
    badge.className = `modal-icon-badge type-${type}`;
    document.getElementById('modal-icon').className = `fa-solid ${icon}`;

    // Set text
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-subtitle').textContent = subtitle;

    // Build detail rows
    const box = document.getElementById('modal-detail-box');
    box.innerHTML = details.map(d => `
        <div class="modal-detail-row">
            <span class="detail-label">${d.label}</span>
            <span class="detail-value${d.highlight ? ' highlight' : ''}">${d.value}</span>
        </div>`).join('');

    // Show or hide Cancel button (hidden on post-action result cards)
    const cancelBtn = document.getElementById('modal-cancel-btn');
    if (cancelBtn) {
        if (hideCancel) {
            cancelBtn.classList.add('hidden');
        } else {
            cancelBtn.classList.remove('hidden');
        }
    }

    // Style confirm button
    const confirmBtn = document.getElementById('modal-confirm-btn');
    confirmBtn.className = `btn modal-btn type-${type}`;
    document.getElementById('modal-confirm-icon').className = `fa-solid ${confirmIcon}`;
    document.getElementById('modal-confirm-label').textContent = confirmLabel;

    // Show overlay
    document.getElementById('confirm-modal-overlay').classList.remove('hidden');
}

function closeConfirmModal() {
    const closeAction = _modalCloseAction;
    _modalAction = null;
    _modalCloseAction = null;
    document.getElementById('confirm-modal-overlay').classList.add('hidden');
    if (typeof closeAction === 'function') closeAction();
}

function runModalAction() {
    const action = _modalAction;
    _modalAction = null;
    _modalCloseAction = null;
    document.getElementById('confirm-modal-overlay').classList.add('hidden');
    if (typeof action === 'function') action();
}

function handleModalOverlayClick(e) {
    // Close if clicking the backdrop (not the card itself)
    if (e.target === document.getElementById('confirm-modal-overlay')) {
        closeConfirmModal();
    }
}

async function apiRequest(endpoint, options = {}) {
    const defaultHeaders = {
        'Content-Type': 'application/json',
    };

    const config = {
        ...options,
        headers: {
            ...defaultHeaders,
            ...options.headers
        }
    };

    try {
        const response = await fetch(`${BASE_URL}${endpoint}`, config);

        // Always try to parse JSON regardless of content-type
        let data = null;
        const text = await response.text();
        if (text) {
            try {
                data = JSON.parse(text);
            } catch (parseErr) {
                console.warn('JSON parse failed for response from', endpoint, parseErr);
            }
        }

        if (!response.ok) {
            let errMsg = `Server error ${response.status}`;
            if (data && data.detail) {
                // FastAPI returns detail as a string (4xx errors) or array (422 validation)
                if (typeof data.detail === 'string') {
                    errMsg = data.detail;
                } else if (Array.isArray(data.detail)) {
                    // 422 validation error — extract field + message from each item
                    errMsg = data.detail
                        .map(e => {
                            const field = e.loc ? e.loc[e.loc.length - 1] : 'field';
                            return `${field}: ${e.msg}`;
                        })
                        .join(', ');
                }
            }
            throw new Error(errMsg);
        }
        return data;
    } catch (error) {
        if (error.name === 'TypeError') {
            console.error('Network error — server may be down:', error);
            throw new Error('Cannot connect to server. Please make sure the backend is running.');
        }
        console.error(`API Error on ${endpoint}:`, error);
        throw error;
    }
}

// Theme Switcher
function changeTheme(themeName) {
    if (themeName === 'light') {
        document.body.className = 'light-theme';
    } else {
        document.body.className = 'dark-theme';
    }
    const mobileThemeIcon = document.getElementById('mobile-theme-icon');
    if (mobileThemeIcon) {
        mobileThemeIcon.className = themeName === 'light' ? 'fa-solid fa-moon' : 'fa-solid fa-sun';
    }
    const sidebarThemeIcon = document.getElementById('sidebar-theme-icon');
    const sidebarThemeBtn = document.getElementById('sidebar-theme-toggle-btn');
    if (sidebarThemeIcon) {
        if (themeName === 'light') {
            sidebarThemeIcon.className = 'fa-solid fa-moon';
            if (sidebarThemeBtn) {
                sidebarThemeBtn.title = 'Switch to Dark Mode';
                sidebarThemeBtn.setAttribute('aria-label', 'Switch to Dark Mode');
            }
        } else {
            sidebarThemeIcon.className = 'fa-solid fa-sun';
            if (sidebarThemeBtn) {
                sidebarThemeBtn.title = 'Switch to Light Mode';
                sidebarThemeBtn.setAttribute('aria-label', 'Switch to Light Mode');
            }
        }
    }
    localStorage.setItem('preferredTheme', themeName);
}

function toggleTheme() {
    const isLight = document.body.classList.contains('light-theme');
    changeTheme(isLight ? 'dark' : 'light');
}

// Mobile Navigation Drawer Controls
function toggleMobileNav() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    const icon = document.getElementById('mobile-menu-icon');
    if (!sidebar) return;

    const isOpen = sidebar.classList.contains('mobile-open');
    if (isOpen) {
        closeMobileNav();
    } else {
        sidebar.classList.add('mobile-open');
        if (backdrop) backdrop.classList.remove('hidden');
        if (icon) {
            icon.classList.remove('fa-bars');
            icon.classList.add('fa-xmark');
        }
    }
}

function closeMobileNav() {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    const icon = document.getElementById('mobile-menu-icon');
    if (sidebar) sidebar.classList.remove('mobile-open');
    if (backdrop) backdrop.classList.add('hidden');
    if (icon) {
        icon.classList.remove('fa-xmark');
        icon.classList.add('fa-bars');
    }
}

// -------------------------------------------------------------
// DEVICE ACCESS GUARD (DESKTOP ONLY FOR ADMIN)
// -------------------------------------------------------------
function isMobileOrTablet() {
    const ua = navigator.userAgent || '';
    const isMobileOrTabletUA = /Android|webOS|iPhone|iPod|BlackBerry|IEMobile|Opera Mini|iPad|Tablet|PlayBook|Silk/i.test(ua) ||
        (/Macintosh/i.test(ua) && navigator.maxTouchPoints && navigator.maxTouchPoints > 1);
    return window.innerWidth <= 1024 || isMobileOrTabletUA;
}

function enforceDeviceAdminRestrictions() {
    const restricted = isMobileOrTablet();
    if (document.body) {
        document.body.classList.toggle('mobile-tablet-device', restricted);
    }

    const adminNav = document.getElementById('nav-btn-admin');
    const mobileAdminNav = document.getElementById('mobile-nav-admin');
    const canAccessAdmin = !restricted && state.currentUser && state.currentUser.role === 'admin';

    if (adminNav) adminNav.classList.toggle('hidden-admin', !canAccessAdmin);
    if (mobileAdminNav) mobileAdminNav.classList.toggle('hidden-admin', !canAccessAdmin);

    if (restricted) {
        switchAuthTab('user');
        if (state.activeView === 'admin') {
            if (localStorage.getItem('activeView') === 'admin') {
                localStorage.setItem('activeView', 'catalog');
            }
            showView('catalog');
        }
    }
}

// -------------------------------------------------------------
// AUTHENTICATION INTERFACES
// -------------------------------------------------------------
function switchAuthTab(portal) {
    if (portal === 'admin' && isMobileOrTablet()) {
        portal = 'user';
    }

    const tabUser = document.getElementById('tab-btn-user');
    const tabAdmin = document.getElementById('tab-btn-admin');
    const portalUser = document.getElementById('portal-user');
    const portalAdmin = document.getElementById('portal-admin');

    if (portal === 'user') {
        if (tabUser) tabUser.classList.add('active');
        if (tabAdmin) tabAdmin.classList.remove('active');
        if (portalUser) portalUser.classList.add('active');
        if (portalAdmin) portalAdmin.classList.remove('active');
    } else {
        if (tabAdmin) tabAdmin.classList.add('active');
        if (tabUser) tabUser.classList.remove('active');
        if (portalAdmin) portalAdmin.classList.add('active');
        if (portalUser) portalUser.classList.remove('active');
    }
}

function toggleUserAuthMode(mode) {
    const signinFrame = document.getElementById('user-signin-frame');
    const registerFrame = document.getElementById('user-register-frame');

    if (mode === 'login') {
        signinFrame.classList.add('active');
        registerFrame.classList.remove('active');
    } else {
        registerFrame.classList.add('active');
        signinFrame.classList.remove('active');
    }
}

// SIGN IN & SIGN UP ACTIONS
async function handleUserSignIn(e) {
    e.preventDefault();
    const nameInput = document.getElementById('user-login-name').value.trim();
    const passInput = document.getElementById('user-login-pass').value.trim();

    try {
        const result = await apiRequest('/users/login', {
            method: 'POST',
            body: JSON.stringify({ username: nameInput, password: passInput })
        });

        state.currentUser = {
            id: result.id,
            username: result.username,
            role: 'user'
        };
        localStorage.setItem('currentUser', JSON.stringify(state.currentUser));

        onLoginSuccess();
        showToast(result.message || `Welcome back, ${result.username}!`, 'success');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function handleUserSignUp(e) {
    e.preventDefault();
    const nameInput = document.getElementById('user-reg-name').value.trim();
    const passInput = document.getElementById('user-reg-pass').value.trim();

    try {
        const result = await apiRequest('/users/register', {
            method: 'POST',
            body: JSON.stringify({ username: nameInput, password: passInput })
        });

        // Auto sign-in
        state.currentUser = {
            id: result.id,
            username: result.username,
            role: 'user'
        };
        localStorage.setItem('currentUser', JSON.stringify(state.currentUser));

        onLoginSuccess();
        showToast(`Account created successfully! Welcome, ${result.username}!`, 'success');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function handleAdminSignIn(e) {
    e.preventDefault();
    if (isMobileOrTablet()) {
        switchAuthTab('user');
        showToast('Admin Portal is only accessible on desktop devices.', 'error');
        return;
    }

    const nameInput = document.getElementById('admin-login-name').value.trim();
    const passInput = document.getElementById('admin-login-pass').value.trim();

    try {
        const result = await apiRequest('/admins/login', {
            method: 'POST',
            body: JSON.stringify({ username: nameInput, password: passInput })
        });

        state.currentUser = {
            id: 'admin_sys',
            username: result.username,
            role: 'admin'
        };
        localStorage.setItem('currentUser', JSON.stringify(state.currentUser));

        onLoginSuccess();
        showToast(result.message || 'Logged in as Admin!', 'success');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function onLoginSuccess() {
    // Hide login screen
    document.getElementById('auth-overlay').classList.add('hidden');

    // Show main app layout FIRST so views can render into a visible container
    document.getElementById('app-layout').classList.remove('hidden');

    // Configure session UI cards
    document.getElementById('session-username').textContent = state.currentUser.username;
    document.getElementById('session-role').textContent = `Role: ${state.currentUser.role.toUpperCase()}`;

    // Hide/show admin panel buttons based on role & desktop device
    const canAccessAdmin = state.currentUser.role === 'admin' && !isMobileOrTablet();
    const adminNav = document.getElementById('nav-btn-admin');
    const mobileAdminNav = document.getElementById('mobile-nav-admin');
    if (canAccessAdmin) {
        if (adminNav) adminNav.classList.remove('hidden-admin');
        if (mobileAdminNav) mobileAdminNav.classList.remove('hidden-admin');
    } else {
        if (adminNav) adminNav.classList.add('hidden-admin');
        if (mobileAdminNav) mobileAdminNav.classList.add('hidden-admin');
    }

    // Restore active view or navigate to default
    const savedView = localStorage.getItem('activeView');
    if (savedView) {
        if (savedView === 'admin' && !canAccessAdmin) {
            showView('catalog');
        } else if (savedView === 'booking') {
            const savedMovieId = localStorage.getItem('selectedMovieId');
            if (savedMovieId) {
                startBooking(savedMovieId);
            } else {
                showView('catalog');
            }
        } else if (savedView === 'cancel-booking') {
            showView('bookings');
        } else {
            showView(savedView);
        }
    } else {
        if (canAccessAdmin) {
            showView('admin');
        } else {
            showView('catalog');
        }
    }
}

function handleLogout() {
    showModal({
        type: 'warning',
        icon: 'fa-right-from-bracket',
        title: 'Log Out?',
        subtitle: 'You will be returned to the login screen.',
        confirmLabel: 'Log Out',
        confirmIcon: 'fa-right-from-bracket',
        onConfirm: () => {
            state.currentUser = null;
            localStorage.removeItem('currentUser');
            localStorage.removeItem('activeView');
            localStorage.removeItem('selectedMovieId');
            localStorage.removeItem('selectedShowtimeId');

            document.getElementById('app-layout').classList.add('hidden');
            document.getElementById('auth-overlay').classList.remove('hidden');

            document.getElementById('user-login-name').value = '';
            document.getElementById('user-login-pass').value = '';
            document.getElementById('user-reg-name').value = '';
            document.getElementById('user-reg-pass').value = '';
            document.getElementById('admin-login-name').value = '';
            document.getElementById('admin-login-pass').value = '';

            toggleUserAuthMode('login');
            switchAuthTab('user');
            showToast('Logged out successfully.', 'info');
        }
    });
}

// -------------------------------------------------------------
// SINGLE PAGE VIEW CONTROLLER
// -------------------------------------------------------------
function showView(viewName) {
    // Role & device guard — users and mobile/tablet devices cannot access admin view
    if (viewName === 'admin') {
        if (!state.currentUser || state.currentUser.role !== 'admin') {
            showToast('Access denied: Admin only.', 'error');
            showView('catalog');
            return;
        }
        if (isMobileOrTablet()) {
            showToast('Admin panel is not accessible on mobile or tablet devices.', 'error');
            showView('catalog');
            return;
        }
    }

    // Reset window scroll position so switching views always starts cleanly at the top
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });

    // Close mobile drawer on navigation
    closeMobileNav();

    state.activeView = viewName;
    localStorage.setItem('activeView', viewName);

    // Hide mobile sticky action bars unless on active booking/cancellation view with selections
    if (viewName !== 'booking') {
        const mobileBar = document.getElementById('mobile-sticky-booking-bar');
        if (mobileBar) mobileBar.classList.add('hidden');
    }
    if (viewName !== 'cancel-booking') {
        const mobileCancelBar = document.getElementById('mobile-sticky-cancel-bar');
        if (mobileCancelBar) mobileCancelBar.classList.add('hidden');
    }

    // Toggle active classes in HTML
    document.querySelectorAll('.app-view').forEach(view => {
        view.classList.remove('active');
    });
    const targetView = document.getElementById(`view-${viewName}`);
    if (targetView) targetView.classList.add('active');

    // Highlight sidebar active item
    document.querySelectorAll('.nav-item').forEach(btn => {
        btn.classList.remove('active');
    });

    if (viewName === 'catalog') {
        const btn = document.getElementById('nav-btn-movies');
        if (btn) btn.classList.add('active');
        loadCatalog();
    } else if (viewName === 'bookings') {
        const btn = document.getElementById('nav-btn-bookings');
        if (btn) btn.classList.add('active');
        loadBookings();
    } else if (viewName === 'admin') {
        const btn = document.getElementById('nav-btn-admin');
        if (btn) btn.classList.add('active');
        loadAdminPanel();
    }
}

// -------------------------------------------------------------
// VIEW 1: MOVIES CATALOG VIEW RENDERING
// -------------------------------------------------------------
async function loadCatalog() {
    loadCarouselImages();
    const grid = document.getElementById('movies-grid');
    grid.innerHTML = '<p class="subtitle text-center">Loading movies catalog...</p>';

    try {
        const movies = await apiRequest('/movies');
        state.movies = movies;

        // Sort movies by favorite genre based on previous bookings
        if (state.currentUser && state.currentUser.role === 'user') {
            try {
                const bookings = await apiRequest(`/bookings?user_id=${state.currentUser.id}`);
                if (bookings.length > 0) {
                    const genreCounts = {};
                    bookings.forEach(b => {
                        const m = movies.find(movie => movie.id === b.movie_id);
                        if (m && m.genre) {
                            const genres = m.genre.split(' ');
                            genres.forEach(g => {
                                genreCounts[g] = (genreCounts[g] || 0) + 1;
                            });
                        }
                    });

                    const sortedGenres = Object.keys(genreCounts).sort((a, b) => genreCounts[b] - genreCounts[a]);

                    if (sortedGenres.length > 0) {
                        const topGenres = sortedGenres.slice(0, 2); // Use top 2 genres

                        movies.sort((a, b) => {
                            const aScore = (a.genre || '').split(' ').filter(g => topGenres.includes(g)).length;
                            const bScore = (b.genre || '').split(' ').filter(g => topGenres.includes(g)).length;
                            return bScore - aScore;
                        });
                    }
                }
            } catch (err) {
                console.warn('Could not fetch bookings to sort catalog', err);
            }
        }

        if (movies.length === 0) {
            grid.innerHTML = `
                <div class="text-center w-full" style="grid-column: 1 / -1; padding: 60px 0;">
                    <p class="subtitle" style="font-size: 16px; margin-bottom: 20px;">No movies are currently showing.</p>
                    ${state.currentUser && state.currentUser.role === 'admin' && !isMobileOrTablet() ? '<button class="btn btn-primary" onclick="showView(\'admin\')">Go Add Movies</button>' : ''}
                </div>
            `;
            return;
        }

        grid.innerHTML = '';
        movies.forEach(movie => {
            const card = document.createElement('div');
            card.className = 'movie-card glass-card';

            // Build poster image HTML
            const posterHTML = movie.image_url
                ? `<div class="movie-poster-wrap">
                       <img src="${escapeHTML(movie.image_url)}" alt="${escapeHTML(movie.name)} poster" class="movie-poster" onerror="this.parentElement.style.display='none'">
                   </div>`
                : `<div class="movie-poster-placeholder">
                       <i class="fa-solid fa-film fa-3x"></i>
                   </div>`;

            const ratingVal = movie.age_rating || 'U';
            let badgeColorClass = 'badge-u';
            if (ratingVal === 'A' || ratingVal === '18+') badgeColorClass = 'badge-a';
            else if (ratingVal === 'UA' || ratingVal === 'PG') badgeColorClass = 'badge-ua';

            // Build screen display string: "AUDI number | FORMAT"
            let audiStr = (movie.screen_no || 'AUDI 1').trim();
            if (/^\d+$/.test(audiStr)) {
                audiStr = `AUDI ${audiStr}`;
            } else if (/^Screen\s+(\d+)$/i.test(audiStr)) {
                const match = audiStr.match(/^Screen\s+(\d+)$/i);
                audiStr = `AUDI ${match[1]}`;
            }

            const formatStr = (movie.screening_format || '2D').trim();
            let screenDisplay = '';
            if (audiStr.includes('|')) {
                screenDisplay = audiStr;
            } else {
                screenDisplay = `${audiStr} | ${formatStr}`;
            }

            // Build genre chips
            const rawGenre = (movie.genre || 'Action').trim();
            const genreChips = rawGenre.split(/[,/|]+|\s{2,}/).map(g => g.trim()).filter(Boolean);
            const genreChipsHTML = (genreChips.length > 0 ? genreChips : [rawGenre])
                .map(g => `<span class="movie-genre-chip">${escapeHTML(g)}</span>`)
                .join('');

            card.innerHTML = `
                <div class="card-top-accent"></div>
                ${posterHTML}
                <div class="movie-card-body">
                    <div class="movie-card-header">
                        <h3 class="movie-title" title="${escapeHTML(movie.name)}">${escapeHTML(movie.name)}</h3>
                        <span class="badge-rating ${badgeColorClass}">${escapeHTML(ratingVal)}</span>
                    </div>

                    <div class="movie-genres-row">
                        ${genreChipsHTML}
                    </div>

                    <div class="movie-info-grid">
                        <div class="movie-info-col left-col">
                            <div class="info-cell">
                                <span class="info-label"><i class="fa-solid fa-tv"></i> Screen:</span>
                                <span class="info-value highlight-screen">${escapeHTML(screenDisplay)}</span>
                            </div>
                            <div class="info-cell">
                                <span class="info-label"><i class="fa-solid fa-clock"></i> Duration:</span>
                                <span class="info-value">${escapeHTML(movie.duration || '2h 30m')}</span>
                            </div>
                        </div>
                        <div class="movie-info-col right-col">
                            <div class="info-cell">
                                <span class="info-label"><i class="fa-solid fa-language"></i> Language:</span>
                                <span class="info-value">${escapeHTML(movie.language)}</span>
                            </div>
                            <div class="info-cell">
                                <span class="info-label"><i class="fa-solid fa-ticket"></i> Ticket Price:</span>
                                <span class="info-value price-tag">₹${movie.price}</span>
                            </div>
                        </div>
                    </div>

                    <button class="btn btn-primary btn-block btn-book-tickets" onclick="startBooking('${movie.id}')">
                        <i class="fa-solid fa-ticket"></i> Book Tickets
                    </button>
                </div>
            `;
            grid.appendChild(card);
        });
    } catch (err) {
        showToast('Error loading movies: ' + err.message, 'error');
        grid.innerHTML = '<p class="subtitle text-center highlight">Failed to load movie catalog. Database issue.</p>';
    }
}

// -------------------------------------------------------------
// VIEW 2: INTERACTIVE SEAT BOOKING
// -------------------------------------------------------------
async function startBooking(movieId) {
    try {
        const movie = await apiRequest(`/movies/${movieId}`);
        
        // Age Restriction Check
        const rating = movie.age_rating || 'U';
        if (rating === 'A' || rating === '18+') {
            state.pendingBookingMovieId = movieId;
            document.getElementById('age-warning-modal-overlay').classList.remove('hidden');
            return;
        }
        
        await proceedWithBooking(movie);
    } catch (err) {
        showToast('Error initializing booking details: ' + err.message, 'error');
    }
}

async function proceedWithBooking(movie) {
    try {
        state.selectedMovie = movie;
        state.selectedSeats = [];
        state.selectedShowtimeId = null;
        state.showtimes = [];
        localStorage.setItem('selectedMovieId', movie.id);

        // Show Booking Page
        showView('booking');

        // Load Receipt Details
        const bookingTitleText = document.getElementById('booking-movie-title-text');
        if (bookingTitleText) {
            bookingTitleText.textContent = `Select Seats for ${movie.name}`;
        } else {
            document.getElementById('booking-movie-title').textContent = `Select Seats for ${movie.name}`;
        }
        document.getElementById('summary-movie-name').textContent = movie.name;
        document.getElementById('summary-movie-lang').textContent = movie.language;
        const audiSummary = (movie.screen_no || 'AUDI 1').trim();
        const fmtSummary = (movie.screening_format || '').trim();
        const screenSummaryDisplay = (fmtSummary && !audiSummary.includes('|')) ? `${audiSummary} | ${fmtSummary}` : audiSummary;
        document.getElementById('summary-movie-screen').textContent = screenSummaryDisplay;
        document.getElementById('summary-movie-price').textContent = `₹${movie.price}`;
        document.getElementById('summary-movie-date').textContent = 'N/A';
        document.getElementById('summary-movie-time').textContent = 'N/A';

        updateReceiptDisplay();

        // Load Showtimes Map from API
        const showtimes = await apiRequest(`/movies/${movie.id}/showtimes`);
        state.showtimes = showtimes;
        renderShowtimes(showtimes);

        // Display placeholder in the seat selector until showtime is selected
        document.getElementById('seat-layout-grid').innerHTML = `
            <div class="text-center w-full" style="grid-column: 1 / -1; padding: 40px 0;">
                <p class="subtitle showtime-empty-msg"><i class="fa-solid fa-circle-info"></i> Please select a showtime above to view available seats.</p>
            </div>
        `;

        renderRecommendations(movie.recommendations || []);
    } catch (err) {
        showToast('Error loading showtimes: ' + err.message, 'error');
    }
}

function confirmAgeWarning() {
    document.getElementById('age-warning-modal-overlay').classList.add('hidden');
    if (state.pendingBookingMovieId) {
        const movieId = state.pendingBookingMovieId;
        state.pendingBookingMovieId = null;
        apiRequest(`/movies/${movieId}`).then(movie => {
            proceedWithBooking(movie);
        }).catch(err => {
            showToast('Error: ' + err.message, 'error');
        });
    }
}

function closeAgeWarningModal() {
    document.getElementById('age-warning-modal-overlay').classList.add('hidden');
    state.pendingBookingMovieId = null;
    showView('catalog');
}

function handleAgeWarningOverlayClick(event) {
    if (event.target.id === 'age-warning-modal-overlay') {
        closeAgeWarningModal();
    }
}

function showDisclaimerModal() {
    const modal = document.getElementById('disclaimer-modal-overlay');
    if (modal) modal.classList.remove('hidden');
}

function closeDisclaimerModal() {
    const modal = document.getElementById('disclaimer-modal-overlay');
    if (modal) modal.classList.add('hidden');
}

function handleDisclaimerOverlayClick(event) {
    if (event.target.id === 'disclaimer-modal-overlay') {
        closeDisclaimerModal();
    }
}

function renderShowtimes(showtimes) {
    const container = document.getElementById('showtimes-list');
    container.innerHTML = '';

    if (showtimes.length === 0) {
        container.innerHTML = '<p class="showtime-empty-msg"><i class="fa-solid fa-triangle-exclamation"></i> No showtimes scheduled for this movie.</p>';
        return;
    }

    showtimes.forEach(st => {
        const pill = document.createElement('div');
        pill.className = 'showtime-pill';
        pill.dataset.id = st.id;

        // Format the date if it's YYYY-MM-DD
        let displayDate = st.show_date;
        try {
            const dateObj = new Date(st.show_date);
            if (!isNaN(dateObj.getTime())) {
                displayDate = dateObj.toLocaleDateString(undefined, { month: 'short', day: 'numeric', weekday: 'short' });
            }
        } catch (e) {}

        pill.innerHTML = `
            <span class="showtime-date">${displayDate}</span>
            <span class="showtime-time">${st.show_time}</span>
        `;
        pill.onclick = () => selectShowtime(st.id);
        container.appendChild(pill);
    });
}

async function selectShowtime(showtimeId) {
    try {
        state.selectedShowtimeId = showtimeId;
        state.selectedSeats = [];
        updateReceiptDisplay();

        // Highlight active pill
        document.querySelectorAll('.showtime-pill').forEach(pill => {
            if (parseInt(pill.dataset.id) === showtimeId) {
                pill.classList.add('active');
            } else {
                pill.classList.remove('active');
            }
        });

        // Update summary Date and Time
        const selectedSt = state.showtimes.find(st => st.id === showtimeId);
        if (selectedSt) {
            document.getElementById('summary-movie-date').textContent = selectedSt.show_date;
            document.getElementById('summary-movie-time').textContent = selectedSt.show_time;
        }

        // Load Seat Map for the showtime
        const gridContainer = document.getElementById('seat-layout-grid');
        gridContainer.innerHTML = '<p class="subtitle text-center">Loading seat map...</p>';

        const seatData = await apiRequest(`/showtimes/${showtimeId}/seats`);
        state.bookedSeats = seatData.seats; // seat_no -> boolean (true: booked, false: available)
        const blockedSet = new Set(Array.isArray(seatData.blocked_seats) ? seatData.blocked_seats : []);

        // Fetch bookings to know who booked what (for color-coding)
        const allBookings = await apiRequest('/bookings');
        const userSeatMappings = {};
        allBookings.forEach(booking => {
            if (booking.showtime_id === showtimeId) {
                userSeatMappings[booking.seat_no] = booking.user_id || 'Anonymous';
            }
        });

        const seatStatesMap = {};
        for (const seatNo in state.bookedSeats) {
            const isBooked = state.bookedSeats[seatNo];
            if (isBooked) {
                seatStatesMap[seatNo] = userSeatMappings[seatNo] || 'Anonymous';
            } else if (blockedSet.has(seatNo)) {
                seatStatesMap[seatNo] = 'BLOCKED_BY_ADMIN';
            } else {
                seatStatesMap[seatNo] = null;
            }
        }

        renderSeatGrid(state.selectedMovie.seats_available, seatStatesMap);

        // On mobile, gently scroll to the screen & seat layout
        if (window.innerWidth <= 768) {
            const screenEl = document.querySelector('#view-booking .cinema-screen-container');
            if (screenEl) {
                setTimeout(() => {
                    screenEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }, 80);
            }
        }
    } catch (err) {
        showToast('Error loading seats: ' + err.message, 'error');
    }
}

// Helper: generate row letters (A..Z, AA..AZ, etc.) matching backend
function getRowLetter(rowIndex) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (rowIndex < alphabet.length) {
        return alphabet[rowIndex];
    }
    const first = alphabet[Math.floor(rowIndex / alphabet.length) - 1];
    const second = alphabet[rowIndex % alphabet.length];
    return `${first}${second}`;
}

// Helper: build an interactive seat button
function createSeatButton(seatNo, seatNum, bookedById, isElite = false) {
    const seatBtn = document.createElement('button');
    seatBtn.className = 'seat';
    seatBtn.textContent = seatNum;
    seatBtn.dataset.seatNo = seatNo;

    if (isElite) {
        seatBtn.classList.add('seat-elite');
    }

    const isBooked = bookedById !== null && bookedById !== undefined;
    const isBookedByMe = isBooked && state.currentUser && (bookedById === state.currentUser.id);

    if (bookedById === 'BLOCKED_BY_ADMIN') {
        // Hide internal blocking from customers — display identically as a booked place
        seatBtn.classList.add('booked');
        seatBtn.textContent = '✕';
        seatBtn.title = `Seat ${seatNo} (Booked)`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, occupied`);
        seatBtn.disabled = true;
    } else if (isBooked) {
        if (isBookedByMe) {
            seatBtn.classList.add('your-booking');
            seatBtn.title = `Seat ${seatNo} (Your Reservation)`;
            seatBtn.setAttribute('aria-label', `Seat ${seatNo}, booked by you`);
        } else {
            seatBtn.classList.add('booked');
            seatBtn.textContent = '✕';
            seatBtn.title = `Seat ${seatNo} (Booked)`;
            seatBtn.setAttribute('aria-label', `Seat ${seatNo}, occupied`);
            seatBtn.disabled = true;
        }
    } else {
        if (state.selectedSeats.includes(seatNo)) {
            seatBtn.classList.add('selected');
        }
        const seatPrice = getSeatPrice(seatNo, state.selectedMovie);
        const priceLabel = seatPrice ? ` - ₹${seatPrice}` : '';
        seatBtn.title = isElite ? `Seat ${seatNo} (Elite / Premium Front Row${priceLabel})` : `Seat ${seatNo} (Available${priceLabel})`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, available`);
        seatBtn.onclick = () => selectSeat(seatNo, seatBtn);
    }

    return seatBtn;
}

function getNormalizedTotalSeats(totalSeats, movie = state.selectedMovie) {
    totalSeats = parseInt(totalSeats, 10) || 0;
    if (totalSeats <= 0) return 0;
    const isStrict = isStrictImaxTypeFormat(movie);
    if (isStrict && totalSeats <= 100) totalSeats = 144;
    const isPremium = isImaxTypeFormat(movie, totalSeats);
    if (totalSeats > 100 || isPremium) {
        if (movie && !isPremium) {
            // Normal wide & lengthy (2D, 3D, ScreenX > 100): Row A = 20, Rows B-Z = 16/row (4-8-4), max 420
            if (totalSeats <= 20) return 20;
            if (totalSeats >= 420) return 420;
            const rem = (totalSeats - 20) % 16;
            if (rem === 0) return totalSeats;
            return Math.min(420, totalSeats + (16 - rem));
        }
        // IMAX / 4DX (>100) / Dolby Cinema / P[XL]: Row A (24 seats), Rows B-R (20 seats each), max 364 seats
        if (totalSeats <= 24) return 24;
        if (totalSeats >= 364) return 364;
        const remaining = totalSeats - 24;
        const rem = remaining % 20;
        if (rem === 0) return totalSeats;
        return Math.min(364, totalSeats + (20 - rem));
    } else {
        // Compact vertical layout (<= 100 seats): 10 seats per row
        const rem = totalSeats % 10;
        if (rem === 0) return totalSeats;
        return totalSeats + (10 - rem);
    }
}

function isStrictImaxTypeFormat(movie) {
    if (!movie) return false;
    const fmt = (movie.screening_format || '').toUpperCase();
    const scr = (movie.screen_no || '').toUpperCase();
    return ['IMAX', 'DOLBY', 'P[XL]', 'PXL'].some(k => fmt.includes(k) || scr.includes(k));
}

function is4dxFormat(movie) {
    if (!movie) return false;
    const fmt = (movie.screening_format || '').toUpperCase();
    const scr = (movie.screen_no || '').toUpperCase();
    return fmt.includes('4DX') || scr.includes('4DX');
}

function isImaxTypeFormat(movie, seatsOverride = null) {
    if (!movie) return false;
    if (isStrictImaxTypeFormat(movie)) return true;
    if (is4dxFormat(movie)) {
        const raw = seatsOverride !== null ? seatsOverride : movie.seats_available;
        const num = parseInt(raw, 10);
        // 4DX uses IMAX layout when > 100 seats, and normal compact layout when <= 100
        return isNaN(num) ? true : num > 100;
    }
    return false;
}

function isNormal2D3DFormat(movie) {
    if (!movie || isImaxTypeFormat(movie)) return false;
    const fmt = (movie.screening_format || '2D').trim().toUpperCase();
    return fmt === '2D' || fmt === '3D';
}

function getSeatPrice(seatNo, movie = state.selectedMovie) {
    if (!movie) return 0;
    const basePrice = Number(movie.price) || 0;
    if (!isNormal2D3DFormat(movie)) return basePrice;

    const normSeats = getNormalizedTotalSeats(movie.seats_available, movie);
    if (normSeats <= 100) return basePrice;

    const remaining = Math.max(0, normSeats - 20);
    const remainingRows = remaining > 0 ? Math.ceil(remaining / 16) : 0;
    const totalRows = Math.min(1 + remainingRows, 26);
    if (totalRows <= 5) return basePrice;

    const match = String(seatNo || '').trim().toUpperCase().match(/^([A-Z]+)/);
    if (!match || match[1].length !== 1) return basePrice;

    const rowIdx = match[1].charCodeAt(0) - 65;
    if (rowIdx >= totalRows - 2) {
        return 60;
    }
    return basePrice;
}

function calculateSeatsTotal(seats, movie = state.selectedMovie) {
    if (!Array.isArray(seats) || seats.length === 0) return 0;
    return seats.reduce((sum, s) => sum + getSeatPrice(s, movie), 0);
}

function buildCinemaSeatGrid(gridContainer, screenTop, screenBottom, totalSeats, seatStatesMap, btnFactory, movieObj = state.selectedMovie) {
    const isNormal2D3D = isNormal2D3DFormat(movieObj);
    totalSeats = getNormalizedTotalSeats(totalSeats, movieObj);
    const isPremiumFormat = isImaxTypeFormat(movieObj, totalSeats);
    gridContainer.innerHTML = '';

    const isWide = totalSeats > 100 || isPremiumFormat;

    if (isWide) {
        if (screenTop) screenTop.classList.add('hidden');
        if (screenBottom) screenBottom.classList.remove('hidden');

        // Wide layout (> 100 seats OR IMAX / 4DX / Dolby Cinema / P[XL]):
        // - IMAX/4DX/Dolby/P[XL]: 24 slots -> Row A: 24 | Rows B-R: 20/row (3 left - 14 center - 3 right), capped Row R
        // - Normal (2D / 3D / ScreenX > 100): 20 slots -> Row A: 20 | Rows B-Z: 16/row (4 left - 8 center - 4 right), lengthy up to Row Z
        const totalSlots = isPremiumFormat ? 24 : 20;
        const perRowSeats = isPremiumFormat ? 20 : 16;
        const aisleCols = isPremiumFormat ? [4, 5, 20, 21] : [5, 6, 15, 16];
        const rowASeats = Math.min(totalSlots, totalSeats);
        const remaining = totalSeats - rowASeats;
        const remainingRows = remaining > 0 ? Math.ceil(remaining / perRowSeats) : 0;
        const maxRows = isPremiumFormat ? 18 : 26;
        const totalRows = Math.min(1 + remainingRows, maxRows);

        const isFourSection = isNormal2D3D && totalSeats > 290 && totalRows > 6;
        const upperRows = totalRows - 2;
        const sec2Start = isFourSection ? Math.ceil(upperRows / 3) : -1;
        const sec3Start = isFourSection ? Math.ceil((upperRows * 2) / 3) : -1;
        const imaxWalkwayRow = Math.min(totalRows - 1, Math.floor(totalRows / 2) + 1);
        const basePriceLabel = (movieObj && movieObj.price !== undefined && movieObj.price !== null) ? `₹${movieObj.price}` : 'Standard';

        for (let r = 0; r < totalRows; r++) {
            if (isPremiumFormat && totalRows > 4 && r === imaxWalkwayRow) {
                const walkwayDiv = document.createElement('div');
                walkwayDiv.className = 'seat-walkway-aisle';
                walkwayDiv.innerHTML = `
                    <span class="walkway-line"></span>
                    <span class="walkway-badge"><i class="fa-solid fa-person-walking"></i> WALKWAY AISLE</span>
                    <span class="walkway-line"></span>
                `;
                gridContainer.appendChild(walkwayDiv);
            } else if (isFourSection) {
                if (r === 0) {
                    const sec1Div = document.createElement('div');
                    sec1Div.className = 'seat-tier-divider';
                    sec1Div.innerHTML = `<span><i class="fa-solid fa-crown"></i> SECTION 1 &mdash; ${basePriceLabel}</span>`;
                    gridContainer.appendChild(sec1Div);
                } else if (r === sec2Start) {
                    const sec2Div = document.createElement('div');
                    sec2Div.className = 'seat-tier-divider';
                    sec2Div.innerHTML = `<span><i class="fa-solid fa-chair"></i> SECTION 2 &mdash; ${basePriceLabel}</span>`;
                    gridContainer.appendChild(sec2Div);
                } else if (r === sec3Start) {
                    const sec3Div = document.createElement('div');
                    sec3Div.className = 'seat-tier-divider';
                    sec3Div.innerHTML = `<span><i class="fa-solid fa-couch"></i> SECTION 3 &mdash; ${basePriceLabel}</span>`;
                    gridContainer.appendChild(sec3Div);
                } else if (r === totalRows - 2) {
                    const sec4Div = document.createElement('div');
                    sec4Div.className = 'seat-tier-divider classic-front-tier';
                    sec4Div.innerHTML = `<span><i class="fa-solid fa-ticket"></i> SECTION 4 &bull; CLASSIC / FRONT TIER &mdash; ₹60</span>`;
                    gridContainer.appendChild(sec4Div);
                }
            } else if (!isPremiumFormat && totalRows > 5) {
                if (r === 0 && isNormal2D3D) {
                    const mainDiv = document.createElement('div');
                    mainDiv.className = 'seat-tier-divider';
                    mainDiv.innerHTML = `<span><i class="fa-solid fa-couch"></i> EXECUTIVE / NORMAL TIER &mdash; ${basePriceLabel}</span>`;
                    gridContainer.appendChild(mainDiv);
                } else if (r === totalRows - 2) {
                    const tierDiv = document.createElement('div');
                    tierDiv.className = isNormal2D3D ? 'seat-tier-divider classic-front-tier' : 'seat-tier-divider';
                    tierDiv.innerHTML = isNormal2D3D
                        ? `<span><i class="fa-solid fa-ticket"></i> CLASSIC / FRONT TIER &mdash; ₹60</span>`
                        : `<span><i class="fa-solid fa-ticket"></i> CLASSIC / FRONT TIER</span>`;
                    gridContainer.appendChild(tierDiv);
                }
            }

            const letter = getRowLetter(r);
            const rowDiv = document.createElement('div');
            rowDiv.className = 'seat-row imax-seat-row';

            const leftLabel = document.createElement('span');
            leftLabel.className = 'row-label row-label-left';
            leftLabel.textContent = letter;
            rowDiv.appendChild(leftLabel);

            if (r === 0) {
                for (let col = 1; col <= totalSlots; col++) {
                    if (col <= rowASeats) {
                        const seatNo = `A${col}`;
                        rowDiv.appendChild(btnFactory(seatNo, col, seatStatesMap[seatNo], true));
                    } else {
                        const emptySpacer = document.createElement('div');
                        emptySpacer.className = 'seat-slot-empty';
                        rowDiv.appendChild(emptySpacer);
                    }
                }
            } else {
                const rowSeatsRemaining = (r === totalRows - 1) ? (remaining - (r - 1) * perRowSeats) : perRowSeats;
                let seatCounter = 0;
                for (let col = 1; col <= totalSlots; col++) {
                    if (aisleCols.includes(col)) {
                        const aisleSpacer = document.createElement('div');
                        aisleSpacer.className = 'seat-aisle-spacer';
                        rowDiv.appendChild(aisleSpacer);
                    } else {
                        seatCounter++;
                        if (seatCounter <= rowSeatsRemaining) {
                            const seatNo = `${letter}${seatCounter}`;
                            rowDiv.appendChild(btnFactory(seatNo, seatCounter, seatStatesMap[seatNo], false));
                        } else {
                            const emptySpacer = document.createElement('div');
                            emptySpacer.className = 'seat-slot-empty';
                            rowDiv.appendChild(emptySpacer);
                        }
                    }
                }
            }

            const rightLabel = document.createElement('span');
            rightLabel.className = 'row-label row-label-right';
            rightLabel.textContent = letter;
            rowDiv.appendChild(rightLabel);
            gridContainer.appendChild(rowDiv);
        }
    } else {
        if (screenTop) screenTop.classList.remove('hidden');
        if (screenBottom) screenBottom.classList.add('hidden');

        // Compact Vertical Layout (<= 100 seats for 2D / 3D / ScreenX):
        const cols = 10;
        const totalRows = Math.ceil(totalSeats / cols);

        for (let r = 0; r < totalRows; r++) {
            const letter = getRowLetter(r);
            const rowDiv = document.createElement('div');
            rowDiv.className = 'seat-row standard-seat-row';

            const leftLabel = document.createElement('span');
            leftLabel.className = 'row-label row-label-left';
            leftLabel.textContent = letter;
            rowDiv.appendChild(leftLabel);

            const seatsInThisRow = (r === totalRows - 1) ? (totalSeats - r * cols) : cols;

            for (let c = 0; c < cols; c++) {
                if (c === 5) {
                    const aisleSpacer = document.createElement('div');
                    aisleSpacer.className = 'seat-aisle-spacer';
                    rowDiv.appendChild(aisleSpacer);
                }
                const seatNum = c + 1;
                if (seatNum <= seatsInThisRow) {
                    const seatNo = `${letter}${seatNum}`;
                    rowDiv.appendChild(btnFactory(seatNo, seatNum, seatStatesMap[seatNo], r === 0));
                } else {
                    const emptySpacer = document.createElement('div');
                    emptySpacer.className = 'seat-slot-empty';
                    rowDiv.appendChild(emptySpacer);
                }
            }

            const rightLabel = document.createElement('span');
            rightLabel.className = 'row-label row-label-right';
            rightLabel.textContent = letter;
            rowDiv.appendChild(rightLabel);
            gridContainer.appendChild(rowDiv);
        }
    }
}

function renderSeatGrid(totalSeats, seatStatesMap) {
    buildCinemaSeatGrid(
        document.getElementById('seat-layout-grid'),
        document.getElementById('booking-screen-top'),
        document.getElementById('booking-screen-bottom'),
        totalSeats,
        seatStatesMap,
        createSeatButton
    );
}

function selectSeat(seatNo, element) {
    const idx = state.selectedSeats.indexOf(seatNo);
    if (idx > -1) {
        state.selectedSeats.splice(idx, 1);
        element.classList.remove('selected');
    } else {
        if (state.selectedSeats.length >= 10) {
            showDisclaimerModal();
            return;
        }
        state.selectedSeats.push(seatNo);
        element.classList.add('selected');
    }

    // Sort seats alphabetically
    state.selectedSeats.sort((a, b) => {
        const aRow = a.replace(/[0-9]/g, '');
        const bRow = b.replace(/[0-9]/g, '');
        const aNum = parseInt(a.replace(/^[A-Z]+/, ''), 10);
        const bNum = parseInt(b.replace(/^[A-Z]+/, ''), 10);
        if (aRow !== bRow) return aRow.localeCompare(bRow);
        return aNum - bNum;
    });

    updateReceiptDisplay();
}

function updateReceiptDisplay() {
    const seatsText = state.selectedSeats.length > 0 ? state.selectedSeats.join(', ') : 'None';
    document.getElementById('summary-selected-seats').textContent = `Selected Seats: ${seatsText}`;
    document.getElementById('summary-ticket-count').textContent = `Total Tickets: ${state.selectedSeats.length}`;

    const totalPrice = calculateSeatsTotal(state.selectedSeats, state.selectedMovie);
    document.getElementById('summary-total-price').textContent = `₹${totalPrice}`;

    // Enable/disable confirm button
    const confirmBtn = document.getElementById('confirm-booking-btn');
    if (confirmBtn) {
        confirmBtn.disabled = (state.selectedSeats.length === 0 || !state.selectedShowtimeId);
    }

    // Update Mobile Sticky Booking Bar
    const mobileBar = document.getElementById('mobile-sticky-booking-bar');
    const mobileBarSeats = document.getElementById('mobile-bar-seats');
    const mobileBarTotal = document.getElementById('mobile-bar-total');
    const mobileBarBtn = document.getElementById('mobile-bar-confirm-btn');

    if (mobileBar && mobileBarSeats && mobileBarTotal) {
        if (state.selectedSeats.length > 0 && state.selectedShowtimeId) {
            mobileBarSeats.textContent = `${state.selectedSeats.length} Seat${state.selectedSeats.length > 1 ? 's' : ''} (${seatsText})`;
            mobileBarTotal.textContent = `₹${totalPrice}`;
            mobileBar.classList.remove('hidden');
            if (mobileBarBtn) mobileBarBtn.disabled = false;
        } else {
            mobileBar.classList.add('hidden');
            if (mobileBarBtn) mobileBarBtn.disabled = true;
        }
    }
}

function handleConfirmBooking() {
    if (state.selectedSeats.length === 0 || !state.selectedShowtimeId) return;

    const movie = state.selectedMovie;
    const selectedSt = state.showtimes.find(st => st.id === state.selectedShowtimeId);
    const dateStr = selectedSt ? selectedSt.show_date : 'N/A';
    const timeStr = selectedSt ? selectedSt.show_time : 'N/A';
    const seatsStr = state.selectedSeats.join(', ');
    const price = calculateSeatsTotal(state.selectedSeats, movie);

    showModal({
        type: 'success',
        icon: 'fa-ticket',
        title: 'Confirm Reservation',
        subtitle: 'Review your booking details below.',
        details: [
            { label: 'Movie', value: movie.name },
            { label: 'Language', value: movie.language },
            { label: 'Screen', value: movie.screen_no },
            { label: 'Date', value: dateStr },
            { label: 'Time', value: timeStr },
            { label: 'Seats', value: seatsStr },
            { label: 'Total Price', value: `\u20B9${price}`, highlight: true }
        ],
        confirmLabel: 'Book Now',
        confirmIcon: 'fa-check-circle',
        onConfirm: async () => {
            try {
                await apiRequest(`/showtimes/${state.selectedShowtimeId}/book`, {
                    method: 'POST',
                    body: JSON.stringify({
                        user_name: state.currentUser.username,
                        user_id: state.currentUser.id,
                        seats: state.selectedSeats
                    })
                });
                // Clear selected seats immediately so they cannot be re-submitted or left selected
                state.selectedSeats = [];
                updateReceiptDisplay();
                if (selectedSt) {
                    await selectShowtime(state.selectedShowtimeId);
                }

                // Display prominent Booking Confirmed Card modal (no Cancel button)
                showModal({
                    type: 'success',
                    icon: 'fa-circle-check',
                    title: 'Booking Confirmed!',
                    subtitle: `Your tickets for ${movie.name} have been reserved successfully.`,
                    details: [
                        { label: 'Movie', value: movie.name },
                        { label: 'Format & Screen', value: `${movie.screening_format || '2D'} • ${movie.screen_no}` },
                        { label: 'Showtime', value: `${dateStr} | ${timeStr}` },
                        { label: 'Seats Reserved', value: seatsStr, highlight: true },
                        { label: 'Total Paid', value: `₹${price}`, highlight: true }
                    ],
                    confirmLabel: 'View in My Bookings',
                    confirmIcon: 'fa-ticket',
                    hideCancel: true,
                    onConfirm: () => {
                        showView('bookings');
                    },
                    onClose: () => {
                        showView('bookings');
                    }
                });
            } catch (err) {
                showToast('Booking failed: ' + err.message, 'error');
                if (selectedSt) {
                    selectShowtime(state.selectedShowtimeId);
                } else {
                    startBooking(movie.id);
                }
            }
        }
    });
}

function renderRecommendations(recs) {
    const list = document.getElementById('booking-recommendations');
    list.innerHTML = '';

    if (recs.length === 0) {
        list.innerHTML = '<p class="subtitle text-center" style="font-size:11px;">No similar movies found.</p>';
        return;
    }

    recs.forEach(rec => {
        // Find if movie exists in system to allow instant booking link
        const systemMovie = state.movies.find(m => m.name.toLowerCase() === rec.title.toLowerCase());

        // Skip movies that are not currently in the system
        if (!systemMovie) return;

        const card = document.createElement('div');
        card.className = 'rec-card';

        card.innerHTML = `
            <div class="rec-info">
                <h5>${escapeHTML(rec.title)}</h5>
                <p>${escapeHTML(rec.genres)}</p>
            </div>
            <button class="btn btn-secondary btn-sm" onclick="startBooking('${systemMovie.id}')">Book Now</button>
        `;
        list.appendChild(card);
    });

    // Check again in case all recommendations were filtered out
    if (list.children.length === 0) {
        list.innerHTML = '<p class="subtitle text-center" style="font-size:11px;">No similar movies found.</p>';
    }
}

// -------------------------------------------------------------
// VIEW 3: MY BOOKINGS LIST VIEW
// -------------------------------------------------------------
async function loadBookings() {
    const listContainer = document.getElementById('bookings-list-container');
    listContainer.innerHTML = '<p class="subtitle text-center">Fetching reservations list...</p>';

    try {
        const result = await apiRequest(`/bookings?user_id=${state.currentUser.id}`);

        if (result.length === 0) {
            listContainer.innerHTML = `
                <div class="text-center w-full" style="padding: 60px 0;">
                    <p class="subtitle" style="font-size:16px; margin-bottom:20px;">You have no active cinema bookings yet.</p>
                    <button class="btn btn-primary" onclick="showView('catalog')">View Movies & Book Tickets</button>
                </div>
            `;
            return;
        }

        listContainer.innerHTML = '';

        const activeBookings = result.filter(b => !b.is_expired);
        const pastBookings = result.filter(b => b.is_expired);

        // Group Active Bookings by showtime_id
        const groupedActive = {};
        activeBookings.forEach(booking => {
            const key = booking.showtime_id;
            if (!groupedActive[key]) {
                groupedActive[key] = {
                    showtime_id: booking.showtime_id,
                    movie_id: booking.movie_id,
                    movie_name: booking.movie_name,
                    show_date: booking.show_date,
                    show_time: booking.show_time,
                    seats: [],
                    total_cost: 0,
                };
            }
            groupedActive[key].seats.push(booking.seat_no);
            const fallbackMovie = state.movies.find(m => m.id === booking.movie_id);
            const seatPrice = (booking.price !== undefined && booking.price !== null)
                ? Number(booking.price)
                : getSeatPrice(booking.seat_no, fallbackMovie);
            groupedActive[key].total_cost += seatPrice;
        });

        // Group Past/Expired Bookings by showtime_id
        const groupedPast = {};
        pastBookings.forEach(booking => {
            const key = booking.showtime_id;
            if (!groupedPast[key]) {
                groupedPast[key] = {
                    showtime_id: booking.showtime_id,
                    movie_id: booking.movie_id,
                    movie_name: booking.movie_name,
                    show_date: booking.show_date,
                    show_time: booking.show_time,
                    seats: [],
                    total_cost: 0,
                };
            }
            groupedPast[key].seats.push(booking.seat_no);
            const fallbackMovie = state.movies.find(m => m.id === booking.movie_id);
            const seatPrice = (booking.price !== undefined && booking.price !== null)
                ? Number(booking.price)
                : getSeatPrice(booking.seat_no, fallbackMovie);
            groupedPast[key].total_cost += seatPrice;
        });

        // 1. Render Active Bookings
        const activeList = Object.values(groupedActive);
        if (activeList.length > 0) {
            const activeHeader = document.createElement('div');
            activeHeader.className = 'booking-group-title active-title';
            activeHeader.innerHTML = '<i class="fa-solid fa-ticket"></i> Active Reservations';
            listContainer.appendChild(activeHeader);

            const activeGrid = document.createElement('div');
            activeGrid.className = 'bookings-grid';
            listContainer.appendChild(activeGrid);

            activeList.forEach(booking => {
                const movie = state.movies.find(m => m.id === booking.movie_id) || { name: booking.movie_name, language: 'N/A', screen_no: 'N/A', price: booking.price || 0 };
                const card = document.createElement('div');
                card.className = 'booking-ticket-card glass-panel';
                
                // Sort seats alphabetically
                booking.seats.sort((a, b) => {
                    const aRow = a[0], bRow = b[0];
                    const aNum = parseInt(a.slice(1)), bNum = parseInt(b.slice(1));
                    if (aRow !== bRow) return aRow.localeCompare(bRow);
                    return aNum - bNum;
                });
                
                const seatsStr = booking.seats.join(', ');
                const totalCost = booking.total_cost || calculateSeatsTotal(booking.seats, movie);

                const qrData = `Apex Cinemas Ticket: ${movie.name} | Seats: ${seatsStr} | Date: ${booking.show_date} | Time: ${booking.show_time} | Screen: ${movie.screen_no}`;

                card.innerHTML = `
                    <div class="panel-accent-bar accent-red"></div>
                    <div class="ticket-header">
                        <h4 class="ticket-movie-title">${escapeHTML(movie.name)}</h4>
                        <p class="ticket-language">${escapeHTML(movie.language || 'N/A')}</p>
                    </div>
                    
                    <div class="divider"></div>
                    
                    <div class="movie-receipt-details">
                        <div class="receipt-row">
                            <span class="label">Screen No:</span>
                            <span class="value">${escapeHTML(movie.screen_no)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Show Date:</span>
                            <span class="value">${escapeHTML(booking.show_date)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Show Time:</span>
                            <span class="value">${escapeHTML(booking.show_time)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Reserved Seats:</span>
                            <span class="value highlight-seats">${escapeHTML(seatsStr)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Total Paid:</span>
                            <span class="value highlight-price">₹${totalCost}</span>
                        </div>
                    </div>
                    
                    <div class="divider"></div>
                    
                    <div class="ticket-qr-section">
                        <img src="https://api.qrserver.com/v1/create-qr-code/?size=130x130&data=${encodeURIComponent(qrData)}" alt="Ticket QR Code" class="ticket-qr-img">
                    </div>
                    
                    <div class="ticket-footer-actions">
                        <button class="btn btn-danger btn-block btn-sm" onclick="startCancellation(${booking.showtime_id}, ['${booking.seats.join("','")}'])">
                            <i class="fa-solid fa-circle-xmark"></i> Cancel Booking
                        </button>
                    </div>
                `;
                activeGrid.appendChild(card);
            });
        }

        // 2. Render Past/Expired Bookings
        const pastList = Object.values(groupedPast);
        if (pastList.length > 0) {
            const pastHeader = document.createElement('div');
            pastHeader.className = 'booking-group-title past-title';
            pastHeader.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i> Previous Bookings (Expired after 24 hrs)';
            listContainer.appendChild(pastHeader);

            const pastGrid = document.createElement('div');
            pastGrid.className = 'bookings-grid';
            listContainer.appendChild(pastGrid);

            pastList.forEach(booking => {
                const movie = state.movies.find(m => m.id === booking.movie_id) || { name: booking.movie_name, language: 'N/A', screen_no: 'N/A', price: booking.price || 0 };
                const card = document.createElement('div');
                card.className = 'booking-ticket-card glass-panel expired';
                
                // Sort seats alphabetically
                booking.seats.sort((a, b) => {
                    const aRow = a[0], bRow = b[0];
                    const aNum = parseInt(a.slice(1)), bNum = parseInt(b.slice(1));
                    if (aRow !== bRow) return aRow.localeCompare(bRow);
                    return aNum - bNum;
                });
                
                const seatsStr = booking.seats.join(', ');
                const totalCost = booking.total_cost || calculateSeatsTotal(booking.seats, movie);

                card.innerHTML = `
                    <div class="panel-accent-bar accent-red"></div>
                    <div class="ticket-header">
                        <h4 class="ticket-movie-title">${escapeHTML(movie.name)}</h4>
                        <p class="ticket-language">${escapeHTML(movie.language || 'N/A')}</p>
                    </div>
                    
                    <div class="divider"></div>
                    
                    <div class="movie-receipt-details">
                        <div class="receipt-row">
                            <span class="label">Screen No:</span>
                            <span class="value">${escapeHTML(movie.screen_no)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Show Date:</span>
                            <span class="value">${escapeHTML(booking.show_date)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Show Time:</span>
                            <span class="value">${escapeHTML(booking.show_time)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Reserved Seats:</span>
                            <span class="value">${escapeHTML(seatsStr)}</span>
                        </div>
                        <div class="receipt-row">
                            <span class="label">Total Paid:</span>
                            <span class="value">₹${totalCost}</span>
                        </div>
                    </div>
                    
                    <div class="divider"></div>
                    
                    <div class="ticket-footer-actions">
                        <span class="badge-expired" style="display:flex; justify-content:center;"><i class="fa-solid fa-clock"></i> Expired</span>
                    </div>
                `;
                pastGrid.appendChild(card);
            });
        }

    } catch (err) {
        showToast('Error loading bookings: ' + err.message, 'error');
        listContainer.innerHTML = '<p class="subtitle text-center highlight">Failed to fetch bookings. Database connectivity error.</p>';
    }
}

// -------------------------------------------------------------
// INTERACTIVE SEAT CANCELLATION FLOW
// -------------------------------------------------------------
async function startCancellation(showtimeId, seats) {
    try {
        state.cancelShowtimeId = showtimeId;
        state.userBookedSeatsForCancel = [...seats];
        state.seatsSelectedForCancel = [];

        // Load showtime and movie information
        const seatData = await apiRequest(`/showtimes/${showtimeId}/seats`);
        const movie = state.movies.find(m => m.id === seatData.movie_id) || { name: seatData.movie_name || 'Odyssey Feature', price: seatData.price || 150 };
        state.cancelMoviePrice = movie.price;

        // Open Cancellation View
        showView('cancel-booking');

        // Load Receipt Details
        const cancelBookingTitleText = document.getElementById('cancel-booking-title-text');
        if (cancelBookingTitleText) {
            cancelBookingTitleText.textContent = `Cancel Tickets for ${movie.name}`;
        } else {
            document.getElementById('cancel-booking-title').textContent = `Cancel Tickets for ${movie.name}`;
        }
        document.getElementById('cancel-summary-movie-name').textContent = movie.name;
        document.getElementById('cancel-summary-movie-date').textContent = seatData.show_date;
        document.getElementById('cancel-summary-movie-time').textContent = seatData.show_time;

        updateCancellationDisplay();

        state.selectedMovie = movie;

        // Build Seat States Map:
        // user_booked -> current user's seat
        // others_booked -> other user's seat
        // blocked -> blocked by admin
        // null -> free seat
        const blockedSet = new Set(Array.isArray(seatData.blocked_seats) ? seatData.blocked_seats : []);
        const seatStatesMap = {};
        for (const seatNo in seatData.seats) {
            const isBooked = seatData.seats[seatNo];
            if (isBooked) {
                if (seats.includes(seatNo)) {
                    seatStatesMap[seatNo] = 'user_booked';
                } else {
                    seatStatesMap[seatNo] = 'others_booked';
                }
            } else if (blockedSet.has(seatNo)) {
                seatStatesMap[seatNo] = 'blocked';
            } else {
                seatStatesMap[seatNo] = null;
            }
        }

        renderCancelSeatGrid(movie.seats_available, seatStatesMap);
    } catch (err) {
        showToast('Error loading cancellation seating map: ' + err.message, 'error');
    }
}

function renderCancelSeatGrid(totalSeats, seatStatesMap) {
    buildCinemaSeatGrid(
        document.getElementById('cancel-seat-layout-grid'),
        document.getElementById('cancel-screen-top'),
        document.getElementById('cancel-screen-bottom'),
        totalSeats,
        seatStatesMap,
        createCancelSeatButton
    );
}

function createCancelSeatButton(seatNo, seatNum, stateVal, isElite = false) {
    const seatBtn = document.createElement('button');
    seatBtn.className = 'seat';
    seatBtn.textContent = seatNum;
    seatBtn.dataset.seatNo = seatNo;

    if (isElite) {
        seatBtn.classList.add('seat-elite');
    }

    if (stateVal === 'user_booked') {
        const isSelectedForCancel = state.seatsSelectedForCancel.includes(seatNo);
        if (isSelectedForCancel) {
            seatBtn.classList.add('selected');
        } else {
            seatBtn.classList.add('your-booking');
        }
        seatBtn.title = `Your Seat ${seatNo} - Click to cancel`;
        seatBtn.setAttribute('aria-label', `Your Seat ${seatNo}, select to cancel`);
        seatBtn.onclick = () => selectSeatForCancellation(seatNo, seatBtn);
    } else if (stateVal === 'others_booked' || stateVal === 'blocked') {
        // Hide internal blocking from customers — display identically as an occupied/booked place
        seatBtn.classList.add('booked');
        seatBtn.textContent = '✕';
        seatBtn.style.opacity = '0.35';
        seatBtn.disabled = true;
        seatBtn.title = `Seat ${seatNo} (Booked)`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, occupied`);
    } else {
        seatBtn.classList.add('seat-available');
        seatBtn.style.opacity = '0.2';
        seatBtn.disabled = true;
        seatBtn.title = `Seat ${seatNo} (Unoccupied)`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, empty`);
    }

    return seatBtn;
}

function selectSeatForCancellation(seatNo, element) {
    const idx = state.seatsSelectedForCancel.indexOf(seatNo);
    if (idx > -1) {
        state.seatsSelectedForCancel.splice(idx, 1);
        element.classList.remove('selected');
        element.classList.add('your-booking');
    } else {
        state.seatsSelectedForCancel.push(seatNo);
        element.classList.remove('your-booking');
        element.classList.add('selected');
    }

    // Sort seats alphabetically
    state.seatsSelectedForCancel.sort((a, b) => {
        const aRow = a.replace(/[0-9]/g, '');
        const bRow = b.replace(/[0-9]/g, '');
        const aNum = parseInt(a.replace(/^[A-Z]+/, ''), 10);
        const bNum = parseInt(b.replace(/^[A-Z]+/, ''), 10);
        if (aRow !== bRow) return aRow.localeCompare(bRow);
        return aNum - bNum;
    });

    updateCancellationDisplay();
}

function updateCancellationDisplay() {
    const seatsText = state.seatsSelectedForCancel.length > 0 ? state.seatsSelectedForCancel.join(', ') : 'None';
    document.getElementById('cancel-summary-seats').textContent = `Selected to Cancel: ${seatsText}`;
    document.getElementById('cancel-summary-ticket-count').textContent = `Total to Cancel: ${state.seatsSelectedForCancel.length}`;

    const totalRefund = state.seatsSelectedForCancel.reduce((sum, s) => {
        const seatPrice = state.selectedMovie ? getSeatPrice(s, state.selectedMovie) : state.cancelMoviePrice;
        return sum + Math.max(0, seatPrice - 40);
    }, 0);
    document.getElementById('cancel-summary-refund').textContent = `₹${totalRefund}`;

    // Enable/disable cancellation button
    const confirmBtn = document.getElementById('confirm-cancellation-btn');
    if (confirmBtn) {
        confirmBtn.disabled = state.seatsSelectedForCancel.length === 0;
    }

    // Update Mobile Sticky Cancellation Bar
    const mobileCancelBar = document.getElementById('mobile-sticky-cancel-bar');
    const mobileCancelSeats = document.getElementById('mobile-cancel-bar-seats');
    const mobileCancelRefund = document.getElementById('mobile-cancel-bar-refund');
    const mobileCancelBtn = document.getElementById('mobile-bar-cancel-btn');

    if (mobileCancelBar && mobileCancelSeats && mobileCancelRefund) {
        if (state.seatsSelectedForCancel.length > 0) {
            mobileCancelSeats.textContent = `${state.seatsSelectedForCancel.length} to Cancel (${seatsText})`;
            mobileCancelRefund.textContent = `₹${totalRefund} Refund`;
            mobileCancelBar.classList.remove('hidden');
            if (mobileCancelBtn) mobileCancelBtn.disabled = false;
        } else {
            mobileCancelBar.classList.add('hidden');
            if (mobileCancelBtn) mobileCancelBtn.disabled = true;
        }
    }
}

function handleConfirmCancellation() {
    if (state.seatsSelectedForCancel.length === 0 || !state.cancelShowtimeId) return;

    const seatsStr = state.seatsSelectedForCancel.join(', ');
    const totalRefund = state.seatsSelectedForCancel.reduce((sum, s) => {
        const seatPrice = state.selectedMovie ? getSeatPrice(s, state.selectedMovie) : state.cancelMoviePrice;
        return sum + Math.max(0, seatPrice - 40);
    }, 0);

    showModal({
        type: 'danger',
        icon: 'fa-trash-can',
        title: 'Cancel Reservations?',
        subtitle: 'The selected seats will be cancelled and deleted.',
        details: [
            { label: 'Seats to Cancel', value: seatsStr },
            { label: 'Total Refund', value: `\u20B9${totalRefund} (after ₹40/ticket fee)`, highlight: true }
        ],
        confirmLabel: 'Confirm Cancellation',
        confirmIcon: 'fa-trash-can',
        onConfirm: async () => {
            try {
                // Cancel each selected seat in parallel
                const promises = state.seatsSelectedForCancel.map(seat =>
                    apiRequest(`/showtimes/${state.cancelShowtimeId}/cancel`, {
                        method: 'POST',
                        body: JSON.stringify({ seat_no: seat })
                    })
                );
                const results = await Promise.all(promises);

                let totalRefundVal = 0;
                let totalDeductionVal = 0;
                results.forEach(res => {
                    if (res && res.refund_amount !== undefined) {
                        totalRefundVal += res.refund_amount;
                    }
                    if (res && res.deduction !== undefined) {
                        totalDeductionVal += res.deduction;
                    }
                });

                // Clear cancelled seats immediately so they cannot be re-cancelled
                const cancelledSet = new Set(state.seatsSelectedForCancel);
                state.userBookedSeatsForCancel = state.userBookedSeatsForCancel.filter(s => !cancelledSet.has(s));
                state.seatsSelectedForCancel = [];
                updateCancellationDisplay();
                if (state.userBookedSeatsForCancel.length > 0 && state.cancelShowtimeId) {
                    const seatData = await apiRequest(`/showtimes/${state.cancelShowtimeId}/seats`);
                    const cancelSeatMap = {};
                    for (const seatNo in seatData.seats) {
                        if (seatData.seats[seatNo]) {
                            cancelSeatMap[seatNo] = state.userBookedSeatsForCancel.includes(seatNo) ? 'user_booked' : 'others_booked';
                        } else {
                            cancelSeatMap[seatNo] = null;
                        }
                    }
                    const cancelMovie = state.movies.find(m => m.id === seatData.movie_id);
                    if (cancelMovie) {
                        state.selectedMovie = cancelMovie;
                        renderCancelSeatGrid(cancelMovie.seats_available, cancelSeatMap);
                    }
                }

                // Show Red Cancellation Confirmation Card modal (no Cancel button)
                showModal({
                    type: 'danger',
                    icon: 'fa-circle-check',
                    title: 'Cancellation Confirmed',
                    subtitle: 'Your ticket cancellation has been processed successfully.',
                    details: [
                        { label: 'Cancelled Seats', value: seatsStr },
                        { label: 'Total Refund', value: `₹${totalRefundVal}`, highlight: true },
                        { label: 'Cancellation Fee', value: `₹${totalDeductionVal} (₹40/seat)` }
                    ],
                    confirmLabel: 'Back to My Bookings',
                    confirmIcon: 'fa-ticket',
                    hideCancel: true,
                    onConfirm: () => {
                        showView('bookings');
                    },
                    onClose: () => {
                        showView('bookings');
                    }
                });
            } catch (err) {
                showToast('Cancellation failed: ' + err.message, 'error');
                startCancellation(state.cancelShowtimeId, state.userBookedSeatsForCancel);
            }
        }
    });
}

// -------------------------------------------------------------
// VIEW 4: ADMIN OPERATIONS VIEW
// -------------------------------------------------------------
function switchAdminTab(tabName) {
    state.activeAdminTab = tabName || 'movies';
    const moviesTabBtn = document.getElementById('admin-tab-btn-movies');
    const carouselTabBtn = document.getElementById('admin-tab-btn-carousel');
    const adminsTabBtn = document.getElementById('admin-tab-btn-admins');
    const moviesSection = document.getElementById('admin-section-movies');
    const carouselSection = document.getElementById('admin-section-carousel');
    const adminsSection = document.getElementById('admin-section-admins');

    [moviesTabBtn, carouselTabBtn, adminsTabBtn].forEach(btn => {
        if (btn) btn.classList.remove('active');
    });
    [moviesSection, carouselSection, adminsSection].forEach(sec => {
        if (sec) sec.classList.add('hidden');
    });

    if (tabName === 'admins') {
        if (adminsTabBtn) adminsTabBtn.classList.add('active');
        if (adminsSection) adminsSection.classList.remove('hidden');
        loadTarunAdminsPanel();
    } else if (tabName === 'carousel') {
        if (carouselTabBtn) carouselTabBtn.classList.add('active');
        if (carouselSection) carouselSection.classList.remove('hidden');
        loadAdminCarouselEditor();
    } else {
        state.activeAdminTab = 'movies';
        if (moviesTabBtn) moviesTabBtn.classList.add('active');
        if (moviesSection) moviesSection.classList.remove('hidden');
        loadAdminPanel();
    }
}

function togglePasswordVisibility(inputId) {
    const input = document.getElementById(inputId);
    const icon = document.getElementById(`${inputId}-icon`);
    if (!input) return;
    if (input.type === 'password') {
        input.type = 'text';
        if (icon) {
            icon.classList.remove('fa-eye');
            icon.classList.add('fa-eye-slash');
        }
    } else {
        input.type = 'password';
        if (icon) {
            icon.classList.remove('fa-eye-slash');
            icon.classList.add('fa-eye');
        }
    }
}

function toggleTextMask(elemId, actualText) {
    const el = document.getElementById(elemId);
    if (!el) return;
    if (el.dataset.revealed === 'true') {
        el.textContent = '••••••••';
        el.dataset.revealed = 'false';
    } else {
        el.textContent = actualText;
        el.dataset.revealed = 'true';
    }
}

async function loadAdminPanel() {
    const list = document.getElementById('admin-movies-list');
    if (list) list.innerHTML = '<p class="subtitle text-center">Loading database listings...</p>';

    // Check if the currently logged in admin is Master Admin "Tarun"
    const isTarun = state.currentUser && state.currentUser.role === 'admin' && (state.currentUser.username || '').toLowerCase() === 'tarun';
    const adminsTabBtn = document.getElementById('admin-tab-btn-admins');
    if (adminsTabBtn) {
        if (isTarun) {
            adminsTabBtn.classList.remove('hidden');
        } else {
            adminsTabBtn.classList.add('hidden');
            if (state.activeAdminTab === 'admins') {
                switchAdminTab('movies');
            }
        }
    }

    try {
        const movies = await apiRequest('/movies');
        state.movies = movies;

        if (!list) return;
        if (movies.length === 0) {
            list.innerHTML = '<p class="subtitle text-center" style="padding: 40px 0;">No active movies in DB.</p>';
            return;
        }

        list.innerHTML = '';
        movies.forEach(movie => {
            const row = document.createElement('div');
            row.className = 'admin-movie-row';

            let audi = (movie.screen_no || 'AUDI 1').trim();
            if (/^\d+$/.test(audi)) audi = `AUDI ${audi}`;
            const fmt = (movie.screening_format || '2D').trim();
            const screenDisplay = audi.includes('|') ? audi : `${audi} | ${fmt}`;
            const blockedCount = Array.isArray(movie.blocked_seats) ? movie.blocked_seats.length : 0;
            const blockedTag = blockedCount > 0
                ? `<span class="admin-blocked-count-tag"><i class="fa-solid fa-ban"></i> ${blockedCount} Blocked</span>`
                : '';

            row.innerHTML = `
                <div class="admin-movie-info">
                    <h4>${escapeHTML(movie.name)} ${blockedTag}</h4>
                    <p>ID: ${movie.id} | ${escapeHTML(screenDisplay)} | Duration: ${escapeHTML(movie.duration || '2h 30m')} | Price: ₹${movie.price} | Seats: ${movie.seats_available}</p>
                </div>
                <div class="admin-movie-actions" style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <button class="btn btn-secondary btn-sm" onclick="openAdminSeatBlocking('${movie.id}')" title="Block / Release Seats">
                        <i class="fa-solid fa-ban"></i> Block Seats
                    </button>
                    <button class="btn btn-secondary btn-sm" onclick="editMovie('${movie.id}')" title="Edit Movie">
                        <i class="fa-solid fa-pen-to-square"></i> Edit
                    </button>
                    <button class="btn btn-danger btn-sm" onclick="deleteMovie('${movie.id}')" title="Delete Movie">
                        <i class="fa-solid fa-trash-can"></i> Delete
                    </button>
                </div>
            `;
            list.appendChild(row);
        });
    } catch (err) {
        showToast('Error loading movies in admin panel: ' + err.message, 'error');
    }
}

async function loadTarunAdminsPanel() {
    const container = document.getElementById('tarun-admins-list');
    if (!container) return;
    container.innerHTML = '<p class="subtitle text-center" style="padding: 30px 0;"><i class="fa-solid fa-spinner fa-spin"></i> Loading authorized administrators...</p>';

    try {
        const username = state.currentUser ? state.currentUser.username : 'Tarun';
        const admins = await apiRequest(`/admins/overview?requester=${encodeURIComponent(username)}`);

        if (!admins || admins.length === 0) {
            container.innerHTML = '<p class="subtitle text-center" style="padding: 30px 0;">No other secondary administrators registered.</p>';
            return;
        }

        container.innerHTML = '';
        admins.forEach((adm, idx) => {
            const card = document.createElement('div');
            card.className = 'admin-detail-card';
            const pwdId = `admin-pwd-val-${idx}`;
            card.innerHTML = `
                <div class="admin-card-header">
                    <div class="admin-card-user-info">
                        <div class="admin-card-avatar">${escapeHTML((adm.username || 'A')[0].toUpperCase())}</div>
                        <div>
                            <div class="admin-card-name">${escapeHTML(adm.username)}</div>
                            <div class="admin-card-role-title">${escapeHTML(adm.role || 'Administrator')}</div>
                        </div>
                    </div>
                    <div class="admin-card-actions-top">
                        <span class="admin-status-pill"><i class="fa-solid fa-circle-check"></i> ${escapeHTML(adm.status || 'Active')}</span>
                        <button class="btn btn-danger btn-xs" onclick="deleteAdminUser('${escapeHTML(adm.username)}')" title="Revoke Administrator Access">
                            <i class="fa-solid fa-trash-can"></i>
                        </button>
                    </div>
                </div>
                <div class="admin-detail-body">
                    <div class="admin-info-item">
                        <i class="fa-solid fa-key"></i>
                        <span><strong>Password:</strong> <code id="${pwdId}" class="admin-pwd-text" data-revealed="false">••••••••</code>
                        <button type="button" class="btn-reveal-pwd" onclick="toggleTextMask('${pwdId}', '${escapeHTML(adm.password || '')}')" title="Show/Hide Password">
                            <i class="fa-solid fa-eye"></i>
                        </button></span>
                    </div>
                    <div class="admin-info-item">
                        <i class="fa-solid fa-shield-halved"></i>
                        <span><strong>Privileges:</strong> ${escapeHTML(adm.access_level || 'System Access')}</span>
                    </div>
                    <div class="admin-info-item">
                        <i class="fa-solid fa-envelope"></i>
                        <span><strong>Contact:</strong> ${escapeHTML(adm.email || 'internal@apexcinemas.com')}</span>
                    </div>
                    <div class="admin-info-item">
                        <i class="fa-solid fa-id-badge"></i>
                        <span><strong>Assignment:</strong> ${escapeHTML(adm.badge || 'Operations')}</span>
                    </div>
                </div>
            `;
            container.appendChild(card);
        });
    } catch (err) {
        container.innerHTML = `<p class="subtitle text-center text-danger" style="padding: 20px 0;"><i class="fa-solid fa-triangle-exclamation"></i> Error loading administrator details: ${escapeHTML(err.message)}</p>`;
    }
}

async function handleNewAdminSubmit(e) {
    e.preventDefault();
    const usernameInput = document.getElementById('new-admin-username').value.trim();
    const passwordInput = document.getElementById('new-admin-password').value.trim();
    const roleInput = document.getElementById('new-admin-role').value.trim();
    const accessInput = document.getElementById('new-admin-access').value.trim();
    const emailInput = document.getElementById('new-admin-email').value.trim();

    if (!usernameInput || !passwordInput) {
        showToast('Please provide an admin username and password.', 'error');
        return;
    }

    try {
        const payload = {
            username: usernameInput,
            password: passwordInput,
            role: roleInput || 'System Administrator',
            access_level: accessInput || 'Standard Cinema Operations',
            email: emailInput || `${usernameInput.toLowerCase()}.admin@apexcinemas.com`,
            requester: state.currentUser ? state.currentUser.username : 'Tarun'
        };

        const res = await apiRequest('/admins/create', {
            method: 'POST',
            body: JSON.stringify(payload)
        });

        showToast(res.message || `Administrator ${usernameInput} registered successfully!`, 'success');
        
        // Reset form
        document.getElementById('new-admin-username').value = '';
        document.getElementById('new-admin-password').value = '';
        document.getElementById('new-admin-role').value = '';
        document.getElementById('new-admin-access').value = '';
        document.getElementById('new-admin-email').value = '';

        // Reload admin list
        loadTarunAdminsPanel();
    } catch (err) {
        showToast('Failed to create administrator: ' + err.message, 'error');
    }
}

function deleteAdminUser(username) {
    if (!username) return;
    showModal({
        type: 'danger',
        icon: 'fa-trash-can',
        title: 'Revoke Administrator Access?',
        subtitle: `Are you sure you want to revoke admin privileges and delete administrator account "${username}"? They will no longer be able to log in.`,
        details: [
            { label: 'Administrator', value: username }
        ],
        confirmLabel: 'Yes, Revoke Access',
        confirmIcon: 'fa-trash-can',
        onConfirm: async () => {
            try {
                const requester = state.currentUser ? state.currentUser.username : 'Tarun';
                const res = await apiRequest(`/admins/${encodeURIComponent(username)}?requester=${encodeURIComponent(requester)}`, {
                    method: 'DELETE'
                });
                showToast(res.message || `Administrator ${username} removed.`, 'success');
                loadTarunAdminsPanel();
            } catch (err) {
                showToast('Failed to delete administrator: ' + err.message, 'error');
            }
        }
    });
}

async function editMovie(movieId, focusPreview = false) {
    const movie = state.movies.find(m => m.id === movieId);
    if (!movie) return;

    state.editingMovieId = movieId;
    state.adminBlockedSeats = sortSeatCodesNaturally(Array.isArray(movie.blocked_seats) ? movie.blocked_seats : []);
    state.adminCustomerBookedSeats = [];

    document.getElementById('admin-movie-id').value = movie.id;
    document.getElementById('admin-movie-id').disabled = true;
    document.getElementById('admin-movie-title').value = movie.name;
    document.getElementById('admin-movie-genre').value = movie.genre || '';
    document.getElementById('admin-movie-lang').value = movie.language;
    document.getElementById('admin-movie-duration').value = movie.duration || '2h 30m';
    document.getElementById('admin-movie-price').value = movie.price;
    document.getElementById('admin-movie-seats').value = movie.seats_available;
    document.getElementById('admin-movie-screen').value = movie.screen_no;
    document.getElementById('admin-movie-format').value = movie.screening_format || '2D';
    document.getElementById('admin-movie-image').value = movie.image_url || '';
    document.getElementById('admin-movie-rating').value = movie.age_rating || 'U';

    const formatSelect = document.getElementById('admin-movie-format');
    if (formatSelect) {
        formatSelect.dispatchEvent(new Event('change'));
    }

    const formTitle = document.getElementById('admin-movie-form-title');
    if (formTitle) formTitle.innerHTML = `<i class="fa-solid fa-pen-to-square"></i> Edit Movie: ${escapeHTML(movie.name)}`;

    const submitBtn = document.getElementById('admin-movie-submit-btn');
    if (submitBtn) submitBtn.textContent = 'Update Movie';

    const cancelBtn = document.getElementById('admin-movie-cancel-btn');
    if (cancelBtn) cancelBtn.classList.remove('hidden');

    try {
        const res = await apiRequest(`/movies/${encodeURIComponent(movieId)}/booked-seats`);
        state.adminCustomerBookedSeats = Array.isArray(res.booked_seats) ? res.booked_seats : [];
    } catch (err) {
        state.adminCustomerBookedSeats = [];
    }

    updateAdminSeatPreview();

    if (focusPreview) {
        scrollToAdminSeatPreview();
    } else {
        const formEl = document.getElementById('admin-movie-form');
        if (formEl) formEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function openAdminSeatBlocking(movieId) {
    editMovie(movieId, true);
}

function cancelMovieEdit() {
    state.editingMovieId = null;
    state.adminBlockedSeats = [];
    state.adminCustomerBookedSeats = [];

    document.getElementById('admin-movie-id').value = '';
    document.getElementById('admin-movie-id').disabled = false;
    document.getElementById('admin-movie-title').value = '';
    document.getElementById('admin-movie-genre').value = '';
    document.getElementById('admin-movie-lang').value = '';
    document.getElementById('admin-movie-duration').value = '';
    document.getElementById('admin-movie-price').value = '';
    document.getElementById('admin-movie-seats').value = '';
    document.getElementById('admin-movie-screen').value = '';
    document.getElementById('admin-movie-format').value = '';
    document.getElementById('admin-movie-image').value = '';
    document.getElementById('admin-movie-rating').value = '';
    document.getElementById('admin-movie-timings').value = '';

    const hint = document.getElementById('admin-imax-seats-hint');
    if (hint) hint.classList.add('hidden');

    const formTitle = document.getElementById('admin-movie-form-title');
    if (formTitle) formTitle.innerHTML = `<i class="fa-solid fa-circle-plus"></i> Add New Movie`;

    const submitBtn = document.getElementById('admin-movie-submit-btn');
    if (submitBtn) submitBtn.textContent = 'Add Movie to Database';

    const cancelBtn = document.getElementById('admin-movie-cancel-btn');
    if (cancelBtn) cancelBtn.classList.add('hidden');

    updateAdminSeatPreview();
}

async function handleNewMovieSubmit(e) {
    e.preventDefault();

    const idInput = document.getElementById('admin-movie-id').value.trim().toUpperCase();
    const titleInput = document.getElementById('admin-movie-title').value.trim();
    const genreInput = document.getElementById('admin-movie-genre').value.trim();
    const langInput = document.getElementById('admin-movie-lang').value.trim();
    const durationInput = document.getElementById('admin-movie-duration').value.trim() || '2h 30m';
    const priceInput = parseInt(document.getElementById('admin-movie-price').value);
    let seatsInput = parseInt(document.getElementById('admin-movie-seats').value);
    const screenInput = document.getElementById('admin-movie-screen').value.trim();
    const formatInput = document.getElementById('admin-movie-format').value || '2D';
    const imageInput = document.getElementById('admin-movie-image').value.trim() || null;
    const ratingInput = document.getElementById('admin-movie-rating').value || 'U';
    const timingsInput = document.getElementById('admin-movie-timings').value.trim() || null;

    if (!formatInput) {
        showToast('Please select a Screening Format (e.g. 2D, 3D, IMAX, IMAX 3D, Dolby Cinema, 4DX, ScreenX, P[XL])', 'error');
        return;
    }

    // Strict IMAX / Dolby Cinema / P[XL] default to constant 144 capacity if input is <= 100 or empty;
    // 4DX preserves <= 100 (normal compact layout) vs > 100 (IMAX layout)
    if (isStrictImaxTypeFormat({ screening_format: formatInput, screen_no: screenInput })) {
        if (!seatsInput || seatsInput <= 100) {
            seatsInput = 144;
        }
    }

    const payload = {
        name: titleInput,
        genre: genreInput,
        language: langInput,
        price: priceInput,
        seats_available: seatsInput,
        screen_no: screenInput,
        screening_format: formatInput,
        duration: durationInput,
        image_url: imageInput,
        age_rating: ratingInput,
        show_timings: timingsInput,
        blocked_seats: state.adminBlockedSeats
    };

    try {
        if (state.editingMovieId) {
            await apiRequest(`/movies/${state.editingMovieId}`, {
                method: 'PUT',
                body: JSON.stringify(payload)
            });
            showToast(`Successfully updated movie '${titleInput}'!`, 'success');
            cancelMovieEdit();
        } else {
            payload.id = idInput;
            await apiRequest('/movies', {
                method: 'POST',
                body: JSON.stringify(payload)
            });
            showToast(`Successfully added movie '${titleInput}' to theater!`, 'success');
            cancelMovieEdit();
        }

        await loadCatalog();
        await loadAdminPanel();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

function deleteMovie(movieId) {
    const movie = state.movies.find(m => m.id === movieId);
    const movieName = movie ? movie.name : 'this movie';

    showModal({
        type: 'danger',
        icon: 'fa-trash-can',
        title: 'Delete Movie?',
        subtitle: 'This will permanently remove the movie and ALL its bookings.',
        details: [
            { label: 'Movie', value: movieName },
            { label: 'ID', value: movieId }
        ],
        confirmLabel: 'Delete',
        confirmIcon: 'fa-trash-can',
        onConfirm: async () => {
            try {
                const result = await apiRequest(`/movies/${movieId}`, { method: 'DELETE' });
                showToast(result.message || `Movie ${movieName} deleted successfully.`, 'success');
                loadAdminPanel();
            } catch (err) {
                showToast('Deletion failed: ' + err.message, 'error');
            }
        }
    });
}

// -------------------------------------------------------------
// SYSTEM INITS & UTILS
// -------------------------------------------------------------
function escapeHTML(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// -------------------------------------------------------------
// SEAT MAP TOUCH / QUICK SCROLL CONTROLS
// -------------------------------------------------------------
function scrollSeatsDirection(dx) {
    const container = document.getElementById('seat-scroll-container');
    if (container) {
        container.scrollBy({ left: dx, behavior: 'smooth' });
    }
}

function scrollCancelSeatsDirection(dx) {
    const container = document.getElementById('cancel-seat-scroll-container');
    if (container) {
        container.scrollBy({ left: dx, behavior: 'smooth' });
    }
}

// -------------------------------------------------------------
// DRAG-TO-SCROLL & TOUCH SLIDING FOR SEATING MAP
// -------------------------------------------------------------
function enableSeatMapDragScroll(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;

    let isDown = false;
    let startX = 0;
    let scrollLeft = 0;

    container.addEventListener('mousedown', (e) => {
        if (e.target.closest('.seat')) return; // allow clicking on seats without dragging
        isDown = true;
        container.classList.add('active-dragging');
        startX = e.pageX - container.offsetLeft;
        scrollLeft = container.scrollLeft;
    });

    window.addEventListener('mouseup', () => {
        if (isDown) {
            isDown = false;
            container.classList.remove('active-dragging');
        }
    });

    container.addEventListener('mouseleave', () => {
        if (isDown) {
            isDown = false;
            container.classList.remove('active-dragging');
        }
    });

    container.addEventListener('mousemove', (e) => {
        if (!isDown) return;
        e.preventDefault();
        const x = e.pageX - container.offsetLeft;
        const walk = (x - startX) * 1.5;
        container.scrollLeft = scrollLeft - walk;
    });
}

function sortSeatCodesNaturally(codes) {
    return [...new Set((codes || []).map(c => String(c).trim().toUpperCase()).filter(Boolean))].sort((a, b) => {
        const aRow = a.replace(/[0-9]/g, '');
        const bRow = b.replace(/[0-9]/g, '');
        const aNum = parseInt(a.replace(/^[A-Z]+/, ''), 10) || 0;
        const bNum = parseInt(b.replace(/^[A-Z]+/, ''), 10) || 0;
        if (aRow !== bRow) return aRow.localeCompare(bRow);
        return aNum - bNum;
    });
}

function getValidSeatsForMovie(totalSeats, movieObj) {
    const normSeats = getNormalizedTotalSeats(totalSeats, movieObj);
    const isPremium = isImaxTypeFormat(movieObj, normSeats);
    const valid = [];
    if (normSeats <= 0) return valid;

    if (normSeats > 100 || isPremium) {
        const totalSlots = isPremium ? 24 : 20;
        const perRowSeats = isPremium ? 20 : 16;
        const maxRows = isPremium ? 18 : 26;
        const rowASeats = Math.min(totalSlots, normSeats);
        for (let c = 1; c <= rowASeats; c++) valid.push(`A${c}`);

        let remaining = normSeats - rowASeats;
        let r = 1;
        while (remaining > 0 && r < maxRows) {
            const letter = getRowLetter(r);
            const count = Math.min(remaining, perRowSeats);
            for (let c = 1; c <= count; c++) valid.push(`${letter}${c}`);
            remaining -= count;
            r++;
        }
    } else {
        const cols = 10;
        const totalRows = Math.ceil(normSeats / cols);
        for (let r = 0; r < totalRows; r++) {
            const letter = getRowLetter(r);
            const count = (r === totalRows - 1) ? (normSeats - r * cols) : cols;
            for (let c = 1; c <= count; c++) valid.push(`${letter}${c}`);
        }
    }
    return valid;
}

function scrollToAdminSeatPreview() {
    const panel = document.getElementById('admin-live-layout-panel');
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function createAdminPreviewSeatButton(seatNo, seatNum, stateVal, isElite = false) {
    const seatBtn = document.createElement('button');
    seatBtn.type = 'button';
    seatBtn.className = 'seat';
    seatBtn.dataset.seatNo = seatNo;

    if (isElite) {
        seatBtn.classList.add('seat-elite');
    }

    if (stateVal === 'CUSTOMER_BOOKED') {
        seatBtn.classList.add('booked');
        seatBtn.textContent = '✕';
        seatBtn.disabled = true;
        seatBtn.title = `Seat ${seatNo} (Booked by customer — cannot block)`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, customer reserved`);
    } else if (stateVal === 'ADMIN_BLOCKED') {
        seatBtn.classList.add('seat-blocked', 'admin-toggleable');
        seatBtn.innerHTML = '<i class="fa-solid fa-ban"></i>';
        seatBtn.title = `Seat ${seatNo} Blocked (Click to release / cancel block)`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, blocked, click to release`);
        seatBtn.onclick = () => toggleAdminBlockedSeat(seatNo);
    } else {
        seatBtn.textContent = seatNum;
        seatBtn.classList.add('admin-toggleable');
        seatBtn.title = isElite ? `Seat ${seatNo} Elite (Click to block)` : `Seat ${seatNo} Available (Click to block)`;
        seatBtn.setAttribute('aria-label', `Seat ${seatNo}, available, click to block`);
        seatBtn.onclick = () => toggleAdminBlockedSeat(seatNo);
    }

    return seatBtn;
}

function toggleAdminBlockedSeat(seatNo) {
    if (state.adminCustomerBookedSeats.includes(seatNo)) {
        showToast(`Seat ${seatNo} already has an active customer reservation and cannot be blocked.`, 'error');
        return;
    }
    const idx = state.adminBlockedSeats.indexOf(seatNo);
    if (idx > -1) {
        state.adminBlockedSeats.splice(idx, 1);
    } else {
        state.adminBlockedSeats.push(seatNo);
    }
    state.adminBlockedSeats = sortSeatCodesNaturally(state.adminBlockedSeats);
    updateAdminSeatPreview();
}

function clearAllAdminBlockedSeats() {
    if (state.adminBlockedSeats.length === 0) return;
    state.adminBlockedSeats = [];
    updateAdminSeatPreview();
    if (state.editingMovieId) {
        showToast('Blocked seats cleared in preview. Click "Save Blocked Seats" or "Update Movie" to release them.', 'info');
    } else {
        showToast('All blocked seats released in preview.', 'info');
    }
}

async function saveAdminBlockedSeatsDirect() {
    if (!state.editingMovieId) return;
    try {
        const res = await apiRequest(`/movies/${encodeURIComponent(state.editingMovieId)}/blocked-seats`, {
            method: 'PUT',
            body: JSON.stringify({ blocked_seats: state.adminBlockedSeats })
        });
        state.adminBlockedSeats = sortSeatCodesNaturally(res.blocked_seats || []);
        const targetMovie = state.movies.find(m => m.id === state.editingMovieId);
        if (targetMovie) {
            targetMovie.blocked_seats = [...state.adminBlockedSeats];
        }
        showToast(`Saved ${state.adminBlockedSeats.length} blocked seat(s) successfully!`, 'success');
        await loadCatalog();
        await loadAdminPanel();
        updateAdminSeatPreview();
    } catch (err) {
        showToast('Failed to save blocked seats: ' + err.message, 'error');
    }
}

function updateAdminSeatPreview() {
    const seatsEl = document.getElementById('admin-movie-seats');
    const formatEl = document.getElementById('admin-movie-format');
    const screenEl = document.getElementById('admin-movie-screen');
    const titleEl = document.getElementById('admin-movie-title');
    const priceEl = document.getElementById('admin-movie-price');

    const emptyState = document.getElementById('admin-preview-empty-state');
    const gridWrapper = document.getElementById('admin-preview-grid-wrapper');
    const gridContainer = document.getElementById('admin-seat-preview-grid');
    const screenTop = document.getElementById('admin-screen-top');
    const screenBottom = document.getElementById('admin-screen-bottom');
    const summaryBar = document.getElementById('admin-live-seat-summary-bar');
    const summaryText = document.getElementById('admin-live-seat-summary-text');
    const subtitleEl = document.getElementById('admin-preview-subtitle');
    const blockedBadge = document.getElementById('admin-blocked-count-badge');
    const releaseAllBtn = document.getElementById('admin-release-all-blocked-btn');
    const saveDirectBtn = document.getElementById('admin-save-blocked-btn');
    const chipsRow = document.getElementById('admin-blocked-chips-row');

    if (!seatsEl || !gridContainer || !emptyState || !gridWrapper) return;

    const rawSeats = parseInt(seatsEl.value, 10);
    const rawPrice = priceEl ? parseInt(priceEl.value, 10) : NaN;
    const fmt = (formatEl && formatEl.value) ? formatEl.value.trim() : '2D';
    const scr = (screenEl && screenEl.value) ? screenEl.value.trim() : '';
    const title = (titleEl && titleEl.value) ? titleEl.value.trim() : (state.editingMovieId ? 'Selected Movie' : 'New Movie');

    const draftMovie = {
        name: title || 'New Movie',
        screening_format: fmt || '2D',
        screen_no: scr,
        price: (!isNaN(rawPrice) && rawPrice > 0) ? rawPrice : 150
    };
    const isStrict = isStrictImaxTypeFormat(draftMovie);
    const effectiveInput = (!rawSeats || rawSeats < 10) ? (isStrict ? 144 : 0) : rawSeats;

    if (effectiveInput < 10) {
        emptyState.classList.remove('hidden');
        gridWrapper.classList.add('hidden');
        if (summaryBar) summaryBar.classList.add('hidden');
        if (subtitleEl) {
            subtitleEl.textContent = 'Enter seat capacity (10–420) and Screening Format above to preview the live auditorium layout. Click seats to block or release them.';
        }
        if (blockedBadge) blockedBadge.innerHTML = `<i class="fa-solid fa-ban"></i> Blocked: ${state.adminBlockedSeats.length}`;
        if (releaseAllBtn) releaseAllBtn.disabled = (state.adminBlockedSeats.length === 0);
        if (saveDirectBtn) saveDirectBtn.classList.add('hidden');
        if (chipsRow) chipsRow.classList.add('hidden');
        return;
    }

    const normSeats = getNormalizedTotalSeats(effectiveInput, draftMovie);
    draftMovie.seats_available = normSeats;
    const isPremium = isImaxTypeFormat(draftMovie, normSeats);
    const validSeats = getValidSeatsForMovie(normSeats, draftMovie);
    const validSet = new Set(validSeats);

    // Prune any blocked seats that fall outside the resized layout
    state.adminBlockedSeats = sortSeatCodesNaturally(state.adminBlockedSeats.filter(s => validSet.has(s)));

    const bookedSet = new Set(state.adminCustomerBookedSeats);
    const blockedSet = new Set(state.adminBlockedSeats);
    const seatStatesMap = {};
    validSeats.forEach(s => {
        if (bookedSet.has(s)) {
            seatStatesMap[s] = 'CUSTOMER_BOOKED';
        } else if (blockedSet.has(s)) {
            seatStatesMap[s] = 'ADMIN_BLOCKED';
        } else {
            seatStatesMap[s] = null;
        }
    });

    emptyState.classList.add('hidden');
    gridWrapper.classList.remove('hidden');

    buildCinemaSeatGrid(
        gridContainer,
        screenTop,
        screenBottom,
        normSeats,
        seatStatesMap,
        createAdminPreviewSeatButton,
        draftMovie
    );

    const lastSeat = validSeats[validSeats.length - 1] || 'A1';
    const lastRowLetter = lastSeat.replace(/[0-9]/g, '');
    let layoutLabel = 'Compact Vertical (5-5, Top Screen)';
    if (normSeats > 100 || isPremium) {
        if (isPremium) {
            layoutLabel = 'IMAX Layout (3-14-3, Row R max)';
        } else if (isNormal2D3DFormat(draftMovie)) {
            layoutLabel = normSeats > 290
                ? 'Normal 4-Section Layout (4-8-4, Sec 4 Front ₹60)'
                : 'Normal Lengthy Layout (4-8-4, Front ₹60)';
        } else {
            layoutLabel = 'Normal Lengthy Layout (4-8-4)';
        }
    }

    if (summaryBar && summaryText) {
        summaryBar.classList.remove('hidden');
        summaryText.innerHTML = `<i class="fa-solid fa-table-cells"></i> ${layoutLabel} &bull; <strong>${normSeats} Seats</strong> (A–${lastRowLetter}) &bull; ${state.adminBlockedSeats.length} Blocked`;
    }

    if (subtitleEl) {
        subtitleEl.innerHTML = `<strong>${escapeHTML(draftMovie.name)}</strong> &bull; Format: <strong>${escapeHTML(fmt)}</strong> &bull; ${layoutLabel} &bull; <strong>${normSeats} Seats</strong> (Rows A–${lastRowLetter}). Click seats to block or cancel blocking.`;
    }

    if (blockedBadge) {
        blockedBadge.innerHTML = `<i class="fa-solid fa-ban"></i> Blocked: ${state.adminBlockedSeats.length}`;
    }
    if (releaseAllBtn) {
        releaseAllBtn.disabled = (state.adminBlockedSeats.length === 0);
    }
    if (saveDirectBtn) {
        if (state.editingMovieId) {
            saveDirectBtn.classList.remove('hidden');
        } else {
            saveDirectBtn.classList.add('hidden');
        }
    }

    if (chipsRow) {
        if (state.adminBlockedSeats.length > 0) {
            chipsRow.classList.remove('hidden');
            chipsRow.innerHTML = '<span style="font-size:11px;font-weight:700;margin-right:4px;">Blocked Seats (click to release):</span>' +
                state.adminBlockedSeats.map(s =>
                    `<button type="button" class="admin-blocked-chip" onclick="toggleAdminBlockedSeat('${s}')" title="Release seat ${s}">${s} <i class="fa-solid fa-xmark"></i></button>`
                ).join('');
        } else {
            chipsRow.classList.add('hidden');
            chipsRow.innerHTML = '';
        }
    }
}

function initAdminFormatCapacityHelper() {
    const formatSelect = document.getElementById('admin-movie-format');
    const seatsInput = document.getElementById('admin-movie-seats');
    const screenInput = document.getElementById('admin-movie-screen');
    const titleInput = document.getElementById('admin-movie-title');
    const hint = document.getElementById('admin-imax-seats-hint');

    if (!formatSelect || !seatsInput) return;

    function refreshAdminCapacityHint(autoFillStrict = false) {
        const draft = { screening_format: formatSelect.value, screen_no: screenInput ? screenInput.value : '' };
        if (isStrictImaxTypeFormat(draft)) {
            if (autoFillStrict && (!seatsInput.value || parseInt(seatsInput.value, 10) <= 100)) {
                seatsInput.value = '144'; // Constant IMAX / Dolby / P[XL] capacity
            }
            if (hint) {
                hint.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> IMAX / Dolby / P[XL] constant capacity: 144 seats (Row A: 24 Elite + 6 rows × 20 seats)';
                hint.classList.remove('hidden');
            }
        } else if (is4dxFormat(draft)) {
            if (hint) {
                hint.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> 4DX adaptive layout: ≤ 100 seats uses Normal compact layout (10/row) &bull; &gt; 100 seats uses IMAX layout (3-14-3, Row R max)';
                hint.classList.remove('hidden');
            }
        } else {
            if (hint) hint.classList.add('hidden');
        }
    }

    formatSelect.addEventListener('change', () => {
        refreshAdminCapacityHint(true);
        updateAdminSeatPreview();
    });

    seatsInput.addEventListener('input', () => {
        refreshAdminCapacityHint(false);
        updateAdminSeatPreview();
    });

    if (screenInput) screenInput.addEventListener('input', updateAdminSeatPreview);
    if (titleInput) titleInput.addEventListener('input', updateAdminSeatPreview);
    const priceInput = document.getElementById('admin-movie-price');
    if (priceInput) priceInput.addEventListener('input', updateAdminSeatPreview);
}

// Global page load trigger
window.onload = () => {
    // Enforce desktop-only access rules for Admin Login / Panel on load & resize
    enforceDeviceAdminRestrictions();
    window.addEventListener('resize', enforceDeviceAdminRestrictions);

    // Restore preferred theme (dark by default or user choice)
    const savedTheme = localStorage.getItem('preferredTheme') || 'dark';
    changeTheme(savedTheme);

    // Initialize Auto Carousel (automatic transitions every 3.5s, no dots or arrows) & load saved slides
    initAutoCarousel();
    loadCarouselImages();

    // Enable smooth drag-scrolling on seat containers
    enableSeatMapDragScroll('seat-scroll-container');
    enableSeatMapDragScroll('cancel-seat-scroll-container');
    enableSeatMapDragScroll('admin-seat-scroll-container');

    // Attach IMAX format auto-capacity helper on Admin movie creation form
    initAdminFormatCapacityHelper();

    // Session Persistence: stay logged in on refresh and stay on the same view!
    const savedUserStr = localStorage.getItem('currentUser');
    if (savedUserStr) {
        try {
            state.currentUser = JSON.parse(savedUserStr);
            onLoginSuccess();
        } catch (err) {
            console.error('Session parse failed:', err);
            localStorage.removeItem('currentUser');
            document.getElementById('auth-overlay').classList.remove('hidden');
        }
    } else {
        document.getElementById('auth-overlay').classList.remove('hidden');
    }
};

// -------------------------------------------------------------
// MODERN AUTOMATIC CAROUSEL LOGIC (NO ARROWS, NO DOTS)
// -------------------------------------------------------------
let slideIndex = 0;
let carouselTimer = null;

function showNextSlide() {
    const slides = document.getElementsByClassName("carousel-slide");
    if (!slides || slides.length === 0) return;

    for (let i = 0; i < slides.length; i++) {
        slides[i].classList.remove("active");
    }

    slideIndex = (slideIndex + 1) % slides.length;
    slides[slideIndex].classList.add("active");
}

function initAutoCarousel() {
    const slides = document.getElementsByClassName("carousel-slide");
    if (!slides || slides.length === 0) return;

    for (let i = 0; i < slides.length; i++) {
        slides[i].classList.remove("active");
    }
    slideIndex = 0;
    slides[0].classList.add("active");

    if (carouselTimer) clearInterval(carouselTimer);
    carouselTimer = setInterval(showNextSlide, 3500);
}

// -------------------------------------------------------------
// DYNAMIC CAROUSEL LOADER & ADMIN SLIDESHOW EDITOR (ALL ADMINS)
// -------------------------------------------------------------
function renderMainCarousel(images) {
    const container = document.getElementById('main-carousel');
    if (!container) return;

    const validImages = Array.isArray(images) && images.length > 0
        ? images.map(u => String(u).trim()).filter(Boolean)
        : DEFAULT_CAROUSEL_IMAGES;

    const currentImgs = Array.from(container.querySelectorAll('.carousel-slide img')).map(img => img.getAttribute('src') || '');
    const isUnchanged = currentImgs.length === validImages.length &&
        currentImgs.every((src, idx) => src === validImages[idx]);
    if (isUnchanged) return;

    container.innerHTML = '';
    validImages.forEach((url, idx) => {
        const slide = document.createElement('div');
        slide.className = `carousel-slide fade${idx === 0 ? ' active' : ''}`;
        const img = document.createElement('img');
        img.src = url;
        img.alt = `Featured Slide ${idx + 1}`;
        slide.appendChild(img);
        container.appendChild(slide);
    });

    initAutoCarousel();
}

async function loadCarouselImages() {
    try {
        const data = await apiRequest('/carousel');
        if (data && Array.isArray(data.images) && data.images.length > 0) {
            renderMainCarousel(data.images);
        }
    } catch (err) {
        console.warn('Could not load saved carousel images, using defaults:', err.message);
    }
}

async function loadAdminCarouselEditor() {
    const listEl = document.getElementById('admin-carousel-editor-list');
    if (!listEl) return;
    listEl.innerHTML = '<p class="subtitle text-center" style="padding: 24px 0;"><i class="fa-solid fa-spinner fa-spin"></i> Loading slideshow images...</p>';

    try {
        const data = await apiRequest('/carousel');
        state.adminCarouselImages = (data && Array.isArray(data.images) && data.images.length > 0)
            ? [...data.images]
            : [...DEFAULT_CAROUSEL_IMAGES];
    } catch (err) {
        state.adminCarouselImages = [...DEFAULT_CAROUSEL_IMAGES];
        showToast('Could not fetch saved slideshow: ' + err.message, 'error');
    }
    renderAdminCarouselEditor();
}

function renderAdminCarouselEditor() {
    const listEl = document.getElementById('admin-carousel-editor-list');
    if (!listEl) return;

    if (!Array.isArray(state.adminCarouselImages) || state.adminCarouselImages.length === 0) {
        state.adminCarouselImages = [''];
    }

    listEl.innerHTML = '';
    state.adminCarouselImages.forEach((url, idx) => {
        const row = document.createElement('div');
        row.className = 'carousel-editor-item';

        const thumbBox = document.createElement('div');
        thumbBox.className = 'carousel-thumb-box';
        const previewImg = document.createElement('img');
        previewImg.id = `carousel-thumb-${idx}`;
        previewImg.alt = `Slide ${idx + 1}`;
        const fallbackBadge = document.createElement('span');
        fallbackBadge.className = 'carousel-thumb-fallback';
        fallbackBadge.innerHTML = '<i class="fa-solid fa-image"></i><span>No Preview</span>';

        if (url && url.trim()) {
            previewImg.src = url.trim();
            fallbackBadge.style.display = 'none';
        } else {
            previewImg.style.display = 'none';
        }

        previewImg.onload = () => {
            previewImg.style.display = 'block';
            fallbackBadge.style.display = 'none';
        };
        previewImg.onerror = () => {
            previewImg.style.display = 'none';
            fallbackBadge.style.display = 'flex';
        };
        thumbBox.appendChild(previewImg);
        thumbBox.appendChild(fallbackBadge);

        const fieldsCol = document.createElement('div');
        fieldsCol.className = 'carousel-editor-fields';

        const badgeLabel = document.createElement('div');
        badgeLabel.className = 'carousel-slide-badge';
        badgeLabel.innerHTML = `<i class="fa-solid fa-photo-film"></i> Slide #${idx + 1}`;

        const urlInput = document.createElement('input');
        urlInput.type = 'url';
        urlInput.id = `admin-carousel-url-${idx}`;
        urlInput.className = 'carousel-url-input';
        urlInput.placeholder = 'Enter image URL (e.g. https://... or /banner.jpg)';
        urlInput.value = url || '';
        urlInput.addEventListener('input', (e) => updateAdminCarouselSlideUrl(idx, e.target.value));

        fieldsCol.appendChild(badgeLabel);
        fieldsCol.appendChild(urlInput);

        const actionsCol = document.createElement('div');
        actionsCol.className = 'carousel-item-actions';

        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'btn btn-secondary btn-sm';
        upBtn.innerHTML = '<i class="fa-solid fa-arrow-up"></i>';
        upBtn.title = 'Move Slide Up';
        upBtn.disabled = idx === 0;
        upBtn.onclick = () => moveAdminCarouselSlide(idx, -1);

        const downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'btn btn-secondary btn-sm';
        downBtn.innerHTML = '<i class="fa-solid fa-arrow-down"></i>';
        downBtn.title = 'Move Slide Down';
        downBtn.disabled = idx === state.adminCarouselImages.length - 1;
        downBtn.onclick = () => moveAdminCarouselSlide(idx, 1);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        delBtn.title = 'Remove Slide';
        delBtn.disabled = state.adminCarouselImages.length <= 1;
        delBtn.onclick = () => removeAdminCarouselSlide(idx);

        actionsCol.appendChild(upBtn);
        actionsCol.appendChild(downBtn);
        actionsCol.appendChild(delBtn);

        row.appendChild(thumbBox);
        row.appendChild(fieldsCol);
        row.appendChild(actionsCol);
        listEl.appendChild(row);
    });
}

function updateAdminCarouselSlideUrl(idx, val) {
    state.adminCarouselImages[idx] = val;
    const previewImg = document.getElementById(`carousel-thumb-${idx}`);
    if (!previewImg) return;
    const fallbackBadge = previewImg.nextElementSibling;
    const clean = (val || '').trim();
    if (!clean) {
        previewImg.style.display = 'none';
        if (fallbackBadge) fallbackBadge.style.display = 'flex';
        return;
    }
    previewImg.style.display = 'block';
    if (fallbackBadge) fallbackBadge.style.display = 'none';
    previewImg.src = clean;
}

function addAdminCarouselSlide() {
    if (state.adminCarouselImages.length >= 12) {
        showToast('Maximum 12 slideshow images allowed.', 'error');
        return;
    }
    state.adminCarouselImages.push('');
    renderAdminCarouselEditor();
    const newIdx = state.adminCarouselImages.length - 1;
    const newInput = document.getElementById(`admin-carousel-url-${newIdx}`);
    if (newInput) newInput.focus();
}

function moveAdminCarouselSlide(idx, delta) {
    const target = idx + delta;
    if (target < 0 || target >= state.adminCarouselImages.length) return;
    const arr = state.adminCarouselImages;
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    renderAdminCarouselEditor();
}

function removeAdminCarouselSlide(idx) {
    if (state.adminCarouselImages.length <= 1) {
        showToast('At least 1 slideshow image is required.', 'error');
        return;
    }
    state.adminCarouselImages.splice(idx, 1);
    renderAdminCarouselEditor();
}

function resetDefaultCarouselSlides() {
    state.adminCarouselImages = [...DEFAULT_CAROUSEL_IMAGES];
    renderAdminCarouselEditor();
    showToast('Default 4 slideshow images loaded. Click Save Slideshow to publish.', 'info');
}

async function saveAdminCarouselSlides() {
    const cleaned = state.adminCarouselImages
        .map(u => (u || '').trim())
        .filter(Boolean);

    if (cleaned.length === 0) {
        showToast('Please enter at least 1 valid slideshow image URL.', 'error');
        return;
    }

    for (const url of cleaned) {
        if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) {
            showToast(`Invalid URL "${url}". Start URLs with https://, http://, or /.`, 'error');
            return;
        }
    }

    try {
        const res = await apiRequest('/carousel', {
            method: 'PUT',
            body: JSON.stringify({ images: cleaned })
        });
        state.adminCarouselImages = [...res.images];
        renderAdminCarouselEditor();
        renderMainCarousel(res.images);
        showToast(res.message || 'Home slideshow images saved!', 'success');
    } catch (err) {
        showToast('Failed to save slideshow images: ' + err.message, 'error');
    }
}
