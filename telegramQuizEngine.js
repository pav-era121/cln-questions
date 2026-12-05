const crypto = require('crypto');

class TelegramQuizEngine {
  constructor() {
    this.db = null;
    this.adsEngine = null;
    this.initialized = false;
    this.initPromise = null;
  }

  init(db, adsEngine) {
    this.db = db;
    this.adsEngine = adsEngine;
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
    if (!this.db) throw new Error('Database not initialized in TelegramQuizEngine');

    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_daily_quiz_config (
        id TEXT PRIMARY KEY,
        status TEXT DEFAULT 'ACTIVE',
        target_chat TEXT NOT NULL DEFAULT '@CLNfreshman444',
        topic_id INTEGER,
        topic_name TEXT,
        post_time_eat TEXT NOT NULL DEFAULT '19:00',
        questions_per_day INTEGER NOT NULL DEFAULT 5,
        course_id TEXT,
        difficulty TEXT DEFAULT 'ALL',
        poll_mode TEXT DEFAULT 'POLL',
        include_intro INTEGER DEFAULT 1,
        quiz_bot_token TEXT,
        quiz_bot_username TEXT,
        quiz_webhook_secret TEXT,
        quiz_owner_telegram_id TEXT,
        quiz_pairing_code TEXT,
        quiz_pending_action_json TEXT,
        last_posted_at TEXT,
        last_posted_date_eat TEXT,
        total_posts INTEGER DEFAULT 0,
        total_questions_sent INTEGER DEFAULT 0,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS telegram_daily_quiz_history (
        id TEXT PRIMARY KEY,
        question_id TEXT NOT NULL,
        course_id TEXT,
        course_name TEXT,
        target_chat TEXT,
        topic_id INTEGER,
        post_mode TEXT,
        telegram_message_id TEXT,
        posted_date_eat TEXT,
        posted_at TEXT
      );
    `);

    for (const col of [
      'quiz_bot_token TEXT',
      'quiz_bot_username TEXT',
      'quiz_webhook_secret TEXT',
      'quiz_owner_telegram_id TEXT',
      'quiz_pairing_code TEXT',
      'quiz_pending_action_json TEXT'
    ]) {
      try {
        await this.db.exec(`ALTER TABLE telegram_daily_quiz_config ADD COLUMN ${col};`);
      } catch (e) {
        // Column already exists
      }
    }

    const existing = await this.db
      .prepare('SELECT * FROM telegram_daily_quiz_config WHERE id = ?')
      .get('default');

    if (!existing) {
      const pairingCode = 'qtz_' + crypto.randomBytes(6).toString('hex');
      const webhookSecret = crypto.randomBytes(16).toString('hex');
      await this.db
        .prepare(`
          INSERT INTO telegram_daily_quiz_config
            (id, status, target_chat, topic_id, topic_name, post_time_eat, questions_per_day,
             course_id, difficulty, poll_mode, include_intro, quiz_pairing_code, quiz_webhook_secret,
             total_posts, total_questions_sent, updated_at)
          VALUES ('default', 'ACTIVE', '@CLNfreshman444', NULL, '', '19:00', 5, NULL, 'ALL', 'POLL', 1, ?, ?, 0, 0, ?)
        `)
        .run(pairingCode, webhookSecret, new Date().toISOString());
    } else if (!existing.quiz_pairing_code || !existing.quiz_webhook_secret) {
      await this.db
        .prepare(`
          UPDATE telegram_daily_quiz_config
          SET quiz_pairing_code = COALESCE(quiz_pairing_code, ?),
              quiz_webhook_secret = COALESCE(quiz_webhook_secret, ?)
          WHERE id = 'default'
        `)
        .run('qtz_' + crypto.randomBytes(6).toString('hex'), crypto.randomBytes(16).toString('hex'));
    }
  }

  async getQuizConfig() {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM telegram_daily_quiz_config WHERE id = ?')
      .get('default');
    return this._hydrateConfig(row);
  }

  _hydrateConfig(r) {
    if (!r) return null;
    const token = r.quiz_bot_token || process.env.TELEGRAM_QUIZ_BOT_TOKEN || '';
    return {
      id: r.id,
      status: r.status || 'ACTIVE',
      targetChat: r.target_chat || '@CLNfreshman444',
      topicId: r.topic_id !== null && r.topic_id !== undefined ? Number(r.topic_id) : null,
      topicName: r.topic_name || '',
      postTimeEat: r.post_time_eat || '19:00',
      questionsPerDay: Number(r.questions_per_day || 5),
      courseId: r.course_id || '',
      difficulty: r.difficulty || 'ALL',
      pollMode: r.poll_mode || 'POLL',
      includeIntro: Number(r.include_intro !== undefined ? r.include_intro : 1) === 1,
      quizBotToken: token,
      quizBotConfigured: Boolean(token),
      quizBotUsername: r.quiz_bot_username || process.env.TELEGRAM_QUIZ_BOT_USERNAME || '',
      quizWebhookSecret: r.quiz_webhook_secret || '',
      quizOwnerTelegramId: r.quiz_owner_telegram_id || '',
      quizPairingCode: r.quiz_pairing_code || '',
      quizPendingActionJson: r.quiz_pending_action_json || null,
      lastPostedAt: r.last_posted_at || null,
      lastPostedDateEat: r.last_posted_date_eat || null,
      totalPosts: Number(r.total_posts || 0),
      totalQuestionsSent: Number(r.total_questions_sent || 0),
      updatedAt: r.updated_at || null
    };
  }

  async configureQuizBot(botToken, publicOrigin) {
    await this.ensureReady();
    const cleanToken = (botToken || '').trim();
    if (!cleanToken || !cleanToken.includes(':')) {
      throw new Error('Please paste a valid Telegram Bot Token from @BotFather for CLN Freshman Tutor Bot.');
    }

    const me = await this.adsEngine.callTelegram(cleanToken, 'getMe');
    const cfg = await this.getQuizConfig();
    const adCfg = await this.adsEngine.getConfig().catch(() => null);
    const ownerId = cfg.quizOwnerTelegramId || (adCfg && adCfg.owner_telegram_id) || null;
    const webhookSecret = cfg.quizWebhookSecret || crypto.randomBytes(16).toString('hex');
    const pairingCode = cfg.quizPairingCode || ('qtz_' + crypto.randomBytes(6).toString('hex'));

    await this.db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET quiz_bot_token = ?, quiz_bot_username = ?, quiz_webhook_secret = ?,
            quiz_pairing_code = ?, quiz_owner_telegram_id = ?, updated_at = ?
        WHERE id = 'default'
      `)
      .run(cleanToken, me.username || null, webhookSecret, pairingCode, ownerId, new Date().toISOString());

    let webhookSet = false;
    let preservedWebhook = null;
    let webhookNote = '';
    const origin = (publicOrigin || '').replace(/\/+$/, '');
    const ourWebhookUrl = origin.startsWith('https://') ? `${origin}/api/telegram/quiz-webhook` : '';

    // Inspect existing webhook first so we NEVER clobber another running service on this bot!
    let existingWhUrl = '';
    try {
      const whInfo = await this.adsEngine.callTelegram(cleanToken, 'getWebhookInfo', {});
      existingWhUrl = (whInfo && whInfo.url) || '';
    } catch (e) {
      existingWhUrl = '';
    }

    if (existingWhUrl && existingWhUrl !== ourWebhookUrl) {
      preservedWebhook = existingWhUrl;
      webhookNote = `Preserved existing webhook (${existingWhUrl}); daily MCQs will post automatically via outbound Bot API.`;
    } else if (ourWebhookUrl) {
      await this.adsEngine.callTelegram(cleanToken, 'setWebhook', {
        url: ourWebhookUrl,
        secret_token: webhookSecret,
        allowed_updates: ['message', 'callback_query']
      });
      webhookSet = true;
      webhookNote = `Webhook connected to ${ourWebhookUrl}`;

      try {
        await this.adsEngine.callTelegram(cleanToken, 'setMyCommands', {
          commands: [
            { command: 'quiz', description: 'Daily 5-MCQ group quiz settings & post now' },
            { command: 'here', description: 'Bind Daily Quiz to current Group Topic' },
            { command: 'cancel', description: 'Cancel current prompt' },
            { command: 'help', description: 'How the daily tutor quiz works' }
          ]
        });
      } catch (e) {
        // Non-critical
      }
    }

    return {
      botUsername: me.username,
      botName: me.first_name,
      webhookSet,
      preservedWebhook,
      webhookNote,
      ownerLinked: Boolean(ownerId),
      pairingLink: me.username ? `https://t.me/${me.username}?start=${pairingCode}` : null
    };
  }

  async disconnectQuizBot() {
    await this.ensureReady();
    const cfg = await this.getQuizConfig();
    if (cfg && cfg.quizBotToken) {
      try {
        const whInfo = await this.adsEngine.callTelegram(cfg.quizBotToken, 'getWebhookInfo', {});
        // Only remove webhook if it points to OUR quiz webhook endpoint
        if (whInfo && whInfo.url && whInfo.url.endsWith('/api/telegram/quiz-webhook')) {
          await this.adsEngine.callTelegram(cfg.quizBotToken, 'deleteWebhook', {});
        }
      } catch (e) {
        // Ignore
      }
    }
    await this.db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET quiz_bot_token = NULL, quiz_bot_username = NULL, quiz_pending_action_json = NULL, updated_at = ?
        WHERE id = 'default'
      `)
      .run(new Date().toISOString());
  }

  async listAvailableCourses() {
    await this.ensureReady();
    const rows = await this.db.prepare(`
      SELECT c.id, c.name, COUNT(qu.id) as question_count
      FROM courses c
      JOIN chapters ch ON ch.course_id = c.id AND ch.status = 'ACTIVE' AND ch.id != 'ch_arena'
      JOIN quizzes qz ON qz.chapter_id = ch.id AND qz.status = 'ACTIVE'
      JOIN questions qu ON qu.quiz_id = qz.id
      WHERE c.is_private = 0 AND c.status = 'ACTIVE'
      GROUP BY c.id
      HAVING question_count > 0
      ORDER BY c.name ASC
    `).all();

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      shortName: this.shortCourseName(r.name),
      questionCount: Number(r.question_count || 0)
    }));
  }

  async getPublicQuizStatus() {
    await this.ensureReady();
    const cfg = await this.getQuizConfig();
    const courses = await this.listAvailableCourses();
    const selectedCourse = cfg.courseId
      ? courses.find((c) => c.id === cfg.courseId) || null
      : null;

    const historyRow = await this.db
      .prepare('SELECT COUNT(DISTINCT question_id) as used_count FROM telegram_daily_quiz_history')
      .get();

    const bankTotalRow = await this.db.prepare(`
      SELECT COUNT(qu.id) as total_count
      FROM questions qu
      JOIN quizzes qz ON qu.quiz_id = qz.id AND qz.status = 'ACTIVE'
      JOIN chapters ch ON qz.chapter_id = ch.id AND ch.status = 'ACTIVE' AND ch.id != 'ch_arena'
      JOIN courses c ON ch.course_id = c.id AND c.is_private = 0 AND c.status = 'ACTIVE'
      ${cfg.courseId ? 'WHERE c.id = ?' : ''}
    `).get(...(cfg.courseId ? [cfg.courseId] : []));

    const recentHistory = await this.db
      .prepare(`
        SELECT h.posted_date_eat, h.course_name, h.post_mode, h.posted_at, q.question_text
        FROM telegram_daily_quiz_history h
        LEFT JOIN questions q ON q.id = h.question_id
        ORDER BY h.posted_at DESC
        LIMIT 10
      `)
      .all();

    const { quizBotToken, quizWebhookSecret, quizPendingActionJson, ...safeCfg } = cfg;
    const maskedQuizToken = quizBotToken ? `${quizBotToken.slice(0, 6)}...${quizBotToken.slice(-4)}` : '';
    const quizPairingLink = cfg.quizBotUsername && cfg.quizPairingCode
      ? `https://t.me/${cfg.quizBotUsername}?start=${cfg.quizPairingCode}`
      : null;

    return {
      ...safeCfg,
      maskedQuizToken,
      quizPairingLink,
      quizOwnerLinked: Boolean(cfg.quizOwnerTelegramId),
      courseName: selectedCourse ? selectedCourse.name : 'Mixed (All Freshman Courses)',
      courseShortName: selectedCourse ? selectedCourse.shortName : 'Mixed All Courses',
      courses,
      usedQuestionsCount: Number((historyRow && historyRow.used_count) || 0),
      bankTotalCount: Number((bankTotalRow && bankTotalRow.total_count) || 0),
      recentHistory
    };
  }

  async updateQuizConfig(input = {}) {
    await this.ensureReady();
    const existing = await this.getQuizConfig();

    const parsed = input.targetChat !== undefined
      ? this.adsEngine.parseTargetInput(input.targetChat, input.topicId !== undefined ? input.topicId : existing.topicId)
      : { targetChat: existing.targetChat, topicId: existing.topicId };

    if (!parsed.targetChat) throw new Error('Target Telegram Group cannot be empty.');

    const status = ['ACTIVE', 'PAUSED'].includes(input.status) ? input.status : existing.status;
    const postTimeEat = /^\d{2}:\d{2}$/.test(input.postTimeEat || '') ? input.postTimeEat : existing.postTimeEat;

    let questionsPerDay = existing.questionsPerDay;
    if (input.questionsPerDay !== undefined) {
      const n = parseInt(input.questionsPerDay, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 15) {
        questionsPerDay = n;
      }
    }

    const courseId = input.courseId !== undefined
      ? ((input.courseId || '').trim() || null)
      : (existing.courseId || null);

    // Verify courseId is public if provided
    if (courseId) {
      const courseCheck = await this.db
        .prepare("SELECT id FROM courses WHERE id = ? AND is_private = 0 AND status = 'ACTIVE'")
        .get(courseId);
      if (!courseCheck) throw new Error('Selected course was not found or is private.');
    }

    const difficulty = ['ALL', 'Easy', 'Medium', 'Hard'].includes(input.difficulty)
      ? input.difficulty
      : existing.difficulty;

    const pollMode = ['POLL', 'TEXT'].includes(input.pollMode)
      ? input.pollMode
      : existing.pollMode;

    const includeIntro = input.includeIntro !== undefined
      ? (input.includeIntro ? 1 : 0)
      : (existing.includeIntro ? 1 : 0);

    const topicName = input.topicName !== undefined ? (input.topicName || '').trim() : existing.topicName;

    await this.db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET status = ?, target_chat = ?, topic_id = ?, topic_name = ?,
            post_time_eat = ?, questions_per_day = ?, course_id = ?,
            difficulty = ?, poll_mode = ?, include_intro = ?, updated_at = ?
        WHERE id = 'default'
      `)
      .run(
        status,
        parsed.targetChat,
        parsed.topicId,
        topicName,
        postTimeEat,
        questionsPerDay,
        courseId,
        difficulty,
        pollMode,
        includeIntro,
        new Date().toISOString()
      );

    return await this.getPublicQuizStatus();
  }

  async resetQuizHistory(courseId = null) {
    await this.ensureReady();
    if (courseId) {
      const res = await this.db
        .prepare('DELETE FROM telegram_daily_quiz_history WHERE course_id = ?')
        .run(courseId);
      return { cleared: res.changes || 0 };
    }
    const res = await this.db.prepare('DELETE FROM telegram_daily_quiz_history').run();
    return { cleared: res.changes || 0 };
  }

  shortCourseName(name) {
    const raw = (name || '').trim();
    const map = [
      [/geography/i, 'Geography'],
      [/logic/i, 'Logic'],
      [/communicative english/i, 'English'],
      [/general physics/i, 'Physics'],
      [/general psychology/i, 'Psychology'],
      [/physical fitness/i, 'Fitness'],
      [/anthropology/i, 'Anthropology'],
      [/economics/i, 'Economics'],
      [/entrepreneurship/i, 'Entrepreneurship'],
      [/emerging tech/i, 'Emerging Tech'],
      [/global affairs/i, 'Global Affairs'],
      [/mathematics for natural/i, 'Math (Nat)'],
      [/mathematics for social/i, 'Math (Soc)'],
      [/moral and citizenship/i, 'Moral & Civics']
    ];
    for (const [regex, shortLabel] of map) {
      if (regex.test(raw)) return shortLabel;
    }
    return raw.length > 18 ? raw.slice(0, 16) + '..' : raw;
  }

  cleanText(str) {
    return (str || '').replace(/\s+/g, ' ').trim();
  }

  cleanPollExplanation(raw) {
    let txt = (raw || '').trim();
    if (!txt) return '';
    // Strip detailed wrong-option breakdowns so the key takeaway fits inside Telegram's 200-char explanation popup
    const cutIdx = txt.indexOf('❌ Why others are wrong:');
    if (cutIdx > 0) {
      txt = txt.slice(0, cutIdx).trim();
    }
    txt = txt.replace(/\s+/g, ' ').trim();
    if (txt.length > 198) {
      txt = txt.slice(0, 195).trim() + '...';
    }
    return txt;
  }

  escapeHtml(str) {
    return (str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  isPollCompatible(q, prefixText = '') {
    const qText = `${prefixText}${this.cleanText(q.question_text)}`;
    if (!qText || qText.length > 295) return false;

    const opts = [q.option_a, q.option_b, q.option_c, q.option_d].map((o) => this.cleanText(o));
    return opts.every((o) => o.length >= 1 && o.length <= 100);
  }

  async _queryCandidatePool({ courseId, difficulty, pollOnly, excludeIds = [] }) {
    const clauses = [
      'c.is_private = 0',
      "c.status = 'ACTIVE'",
      "ch.status = 'ACTIVE'",
      "qz.status = 'ACTIVE'",
      "ch.id != 'ch_arena'",
      "qu.question_text IS NOT NULL AND TRIM(qu.question_text) != ''",
      "qu.option_a IS NOT NULL AND TRIM(qu.option_a) != ''",
      "qu.option_b IS NOT NULL AND TRIM(qu.option_b) != ''",
      "qu.option_c IS NOT NULL AND TRIM(qu.option_c) != ''",
      "qu.option_d IS NOT NULL AND TRIM(qu.option_d) != ''",
      'qu.id NOT IN (SELECT question_id FROM telegram_daily_quiz_history)'
    ];
    const params = [];

    if (courseId) {
      clauses.push('c.id = ?');
      params.push(courseId);
    }
    if (difficulty && difficulty !== 'ALL') {
      clauses.push('qu.difficulty = ?');
      params.push(difficulty);
    }
    if (pollOnly) {
      clauses.push('LENGTH(TRIM(qu.question_text)) <= 245');
      clauses.push('LENGTH(TRIM(qu.option_a)) <= 100');
      clauses.push('LENGTH(TRIM(qu.option_b)) <= 100');
      clauses.push('LENGTH(TRIM(qu.option_c)) <= 100');
      clauses.push('LENGTH(TRIM(qu.option_d)) <= 100');
    }
    if (excludeIds.length > 0) {
      clauses.push(`qu.id NOT IN (${excludeIds.map(() => '?').join(',')})`);
      params.push(...excludeIds);
    }

    const sql = `
      SELECT qu.*, qz.title as quiz_title, ch.name as chapter_name, c.id as course_id, c.name as course_name
      FROM questions qu
      JOIN quizzes qz ON qu.quiz_id = qz.id
      JOIN chapters ch ON qz.chapter_id = ch.id
      JOIN courses c ON ch.course_id = c.id
      WHERE ${clauses.join(' AND ')}
      ORDER BY RANDOM()
      LIMIT 120
    `;
    return await this.db.prepare(sql).all(...params);
  }

  _selectDiverseBatch(candidates, count, spreadCourses) {
    if (!candidates || candidates.length === 0) return [];
    if (!spreadCourses) return candidates.slice(0, count);

    const byCourse = new Map();
    for (const q of candidates) {
      if (!byCourse.has(q.course_id)) byCourse.set(q.course_id, []);
      byCourse.get(q.course_id).push(q);
    }

    const picked = [];
    const courseIds = Array.from(byCourse.keys());
    // Shuffle courseIds
    for (let i = courseIds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [courseIds[i], courseIds[j]] = [courseIds[j], courseIds[i]];
    }

    let round = 0;
    while (picked.length < count) {
      let addedInRound = false;
      for (const cid of courseIds) {
        const list = byCourse.get(cid);
        if (list && list[round]) {
          picked.push(list[round]);
          addedInRound = true;
          if (picked.length >= count) break;
        }
      }
      if (!addedInRound) break;
      round++;
    }

    return picked;
  }

  async pickDailyQuestions(cfg) {
    const count = Math.max(1, Math.min(15, Number(cfg.questionsPerDay || 5)));
    const pollFirst = (cfg.pollMode || 'POLL') === 'POLL';
    const spreadCourses = !cfg.courseId;

    let candidates = await this._queryCandidatePool({
      courseId: cfg.courseId || null,
      difficulty: cfg.difficulty || 'ALL',
      pollOnly: pollFirst
    });

    // If poll-sized unposted pool was smaller than requested count, fallback to any unposted or recycle history
    if (candidates.length < count && pollFirst) {
      const nonPoll = await this._queryCandidatePool({
        courseId: cfg.courseId || null,
        difficulty: cfg.difficulty || 'ALL',
        pollOnly: false,
        excludeIds: candidates.map((x) => x.id)
      });
      if (nonPoll.length > 0) {
        candidates = [...candidates, ...nonPoll];
      }
    }

    let picked = this._selectDiverseBatch(candidates, count, spreadCourses);

    // If bank was completely exhausted for this filter, reset history for this scope and pick remaining
    if (picked.length < count) {
      await this.resetQuizHistory(cfg.courseId || null);
      const excludeIds = picked.map((x) => x.id);
      let fresh = await this._queryCandidatePool({
        courseId: cfg.courseId || null,
        difficulty: cfg.difficulty || 'ALL',
        pollOnly: pollFirst,
        excludeIds
      });
      if (fresh.length === 0 && pollFirst) {
        fresh = await this._queryCandidatePool({
          courseId: cfg.courseId || null,
          difficulty: cfg.difficulty || 'ALL',
          pollOnly: false,
          excludeIds
        });
      }
      const extra = this._selectDiverseBatch(fresh, count - picked.length, spreadCourses);
      picked = [...picked, ...extra];
    }

    return picked;
  }

  async sendQuestionToTelegram(botToken, targetChat, topicId, q, index, total, preferredMode = 'POLL') {
    const threadProps = topicId && Number(topicId) > 1 ? { message_thread_id: Number(topicId) } : {};
    const shortCourse = this.shortCourseName(q.course_name);
    const prefix = `[Q${index + 1}/${total} • ${shortCourse}] `;
    const answerLetter = (q.correct_answer || 'A').toUpperCase().trim().slice(0, 1);
    const correctIdx = { A: 0, B: 1, C: 2, D: 3 }[answerLetter];
    const validCorrectIdx = correctIdx !== undefined ? correctIdx : 0;

    if (preferredMode !== 'TEXT' && this.isPollCompatible(q, prefix)) {
      const pollQuestion = `${prefix}${this.cleanText(q.question_text)}`;
      const options = [q.option_a, q.option_b, q.option_c, q.option_d].map((o) => this.cleanText(o));
      const explanation = this.cleanPollExplanation(q.explanation);

      try {
        const res = await this.adsEngine.callTelegram(botToken, 'sendPoll', {
          chat_id: targetChat,
          question: pollQuestion,
          options,
          type: 'quiz',
          correct_option_id: validCorrectIdx,
          is_anonymous: true,
          ...(explanation ? { explanation } : {}),
          ...threadProps
        });
        return { messageId: String(res.message_id), mode: 'POLL' };
      } catch (pollErr) {
        // If chat disallows polls or edge-case Unicode length exceeds limit, fall back cleanly to Spoiler Text MCQ
        console.warn('sendPoll fallback to spoiler text:', pollErr.message);
      }
    }

    // Fallback or Text Mode: Formatted HTML MCQ with hidden <tg-spoiler> Answer
    const expl = this.cleanPollExplanation(q.explanation);
    const bodyHtml =
      `<b>Q${index + 1}/${total} &bull; ${this.escapeHtml(q.course_name)}</b>` +
      (q.chapter_name ? ` <i>(${this.escapeHtml(q.chapter_name)})</i>` : '') +
      `\n\n${this.escapeHtml(this.cleanText(q.question_text))}\n\n` +
      `<b>A.</b> ${this.escapeHtml(this.cleanText(q.option_a))}\n` +
      `<b>B.</b> ${this.escapeHtml(this.cleanText(q.option_b))}\n` +
      `<b>C.</b> ${this.escapeHtml(this.cleanText(q.option_c))}\n` +
      `<b>D.</b> ${this.escapeHtml(this.cleanText(q.option_d))}\n\n` +
      `Tap to reveal answer: <tg-spoiler>✅ Correct: ${answerLetter}${expl ? ' — ' + this.escapeHtml(expl) : ''}</tg-spoiler>`;

    const res = await this.adsEngine.callTelegram(botToken, 'sendMessage', {
      chat_id: targetChat,
      text: bodyHtml,
      parse_mode: 'HTML',
      ...threadProps
    });
    return { messageId: String(res.message_id), mode: 'TEXT' };
  }

  async postDailyQuizNow(options = { isScheduled: false }) {
    await this.ensureReady();
    const quizCfg = await this.getQuizConfig();
    if (!quizCfg || !quizCfg.quizBotToken) {
      throw new Error('Connect your CLN Freshman Tutor Bot token first (in Admin Panel > Telegram Ad & Quiz Manager).');
    }

    const botToken = quizCfg.quizBotToken;
    const targetChat = options.targetChatOverride || quizCfg.targetChat;
    const topicId = options.topicIdOverride !== undefined ? options.topicIdOverride : quizCfg.topicId;
    const picked = await this.pickDailyQuestions(quizCfg);

    if (picked.length === 0) {
      throw new Error('No eligible public Freshman questions found in the database.');
    }

    const threadProps = topicId && Number(topicId) > 1 ? { message_thread_id: Number(topicId) } : {};
    const courses = await this.listAvailableCourses();
    const selectedCourse = quizCfg.courseId ? courses.find((c) => c.id === quizCfg.courseId) : null;
    const focusLabel = selectedCourse ? selectedCourse.name : 'Mixed All Freshman Courses';
    const eatNow = this.adsEngine.getEatNowParts();

    if (quizCfg.includeIntro) {
      const introText =
        `🧠 Daily CLN Freshman Challenge — ${picked.length} Practice Question${picked.length > 1 ? 's' : ''}!\n\n` +
        `📚 Focus: ${focusLabel}\n` +
        `🗓️ Date: ${eatNow.dateStr}\n\n` +
        `👇 Tap your answers below to see instant scores & explanations!`;

      await this.adsEngine.callTelegram(botToken, 'sendMessage', {
        chat_id: targetChat,
        text: introText,
        reply_markup: {
          inline_keyboard: [[{ text: '🌐 Practice 5,000+ Questions on CLN', url: 'https://cln-questions.vercel.app' }]]
        },
        ...threadProps
      });
    }

    const sentResults = [];
    for (let i = 0; i < picked.length; i++) {
      const q = picked[i];
      const res = await this.sendQuestionToTelegram(
        botToken,
        targetChat,
        topicId,
        q,
        i,
        picked.length,
        quizCfg.pollMode
      );

      const histId = 'qh_' + Date.now() + '_' + i + '_' + crypto.randomBytes(2).toString('hex');
      await this.db
        .prepare(`
          INSERT INTO telegram_daily_quiz_history
            (id, question_id, course_id, course_name, target_chat, topic_id, post_mode, telegram_message_id, posted_date_eat, posted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          histId,
          q.id,
          q.course_id,
          q.course_name,
          targetChat,
          topicId,
          res.mode,
          res.messageId,
          eatNow.dateStr,
          new Date().toISOString()
        );

      sentResults.push({
        questionId: q.id,
        courseName: q.course_name,
        mode: res.mode,
        messageId: res.messageId
      });

      if (i < picked.length - 1) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    const nowIso = new Date().toISOString();
    if (options && options.isScheduled) {
      await this.db
        .prepare(`
          UPDATE telegram_daily_quiz_config
          SET last_posted_at = ?,
              last_posted_date_eat = ?,
              total_posts = COALESCE(total_posts, 0) + 1,
              total_questions_sent = COALESCE(total_questions_sent, 0) + ?
          WHERE id = 'default'
        `)
        .run(nowIso, eatNow.dateStr, sentResults.length);
    } else {
      await this.db
        .prepare(`
          UPDATE telegram_daily_quiz_config
          SET last_posted_at = ?,
              total_posts = COALESCE(total_posts, 0) + 1,
              total_questions_sent = COALESCE(total_questions_sent, 0) + ?
          WHERE id = 'default'
        `)
        .run(nowIso, sentResults.length);
    }

    return {
      success: true,
      count: sentResults.length,
      targetChat,
      topicId,
      focusLabel,
      sentResults
    };
  }

  async runScheduledCheck() {
    await this.ensureReady();
    const quizCfg = await this.getQuizConfig();
    const eatNow = this.adsEngine.getEatNowParts();

    if (!quizCfg || !quizCfg.quizBotToken) {
      return { skipped: true, reason: 'Tutor Bot token not connected yet', eatNow };
    }

    if (quizCfg.status !== 'ACTIVE') {
      return { skipped: true, reason: 'Daily Quiz is paused', eatNow };
    }

    if (quizCfg.lastPostedDateEat === eatNow.dateStr) {
      return { skipped: true, reason: 'Already posted today', eatNow };
    }

    if (eatNow.hhmm < (quizCfg.postTimeEat || '19:00')) {
      return { skipped: true, reason: `Waiting until ${quizCfg.postTimeEat} EAT`, eatNow };
    }

    const claim = await this.db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET last_posted_date_eat = ?
        WHERE id = 'default' AND (last_posted_date_eat IS NULL OR last_posted_date_eat != ?)
      `)
      .run(eatNow.dateStr, eatNow.dateStr);

    if (!claim || claim.changes === 0) {
      return { skipped: true, reason: 'Locked by concurrent run', eatNow };
    }

    const notifyOwnerId = quizCfg.quizOwnerTelegramId || ((await this.adsEngine.getConfig().catch(() => null)) || {}).owner_telegram_id;

    try {
      const res = await this.postDailyQuizNow({ isScheduled: true });

      if (notifyOwnerId) {
        const topicLabel = quizCfg.topicName ? ` (${quizCfg.topicName})` : (quizCfg.topicId ? ` (Topic #${quizCfg.topicId})` : '');
        await this.adsEngine.callTelegram(quizCfg.quizBotToken, 'sendMessage', {
          chat_id: notifyOwnerId,
          text:
            `🧠 Daily Quiz Auto-Posted!\n\n` +
            `✅ Sent ${res.count} MCQs to ${res.targetChat}${topicLabel}\n` +
            `📚 Focus: ${res.focusLabel}\n` +
            `🕒 Time: ${eatNow.formatted}`
        }).catch(() => {});
      }

      return { posted: true, count: res.count, focusLabel: res.focusLabel, eatNow };
    } catch (err) {
      await this.db
        .prepare("UPDATE telegram_daily_quiz_config SET last_posted_date_eat = NULL WHERE id = 'default'")
        .run()
        .catch(() => {});

      if (notifyOwnerId) {
        await this.adsEngine.callTelegram(quizCfg.quizBotToken, 'sendMessage', {
          chat_id: notifyOwnerId,
          text: `⚠️ Failed to auto-post Daily Quiz to ${quizCfg.targetChat}:\n${err.message}\n\nMake sure your CLN Freshman Tutor bot is an Admin in that group with Post Messages permission.`
        }).catch(() => {});
      }

      return { error: err.message, eatNow };
    }
  }

  // ==========================================
  // TUTOR BOT WEBHOOK & INTERACTIVE CONTROLS
  // ==========================================
  async _setPendingAction(actionObj) {
    const raw = actionObj ? JSON.stringify(actionObj) : null;
    await this.db
      .prepare('UPDATE telegram_daily_quiz_config SET quiz_pending_action_json = ?, updated_at = ? WHERE id = ?')
      .run(raw, new Date().toISOString(), 'default');
  }

  async _clearPendingAction() {
    await this._setPendingAction(null);
  }

  _getPendingAction(quizCfg) {
    if (!quizCfg || !quizCfg.quizPendingActionJson) return null;
    try {
      return JSON.parse(quizCfg.quizPendingActionJson);
    } catch (e) {
      return null;
    }
  }

  async _isAuthorizedOwner(quizCfg, fromId) {
    if (!fromId) return false;
    if (quizCfg.quizOwnerTelegramId && String(quizCfg.quizOwnerTelegramId) === String(fromId)) {
      return true;
    }
    const adCfg = await this.adsEngine.getConfig().catch(() => null);
    if (adCfg && adCfg.owner_telegram_id && String(adCfg.owner_telegram_id) === String(fromId)) {
      await this.db
        .prepare('UPDATE telegram_daily_quiz_config SET quiz_owner_telegram_id = ? WHERE id = ?')
        .run(String(fromId), 'default')
        .catch(() => {});
      return true;
    }
    return false;
  }

  async handleQuizWebhookUpdate(update, secretHeader) {
    await this.ensureReady();
    const quizCfg = await this.getQuizConfig();
    if (!quizCfg || !quizCfg.quizBotToken) return;

    if (quizCfg.quizWebhookSecret && secretHeader !== quizCfg.quizWebhookSecret) {
      const err = new Error('Invalid Telegram quiz webhook secret');
      err.status = 403;
      throw err;
    }

    if (update.callback_query) {
      await this._handleQuizCallbackQuery(quizCfg, update.callback_query);
      return;
    }

    if (update.message) {
      await this._handleQuizIncomingMessage(quizCfg, update.message);
    }
  }

  async _handleQuizIncomingMessage(quizCfg, msg) {
    const botToken = quizCfg.quizBotToken;
    const fromId = msg.from ? String(msg.from.id) : null;
    const chatId = String(msg.chat.id);
    const isPrivate = msg.chat.type === 'private';
    const text = (msg.text || '').trim();

    if (isPrivate && text.startsWith('/start')) {
      const code = text.split(/\s+/)[1] || '';
      if (code && quizCfg.quizPairingCode && code === quizCfg.quizPairingCode) {
        await this.db
          .prepare('UPDATE telegram_daily_quiz_config SET quiz_owner_telegram_id = ?, quiz_pending_action_json = NULL, updated_at = ? WHERE id = ?')
          .run(fromId, new Date().toISOString(), 'default');
        await this._renderDailyQuizCard(botToken, chatId, null, '✅ Paired! You can now control the Daily 5-MCQ Quiz right here.');
        return;
      }
    }

    const isOwner = await this._isAuthorizedOwner(quizCfg, fromId);
    const isAnonymousGroupAdmin = !isPrivate && msg.sender_chat && String(msg.sender_chat.id) === chatId;

    if (!isOwner && !isAnonymousGroupAdmin) {
      if (isPrivate) {
        await this.adsEngine.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text:
            `👋 Welcome to CLN Freshman Tutor Bot!\n\n` +
            `Every day I post 5 practice MCQs into @CLNfreshman444 to help Ethiopian University Freshmen prepare for exams.\n\n` +
            `🌐 Practice 5,000+ MCQs online anytime:`,
          reply_markup: {
            inline_keyboard: [[{ text: '🚀 Open CLN Questions Platform', url: 'https://cln-questions.vercel.app' }]]
          }
        });
      }
      return;
    }

    // Group Topic Binding (`/here` or `/bind`)
    if (!isPrivate) {
      if (text.startsWith('/here') || text.startsWith('/bind')) {
        const rawThreadId = msg.message_thread_id ? Number(msg.message_thread_id) : null;
        const threadId = rawThreadId && rawThreadId > 1 ? rawThreadId : null;
        const replyThreadProps = threadId ? { message_thread_id: threadId } : {};
        const groupTarget = msg.chat.username ? `@${msg.chat.username}` : chatId;

        await this.adsEngine.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          ...replyThreadProps,
          text:
            `📍 Tutor Quiz Group Detected!\n` +
            `Group: ${groupTarget}\n` +
            `Topic ID: ${threadId || 'General / Main Chat'}\n\n` +
            `Tap below to post the daily 5 Freshman MCQs into this exact topic:`,
          reply_markup: {
            inline_keyboard: [[{ text: '🧠 Bind Daily 5-MCQ Quiz Here', callback_data: `qz:bind:${threadId || 0}` }]]
          }
        });
      }
      return;
    }

    // Private Chat Owner Commands
    if (text.startsWith('/')) {
      const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();

      if (cmd === '/cancel') {
        await this._clearPendingAction();
        await this.adsEngine.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: '❌ Cancelled. Send /quiz anytime to manage the Daily 5-MCQ Quiz.'
        });
        return;
      }

      if (cmd === '/here' || cmd === '/bind') {
        await this._clearPendingAction();
        await this.adsEngine.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text:
            `📍 Send /here inside your Telegram Group (@CLNfreshman444) under the exact Topic where you want the daily 5 MCQs posted, then tap Bind!`
        });
        return;
      }

      if (cmd === '/quiz' || cmd === '/start' || cmd === '/help') {
        await this._clearPendingAction();
        await this._renderDailyQuizCard(botToken, chatId);
        return;
      }

      await this.adsEngine.callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: 'Send /quiz to open the Daily 5-MCQ control panel, or /cancel.'
      });
      return;
    }

    // Check pending time input
    const pending = this._getPendingAction(quizCfg);
    if (pending && pending.kind === 'quiz_set_time') {
      const parsed = this.adsEngine._parseTimeInput(text);
      if (!parsed.ok) {
        await this.adsEngine.callTelegram(botToken, 'sendMessage', {
          chat_id: chatId,
          text: `⚠️ ${parsed.error}\n\nTry again (e.g. 19:00 or 7:30 PM), or send /cancel:`
        });
        return;
      }
      await this.updateQuizConfig({ postTimeEat: parsed.hhmm });
      await this._clearPendingAction();
      await this._renderDailyQuizCard(botToken, chatId, null, `✅ Daily Quiz time updated to ${parsed.hhmm} EAT!`);
      return;
    }

    await this._renderDailyQuizCard(botToken, chatId);
  }

  async _renderDailyQuizCard(botToken, chatId, messageId = null, notice = '') {
    const qz = await this.getPublicQuizStatus();
    const statusLabel = qz.status === 'ACTIVE' ? '🟢 ACTIVE' : '⏸️ PAUSED';
    const topicLabel = qz.topicId ? `Topic #${qz.topicId}${qz.topicName ? ` (${qz.topicName})` : ''}` : (qz.topicName || 'General Chat');
    const modeLabel = qz.pollMode === 'TEXT' ? '📝 Text MCQ (Spoiler)' : '📊 Interactive Quiz Poll';
    const remaining = Math.max(0, (qz.bankTotalCount || 0) - (qz.usedQuestionsCount || 0));

    const headerNotice = notice ? `${notice}\n\n` : '';
    const text =
      `${headerNotice}` +
      `🧠 CLN Freshman Tutor — Daily MCQ Poster\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📌 Status: ${statusLabel}\n` +
      `📢 Target: ${qz.targetChat} (${topicLabel})\n` +
      `🕒 Daily Time: ${qz.postTimeEat} EAT\n` +
      `🔢 Questions / Day: ${qz.questionsPerDay} MCQs\n` +
      `📚 Course Focus: ${qz.courseName}\n` +
      `📊 Format: ${modeLabel}\n` +
      `📈 Progress: ${qz.totalPosts} days sent • ${qz.usedQuestionsCount}/${qz.bankTotalCount} Qs used (${remaining} fresh left)`;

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
      ]
    ];

    await this.adsEngine._sendOrEditMessage(botToken, chatId, messageId, text, keyboard);
  }

  async _handleQuizCallbackQuery(quizCfg, query) {
    const botToken = quizCfg.quizBotToken;
    const fromId = String(query.from.id);
    const data = query.data || '';
    const msg = query.message;
    const chatId = msg.chat.id;
    const msgId = msg.message_id;

    const ack = (text = '', alert = false) =>
      this.adsEngine.callTelegram(botToken, 'answerCallbackQuery', {
        callback_query_id: query.id,
        ...(text ? { text } : {}),
        ...(alert ? { show_alert: true } : {})
      }).catch(() => {});

    const isOwner = await this._isAuthorizedOwner(quizCfg, fromId);
    if (!isOwner) {
      await ack('Only the channel owner can change quiz settings.', true);
      return;
    }

    const parts = data.split(':');
    const sub = parts[1];

    try {
      if (sub === 'bind') {
        const threadId = Number(parts[2]) > 0 ? Number(parts[2]) : null;
        const groupTarget = msg.chat.username ? `@${msg.chat.username}` : String(msg.chat.id);
        await this.updateQuizConfig({ targetChat: groupTarget, topicId: threadId });
        await ack('Daily Quiz bound to this topic!');
        await this.adsEngine.callTelegram(botToken, 'sendMessage', {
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
        await ack(`Sending ${quizCfg.questionsPerDay} MCQs to ${quizCfg.targetChat}...`);
        const res = await this.postDailyQuizNow({ isScheduled: false });
        await this._renderDailyQuizCard(
          botToken,
          chatId,
          msgId,
          `🚀 Posted ${res.count} MCQs (${res.focusLabel}) to ${res.targetChat}${res.topicId ? ` Topic #${res.topicId}` : ''}!`
        );
        return;
      }

      if (sub === 'tg') {
        const nextStatus = quizCfg.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
        await this.updateQuizConfig({ status: nextStatus });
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
        const nextMode = quizCfg.pollMode === 'TEXT' ? 'POLL' : 'TEXT';
        await this.updateQuizConfig({ pollMode: nextMode });
        await ack(`Mode: ${nextMode === 'POLL' ? 'Interactive Polls' : 'Text MCQ'}`);
        await this._renderDailyQuizCard(botToken, chatId, msgId);
        return;
      }

      if (sub === 'rst') {
        const res = await this.resetQuizHistory(quizCfg.courseId || null);
        await ack(`Reset ${res.cleared} used question records`);
        await this._renderDailyQuizCard(botToken, chatId, msgId, `🔁 Cleared ${res.cleared} asked question record(s) — full question bank is fresh again!`);
        return;
      }

      if (sub === 'tm') {
        await ack();
        const presets = [
          ['08:00', '10:00', '12:00'],
          ['14:00', '16:00', '18:00'],
          ['19:00', '20:00', '21:00']
        ];
        const keyboard = presets.map((row) =>
          row.map((t) => ({
            text: `${quizCfg.postTimeEat === t ? '✅ ' : ''}${t}`,
            callback_data: `qz:ts:${t.replace(':', '')}`
          }))
        );
        keyboard.push([{ text: '⌨️ Type Custom Time (EAT)', callback_data: 'qz:tt' }]);
        keyboard.push([{ text: '⬅️ Back to Daily Quiz', callback_data: 'qz:card' }]);
        await this.adsEngine._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `🕒 Select Daily Quiz Time (EAT)\n\nCurrent: ${quizCfg.postTimeEat} EAT`,
          keyboard
        );
        return;
      }

      if (sub === 'ts') {
        const hhmmRaw = parts[2] || '1900';
        const hhmm = `${hhmmRaw.slice(0, 2)}:${hhmmRaw.slice(2, 4)}`;
        await this.updateQuizConfig({ postTimeEat: hhmm });
        await ack(`Quiz time set to ${hhmm} EAT`);
        await this._renderDailyQuizCard(botToken, chatId, msgId, `✅ Daily Quiz time set to ${hhmm} EAT!`);
        return;
      }

      if (sub === 'tt') {
        await this._setPendingAction({ kind: 'quiz_set_time' });
        await ack();
        await this.adsEngine._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `⌨️ Type Daily Quiz Posting Time (Ethiopian Time)\n\nExamples: 19:00, 7:30 PM, or 10:00 AM\n(Send /cancel to cancel)`,
          [[{ text: '❌ Cancel', callback_data: 'qz:card' }]]
        );
        return;
      }

      if (sub === 'cnt') {
        await ack();
        const opts = [1, 3, 5, 8, 10];
        const row = opts.map((n) => ({
          text: `${quizCfg.questionsPerDay === n ? '✅ ' : ''}${n} Qs`,
          callback_data: `qz:sn:${n}`
        }));
        await this.adsEngine._sendOrEditMessage(
          botToken,
          chatId,
          msgId,
          `🔢 How many MCQs should be posted every day?\n\nCurrent: ${quizCfg.questionsPerDay} questions/day`,
          [row, [{ text: '⬅️ Back to Daily Quiz', callback_data: 'qz:card' }]]
        );
        return;
      }

      if (sub === 'sn') {
        const n = parseInt(parts[2], 10) || 5;
        await this.updateQuizConfig({ questionsPerDay: n });
        await ack(`Set to ${n} questions/day`);
        await this._renderDailyQuizCard(botToken, chatId, msgId, `✅ Daily count set to ${n} MCQs per day!`);
        return;
      }

      if (sub === 'crs') {
        const courses = await this.listAvailableCourses();
        await ack();
        const keyboard = [
          [{ text: `${!quizCfg.courseId ? '✅ ' : ''}🔀 Mixed (All ${courses.length} Freshman Courses)`, callback_data: 'qz:sc:ALL' }]
        ];
        for (let i = 0; i < courses.length; i += 2) {
          const pair = [courses[i], courses[i + 1]].filter(Boolean).map((c) => ({
            text: `${quizCfg.courseId === c.id ? '✅ ' : ''}${c.shortName} (${c.questionCount})`,
            callback_data: `qz:sc:${c.id}`
          }));
          keyboard.push(pair);
        }
        keyboard.push([{ text: '⬅️ Back to Daily Quiz', callback_data: 'qz:card' }]);
        await this.adsEngine._sendOrEditMessage(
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
        const updated = await this.updateQuizConfig({ courseId });
        await ack(`Course: ${updated.courseShortName}`);
        await this._renderDailyQuizCard(botToken, chatId, msgId, `✅ Course focus set to: ${updated.courseName}`);
        return;
      }
    } catch (err) {
      await ack(err.message || 'Error occurred', true);
    }
  }
}

module.exports = new TelegramQuizEngine();
