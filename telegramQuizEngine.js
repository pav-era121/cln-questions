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

    const existing = await this.db
      .prepare('SELECT * FROM telegram_daily_quiz_config WHERE id = ?')
      .get('default');

    if (!existing) {
      await this.db
        .prepare(`
          INSERT INTO telegram_daily_quiz_config
            (id, status, target_chat, topic_id, topic_name, post_time_eat, questions_per_day,
             course_id, difficulty, poll_mode, include_intro, total_posts, total_questions_sent, updated_at)
          VALUES ('default', 'ACTIVE', '@CLNfreshman444', NULL, '', '19:00', 5, NULL, 'ALL', 'POLL', 1, 0, 0, ?)
        `)
        .run(new Date().toISOString());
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
      lastPostedAt: r.last_posted_at || null,
      lastPostedDateEat: r.last_posted_date_eat || null,
      totalPosts: Number(r.total_posts || 0),
      totalQuestionsSent: Number(r.total_questions_sent || 0),
      updatedAt: r.updated_at || null
    };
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

    return {
      ...cfg,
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
    const botCfg = await this.adsEngine.getConfig();
    if (!botCfg || !botCfg.bot_token) {
      throw new Error('Connect your Telegram Bot first.');
    }

    const quizCfg = await this.getQuizConfig();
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

      await this.adsEngine.callTelegram(botCfg.bot_token, 'sendMessage', {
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
        botCfg.bot_token,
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
    const botCfg = await this.adsEngine.getConfig();
    const eatNow = this.adsEngine.getEatNowParts();

    if (!botCfg || !botCfg.bot_token) {
      return { skipped: true, reason: 'Bot not configured', eatNow };
    }

    const quizCfg = await this.getQuizConfig();
    if (!quizCfg || quizCfg.status !== 'ACTIVE') {
      return { skipped: true, reason: 'Daily Quiz is paused', eatNow };
    }

    if (quizCfg.lastPostedDateEat === eatNow.dateStr) {
      return { skipped: true, reason: 'Already posted today', eatNow };
    }

    if (eatNow.hhmm < (quizCfg.postTimeEat || '19:00')) {
      return { skipped: true, reason: `Waiting until ${quizCfg.postTimeEat} EAT`, eatNow };
    }

    // Atomic daily lock before calling Telegram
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

    try {
      const res = await this.postDailyQuizNow({ isScheduled: true });

      if (botCfg.owner_telegram_id) {
        const topicLabel = quizCfg.topicName ? ` (${quizCfg.topicName})` : (quizCfg.topicId ? ` (Topic #${quizCfg.topicId})` : '');
        await this.adsEngine.callTelegram(botCfg.bot_token, 'sendMessage', {
          chat_id: botCfg.owner_telegram_id,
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

      if (botCfg.owner_telegram_id) {
        await this.adsEngine.callTelegram(botCfg.bot_token, 'sendMessage', {
          chat_id: botCfg.owner_telegram_id,
          text: `⚠️ Failed to auto-post Daily Quiz to ${quizCfg.targetChat}:\n${err.message}`
        }).catch(() => {});
      }

      return { error: err.message, eatNow };
    }
  }
}

module.exports = new TelegramQuizEngine();
