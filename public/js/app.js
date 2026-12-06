// Main Application Controller for CLN Questions
const app = {
  state: {
    currentView: 'home',
    user: null,
    courses: [],
    currentCourseId: null,
    currentChapterId: null,
    lastQuizResults: null,
    contentTree: { courses: [], chapters: [], quizzes: [], questions: [] }
  },

  async init() {
    this.setupEventListeners();
    await this.checkAuth();
    await this.loadCourses();
    if (typeof arena !== 'undefined' && arena.init) {
      arena.init();
    }

    // Detect if user arrived via direct arena link (/arena, /sunday-arena, #arena, ?arena=1)
    const path = window.location.pathname.toLowerCase();
    const hash = window.location.hash.toLowerCase();
    const params = new URLSearchParams(window.location.search);
    const isArenaRoute = path.includes('/arena') || path.includes('/sunday-arena') || hash === '#arena' || params.has('arena');

    if (isArenaRoute) {
      this.handleDirectArenaRoute();
    } else {
      this.showView('home');
    }
  },

  setupEventListeners() {
    window.addEventListener('cln:user-suspended', (e) => {
      if (this.state.user) {
        if (e.detail && e.detail.trialExpired) {
          this.state.user.hoursLeft = 0;
        } else {
          this.state.user.status = 'SUSPENDED';
        }
      }
      this.showView('suspended');
    });

    // Browser back/forward navigation support
    window.addEventListener('popstate', (e) => {
      const p = window.location.pathname.toLowerCase();
      if (p.includes('/arena') || p.includes('/sunday-arena')) {
        this.showView('arena');
      } else {
        this.showView('home');
      }
    }); // cln:popstate-arena

    window.addEventListener('cln:auth-expired', (e) => {
      this.state.user = null;
      API.clearToken();
      this.renderNavUserArea();
      this.showView('login');
      const loginErr = document.getElementById('login-error');
      if (loginErr) {
        loginErr.textContent = 'Your session has expired or is invalid. Please log in again.';
        loginErr.style.display = 'block';
      }
    });
  },

  async checkAuth() {
    const user = API.getUser();
    this.state.user = user;
    this.renderNavUserArea();

    if (API.getToken()) {
      try {
        const freshUser = await API.getProfile();
        if (freshUser) {
          this.state.user = freshUser;
          this.renderNavUserArea();
        }
      } catch (err) {
        // If profile fetch fails due to token invalidation or expiry, clear stale state (excluding trial expiration)
        if (err.message && (err.message.toLowerCase().includes('token') || err.message.toLowerCase().includes('unauthorized') || (err.message.toLowerCase().includes('expired') && !err.message.toLowerCase().includes('trial')))) {
          API.clearToken();
          this.state.user = null;
          this.renderNavUserArea();
        }
      }
    } else {
      this.state.user = null;
      this.renderNavUserArea();
    }
  },


  handleDirectArenaRoute() {
    if (this.state.user) {
      this.showView('arena');
      this.showToast(`Welcome back, ${this.state.user.fullName}! Entering Sunday Grand Arena...`, 'info');
    } else {
      this.showArenaAuthGate('register');
    }
  },

  showArenaAuthGate(mode = 'register') {
    this.state.redirectAfterAuth = 'arena';
    try {
      sessionStorage.setItem('cln_post_auth_redirect', 'arena');
    } catch (e) {}

    const bannerHtml = `
      <div style="background: linear-gradient(135deg, #1e3a8a, #2563eb); color:#fff; border-radius:14px; padding:18px 20px; margin-bottom:20px; text-align:center; box-shadow:0 8px 24px rgba(37,99,235,0.25);">
        <div style="font-size:2rem; margin-bottom:4px;">🏆</div>
        <h2 style="font-size:1.25rem; font-weight:900; color:#fff; margin:0 0 6px;">Sunday Grand Arena: Freshman Championship</h2>
        <p style="font-size:0.88rem; opacity:0.92; margin:0 auto; max-width:380px; line-height:1.45;">
          Join freshmen nationwide in tonight's synchronized competition! Please log in or create your student account to enter the arena.
        </p>
      </div>
    `;

    const loginBanner = document.getElementById('arena-auth-banner-login');
    const regBanner = document.getElementById('arena-auth-banner-reg');
    if (loginBanner) {
      loginBanner.innerHTML = bannerHtml;
      loginBanner.style.display = 'block';
    }
    if (regBanner) {
      regBanner.innerHTML = bannerHtml;
      regBanner.style.display = 'block';
    }

    if (mode === 'login') {
      this.showView('login');
      const submitBtn = document.querySelector('#form-login button[type="submit"]');
      if (submitBtn) submitBtn.innerText = 'Log In & Enter Arena 🏆';
    } else {
      this.showView('register');
      const submitBtn = document.querySelector('#form-register button[type="submit"]');
      if (submitBtn) submitBtn.innerText = 'Create Account & Enter Arena 🏆';
    }
  },

  copyArenaDirectLink() {
    const url = `${window.location.origin}/arena`;
    const textToCopy = `🏆 Sunday Grand Arena: Freshman Championship\nJoin tonight's live synchronized competition at 8:00 PM (EAT):\n${url}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textToCopy).then(() => {
        this.showToast('📋 Arena direct link copied! Ready to share on Telegram or WhatsApp.', 'success');
      }).catch(() => {
        prompt('Copy Arena Link:', url);
      });
    } else {
      prompt('Copy Arena Link:', url);
    }
  },

  renderNavUserArea() {
    const area = document.getElementById('nav-user-area');
    const user = this.state.user;

    const studentNavs = document.querySelectorAll('.student-only');
    const adminNavs = document.querySelectorAll('.admin-only');

    if (user) {
      const isAdmin = user.email === 'admin@cln.edu.et';

      studentNavs.forEach(el => el.style.display = isAdmin ? 'none' : 'block');
      adminNavs.forEach(el => el.style.display = isAdmin ? 'block' : 'none');

      let planBadge = '';
      if (!isAdmin) {
        if (user.isPaid) {
          planBadge = `<span class="status-badge status-paid" style="font-size:0.74rem; padding:2px 8px; text-transform:none;" title="Full Semester Member">👑 Semester</span>`;
        } else if (user.hoursLeft > 0) {
          planBadge = `<span class="status-badge status-trial" style="font-size:0.74rem; padding:2px 8px; cursor:pointer; text-transform:none;" onclick="app.showTrialUpgradeInfo()" title="Click to view upgrade information">⏳ ${user.hoursLeft}h left</span>`;
        } else {
          planBadge = `<span class="status-badge status-expired" style="font-size:0.74rem; padding:2px 8px; cursor:pointer; text-transform:none;" onclick="app.showTrialUpgradeInfo()" title="Trial expired">⌛ Upgrade</span>`;
        }
      }

      area.innerHTML = `
        <div class="user-pill">
          <span class="user-pill-name">${this.escapeHtml(user.fullName)} ${isAdmin ? '(Admin)' : ''}</span>
          ${planBadge}
          ${!isAdmin ? `<span class="xp-badge">⚡ ${user.totalXp || 0} XP</span>` : ''}
          <button class="btn-nav-logout" onclick="app.handleLogout()" title="Log out of account">Log Out</button>
        </div>
      `;
    } else {
      studentNavs.forEach(el => el.style.display = 'none');
      adminNavs.forEach(el => el.style.display = 'none');

      area.innerHTML = `
        <div style="display:flex; gap:10px; align-items:center;">
          <button class="btn btn-sm btn-primary" onclick="app.showView('register')">Register</button>
          <button class="btn btn-sm btn-secondary" style="color:#fff; border-color:rgba(255,255,255,0.4);" onclick="app.showView('login')">Log In</button>
        </div>
      `;
    }
  },

  showView(viewName) {
    this.state.currentView = viewName;

    // Clean up arena auth banners if navigating away from auth
    if (viewName !== 'login' && viewName !== 'register') {
      const loginBanner = document.getElementById('arena-auth-banner-login');
      const regBanner = document.getElementById('arena-auth-banner-reg');
      if (loginBanner) loginBanner.style.display = 'none';
      if (regBanner) regBanner.style.display = 'none';
      const loginBtn = document.querySelector('#form-login button[type="submit"]');
      if (loginBtn) loginBtn.innerText = 'Log In';
      const regBtn = document.querySelector('#form-register button[type="submit"]');
      if (regBtn) regBtn.innerText = 'Create Student Account';
    }

    // Keep address bar in sync for direct link sharing
    try {
      if (viewName === 'arena') {
        if (!window.location.pathname.includes('/arena')) {
          window.history.pushState({ view: 'arena' }, '', '/arena');
        }
      } else if (viewName === 'home') {
        if (window.location.pathname.includes('/arena')) {
          window.history.pushState({ view: 'home' }, '', '/');
        }
      }
    } catch (e) {}

    // Hide all sections
    document.querySelectorAll('.view-section').forEach(sec => sec.style.display = 'none');

    // Update active nav links
    document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));

    const targetSection = document.getElementById(`view-${viewName}`);
    if (targetSection) {
      targetSection.style.display = 'block';
    }

    // Stop arena polling if navigating away
    if (typeof arena !== 'undefined' && arena.stopPolling) {
      if (viewName !== 'arena') {
        arena.stopPolling();
      }
    }

    // Dismiss arena drawer if open and toggle trigger visibility
    if (typeof arena !== 'undefined' && arena.toggleSidebar) {
      arena.toggleSidebar(false);
    }
    const sideTrigger = document.getElementById('arena-sidebar-trigger');
    if (sideTrigger) {
      sideTrigger.style.display = (viewName === 'arena' || viewName === 'quiz') ? 'none' : 'flex';
    }
    if (viewName === 'quiz') {
      document.body.classList.add('in-quiz-mode');
    } else {
      document.body.classList.remove('in-quiz-mode');
    }
    if (viewName !== 'suspended') {
      this.state.justRegistered = false;
    }

    // View specific logic
    if (viewName === 'home') {
      this.renderHomeCourses();
      this.loadCourses().then(() => this.renderHomeCourses());
    } else if (viewName === 'courses') {
      this.renderCoursesList();
      this.loadCourses().then(() => this.renderCoursesList());
    } else if (viewName === 'arena') {
      if (typeof arena !== 'undefined' && arena.startPolling) {
        arena.startPolling();
      }
    } else if (viewName === 'dashboard') {
      this.loadStudentDashboard();
    } else if (viewName === 'history') {
      this.loadStudentHistory();
    } else if (viewName === 'admin') {
      this.loadAdminPanel();
    } else if (viewName === 'suspended') {
      this.renderSuspendedView();
    }

    window.scrollTo(0, 0);
  },

  handleStartPracticingFree() {
    if (this.state.user) {
      if (this.state.user.email === 'admin@cln.edu.et') {
        this.showView('admin');
      } else {
        this.showView('courses');
      }
    } else {
      this.showView('register');
    }
  },

  // AUTH HANDLERS
  async handleRegister(e) {
    e.preventDefault();
    const errorEl = document.getElementById('reg-error');
    errorEl.style.display = 'none';

    const fullName = document.getElementById('reg-fullname').value;
    const email = document.getElementById('reg-email').value;
    const phone = document.getElementById('reg-phone').value;
    const password = document.getElementById('reg-password').value;
    const marketingConsent = document.getElementById('reg-marketing').checked;

    try {
      const res = await API.register(fullName, email, phone, password, marketingConsent);
      this.state.user = res.user;
      this.renderNavUserArea();

      const redirect = this.state.redirectAfterAuth || (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('cln_post_auth_redirect'));
      if (redirect === 'arena') {
        this.state.redirectAfterAuth = null;
        try { sessionStorage.removeItem('cln_post_auth_redirect'); } catch(e){}
        this.state.justRegistered = true;
        this.showView('arena');
        this.showToast(`Welcome, ${res.user.fullName}! Your free 3-day trial is active and you are checked into tonight's Sunday Grand Arena! 🏆`, 'success');
        return;
      }

      this.state.justRegistered = true;
      this.showView('suspended');
      this.showToast(`Welcome, ${res.user.fullName}! Choose a semester package or start your 3-day free trial.`, 'success');
    } catch (err) {
      errorEl.innerText = err.message;
      errorEl.style.display = 'block';
    }
  },

  async handleLogin(e) {
    e.preventDefault();
    const errorEl = document.getElementById('login-error');
    errorEl.style.display = 'none';

    const loginIdentifier = document.getElementById('login-identifier').value;
    const password = document.getElementById('login-password').value;

    try {
      const res = await API.login(loginIdentifier, password);
      this.state.user = res.user;
      this.renderNavUserArea();

      const redirect = this.state.redirectAfterAuth || (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('cln_post_auth_redirect'));
      if (redirect === 'arena') {
        this.state.redirectAfterAuth = null;
        try { sessionStorage.removeItem('cln_post_auth_redirect'); } catch(e){}
        this.showView('arena');
        this.showToast(`Welcome back, ${res.user.fullName}! Entering Sunday Grand Arena...`, 'success');
        return;
      }

      if (res.user.email === 'admin@cln.edu.et') {
        this.showView('admin');
      } else {
        this.showView('dashboard');
      }
    } catch (err) {
      const isTrialExpired = (err.data && err.data.trialExpired) || 
                             (err.message && (err.message.toLowerCase().includes('trial') || err.message.toLowerCase().includes('72-hour')));
      const isSuspended = (err.data && err.data.suspended) || 
                          (err.message && err.message.toLowerCase().includes('suspend'));

      if (isTrialExpired || isSuspended) {
        // Automatically switch to the packages & payment view
        this.showView('suspended');
        this.showToast('Your 3-day free trial has concluded. Please select a semester bundle below.', 'info');

        // Also render rich upgrade card on the login form in case they return to it
        errorEl.innerHTML = `
          <div style="background:#fef2f2; border:1.5px solid #f87171; border-radius:10px; padding:14px; text-align:left; margin:6px 0;">
            <div style="font-weight:800; color:#b91c1c; font-size:0.95rem; margin-bottom:4px; display:flex; align-items:center; gap:6px;">
              <span>⌛</span> <span>3-Day Free Trial Ended</span>
            </div>
            <p style="font-size:0.83rem; color:#4b5563; margin:0 0 10px; line-height:1.4;">
              Your 72-hour free trial has ended. Select a semester bundle (Solo 380 ETB, Dorm Squad 1,200 ETB, Section Deal 2,000 ETB) and pay via CBE (1000253063452) or Telebirr (0950113361) to activate full access.
            </p>
            <button type="button" class="btn btn-primary" onclick="app.showView('suspended')" style="width:100%; font-size:0.85rem; font-weight:700; padding:9px; background:#2563eb;">
              👑 View Semester Packages & Payment Details →
            </button>
          </div>
        `;
      } else {
        errorEl.innerText = err.message;
      }
      errorEl.style.display = 'block';
    }
  },

  handleLogout() {
    API.clearToken();
    this.state.user = null;
    this.renderNavUserArea();
    this.showView('home');
  },

  // COURSES RENDERERS
  async loadCourses() {
    try {
      const data = await API.getCourses();
      const raw = data.courses || [];
      this.state.courses = raw.filter(c => c.id !== 'c_arena' && !c.id.startsWith('c_arena'));
    } catch (err) {
      console.error('Failed to fetch courses:', err);
    }
  },

  renderHomeCourses() {
    const grid = document.getElementById('home-courses-grid');
    if (!grid) return;

    const featured = this.state.courses.slice(0, 6);

    grid.innerHTML = featured.map(c => {
      const chCount = Number(c.chapter_count ?? 0);
      const chLabel = chCount <= 1 ? `${chCount} Chapter` : `${chCount} Chapters`;
      return `
      <div class="course-card">
        <img class="course-img" src="${c.image_url || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=500'}" alt="${c.name}">
        <div class="course-body">
          ${c.is_private === 1 ? `<div style="margin-bottom:6px;"><span style="background:rgba(124, 58, 237, 0.12); color:#7c3aed; border:1px solid rgba(124, 58, 237, 0.3); font-size:0.72rem; padding:3px 8px; border-radius:999px; font-weight:700; display:inline-flex; align-items:center; gap:4px;">🔒 Private (Admin Only)</span></div>` : ''}
          <h3 class="course-title">${c.name}</h3>
          <p class="course-desc">${c.description}</p>
          <div class="course-meta">
            <span>📚 ${chLabel}</span>
            <button class="btn btn-primary btn-sm" onclick="app.showCourseDetail('${c.id}')">Practice →</button>
          </div>
        </div>
      </div>
    `;
    }).join('');
  },

  renderCoursesList() {
    const grid = document.getElementById('courses-list-grid');
    if (!grid) return;

    grid.innerHTML = this.state.courses.map(c => {
      const chCount = Number(c.chapter_count ?? 0);
      const chLabel = chCount <= 1 ? `${chCount} Chapter` : `${chCount} Chapters`;
      return `
      <div class="course-card">
        <img class="course-img" src="${c.image_url || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=500'}" alt="${c.name}">
        <div class="course-body">
          ${c.is_private === 1 ? `<div style="margin-bottom:6px;"><span style="background:rgba(124, 58, 237, 0.12); color:#7c3aed; border:1px solid rgba(124, 58, 237, 0.3); font-size:0.72rem; padding:3px 8px; border-radius:999px; font-weight:700; display:inline-flex; align-items:center; gap:4px;">🔒 Private (Admin Only)</span></div>` : ''}
          <h3 class="course-title">${c.name}</h3>
          <p class="course-desc">${c.description}</p>
          <div class="course-meta">
            <span>📚 ${chLabel}</span>
            <button class="btn btn-primary btn-sm" onclick="app.showCourseDetail('${c.id}')">Explore Chapters →</button>
          </div>
        </div>
      </div>
    `;
    }).join('');
  },

  async showCourseDetail(courseId) {
    this.state.currentCourseId = courseId;
    try {
      const data = await API.getCourseDetails(courseId);
      const c = data.course;
      const chapters = data.chapters || [];

      const headerEl = document.getElementById('course-header-card');
      headerEl.innerHTML = `
        <img src="${c.image_url || 'https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=500'}" style="width:120px; height:120px; object-fit:cover; border-radius:12px;" alt="${this.escapeHtml(c.name)}">
        <div style="flex:1;">
          <span class="brand-badge" style="${c.is_private === 1 ? 'background:#7c3aed; color:#fff;' : ''}">${c.is_private === 1 ? '🔒 PRIVATE ADVANCED COURSE • MEng 31xx' : 'FRESHMAN COURSE'}</span>
          <h2 style="font-size:1.8rem; font-weight:800; margin:6px 0;">${this.escapeHtml(c.name)}</h2>
          <p style="opacity:0.9; font-size:0.95rem;">${this.escapeHtml(c.description)}</p>
        </div>
      `;

      const gridEl = document.getElementById('chapters-list-grid');
      if (!chapters || chapters.length === 0) {
        gridEl.innerHTML = `
          <div class="card" style="text-align:center; padding:32px 16px; grid-column:1/-1;">
            <p style="color:var(--text-muted); font-size:1rem; margin-bottom:16px;">No chapters have been published for this course yet.</p>
            <button class="btn btn-secondary" onclick="app.showView('courses')">← Back to All Courses</button>
          </div>
        `;
      } else {
        gridEl.innerHTML = chapters.map(ch => {
          let statusBadge = '';
          let lockNotice = '';
          let actionBtn = '';

          if (ch.is_completed) {
            statusBadge = `
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:6px;">
                <span class="status-badge status-paid" style="font-size:0.75rem;">✅ Completed</span>
                <span style="font-weight:700; color:var(--navy); font-size:0.85rem;">Score: ${ch.best_score}%</span>
                ${ch.attempts_count > 1 ? `<span style="font-size:0.75rem; color:var(--text-muted);">(${ch.attempts_count} attempts)</span>` : ''}
              </div>
            `;
            actionBtn = `<button class="btn btn-primary btn-sm" onclick="app.showChapterDetail('${ch.id}')">Practice Again ↺</button>`;
          } else if (ch.is_unlocked) {
            statusBadge = `
              <div style="display:flex; align-items:center; gap:8px; margin-top:6px;">
                <span class="status-badge status-paid" style="font-size:0.75rem;">🟢 Quiz Available</span>
              </div>
            `;
            actionBtn = `<button class="btn btn-success btn-sm" style="background:#16a34a; font-weight:700;" onclick="app.showChapterDetail('${ch.id}')">Start Quiz 🚀</button>`;
          } else {
            statusBadge = `
              <div style="display:flex; align-items:center; gap:8px; margin-top:6px;">
                <span class="status-badge" style="background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; font-size:0.75rem;">🔒 Locked</span>
              </div>
            `;
            lockNotice = `
              <div style="color:#64748b; font-size:0.82rem; margin-top:6px; font-weight:600; display:flex; align-items:center; gap:5px;">
                <span>🔒</span> <span>${this.escapeHtml(ch.locked_reason || 'Complete previous chapter quiz to unlock.')}</span>
              </div>
            `;
            actionBtn = `<button class="btn btn-secondary btn-sm" style="opacity:0.6; cursor:not-allowed;" onclick="app.showLockedAlert('${this.escapeHtml(ch.locked_reason || 'Complete previous chapter quiz to unlock this chapter.')}')">🔒 Locked</button>`;
          }

          return `
            <div class="card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px; margin-bottom:0; ${!ch.is_unlocked ? 'opacity:0.85; background:#f8fafc;' : ''}">
              ${ch.image_url ? `<img src="${ch.image_url}" style="width:68px; height:68px; object-fit:cover; border-radius:8px; border:1px solid var(--border);" alt="${this.escapeHtml(ch.name)}">` : ''}
              <div style="flex:1; min-width:200px;">
                <span class="brand-badge" style="font-size:0.72rem; padding:2px 6px;">CHAPTER ${ch.chapter_order}</span>
                <h4 style="font-size:1.1rem; font-weight:700; color:var(--navy); margin-top:4px;">${this.escapeHtml(ch.name)}</h4>
                <p style="color:var(--text-muted); font-size:0.85rem; margin-top:2px;">${this.escapeHtml(ch.description || '')}</p>
                ${statusBadge}
                ${lockNotice}
              </div>
              <div>
                ${actionBtn}
              </div>
            </div>
          `;
        }).join('');
      }

      this.showView('course-detail');
    } catch (err) {
      alert('Failed to load course details: ' + err.message);
    }
  },

  async showChapterDetail(chapterId) {
    this.state.currentChapterId = chapterId;
    try {
      const data = await API.getChapterDetails(chapterId);
      const ch = data.chapter;
      const quizzes = data.quizzes || [];

      const container = document.getElementById('chapter-detail-content');
      container.innerHTML = `
        <div class="card" style="margin-bottom:24px; display:flex; gap:16px; align-items:center; flex-wrap:wrap;">
          ${ch.image_url ? `<img src="${ch.image_url}" style="width:80px; height:80px; object-fit:cover; border-radius:10px; border:1px solid var(--border);" alt="${this.escapeHtml(ch.name)}">` : ''}
          <div style="flex:1; min-width:220px;">
            <span class="brand-badge" style="font-size:0.72rem; padding:2px 6px;">CHAPTER ${ch.chapter_order}</span>
            <h2 style="font-size:1.5rem; font-weight:800; color:var(--navy); margin-top:4px;">${this.escapeHtml(ch.name)}</h2>
            <p style="color:var(--text-muted); margin-top:6px;">${this.escapeHtml(ch.description || '')}</p>
            ${!ch.is_unlocked ? `
              <div style="margin-top:10px; padding:10px 14px; background:#fef2f2; border:1px solid #fecaca; border-radius:8px; color:#b91c1c; font-size:0.88rem; font-weight:600; display:flex; align-items:center; gap:8px;">
                <span>🔒</span>
                <span>${this.escapeHtml(ch.locked_reason || 'Complete previous chapter quiz to unlock.')}</span>
              </div>
            ` : ''}
          </div>
        </div>

        <h3 style="font-size:1.2rem; font-weight:700; color:var(--navy); margin-bottom:16px;">Chapter Quizzes</h3>
        ${!quizzes || quizzes.length === 0 ? `
          <div class="card" style="text-align:center; padding:32px 16px;">
            <p style="color:var(--text-muted); font-size:1rem; margin-bottom:16px;">No quizzes have been published for this chapter yet.</p>
            <button class="btn btn-secondary" onclick="app.showCourseDetail('${ch.course_id}')">← Back to Course</button>
          </div>
        ` : quizzes.map(q => {
          let quizBadge = '';
          let quizAction = '';
          let quizNotice = '';

          if (q.is_completed) {
            quizBadge = `<span class="status-badge status-paid" style="font-size:0.78rem;">✅ Completed</span>`;
            quizAction = `<button class="btn btn-primary" onclick="app.startChapterQuiz('${q.id}')">Retake Quiz ↺</button>`;
          } else if (q.is_unlocked) {
            quizBadge = `<span class="status-badge status-paid" style="font-size:0.78rem;">🟢 Quiz Available</span>`;
            quizAction = `<button class="btn btn-success btn-lg" style="background:#16a34a; font-weight:700;" onclick="app.startChapterQuiz('${q.id}')">Take Quiz 🚀</button>`;
          } else {
            quizBadge = `<span class="status-badge" style="background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; font-size:0.78rem;">🔒 Locked</span>`;
            quizNotice = `
              <div style="color:#64748b; font-size:0.85rem; font-weight:600; margin-top:8px;">
                🔒 ${this.escapeHtml(q.locked_reason || 'Complete previous chapter quiz to unlock.')}
              </div>
            `;
            quizAction = `<button class="btn btn-secondary btn-lg" style="opacity:0.6; cursor:not-allowed;" onclick="app.showLockedAlert('${this.escapeHtml(q.locked_reason || 'Complete previous chapter quiz to unlock this quiz.')}')">🔒 Locked</button>`;
          }

          return `
            <div class="card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px; margin-bottom:16px; ${!q.is_unlocked ? 'opacity:0.85; background:#f8fafc;' : ''}">
              <div style="flex:1; min-width:220px;">
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px;">
                  <h4 style="font-size:1.15rem; font-weight:700; color:var(--navy); margin:0;">${this.escapeHtml(q.title)}</h4>
                  ${quizBadge}
                </div>
                ${q.is_completed ? `
                  <div style="font-size:0.95rem; font-weight:800; color:var(--navy); margin-top:4px;">
                    Score: ${q.best_score}%
                    <span style="font-size:0.78rem; font-weight:400; color:var(--text-muted); margin-left:6px;">(Best of ${q.attempts_count} attempt${q.attempts_count > 1 ? 's' : ''})</span>
                  </div>
                ` : ''}
                <div style="font-size:0.88rem; color:var(--text-muted); margin-top:6px; display:flex; flex-wrap:wrap; gap:8px;">
                  <span>⏱️ ${q.time_limit} Min</span> • 
                  <span>❓ ${q.question_count} Questions</span> • 
                  <span class="brand-badge" style="font-size:0.75rem; padding:2px 6px;">${q.difficulty}</span>
                </div>
                ${quizNotice}
              </div>
              <div>
                ${quizAction}
              </div>
            </div>
          `;
        }).join('')}
      `;

      this.showView('chapter-detail');
    } catch (err) {
      alert('Failed to load chapter quizzes: ' + err.message);
    }
  },

  startChapterQuiz(quizId) {
    if (!this.state.user) {
      alert('Please register or log in to a student account to take timed practice quizzes.');
      this.showView('register');
      return;
    }
    quizEngine.start(quizId);
  },

  showLockedAlert(msg) {
    alert('🔒 Quiz Locked\n\n' + (msg || 'Please complete the previous chapter quiz to unlock this quiz.'));
  },

  // RESULTS & REVIEW
  showQuizResults(results) {
    this.state.lastQuizResults = results;

    document.getElementById('results-score-main').innerText = `${results.score} / ${results.totalQuestions}`;
    document.getElementById('results-percentage').innerText = `${results.percentage}% Accuracy`;
    document.getElementById('results-xp-earned').innerText = `+${results.xpEarned} XP Earned!`;

    if (this.state.user) {
      this.state.user.totalXp = results.newTotalXp;
      API.setUser(this.state.user);
      this.renderNavUserArea();
    }

    // Celebratory progressive unlock banner
    const unlockContainer = document.getElementById('results-unlock-banner-container');
    const continueBtn = document.getElementById('btn-next-chapter-action');

    if (results.unlockedNextChapter) {
      const nextCh = results.unlockedNextChapter;
      this.state.nextUnlockedChapter = nextCh;

      if (unlockContainer) {
        unlockContainer.innerHTML = `
          <div class="card" style="background:linear-gradient(135deg, #10b981, #059669); color:#fff; border-radius:14px; padding:22px; text-align:center; box-shadow:0 6px 18px rgba(16,185,129,0.35);">
            <div style="font-size:2.2rem; margin-bottom:6px;">🎉 🚀</div>
            <h3 style="font-size:1.3rem; font-weight:800; margin-bottom:6px; color:#fff;">Next Chapter Unlocked!</h3>
            <p style="font-size:0.95rem; opacity:0.95; margin-bottom:14px; max-width:480px; margin-left:auto; margin-right:auto;">
              You completed this chapter quiz! <strong>${this.escapeHtml(nextCh.chapterName)}</strong> is now unlocked and available for you to practice.
            </p>
            <button class="btn" style="background:#fff; color:#065f46; font-weight:800; padding:10px 24px; border-radius:8px; border:none; box-shadow:0 2px 8px rgba(0,0,0,0.15);" onclick="app.continueToNextChapter()">
              Continue to Next Chapter →
            </button>
          </div>
        `;
        unlockContainer.style.display = 'block';
      }

      if (continueBtn) {
        continueBtn.style.display = 'inline-block';
      }
    } else {
      if (unlockContainer) unlockContainer.style.display = 'none';
      if (continueBtn) continueBtn.style.display = 'none';
    }

    document.getElementById('review-answers-container').style.display = 'none';
    this.showView('results');
  },

  continueToNextChapter() {
    if (this.state.nextUnlockedChapter && this.state.nextUnlockedChapter.chapterId) {
      this.showChapterDetail(this.state.nextUnlockedChapter.chapterId);
    } else if (this.state.currentCourseId) {
      this.showCourseDetail(this.state.currentCourseId);
    } else {
      this.showView('courses');
    }
  },

  retryCurrentQuiz() {
    if (quizEngine.quiz && quizEngine.quiz.id) {
      quizEngine.start(quizEngine.quiz.id);
    } else {
      this.showView('courses');
    }
  },

  reviewAnswers() {
    const results = this.state.lastQuizResults;
    if (!results || !results.review) return;

    const container = document.getElementById('review-questions-list');
    container.innerHTML = results.review.map((item, idx) => `
      <div class="card" style="border-left: 4px solid ${item.isCorrect ? 'var(--green)' : 'var(--red)'};">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-weight:700; color:var(--text-muted);">Question ${idx + 1}</span>
            <span class="difficulty-badge difficulty-${(item.difficulty || 'medium').toLowerCase()}">${item.difficulty || 'Medium'}</span>
          </div>
          <span class="status-badge ${item.isCorrect ? 'status-active' : 'status-suspended'}">
            ${item.isCorrect ? '✓ CORRECT (+10 XP)' : '✗ INCORRECT (0 XP)'}
          </span>
        </div>

        <h4 style="font-size:1.05rem; font-weight:700; color:var(--navy); margin-bottom:16px;">${item.questionText}</h4>

        <div style="font-size:0.9rem; margin-bottom:12px;">
          <div>Your Answer: <strong style="color:${item.isCorrect ? 'var(--green)' : 'var(--red)'};">${item.selectedAnswer}</strong></div>
          <div>Correct Answer: <strong style="color:var(--green);">${item.correctAnswer}</strong></div>
        </div>

        ${item.explanation ? `
          <div style="background:var(--blue-soft); padding:12px; border-radius:8px; border:1px solid var(--blue-light); font-size:0.88rem;">
            <strong>Explanation:</strong> ${item.explanation}
          </div>
        ` : ''}
      </div>
    `).join('');

    document.getElementById('review-answers-container').style.display = 'block';
  },

  // STUDENT DASHBOARD & HISTORY
  async loadStudentDashboard() {
    try {
      const data = await API.getStudentDashboard();
      const user = data.user;
      const stats = data.stats;
      const recent = data.recentAttempts || [];

      document.getElementById('dash-student-name').innerText = user.full_name;
      document.getElementById('dash-xp').innerText = `${stats.totalXp} XP`;
      document.getElementById('dash-quizzes-count').innerText = stats.quizzesCompleted;
      document.getElementById('dash-avg-score').innerText = `${stats.averageScore}%`;

      // Update Sunday Arena dashboard highlight
      try {
        const arenaData = await API.getArenaCurrent();
        if (arenaData && arenaData.hasSession) {
          const badgeEl = document.getElementById('dash-arena-badge');
          const titleEl = document.getElementById('dash-arena-title');
          const timeEl = document.getElementById('dash-arena-timing');
          const btnEl = document.getElementById('dash-arena-btn');

          if (titleEl) titleEl.innerText = arenaData.title;

          if (arenaData.status === 'ACTIVE') {
            if (badgeEl) { badgeEl.innerText = '🔴 LIVE ROUND NOW'; badgeEl.style.background = '#e63946'; badgeEl.style.color = '#fff'; }
            if (timeEl) timeEl.innerText = `Question ${arenaData.currentQuestionIndex + 1} of ${arenaData.totalQuestions} in progress!`;
            if (btnEl) btnEl.innerText = 'Join Live Round Now →';
          } else if (arenaData.status === 'LOBBY') {
            if (badgeEl) { badgeEl.innerText = '🟢 LOBBY OPEN'; badgeEl.style.background = '#10b981'; badgeEl.style.color = '#fff'; }
            if (timeEl) timeEl.innerText = `${arenaData.participantCount} Freshmen waiting in lobby`;
            if (btnEl) btnEl.innerText = 'Enter Lobby Now →';
          } else if (arenaData.status === 'ENDED') {
            if (badgeEl) { badgeEl.innerText = '🏆 RESULTS REVEALED'; badgeEl.style.background = '#2563eb'; badgeEl.style.color = '#fff'; }
            if (timeEl) timeEl.innerText = 'Official standings and podium published';
            if (btnEl) btnEl.innerText = 'View Grand Podium →';
          } else {
            const dateStr = new Date(arenaData.scheduledAt).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
            if (badgeEl) { badgeEl.innerText = '🏆 SUNDAY ARENA'; badgeEl.style.background = '#ffd166'; badgeEl.style.color = 'var(--navy)'; }
            if (timeEl) timeEl.innerText = `Starts: ${dateStr}`;
            if (btnEl) btnEl.innerText = 'View Arena Lobby →';
          }
        }
      } catch (e) {
        // Safe ignore
      }

      // Render Difficulty Mastery Cards
      const diffContainer = document.getElementById('dash-difficulty-stats');
      if (diffContainer) {
        const diffStats = stats.difficultyStats || {
          Easy: { attempted: 0, correct: 0, accuracy: 0 },
          Medium: { attempted: 0, correct: 0, accuracy: 0 },
          Hard: { attempted: 0, correct: 0, accuracy: 0 }
        };

        const levels = [
          { key: 'Easy', label: 'Foundation', badgeClass: 'difficulty-easy', subtitle: 'Core definitions & basics' },
          { key: 'Medium', label: 'Application', badgeClass: 'difficulty-medium', subtitle: 'Standard reasoning & scenarios' },
          { key: 'Hard', label: 'Challenge', badgeClass: 'difficulty-hard', subtitle: 'Complex multi-step problems' }
        ];

        diffContainer.innerHTML = levels.map(lvl => {
          const s = diffStats[lvl.key] || { attempted: 0, correct: 0, accuracy: 0 };
          return `
            <div class="diff-stat-card card">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                <span class="difficulty-badge ${lvl.badgeClass}">${lvl.key} • ${lvl.label}</span>
                <span style="font-size:0.8rem; font-weight:600; color:var(--text-muted);">${s.attempted} attempted</span>
              </div>
              <div style="font-size:2rem; font-weight:900; color:var(--navy); margin-bottom:4px;">
                ${s.accuracy}%
              </div>
              <div style="font-size:0.8rem; color:var(--text-muted); margin-bottom:10px;">
                ${s.correct} of ${s.attempted} correct
              </div>
              <div style="background:var(--bg-main); height:7px; border-radius:4px; overflow:hidden;">
                <div style="background:var(--blue); width:${Math.min(100, Math.max(0, s.accuracy))}%; height:100%; border-radius:4px; transition:width 0.4s ease;"></div>
              </div>
              <div style="font-size:0.75rem; color:var(--text-muted); margin-top:8px;">${lvl.subtitle}</div>
            </div>
          `;
        }).join('');
      }

      const recentEl = document.getElementById('dash-recent-attempts');
      if (recent.length === 0) {
        recentEl.innerHTML = `
          <div style="text-align:center; padding:32px 0;">
            <p style="color:var(--text-muted);">No quiz attempts yet. Take your first quiz to start building your progress!</p>
            <button class="btn btn-primary" style="margin-top:12px;" onclick="app.showView('courses')">Start Practicing</button>
          </div>
        `;
      } else {
        recentEl.innerHTML = `
          <div class="table-responsive">
            <table class="admin-table">
              <thead>
                <tr>
                  <th>Quiz</th>
                  <th>Course</th>
                  <th>Score</th>
                  <th>Percentage</th>
                  <th>XP Earned</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                ${recent.map(r => `
                  <tr>
                    <td><strong>${r.quiz_title}</strong></td>
                    <td>${r.course_name}</td>
                    <td>${r.score}</td>
                    <td><span class="status-badge status-active">${r.percentage}%</span></td>
                    <td>+${r.xp_earned} XP</td>
                    <td>${new Date(r.completed_at).toLocaleDateString()}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    } catch (err) {
      console.error('Error loading dashboard:', err);
    }
  },

  async loadStudentHistory() {
    try {
      const data = await API.getStudentHistory();
      const history = data.history || [];
      const container = document.getElementById('history-table-container');

      if (history.length === 0) {
        container.innerHTML = '<p style="text-align:center; padding:20px; color:var(--text-muted);">No quiz history recorded yet.</p>';
        return;
      }

      container.innerHTML = `
        <div class="table-responsive">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Course</th>
                <th>Chapter / Quiz</th>
                <th>Score</th>
                <th>Accuracy</th>
                <th>XP Earned</th>
              </tr>
            </thead>
            <tbody>
              ${history.map(h => `
                <tr>
                  <td>${new Date(h.completed_at).toLocaleString()}</td>
                  <td><strong>${h.course_name}</strong></td>
                  <td>${h.quiz_title}</td>
                  <td>${h.score}</td>
                  <td><span class="status-badge ${h.percentage >= 70 ? 'status-active' : 'status-suspended'}">${h.percentage}%</span></td>
                  <td>+${h.xp_earned} XP</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } catch (err) {
      console.error('Error loading history:', err);
    }
  },

  // ADMIN PANEL
  async loadAdminPanel() {
    try {
      const statsData = await API.getAdminStats();
      const s = statsData.stats;

      document.getElementById('admin-stat-students').innerText = s.totalStudents;
      document.getElementById('admin-stat-attempts').innerText = s.totalAttempts;
      document.getElementById('admin-stat-suspended').innerText = s.suspendedStudents;

      // Platform-wide difficulty analytics
      const diffOverviewEl = document.getElementById('admin-difficulty-overview');
      if (diffOverviewEl && statsData.difficultyStats) {
        const ds = statsData.difficultyStats;
        const levels = [
          { key: 'Easy', label: 'Foundation', badgeClass: 'difficulty-easy' },
          { key: 'Medium', label: 'Application', badgeClass: 'difficulty-medium' },
          { key: 'Hard', label: 'Challenge', badgeClass: 'difficulty-hard' }
        ];

        diffOverviewEl.innerHTML = levels.map(lvl => {
          const st = ds[lvl.key] || { attempted: 0, correct: 0, accuracy: 0 };
          return `
            <div class="diff-stat-card card">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span class="difficulty-badge ${lvl.badgeClass}">${lvl.key} • ${lvl.label}</span>
                <span style="font-size:0.8rem; font-weight:600; color:var(--text-muted);">${st.attempted} attempts</span>
              </div>
              <div style="font-size:2rem; font-weight:900; color:var(--navy); margin-bottom:4px;">
                ${st.accuracy}%
              </div>
              <div style="font-size:0.8rem; color:var(--text-muted); margin-bottom:8px;">
                ${st.correct} of ${st.attempted} answers correct
              </div>
              <div style="background:var(--bg-main); height:7px; border-radius:4px; overflow:hidden;">
                <div style="background:var(--blue); width:${Math.min(100, Math.max(0, st.accuracy))}%; height:100%; border-radius:4px;"></div>
              </div>
            </div>
          `;
        }).join('');
      }

      // Course-level difficulty breakdown table
      const courseDiffContainer = document.getElementById('admin-course-diff-container');
      const courseDiffWrapper = document.getElementById('admin-course-diff-table-wrapper');
      if (courseDiffContainer && courseDiffWrapper && statsData.courseDifficultyBreakdown) {
        const courses = Object.keys(statsData.courseDifficultyBreakdown);
        if (courses.length > 0) {
          courseDiffContainer.style.display = 'block';
          courseDiffWrapper.innerHTML = `
            <table class="admin-table">
              <thead>
                <tr>
                  <th>Course</th>
                  <th>Easy (Foundation)</th>
                  <th>Medium (Application)</th>
                  <th>Hard (Challenge)</th>
                  <th>Total Attempts</th>
                </tr>
              </thead>
              <tbody>
                ${courses.map(courseName => {
                  const cb = statsData.courseDifficultyBreakdown[courseName];
                  const easyAtt = cb.Easy ? cb.Easy.attempted : 0;
                  const medAtt = cb.Medium ? cb.Medium.attempted : 0;
                  const hardAtt = cb.Hard ? cb.Hard.attempted : 0;
                  const totalCourseAtt = easyAtt + medAtt + hardAtt;

                  const formatAcc = (diffObj) => {
                    if (!diffObj || diffObj.attempted === 0) return '<span style="color:var(--text-muted); font-size:0.82rem;">No attempts</span>';
                    const color = diffObj.accuracy >= 75 ? 'var(--green)' : (diffObj.accuracy >= 50 ? '#D97706' : 'var(--red)');
                    return `<strong style="color:${color}; font-size:0.95rem;">${diffObj.accuracy}%</strong> <span style="font-size:0.75rem; color:var(--text-muted);">(${diffObj.correct}/${diffObj.attempted})</span>`;
                  };

                  return `
                    <tr>
                      <td><strong>${this.escapeHtml(courseName)}</strong></td>
                      <td>${formatAcc(cb.Easy)}</td>
                      <td>${formatAcc(cb.Medium)}</td>
                      <td>${formatAcc(cb.Hard)}</td>
                      <td><strong>${totalCourseAtt}</strong></td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          `;
        } else {
          courseDiffContainer.style.display = 'none';
        }
      }

      await this.loadAdminUsers();
      await this.loadAdminContentTree();

      // Populate Admin Arena Overview Card & Quick Banner
      try {
        const arenaData = await API.adminArenaMonitor();
        if (arenaData && arenaData.hasSession) {
          const pill = document.getElementById('admin-arena-badge-pill');
          const title = document.getElementById('admin-arena-stat-title');
          const sub = document.getElementById('admin-arena-stat-sub');
          const quickStatus = document.getElementById('admin-quick-arena-status');
          const quickTitle = document.getElementById('admin-quick-arena-title');

          if (title) title.innerText = arenaData.title;
          if (quickTitle) quickTitle.innerText = arenaData.title;

          if (pill) {
            pill.innerText = arenaData.status;
            if (arenaData.status === 'ACTIVE') pill.style.background = '#e63946';
            else if (arenaData.status === 'LOBBY') pill.style.background = '#10b981';
            else if (arenaData.status === 'ENDED') pill.style.background = '#2563eb';
            else pill.style.background = '#f59e0b';
          }
          if (quickStatus) quickStatus.innerText = `Status: ${arenaData.status} • ${arenaData.participantCount} Joined`;
          if (sub) sub.innerText = `${arenaData.status} • ${arenaData.totalQuestions} Qs • ${arenaData.participantCount} joined`;
        }
      } catch (e) {
        // Safe ignore
      }
    } catch (err) {
      alert('Failed to load admin panel: ' + err.message);
    }
  },

  showAdminTab(tabName) {
    document.getElementById('admin-tab-users').style.display = tabName === 'users' ? 'block' : 'none';
    document.getElementById('admin-tab-courses').style.display = tabName === 'courses' ? 'block' : 'none';
    const arenaTab = document.getElementById('admin-tab-arena');
    if (arenaTab) arenaTab.style.display = tabName === 'arena' ? 'block' : 'none';
    const tgTab = document.getElementById('admin-tab-telegram-ads');
    if (tgTab) tgTab.style.display = tabName === 'telegram-ads' ? 'block' : 'none';

    document.querySelectorAll('.admin-tab-btn').forEach(btn => {
      btn.classList.remove('btn-primary');
      btn.classList.add('btn-secondary');
    });
    if (event && event.target && event.target.classList.contains('admin-tab-btn')) {
      event.target.classList.remove('btn-secondary');
      event.target.classList.add('btn-primary');
    }

    if (tabName === 'courses') {
      this.loadAdminContentTree();
    } else if (tabName === 'arena') {
      this.loadAdminArenaTab();
    } else if (tabName === 'telegram-ads') {
      this.loadAdminTelegramAdsTab();
    }
  },

  async loadAdminArenaTab() {
    try {
      const courseSelect = document.getElementById('m-arena-course');
      if (courseSelect && courseSelect.options.length <= 1) {
        courseSelect.innerHTML = '<option value="">All Freshman Courses (Comprehensive)</option>' + 
          this.state.courses.map(c => `<option value="${c.id}">${this.escapeHtml(c.title)}</option>`).join('');
      }

      const data = await API.adminArenaMonitor();

      // Update Auto-Pilot UI controls
      const apBadge = document.getElementById('arena-autopilot-badge');
      const apBtn = document.getElementById('arena-autopilot-btn');
      const isAutoPilot = data ? (data.autoPilot !== false) : true;
      if (apBadge) {
        apBadge.textContent = isAutoPilot ? 'ACTIVE' : 'PAUSED';
        apBadge.style.background = isAutoPilot ? '#10b981' : '#f59e0b';
      }
      if (apBtn) {
        apBtn.textContent = isAutoPilot ? 'Auto-Pilot: ON' : 'Auto-Pilot: OFF';
        apBtn.style.background = isAutoPilot ? 'rgba(16, 185, 129, 0.25)' : 'rgba(245, 158, 11, 0.25)';
      }

      const container = document.getElementById('admin-arena-live-monitor');
      if (!container) return;

      if (!data || !data.hasSession) {
        container.innerHTML = `
          <div style="text-align:center; padding:24px;">
            <p style="color:var(--text-muted);">No arena session exists currently. Use the form above to schedule one, or click the Quick Test button.</p>
          </div>
        `;
        return;
      }

      const leaderboard = data.leaderboard || [];

      container.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; flex-wrap:wrap; gap:12px;">
          <div>
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:0.75rem; font-weight:800; text-transform:uppercase; letter-spacing:1px; background:#eff6ff; color:#2563eb; padding:2px 8px; border-radius:6px;">Current Session</span>
              <span style="font-size:0.72rem; font-weight:800; background:${isAutoPilot ? '#ecfdf5' : '#fffbeb'}; color:${isAutoPilot ? '#059669' : '#d97706'}; padding:2px 8px; border-radius:6px; border:1px solid ${isAutoPilot ? '#a7f3d0' : '#fde68a'};">
                🤖 Auto-Pilot: ${isAutoPilot ? 'Active' : 'Paused'}
              </span>
            </div>
            <h4 style="font-size:1.15rem; font-weight:800; color:var(--navy); margin:4px 0 2px;">${this.escapeHtml(data.title)}</h4>
            <div style="font-size:0.85rem; color:var(--text-muted);">
              Status: <strong style="color:#2563eb;">${data.status}</strong> • Questions: <strong>${data.totalQuestions}</strong> • Registered Students: <strong>${data.participantCount}</strong>
            </div>
          </div>

          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            ${data.status === 'SCHEDULED' ? `
              <button class="btn btn-sm btn-primary" onclick="arena.adminSetStatus('LOBBY'); app.loadAdminArenaTab();">🟢 Open Lobby</button>
              <button class="btn btn-sm btn-success" style="background:#10b981; color:#fff;" onclick="arena.adminSetStatus('ACTIVE'); app.loadAdminArenaTab();">▶️ Start Contest</button>
            ` : ''}

            ${data.status === 'LOBBY' ? `
              <button class="btn btn-sm btn-success" style="background:#10b981; color:#fff;" onclick="arena.adminSetStatus('ACTIVE'); app.loadAdminArenaTab();">▶️ Start Question 1</button>
              <button class="btn btn-sm btn-secondary" onclick="arena.adminSetStatus('SCHEDULED'); app.loadAdminArenaTab();">Back to Scheduled</button>
            ` : ''}

            ${data.status === 'ACTIVE' ? `
              <button class="btn btn-sm btn-primary" onclick="arena.adminNextQuestion(); app.loadAdminArenaTab();">⏭️ Next Question (${data.currentQuestionIndex + 1}/${data.totalQuestions})</button>
              <button class="btn btn-sm btn-danger" onclick="arena.adminSetStatus('ENDED'); app.loadAdminArenaTab();">🏁 End & Reveal Podium</button>
            ` : ''}

            ${data.status === 'ENDED' ? `
              <button class="btn btn-sm btn-primary" onclick="app.showView('arena')">🏆 View Grand Podium</button>
            ` : ''}

            <button class="btn btn-sm" style="background:#8b5cf6; color:#fff; font-weight:700;" onclick="arena.adminLaunchGeoTestArena(); app.loadAdminArenaTab();" title="Launch a live 5-question test for Geography Chapter 2">🧪 Test Geo Ch. 2 Live</button>
            <button class="btn btn-sm btn-outline" style="color:#2563eb; border-color:#93c5fd; background:#eff6ff;" onclick="arena.adminResetToOfficialSunday(); app.loadAdminArenaTab();" title="Restore Tonight's 8:00 PM Official Arena">🔙 Restore 8:00 PM Arena</button>
            <button class="btn btn-sm btn-outline" onclick="app.loadAdminArenaTab()">🔄 Refresh Monitor</button>
          </div>
        </div>

        ${data.adminHeatmap ? `
          <div style="background:#fff; border:1px solid var(--border); border-radius:10px; padding:12px 16px; margin-bottom:16px;">
            <div style="font-size:0.85rem; font-weight:700; color:var(--navy); margin-bottom:8px;">Live Question ${data.currentQuestionIndex + 1} Responses (${data.adminHeatmap.answered} / ${data.adminHeatmap.total} answered):</div>
            <div style="display:flex; gap:16px; font-size:0.85rem;">
              <span><strong>A:</strong> ${data.adminHeatmap.A}</span>
              <span><strong>B:</strong> ${data.adminHeatmap.B}</span>
              <span><strong>C:</strong> ${data.adminHeatmap.C}</span>
              <span><strong>D:</strong> ${data.adminHeatmap.D}</span>
            </div>
          </div>
        ` : ''}

        <div>
          <h5 style="font-size:0.92rem; font-weight:700; color:var(--navy); margin-bottom:8px;">Live Shadow Standings (${leaderboard.length} competitors)</h5>
          ${leaderboard.length === 0 ? `
            <p style="font-size:0.85rem; color:var(--text-muted);">No participants have joined yet.</p>
          ` : `
            <div style="max-height:220px; overflow-y:auto; border:1px solid var(--border); border-radius:8px;">
              <table style="width:100%; border-collapse:collapse; font-size:0.85rem;">
                <thead style="background:var(--bg-main); border-bottom:1px solid var(--border);">
                  <tr>
                    <th style="padding:6px 10px; text-align:left;">Rank</th>
                    <th style="padding:6px 10px; text-align:left;">Student</th>
                    <th style="padding:6px 10px; text-align:center;">Score</th>
                    <th style="padding:6px 10px; text-align:center;">Total Time</th>
                  </tr>
                </thead>
                <tbody>
                  ${leaderboard.map(row => `
                    <tr style="border-bottom:1px solid var(--border);">
                      <td style="padding:6px 10px; font-weight:700;">#${row.rank}</td>
                      <td style="padding:6px 10px;">${this.escapeHtml(row.userName)}</td>
                      <td style="padding:6px 10px; text-align:center; font-weight:700; color:var(--blue);">${row.totalScore}/${data.totalQuestions}</td>
                      <td style="padding:6px 10px; text-align:center;">${row.totalTimeFormatted}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      `;

      // Also refresh the questions preview queue
      this.loadAdminArenaQuestionsPreview();
    } catch (err) {
      console.warn('Failed to load admin arena tab:', err.message);
    }
  },

  async toggleArenaAutoPilot() {
    try {
      const data = await API.adminArenaMonitor();
      const current = data ? (data.autoPilot !== false) : true;
      const res = await API.adminArenaToggleAutoPilot(!current);
      const isNow = res.autoPilot;
      this.showToast(`Auto-Pilot is now ${isNow ? 'ACTIVE (Automatic Starts)' : 'PAUSED (Manual Controls Only)'}`);
      this.loadAdminArenaTab();
    } catch (err) {
      this.showToast('Failed to toggle Auto-Pilot: ' + err.message, 'error');
    }
  },

  insertArenaSampleQuestions() {
    const sample = `**Q1.** Mercantilism's contemporary relevance is demonstrated by:

- **A.** The universal adoption of free trade without exception
- **B.** The global abolition of state intervention in economies
- **C.** The East Asian economies developmental state approach
- **D.** The disappearance of trade blocs

**✅ Correct Answer: C**
**📝 Explanation:** East Asian states fulfilled mercantilist roles through strategic industrial development.

---

**Q2.** The shift from comparative advantage to competitive advantage is driven by:

- **A.** The growth of MNCs and government and corporate policies
- **B.** The abandonment of trade theory by all economists
- **C.** The universal adoption of autarky
- **D.** The disappearance of multinational corporations

**✅ Correct Answer: A**
**📝 Explanation:** Multinational corporations and state policies influence trade flows.

---

**Q3.** The Bretton Woods institutions were created in 1944.
- **A.** True
- **B.** False
**✅ Correct Answer: A**
**📝 Explanation:** The conference took place at Bretton Woods, New Hampshire in July 1944.`;

    const txt = document.getElementById('arena-upload-text');
    if (txt) {
      txt.value = sample;
      txt.focus();
    }
  },

  async handleUploadArenaQuestions() {
    const txtArea = document.getElementById('arena-upload-text');
    const feedback = document.getElementById('arena-upload-feedback');
    const btn = document.getElementById('btn-arena-upload');

    if (!txtArea || !txtArea.value.trim()) {
      if (feedback) {
        feedback.innerHTML = `
          <div style="background:#fef2f2; border:1px solid #f87171; color:#991b1b; padding:10px 14px; border-radius:8px; font-size:0.88rem;">
            ⚠️ Please paste or type your questions first into the box above.
          </div>
        `;
      }
      return;
    }

    const rawText = txtArea.value.trim();

    try {
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Parsing & Attaching Questions...';
      }
      if (feedback) {
        feedback.innerHTML = `
          <div style="background:#eff6ff; border:1px solid #93c5fd; color:#1e40af; padding:10px 14px; border-radius:8px; font-size:0.88rem;">
            ⏳ Parsing questions and saving to database...
          </div>
        `;
      }

      const res = await API.adminArenaUploadQuestions(null, rawText);

      if (feedback) {
        feedback.innerHTML = `
          <div style="background:#ecfdf5; border:1px solid #34d399; color:#065f46; padding:12px 16px; border-radius:8px; font-size:0.9rem;">
            <strong>✅ Success!</strong> ${res.message || 'Questions successfully attached to Sunday Arena.'}
          </div>
        `;
      }

      // Refresh monitor and question list
      await this.loadAdminArenaTab();
      await this.loadAdminArenaQuestionsPreview();
    } catch (err) {
      console.error('Arena question upload failed:', err);
      if (feedback) {
        feedback.innerHTML = `
          <div style="background:#fef2f2; border:1px solid #f87171; color:#991b1b; padding:12px 16px; border-radius:8px; font-size:0.88rem;">
            <strong>❌ Error parsing questions:</strong> ${this.escapeHtml(err.message)}
          </div>
        `;
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '📥 Parse & Attach Questions to Sunday Arena';
      }
    }
  },

  async loadAdminArenaQuestionsPreview() {
    const listContainer = document.getElementById('admin-arena-questions-list');
    const countBadge = document.getElementById('admin-arena-q-count');
    if (!listContainer) return;

    try {
      listContainer.innerHTML = '<p style="font-size:0.85rem; color:var(--text-muted); text-align:center; padding:16px;">⏳ Fetching arena questions...</p>';

      const data = await API.adminArenaGetQuestions();
      const questions = data.questions || [];

      if (countBadge) {
        countBadge.textContent = questions.length;
      }

      if (questions.length === 0) {
        listContainer.innerHTML = `
          <div style="text-align:center; padding:20px; color:var(--text-muted); font-size:0.85rem;">
            No questions are currently queued for this Arena. Paste questions in the box above or schedule a new competition.
          </div>
        `;
        return;
      }

      listContainer.innerHTML = questions.map((q, idx) => {
        return `
          <div style="background:#fff; border:1px solid var(--border); border-radius:8px; padding:12px 14px; margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px; gap:8px;">
              <div style="font-weight:700; color:var(--navy); font-size:0.92rem;">
                <span style="color:var(--blue); margin-right:6px;">Q${idx + 1}.</span> ${this.escapeHtml(q.question_text)}
              </div>
              <span style="font-size:0.75rem; background:#eff6ff; color:#2563eb; padding:2px 8px; border-radius:4px; font-weight:700; white-space:nowrap;">
                ${this.escapeHtml(q.difficulty || 'Medium')}
              </span>
            </div>

            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:6px; font-size:0.83rem; margin:8px 0;">
              <div style="padding:4px 8px; border-radius:4px; ${q.correct_answer === 'A' ? 'background:#ecfdf5; border:1px solid #10b981; font-weight:700; color:#065f46;' : 'background:var(--bg-main); color:var(--text-muted);'}">
                <strong>A.</strong> ${this.escapeHtml(q.option_a || '—')}
              </div>
              <div style="padding:4px 8px; border-radius:4px; ${q.correct_answer === 'B' ? 'background:#ecfdf5; border:1px solid #10b981; font-weight:700; color:#065f46;' : 'background:var(--bg-main); color:var(--text-muted);'}">
                <strong>B.</strong> ${this.escapeHtml(q.option_b || '—')}
              </div>
              ${q.option_c ? `
                <div style="padding:4px 8px; border-radius:4px; ${q.correct_answer === 'C' ? 'background:#ecfdf5; border:1px solid #10b981; font-weight:700; color:#065f46;' : 'background:var(--bg-main); color:var(--text-muted);'}">
                  <strong>C.</strong> ${this.escapeHtml(q.option_c)}
                </div>
              ` : ''}
              ${q.option_d ? `
                <div style="padding:4px 8px; border-radius:4px; ${q.correct_answer === 'D' ? 'background:#ecfdf5; border:1px solid #10b981; font-weight:700; color:#065f46;' : 'background:var(--bg-main); color:var(--text-muted);'}">
                  <strong>D.</strong> ${this.escapeHtml(q.option_d)}
                </div>
              ` : ''}
            </div>

            <div style="font-size:0.8rem; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-top:1px dashed var(--border); padding-top:6px; margin-top:6px;">
              <span style="color:#065f46; font-weight:700;">
                ✅ Correct Key: <strong>${this.escapeHtml(q.correct_answer)}</strong>
              </span>
              ${q.explanation ? `
                <span style="color:var(--text-muted); font-style:italic;">
                  📝 ${this.escapeHtml(q.explanation.length > 90 ? q.explanation.substring(0, 90) + '...' : q.explanation)}
                </span>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.warn('Failed to load arena questions preview:', err.message);
      if (listContainer) {
        listContainer.innerHTML = `<p style="color:#ef4444; font-size:0.85rem; padding:12px;">Failed to load question preview: ${this.escapeHtml(err.message)}</p>`;
      }
    }
  },

  async handleCreateArenaSession(e) {
    e.preventDefault();
    const title = document.getElementById('m-arena-title').value.trim();
    const courseId = document.getElementById('m-arena-course').value || null;
    const dateVal = document.getElementById('m-arena-date').value;
    const questionCount = parseInt(document.getElementById('m-arena-count').value) || 25;
    const secondsPerQuestion = parseInt(document.getElementById('m-arena-sec').value) || 40;

    let scheduledAt = null;
    if (dateVal) {
      scheduledAt = new Date(dateVal).toISOString();
    }

    try {
      await API.adminArenaCreate({
        title,
        courseId,
        scheduledAt,
        questionCount,
        secondsPerQuestion
      });
      alert('New Arena session created and scheduled successfully!');
      this.loadAdminArenaTab();
    } catch (err) {
      alert('Failed to create arena session: ' + err.message);
    }
  },

  async loadAdminUsers() {
    try {
      const data = await API.getAdminUsers();
      this.state.adminUsers = data.users || [];
      this.renderAdminUsers(this.state.adminUsers);
    } catch (err) {
      console.error('Failed to load admin users:', err);
    }
  },

  renderAdminUsers(users) {
    const tbody = document.getElementById('admin-users-tbody');
    if (!tbody) return;

    if (!users || users.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--text-muted);">No student records found.</td></tr>`;
      return;
    }

    tbody.innerHTML = users.map(u => {
      // Format Joined Date
      let joinedHtml = '<span style="color:var(--text-muted);">N/A</span>';
      if (u.created_at) {
        const d = new Date(u.created_at);
        if (!isNaN(d.getTime())) {
          const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
          const timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
          joinedHtml = `<div style="font-size:0.85rem; line-height:1.2;"><strong>${dateStr}</strong><br><small style="color:var(--text-muted);">${timeStr}</small></div>`;
        }
      }

      // Format Tag (strictly max 10 chars)
      const cleanTag = (u.tag || '').trim();
      let tagHtml = '';
      if (cleanTag) {
        tagHtml = `
          <div style="display:flex; align-items:center; gap:4px;">
            <span class="user-tag-pill" title="${this.escapeHtml(cleanTag)}">🏷️ ${this.escapeHtml(cleanTag)}</span>
            <button class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:0.75rem;" title="Edit tag (max 10 chars)" onclick="app.promptEditTag('${u.id}', '${this.escapeHtml(cleanTag)}')">✏️</button>
          </div>
        `;
      } else {
        tagHtml = `
          <button class="btn btn-secondary btn-sm" style="padding:2px 8px; font-size:0.75rem;" onclick="app.promptEditTag('${u.id}', '')">+ Tag</button>
        `;
      }

      // Format Plan / Status Badge
      let statusHtml = '';
      if (u.is_paid) {
        statusHtml = `<span class="status-badge status-paid">👑 PAID</span>`;
      } else if (u.status === 'SUSPENDED') {
        statusHtml = `<span class="status-badge status-suspended">🚫 SUSPENDED</span>`;
      } else if (u.is_trial_active) {
        statusHtml = `<span class="status-badge status-trial" title="${u.hours_left}h left in 3-day trial">⏳ Trial (${u.hours_left}h left)</span>`;
      } else {
        statusHtml = `<span class="status-badge status-expired" title="3-day free trial concluded">⌛ Trial Expired</span>`;
      }

      // Format Action Buttons
      const isPaid = Boolean(u.is_paid);
      const isSuspended = u.status === 'SUSPENDED';
      let actionButtons = [];

      if (!isPaid || isSuspended) {
        actionButtons.push(`
          <button class="btn btn-success btn-sm" style="background:#16a34a; font-weight:700; padding:4px 8px;" title="Activate student full access upon receipt of 380 ETB" onclick="app.activateUserPaid('${u.id}')">
            ✅ Activate (Paid)
          </button>
        `);
      }

      if (u.status === 'ACTIVE') {
        actionButtons.push(`
          <button class="btn btn-danger btn-sm" style="padding:4px 8px;" onclick="app.toggleUserStatus('${u.id}', 'SUSPENDED')">
            ⏸️ Suspend
          </button>
        `);
      } else {
        actionButtons.push(`
          <button class="btn btn-secondary btn-sm" style="padding:4px 8px;" onclick="app.toggleUserStatus('${u.id}', 'ACTIVE', ${isPaid})">
            ▶️ Unsuspend
          </button>
        `);
      }

      return `
        <tr>
          <td>
            <strong>${this.escapeHtml(u.full_name)}</strong><br>
            <small style="color:var(--text-muted);">${this.escapeHtml(u.email)}</small>
          </td>
          <td><code>${this.escapeHtml(u.phone)}</code></td>
          <td>${joinedHtml}</td>
          <td>${tagHtml}</td>
          <td>${statusHtml}</td>
          <td>
            ⚡ ${u.total_xp || 0} XP<br>
            <small style="color:var(--text-muted);">${u.quiz_attempts || 0} quizzes</small>
          </td>
          <td>
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
              ${actionButtons.join('')}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  },

  filterAdminUsers() {
    const input = document.getElementById('admin-user-search-input');
    if (!input || !this.state.adminUsers) return;
    const q = input.value.toLowerCase().trim();
    if (!q) {
      this.renderAdminUsers(this.state.adminUsers);
      return;
    }
    const filtered = this.state.adminUsers.filter(u => 
      (u.full_name && u.full_name.toLowerCase().includes(q)) ||
      (u.email && u.email.toLowerCase().includes(q)) ||
      (u.phone && u.phone.toLowerCase().includes(q)) ||
      (u.tag && u.tag.toLowerCase().includes(q))
    );
    this.renderAdminUsers(filtered);
  },

  async promptEditTag(userId, currentTag) {
    const entered = prompt('Enter student tag (max 10 characters):', currentTag || '');
    if (entered === null) return; // user clicked Cancel
    const cleanTag = entered.trim();
    if (cleanTag.length > 10) {
      alert(`Tag exceeds 10 characters limit! You typed ${cleanTag.length} characters.`);
      return;
    }
    try {
      await API.updateUserTag(userId, cleanTag);
      await this.loadAdminUsers();
    } catch (err) {
      alert('Failed to update tag: ' + err.message);
    }
  },

  async activateUserPaid(userId) {
    if (!confirm('Confirm activating this student account with Full Semester Paid Access (payment received)?')) {
      return;
    }
    try {
      await API.updateUserStatus(userId, 'ACTIVE', true);
      alert('Student account activated with full semester access!');
      await this.loadAdminUsers();
    } catch (err) {
      alert('Failed to activate student account: ' + err.message);
    }
  },

  async toggleUserStatus(userId, newStatus, isPaid) {
    try {
      await API.updateUserStatus(userId, newStatus, isPaid);
      await this.loadAdminUsers();
    } catch (err) {
      alert('Failed to update user status: ' + err.message);
    }
  },

  copyCbeAccount(btn) {
    const acc = '1000253063452';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(acc).then(() => {
        this.indicateCopied(btn, '1000253063452');
      }).catch(() => {
        this.fallbackCopy(acc, btn, 'CBE Account Number');
      });
    } else {
      this.fallbackCopy(acc, btn, 'CBE Account Number');
    }
  },

  copyTelebirr(btn) {
    const phone = '0950113361';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(phone).then(() => {
        this.indicateCopied(btn, '0950113361');
      }).catch(() => {
        this.fallbackCopy(phone, btn, 'Telebirr Phone Number');
      });
    } else {
      this.fallbackCopy(phone, btn, 'Telebirr Phone Number');
    }
  },

  indicateCopied(btn, label) {
    if (!btn) return;
    const orig = btn.innerHTML;
    btn.innerHTML = `<span>✅ Copied (${label || 'Copied'})!</span>`;
    btn.style.background = '#16a34a';
    btn.style.color = '#fff';
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.style.background = '';
      btn.style.color = '';
    }, 2500);
  },

  fallbackCopy(text, btn, label) {
    prompt(`Copy ${label || 'Account Number'}:`, text);
    this.indicateCopied(btn, text);
  },

  showTrialUpgradeInfo() {
    this.showView('suspended');
  },

  selectBundle(bundleId, amount, label) {
    this.state.selectedBundle = { id: bundleId, amount, label };
    
    const telebirrDue = document.getElementById('telebirr-amount-due');
    if (telebirrDue) {
      telebirrDue.innerText = `${amount} ETB`;
    }
    const cbeDue = document.getElementById('cbe-amount-due');
    if (cbeDue) {
      cbeDue.innerText = `${amount} ETB`;
    }
    const bundleNotice = document.getElementById('selected-bundle-notice');
    if (bundleNotice) {
      bundleNotice.innerHTML = `Selected Plan: <strong style="color:var(--navy);">${this.escapeHtml(label)} — ${amount} ETB</strong>`;
      bundleNotice.style.display = 'block';
    }

    document.querySelectorAll('.bundle-card').forEach(c => {
      c.style.borderColor = 'var(--border)';
      c.style.boxShadow = 'none';
      c.style.transform = 'scale(1)';
    });
    const selected = document.getElementById(`bundle-card-${bundleId}`);
    if (selected) {
      selected.style.borderColor = bundleId === 'floor' ? '#16a34a' : (bundleId === 'dorm' ? '#2563eb' : 'var(--primary)');
      selected.style.boxShadow = '0 6px 20px rgba(37,99,235,0.25)';
      selected.style.transform = 'scale(1.02)';
    }
  },

  renderSuspendedView() {
    const titleEl = document.getElementById('suspended-title');
    const subEl = document.getElementById('suspended-subtitle');
    const iconEl = document.getElementById('suspended-icon');
    const backBtn = document.getElementById('btn-back-to-courses');
    const topActions = document.getElementById('trial-active-top-actions');
    const user = this.state.user;

    const isSuspended = user && user.status === 'SUSPENDED';
    const isPaid = user && user.isPaid;
    const hasActiveTrial = user && !isPaid && !isSuspended && (user.hoursLeft > 0 || user.isTrial);

    if (hasActiveTrial) {
      const hours = user.hoursLeft || 72;
      const isJustReg = this.state.justRegistered;
      if (iconEl) iconEl.innerText = isJustReg ? '🎉' : '⏳';
      if (titleEl) {
        if (isJustReg) {
          titleEl.innerHTML = `Welcome to CLN Questions! <span style="display:block; font-size:1.25rem; color:#16a34a; margin-top:6px; font-weight:700;">Your 3-Day Free Trial is Active (${hours}h Remaining)</span>`;
        } else {
          titleEl.innerHTML = `Active 3-Day Free Trial <span style="display:block; font-size:1.25rem; color:#16a34a; margin-top:6px; font-weight:700;">(${hours} Hours Remaining)</span>`;
        }
      }
      if (subEl) {
        if (isJustReg) {
          subEl.innerHTML = `Your student account is active with <strong>${hours} hours of full access</strong> to all courses, chapters, and the Sunday Arena! Choose a semester package below to lock in full semester access, or click the button below to start practicing with your free trial immediately.`;
        } else {
          subEl.innerHTML = `Your 72-hour free trial is currently <strong>active</strong> with full quiz access! You can choose any of the <strong>1-semester bundles below</strong> at any time to upgrade early and avoid interruptions once your trial ends.`;
        }
      }
      if (topActions) {
        topActions.style.display = 'block';
      }
      if (backBtn) {
        backBtn.style.display = 'inline-flex';
        backBtn.innerHTML = `🚀 Continue with 3-Day Free Trial (Start Practicing) →`;
      }
    } else if (isSuspended && isPaid) {
      if (iconEl) iconEl.innerText = '🔒';
      if (titleEl) {
        titleEl.innerText = 'Account Suspended';
      }
      if (subEl) {
        subEl.innerText = 'Your account has been suspended. Please contact @CLN_AAU_Admin on Telegram for assistance.';
      }
      if (topActions) {
        topActions.style.display = 'none';
      }
      if (backBtn) {
        backBtn.style.display = 'none';
      }
    } else {
      if (iconEl) iconEl.innerText = '⌛';
      if (titleEl) {
        titleEl.innerText = '3-Day Free Trial Ended';
      }
      if (subEl) {
        subEl.innerText = 'Your 72-hour free trial has concluded. Select a semester bundle below to unlock full semester access to all course questions, detailed explanations, and the Sunday Live Arena!';
      }
      if (topActions) {
        topActions.style.display = 'none';
      }
      if (backBtn) {
        backBtn.style.display = 'none';
      }
    }
  },


  // ==========================================
  // TELEGRAM AD AUTOMATION ADMIN CONTROLLER
  // ==========================================
  async loadAdminTelegramAdsTab() {
    try {
      const data = await API.getTelegramAdsStatus();
      this.state.telegramAdsData = data;

      // Update EAT Clock
      const clockEl = document.getElementById('tg-ads-eat-clock');
      if (clockEl && data.eatNow) {
        clockEl.innerText = '🕒 ' + data.eatNow.formatted;
      }

      // Default start/end dates if creating new campaign
      const idInput = document.getElementById('tg-camp-id');
      if (idInput && !idInput.value && data.eatNow) {
        const startEl = document.getElementById('tg-camp-start');
        const endEl = document.getElementById('tg-camp-end');
        if (startEl && !startEl.value) startEl.value = data.eatNow.dateStr;
        if (endEl && !endEl.value) {
          const d = new Date(Date.now() + 30 * 24 * 3600 * 1000);
          endEl.value = d.toISOString().slice(0, 10);
        }
      }

      // Bot Status Card
      const statusBadge = document.getElementById('tg-bot-status-badge');
      const tokenInput = document.getElementById('tg-bot-token-input');
      const disconnectBtn = document.getElementById('tg-bot-disconnect-btn');
      const pairingBox = document.getElementById('tg-pairing-box');
      const pairingStatus = document.getElementById('tg-pairing-status');
      const pairingLink = document.getElementById('tg-pairing-link');
      const cronBox = document.getElementById('tg-cron-info-box');
      const cronCode = document.getElementById('tg-cron-url-code');

      if (data.configured) {
        if (statusBadge) {
          statusBadge.innerText = data.botUsername ? ('CONNECTED: @' + data.botUsername) : 'CONNECTED';
          statusBadge.style.background = '#10b981';
        }
        if (tokenInput && data.maskedToken) {
          tokenInput.placeholder = 'Connected (' + data.maskedToken + ') — paste new token to replace';
        }
        if (disconnectBtn) disconnectBtn.style.display = 'inline-block';
        if (pairingBox) pairingBox.style.display = 'block';

        if (pairingStatus) {
          pairingStatus.innerHTML = data.ownerLinked
            ? '<span style="color:#6ee7b7; font-weight:800;">✅ Owner Paired (ID: ' + this.escapeHtml(data.ownerTelegramId) + ')</span><br><span style="font-size:0.76rem; opacity:0.9;">Send any text, photo, PDF, or video to @' + this.escapeHtml(data.botUsername || '') + ' to auto-update!</span>'
            : '<span style="color:#fde68a; font-weight:700;">⚠️ Not paired yet</span><br><span style="font-size:0.76rem;">Click below &amp; press START in Telegram:</span>';
        }
        if (pairingLink && data.pairingLink) {
          pairingLink.href = data.pairingLink;
          pairingLink.innerText = data.ownerLinked ? '🔗 Re-open Bot in Telegram' : '📲 Pair My Telegram Account';
        }
        if (cronBox && data.cronUrl) {
          cronBox.style.display = 'block';
          if (cronCode) cronCode.innerText = data.cronUrl;
        }
      } else {
        if (statusBadge) {
          statusBadge.innerText = 'NOT CONNECTED';
          statusBadge.style.background = '#f59e0b';
        }
        if (disconnectBtn) disconnectBtn.style.display = 'none';
        if (pairingBox) pairingBox.style.display = 'none';
        if (cronBox) cronBox.style.display = 'none';
      }

      // Populate Daily Quiz Auto-Poster UI
      this.renderTelegramDailyQuizPanel();

      // Render Campaigns with Status Filters & Ended Cleanup
      this.renderTelegramCampaignsList();

      // Render Logs
      const logsTbody = document.getElementById('tg-logs-tbody');
      const logs = data.logs || [];
      if (logsTbody) {
        if (logs.length === 0) {
          logsTbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:16px;">No automated posts recorded yet.</td></tr>';
        } else {
          logsTbody.innerHTML = logs.map((l) => `
            <tr>
              <td style="font-size:0.8rem;">${new Date(l.posted_at).toLocaleString()}</td>
              <td><strong>${this.escapeHtml(l.business_name || '')}</strong></td>
              <td style="font-size:0.8rem;">${this.escapeHtml(l.target_chat || '')}${l.topic_id ? ' #' + l.topic_id : ''}</td>
              <td><span style="font-size:0.75rem; font-weight:700; text-transform:uppercase;">${this.escapeHtml(l.ad_type || '')}</span></td>
              <td><span class="status-badge ${l.status === 'SUCCESS' ? 'status-active' : 'status-suspended'}">${l.status}</span></td>
              <td style="font-size:0.78rem; color:var(--text-muted);">${l.status === 'SUCCESS' ? ('Msg ID: ' + this.escapeHtml(l.telegram_message_id || '')) : this.escapeHtml(l.error_message || 'Error')}</td>
            </tr>
          `).join('');
        }
      }
    } catch (err) {
      console.error('Failed to load Telegram Ads tab:', err);
      this.showToast('Failed to load Telegram Ad Manager: ' + err.message, 'error');
    }
  },

  async handleConnectTelegramBot() {
    const input = document.getElementById('tg-bot-token-input');
    const token = input ? input.value.trim() : '';
    if (!token) {
      alert('Please paste your Telegram Bot Token from @BotFather first.');
      return;
    }
    try {
      const res = await API.connectTelegramAdBot(token);
      if (input) input.value = '';
      this.showToast(res.message || 'Bot connected!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Failed to connect bot: ' + err.message);
    }
  },

  async handleDisconnectTelegramBot() {
    if (!confirm('Disconnect your Telegram Ad Bot? Automated posts will stop until reconnected.')) return;
    try {
      await API.disconnectTelegramAdBot();
      this.showToast('Bot disconnected.', 'info');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  copyTelegramCronUrl() {
    const el = document.getElementById('tg-cron-url-code');
    const url = el ? el.innerText.trim() : '';
    if (!url) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(() => {
        this.showToast('📋 Cron URL copied!', 'success');
      }).catch(() => prompt('Copy Cron URL:', url));
    } else {
      prompt('Copy Cron URL:', url);
    }
  },

  async handleSaveTelegramCampaign(e) {
    e.preventDefault();
    const id = document.getElementById('tg-camp-id').value.trim();
    const businessName = document.getElementById('tg-camp-business').value.trim();
    const targetChat = document.getElementById('tg-camp-target').value.trim();
    const topicIdRaw = document.getElementById('tg-camp-topic-id').value.trim();
    const topicName = document.getElementById('tg-camp-topic-name').value.trim();
    const postTimeEat = document.getElementById('tg-camp-time').value || '13:00';
    const startDate = document.getElementById('tg-camp-start').value;
    const endDate = document.getElementById('tg-camp-end').value;
    const notes = document.getElementById('tg-camp-notes').value.trim();
    const textVal = document.getElementById('tg-camp-text').value.trim();

    const daysOfWeek = Array.from(document.querySelectorAll('input[name="tg-day"]:checked'))
      .map((cb) => parseInt(cb.value, 10));

    if (daysOfWeek.length === 0) {
      alert('Please select at least one day of the week (e.g. Mon, Wed, Fri).');
      return;
    }

    const payload = {
      businessName,
      targetChat,
      topicId: topicIdRaw ? parseInt(topicIdRaw, 10) : null,
      topicName,
      postTimeEat,
      startDate,
      endDate,
      notes,
      daysOfWeek
    };

    try {
      if (id) {
        if (textVal) payload.adText = textVal;
        await API.updateTelegramAdCampaign(id, payload);
        this.showToast('Campaign updated!', 'success');
      } else {
        if (textVal) payload.initialText = textVal;
        await API.createTelegramAdCampaign(payload);
        this.showToast('Campaign created! Now forward any ad to your bot to update or post it.', 'success');
      }
      this.resetTelegramCampaignForm();
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Error saving campaign: ' + err.message);
    }
  },

  handleEditTelegramCampaign(id) {
    const data = this.state.telegramAdsData;
    const c = (data && data.campaigns || []).find((x) => x.id === id);
    if (!c) return;

    document.getElementById('tg-camp-id').value = c.id;
    document.getElementById('tg-camp-business').value = c.businessName;
    document.getElementById('tg-camp-target').value = c.targetChat;
    document.getElementById('tg-camp-topic-id').value = c.topicId || '';
    document.getElementById('tg-camp-topic-name').value = c.topicName || '';
    document.getElementById('tg-camp-time').value = c.postTimeEat || '13:00';
    document.getElementById('tg-camp-start').value = c.startDate || '';
    document.getElementById('tg-camp-end').value = c.endDate || '';
    document.getElementById('tg-camp-notes').value = c.notes || '';
    document.getElementById('tg-camp-text').value = (c.adPayload && c.adPayload.kind === 'text') ? c.adPayload.text : '';

    document.querySelectorAll('input[name="tg-day"]').forEach((cb) => {
      cb.checked = (c.daysOfWeek || []).includes(parseInt(cb.value, 10));
    });

    document.getElementById('tg-camp-form-title').innerText = '✏️ Edit Campaign: ' + c.businessName;
    document.getElementById('tg-camp-submit-btn').innerText = '💾 Update Campaign';
    document.getElementById('tg-camp-cancel-edit').style.display = 'inline-block';
    document.getElementById('form-tg-campaign').scrollIntoView({ behavior: 'smooth' });
  },

  resetTelegramCampaignForm() {
    document.getElementById('tg-camp-id').value = '';
    document.getElementById('form-tg-campaign').reset();
    document.getElementById('tg-camp-target').value = 'https://t.me/CLNfreshman444';
    document.getElementById('tg-camp-time').value = '13:00';
    document.querySelectorAll('input[name="tg-day"]').forEach((cb) => {
      cb.checked = ['1', '3', '5'].includes(cb.value);
    });
    document.getElementById('tg-camp-form-title').innerText = '➕ Create Paid Ad Campaign';
    document.getElementById('tg-camp-submit-btn').innerText = '💾 Save Campaign';
    document.getElementById('tg-camp-cancel-edit').style.display = 'none';
  },

  async handleSelectTelegramCampaign(id) {
    try {
      const res = await API.selectTelegramAdCampaign(id);
      this.showToast(res.message || 'Default campaign updated!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  async handleToggleTelegramCampaignStatus(id, newStatus) {
    try {
      await API.updateTelegramAdCampaign(id, { status: newStatus });
      this.showToast('Campaign ' + (newStatus === 'ACTIVE' ? 'resumed' : 'paused') + '.', 'info');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  async handleDeleteTelegramCampaign(id, name) {
    if (!confirm('Delete campaign "' + name + '"?')) return;
    try {
      await API.deleteTelegramAdCampaign(id);
      this.showToast('Campaign deleted.', 'info');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  setTelegramAdsFilter(filter) {
    this.state.telegramAdsFilter = filter || 'ALL';
    this.renderTelegramCampaignsList();
  },

  renderTelegramCampaignsList() {
    const data = this.state.telegramAdsData || {};
    const campaigns = data.campaigns || [];
    const filter = this.state.telegramAdsFilter || 'ALL';
    const counts = {
      ALL: campaigns.length,
      ACTIVE: campaigns.filter((c) => c.status === 'ACTIVE').length,
      PAUSED: campaigns.filter((c) => c.status === 'PAUSED').length,
      COMPLETED: campaigns.filter((c) => c.status === 'COMPLETED').length
    };

    document.querySelectorAll('.tg-ads-filter-btn').forEach((btn) => {
      const f = btn.dataset.filter;
      const isActive = f === filter;
      btn.className = 'btn btn-sm tg-ads-filter-btn ' + (isActive ? 'btn-primary' : 'btn-secondary');
      if (f === 'ALL') btn.innerText = 'All (' + counts.ALL + ')';
      else if (f === 'ACTIVE') btn.innerText = '🟢 Active (' + counts.ACTIVE + ')';
      else if (f === 'PAUSED') btn.innerText = '⏸️ Paused (' + counts.PAUSED + ')';
      else if (f === 'COMPLETED') btn.innerText = '🏁 Ended (' + counts.COMPLETED + ')';
    });

    const cleanupBtn = document.getElementById('tg-cleanup-ended-btn');
    if (cleanupBtn) {
      if (counts.COMPLETED > 0) {
        cleanupBtn.style.display = 'inline-block';
        cleanupBtn.innerText = '🧹 Erase All Ended Deals (' + counts.COMPLETED + ')';
      } else {
        cleanupBtn.style.display = 'none';
      }
    }

    const listEl = document.getElementById('tg-campaigns-list');
    if (!listEl) return;

    const filtered = filter === 'ALL' ? campaigns : campaigns.filter((c) => c.status === filter);
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    if (campaigns.length === 0) {
      listEl.innerHTML = `
        <div style="text-align:center; padding:28px; border:1px dashed var(--border); border-radius:12px; color:var(--text-muted);">
          No ad campaigns yet. Use the form above to add your first paid business deal!
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div style="text-align:center; padding:22px; border:1px dashed var(--border); border-radius:12px; color:var(--text-muted);">
          No ${filter.toLowerCase()} campaigns right now.
        </div>
      `;
      return;
    }

    listEl.innerHTML = filtered.map((c) => {
      const isDefaultTarget = data.activeCampaignId === c.id;
      const daysText = (c.daysOfWeek || []).map((d) => dayNames[d]).join(', ');
      const statusColor = c.status === 'ACTIVE' ? '#10b981' : (c.status === 'PAUSED' ? '#f59e0b' : '#64748b');
      const topicText = c.topicId
        ? ('Topic #' + c.topicId + (c.topicName ? ' (' + this.escapeHtml(c.topicName) + ')' : ''))
        : (c.topicName ? this.escapeHtml(c.topicName) : 'Main Chat / General');

      return `
        <div style="background:#fff; border:1.5px solid ${isDefaultTarget ? '#2563eb' : 'var(--border)'}; border-radius:12px; padding:16px; margin-bottom:12px;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px;">
            <div style="flex:1; min-width:250px;">
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
                <strong style="font-size:1.05rem; color:var(--navy);">${this.escapeHtml(c.businessName)}</strong>
                <span style="font-size:0.7rem; font-weight:800; padding:2px 8px; border-radius:10px; background:${statusColor}; color:#fff;">${c.status}</span>
                ${isDefaultTarget ? '<span style="font-size:0.7rem; font-weight:800; padding:2px 8px; border-radius:10px; background:#eff6ff; color:#2563eb; border:1px solid #bfdbfe;">⭐ Default Quick Target</span>' : ''}
              </div>
              <div style="font-size:0.83rem; color:var(--text-muted); margin-bottom:6px;">
                📢 <strong>Target:</strong> ${this.escapeHtml(c.targetChat)} &bull; ${topicText}<br>
                🗓️ <strong>Schedule:</strong> ${daysText} at <strong>${c.postTimeEat} EAT</strong> (${c.startDate || '?'} to ${c.endDate || '?'})<br>
                ${c.notes ? '💼 <strong>Notes:</strong> ' + this.escapeHtml(c.notes) + '<br>' : ''}
                📊 <strong>Posted:</strong> ${c.postsCount || 0} times ${c.lastPostedAt ? '(Last: ' + new Date(c.lastPostedAt).toLocaleString() + ')' : '(Not posted yet)'}
              </div>
              <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px 12px; font-size:0.84rem; color:#0f172a;">
                <strong>Current Saved Ad:</strong> ${this.escapeHtml(c.adSummary || 'None — send an ad to your bot!')}
                ${c.adUpdatedAt ? '<span style="font-size:0.74rem; color:var(--text-muted); margin-left:6px;">(Updated ' + new Date(c.adUpdatedAt).toLocaleString() + ')</span>' : ''}
              </div>
            </div>

            <div style="display:flex; flex-direction:column; gap:6px; min-width:165px;">
              <button class="btn btn-sm btn-primary" onclick="app.handlePostTelegramAdNow('${c.id}')">🚀 Test Post Now</button>
              <button class="btn btn-sm btn-outline" onclick="app.handleEditTelegramCampaign('${c.id}')">✏️ Edit Time / Dates</button>
              <button class="btn btn-sm btn-secondary" onclick="app.handleToggleTelegramCampaignStatus('${c.id}', '${c.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'}')">
                ${c.status === 'ACTIVE' ? '⏸️ Pause' : '▶️ Resume'}
              </button>
              <button class="btn btn-sm btn-danger" onclick="app.handleDeleteTelegramCampaign('${c.id}', '${this.escapeHtml(c.businessName)}')">🗑️ Erase Deal</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  },

  async handleCleanupCompletedTelegramAds() {
    const data = this.state.telegramAdsData || {};
    const ended = (data.campaigns || []).filter((c) => c.status === 'COMPLETED');
    if (ended.length === 0) {
      this.showToast('No ended ad deals to erase.', 'info');
      return;
    }
    const names = ended.map((c) => '• ' + c.businessName).join('\n');
    if (!confirm('Permanently erase ' + ended.length + ' ended ad deal(s)?\n\n' + names)) return;
    try {
      const res = await API.cleanupCompletedTelegramAds();
      this.showToast(res.message || 'Ended deals erased!', 'success');
      if (this.state.telegramAdsFilter === 'COMPLETED') {
        this.state.telegramAdsFilter = 'ALL';
      }
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Failed to cleanup ended deals: ' + err.message);
    }
  },

  async handlePostTelegramAdNow(id) {
    if (!confirm('Send a test post of this ad to your Telegram group right now?')) return;
    try {
      const res = await API.postTelegramAdNow(id);
      this.showToast(res.message || 'Ad posted!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Failed to post ad: ' + err.message);
    }
  },

  renderTelegramDailyQuizPanel() {
    const data = this.state.telegramAdsData || {};
    const qz = data.dailyQuiz;
    if (!qz) return;

    const badge = document.getElementById('tg-quiz-status-badge');
    const botBadge = document.getElementById('tg-quiz-bot-badge');
    const tokenInput = document.getElementById('tg-quiz-bot-token-input');
    const disconnectBtn = document.getElementById('tg-quiz-bot-disconnect-btn');
    const openLink = document.getElementById('tg-quiz-bot-open-link');
    if (botBadge) {
      if (qz.quizBotConfigured) {
        botBadge.innerText = qz.quizBotUsername ? ('@' + qz.quizBotUsername) : 'BOT CONNECTED';
        botBadge.style.background = '#2563eb';
      } else {
        botBadge.innerText = 'BOT NOT CONNECTED';
        botBadge.style.background = '#f59e0b';
      }
    }
    if (tokenInput) {
      tokenInput.placeholder = qz.maskedQuizToken
        ? ('Connected (' + qz.maskedQuizToken + ') — paste token to replace')
        : 'Paste CLN Freshman Tutor Bot Token from @BotFather...';
    }
    if (disconnectBtn) disconnectBtn.style.display = qz.quizBotConfigured ? 'inline-block' : 'none';
    if (openLink) {
      if (qz.quizPairingLink) {
        openLink.href = qz.quizPairingLink;
        openLink.style.display = 'inline-block';
      } else {
        openLink.style.display = 'none';
      }
    }
    const toggleBtn = document.getElementById('tg-quiz-toggle-btn');
    const statsEl = document.getElementById('tg-quiz-stats-line');
    if (badge) {
      badge.innerText = qz.status || 'ACTIVE';
      badge.style.background = qz.status === 'ACTIVE' ? '#10b981' : '#f59e0b';
    }
    if (toggleBtn) {
      toggleBtn.innerText = qz.status === 'ACTIVE' ? '⏸️ Pause' : '▶️ Resume';
    }
    if (statsEl) {
      const remaining = Math.max(0, (qz.bankTotalCount || 0) - (qz.usedQuestionsCount || 0));
      statsEl.innerHTML =
        '📅 <strong>' + (qz.totalPosts || 0) + ' daily drop(s) sent</strong> &bull; ' +
        '🧠 <strong>' + (qz.usedQuestionsCount || 0) + ' / ' + (qz.bankTotalCount || 0) + '</strong> Qs used (' + remaining + ' fresh left) &bull; ' +
        '⏰ Auto-sends <strong>' + (qz.coursesPerDay || 2) + ' subjects × ' + (qz.questionsPerCourse || 5) + ' Qs</strong> daily @ <strong>' + (qz.postTimeEat || '19:30') + ' EAT</strong>' +
        (qz.lastSundayPollDateEat ? ' &bull; 🗳️ Last Sunday vote: ' + qz.lastSundayPollDateEat : '');
    }

    const targetEl = document.getElementById('tg-quiz-target');
    const topicEl = document.getElementById('tg-quiz-topic-id');
    const timeEl = document.getElementById('tg-quiz-time');
    const cpdEl = document.getElementById('tg-quiz-courses-per-day');
    const qpcEl = document.getElementById('tg-quiz-q-per-course');
    const weeklyEl = document.getElementById('tg-quiz-weekly-rot');
    const sundayEl = document.getElementById('tg-quiz-sunday-poll');
    const courseEl = document.getElementById('tg-quiz-course');
    const modeEl = document.getElementById('tg-quiz-mode');
    const diffEl = document.getElementById('tg-quiz-diff');

    if (targetEl) targetEl.value = qz.targetChat || '@CLNfreshman444';
    if (topicEl) topicEl.value = qz.topicId || '';
    if (timeEl) timeEl.value = qz.postTimeEat || '19:30';
    if (cpdEl) cpdEl.value = qz.coursesPerDay || 2;
    if (qpcEl) qpcEl.value = qz.questionsPerCourse || 5;
    if (weeklyEl) weeklyEl.checked = qz.weeklyRotation !== false;
    if (sundayEl) sundayEl.checked = qz.sundayChapterPoll !== false;
    if (modeEl) modeEl.value = qz.pollMode || 'POLL';
    if (diffEl) diffEl.value = qz.difficulty || 'ALL';

    if (courseEl) {
      const courses = qz.courses || [];
      courseEl.innerHTML = '<option value="">🔀 Mixed (All ' + courses.length + ' Freshman Courses)</option>' +
        courses.map((c) => '<option value="' + this.escapeHtml(c.id) + '">' + this.escapeHtml(c.name) + ' (' + c.questionCount + ' Qs)</option>').join('');
      courseEl.value = qz.courseId || '';
    }

    const planListEl = document.getElementById('tg-quiz-weekly-plan-list');
    if (planListEl) {
      const plan = qz.currentWeekPlan || [];
      if (plan.length === 0) {
        planListEl.innerHTML = '<div>Schedule generates automatically on next run or click Save.</div>';
      } else {
        const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        const byDay = {};
        plan.forEach((s) => {
          if (!byDay[s.day_index]) byDay[s.day_index] = [];
          byDay[s.day_index].push(s);
        });
        planListEl.innerHTML = Object.keys(byDay).sort((a, b) => Number(a) - Number(b)).map((dIdx) => {
          const slots = byDay[dIdx];
          const dateStr = slots[0] ? slots[0].target_date_eat : '';
          const itemsHtml = slots.map((s) => {
            const doneMark = s.status === 'POSTED' ? '✅ ' : '⏳ ';
            const chTag = s.chosen_chapter_name ? ' <span style="color:#fde68a;">(' + this.escapeHtml(s.chosen_chapter_name.slice(0, 26)) + (s.winner_votes > 0 ? ' • ' + s.winner_votes + 'v' : '') + ')</span>' : '';
            return '<div>' + doneMark + '<strong>' + this.escapeHtml(s.course_name) + '</strong>' + chTag + '</div>';
          }).join('');
          return '<div style="background:rgba(255,255,255,0.08); border-radius:8px; padding:6px 9px;">' +
            '<div style="font-weight:800; color:#a7f3d0; font-size:0.74rem; margin-bottom:2px;">' + dayLabels[dIdx] + ' (' + dateStr + ')</div>' +
            itemsHtml +
          '</div>';
        }).join('');
      }
    }
  },

  async handleConnectTelegramQuizBot() {
    const input = document.getElementById('tg-quiz-bot-token-input');
    const token = input ? input.value.trim() : '';
    if (!token) {
      alert('Please paste your CLN Freshman Tutor Bot Token from @BotFather first.');
      return;
    }
    try {
      const res = await API.connectTelegramQuizBot(token);
      if (input) input.value = '';
      this.showToast(res.message || 'Tutor Bot connected!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Failed to connect Tutor Bot: ' + err.message);
    }
  },

  async handleDisconnectTelegramQuizBot() {
    if (!confirm('Disconnect CLN Freshman Tutor Bot?')) return;
    try {
      await API.disconnectTelegramQuizBot();
      this.showToast('Tutor Bot disconnected.', 'info');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  async handleSaveDailyQuizConfig(e) {
    e.preventDefault();
    const targetChat = document.getElementById('tg-quiz-target').value.trim();
    const topicIdRaw = document.getElementById('tg-quiz-topic-id').value.trim();
    const postTimeEat = document.getElementById('tg-quiz-time').value || '19:30';
    const coursesPerDay = parseInt(document.getElementById('tg-quiz-courses-per-day').value, 10) || 2;
    const questionsPerCourse = parseInt(document.getElementById('tg-quiz-q-per-course').value, 10) || 5;
    const weeklyRotation = document.getElementById('tg-quiz-weekly-rot').checked;
    const sundayChapterPoll = document.getElementById('tg-quiz-sunday-poll').checked;
    const courseId = document.getElementById('tg-quiz-course').value;
    const pollMode = document.getElementById('tg-quiz-mode').value;
    const difficulty = document.getElementById('tg-quiz-diff').value;

    try {
      await API.updateTelegramQuizConfig({
        targetChat,
        topicId: topicIdRaw ? parseInt(topicIdRaw, 10) : null,
        postTimeEat,
        coursesPerDay,
        questionsPerCourse,
        questionsPerDay: coursesPerDay * questionsPerCourse,
        weeklyRotation,
        sundayChapterPoll,
        courseId,
        pollMode,
        difficulty
      });
      this.showToast('✅ Daily Quiz settings saved!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Error saving Daily Quiz settings: ' + err.message);
    }
  },

  async handlePostSundayChapterPollsNow() {
    if (!confirm('Send Sunday Chapter Voting Polls for next week across all Freshman courses to the group right now?')) return;
    try {
      const res = await API.postTelegramSundayChapterPolls();
      this.showToast(res.message || 'Sunday Chapter Polls sent!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Failed to send Sunday Chapter Polls: ' + err.message);
    }
  },

  async handleToggleDailyQuizStatus() {
    const qz = this.state.telegramAdsData && this.state.telegramAdsData.dailyQuiz;
    const nextStatus = qz && qz.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    try {
      await API.updateTelegramQuizConfig({ status: nextStatus });
      this.showToast('Daily Quiz ' + (nextStatus === 'ACTIVE' ? 'resumed!' : 'paused.'), 'info');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  async handlePostDailyQuizNow() {
    const cpd = parseInt(document.getElementById('tg-quiz-courses-per-day')?.value || '2', 10);
    const qpc = parseInt(document.getElementById('tg-quiz-q-per-course')?.value || '5', 10);
    const countVal = cpd * qpc;
    if (!confirm('Extract ' + countVal + ' fresh MCQs and post them into your Telegram group right now?')) return;
    try {
      const res = await API.postTelegramDailyQuizNow();
      this.showToast(res.message || 'Daily questions posted!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert('Failed to post quiz questions: ' + err.message);
    }
  },

  async handleResetDailyQuizHistory() {
    const courseId = document.getElementById('tg-quiz-course') ? document.getElementById('tg-quiz-course').value : null;
    if (!confirm('Reset asked question history so previously posted MCQs can appear again?')) return;
    try {
      const res = await API.resetTelegramQuizHistory(courseId || null);
      this.showToast(res.message || 'History cleared!', 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  async handleRunTelegramCronNow() {
    try {
      const res = await API.runTelegramAdsCronNow();
      const postedCount = res.report && res.report.posted ? res.report.posted.length : 0;
      const errCount = res.report && res.report.errors ? res.report.errors.length : 0;
      this.showToast('Scheduler check done: ' + postedCount + ' posted, ' + errCount + ' errors.', errCount > 0 ? 'error' : 'success');
      await this.loadAdminTelegramAdsTab();
    } catch (err) {
      alert(err.message);
    }
  },

  // HIERARCHICAL CONTENT TREE BUILDER & MANAGER
  async loadAdminContentTree() {
    try {
      const data = await API.getAdminContentTree();
      this.state.contentTree = data;
      this.renderAdminContentTree();
    } catch (err) {
      console.error('Failed to load content tree:', err);
    }
  },

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },

  handleImageFileInput(fileInput, targetInputId, previewContainerId) {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('Please select a valid image file (PNG, JPG, WebP, etc.)');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 480;
        let width = img.width;
        let height = img.height;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.70);
        const targetInput = document.getElementById(targetInputId);
        if (targetInput) targetInput.value = dataUrl;

        this.updateImagePreview(dataUrl, previewContainerId);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  },

  updateImagePreview(imageUrl, previewContainerId) {
    const previewEl = document.getElementById(previewContainerId);
    if (!previewEl) return;

    if (imageUrl && imageUrl.trim()) {
      previewEl.style.display = 'block';
      previewEl.innerHTML = `
        <div style="position:relative; display:inline-block; margin-top:8px;">
          <img src="${imageUrl}" alt="Preview" style="max-height:110px; max-width:100%; border-radius:8px; border:2px solid var(--blue); object-fit:cover; display:block;">
          <span style="font-size:0.75rem; color:var(--green); font-weight:700; margin-top:4px; display:block;">✓ Image selected & ready</span>
        </div>
      `;
    } else {
      previewEl.style.display = 'none';
      previewEl.innerHTML = '';
    }
  },

  toggleQuestionsList(quizId) {
    if (!this.state.expandedQuizzes) this.state.expandedQuizzes = new Set();
    const el = document.getElementById(`quiz-questions-${quizId}`);
    if (!el) return;
    if (el.style.display === 'none' || !el.style.display) {
      el.style.display = 'block';
      this.state.expandedQuizzes.add(quizId);
    } else {
      el.style.display = 'none';
      this.state.expandedQuizzes.delete(quizId);
    }
  },

  renderAdminContentTree() {
    const container = document.getElementById('admin-content-tree');
    if (!container) return;

    if (!this.state.expandedQuizzes) this.state.expandedQuizzes = new Set();
    const { courses, chapters, quizzes, questions } = this.state.contentTree;

    if (courses.length === 0) {
      container.innerHTML = '<p style="color:var(--text-muted); text-align:center;">No courses created yet.</p>';
      return;
    }

    container.innerHTML = courses.map(c => {
      const courseChapters = chapters.filter(ch => ch.course_id === c.id);

      return `
        <div class="card" style="margin-bottom:20px; border-left:4px solid var(--navy);">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
            <div style="display:flex; align-items:center; gap:10px;">
              ${c.image_url ? `<img src="${c.image_url}" style="width:46px; height:46px; object-fit:cover; border-radius:8px; border:1px solid var(--border);" alt="${this.escapeHtml(c.name)}">` : ''}
              <div>
                <span class="brand-badge">COURSE</span>
                <h3 style="font-size:1.25rem; font-weight:800; color:var(--navy); display:inline; margin-left:6px;">${this.escapeHtml(c.name)}</h3>
              </div>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-secondary btn-sm" onclick="app.openAddChapterModal('${c.id}')">+ Add Chapter</button>
              <button class="btn btn-outline btn-sm" onclick="app.openEditCourseModal('${c.id}')" title="Edit Course">✏️ Edit</button>
              <button class="btn btn-danger btn-sm" onclick="app.handleDeleteCourse('${c.id}')" title="Delete Course">🗑️ Delete</button>
            </div>
          </div>
          <p style="color:var(--text-muted); font-size:0.9rem; margin-bottom:16px;">${this.escapeHtml(c.description || 'No description provided.')}</p>

          <!-- CHAPTERS UNDER THIS COURSE -->
          <div style="padding-left:16px; border-left:2px solid var(--border);">
            ${courseChapters.length === 0 ? `
              <div style="font-size:0.85rem; color:var(--text-muted); padding:8px 0;">No chapters under this course yet. Click "+ Add Chapter" to create one.</div>
            ` : courseChapters.map(ch => {
              const chapterQuizzes = quizzes.filter(q => q.chapter_id === ch.id);

              return `
                <div style="background:var(--bg-main); padding:16px; border-radius:8px; margin-bottom:14px; border:1px solid var(--border);">
                  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:8px;">
                    <div style="display:flex; align-items:center; gap:8px;">
                      ${ch.image_url ? `<img src="${ch.image_url}" style="width:38px; height:38px; object-fit:cover; border-radius:6px; border:1px solid var(--border);" alt="${this.escapeHtml(ch.name)}">` : ''}
                      <div>
                        <span class="brand-badge" style="background:var(--blue);">CHAPTER</span>
                        <strong style="color:var(--navy); font-size:1.05rem; margin-left:6px;">${this.escapeHtml(ch.name)}</strong>
                      </div>
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <button class="btn btn-secondary btn-sm" onclick="app.openAddQuizModal('${c.id}', '${ch.id}')">+ Add Quiz</button>
                      <button class="btn btn-outline btn-sm" onclick="app.openEditChapterModal('${ch.id}')" title="Edit Chapter">✏️ Edit</button>
                      <button class="btn btn-danger btn-sm" onclick="app.handleDeleteChapter('${ch.id}')" title="Delete Chapter">🗑️ Delete</button>
                    </div>
                  </div>
                  <p style="font-size:0.85rem; color:var(--text-muted); margin-bottom:12px;">${this.escapeHtml(ch.description || '')}</p>

                  <!-- QUIZZES UNDER THIS CHAPTER -->
                  <div style="padding-left:12px;">
                    ${chapterQuizzes.length === 0 ? `
                      <div style="font-size:0.8rem; color:var(--text-muted); padding:6px 0;">No quizzes in this chapter yet. Click "+ Add Quiz" to create one.</div>
                    ` : chapterQuizzes.map(q => {
                      const quizQuestions = questions.filter(quest => quest.quiz_id === q.id);
                      const isExpanded = this.state.expandedQuizzes.has(q.id);

                      return `
                        <div style="background:#fff; padding:12px 16px; border-radius:8px; margin-bottom:10px; border:1px solid var(--border);">
                          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                            <div>
                              <strong style="color:var(--navy); font-size:1rem;">${this.escapeHtml(q.title)}</strong>
                              <div style="font-size:0.82rem; color:var(--text-muted); margin-top:3px; display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
                                <span>⏱️ ${q.time_limit} Mins</span> • 
                                <span>🎯 Serves: <strong>${q.question_count} Qs</strong></span> • 
                                <span>📚 Bank: <strong>${quizQuestions.length} Questions</strong></span> • 
                                <span class="brand-badge" style="font-size:0.72rem; padding:1px 6px;">${q.difficulty}</span>
                              </div>
                            </div>
                            <div style="display:flex; gap:6px; flex-wrap:wrap;">
                              <button class="btn btn-secondary btn-sm" onclick="app.toggleQuestionsList('${q.id}')">
                                👁️ Questions (${quizQuestions.length})
                              </button>
                              <button class="btn btn-success btn-sm" onclick="app.openAddQuestionModal('${c.id}', '${ch.id}', '${q.id}')">
                                + Add Q
                              </button>
                              <button class="btn btn-outline btn-sm" onclick="app.openEditQuizModal('${q.id}')" title="Edit Quiz">
                                ✏️ Edit
                              </button>
                              <button class="btn btn-danger btn-sm" onclick="app.handleDeleteQuiz('${q.id}')" title="Delete Quiz">
                                🗑️
                              </button>
                            </div>
                          </div>

                          <!-- COLLAPSIBLE QUESTION BANK LIST -->
                          <div id="quiz-questions-${q.id}" style="display:${isExpanded ? 'block' : 'none'}; margin-top:14px; padding-top:14px; border-top:1px dashed var(--border);">
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                              <span style="font-size:0.85rem; font-weight:700; color:var(--navy);">Question Bank (${quizQuestions.length} Questions)</span>
                              <button class="btn btn-success btn-sm" onclick="app.openAddQuestionModal('${c.id}', '${ch.id}', '${q.id}')">+ Add Question to Bank</button>
                            </div>
                            ${quizQuestions.length === 0 ? `
                              <p style="font-size:0.85rem; color:var(--text-muted); margin:0; padding:8px 0;">No questions added to this quiz bank yet.</p>
                            ` : quizQuestions.map((quest, idx) => `
                              <div style="background:var(--bg-main); padding:10px 14px; border-radius:6px; margin-bottom:8px; border:1px solid var(--border);">
                                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
                                  <div style="flex:1;">
                                    <div style="font-size:0.9rem; font-weight:600; color:var(--navy); margin-bottom:6px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                      <span><strong>${idx + 1}.</strong> ${this.escapeHtml(quest.question_text)}</span>
                                      <span class="difficulty-badge difficulty-${(quest.difficulty || 'medium').toLowerCase()}" style="font-size:0.7rem; padding:2px 8px; flex-shrink:0;">${quest.difficulty || 'Medium'}</span>
                                    </div>
                                    <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:6px; font-size:0.82rem; margin-bottom:6px;">
                                      <div style="${quest.correct_answer === 'A' ? 'font-weight:700; color:var(--green); background:var(--green-soft); padding:3px 8px; border-radius:4px;' : 'color:var(--text-muted); padding:3px 8px;'}">
                                        <strong>A:</strong> ${this.escapeHtml(quest.option_a)} ${quest.correct_answer === 'A' ? '✓ (Correct)' : ''}
                                      </div>
                                      <div style="${quest.correct_answer === 'B' ? 'font-weight:700; color:var(--green); background:var(--green-soft); padding:3px 8px; border-radius:4px;' : 'color:var(--text-muted); padding:3px 8px;'}">
                                        <strong>B:</strong> ${this.escapeHtml(quest.option_b)} ${quest.correct_answer === 'B' ? '✓ (Correct)' : ''}
                                      </div>
                                      <div style="${quest.correct_answer === 'C' ? 'font-weight:700; color:var(--green); background:var(--green-soft); padding:3px 8px; border-radius:4px;' : 'color:var(--text-muted); padding:3px 8px;'}">
                                        <strong>C:</strong> ${this.escapeHtml(quest.option_c)} ${quest.correct_answer === 'C' ? '✓ (Correct)' : ''}
                                      </div>
                                      <div style="${quest.correct_answer === 'D' ? 'font-weight:700; color:var(--green); background:var(--green-soft); padding:3px 8px; border-radius:4px;' : 'color:var(--text-muted); padding:3px 8px;'}">
                                        <strong>D:</strong> ${this.escapeHtml(quest.option_d)} ${quest.correct_answer === 'D' ? '✓ (Correct)' : ''}
                                      </div>
                                    </div>
                                    ${quest.explanation ? `<div style="font-size:0.8rem; color:var(--navy); font-style:italic; background:#fff; padding:4px 8px; border-radius:4px; border:1px solid var(--border);">💡 <strong>Explanation:</strong> ${this.escapeHtml(quest.explanation)}</div>` : ''}
                                  </div>
                                  <div style="display:flex; gap:6px; flex-shrink:0;">
                                    <button class="btn btn-outline btn-sm" style="padding:4px 8px; font-size:0.8rem;" onclick="app.openEditQuestionModal('${quest.id}')" title="Edit Question">✏️ Edit</button>
                                    <button class="btn btn-danger btn-sm" style="padding:4px 8px; font-size:0.8rem;" onclick="app.handleDeleteQuestion('${quest.id}')" title="Delete Question">🗑️</button>
                                  </div>
                                </div>
                              </div>
                            `).join('')}
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');
  },

  // ==========================================
  // COURSE MODALS & CRUD
  // ==========================================
  openAddCourseModal() {
    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content';

    modalBody.innerHTML = `
      <div class="modal-header">
        <h3>Create New Course</h3>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <form id="form-add-course" onsubmit="app.handleCreateCourse(event)">
          <div class="form-group">
            <label class="form-label">Course Name</label>
            <input type="text" id="m-course-name" class="form-input" placeholder="e.g. Logic & Critical Thinking" required>
          </div>
          <div class="form-group">
            <label class="form-label">Description</label>
            <textarea id="m-course-desc" class="form-input" rows="3" placeholder="Course overview and syllabus..."></textarea>
          </div>
          <div class="form-group">
            <label class="form-label" style="font-weight:700;">Course Cover Image (Upload or URL)</label>
            <div style="background:var(--bg-main); padding:12px; border-radius:8px; border:1.5px dashed var(--blue);">
              <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--navy); margin-bottom:6px;">
                📁 Choose Image from Device (PC/Phone):
              </label>
              <input type="file" id="m-course-file" class="form-input" accept="image/*" onchange="app.handleImageFileInput(this, 'm-course-img', 'm-course-preview')">
              <div style="text-align:center; font-size:0.8rem; color:var(--text-muted); margin:8px 0;">— OR PASTE IMAGE URL —</div>
              <input type="text" id="m-course-img" class="form-input" placeholder="https://images.unsplash.com/..." oninput="app.updateImagePreview(this.value, 'm-course-preview')">
              <div id="m-course-preview" style="display:none;"></div>
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-add-course" class="btn btn-primary">Create Course</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  async handleCreateCourse(e) {
    e.preventDefault();
    const name = document.getElementById('m-course-name').value;
    const description = document.getElementById('m-course-desc').value;
    const imageUrl = document.getElementById('m-course-img').value;

    try {
      await API.createCourse({ name, description, imageUrl });
      this.closeModal();
      await this.loadCourses();
      await this.loadAdminContentTree();
      alert('Course created successfully!');
    } catch (err) {
      alert('Error creating course: ' + err.message);
    }
  },

  openEditCourseModal(courseId) {
    const course = this.state.contentTree.courses.find(c => c.id === courseId);
    if (!course) {
      alert('Course not found.');
      return;
    }

    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content';

    modalBody.innerHTML = `
      <div class="modal-header">
        <h3>Edit Course: ${this.escapeHtml(course.name)}</h3>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <form id="form-edit-course" onsubmit="app.handleUpdateCourse(event, '${course.id}')">
          <div class="form-group">
            <label class="form-label">Course Name</label>
            <input type="text" id="m-edit-course-name" class="form-input" value="${this.escapeHtml(course.name)}" required>
          </div>
          <div class="form-group">
            <label class="form-label">Description</label>
            <textarea id="m-edit-course-desc" class="form-input" rows="3">${this.escapeHtml(course.description || '')}</textarea>
          </div>
          <div class="form-group">
            <label class="form-label" style="font-weight:700;">Course Cover Image (Upload or URL)</label>
            <div style="background:var(--bg-main); padding:12px; border-radius:8px; border:1.5px dashed var(--blue);">
              <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--navy); margin-bottom:6px;">
                📁 Choose New Image from Device:
              </label>
              <input type="file" id="m-edit-course-file" class="form-input" accept="image/*" onchange="app.handleImageFileInput(this, 'm-edit-course-img', 'm-edit-course-preview')">
              <div style="text-align:center; font-size:0.8rem; color:var(--text-muted); margin:8px 0;">— OR PASTE IMAGE URL —</div>
              <input type="text" id="m-edit-course-img" class="form-input" value="${this.escapeHtml(course.image_url || '')}" placeholder="https://..." oninput="app.updateImagePreview(this.value, 'm-edit-course-preview')">
              <div id="m-edit-course-preview">
                ${course.image_url ? `
                  <div style="position:relative; display:inline-block; margin-top:8px;">
                    <img src="${course.image_url}" alt="Preview" style="max-height:110px; max-width:100%; border-radius:8px; border:2px solid var(--blue); object-fit:cover; display:block;">
                    <span style="font-size:0.75rem; color:var(--green); font-weight:700; margin-top:4px; display:block;">Current cover image</span>
                  </div>
                ` : ''}
              </div>
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-edit-course" class="btn btn-primary">Update Course</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  async handleUpdateCourse(e, courseId) {
    e.preventDefault();
    const name = document.getElementById('m-edit-course-name').value;
    const description = document.getElementById('m-edit-course-desc').value;
    const imageUrl = document.getElementById('m-edit-course-img').value;

    try {
      await API.updateCourse(courseId, { name, description, imageUrl, status: 'ACTIVE' });
      this.closeModal();
      await this.loadCourses();
      await this.loadAdminContentTree();
      alert('Course updated successfully!');
    } catch (err) {
      alert('Error updating course: ' + err.message);
    }
  },

  async handleDeleteCourse(courseId) {
    const course = this.state.contentTree.courses.find(c => c.id === courseId);
    const courseName = course ? course.name : 'this course';
    if (!confirm(`Are you sure you want to delete course "${courseName}" and ALL its chapters, quizzes, and questions? This action cannot be undone.`)) {
      return;
    }

    try {
      await API.deleteCourse(courseId);
      await this.loadCourses();
      await this.loadAdminContentTree();
      alert('Course deleted successfully.');
    } catch (err) {
      alert('Error deleting course: ' + err.message);
    }
  },

  // ==========================================
  // CHAPTER MODALS & CRUD
  // ==========================================
  openAddChapterModal(preselectedCourseId = null) {
    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content';
    const { courses } = this.state.contentTree;

    modalBody.innerHTML = `
      <div class="modal-header">
        <h3>Create New Chapter</h3>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <form id="form-add-chapter" onsubmit="app.handleCreateChapter(event)">
          <div class="form-group">
            <label class="form-label">Target Course</label>
            <select id="m-chap-course" class="form-input" required>
              ${courses.map(c => `<option value="${c.id}" ${preselectedCourseId === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">Chapter Name</label>
            <input type="text" id="m-chap-name" class="form-input" placeholder="e.g. Chapter 3: Deductive Reasoning" required>
          </div>
          <div class="form-group">
            <label class="form-label">Description</label>
            <textarea id="m-chap-desc" class="form-input" rows="2" placeholder="Chapter overview and topics covered..."></textarea>
          </div>
          <div class="form-group">
            <label class="form-label" style="font-weight:700;">Chapter Cover Image (Upload or URL)</label>
            <div style="background:var(--bg-main); padding:12px; border-radius:8px; border:1.5px dashed var(--blue);">
              <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--navy); margin-bottom:6px;">
                📁 Choose Image from Device:
              </label>
              <input type="file" id="m-chap-file" class="form-input" accept="image/*" onchange="app.handleImageFileInput(this, 'm-chap-img', 'm-chap-preview')">
              <div style="text-align:center; font-size:0.8rem; color:var(--text-muted); margin:8px 0;">— OR PASTE IMAGE URL —</div>
              <input type="text" id="m-chap-img" class="form-input" placeholder="https://images.unsplash.com/..." oninput="app.updateImagePreview(this.value, 'm-chap-preview')">
              <div id="m-chap-preview" style="display:none;"></div>
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-add-chapter" class="btn btn-primary">Create Chapter</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  async handleCreateChapter(e) {
    e.preventDefault();
    const courseId = document.getElementById('m-chap-course').value;
    const name = document.getElementById('m-chap-name').value;
    const description = document.getElementById('m-chap-desc').value;
    const imageUrl = document.getElementById('m-chap-img').value;

    try {
      await API.createChapter({ courseId, name, description, imageUrl });
      this.closeModal();
      await this.loadCourses();
      await this.loadAdminContentTree();
      alert('Chapter created successfully!');
    } catch (err) {
      alert('Error creating chapter: ' + err.message);
    }
  },

  openEditChapterModal(chapterId) {
    const chapter = this.state.contentTree.chapters.find(ch => ch.id === chapterId);
    if (!chapter) {
      alert('Chapter not found.');
      return;
    }

    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content';

    modalBody.innerHTML = `
      <div class="modal-header">
        <h3>Edit Chapter: ${this.escapeHtml(chapter.name)}</h3>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <form id="form-edit-chapter" onsubmit="app.handleUpdateChapter(event, '${chapter.id}')">
          <div class="form-group">
            <label class="form-label">Chapter Name</label>
            <input type="text" id="m-edit-chap-name" class="form-input" value="${this.escapeHtml(chapter.name)}" required>
          </div>
          <div class="form-group">
            <label class="form-label">Description</label>
            <textarea id="m-edit-chap-desc" class="form-input" rows="2">${this.escapeHtml(chapter.description || '')}</textarea>
          </div>
          <div class="form-group">
            <label class="form-label">Chapter Order Index</label>
            <input type="number" id="m-edit-chap-order" class="form-input" value="${chapter.chapter_order || 1}" min="1">
          </div>
          <div class="form-group">
            <label class="form-label" style="font-weight:700;">Chapter Cover Image (Upload or URL)</label>
            <div style="background:var(--bg-main); padding:12px; border-radius:8px; border:1.5px dashed var(--blue);">
              <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--navy); margin-bottom:6px;">
                📁 Choose New Image from Device:
              </label>
              <input type="file" id="m-edit-chap-file" class="form-input" accept="image/*" onchange="app.handleImageFileInput(this, 'm-edit-chap-img', 'm-edit-chap-preview')">
              <div style="text-align:center; font-size:0.8rem; color:var(--text-muted); margin:8px 0;">— OR PASTE IMAGE URL —</div>
              <input type="text" id="m-edit-chap-img" class="form-input" value="${this.escapeHtml(chapter.image_url || '')}" placeholder="https://..." oninput="app.updateImagePreview(this.value, 'm-edit-chap-preview')">
              <div id="m-edit-chap-preview">
                ${chapter.image_url ? `
                  <div style="position:relative; display:inline-block; margin-top:8px;">
                    <img src="${chapter.image_url}" alt="Preview" style="max-height:110px; max-width:100%; border-radius:8px; border:2px solid var(--blue); object-fit:cover; display:block;">
                    <span style="font-size:0.75rem; color:var(--green); font-weight:700; margin-top:4px; display:block;">Current cover image</span>
                  </div>
                ` : ''}
              </div>
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-edit-chapter" class="btn btn-primary">Update Chapter</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  async handleUpdateChapter(e, chapterId) {
    e.preventDefault();
    const name = document.getElementById('m-edit-chap-name').value;
    const description = document.getElementById('m-edit-chap-desc').value;
    const chapterOrder = document.getElementById('m-edit-chap-order').value;
    const imageUrl = document.getElementById('m-edit-chap-img').value;

    try {
      await API.updateChapter(chapterId, { name, description, chapterOrder, imageUrl, status: 'ACTIVE' });
      this.closeModal();
      await this.loadCourses();
      await this.loadAdminContentTree();
      alert('Chapter updated successfully!');
    } catch (err) {
      alert('Error updating chapter: ' + err.message);
    }
  },

  async handleDeleteChapter(chapterId) {
    const chapter = this.state.contentTree.chapters.find(ch => ch.id === chapterId);
    const chapterName = chapter ? chapter.name : 'this chapter';
    if (!confirm(`Are you sure you want to delete chapter "${chapterName}" and all its quizzes? This action cannot be undone.`)) {
      return;
    }

    try {
      await API.deleteChapter(chapterId);
      await this.loadCourses();
      await this.loadAdminContentTree();
      alert('Chapter deleted successfully.');
    } catch (err) {
      alert('Error deleting chapter: ' + err.message);
    }
  },

  // ==========================================
  // QUIZ MODALS & CRUD
  // ==========================================
  openAddQuizModal(preselectedCourseId = null, preselectedChapterId = null) {
    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content';
    const { courses, chapters } = this.state.contentTree;

    const initialCourseId = preselectedCourseId || (courses.length > 0 ? courses[0].id : '');
    const filteredChapters = chapters.filter(ch => ch.course_id === initialCourseId);

    modalBody.innerHTML = `
      <div class="modal-header">
        <h3>Create New Quiz</h3>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <form id="form-add-quiz" onsubmit="app.handleCreateQuiz(event)">
          <div class="form-group">
            <label class="form-label">Select Course</label>
            <select id="m-quiz-course" class="form-input" onchange="app.onQuizCourseChange()" required>
              ${courses.map(c => `<option value="${c.id}" ${initialCourseId === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label">Select Chapter</label>
            <select id="m-quiz-chap" class="form-input" required>
              ${filteredChapters.map(ch => `<option value="${ch.id}" ${preselectedChapterId === ch.id ? 'selected' : ''}>${ch.name}</option>`).join('')}
            </select>
          </div>

          <div class="form-group">
            <label class="form-label">Quiz Title</label>
            <input type="text" id="m-quiz-title" class="form-input" placeholder="e.g. Informal Fallacies Chapter Test" required>
          </div>

          <div class="form-group">
            <label class="form-label">How Many Questions Should Each Quiz Have? (Served to Student)</label>
            <input type="number" id="m-quiz-qcount" class="form-input" value="10" min="1" max="100" required>
            <span style="font-size:0.75rem; color:var(--text-muted);">Admin can add as many questions to the bank as desired; this setting decides how many questions are served during a quiz attempt.</span>
          </div>

          <div class="grid-2-compact">
            <div class="form-group">
              <label class="form-label">Time Limit (Minutes)</label>
              <input type="number" id="m-quiz-timelimit" class="form-input" value="15" required>
            </div>

            <div class="form-group">
              <label class="form-label">Difficulty</label>
              <select id="m-quiz-diff" class="form-input">
                <option value="Easy">Easy</option>
                <option value="Medium" selected>Medium</option>
                <option value="Hard">Hard</option>
              </select>
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-add-quiz" class="btn btn-primary">Create Quiz</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  onQuizCourseChange() {
    const selectedCourseId = document.getElementById('m-quiz-course').value;
    const { chapters } = this.state.contentTree;
    const filtered = chapters.filter(ch => ch.course_id === selectedCourseId);
    const chapSelect = document.getElementById('m-quiz-chap');

    chapSelect.innerHTML = filtered.map(ch => `<option value="${ch.id}">${ch.name}</option>`).join('');
  },

  async handleCreateQuiz(e) {
    e.preventDefault();
    const chapterId = document.getElementById('m-quiz-chap').value;
    const title = document.getElementById('m-quiz-title').value;
    const questionCount = parseInt(document.getElementById('m-quiz-qcount').value);
    const timeLimit = parseInt(document.getElementById('m-quiz-timelimit').value);
    const difficulty = document.getElementById('m-quiz-diff').value;

    try {
      await API.createQuiz({ chapterId, title, questionCount, timeLimit, difficulty });
      this.closeModal();
      await this.loadAdminContentTree();
      alert('Quiz created successfully!');
    } catch (err) {
      alert('Error creating quiz: ' + err.message);
    }
  },

  openEditQuizModal(quizId) {
    const quiz = this.state.contentTree.quizzes.find(q => q.id === quizId);
    if (!quiz) {
      alert('Quiz not found.');
      return;
    }

    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content';

    modalBody.innerHTML = `
      <div class="modal-header">
        <h3>Edit Quiz: ${this.escapeHtml(quiz.title)}</h3>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <form id="form-edit-quiz" onsubmit="app.handleUpdateQuiz(event, '${quiz.id}')">
          <div class="form-group">
            <label class="form-label">Quiz Title</label>
            <input type="text" id="m-edit-quiz-title" class="form-input" value="${this.escapeHtml(quiz.title)}" required>
          </div>

          <div class="form-group">
            <label class="form-label">Description (Optional)</label>
            <textarea id="m-edit-quiz-desc" class="form-input" rows="2">${this.escapeHtml(quiz.description || '')}</textarea>
          </div>

          <div class="form-group">
            <label class="form-label">How Many Questions Should Each Quiz Have? (Served to Student)</label>
            <input type="number" id="m-edit-quiz-qcount" class="form-input" value="${quiz.question_count || 10}" min="1" max="100" required>
            <span style="font-size:0.75rem; color:var(--text-muted);">Admin can add as many questions to the bank as desired; this setting decides how many questions are served during a quiz attempt.</span>
          </div>

          <div class="grid-2-compact">
            <div class="form-group">
              <label class="form-label">Time Limit (Minutes)</label>
              <input type="number" id="m-edit-quiz-timelimit" class="form-input" value="${quiz.time_limit || 15}" required>
            </div>

            <div class="form-group">
              <label class="form-label">Difficulty</label>
              <select id="m-edit-quiz-diff" class="form-input">
                <option value="Easy" ${quiz.difficulty === 'Easy' ? 'selected' : ''}>Easy</option>
                <option value="Medium" ${quiz.difficulty === 'Medium' ? 'selected' : ''}>Medium</option>
                <option value="Hard" ${quiz.difficulty === 'Hard' ? 'selected' : ''}>Hard</option>
              </select>
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-edit-quiz" class="btn btn-primary">Update Quiz</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  async handleUpdateQuiz(e, quizId) {
    e.preventDefault();
    const title = document.getElementById('m-edit-quiz-title').value;
    const description = document.getElementById('m-edit-quiz-desc').value;
    const questionCount = parseInt(document.getElementById('m-edit-quiz-qcount').value);
    const timeLimit = parseInt(document.getElementById('m-edit-quiz-timelimit').value);
    const difficulty = document.getElementById('m-edit-quiz-diff').value;

    try {
      await API.updateQuiz(quizId, { title, description, questionCount, timeLimit, difficulty, status: 'ACTIVE' });
      this.closeModal();
      await this.loadAdminContentTree();
      alert('Quiz updated successfully!');
    } catch (err) {
      alert('Error updating quiz: ' + err.message);
    }
  },

  async handleDeleteQuiz(quizId) {
    const quiz = this.state.contentTree.quizzes.find(q => q.id === quizId);
    const quizTitle = quiz ? quiz.title : 'this quiz';
    if (!confirm(`Are you sure you want to delete quiz "${quizTitle}" and all its questions? This action cannot be undone.`)) {
      return;
    }

    try {
      await API.deleteQuiz(quizId);
      await this.loadAdminContentTree();
      alert('Quiz deleted successfully.');
    } catch (err) {
      alert('Error deleting quiz: ' + err.message);
    }
  },

  // ==========================================
  // QUESTION MODALS & CRUD
  // ==========================================
  openAddQuestionModal(preselectedCourseId = null, preselectedChapterId = null, preselectedQuizId = null) {
    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content modal-content-lg';
    const { courses, chapters, quizzes } = this.state.contentTree;

    const initialCourseId = preselectedCourseId || (courses.length > 0 ? courses[0].id : '');
    const filteredChapters = chapters.filter(ch => ch.course_id === initialCourseId);
    const initialChapterId = preselectedChapterId || (filteredChapters.length > 0 ? filteredChapters[0].id : '');
    const filteredQuizzes = quizzes.filter(q => q.chapter_id === initialChapterId);

    modalBody.innerHTML = `
      <div class="modal-header">
        <div>
          <h3>Add MCQ Question to Bank</h3>
          <span style="color:var(--text-muted); font-size:0.8rem;">Input as many questions as you like into the quiz bank.</span>
        </div>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <div id="m-q-error" style="background:var(--red-soft); color:var(--red); padding:10px 14px; border-radius:6px; font-size:0.88rem; margin-bottom:12px; display:none; border:1px solid var(--red);"></div>
        <div id="m-q-success" style="background:var(--green-soft); color:var(--green); padding:10px 14px; border-radius:6px; font-size:0.88rem; margin-bottom:12px; display:none; border:1px solid var(--green);"></div>

        <form id="form-add-question" onsubmit="app.handleCreateQuestion(event)">
          <div class="grid-3-compact" style="margin-bottom:12px;">
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem;">Course</label>
              <select id="m-q-course" class="form-input" style="padding:6px 10px; font-size:0.88rem;" onchange="app.onQCourseChange()" required>
                ${courses.length === 0 ? '<option value="">-- No Courses --</option>' : courses.map(c => `<option value="${c.id}" ${initialCourseId === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}
              </select>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem;">Chapter</label>
              <select id="m-q-chap" class="form-input" style="padding:6px 10px; font-size:0.88rem;" onchange="app.onQChapChange()" required>
                ${filteredChapters.length === 0 ? '<option value="">-- No Chapters --</option>' : filteredChapters.map(ch => `<option value="${ch.id}" ${initialChapterId === ch.id ? 'selected' : ''}>${ch.name}</option>`).join('')}
              </select>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem;">Target Quiz</label>
              <select id="m-q-quizid" class="form-input" style="padding:6px 10px; font-size:0.88rem;" required>
                ${filteredQuizzes.length === 0 ? '<option value="">-- No Quizzes In Chapter --</option>' : filteredQuizzes.map(q => `<option value="${q.id}" ${preselectedQuizId === q.id ? 'selected' : ''}>${q.title}</option>`).join('')}
              </select>
            </div>
          </div>

          <span id="m-q-quiz-warning" style="color:var(--red); font-size:0.8rem; display:${filteredQuizzes.length === 0 ? 'block' : 'none'}; margin-bottom:10px;">No Quiz exists in this Chapter. Please create a Quiz first.</span>

          <div class="form-group" style="margin-bottom:12px;">
            <label class="form-label" style="font-size:0.85rem;">Question Statement</label>
            <textarea id="m-q-text" class="form-input" rows="2" style="padding:8px 12px; font-size:0.9rem;" placeholder="Enter question statement..." required></textarea>
          </div>

          <div class="grid-2-compact" style="margin-bottom:12px;">
            <div>
              <div class="form-group" style="margin-bottom:10px;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option A</label>
                <input type="text" id="m-q-opta" class="form-input" style="padding:6px 10px; font-size:0.88rem;" placeholder="Option A text..." required>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option B</label>
                <input type="text" id="m-q-optb" class="form-input" style="padding:6px 10px; font-size:0.88rem;" placeholder="Option B text..." required>
              </div>
            </div>

            <div>
              <div class="form-group" style="margin-bottom:10px;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option C</label>
                <input type="text" id="m-q-optc" class="form-input" style="padding:6px 10px; font-size:0.88rem;" placeholder="Option C text..." required>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option D</label>
                <input type="text" id="m-q-optd" class="form-input" style="padding:6px 10px; font-size:0.88rem;" placeholder="Option D text..." required>
              </div>
            </div>
          </div>

          <div class="grid-3-compact" style="margin-bottom:0;">
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem; color:var(--green);">Correct Answer Choice</label>
              <select id="m-q-correct" class="form-input" style="padding:6px 10px; font-size:0.88rem;" required>
                <option value="A">Option A</option>
                <option value="B">Option B</option>
                <option value="C">Option C</option>
                <option value="D">Option D</option>
              </select>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem; color:var(--blue); font-weight:700;">Difficulty *</label>
              <select id="m-q-diff" class="form-input" style="padding:6px 10px; font-size:0.88rem;" required>
                <option value="Easy">Easy — Foundation</option>
                <option value="Medium" selected>Medium — Application</option>
                <option value="Hard">Hard — Challenge</option>
              </select>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem;">Explanation (Optional)</label>
              <input type="text" id="m-q-exp" class="form-input" style="padding:6px 10px; font-size:0.88rem;" placeholder="Explanation for student review...">
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Done / Close</button>
        <button type="submit" form="form-add-question" id="btn-save-question" class="btn btn-success btn-lg" ${filteredQuizzes.length === 0 ? 'disabled' : ''}>Save Question & Add Another 💾</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  onQCourseChange() {
    const courseId = document.getElementById('m-q-course').value;
    const { chapters } = this.state.contentTree;
    const filteredChaps = chapters.filter(ch => ch.course_id === courseId);
    const chapSelect = document.getElementById('m-q-chap');

    if (filteredChaps.length === 0) {
      chapSelect.innerHTML = '<option value="">-- No Chapters Available --</option>';
    } else {
      chapSelect.innerHTML = filteredChaps.map(ch => `<option value="${ch.id}">${ch.name}</option>`).join('');
    }
    this.onQChapChange();
  },

  onQChapChange() {
    const chapId = document.getElementById('m-q-chap').value;
    const { quizzes } = this.state.contentTree;
    const filteredQuizzes = quizzes.filter(q => q.chapter_id === chapId);
    const quizSelect = document.getElementById('m-q-quizid');
    const btnSubmit = document.getElementById('btn-save-question');
    const warningEl = document.getElementById('m-q-quiz-warning');

    if (filteredQuizzes.length === 0) {
      quizSelect.innerHTML = '<option value="">-- No Quizzes In This Chapter --</option>';
      if (btnSubmit) btnSubmit.disabled = true;
      if (warningEl) {
        warningEl.innerText = 'No Quiz exists in this Chapter. Please create a Quiz first.';
        warningEl.style.display = 'block';
      }
    } else {
      quizSelect.innerHTML = filteredQuizzes.map(q => `<option value="${q.id}">${q.title}</option>`).join('');
      if (btnSubmit) btnSubmit.disabled = false;
      if (warningEl) warningEl.style.display = 'none';
    }
  },

  async handleCreateQuestion(e) {
    e.preventDefault();
    const errorEl = document.getElementById('m-q-error');
    const successEl = document.getElementById('m-q-success');

    if (errorEl) errorEl.style.display = 'none';
    if (successEl) successEl.style.display = 'none';

    const quizId = document.getElementById('m-q-quizid').value;
    const questionText = document.getElementById('m-q-text').value;
    const optionA = document.getElementById('m-q-opta').value;
    const optionB = document.getElementById('m-q-optb').value;
    const optionC = document.getElementById('m-q-optc').value;
    const optionD = document.getElementById('m-q-optd').value;
    const correctAnswer = document.getElementById('m-q-correct').value;
    const difficulty = document.getElementById('m-q-diff').value;
    const explanation = document.getElementById('m-q-exp').value;

    if (!quizId) {
      if (errorEl) {
        errorEl.innerText = 'Please select a valid Target Quiz. If no quiz exists in this chapter, create one first.';
        errorEl.style.display = 'block';
      }
      return;
    }

    try {
      await API.createQuestion({
        quizId, questionText, optionA, optionB, optionC, optionD, correctAnswer, explanation, difficulty
      });

      // Ensure this quiz remains expanded
      if (!this.state.expandedQuizzes) this.state.expandedQuizzes = new Set();
      this.state.expandedQuizzes.add(quizId);

      // Update background content tree
      await this.loadAdminContentTree();

      // Show inline success message
      if (successEl) {
        successEl.innerText = '✓ Question saved to bank! You can enter another question below.';
        successEl.style.display = 'block';
      }

      // Reset question input fields for continuous fast entry!
      document.getElementById('m-q-text').value = '';
      document.getElementById('m-q-opta').value = '';
      document.getElementById('m-q-optb').value = '';
      document.getElementById('m-q-optc').value = '';
      document.getElementById('m-q-optd').value = '';
      document.getElementById('m-q-exp').value = '';
      document.getElementById('m-q-text').focus();

    } catch (err) {
      if (errorEl) {
        errorEl.innerText = 'Failed to save question: ' + err.message;
        errorEl.style.display = 'block';
      } else {
        alert('Error adding question: ' + err.message);
      }
    }
  },

  openEditQuestionModal(questionId) {
    const quest = this.state.contentTree.questions.find(q => q.id === questionId);
    if (!quest) {
      alert('Question not found.');
      return;
    }

    const modal = document.getElementById('modal-container');
    const modalBody = document.getElementById('modal-body');
    modalBody.className = 'modal-content modal-content-lg';

    modalBody.innerHTML = `
      <div class="modal-header">
        <div>
          <h3>Edit MCQ Question</h3>
          <span style="color:var(--text-muted); font-size:0.8rem;">Update question statement, choices, or explanation.</span>
        </div>
        <button type="button" class="modal-close-btn" onclick="app.closeModal()" title="Close (Esc)">✕</button>
      </div>

      <div class="modal-body-scroll">
        <div id="m-edit-q-error" style="background:var(--red-soft); color:var(--red); padding:10px 14px; border-radius:6px; font-size:0.88rem; margin-bottom:12px; display:none; border:1px solid var(--red);"></div>

        <form id="form-edit-question" onsubmit="app.handleUpdateQuestion(event, '${quest.id}')">
          <div class="form-group" style="margin-bottom:12px;">
            <label class="form-label" style="font-size:0.85rem;">Question Statement</label>
            <textarea id="m-edit-q-text" class="form-input" rows="2" style="padding:8px 12px; font-size:0.9rem;" required>${this.escapeHtml(quest.question_text)}</textarea>
          </div>

          <div class="grid-2-compact" style="margin-bottom:12px;">
            <div>
              <div class="form-group" style="margin-bottom:10px;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option A</label>
                <input type="text" id="m-edit-q-opta" class="form-input" style="padding:6px 10px; font-size:0.88rem;" value="${this.escapeHtml(quest.option_a)}" required>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option B</label>
                <input type="text" id="m-edit-q-optb" class="form-input" style="padding:6px 10px; font-size:0.88rem;" value="${this.escapeHtml(quest.option_b)}" required>
              </div>
            </div>

            <div>
              <div class="form-group" style="margin-bottom:10px;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option C</label>
                <input type="text" id="m-edit-q-optc" class="form-input" style="padding:6px 10px; font-size:0.88rem;" value="${this.escapeHtml(quest.option_c)}" required>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.8rem; color:var(--blue);">Option D</label>
                <input type="text" id="m-edit-q-optd" class="form-input" style="padding:6px 10px; font-size:0.88rem;" value="${this.escapeHtml(quest.option_d)}" required>
              </div>
            </div>
          </div>

          <div class="grid-3-compact" style="margin-bottom:0;">
            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem; color:var(--green);">Correct Answer Choice</label>
              <select id="m-edit-q-correct" class="form-input" style="padding:6px 10px; font-size:0.88rem;" required>
                <option value="A" ${quest.correct_answer === 'A' ? 'selected' : ''}>Option A</option>
                <option value="B" ${quest.correct_answer === 'B' ? 'selected' : ''}>Option B</option>
                <option value="C" ${quest.correct_answer === 'C' ? 'selected' : ''}>Option C</option>
                <option value="D" ${quest.correct_answer === 'D' ? 'selected' : ''}>Option D</option>
              </select>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem; color:var(--blue); font-weight:700;">Difficulty *</label>
              <select id="m-edit-q-diff" class="form-input" style="padding:6px 10px; font-size:0.88rem;" required>
                <option value="Easy" ${(quest.difficulty || 'Medium') === 'Easy' ? 'selected' : ''}>Easy — Foundation</option>
                <option value="Medium" ${(quest.difficulty || 'Medium') === 'Medium' ? 'selected' : ''}>Medium — Application</option>
                <option value="Hard" ${(quest.difficulty || 'Medium') === 'Hard' ? 'selected' : ''}>Hard — Challenge</option>
              </select>
            </div>

            <div class="form-group" style="margin-bottom:0;">
              <label class="form-label" style="font-size:0.8rem;">Explanation (Optional)</label>
              <input type="text" id="m-edit-q-exp" class="form-input" style="padding:6px 10px; font-size:0.88rem;" value="${this.escapeHtml(quest.explanation || '')}">
            </div>
          </div>
        </form>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" onclick="app.closeModal()">Cancel</button>
        <button type="submit" form="form-edit-question" class="btn btn-primary">Update Question 💾</button>
      </div>
    `;

    modal.style.display = 'flex';
  },

  async handleUpdateQuestion(e, questionId) {
    e.preventDefault();
    const errorEl = document.getElementById('m-edit-q-error');
    if (errorEl) errorEl.style.display = 'none';

    const questionText = document.getElementById('m-edit-q-text').value;
    const optionA = document.getElementById('m-edit-q-opta').value;
    const optionB = document.getElementById('m-edit-q-optb').value;
    const optionC = document.getElementById('m-edit-q-optc').value;
    const optionD = document.getElementById('m-edit-q-optd').value;
    const correctAnswer = document.getElementById('m-edit-q-correct').value;
    const difficulty = document.getElementById('m-edit-q-diff').value;
    const explanation = document.getElementById('m-edit-q-exp').value;

    try {
      await API.updateQuestion(questionId, {
        questionText, optionA, optionB, optionC, optionD, correctAnswer, explanation, difficulty
      });
      this.closeModal();
      await this.loadAdminContentTree();
    } catch (err) {
      if (errorEl) {
        errorEl.innerText = 'Failed to update question: ' + err.message;
        errorEl.style.display = 'block';
      } else {
        alert('Error updating question: ' + err.message);
      }
    }
  },

  async handleDeleteQuestion(questionId) {
    if (!confirm('Are you sure you want to delete this question from the quiz bank?')) {
      return;
    }
    try {
      await API.deleteQuestion(questionId);
      await this.loadAdminContentTree();
    } catch (err) {
      alert('Failed to delete question: ' + err.message);
    }
  },

  closeModal() {
    document.getElementById('modal-container').style.display = 'none';
  }
};

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', () => {
  app.init();
});
