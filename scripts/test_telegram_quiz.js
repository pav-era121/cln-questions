const db = require('../db/client');
const adsEngine = require('../telegramAdsEngine');
const quizEngine = require('../telegramQuizEngine');
const assert = require('assert');

async function main() {
  console.log('🧪 Running Daily 5-MCQ Quiz Engine End-to-End Test...');
  adsEngine.init(db);
  quizEngine.init(db, adsEngine);
  await adsEngine.ensureReady();
  await quizEngine.ensureReady();

  const origGetConfig = adsEngine.getConfig.bind(adsEngine);
  const origCallTg = adsEngine.callTelegram.bind(adsEngine);
  const origEatParts = adsEngine.getEatNowParts.bind(adsEngine);
  const origQuizCfg = await quizEngine.getQuizConfig();
  const realAdsCfg = await origGetConfig();
  const prevHistRows = await db.prepare('SELECT id FROM telegram_daily_quiz_history').all();
  const prevHistIds = new Set(prevHistRows.map((r) => r.id));
  const sentCalls = [];

  adsEngine.getConfig = async () => {
    const live = await origGetConfig();
    return {
      ...live,
      bot_token: 'TEST_ADS_TOKEN_MUST_NOT_BE_USED_FOR_QUIZ',
      bot_username: 'test_ad_bot',
      owner_telegram_id: '999999'
    };
  };
  adsEngine.callTelegram = async (token, method, body) => {
    sentCalls.push({ token, method, body });
    return { message_id: 900 + sentCalls.length };
  };

  try {
    // 0. Ensure Quiz NEVER uses Ad Manager Bot when Tutor Bot token is empty!
    await db.prepare("UPDATE telegram_daily_quiz_config SET quiz_bot_token = NULL WHERE id = 'default'").run();
    const unconfRep = await quizEngine.runScheduledCheck();
    assert.strictEqual(unconfRep.skipped, true);
    assert.strictEqual(sentCalls.length, 0, 'Must NEVER post quiz using Ad Manager bot token!');

    // Configure dedicated Tutor Bot test token & pairing owner
    await db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET quiz_bot_token = 'TEST_TUTOR_TOKEN',
            quiz_bot_username = 'cln_freshmantutor_bot',
            quiz_webhook_secret = 'tutor_sec',
            quiz_owner_telegram_id = '999999'
        WHERE id = 'default'
      `)
      .run();

    // 1. Check listAvailableCourses excludes private courses (`c_manufacturing_ii`)
    const courses = await quizEngine.listAvailableCourses();
    assert.ok(courses.length >= 10, 'Expected public freshman courses');
    assert.strictEqual(courses.some((c) => c.id === 'c_manufacturing_ii'), false, 'Private course must NEVER appear!');

    // 2. Test picking 5 mixed MCQs
    await quizEngine.updateQuizConfig({
      status: 'ACTIVE',
      targetChat: '@CLNfreshman444',
      topicId: 55,
      postTimeEat: '19:00',
      questionsPerDay: 5,
      courseId: '',
      pollMode: 'POLL',
      difficulty: 'ALL'
    });

    const picked = await quizEngine.pickDailyQuestions(await quizEngine.getQuizConfig());
    assert.strictEqual(picked.length, 5, 'Should extract 5 MCQs');
    for (const q of picked) {
      assert.notStrictEqual(q.course_id, 'c_manufacturing_ii', 'Private question leaked!');
      assert.ok(quizEngine.isPollCompatible(q), 'Poll-first should extract poll-compatible Qs when available');
    }
    const uniqueCourses = new Set(picked.map((q) => q.course_id));
    assert.ok(uniqueCourses.size >= 4, `Expected diverse course spread, got ${uniqueCourses.size}`);
    console.log('✅ Picked 5 diverse Freshman MCQs across', uniqueCourses.size, 'courses!');

    // 3. Test Scheduler Timing & Anti-Double-Post Lock
    await db.prepare("UPDATE telegram_daily_quiz_config SET last_posted_date_eat = NULL WHERE id = 'default'").run();

    // 18:30 EAT (before 19:00) -> should skip
    adsEngine.getEatNowParts = () => origEatParts(Date.parse('2026-12-06T15:30:00.000Z'));
    let rep = await quizEngine.runScheduledCheck();
    assert.strictEqual(rep.skipped, true);
    assert.strictEqual(sentCalls.length, 0);

    // 19:05 EAT -> should post 1 intro + 5 interactive quiz polls + 1 owner notification via TEST_TUTOR_TOKEN!
    adsEngine.getEatNowParts = () => origEatParts(Date.parse('2026-12-06T16:05:00.000Z'));
    rep = await quizEngine.runScheduledCheck();
    assert.strictEqual(rep.posted, true);
    assert.strictEqual(rep.count, 5);
    assert.ok(sentCalls.every((c) => c.token === 'TEST_TUTOR_TOKEN'), 'Every quiz message MUST go through Tutor Bot token!');

    const polls = sentCalls.filter((c) => c.method === 'sendPoll');
    assert.strictEqual(polls.length, 5, 'Expected 5 Telegram interactive quiz polls');
    for (const p of polls) {
      assert.strictEqual(p.body.chat_id, '@CLNfreshman444');
      assert.strictEqual(p.body.message_thread_id, 55);
      assert.strictEqual(p.body.type, 'quiz');
      assert.strictEqual(p.body.options.length, 4);
      assert.ok(p.body.correct_option_id >= 0 && p.body.correct_option_id <= 3);
      assert.ok(p.body.question.length <= 300);
    }

    // 19:20 EAT (next 15-min cron tick on same day) -> MUST skip & NEVER double-post!
    sentCalls.length = 0;
    adsEngine.getEatNowParts = () => origEatParts(Date.parse('2026-12-06T16:20:00.000Z'));
    rep = await quizEngine.runScheduledCheck();
    assert.strictEqual(rep.skipped, true);
    assert.strictEqual(sentCalls.length, 0);
    console.log('✅ Passed Tutor-Bot isolation, 19:00 EAT scheduled trigger, Topic #55 routing, sendPoll Quiz format & anti-double-post lock!');

    // 4. Test Tutor Bot Webhook (`/quiz` & callbacks)
    sentCalls.length = 0;
    await quizEngine.handleQuizWebhookUpdate({
      message: {
        from: { id: 999999 },
        chat: { id: 999999, type: 'private' },
        text: '/quiz'
      }
    }, 'tutor_sec');
    assert.ok(sentCalls.some((c) => c.token === 'TEST_TUTOR_TOKEN' && c.body.text && c.body.text.includes('Daily MCQ Poster')));

    await quizEngine.handleQuizWebhookUpdate({
      callback_query: {
        id: 'cb_qz_ts',
        from: { id: 999999 },
        data: 'qz:ts:2030',
        message: { chat: { id: 999999 }, message_id: 800 }
      }
    }, 'tutor_sec');
    assert.strictEqual((await quizEngine.getQuizConfig()).postTimeEat, '20:30');

    await quizEngine.handleQuizWebhookUpdate({
      callback_query: {
        id: 'cb_qz_sn',
        from: { id: 999999 },
        data: 'qz:sn:3',
        message: { chat: { id: 999999 }, message_id: 801 }
      }
    }, 'tutor_sec');
    assert.strictEqual((await quizEngine.getQuizConfig()).questionsPerDay, 3);
    console.log('✅ Passed dedicated Tutor Bot webhook /quiz controls & callbacks!');
  } finally {
    adsEngine.getConfig = origGetConfig;
    adsEngine.callTelegram = origCallTg;
    adsEngine.getEatNowParts = origEatParts;

    // Restore clean production config & remove ONLY test history rows
    await db
      .prepare("UPDATE telegram_ad_config SET active_campaign_id = ?, pending_action_json = NULL WHERE id = 'default'")
      .run(realAdsCfg ? (realAdsCfg.active_campaign_id || null) : null);

    const afterHistRows = await db.prepare('SELECT id FROM telegram_daily_quiz_history').all();
    for (const r of afterHistRows) {
      if (!prevHistIds.has(r.id)) {
        await db.prepare('DELETE FROM telegram_daily_quiz_history WHERE id = ?').run(r.id);
      }
    }

    await db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET status = ?, target_chat = ?, topic_id = ?, topic_name = ?,
            post_time_eat = ?, questions_per_day = ?, course_id = ?,
            difficulty = ?, poll_mode = ?, include_intro = ?,
            quiz_bot_token = ?, quiz_bot_username = ?, quiz_webhook_secret = ?,
            quiz_owner_telegram_id = ?, quiz_pending_action_json = NULL,
            last_posted_at = ?, last_posted_date_eat = ?,
            total_posts = ?, total_questions_sent = ?
        WHERE id = 'default'
      `)
      .run(
        origQuizCfg ? origQuizCfg.status : 'ACTIVE',
        origQuizCfg ? origQuizCfg.targetChat : '@CLNfreshman444',
        origQuizCfg ? origQuizCfg.topicId : null,
        origQuizCfg ? origQuizCfg.topicName : '',
        origQuizCfg ? origQuizCfg.postTimeEat : '19:00',
        origQuizCfg ? origQuizCfg.questionsPerDay : 5,
        origQuizCfg ? (origQuizCfg.courseId || null) : null,
        origQuizCfg ? origQuizCfg.difficulty : 'ALL',
        origQuizCfg ? origQuizCfg.pollMode : 'POLL',
        origQuizCfg ? (origQuizCfg.includeIntro ? 1 : 0) : 1,
        origQuizCfg ? (origQuizCfg.quizBotToken || null) : null,
        origQuizCfg ? (origQuizCfg.quizBotUsername || null) : null,
        origQuizCfg ? (origQuizCfg.quizWebhookSecret || null) : null,
        origQuizCfg ? (origQuizCfg.quizOwnerTelegramId || null) : null,
        origQuizCfg ? origQuizCfg.lastPostedAt : null,
        origQuizCfg ? origQuizCfg.lastPostedDateEat : null,
        origQuizCfg ? origQuizCfg.totalPosts : 0,
        origQuizCfg ? origQuizCfg.totalQuestionsSent : 0
      );
    console.log('🧹 Restored clean production Daily Quiz state & cleared temporary test history.');
  }

  console.log('\n🎉 ALL DAILY QUIZ AUTO-POSTER TESTS PASSED 100%!');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Daily Quiz test failed:', err);
  process.exit(1);
});
