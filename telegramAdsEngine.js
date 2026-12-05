const crypto = require('crypto');

const BOT_API_BASE = 'https://api.telegram.org';

class TelegramAdsEngine {
  constructor() {
    this.db = null;
    this.initialized = false;
    this.initPromise = null;
  }

  init(db) {
    this.db = db;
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
          { command: 'campaigns', description: 'List & switch active ad campaigns' },
          { command: 'here', description: 'Get current Group Chat ID & Topic ID' },
          { command: 'bind', description: 'Bind a campaign to this group topic' },
          { command: 'help', description: 'How to update & automate ads' }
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

    const status = ['ACTIVE', 'PAUSED', 'COMPLETED'].includes(input.status)
      ? input.status
      : existing.status;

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
        input.endDate !== undefined ? input.endDate : existing.endDate,
        adPayloadJson,
        adSummary,
        adUpdatedAt,
        status,
        id
      );

    return await this.getCampaignById(id);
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
          .prepare('UPDATE telegram_ad_config SET owner_telegram_id = ?, updated_at = ? WHERE id = ?')
          .run(fromId, new Date().toISOString(), 'default');

        const campaigns = await this.listCampaigns();
        const activeList = campaigns.filter((c) => c.status === 'ACTIVE');

        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text:
            `✅ Your Telegram account is now paired as CLN Ad Bot Owner!\n\n` +
            `How to update an ad anytime:\n` +
            `Just send or forward ANY message (Text, Image, PDF/Document, Video, or Album) right here to this chat.\n\n` +
            `Active campaigns: ${activeList.length}\n` +
            `Use /campaigns to see or switch your active campaigns.`
        });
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

        const buttons = campaigns.slice(0, 6).map((c) => ([
          {
            text: `📌 Bind "${c.businessName}" here`,
            callback_data: `bind:${c.id}:${threadId || 0}`
          }
        ]));

        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          ...replyThreadProps,
          text:
            `📍 Group Detected!\n` +
            `Chat: ${groupTarget}\n` +
            `Numeric ID: ${chatId}\n` +
            `Topic ID: ${threadId || 'General / Main Chat'}\n\n` +
            (buttons.length > 0 ? 'Tap a campaign below to post into this exact topic:' : 'Create a campaign in the Admin Panel first, then tap Bind.'),
          ...(buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : {})
        });
      }
      return;
    }

    // 4. Private Chat Bot Commands
    if (text.startsWith('/here') || text.startsWith('/bind')) {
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

    if (text.startsWith('/')) {
      if (text.startsWith('/campaigns') || text.startsWith('/start') || text.startsWith('/help')) {
        // Show campaigns menu below
      } else {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: 'Unknown command. Send /campaigns to manage your ads, or send/forward a normal message (Text, Photo, PDF, Video) to update your active ad!'
        });
        return;
      }

      const campaigns = await this.listCampaigns();
      if (campaigns.length === 0) {
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text:
            `📢 Welcome to CLN Telegram Ad Manager!\n\n` +
            `You don't have any campaigns created yet.\n` +
            `1. Open your CLN Admin Panel > "📢 Telegram Ads"\n` +
            `2. Create a campaign for your business client (e.g. Mon/Wed/Fri at 13:00 EAT)\n` +
            `3. Send or forward any ad message (text, image, PDF, video) right here to update it automatically!`
        });
        return;
      }

      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const lines = campaigns.map((c, idx) => {
        const isDefault = cfg.active_campaign_id === c.id ? ' ⭐ [Selected]' : '';
        const daysStr = c.daysOfWeek.map((d) => dayNames[d]).join('/');
        return `${idx + 1}. *${c.businessName}*${isDefault}\n   Status: ${c.status} | ${daysStr} @ ${c.postTimeEat} EAT\n   Ad: ${c.adSummary}`;
      });

      const keyboard = campaigns.slice(0, 8).map((c) => ([
        { text: `⭐ Select: ${c.businessName}`, callback_data: `select:${c.id}` },
        { text: `🚀 Post Now`, callback_data: `post:${c.id}` }
      ]));

      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text:
          `📋 Your Ad Campaigns:\n\n${lines.join('\n\n')}\n\n` +
          `💡 Tip: Forward or send any text, photo, PDF, or video here to automatically update your selected campaign!`,
        reply_markup: { inline_keyboard: keyboard }
      });
      return;
    }

    // 5. Handle Incoming Ad Content (Text, Photo, PDF/Doc, Video, GIF, Audio, Album)
    const extracted = this._extractMessagePayload(msg);
    if (!extracted) {
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: 'Send or forward text, an image, a PDF/document, or a video to update an ad.'
      });
      return;
    }

    const campaigns = await this.listCampaigns();
    const activeCampaigns = campaigns.filter((c) => c.status === 'ACTIVE');
    const allChoices = activeCampaigns.length > 0 ? activeCampaigns : campaigns;

    if (allChoices.length === 0) {
      await this.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: '⚠️ Create a campaign in Admin Panel > "📢 Telegram Ads" first, then forward your ad here!'
      });
      return;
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

        // If auto-applied to a target campaign already, update it too!
        const pinnedId = cfg.active_campaign_id || (allChoices.length === 1 ? allChoices[0].id : null);
        if (pinnedId) {
          await this.saveAdPayloadToCampaign(pinnedId, draftPayload);
        }
        return; // Avoid spamming multiple replies for one album
      }

      // First item of a new album: wrap as media_group
      const groupPayload = {
        kind: 'media_group',
        items: [extracted]
      };
      await this._processAdUpdateDraft(cfg, chatId, fromId, groupPayload, String(msg.media_group_id), allChoices);
      return;
    }

    // Single message (text, photo, document, video, etc.)
    await this._processAdUpdateDraft(cfg, chatId, fromId, extracted, null, allChoices);
  }

  async _processAdUpdateDraft(cfg, chatId, fromId, payload, mediaGroupId, choices) {
    const draftId = 'dr_' + Date.now() + '_' + Math.round(Math.random() * 999);
    const summary = this._summarizePayload(payload);

    await this.db
      .prepare(`
        INSERT INTO telegram_ad_drafts (id, telegram_user_id, media_group_id, payload_json, summary, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(draftId, fromId, mediaGroupId, JSON.stringify(payload), summary, new Date().toISOString());

    // Keep drafts table tidy (delete drafts older than 7 days)
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    await this.db.prepare('DELETE FROM telegram_ad_drafts WHERE created_at < ?').run(weekAgo).catch(() => {});

    // Determine auto-update target: either the selected active_campaign_id or the sole campaign
    let autoTarget = null;
    if (choices.length === 1) {
      autoTarget = choices[0];
    } else if (cfg.active_campaign_id) {
      autoTarget = choices.find((c) => c.id === cfg.active_campaign_id) || null;
    }

    if (autoTarget) {
      await this.saveAdPayloadToCampaign(autoTarget.id, payload);

      const otherChoices = choices.filter((c) => c.id !== autoTarget.id).slice(0, 4);
      const keyboard = [
        [
          { text: `🚀 Test Post "${autoTarget.businessName}" Now`, callback_data: `post:${autoTarget.id}` }
        ],
        ...otherChoices.map((c) => ([
          { text: `↪️ Move to: ${c.businessName}`, callback_data: `apply:${draftId}:${c.id}` }
        ]))
      ];

      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const daysStr = autoTarget.daysOfWeek.map((d) => dayNames[d]).join(', ');

      await this.callTelegram(cfg.bot_token, 'sendMessage', {
        chat_id: chatId,
        text:
          `✅ Ad Automatically Updated!\n\n` +
          `📌 Campaign: ${autoTarget.businessName}\n` +
          `📦 Content: ${summary}\n` +
          `🗓️ Schedule: ${daysStr} @ ${autoTarget.postTimeEat} EAT\n` +
          `📢 Group: ${autoTarget.targetChat}${autoTarget.topicId ? ` (Topic #${autoTarget.topicId})` : ''}\n\n` +
          `This new version will post on the next scheduled day and repeat until you send another update.`,
        reply_markup: { inline_keyboard: keyboard }
      });
      return;
    }

    // Multiple campaigns with none pinned: ask with 1-tap buttons
    const keyboard = choices.slice(0, 8).map((c) => ([
      { text: `📌 Save to: ${c.businessName}`, callback_data: `apply:${draftId}:${c.id}` }
    ]));

    await this.callTelegram(cfg.bot_token, 'sendMessage', {
      chat_id: chatId,
      text: `📥 Received New Ad!\n${summary}\n\nWhich business campaign should this update?`,
      reply_markup: { inline_keyboard: keyboard }
    });
  }

  async _handleCallbackQuery(cfg, query) {
    const botToken = cfg.bot_token;
    const fromId = String(query.from.id);
    const data = query.data || '';
    const msg = query.message;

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

    try {
      if (action === 'select') {
        const campaignId = parts[1];
        const campaign = await this.getCampaignById(campaignId);
        if (!campaign) throw new Error('Campaign not found');

        await this.setActiveCampaign(campaignId);
        await this.callTelegram(botToken, 'answerCallbackQuery', {
          callback_query_id: query.id,
          text: `Selected "${campaign.businessName}"`
        });
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: msg.chat.id,
          text: `⭐ "${campaign.businessName}" is now your active campaign! Any message, photo, PDF, or video you send me next will update it automatically.`
        });
        return;
      }

      if (action === 'apply') {
        const [, draftId, campaignId] = parts;
        const draft = await this.db
          .prepare('SELECT * FROM telegram_ad_drafts WHERE id = ?')
          .get(draftId);
        const campaign = await this.getCampaignById(campaignId);

        if (!draft || !campaign) throw new Error('Draft expired or campaign not found.');
        const payload = JSON.parse(draft.payload_json);

        await this.saveAdPayloadToCampaign(campaignId, payload);
        await this.setActiveCampaign(campaignId);

        await this.callTelegram(botToken, 'answerCallbackQuery', {
          callback_query_id: query.id,
          text: `Updated ${campaign.businessName}!`
        });
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: msg.chat.id,
          text: `✅ Saved to "${campaign.businessName}"! (${this._summarizePayload(payload)})`,
          reply_markup: {
            inline_keyboard: [[{ text: `🚀 Test Post "${campaign.businessName}" Now`, callback_data: `post:${campaign.id}` }]]
          }
        });
        return;
      }

      if (action === 'post') {
        const campaignId = parts[1];
        await this.callTelegram(botToken, 'answerCallbackQuery', {
          callback_query_id: query.id,
          text: 'Posting ad to group...'
        });
        const res = await this.postCampaignNow(campaignId, { isScheduled: false });
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: msg.chat.id,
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

        await this.callTelegram(botToken, 'answerCallbackQuery', {
          callback_query_id: query.id,
          text: `Bound ${campaign.businessName} to this topic!`
        });
        await this.callTelegram(botToken, 'sendMessage', {
          chat_id: msg.chat.id,
          ...(threadId ? { message_thread_id: threadId } : {}),
          text: `✅ "${campaign.businessName}" will now post automatically into ${groupTarget}${threadId ? ` (Topic #${threadId})` : ''}!`
        });
        return;
      }
    } catch (err) {
      await this.callTelegram(botToken, 'answerCallbackQuery', {
        callback_query_id: query.id,
        text: err.message,
        show_alert: true
      }).catch(() => {});
    }
  }
}

module.exports = new TelegramAdsEngine();
