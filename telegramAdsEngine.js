const crypto = require('crypto');
const quizEngine = require('./telegramQuizEngine');

const BOT_API_BASE = 'https://api.telegram.org';

class TelegramAdsEngine {
  constructor() {
    this.db = null;
    this.initialized = false;
    this.initPromise = null;
  }

  init(db) {
    this.db = db;
    quizEngine.init(db, this);
  }

  async ensureReady() {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this._initSchema()
      .then(() => {
        this.initialized = true;
      })
      .catch((err) => {
        this.initPromise = null;
        throw err;
      });

    return this.initPromise;
  }

  async _initSchema() {
    if (!this.db) throw new Error('Database not initialized in TelegramAdsEngine');

    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_ad_config (
        id TEXT PRIMARY KEY,
        bot_token TEXT,
        bot_username TEXT,
        owner_telegram_id TEXT,
        pairing_code TEXT,
        webhook_secret TEXT,
        cron_secret TEXT,
        active_campaign_id TEXT,
        pending_action_json TEXT,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS telegram_ad_campaigns (
        id TEXT PRIMARY KEY,
        business_name TEXT NOT NULL,
        client_contact TEXT,
        notes TEXT,
        target_chat TEXT NOT NULL,
        topic_id INTEGER,
        topic_name TEXT,
        days_of_week TEXT NOT NULL,
        post_time_eat TEXT NOT NULL DEFAULT '13:00',
        start_date TEXT,
        end_date TEXT,
        ad_payload_json TEXT,
        ad_summary TEXT,
        ad_updated_at TEXT,
        last_posted_at TEXT,
        last_posted_date_eat TEXT,
        posts_count INTEGER DEFAULT 0,
        status TEXT DEFAULT 'ACTIVE',
        created_at TEXT
      );

      CREATE TABLE IF NOT EXISTS telegram_ad_drafts (
        id TEXT PRIMARY KEY,
        telegram_user_id TEXT NOT NULL,
        media_group_id TEXT,
        payload_json TEXT NOT NULL,
        summary TEXT,
        created_at TEXT
      );

      CREATE TABLE IF NOT EXISTS telegram_ad_logs (
        id TEXT PRIMARY KEY,
        campaign_id TEXT,
        business_name TEXT,
        target_chat TEXT,
        topic_id INTEGER,
        ad_type TEXT,
        status TEXT,
        telegram_message_id TEXT,
        error_message TEXT,
        posted_at TEXT
      );
    `);

    try {
      await this.db.exec('ALTER TABLE telegram_ad_config ADD COLUMN pending_action_json TEXT;');
    } catch (e) {
      // Column already exists
    }

    try {
      await this.db.exec('ALTER TABLE telegram_ad_drafts ADD COLUMN applied_campaign_id TEXT;');
    } catch (e) {
      // Column already exists
    }

    const existingConfig = await this.db
      .prepare('SELECT * FROM telegram_ad_config WHERE id = ?')
      .get('default');

    if (!existingConfig) {
      const pairingCode = 'cln_' + crypto.randomBytes(6).toString('hex');
      const webhookSecret = crypto.randomBytes(16).toString('hex');
      const cronSecret = crypto.randomBytes(16).toString('hex');
      await this.db
        .prepare(`
          INSERT INTO telegram_ad_config
            (id, bot_token, bot_username, owner_telegram_id, pairing_code, webhook_secret, cron_secret, active_campaign_id, updated_at)
          VALUES ('default', ?, ?, NULL, ?, ?, ?, NULL, ?)
        `)
        .run(
          process.env.TELEGRAM_BOT_TOKEN || null,
          process.env.TELEGRAM_BOT_USERNAME || null,
          pairingCode,
          webhookSecret,
          cronSecret,
          new Date().toISOString()
        );
    }
  }

  // ==========================================
  // ETHIOPIAN TIME HELPERS (EAT = UTC+3)
  // ==========================================
  getEatNowParts(nowMs = Date.now()) {
    const eatDate = new Date(nowMs + 3 * 3600 * 1000);
    const year = eatDate.getUTCFullYear();
    const month = String(eatDate.getUTCMonth() + 1).padStart(2, '0');
    const day = String(eatDate.getUTCDate()).padStart(2, '0');
    const hours = String(eatDate.getUTCHours()).padStart(2, '0');
    const minutes = String(eatDate.getUTCMinutes()).padStart(2, '0');

    return {
      dateStr: `${year}-${month}-${day}`,
      hhmm: `${hours}:${minutes}`,
      dayOfWeek: eatDate.getUTCDay(), // 0=Sun, 1=Mon, ..., 6=Sat
      formatted: `${year}-${month}-${day} ${hours}:${minutes} EAT`
    };
  }

  // ==========================================
  // TARGET CHAT & TOPIC LINK PARSER
  // ==========================================
  parseTargetInput(rawChat, rawTopicId = null) {
    let chat = (rawChat || '').trim();
    let topicId = rawTopicId !== null && rawTopicId !== undefined && rawTopicId !== ''
      ? parseInt(rawTopicId, 10)
      : null;
    if (Number.isNaN(topicId)) topicId = null;

    if (!chat) return { targetChat: '', topicId: null };

    // Handle https://t.me/c/1234567890/45 or https://t.me/c/1234567890/45/102
    const privateMatch = chat.match(/(?:https?:\/\/)?t\.me\/c\/(\d+)(?:\/(\d+))?(?:\/(\d+))?/i);
    if (privateMatch) {
      const targetChat = `-100${privateMatch[1]}`;
      if (topicId === null && privateMatch[2]) {
        topicId = parseInt(privateMatch[2], 10);
      }
      return { targetChat, topicId };
    }

    // Handle https://t.me/CLNfreshman444 or https://t.me/CLNfreshman444/45 or https://t.me/CLNfreshman444/45/102
    const publicMatch = chat.match(/(?:https?:\/\/)?t\.me\/([a-zA-Z0-9_]{3,})(?:\/(\d+))?(?:\/(\d+))?/i);
    if (publicMatch) {
      const targetChat = `@${publicMatch[1]}`;
      if (topicId === null && publicMatch[2]) {
        topicId = parseInt(publicMatch[2], 10);
      }
      return { targetChat, topicId };
    }

    // Numeric chat id or @username
    if (/^-?\d+$/.test(chat)) {
      return { targetChat: chat, topicId };
    }
    if (!chat.startsWith('@')) {
      chat = `@${chat}`;
    }
    return { targetChat: chat, topicId };
  }

  // ==========================================
  // TELEGRAM BOT HTTP API CALLS
  // ==========================================
  async callTelegram(botToken, method, body = {}) {
    if (!botToken) throw new Error('Telegram Bot Token is not configured.');

    const res = await fetch(`${BOT_API_BASE}/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.description || `Telegram API error on ${method}`);
    }
    return data.result;
  }

  async getConfig() {
    await this.ensureReady();
    const cfg = await this.db
      .prepare('SELECT * FROM telegram_ad_config WHERE id = ?')
      .get('default');

    if (cfg && !cfg.bot_token && process.env.TELEGRAM_BOT_TOKEN) {
      cfg.bot_token = process.env.TELEGRAM_BOT_TOKEN;
    }
    return cfg;
  }

  async getPublicStatus(baseUrl = '') {
    await this._syncExpiredCampaigns();
    const cfg = await this.getConfig();
    const campaigns = await this.listCampaigns();
    const logs = await this.listLogs(25);
    const eatNow = this.getEatNowParts();

    const token = cfg.bot_token || '';
    const maskedToken = token
      ? `${token.slice(0, 6)}...${token.slice(-4)}`
      : '';

    const cleanBase = (baseUrl || '').replace(/\/+$/, '');
    const pairingLink = cfg.bot_username && cfg.pairing_code
      ? `https://t.me/${cfg.bot_username}?start=${cfg.pairing_code}`
      : null;

    const cronUrl = cleanBase && cfg.cron_secret
      ? `${cleanBase}/api/cron/telegram-ads?secret=${cfg.cron_secret}`
      : null;

    return {
      configured: Boolean(token),
      botUsername: cfg.bot_username || null,
      maskedToken,
      ownerLinked: Boolean(cfg.owner_telegram_id),
      ownerTelegramId: cfg.owner_telegram_id || null,
      pairingCode: cfg.pairing_code,
      pairingLink,
      activeCampaignId: cfg.active_campaign_id || null,
      cronUrl,
      eatNow,
      campaigns,
      logs
    };
  }

  async configureBot(botToken, publicOrigin) {
    await this.ensureReady();
    const cleanToken = (botToken || '').trim();
    if (!cleanToken || !cleanToken.includes(':')) {
      throw new Error('Please paste a valid Telegram Bot Token from @BotFather.');
    }

    // Verify token via Telegram getMe
    const me = await this.callTelegram(cleanToken, 'getMe');
    const cfg = await this.getConfig();
    const webhookSecret = cfg.webhook_secret || crypto.randomBytes(16).toString('hex');

    await this.db
      .prepare(`
        UPDATE telegram_ad_config
        SET bot_token = ?, bot_username = ?, webhook_secret = ?, updated_at = ?
        WHERE id = 'default'
      `)
      .run(cleanToken, me.username || null, webhookSecret, new Date().toISOString());

    // Register webhook if we have a public HTTPS URL
    let webhookSet = false;
    let webhookNote = '';
    const origin = (publicOrigin || '').replace(/\/+$/, '');
    if (origin.startsWith('https://')) {
      await this.callTelegram(cleanToken, 'setWebhook', {
        url: `${origin}/api/telegram/webhook`,
        secret_token: webhookSecret,
        allowed_updates: ['message', 'callback_query']
      });
      webhookSet = true;
      webhookNote = `Webhook connected to ${origin}/api/telegram/webhook`;
    } else {
      webhookNote = 'Bot verified! Connect webhook from the live HTTPS site so Telegram can push updates.';
    }

    // Set helpful bot command menu
    try {
      await this.callTelegram(cleanToken, 'setMyCommands', {
        commands: [
          { command: 'campaigns', description: 'Manage all customers, times, dates & ads' },
          { command: 'quiz', description: 'Daily 5-MCQ group quiz settings & post now' },
          { command: 'cleanup', description: 'Erase ended/completed ad deals' },
          { command: 'here', description: 'Get current Group Chat ID & Topic ID' },
          { command: 'bind', description: 'Bind a customer campaign to this topic' },
          { command: 'cancel', description: 'Cancel current edit prompt' },
          { command: 'help', description: 'How to update & manage multiple ads' }
        ]
      });
    } catch (e) {
      // Non-critical
    }

    return {
      botUsername: me.username,
      botName: me.first_name,
      webhookSet,
      webhookNote,
      pairingLink: me.username ? `https://t.me/${me.username}?start=${cfg.pairing_code}` : null
    };
  }

  async disconnectBot() {
    await this.ensureReady();
    const cfg = await this.getConfig();
    if (cfg.bot_token) {
      try {
        await this.callTelegram(cfg.bot_token, 'deleteWebhook', {});
      } catch (e) {
        // Ignore API failure during disconnect
      }
    }
    await this.db
      .prepare(`
        UPDATE telegram_ad_config
        SET bot_token = NULL, bot_username = NULL, owner_telegram_id = NULL, updated_at = ?
        WHERE id = 'default'
      `)
      .run(new Date().toISOString());
  }

  // ==========================================
  // CAMPAIGN CRUD
  // ==========================================
  async listCampaigns() {
    await this.ensureReady();
    const rows = await this.db
      .prepare('SELECT * FROM telegram_ad_campaigns ORDER BY created_at DESC')
      .all();

    return rows.map((r) => this._hydrateCampaign(r));
  }

  async getCampaignById(id) {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM telegram_ad_campaigns WHERE id = ?')
      .get(id);
    return row ? this._hydrateCampaign(row) : null;
  }

  _hydrateCampaign(r) {
    let days = [1, 3, 5];
    try {
      days = JSON.parse(r.days_of_week || '[1,3,5]');
    } catch (e) {
      days = [1, 3, 5];
    }

    let adPayload = null;
    try {
      adPayload = r.ad_payload_json ? JSON.parse(r.ad_payload_json) : null;
    } catch (e) {
      adPayload = null;
    }

    return {
      id: r.id,
      businessName: r.business_name,
      clientContact: r.client_contact || '',
      notes: r.notes || '',
      targetChat: r.target_chat,
      topicId: r.topic_id !== null && r.topic_id !== undefined ? Number(r.topic_id) : null,
      topicName: r.topic_name || '',
      daysOfWeek: days,
      postTimeEat: r.post_time_eat || '13:00',
      startDate: r.start_date || '',
      endDate: r.end_date || '',
      adPayload,
      adSummary: r.ad_summary || '',
      adUpdatedAt: r.ad_updated_at || null,
      lastPostedAt: r.last_posted_at || null,
      lastPostedDateEat: r.last_posted_date_eat || null,
      postsCount: Number(r.posts_count || 0),
      status: r.status || 'ACTIVE',
      createdAt: r.created_at
    };
  }

  async createCampaign(input) {
    await this.ensureReady();
    const businessName = (input.businessName || '').trim();
    if (!businessName) throw new Error('Business / Advertiser name is required.');

    const { targetChat, topicId } = this.parseTargetInput(input.targetChat, input.topicId);
    if (!targetChat) throw new Error('Target Telegram Group link or @username is required.');

    const days = Array.isArray(input.daysOfWeek) && input.daysOfWeek.length > 0
      ? input.daysOfWeek.map((d) => Number(d)).filter((d) => d >= 0 && d <= 6)
      : [1, 3, 5];
    if (days.length === 0) throw new Error('Select at least one day of the week.');

    const postTimeEat = /^\d{2}:\d{2}$/.test(input.postTimeEat || '')
      ? input.postTimeEat
      : '13:00';

    const eatNow = this.getEatNowParts();
    const startDate = input.startDate || eatNow.dateStr;
    const defaultEndMs = Date.now() + 30 * 24 * 3600 * 1000;
    const endDate = input.endDate || this.getEatNowParts(defaultEndMs).dateStr;

    const id = 'ad_' + Date.now() + '_' + Math.round(Math.random() * 999);
    const nowIso = new Date().toISOString();

    let adPayloadJson = null;
    let adSummary = 'Waiting for ad content (send text, image, PDF, or video to your Bot)';
    let adUpdatedAt = null;

    if (input.initialText && input.initialText.trim()) {
      const payload = {
        kind: 'text',
        text: input.initialText.trim(),
        entities: []
      };
      adPayloadJson = JSON.stringify(payload);
      adSummary = this._summarizePayload(payload);
      adUpdatedAt = nowIso;
    }

    await this.db
      .prepare(`
        INSERT INTO telegram_ad_campaigns
          (id, business_name, client_contact, notes, target_chat, topic_id, topic_name,
           days_of_week, post_time_eat, start_date, end_date,
           ad_payload_json, ad_summary, ad_updated_at, posts_count, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'ACTIVE', ?)
      `)
      .run(
        id,
        businessName,
        (input.clientContact || '').trim(),
        (input.notes || '').trim(),
        targetChat,
        topicId,
        (input.topicName || '').trim(),
        JSON.stringify(days),
        postTimeEat,
        startDate,
        endDate,
        adPayloadJson,
        adSummary,
        adUpdatedAt,
        nowIso
      );

    // If no active_campaign_id is set yet, pin this one as the default target for the bot
    const cfg = await this.getConfig();
    if (!cfg.active_campaign_id) {
      await this.setActiveCampaign(id);
    }

    return await this.getCampaignById(id);
  }

  async updateCampaign(id, input) {
    await this.ensureReady();
    const existing = await this.getCampaignById(id);
    if (!existing) throw new Error('Campaign not found.');

    const businessName = input.businessName !== undefined ? input.businessName.trim() : existing.businessName;
    if (!businessName) throw new Error('Business name cannot be empty.');

    const parsed = input.targetChat !== undefined
      ? this.parseTargetInput(input.targetChat, input.topicId !== undefined ? input.topicId : existing.topicId)
      : { targetChat: existing.targetChat, topicId: existing.topicId };

    const days = Array.isArray(input.daysOfWeek) && input.daysOfWeek.length > 0
      ? input.daysOfWeek.map((d) => Number(d)).filter((d) => d >= 0 && d <= 6)
      : existing.daysOfWeek;

    const postTimeEat = /^\d{2}:\d{2}$/.test(input.postTimeEat || '')
      ? input.postTimeEat
      : existing.postTimeEat;

    let adPayloadJson = existing.adPayload ? JSON.stringify(existing.adPayload) : null;
    let adSummary = existing.adSummary;
    let adUpdatedAt = existing.adUpdatedAt;

    if (input.adText !== undefined && input.adText.trim() !== '') {
      const payload = {
        kind: 'text',
        text: input.adText.trim(),
        entities: []
      };
      adPayloadJson = JSON.stringify(payload);
      adSummary = this._summarizePayload(payload);
      adUpdatedAt = new Date().toISOString();
    }

    let status = ['ACTIVE', 'PAUSED', 'COMPLETED'].includes(input.status)
      ? input.status
      : existing.status;

    const finalEndDate = input.endDate !== undefined ? input.endDate : existing.endDate;
    const eatNow = this.getEatNowParts();
    if (input.status === undefined && finalEndDate) {
      if (finalEndDate < eatNow.dateStr) {
        status = 'COMPLETED';
      } else if (existing.status === 'COMPLETED' && finalEndDate >= eatNow.dateStr) {
        status = 'ACTIVE';
      }
    }

    await this.db
      .prepare(`
        UPDATE telegram_ad_campaigns
        SET business_name = ?, client_contact = ?, notes = ?,
            target_chat = ?, topic_id = ?, topic_name = ?,
            days_of_week = ?, post_time_eat = ?, start_date = ?, end_date = ?,
            ad_payload_json = ?, ad_summary = ?, ad_updated_at = ?, status = ?
        WHERE id = ?
      `)
      .run(
        businessName,
        input.clientContact !== undefined ? input.clientContact.trim() : existing.clientContact,
        input.notes !== undefined ? input.notes.trim() : existing.notes,
        parsed.targetChat,
        parsed.topicId,
        input.topicName !== undefined ? input.topicName.trim() : existing.topicName,
        JSON.stringify(days),
        postTimeEat,
        input.startDate !== undefined ? input.startDate : existing.startDate,
        finalEndDate,
        adPayloadJson,
        adSummary,
        adUpdatedAt,
        status,
        id
      );

    return await this.getCampaignById(id);
  }

  async _syncExpiredCampaigns() {
    await this.ensureReady();
    const eatNow = this.getEatNowParts();
    await this.db
      .prepare(`
        UPDATE telegram_ad_campaigns
        SET status = 'COMPLETED'
        WHERE status = 'ACTIVE' AND end_date IS NOT NULL AND end_date != '' AND end_date < ?
      `)
      .run(eatNow.dateStr);
  }

  async cleanupCompletedCampaigns() {
    await this._syncExpiredCampaigns();
    const completedRows = await this.db
      .prepare("SELECT id, business_name FROM telegram_ad_campaigns WHERE status = 'COMPLETED'")
      .all();

    if (!completedRows || completedRows.length === 0) {
      return { deletedCount: 0, deletedNames: [] };
    }

    const deletedIds = new Set(completedRows.map((r) => r.id));
    const deletedNames = completedRows.map((r) => r.business_name);

    await this.db
      .prepare("DELETE FROM telegram_ad_campaigns WHERE status = 'COMPLETED'")
      .run();

    const cfg = await this.getConfig();
    if (cfg && cfg.active_campaign_id && deletedIds.has(cfg.active_campaign_id)) {
      const next = await this.db
        .prepare("SELECT id FROM telegram_ad_campaigns WHERE status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1")
        .get();
      await this.setActiveCampaign(next ? next.id : null);
    }

    return { deletedCount: completedRows.length, deletedNames };
  }

  async deleteCampaign(id) {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM telegram_ad_campaigns WHERE id = ?').run(id);
    const cfg = await this.getConfig();
    if (cfg.active_campaign_id === id) {
      const next = await this.db
        .prepare("SELECT id FROM telegram_ad_campaigns WHERE status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1")
        .get();
      await this.setActiveCampaign(next ? next.id : null);
    }
  }

  async setActiveCampaign(campaignId) {
    await this.ensureReady();
    await this.db
      .prepare('UPDATE telegram_ad_config SET active_campaign_id = ?, updated_at = ? WHERE id = ?')
      .run(campaignId || null, new Date().toISOString(), 'default');
  }

  async _setPendingAction(actionObj) {
    await this.ensureReady();
    const raw = actionObj ? JSON.stringify(actionObj) : null;
    await this.db
      .prepare('UPDATE telegram_ad_config SET pending_action_json = ?, updated_at = ? WHERE id = ?')
      .run(raw, new Date().toISOString(), 'default');
  }

  async _clearPendingAction() {
    await this._setPendingAction(null);
  }

  _getPendingAction(cfg) {
    if (!cfg || !cfg.pending_action_json) return null;
    try {
      return JSON.parse(cfg.pending_action_json);
    } catch (e) {
      return null;
    }
  }

  _addDaysToDateStr(dateStr, daysToAdd) {
    const base = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')
      ? dateStr
      : this.getEatNowParts().dateStr;
    const [y, m, d] = base.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + daysToAdd));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }

  _parseTimeInput(raw) {
    const clean = (raw || '').trim().toLowerCase();
    if (!clean) return { ok: false, error: 'Please enter a time like 13:00 or 1:30 PM.' };

    // 4-digit compact e.g. 1300
    const compactMatch = clean.match(/^(\d{2})(\d{2})$/);
    if (compactMatch) {
      const h = parseInt(compactMatch[1], 10);
      const m = parseInt(compactMatch[2], 10);
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        return { ok: true, hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
      }
      return { ok: false, error: 'Invalid time. Hours must be 00–23 and minutes 00–59.' };
    }

    const match = clean.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i);
    if (!match) {
      return { ok: false, error: 'Invalid format. Examples: 13:00, 1:30 PM, 9:00 AM, or 20:00.' };
    }

    let h = parseInt(match[1], 10);
    const m = match[2] !== undefined ? parseInt(match[2], 10) : 0;
    const ampm = match[3] ? match[3].toLowerCase() : null;

    if (m < 0 || m > 59) {
      return { ok: false, error: 'Minutes must be between 00 and 59.' };
    }

    if (ampm) {
      if (h < 1 || h > 12) {
        return { ok: false, error: 'When using AM/PM, hour must be 1–12 (e.g. 1:00 PM).' };
      }
      if (ampm === 'am') {
        h = h === 12 ? 0 : h;
      } else {
        h = h === 12 ? 12 : h + 12;
      }
    } else if (h < 0 || h > 23) {
      return { ok: false, error: 'Hour must be 0–23 (or add AM/PM, e.g. 1:00 PM).' };
    }

    return { ok: true, hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
  }

  _parseEndDateInput(raw, referenceDateStr) {
    const clean = (raw || '').trim();
    if (!clean) return { ok: false, error: 'Please enter a date like 2027-01-15 or +30.' };

    // Relative days like +7, +30, +14d, 30d
    const relMatch = clean.match(/^\+?(\d{1,3})\s*d(?:ays?)?$/i) || clean.match(/^\+(\d{1,3})$/);
    if (relMatch) {
      const days = parseInt(relMatch[1], 10);
      if (days < 0 || days > 730) {
        return { ok: false, error: 'Please enter between 0 and 730 days.' };
      }
      return { ok: true, dateStr: this._addDaysToDateStr(referenceDateStr, days) };
    }

    // Standard YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (isoMatch) {
      const y = parseInt(isoMatch[1], 10);
      const m = parseInt(isoMatch[2], 10);
      const d = parseInt(isoMatch[3], 10);
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
        return {
          ok: true,
          dateStr: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
        };
      }
      return { ok: false, error: 'That calendar date does not exist. Try YYYY-MM-DD (e.g. 2027-01-05).' };
    }

    // Natural month format e.g. "Jan 15 2027" or "Dec 31"
    const months = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
      apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
      aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
      nov: 11, november: 11, dec: 12, december: 12
    };
    const nat1 = clean.match(/^([a-zA-Z]+)\s+(\d{1,2})(?:,?\s*(\d{4}))?$/);
    const nat2 = clean.match(/^(\d{1,2})\s+([a-zA-Z]+)(?:,?\s*(\d{4}))?$/);
    let monKey, dayNum, yearNum;
    if (nat1) {
      monKey = nat1[1].toLowerCase();
      dayNum = parseInt(nat1[2], 10);
      yearNum = nat1[3] ? parseInt(nat1[3], 10) : parseInt(this.getEatNowParts().dateStr.slice(0, 4), 10);
    } else if (nat2) {
      dayNum = parseInt(nat2[1], 10);
      monKey = nat2[2].toLowerCase();
      yearNum = nat2[3] ? parseInt(nat2[3], 10) : parseInt(this.getEatNowParts().dateStr.slice(0, 4), 10);
    }

    if (monKey && months[monKey]) {
      const m = months[monKey];
      const dt = new Date(Date.UTC(yearNum, m - 1, dayNum));
      if (dt.getUTCFullYear() === yearNum && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === dayNum) {
        let candidate = `${yearNum}-${String(m).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
        // If user omitted year and that month/day already passed this year, assume next year
        if (!nat1?.[3] && !nat2?.[3] && candidate < this.getEatNowParts().dateStr) {
          const nextY = yearNum + 1;
          candidate = `${nextY}-${String(m).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
        }
        return { ok: true, dateStr: candidate };
      }
    }

    return {
      ok: false,
      error: 'Unrecognized date format. Use YYYY-MM-DD (e.g. 2027-01-15), "Jan 15", or "+30" for 30 days from today.'
    };
  }

  async saveAdPayloadToCampaign(campaignId, payload) {
    await this.ensureReady();
    const summary = this._summarizePayload(payload);
    const nowIso = new Date().toISOString();

    await this.db
      .prepare(`
        UPDATE telegram_ad_campaigns
        SET ad_payload_json = ?, ad_summary = ?, ad_updated_at = ?
        WHERE id = ?
      `)
      .run(JSON.stringify(payload), summary, nowIso, campaignId);

    return summary;
  }

  async listLogs(limit = 30) {
    await this.ensureReady();
    return await this.db
      .prepare('SELECT * FROM telegram_ad_logs ORDER BY posted_at DESC LIMIT ?')
      .all(limit);
  }

  // ==========================================
  // PAYLOAD EXTRACTION & SENDING TO TELEGRAM
  // ==========================================
  _summarizePayload(payload) {
    if (!payload) return 'No ad content set';
    const snippet = (str) => {
      const clean = (str || '').replace(/\s+/g, ' ').trim();
      return clean.length > 75 ? clean.slice(0, 72) + '...' : clean;
    };

    switch (payload.kind) {
      case 'text':
        return `📝 Text: ${snippet(payload.text)}`;
      case 'photo':
        return `🖼️ Image${payload.caption ? `: ${snippet(payload.caption)}` : ''}`;
      case 'document':
        return `📄 Doc (${payload.file_name || 'file'})${payload.caption ? `: ${snippet(payload.caption)}` : ''}`;
      case 'video':
        return `🎥 Video${payload.caption ? `: ${snippet(payload.caption)}` : ''}`;
      case 'animation':
        return `🎞️ GIF${payload.caption ? `: ${snippet(payload.caption)}` : ''}`;
      case 'audio':
        return `🎵 Audio${payload.caption ? `: ${snippet(payload.caption)}` : ''}`;
      case 'voice':
        return `🎙️ Voice message`;
      case 'media_group': {
        const count = (payload.items || []).length;
        const firstWithCaption = (payload.items || []).find((i) => i.caption);
        return `📚 Album (${count} items)${firstWithCaption ? `: ${snippet(firstWithCaption.caption)}` : ''}`;
      }
      default:
        return 'Ad content saved';
    }
  }

  _extractMessagePayload(msg) {
    if (msg.photo && msg.photo.length > 0) {
      const largest = msg.photo[msg.photo.length - 1];
      return {
        kind: 'photo',
        file_id: largest.file_id,
        caption: msg.caption || '',
        entities: msg.caption_entities || []
      };
    }

    if (msg.document) {
      return {
        kind: 'document',
        file_id: msg.document.file_id,
        file_name: msg.document.file_name || 'document',
        caption: msg.caption || '',
        entities: msg.caption_entities || []
      };
    }

    if (msg.video) {
      return {
        kind: 'video',
        file_id: msg.video.file_id,
        caption: msg.caption || '',
        entities: msg.caption_entities || []
      };
    }

    if (msg.animation) {
      return {
        kind: 'animation',
        file_id: msg.animation.file_id,
        caption: msg.caption || '',
        entities: msg.caption_entities || []
      };
    }

    if (msg.audio) {
      return {
        kind: 'audio',
        file_id: msg.audio.file_id,
        caption: msg.caption || '',
        entities: msg.caption_entities || []
      };
    }

    if (msg.voice) {
      return {
        kind: 'voice',
        file_id: msg.voice.file_id,
        caption: msg.caption || '',
        entities: msg.caption_entities || []
      };
    }

    if (msg.text) {
      return {
        kind: 'text',
        text: msg.text,
        entities: msg.entities || []
      };
    }

    return null;
  }

  async sendAdPayload(botToken, targetChat, topicId, payload) {
    if (!payload) throw new Error('Campaign has no ad message saved yet.');

    const threadProps = topicId && Number(topicId) > 1 ? { message_thread_id: Number(topicId) } : {};

    if (payload.kind === 'text') {
      const body = {
        chat_id: targetChat,
        text: payload.text,
        ...threadProps
      };
      if (payload.entities && payload.entities.length > 0) {
        body.entities = payload.entities;
      }
      const res = await this.callTelegram(botToken, 'sendMessage', body);
      return String(res.message_id);
    }

    if (['photo', 'document', 'video', 'animation', 'audio', 'voice'].includes(payload.kind)) {
      const methodMap = {
        photo: 'sendPhoto',
        document: 'sendDocument',
        video: 'sendVideo',
        animation: 'sendAnimation',
        audio: 'sendAudio',
        voice: 'sendVoice'
      };
      const body = {
        chat_id: targetChat,
        [payload.kind]: payload.file_id,
        ...threadProps
      };
      if (payload.caption) {
        body.caption = payload.caption;
        if (payload.entities && payload.entities.length > 0) {
          body.caption_entities = payload.entities;
        }
      }
      const res = await this.callTelegram(botToken, methodMap[payload.kind], body);
      return String(res.message_id);
    }

    if (payload.kind === 'media_group' && Array.isArray(payload.items) && payload.items.length > 0) {
      // Group compatible media types together per Telegram API rules (photo/video vs document vs audio)
      const visualItems = payload.items.filter((i) => i.kind === 'photo' || i.kind === 'video');
      const docItems = payload.items.filter((i) => i.kind === 'document');
      const audioItems = payload.items.filter((i) => i.kind === 'audio');

      const sentIds = [];
      for (const batch of [visualItems, docItems, audioItems]) {
        if (batch.length === 0) continue;
        if (batch.length === 1) {
          const id = await this.sendAdPayload(botToken, targetChat, topicId, batch[0]);
          sentIds.push(id);
        } else {
          const media = batch.map((item) => {
            const m = {
              type: item.kind,
              media: item.file_id
            };
            if (item.caption) {
              m.caption = item.caption;
              if (item.entities && item.entities.length > 0) {
                m.caption_entities = item.entities;
              }
            }
            return m;
          });
          const res = await this.callTelegram(botToken, 'sendMediaGroup', {
            chat_id: targetChat,
            media,
            ...threadProps
          });
          if (Array.isArray(res) && res[0]) sentIds.push(String(res[0].message_id));
        }
      }
      return sentIds.join(',');
    }

    throw new Error(`Unsupported ad payload type: ${payload.kind}`);
  }

  async postCampaignNow(campaignId, options = { isScheduled: false }) {
    await this.ensureReady();
    const cfg = await this.getConfig();
    if (!cfg.bot_token) throw new Error('Connect your Telegram Bot first.');

    const campaign = await this.getCampaignById(campaignId);
    if (!campaign) throw new Error('Campaign not found.');
    if (!campaign.adPayload) {
      throw new Error(`No ad message/media is saved yet for "${campaign.businessName}". Forward or send an ad to the bot first.`);
    }

    const eatNow = this.getEatNowParts();
    const logId = 'log_' + Date.now() + '_' + Math.round(Math.random() * 999);

    try {
      const msgId = await this.sendAdPayload(
        cfg.bot_token,
        campaign.targetChat,
        campaign.topicId,
        campaign.adPayload
      );

      if (options && options.isScheduled) {
        await this.db
          .prepare(`
            UPDATE telegram_ad_campaigns
            SET last_posted_at = ?,
                last_posted_date_eat = ?,
                posts_count = COALESCE(posts_count, 0) + 1
            WHERE id = ?
          `)
          .run(new Date().toISOString(), eatNow.dateStr, campaign.id);
      } else {
        await this.db
          .prepare(`
            UPDATE telegram_ad_campaigns
            SET last_posted_at = ?,
                posts_count = COALESCE(posts_count, 0) + 1
            WHERE id = ?
          `)
          .run(new Date().toISOString(), campaign.id);
      }

      await this.db
        .prepare(`
          INSERT INTO telegram_ad_logs
            (id, campaign_id, business_name, target_chat, topic_id, ad_type, status, telegram_message_id, error_message, posted_at)
          VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS', ?, NULL, ?)
        `)
        .run(
          logId,
          campaign.id,
          campaign.businessName,
          campaign.targetChat,
          campaign.topicId,
          campaign.adPayload.kind,
          msgId,
          new Date().toISOString()
        );

      return { success: true, messageId: msgId, campaignName: campaign.businessName };
    } catch (err) {
      await this.db
        .prepare(`
          INSERT INTO telegram_ad_logs
            (id, campaign_id, business_name, target_chat, topic_id, ad_type, status, telegram_message_id, error_message, posted_at)
          VALUES (?, ?, ?, ?, ?, ?, 'FAILED', NULL, ?, ?)
        `)
        .run(
          logId,
          campaign.id,
          campaign.businessName,
          campaign.targetChat,
          campaign.topicId,
          campaign.adPayload.kind,
          err.message,
          new Date().toISOString()
        );

      throw err;
    }
  }

  // ==========================================
  // SCHEDULER / CRON ENGINE (24/7 SAFE & ATOMIC)
  // ==========================================
  async runScheduledCheck() {
    await this.ensureReady();
    const cfg = await this.getConfig();
    if (!cfg || !cfg.bot_token) {
      return { skipped: true, reason: 'Bot not configured', eatNow: this.getEatNowParts() };
    }

    const eatNow = this.getEatNowParts();
    const campaigns = await this.listCampaigns();
    const report = {
      eatNow,
      checked: campaigns.length,
      posted: [],
      completed: [],
      errors: []
    };

    for (const c of campaigns) {
      if (c.status !== 'ACTIVE') continue;

      // Check end date -> auto-complete expired 1-month deals
      if (c.endDate && eatNow.dateStr > c.endDate) {
        await this.db
          .prepare("UPDATE telegram_ad_campaigns SET status = 'COMPLETED' WHERE id = ?")
          .run(c.id);
        report.completed.push(c.businessName);
        continue;
      }

      // Check start date
      if (c.startDate && eatNow.dateStr < c.startDate) continue;

      // Check day of week (e.g., [1, 3, 5] for Mon, Wed, Fri)
      if (!c.daysOfWeek.includes(eatNow.dayOfWeek)) continue;

      // Check already posted today in EAT
      if (c.lastPostedDateEat === eatNow.dateStr) continue;

      // Check target time (e.g., "13:00" EAT)
      if (eatNow.hhmm < (c.postTimeEat || '13:00')) continue;

      if (!c.adPayload) continue;

      // Atomic lock: claim today's date BEFORE calling Telegram API so overlapping crons never double-post
      const claim = await this.db
        .prepare(`
          UPDATE telegram_ad_campaigns
          SET last_posted_date_eat = ?
          WHERE id = ? AND (last_posted_date_eat IS NULL OR last_posted_date_eat != ?)
        `)
        .run(eatNow.dateStr, c.id, eatNow.dateStr);

      if (!claim || claim.changes === 0) continue;

      try {
        const res = await this.postCampaignNow(c.id, { isScheduled: true });
        report.posted.push({ id: c.id, businessName: c.businessName, messageId: res.messageId });

        // Quietly notify the owner on Telegram so they know the ad went out cleanly
        if (cfg.owner_telegram_id) {
          const topicLabel = c.topicName ? ` (${c.topicName})` : (c.topicId ? ` (Topic #${c.topicId})` : '');
          await this.callTelegram(cfg.bot_token, 'sendMessage', {
            chat_id: cfg.owner_telegram_id,
            text: `✅ Auto-Posted Ad!\n\n📌 Business: ${c.businessName}\n📢 Group: ${c.targetChat}${topicLabel}\n🕒 Time: ${eatNow.formatted}\n\n(The same ad will repeat on the next scheduled day unless you send me a new one.)`
          }).catch(() => {});
        }
      } catch (err) {
        // Release lock on failure so a fix + retry today can succeed
        await this.db
          .prepare('UPDATE telegram_ad_campaigns SET last_posted_date_eat = NULL WHERE id = ?')
          .run(c.id)
          .catch(() => {});

        report.errors.push({ id: c.id, businessName: c.businessName, error: err.message });

        if (cfg.owner_telegram_id) {
          await this.callTelegram(cfg.bot_token, 'sendMessage', {
            chat_id: cfg.owner_telegram_id,
            text: `⚠️ Failed to auto-post ad for "${c.businessName}" to ${c.targetChat}:\n${err.message}\n\nMake sure the bot is added as an Admin with Send Messages permission in that group.`
          }).catch(() => {});
        }
      }
    }

    return report;
  }

  // ==========================================
  // TELEGRAM WEBHOOK HANDLER (BOT INTERACTIONS)
  // ==========================================
  async handleWebhookUpdate(update, secretHeader) {
    await this.ensureReady();
    const cfg = await this.getConfig();
    if (!cfg || !cfg.bot_token) return;

    if (cfg.webhook_secret && secretHeader !== cfg.webhook_secret) {
      const err = new Error('Invalid Telegram webhook secret');
      err.status = 403;
      throw err;
    }

    if (update.callback_query) {
      await this._handleCallbackQuery(cfg, update.callback_query);
      return;
    }

    if (update.message) {
      await this._handleIncomingMessage(cfg, update.message);
    }
  }

  async _handleIncomingMessage(cfg, msg) {
    const botToken = cfg.bot_token;
    const fromId = msg.from ? String(msg.from.id) : null;
    const chatId = String(msg.chat.id);
    const isPrivate = msg.chat.type === 'private';
    const text = (msg.text || '').trim();

    // 1. Handle Pairing Command (/start <pairing_code>) from private chat
    if (isPrivate && text.startsWith('/start')) {
      const parts = text.split(/\s+/);
      const code = parts[1] || '';

      if (code && code === cfg.pairing_code) {
        await this.db
          .prepare('UPDATE telegram_ad_config SET owner_telegram_id = ?, pending_action_json = NULL, updated_at = ? WHERE id = ?')
          .run(fromId, new Date().toISOString(), 'default');

        const campaigns = await this.listCampaigns();
        const activeList = campaigns.filter((c) => c.status === 'ACTIVE');

        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text:
            `✅ Your Telegram account is now paired as CLN Ad Bot Owner!\n\n` +
            `How to manage multiple customer ads:\n` +
            `• Forward any ad (Text, Photo, PDF, Video, Album) here — if you have 2+ clients, I will ask you with 1-tap buttons which customer it belongs to.\n` +
            `• Use /campaigns anytime to change any customer's posting time, end date, days, name, preview their ad, or erase ended deals.\n\n` +
            `Active campaigns: ${activeList.length}`
        });
        if (campaigns.length > 0) {
          await this._renderCampaignsList(botToken, chatId);
        }
        return;
      }

      if (cfg.owner_telegram_id && fromId !== String(cfg.owner_telegram_id)) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: '🔒 This bot is private to the CLN channel owner.'
        });
        return;
      }
    }

    const isOwnerUser = cfg.owner_telegram_id && fromId === String(cfg.owner_telegram_id);
    const isAnonymousGroupAdmin = !isPrivate && msg.sender_chat && String(msg.sender_chat.id) === chatId;

    // 2. Verify sender is the authorized owner (or anonymous admin inside the group)
    if (!isOwnerUser && !isAnonymousGroupAdmin) {
      if (isPrivate) {
        const msgText = cfg.owner_telegram_id
          ? '🔒 This bot is private to the paired CLN owner.'
          : '🔒 Your Telegram account is not paired yet!\n\nBecause this chat was already open earlier, please copy & send your pairing command from CLN Admin Panel > Telegram Ad Manager:\n/start YOUR_PAIRING_CODE';
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: msgText
        });
      }
      return;
    }

    // 3. Commands inside a Telegram Group / Supergroup Topic
    if (!isPrivate) {
      if (text.startsWith('/here') || text.startsWith('/bind')) {
        const rawThreadId = msg.message_thread_id ? Number(msg.message_thread_id) : null;
        const threadId = rawThreadId && rawThreadId > 1 ? rawThreadId : null;
        const replyThreadProps = threadId ? { message_thread_id: threadId } : {};
        const groupTarget = msg.chat.username ? `@${msg.chat.username}` : chatId;
        const campaigns = await this.listCampaigns();

        // /bind <index> directly updates the campaign's target_chat and topic_id
        const bindArg = text.split(/\s+/)[1];
        if (text.startsWith('/bind') && bindArg) {
          const idx = parseInt(bindArg, 10) - 1;
          const targetCamp = campaigns[idx] || campaigns.find((c) => c.id === bindArg);
          if (targetCamp) {
            await this.db
              .prepare('UPDATE telegram_ad_campaigns SET target_chat = ?, topic_id = ? WHERE id = ?')
              .run(groupTarget, threadId, targetCamp.id);
            await this.callTelegram(botToken, 'sendMessage', {
              chat_id: chatId,
              ...replyThreadProps,
              text: `✅ Bound "${targetCamp.businessName}" to this topic! (${groupTarget}${threadId ? `, Topic #${threadId}` : ' (General)'})`
            });
            return;
          }
        }

        const buttons = campaigns.slice(0, 7).map((c) => ([
          {
            text: `📌 Bind Ad "${c.businessName}" here`,
            callback_data: `bind:${c.id}:${threadId || 0}`
          }
        ]));
        buttons.push([
          {
            text: '🧠 Bind Daily 5-MCQ Quiz here',
            callback_data: `qz:bind:${threadId || 0}`
          }
        ]);

        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          ...replyThreadProps,
          text:
            `📍 Group Detected!\n` +
            `Chat: ${groupTarget}\n` +
            `Numeric ID: ${chatId}\n` +
            `Topic ID: ${threadId || 'General / Main Chat'}\n\n` +
            `Tap below to post ads or daily 5 MCQs into this exact topic:`,
          reply_markup: { inline_keyboard: buttons }
        });
      }
      return;
    }

    // 4. Private Chat Bot Commands (always clear any stale pending input when user runs a command)
    if (text.startsWith('/')) {
      const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();

      if (cmd === '/cancel') {
        await this._clearPendingAction();
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: '❌ Cancelled. Send /campaigns anytime to manage your customers, or forward an ad message.'
        });
        return;
      }

      if (cmd === '/here' || cmd === '/bind') {
        await this._clearPendingAction();
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text:
            `📍 That command goes inside your Telegram Group!\n\n` +
            `1. Open your group (@CLNfreshman444)\n` +
            `2. Tap the exact Topic where you want the ads posted\n` +
            `3. Type /here inside that Topic and tap Bind!`
        });
        return;
      }

      if (cmd === '/cleanup') {
        await this._clearPendingAction();
        await this._syncExpiredCampaigns();
        const campaigns = await this.listCampaigns();
        const ended = campaigns.filter((c) => c.status === 'COMPLETED');
        if (ended.length === 0) {
          await this.callTelegram(botToken, 'sendMessage', {
            chat_id: chatId,
            text: '✨ No ended/completed ad deals to erase right now!'
          });
          return;
        }
        const names = ended.map((c, i) => `${i + 1}. ${c.businessName} (Ended: ${c.endDate || 'N/A'})`).join('\n');
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `🧹 Found ${ended.length} Ended Ad Deal(s):\n\n${names}\n\nDo you want to permanently erase all ended deals?`,
          reply_markup: {
            inline_keyboard: [
              [{ text: `🗑️ Yes, Erase ${ended.length} Ended Deal(s)`, callback_data: 'cc:0' }],
              [{ text: '↩️ Back to Campaigns', callback_data: 'ls:0' }]
            ]
          }
        });
        return;
      }

      if (cmd === '/quiz') {
        await this._clearPendingAction();
        await this._renderDailyQuizCard(botToken, chatId);
        return;
      }

      if (cmd === '/campaigns' || cmd === '/start' || cmd === '/help') {
        await this._clearPendingAction();
        await this._renderCampaignsList(botToken, chatId);
        return;
      }

      await this._clearPendingAction();
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: 'Unknown command.\n• /campaigns — Manage customers, times, end dates & ads\n• /quiz — Manage Daily 5-MCQ engagement quiz\n• /cleanup — Erase ended ad deals\n• /cancel — Cancel current prompt\n\nOr simply forward any ad (Text, Photo, PDF, Video) here!'
      });
      return;
    }

    // 5. Check Pending Text Input Action (e.g. typing Time, End Date, Rename, New Client)
    const pendingAction = this._getPendingAction(cfg);
    if (pendingAction && pendingAction.kind !== 'update_ad') {
      const isPlainTextOnly = Boolean(msg.text) && !msg.photo && !msg.document && !msg.video && !msg.animation && !msg.audio && !msg.voice;
      if (isPlainTextOnly) {
        await this._handlePendingTextInput(botToken, chatId, pendingAction, text);
        return;
      }
      // User sent media instead of finishing text prompt -> clear text prompt and treat as an ad forward
      await this._clearPendingAction();
    }

    // 6. Handle Incoming Ad Content (Text, Photo, PDF/Doc, Video, GIF, Audio, Album)
    const extracted = this._extractMessagePayload(msg);
    if (!extracted) {
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: 'Send or forward text, an image, a PDF/document, or a video to update a customer ad.'
      });
      return;
    }

    await this._syncExpiredCampaigns();
    const campaigns = await this.listCampaigns();
    if (campaigns.length === 0) {
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: '⚠️ No customer campaigns yet! Tap below or type /campaigns to create your first customer campaign.',
        reply_markup: {
          inline_keyboard: [[{ text: '➕ Add First Customer', callback_data: 'nc:0' }]]
        }
      });
      return;
    }

    const activeCampaigns = campaigns.filter((c) => c.status === 'ACTIVE');
    const nonEndedCampaigns = campaigns.filter((c) => c.status !== 'COMPLETED');
    const allChoices = nonEndedCampaigns.length > 0 ? nonEndedCampaigns : campaigns;

    // Determine if user explicitly clicked "Update Ad Message" on a specific customer card
    let targetedCampaignId = null;
    if (pendingAction && pendingAction.kind === 'update_ad' && pendingAction.campaignId) {
      const targetExists = campaigns.find((c) => c.id === pendingAction.campaignId);
      if (targetExists) {
        targetedCampaignId = targetExists.id;
      }
    }

    // Check if this message belongs to a Telegram album (media_group_id)
    if (msg.media_group_id) {
      const existingDraft = await this.db
        .prepare('SELECT * FROM telegram_ad_drafts WHERE media_group_id = ?')
        .get(String(msg.media_group_id));

      if (existingDraft) {
        const draftPayload = JSON.parse(existingDraft.payload_json);
        draftPayload.items = draftPayload.items || [];
        draftPayload.items.push(extracted);
        const newSummary = this._summarizePayload(draftPayload);

        await this.db
          .prepare('UPDATE telegram_ad_drafts SET payload_json = ?, summary = ? WHERE id = ?')
          .run(JSON.stringify(draftPayload), newSummary, existingDraft.id);

        // Only sync to a campaign if this album was already applied (single campaign, targeted update_ad, or user already tapped)
        const syncTargetId = existingDraft.applied_campaign_id || targetedCampaignId || (allChoices.length === 1 && activeCampaigns.length <= 1 ? allChoices[0].id : null);
        if (syncTargetId) {
          await this.saveAdPayloadToCampaign(syncTargetId, draftPayload);
        }
        return; // Avoid spamming multiple replies for one album
      }

      // First item of a new album: wrap as media_group
      const groupPayload = {
        kind: 'media_group',
        items: [extracted]
      };
      await this._processAdUpdateDraft(cfg, chatId, fromId, groupPayload, String(msg.media_group_id), allChoices, targetedCampaignId);
      return;
    }

    // Single message (text, photo, document, video, etc.)
    await this._processAdUpdateDraft(cfg, chatId, fromId, extracted, null, allChoices, targetedCampaignId);
  }

  async _processAdUpdateDraft(cfg, chatId, fromId, payload, mediaGroupId, choices, targetedCampaignId = null) {
    const draftId = 'd' + Date.now().toString(36) + Math.floor(Math.random() * 90 + 10);
    const summary = this._summarizePayload(payload);

    // Clear explicit update_ad pending mode once used
    if (targetedCampaignId) {
      await this._clearPendingAction();
    }

    // Auto-apply ONLY when user explicitly clicked "Update Ad" on a customer card OR there is just 1 choice total
    let autoTarget = null;
    if (targetedCampaignId) {
      autoTarget = choices.find((c) => c.id === targetedCampaignId) || (await this.getCampaignById(targetedCampaignId));
    } else if (choices.length === 1) {
      autoTarget = choices[0];
    }

    await this.db
      .prepare(`
        INSERT INTO telegram_ad_drafts (id, telegram_user_id, media_group_id, payload_json, summary, applied_campaign_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(draftId, fromId, mediaGroupId, JSON.stringify(payload), summary, autoTarget ? autoTarget.id : null, new Date().toISOString());

    // Keep drafts table tidy (delete drafts older than 7 days)
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    await this.db.prepare('DELETE FROM telegram_ad_drafts WHERE created_at < ?').run(weekAgo).catch(() => {});

    if (autoTarget) {
      await this.saveAdPayloadToCampaign(autoTarget.id, payload);
      await this.setActiveCampaign(autoTarget.id);

      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const daysStr = autoTarget.daysOfWeek.map((d) => dayNames[d]).join(', ');
      const otherChoices = choices.filter((c) => c.id !== autoTarget.id).slice(0, 4);

      const keyboard = [
        [
          { text: '👀 Preview Ad', callback_data: `pv:${autoTarget.id}` },
          { text: '🚀 Post Now', callback_data: `post:${autoTarget.id}` }
        ],
        [
          { text: `⚙️ Manage "${autoTarget.businessName}"`, callback_data: `m:${autoTarget.id}` }
        ],
        ...otherChoices.map((c) => ([
          { text: `↪️ Move to: ${c.businessName}`, callback_data: `apply:${draftId}:${c.id}` }
        ]))
      ];

      await this.callTelegram(cfg.bot_token, 'sendMessage', {
        chat_id: chatId,
        text:
          `✅ Ad Saved to "${autoTarget.businessName}"!\n\n` +
          `📦 Content: ${summary}\n` +
          `🗓️ Schedule: ${daysStr} @ ${autoTarget.postTimeEat} EAT\n` +
          `📅 Ends: ${autoTarget.endDate || 'No end date'}\n` +
          `📢 Group: ${autoTarget.targetChat}${autoTarget.topicId ? ` (Topic #${autoTarget.topicId})` : ''}\n\n` +
          `This version will post on schedule and repeat until you update it again.`,
        reply_markup: { inline_keyboard: keyboard }
      });
      return;
    }

    // Multiple customers exist: ALWAYS ask clearly with 1-tap buttons so no client ad is ever overwritten by mistake!
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const keyboard = choices.slice(0, 15).map((c, idx) => {
      const daysStr = c.daysOfWeek.map((d) => dayNames[d]).join('/');
      const stateTag = c.status === 'PAUSED' ? '⏸️ ' : (c.status === 'COMPLETED' ? '🏁 ' : '');
      const label = `${idx + 1}. ${stateTag}${c.businessName} (${daysStr} • ${c.postTimeEat})`;
      return [{ text: label.slice(0, 60), callback_data: `apply:${draftId}:${c.id}` }];
    });
    keyboard.push([{ text: '❌ Cancel (Ignore This Message)', callback_data: `cd:${draftId}` }]);

    await this.callTelegram(cfg.bot_token, 'sendMessage', {
      chat_id: chatId,
      text:
        `📥 Received New Ad!\n${summary}\n\n` +
        `👇 Tap which customer's ad you want to replace:`,
      reply_markup: { inline_keyboard: keyboard }
    });
  }

  async _sendOrEditMessage(botToken, chatId, messageId, text, keyboard = null) {
    const payload = {
      chat_id: chatId,
      text,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {})
    };

    if (messageId) {
      try {
        return await this.callTelegram(botToken, 'editMessageText', {
          message_id: messageId,
          ...payload
        });
      } catch (err) {
        if (err.message && err.message.toLowerCase().includes('message is not modified')) {
          return null;
        }
        // Fallback to sending a fresh message if original cannot be edited
      }
    }

    return await this.callTelegram(botToken, 'sendMessage', payload);
  }

  async _renderCampaignsList(botToken, chatId, messageId = null) {
    await this._syncExpiredCampaigns();
    const campaigns = await this.listCampaigns();
    const eatNow = this.getEatNowParts();

    if (campaigns.length === 0) {
      await this._sendOrEditMessage(
        botToken,
        chatId,
        messageId,
        `📢 Welcome to CLN Telegram Ad Manager!\n\nYou don't have any customer campaigns yet.\nTap below to add your first paid customer directly here!`,
        [[{ text: '➕ Add New Customer', callback_data: 'nc:0' }]]
      );
      return;
    }

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const completedCount = campaigns.filter((c) => c.status === 'COMPLETED').length;

    const lines = campaigns.map((c, idx) => {
      const statusIcon = c.status === 'ACTIVE' ? '🟢' : (c.status === 'PAUSED' ? '⏸️' : '🏁');
      const daysStr = c.daysOfWeek.map((d) => dayNames[d]).join('/');
      return (
        `${idx + 1}. ${statusIcon} ${c.businessName}\n` +
        `   🕒 ${daysStr} @ ${c.postTimeEat} EAT | Ends: ${c.endDate || 'N/A'}\n` +
        `   📦 ${c.adSummary || 'No ad yet'}`
      );
    });

    const keyboard = campaigns.slice(0, 15).map((c, idx) => {
      const statusIcon = c.status === 'ACTIVE' ? '🟢' : (c.status === 'PAUSED' ? '⏸️' : '🏁');
      const label = `⚙️ ${idx + 1}. ${statusIcon} ${c.businessName} (${c.postTimeEat} EAT)`;
      return [{ text: label.slice(0, 60), callback_data: `m:${c.id}` }];
    });

    const bottomRow = [{ text: '➕ Add Customer', callback_data: 'nc:0' }];
    if (completedCount > 0) {
      bottomRow.push({ text: `🧹 Erase Ended (${completedCount})`, callback_data: 'cl:0' });
    }
    keyboard.push(bottomRow);
    keyboard.push([
      { text: '🧠 Daily 5-MCQ Quiz Bot', callback_data: 'qz:card' },
      { text: '🔄 Refresh List', callback_data: 'ls:0' }
    ]);

    await this._sendOrEditMessage(
      botToken,
      chatId,
      messageId,
      `📋 Customer Ad Campaigns (${eatNow.formatted})\n\n${lines.join('\n\n')}\n\n` +
        `👇 Tap any customer below to change their ad, time, end date, days, or erase it.\n` +
        `💡 Or forward an ad here anytime & pick the customer!`,
      keyboard
    );
  }

  async _renderCampaignCard(botToken, chatId, campaignId, messageId = null, notice = '') {
    await this._syncExpiredCampaigns();
    const c = await this.getCampaignById(campaignId);
    if (!c) {
      await this._renderCampaignsList(botToken, chatId, messageId);
      return;
    }

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const daysCompact = c.daysOfWeek.map((d) => dayNames[d]).join('/');
    const statusLabel = c.status === 'ACTIVE' ? '🟢 ACTIVE' : (c.status === 'PAUSED' ? '⏸️ PAUSED' : '🏁 ENDED');
    const topicLabel = c.topicId ? `Topic #${c.topicId}${c.topicName ? ` (${c.topicName})` : ''}` : (c.topicName || 'General Chat');

    const headerNotice = notice ? `${notice}\n\n` : '';
    const text =
      `${headerNotice}` +
      `⚙️ Managing Customer: ${c.businessName}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📌 Status: ${statusLabel}\n` +
      `📢 Target: ${c.targetChat} (${topicLabel})\n` +
      `🕒 Post Time: ${c.postTimeEat} EAT\n` +
      `📆 Repeat Days: ${c.daysOfWeek.map((d) => dayNames[d]).join(', ')}\n` +
      `📅 Active Dates: ${c.startDate || '?'} → ${c.endDate || 'No limit'}\n` +
      `📊 Posts Sent: ${c.postsCount || 0}\n` +
      `📦 Saved Ad: ${c.adSummary || 'None yet'}`;

    const keyboard = [
      [
        { text: '🔄 Update Ad Message', callback_data: `up:${c.id}` },
        { text: '👀 Preview Ad', callback_data: `pv:${c.id}` }
      ],
      [
        { text: `🕒 Time (${c.postTimeEat})`, callback_data: `tm:${c.id}` },
        { text: `📅 End (${c.endDate || 'Set'})`, callback_data: `ed:${c.id}` }
      ],
      [
        { text: `📆 Days (${daysCompact})`.slice(0, 32), callback_data: `dy:${c.id}` },
        { text: '✏️ Rename', callback_data: `rn:${c.id}` }
      ],
      [
        { text: '🚀 Post Now', callback_data: `post:${c.id}` },
        { text: c.status === 'ACTIVE' ? '⏸️ Pause' : '▶️ Resume', callback_data: `tg:${c.id}` }
      ],
      [
        { text: '🗑️ Erase Deal', callback_data: `dl:${c.id}` },
        { text: '⬅️ All Customers', callback_data: 'ls:0' }
      ]
    ];

    await this._sendOrEditMessage(botToken, chatId, messageId, text, keyboard);
  }

  async _renderTimePicker(botToken, chatId, campaignId, messageId) {
    const c = await this.getCampaignById(campaignId);
    if (!c) return this._renderCampaignsList(botToken, chatId, messageId);

    const presets = [
      ['08:00', '10:00', '12:00'],
      ['13:00', '15:00', '17:00'],
      ['19:00', '20:00', '21:00']
    ];
    const fmt = (hhmm) => {
      const h = parseInt(hhmm.slice(0, 2), 10);
      const label12 = h === 12 ? '12PM' : (h > 12 ? `${h - 12}PM` : `${h}AM`);
      const mark = c.postTimeEat === hhmm ? '✅ ' : '';
      return `${mark}${hhmm} (${label12})`;
    };

    const keyboard = presets.map((row) =>
      row.map((t) => ({
        text: fmt(t),
        callback_data: `ts:${c.id}:${t.replace(':', '')}`
      }))
    );
    keyboard.push([{ text: '⌨️ Type Custom Time (e.g. 14:30 or 2:30 PM)', callback_data: `tt:${c.id}` }]);
    keyboard.push([{ text: '⬅️ Back to Customer', callback_data: `m:${c.id}` }]);

    await this._sendOrEditMessage(
      botToken,
      chatId,
      messageId,
      `🕒 Change Posting Time (Ethiopian Time - EAT)\n\nCustomer: ${c.businessName}\nCurrent Time: ${c.postTimeEat} EAT\n\nTap a quick time below or type an exact time:`,
      keyboard
    );
  }

  async _renderEndDatePicker(botToken, chatId, campaignId, messageId) {
    const c = await this.getCampaignById(campaignId);
    if (!c) return this._renderCampaignsList(botToken, chatId, messageId);

    const keyboard = [
      [
        { text: '➕ +7 Days', callback_data: `es:${c.id}:+7` },
        { text: '➕ +14 Days', callback_data: `es:${c.id}:+14` },
        { text: '➕ +30 Days', callback_data: `es:${c.id}:+30` }
      ],
      [
        { text: '📅 Last Day: Today', callback_data: `es:${c.id}:today` },
        { text: '🏁 End Deal Now', callback_data: `es:${c.id}:end` }
      ],
      [{ text: '⌨️ Type Exact Date (e.g. 2027-01-15)', callback_data: `et:${c.id}` }],
      [{ text: '⬅️ Back to Customer', callback_data: `m:${c.id}` }]
    ];

    await this._sendOrEditMessage(
      botToken,
      chatId,
      messageId,
      `📅 Change Ending Day for "${c.businessName}"\n\nStart Date: ${c.startDate || 'N/A'}\nCurrent End Date: ${c.endDate || 'None'}\nStatus: ${c.status}\n\nNote: "+7 / +14 / +30 Days" extends from the current end date (or from today if already ended).`,
      keyboard
    );
  }

  async _renderDaysPicker(botToken, chatId, campaignId, messageId) {
    const c = await this.getCampaignById(campaignId);
    if (!c) return this._renderCampaignsList(botToken, chatId, messageId);

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const has = (d) => c.daysOfWeek.includes(d);
    const btn = (d) => ({
      text: `${has(d) ? '✅' : '⬜'} ${dayNames[d]}`,
      callback_data: `dt:${c.id}:${d}`
    });

    const keyboard = [
      [btn(1), btn(2), btn(3), btn(4)],
      [btn(5), btn(6), btn(0)],
      [
        { text: 'Mon/Wed/Fri', callback_data: `dp:${c.id}:mwf` },
        { text: 'Tue/Thu/Sat', callback_data: `dp:${c.id}:tts` },
        { text: 'Daily', callback_data: `dp:${c.id}:all` }
      ],
      [{ text: '✅ Done / Back to Customer', callback_data: `m:${c.id}` }]
    ];

    await this._sendOrEditMessage(
      botToken,
      chatId,
      messageId,
      `📆 Select Repeat Days for "${c.businessName}"\n\nActive days: ${c.daysOfWeek.map((d) => dayNames[d]).join(', ')}\nTap any day to toggle it ON or OFF:`,
      keyboard
    );
  }

  async _handlePendingTextInput(botToken, chatId, pendingAction, text) {
    const { kind, campaignId } = pendingAction;

    if (kind === 'quiz_set_time') {
      const parsed = this._parseTimeInput(text);
      if (!parsed.ok) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `⚠️ ${parsed.error}\n\nTry again (e.g. 19:00 or 7:30 PM), or send /cancel:`
        });
        return;
      }
      await quizEngine.updateQuizConfig({ postTimeEat: parsed.hhmm });
      await this._clearPendingAction();
      await this._renderDailyQuizCard(botToken, chatId, null, `✅ Daily Quiz time updated to ${parsed.hhmm} EAT!`);
      return;
    }

    if (kind === 'new_client') {
      const name = text.trim();
      if (!name || name.length > 80) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: '⚠️ Please enter a customer name between 1 and 80 characters (or /cancel).'
        });
        return;
      }

      const existing = await this.listCampaigns();
      const templateTarget = existing[0] || {};
      const created = await this.createCampaign({
        businessName: name,
        targetChat: templateTarget.targetChat || 'https://t.me/CLNfreshman444',
        topicId: templateTarget.topicId || null,
        topicName: templateTarget.topicName || '',
        daysOfWeek: [1, 3, 5],
        postTimeEat: '13:00'
      });

      await this._clearPendingAction();
      await this._renderCampaignCard(
        botToken,
        chatId,
        created.id,
        null,
        `✅ Created new customer "${created.businessName}"! Tap "🔄 Update Ad Message" below or adjust their time, days, and end date.`
      );
      return;
    }

    const c = await this.getCampaignById(campaignId);
    if (!c) {
      await this._clearPendingAction();
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: '⚠️ That customer campaign no longer exists. Use /campaigns to see your list.'
      });
      return;
    }

    if (kind === 'set_time') {
      const parsed = this._parseTimeInput(text);
      if (!parsed.ok) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `⚠️ ${parsed.error}\n\nTry again (e.g. 13:00 or 1:30 PM), or send /cancel:`
        });
        return;
      }
      await this.updateCampaign(c.id, { postTimeEat: parsed.hhmm });
      await this._clearPendingAction();
      await this._renderCampaignCard(botToken, chatId, c.id, null, `✅ Posting time updated to ${parsed.hhmm} EAT!`);
      return;
    }

    if (kind === 'set_end_date') {
      const eatNow = this.getEatNowParts();
      const parsed = this._parseEndDateInput(text, eatNow.dateStr);
      if (!parsed.ok) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `⚠️ ${parsed.error}\n\nTry again (e.g. 2027-01-15, Jan 15, or +30), or send /cancel:`
        });
        return;
      }
      await this.updateCampaign(c.id, { endDate: parsed.dateStr });
      await this._clearPendingAction();
      await this._renderCampaignCard(botToken, chatId, c.id, null, `✅ Ending day updated to ${parsed.dateStr}!`);
      return;
    }

    if (kind === 'rename') {
      const newName = text.trim();
      if (!newName || newName.length > 80) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: '⚠️ Please enter a name between 1 and 80 characters (or /cancel).'
        });
        return;
      }
      await this.updateCampaign(c.id, { businessName: newName });
      await this._clearPendingAction();
      await this._renderCampaignCard(botToken, chatId, c.id, null, `✅ Customer renamed to "${newName}"!`);
      return;
    }

    await this._clearPendingAction();
  }

  async _handleCallbackQuery(cfg, query) {
    const botToken = cfg.bot_token;
    const fromId = String(query.from.id);
    const data = query.data || '';
    const msg = query.message;
    const chatId = msg.chat.id;
    const msgId = msg.message_id;

    if (!cfg.owner_telegram_id || fromId !== String(cfg.owner_telegram_id)) {
      await this.callTelegram(botToken, 'answerCallbackQuery', {
        callback_query_id: query.id,
        text: 'Unauthorized',
        show_alert: true
      }).catch(() => {});
      return;
    }

    const parts = data.split(':');
    const action = parts[0];

    const ack = (text = '', alert = false) =>
      this.callTelegram(botToken, 'answerCallbackQuery', {
        callback_query_id: query.id,
        ...(text ? { text } : {}),
        ...(alert ? { show_alert: true } : {})
      }).catch(() => {});

    try {
      // List / All Customers
      if (action === 'ls') {
        await this._clearPendingAction();
        await ack();
        await this._renderCampaignsList(botToken, chatId, msgId);
        return;
      }

      // Open Customer Manage Card
      if (action === 'm') {
        await this._clearPendingAction();
        await ack();
        await this._renderCampaignCard(botToken, chatId, parts[1], msgId);
        return;
      }

      // Update Ad Message prompt for a specific customer
      if (action === 'up') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        await this._setPendingAction({ kind: 'update_ad', campaignId: c.id });
        await ack(`Ready for ${c.businessName} ad!`);
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `🔄 Send Next Ad for "${c.businessName}"\n\nForward or send the new Text, Image, PDF/Document, Video, or Album right now — I will save it directly to "${c.businessName}".\n\n(Send /cancel to go back.)`,
          [[{ text: '❌ Cancel', callback_data: `m:${c.id}` }]]
        );
        return;
      }

      // Preview saved ad privately to the owner
      if (action === 'pv') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        if (!c.adPayload) {
          await ack('No ad content saved for this customer yet!', true);
          return;
        }
        await ack(`Sending preview for ${c.businessName}...`);
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `👀 Private Preview of "${c.businessName}" Ad:`
        });
        await this.sendAdPayload(botToken, chatId, null, c.adPayload);
        return;
      }

      // Time Picker & Presets
      if (action === 'tm') {
        await ack();
        await this._renderTimePicker(botToken, chatId, parts[1], msgId);
        return;
      }

      if (action === 'ts') {
        const [, campaignId, hhmmRaw] = parts;
        const hhmm = `${hhmmRaw.slice(0, 2)}:${hhmmRaw.slice(2, 4)}`;
        await this.updateCampaign(campaignId, { postTimeEat: hhmm });
        await ack(`Time set to ${hhmm} EAT`);
        await this._renderCampaignCard(botToken, chatId, campaignId, msgId, `✅ Posting time set to ${hhmm} EAT!`);
        return;
      }

      if (action === 'tt') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        await this._setPendingAction({ kind: 'set_time', campaignId: c.id });
        await ack();
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `⌨️ Type Posting Time for "${c.businessName}" (Ethiopian Time)\n\nExamples: 13:00, 1:30 PM, 9:00 AM, or 20:00\n(Send /cancel to cancel)`,
          [[{ text: '❌ Cancel', callback_data: `m:${c.id}` }]]
        );
        return;
      }

      // End Date Picker & Presets
      if (action === 'ed') {
        await ack();
        await this._renderEndDatePicker(botToken, chatId, parts[1], msgId);
        return;
      }

      if (action === 'es') {
        const [, campaignId, arg] = parts;
        const c = await this.getCampaignById(campaignId);
        if (!c) throw new Error('Campaign not found');
        const eatNow = this.getEatNowParts();

        let newEndDate;
        let extraNotice;
        if (arg === 'end') {
          newEndDate = this._addDaysToDateStr(eatNow.dateStr, -1);
          await this.updateCampaign(c.id, { endDate: newEndDate, status: 'COMPLETED' });
          extraNotice = `🏁 Marked "${c.businessName}" as Ended (${newEndDate}).`;
        } else if (arg === 'today') {
          newEndDate = eatNow.dateStr;
          await this.updateCampaign(c.id, { endDate: newEndDate, status: 'ACTIVE' });
          extraNotice = `📅 Ending day set to Today (${newEndDate}).`;
        } else {
          const days = parseInt(arg.replace('+', ''), 10);
          const baseDate = c.endDate && c.endDate >= eatNow.dateStr ? c.endDate : eatNow.dateStr;
          newEndDate = this._addDaysToDateStr(baseDate, days);
          await this.updateCampaign(c.id, { endDate: newEndDate });
          extraNotice = `✅ End date extended to ${newEndDate}!`;
        }

        await ack('End date updated!');
        await this._renderCampaignCard(botToken, chatId, c.id, msgId, extraNotice);
        return;
      }

      if (action === 'et') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        await this._setPendingAction({ kind: 'set_end_date', campaignId: c.id });
        await ack();
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `⌨️ Type Ending Day for "${c.businessName}"\n\nExamples: 2027-01-15, Jan 15, or +30 (for 30 days from today)\n(Send /cancel to cancel)`,
          [[{ text: '❌ Cancel', callback_data: `m:${c.id}` }]]
        );
        return;
      }

      // Days Picker & Presets
      if (action === 'dy') {
        await ack();
        await this._renderDaysPicker(botToken, chatId, parts[1], msgId);
        return;
      }

      if (action === 'dt') {
        const [, campaignId, dayStr] = parts;
        const dayNum = parseInt(dayStr, 10);
        const c = await this.getCampaignById(campaignId);
        if (!c) throw new Error('Campaign not found');

        const currentSet = new Set(c.daysOfWeek || []);
        if (currentSet.has(dayNum)) {
          if (currentSet.size <= 1) {
            await ack('At least 1 day must remain selected!', true);
            return;
          }
          currentSet.delete(dayNum);
        } else {
          currentSet.add(dayNum);
        }
        const sorted = Array.from(currentSet).sort((a, b) => ((a === 0 ? 7 : a) - (b === 0 ? 7 : b)));
        await this.updateCampaign(c.id, { daysOfWeek: sorted });
        await ack('Days updated!');
        await this._renderDaysPicker(botToken, chatId, c.id, msgId);
        return;
      }

      if (action === 'dp') {
        const [, campaignId, preset] = parts;
        const map = {
          mwf: [1, 3, 5],
          tts: [2, 4, 6],
          all: [1, 2, 3, 4, 5, 6, 0]
        };
        const newDays = map[preset];
        if (!newDays) throw new Error('Invalid preset');
        await this.updateCampaign(campaignId, { daysOfWeek: newDays });
        await ack('Schedule days updated!');
        await this._renderDaysPicker(botToken, chatId, campaignId, msgId);
        return;
      }

      // Rename Customer
      if (action === 'rn') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        await this._setPendingAction({ kind: 'rename', campaignId: c.id });
        await ack();
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `✏️ Type the new Customer / Business Name for "${c.businessName}"\n\n(Send /cancel to cancel)`,
          [[{ text: '❌ Cancel', callback_data: `m:${c.id}` }]]
        );
        return;
      }

      // Toggle ACTIVE <-> PAUSED (or resume COMPLETED if end date is valid)
      if (action === 'tg') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        const eatNow = this.getEatNowParts();

        if (c.status === 'ACTIVE') {
          await this.updateCampaign(c.id, { status: 'PAUSED' });
          await ack('Campaign paused');
          await this._renderCampaignCard(botToken, chatId, c.id, msgId, `⏸️ "${c.businessName}" is now PAUSED.`);
          return;
        }

        // Resuming from PAUSED or COMPLETED
        if (c.endDate && c.endDate < eatNow.dateStr) {
          const newEnd = this._addDaysToDateStr(eatNow.dateStr, 30);
          await this.updateCampaign(c.id, { status: 'ACTIVE', endDate: newEnd });
          await ack('Resumed & extended +30 days');
          await this._renderCampaignCard(botToken, chatId, c.id, msgId, `▶️ Resumed "${c.businessName}" (End date extended to ${newEnd}).`);
        } else {
          await this.updateCampaign(c.id, { status: 'ACTIVE' });
          await ack('Campaign resumed');
          await this._renderCampaignCard(botToken, chatId, c.id, msgId, `▶️ "${c.businessName}" is now ACTIVE.`);
        }
        return;
      }

      // Confirm Erase Single Customer Deal
      if (action === 'dl') {
        const c = await this.getCampaignById(parts[1]);
        if (!c) throw new Error('Campaign not found');
        await ack();
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `⚠️ Erase Customer Deal?\n\nAre you sure you want to permanently erase "${c.businessName}"?\nThis removes its schedule and saved ad.`,
          [
            [{ text: `🗑️ Yes, Erase "${c.businessName}"`, callback_data: `dc:${c.id}` }],
            [{ text: '↩️ Cancel', callback_data: `m:${c.id}` }]
          ]
        );
        return;
      }

      // Execute Erase Single Customer Deal
      if (action === 'dc') {
        const c = await this.getCampaignById(parts[1]);
        const name = c ? c.businessName : 'Deal';
        if (c) {
          await this.deleteCampaign(c.id);
        }
        await ack(`Erased "${name}"`);
        await this._renderCampaignsList(botToken, chatId, msgId);
        return;
      }

      // Confirm Erase All Ended Deals
      if (action === 'cl') {
        await this._syncExpiredCampaigns();
        const campaigns = await this.listCampaigns();
        const ended = campaigns.filter((c) => c.status === 'COMPLETED');
        if (ended.length === 0) {
          await ack('No ended deals to erase!', true);
          await this._renderCampaignsList(botToken, chatId, msgId);
          return;
        }
        await ack();
        const names = ended.map((c, i) => `${i + 1}. ${c.businessName} (Ended: ${c.endDate || 'N/A'})`).join('\n');
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `🧹 Erase All Ended Ad Deals?\n\n${names}\n\nTap below to permanently remove them:`,
          [
            [{ text: `🗑️ Yes, Erase ${ended.length} Ended Deal(s)`, callback_data: 'cc:0' }],
            [{ text: '↩️ Cancel', callback_data: 'ls:0' }]
          ]
        );
        return;
      }

      // Execute Erase All Ended Deals
      if (action === 'cc') {
        const res = await this.cleanupCompletedCampaigns();
        await ack(`Erased ${res.deletedCount} ended deal(s)!`);
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          res.deletedCount > 0
            ? `🧹 Erased ${res.deletedCount} ended ad deal(s):\n• ${res.deletedNames.join('\n• ')}`
            : '✨ No ended ad deals found.',
          [[{ text: '📋 View Remaining Customers', callback_data: 'ls:0' }]]
        );
        return;
      }

      // Start New Customer from Bot
      if (action === 'nc') {
        await this._setPendingAction({ kind: 'new_client' });
        await ack();
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `➕ Add New Customer\n\nType the Business / Customer Name below (e.g. "Zema Tutor" or "Client 2"):`,
          [[{ text: '❌ Cancel', callback_data: 'ls:0' }]]
        );
        return;
      }

      // Cancel Draft Picker
      if (action === 'cd') {
        const draftId = parts[1];
        if (draftId) {
          await this.db.prepare('DELETE FROM telegram_ad_drafts WHERE id = ?').run(draftId).catch(() => {});
        }
        await ack('Cancelled');
        await this._sendOrEditMessage(botToken, chatId, msgId, '❌ Cancelled — no customer ad was changed.');
        return;
      }

      // Legacy Select
      if (action === 'select') {
        const campaignId = parts[1];
        const campaign = await this.getCampaignById(campaignId);
        if (!campaign) throw new Error('Campaign not found');

        await this.setActiveCampaign(campaignId);
        await ack(`Opening "${campaign.businessName}"`);
        await this._renderCampaignCard(botToken, chatId, campaignId, msgId);
        return;
      }

      // Apply Draft Ad to Chosen Customer
      if (action === 'apply') {
        const [, draftId, campaignId] = parts;
        const draft = await this.db
          .prepare('SELECT * FROM telegram_ad_drafts WHERE id = ?')
          .get(draftId);
        const campaign = await this.getCampaignById(campaignId);

        if (!draft || !campaign) throw new Error('Draft expired or campaign not found. Forward the ad again.');
        const payload = JSON.parse(draft.payload_json);

        await this.db
          .prepare('UPDATE telegram_ad_drafts SET applied_campaign_id = ? WHERE id = ?')
          .run(campaignId, draftId);

        await this.saveAdPayloadToCampaign(campaignId, payload);
        await this.setActiveCampaign(campaignId);

        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const daysStr = campaign.daysOfWeek.map((d) => dayNames[d]).join(', ');

        await ack(`Saved to ${campaign.businessName}!`);
        await this._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `✅ Saved Ad to "${campaign.businessName}"!\n\n` +
            `📦 Content: ${this._summarizePayload(payload)}\n` +
            `🗓️ Schedule: ${daysStr} @ ${campaign.postTimeEat} EAT\n` +
            `📅 Ends: ${campaign.endDate || 'No end date'}\n\n` +
            `It will post automatically on schedule and repeat until you send another update.`,
          [
            [
              { text: '👀 Preview Ad', callback_data: `pv:${campaign.id}` },
              { text: '🚀 Post Now', callback_data: `post:${campaign.id}` }
            ],
            [
              { text: `⚙️ Manage "${campaign.businessName}"`, callback_data: `m:${campaign.id}` },
              { text: '⬅️ All Customers', callback_data: 'ls:0' }
            ]
          ]
        );
        return;
      }

      if (action === 'post') {
        const campaignId = parts[1];
        await ack('Posting ad to group...');
        const res = await this.postCampaignNow(campaignId, { isScheduled: false });
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `🚀 Test Post Sent for "${res.campaignName}"! (Telegram Message ID: ${res.messageId})`
        });
        return;
      }

      if (action === 'bind') {
        const [, campaignId, threadStr] = parts;
        const threadId = Number(threadStr) > 0 ? Number(threadStr) : null;
        const groupTarget = msg.chat.username ? `@${msg.chat.username}` : String(msg.chat.id);
        const campaign = await this.getCampaignById(campaignId);
        if (!campaign) throw new Error('Campaign not found');

        await this.db
          .prepare('UPDATE telegram_ad_campaigns SET target_chat = ?, topic_id = ? WHERE id = ?')
          .run(groupTarget, threadId, campaignId);

        await ack(`Bound ${campaign.businessName} to this topic!`);
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          ...(threadId ? { message_thread_id: threadId } : {}),
          text: `✅ "${campaign.businessName}" will now post automatically into ${groupTarget}${threadId ? ` (Topic #${threadId})` : ''}!`
        });
        return;
      }

      if (action === 'qz') {
        await this._handleQuizCallback(botToken, chatId, msgId, msg, parts, ack);
        return;
      }
    } catch (err) {
      await ack(err.message || 'Error occurred', true);
    }
  }

  async _renderDailyQuizCard(botToken, chatId, messageId = null, notice = '') {
    const qz = await quizEngine.getPublicQuizStatus();
    const statusLabel = qz.status === 'ACTIVE' ? '🟢 ACTIVE' : '⏸️ PAUSED';
    const topicLabel = qz.topicId ? `Topic #${qz.topicId}${qz.topicName ? ` (${qz.topicName})` : ''}` : (qz.topicName || 'General Chat');
    const modeLabel = qz.pollMode === 'TEXT' ? '📝 Text MCQ (Spoiler)' : '📊 Interactive Quiz Poll';
    const remaining = Math.max(0, (qz.bankTotalCount || 0) - (qz.usedQuestionsCount || 0));

    const headerNotice = notice ? `${notice}\n\n` : '';
    const text =
      `${headerNotice}` +
      `🧠 Daily Freshman Quiz Auto-Poster\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📌 Status: ${statusLabel}\n` +
      `📢 Target: ${qz.targetChat} (${topicLabel})\n` +
      `🕒 Daily Time: ${qz.postTimeEat} EAT\n` +
      `🔢 Questions / Day: ${qz.questionsPerDay} MCQs\n` +
      `📚 Course Focus: ${qz.courseName}\n` +
      `📊 Format: ${modeLabel}\n` +
      `📈 Progress: ${qz.totalPosts} days sent • ${qz.usedQuestionsCount}/${qz.bankTotalCount} Qs used (${remaining} fresh left)\n\n` +
      `💡 Runs automatically every day to keep students engaged in your group!`;

    const keyboard = [
      [{ text: `🚀 Post ${qz.questionsPerDay} Questions Now`, callback_data: 'qz:now' }],
      [
        { text: `🕒 Time (${qz.postTimeEat})`, callback_data: 'qz:tm' },
        { text: `🔢 Count (${qz.questionsPerDay}/day)`, callback_data: 'qz:cnt' }
      ],
      [
        { text: `📚 Course (${qz.courseShortName})`, callback_data: 'qz:crs' },
        { text: qz.status === 'ACTIVE' ? '⏸️ Pause Daily Quiz' : '▶️ Resume Daily Quiz', callback_data: 'qz:tg' }
      ],
      [
        { text: qz.pollMode === 'TEXT' ? '📊 Switch to Quiz Polls' : '📝 Switch to Text Mode', callback_data: 'qz:md' },
        { text: '🔁 Reset Asked Qs', callback_data: 'qz:rst' }
      ],
      [{ text: '📢 Back to Client Ads', callback_data: 'ls:0' }]
    ];

    await this._sendOrEditMessage(botToken, chatId, messageId, text, keyboard);
  }

  async _handleQuizCallback(botToken, chatId, msgId, msg, parts, ack) {
    const sub = parts[1];

    if (sub === 'bind') {
      const threadId = Number(parts[2]) > 0 ? Number(parts[2]) : null;
      const groupTarget = msg.chat.username ? `@${msg.chat.username}` : String(msg.chat.id);
      await quizEngine.updateQuizConfig({ targetChat: groupTarget, topicId: threadId });
      await ack('Daily Quiz bound to this topic!');
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        ...(threadId ? { message_thread_id: threadId } : {}),
        text: `🧠 Daily 5-MCQ Freshman Quiz will now auto-post here (${groupTarget}${threadId ? `, Topic #${threadId}` : ''})!`
      });
      return;
    }

    if (sub === 'card') {
      await this._clearPendingAction();
      await ack();
      await this._renderDailyQuizCard(botToken, chatId, msgId);
      return;
    }

    if (sub === 'now') {
      const qz = await quizEngine.getQuizConfig();
      await ack(`Sending ${qz.questionsPerDay} MCQs to ${qz.targetChat}...`);
      const res = await quizEngine.postDailyQuizNow({ isScheduled: false });
      await this._renderDailyQuizCard(
        botToken,
        chatId,
        msgId,
        `🚀 Posted ${res.count} MCQs (${res.focusLabel}) to ${res.targetChat}${res.topicId ? ` Topic #${res.topicId}` : ''}!`
      );
      return;
    }

    if (sub === 'tg') {
      const qz = await quizEngine.getQuizConfig();
      const nextStatus = qz.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
      await quizEngine.updateQuizConfig({ status: nextStatus });
      await ack(nextStatus === 'ACTIVE' ? 'Daily Quiz resumed!' : 'Daily Quiz paused');
      await this._renderDailyQuizCard(
        botToken,
        chatId,
        msgId,
        nextStatus === 'ACTIVE' ? '▶️ Daily Quiz is now ACTIVE!' : '⏸️ Daily Quiz is PAUSED.'
      );
      return;
    }

    if (sub === 'md') {
      const qz = await quizEngine.getQuizConfig();
      const nextMode = qz.pollMode === 'TEXT' ? 'POLL' : 'TEXT';
      await quizEngine.updateQuizConfig({ pollMode: nextMode });
      await ack(`Mode: ${nextMode === 'POLL' ? 'Interactive Polls' : 'Text MCQ'}`);
      await this._renderDailyQuizCard(botToken, chatId, msgId);
      return;
    }

    if (sub === 'rst') {
      const qz = await quizEngine.getQuizConfig();
      const res = await quizEngine.resetQuizHistory(qz.courseId || null);
      await ack(`Reset ${res.cleared} used question records`);
      await this._renderDailyQuizCard(botToken, chatId, msgId, `🔁 Cleared ${res.cleared} asked question record(s) — full question bank is fresh again!`);
      return;
    }

    if (sub === 'tm') {
      const qz = await quizEngine.getQuizConfig();
      await ack();
      const presets = [
        ['08:00', '10:00', '12:00'],
        ['14:00', '16:00', '18:00'],
        ['19:00', '20:00', '21:00']
      ];
      const keyboard = presets.map((row) =>
        row.map((t) => ({
          text: `${qz.postTimeEat === t ? '✅ ' : ''}${t}`,
          callback_data: `qz:ts:${t.replace(':', '')}`
        }))
      );
      keyboard.push([{ text: '⌨️ Type Custom Time (EAT)', callback_data: 'qz:tt' }]);
      keyboard.push([{ text: '⬅️ Back to Daily Quiz', callback_data: 'qz:card' }]);
      await this._sendOrEditMessage(
        botToken,
        chatId,
        msgId,
        `🕒 Select Daily Quiz Time (EAT)\n\nCurrent: ${qz.postTimeEat} EAT`,
        keyboard
      );
      return;
    }

    if (sub === 'ts') {
      const hhmmRaw = parts[2] || '1900';
      const hhmm = `${hhmmRaw.slice(0, 2)}:${hhmmRaw.slice(2, 4)}`;
      await quizEngine.updateQuizConfig({ postTimeEat: hhmm });
      await ack(`Quiz time set to ${hhmm} EAT`);
      await this._renderDailyQuizCard(botToken, chatId, msgId, `✅ Daily Quiz time set to ${hhmm} EAT!`);
      return;
    }

    if (sub === 'tt') {
      await this._setPendingAction({ kind: 'quiz_set_time' });
      await ack();
      await this._sendOrEditMessage(
        botToken,
        chatId,
        msgId,
        `⌨️ Type Daily Quiz Posting Time (Ethiopian Time)\n\nExamples: 19:00, 7:30 PM, or 10:00 AM\n(Send /cancel to cancel)`,
        [[{ text: '❌ Cancel', callback_data: 'qz:card' }]]
      );
      return;
    }

    if (sub === 'cnt') {
      const qz = await quizEngine.getQuizConfig();
      await ack();
      const opts = [1, 3, 5, 8, 10];
      const row = opts.map((n) => ({
        text: `${qz.questionsPerDay === n ? '✅ ' : ''}${n} Qs`,
        callback_data: `qz:sn:${n}`
      }));
      await this._sendOrEditMessage(
        botToken,
        chatId,
        msgId,
        `🔢 How many MCQs should be posted every day?\n\nCurrent: ${qz.questionsPerDay} questions/day`,
        [row, [{ text: '⬅️ Back to Daily Quiz', callback_data: 'qz:card' }]]
      );
      return;
    }

    if (sub === 'sn') {
      const n = parseInt(parts[2], 10) || 5;
      await quizEngine.updateQuizConfig({ questionsPerDay: n });
      await ack(`Set to ${n} questions/day`);
      await this._renderDailyQuizCard(botToken, chatId, msgId, `✅ Daily count set to ${n} MCQs per day!`);
      return;
    }

    if (sub === 'crs') {
      const qz = await quizEngine.getQuizConfig();
      const courses = await quizEngine.listAvailableCourses();
      await ack();
      const keyboard = [
        [{ text: `${!qz.courseId ? '✅ ' : ''}🔀 Mixed (All ${courses.length} Freshman Courses)`, callback_data: 'qz:sc:ALL' }]
      ];
      for (let i = 0; i < courses.length; i += 2) {
        const pair = [courses[i], courses[i + 1]].filter(Boolean).map((c) => ({
          text: `${qz.courseId === c.id ? '✅ ' : ''}${c.shortName} (${c.questionCount})`,
          callback_data: `qz:sc:${c.id}`
        }));
        keyboard.push(pair);
      }
      keyboard.push([{ text: '⬅️ Back to Daily Quiz', callback_data: 'qz:card' }]);
      await this._sendOrEditMessage(
        botToken,
        chatId,
        msgId,
        `📚 Choose Course Focus for Daily MCQs\n\nPick a specific Freshman course or keep "Mixed" to rotate questions across all subjects:`,
        keyboard
      );
      return;
    }

    if (sub === 'sc') {
      const raw = parts[2];
      const courseId = !raw || raw === 'ALL' ? '' : raw;
      const updated = await quizEngine.updateQuizConfig({ courseId });
      await ack(`Course: ${updated.courseShortName}`);
      await this._renderDailyQuizCard(botToken, chatId, msgId, `✅ Course focus set to: ${updated.courseName}`);
      return;
    }
  }
}

module.exports = new TelegramAdsEngine();
