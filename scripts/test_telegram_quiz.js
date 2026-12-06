const db = require('../db/client');
const adsEngine = require('../telegramAdsEngine');
const quizEngine = require('../telegramQuizEngine');
const assert = require('assert');

async function main() {
  console.log('🧪 Running Autonomous Weekly 2-Subject + Sunday Chapter Voting Quiz Test...');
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
  const pollVotesMock = new Map();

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
    if (method === 'stopPoll') {
      const mock = pollVotesMock.get(String(body.message_id));
      if (mock) return mock;
      return { options: [{ voter_count: 0 }, { voter_count: 0 }] };
    }
    return { message_id: 900 + sentCalls.length };
  };

  try {
    // 0. Ensure Quiz NEVER uses Ad Manager Bot when Tutor Bot token is empty
    await db.prepare("UPDATE telegram_daily_quiz_config SET quiz_bot_token = NULL WHERE id = 'default'").run();
    const unconfRep = await quizEngine.runScheduledCheck();
    assert.strictEqual(unconfRep.skipped, true);
    assert.strictEqual(sentCalls.length, 0, 'Must NEVER post quiz using Ad Manager bot token!');

    // Configure dedicated Tutor Bot test token & settings
    await db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET quiz_bot_token = 'TEST_TUTOR_TOKEN',
            quiz_bot_username = 'CLNFreshmanCoursesBot',
            quiz_webhook_secret = 'tutor_sec',
            quiz_owner_telegram_id = '999999',
            last_posted_date_eat = NULL,
            last_sunday_poll_date_eat = NULL
        WHERE id = 'default'
      `)
      .run();

    // 1. Check listAvailableCourses excludes private courses (`c_manufacturing_ii`)
    const courses = await quizEngine.listAvailableCourses();
    assert.strictEqual(courses.length, 14, `Expected 14 public freshman courses, got ${courses.length}`);
    assert.strictEqual(courses.some((c) => c.id === 'c_manufacturing_ii'), false, 'Private course must NEVER appear!');

    // 2. Configure Weekly 2-subjects/day (5 + 5 = 10 MCQs) at 19:30 EAT + Sunday Chapter Voting
    await quizEngine.updateQuizConfig({
      status: 'ACTIVE',
      targetChat: '@CLNfreshman444',
      topicId: 55,
      postTimeEat: '19:30',
      coursesPerDay: 2,
      questionsPerCourse: 5,
      questionsPerDay: 10,
      weeklyRotation: true,
      sundayChapterPoll: true,
      courseId: '',
      pollMode: 'POLL',
      difficulty: 'ALL'
    });

    // Clear synthetic test week 2030-01-07 if leftover
    await db.prepare("DELETE FROM telegram_weekly_schedule WHERE week_key IN ('2030-01-07', '2030-01-14')").run();

    // 3. Simulate Sunday 2030-01-06 @ 19:20 EAT (before 19:30 -> skip!)
    adsEngine.getEatNowParts = () => origEatParts(Date.parse('2030-01-06T16:20:00.000Z')); // Sun 19:20 EAT
    let rep = await quizEngine.runScheduledCheck();
    assert.strictEqual(rep.skipped, true);
    assert.strictEqual(sentCalls.length, 0);

    // 4. Simulate Sunday 2030-01-06 @ 19:32 EAT -> posts Sunday's 2 subjects × 5 Qs = 10 MCQs via TEST_TUTOR_TOKEN!
    //    Use week 2030-01-07 directly for deterministic Sunday Poll -> Mon..Sun full week test
    sentCalls.length = 0;
    const pollRes = await quizEngine.postSundayChapterPolls({ weekKeyOverride: '2030-01-07', isScheduled: false });
    assert.strictEqual(pollRes.pollsCount, 14, 'Sunday should send 14 chapter voting polls (all 14 courses)');

    const regPolls = sentCalls.filter((c) => c.method === 'sendPoll' && c.body.type === 'regular');
    assert.strictEqual(regPolls.length, 14);
    for (const p of regPolls) {
      assert.strictEqual(p.token, 'TEST_TUTOR_TOKEN');
      assert.strictEqual(p.body.message_thread_id, 55);
      assert.ok(p.body.options.length >= 2 && p.body.options.length <= 10, 'Poll options must fit 2..10 limit');
    }
    console.log('✅ Sunday posted all 14 Course Chapter Voting Polls cleanly (2..10 options each)!');

    // Mock student votes on every Monday..Sunday poll for week 2030-01-07
    // Specifically give option index 1 (Chapter 2) the winning votes (e.g. 15 votes) on Monday's 2 courses!
    const weekPlan = await quizEngine.getWeeklySchedule('2030-01-07');
    assert.strictEqual(weekPlan.length, 14, 'All 14 courses scheduled across 7 days (2/day)');
    const mondaySlots = weekPlan.filter((s) => s.day_index === 0);
    assert.strictEqual(mondaySlots.length, 2);

    for (const mSlot of mondaySlots) {
      const optsMeta = JSON.parse(mSlot.poll_options_json);
      assert.ok(optsMeta.length >= 2);
      // Give option 1 (Chapter 2) highest voter_count = 15!
      pollVotesMock.set(String(mSlot.poll_message_id), {
        options: optsMeta.map((_, idx) => ({ voter_count: idx === 1 ? 15 : 2 }))
      });
    }

    // 5. Simulate entire week Mon 2030-01-07 -> Sun 2030-01-13 at 19:35 EAT!
    const coveredCourses = new Set();
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      sentCalls.length = 0;
      const dayUtcIso = new Date(Date.parse('2030-01-07T16:35:00.000Z') + dayOffset * 86400 * 1000).toISOString();
      adsEngine.getEatNowParts = () => origEatParts(Date.parse(dayUtcIso));

      const dayRep = await quizEngine.runScheduledCheck();
      assert.strictEqual(dayRep.posted, true, `Day ${dayOffset} should post!`);
      assert.strictEqual(dayRep.count, 10, `Day ${dayOffset} must post 10 MCQs (5 + 5)`);

      const daySent = sentCalls.filter((c) => c.method === 'sendPoll' || (c.method === 'sendMessage' && c.body.parse_mode === 'HTML'));
      assert.strictEqual(daySent.length, 10);
      assert.ok(sentCalls.every((c) => c.token === 'TEST_TUTOR_TOKEN'));

      // Check Monday specifically pulled from students' winning Chapter (index 1) for both courses!
      if (dayOffset === 0) {
        for (const mSlot of mondaySlots) {
          const optsMeta = JSON.parse(mSlot.poll_options_json);
          const expectedChapId = optsMeta[1].chapterId;
          const updatedSlot = await db.prepare('SELECT * FROM telegram_weekly_schedule WHERE id = ?').get(mSlot.id);
          assert.strictEqual(updatedSlot.chosen_chapter_id, expectedChapId, 'Must auto-select winning chapter from student poll votes!');
          assert.strictEqual(Number(updatedSlot.winner_votes), 15);
          assert.strictEqual(updatedSlot.status, 'POSTED');

          const dayHist = await db
            .prepare("SELECT * FROM telegram_daily_quiz_history WHERE posted_date_eat = '2030-01-07' AND course_id = ?")
            .all(mSlot.course_id);
          assert.strictEqual(dayHist.length, 5, 'Should log 5 Qs for course');
          if (expectedChapId && expectedChapId !== 'MIXED') {
            assert.ok(dayHist.every((h) => h.chapter_id === expectedChapId), 'All 5 Qs on Monday must come from winning Chapter!');
          }
        }
        console.log('✅ Verified Monday tallied student votes via stopPoll & pulled 5+5 Qs from winning chapters!');
      }

      // Track all unique courses covered over the 7-day week
      const daySlotsPosted = await db
        .prepare("SELECT * FROM telegram_weekly_schedule WHERE week_key = '2030-01-07' AND day_index = ? AND status = 'POSTED'")
        .all(dayOffset);
      assert.strictEqual(daySlotsPosted.length, 2);
      daySlotsPosted.forEach((s) => coveredCourses.add(s.course_id));
    }

    assert.strictEqual(coveredCourses.size, 14, 'ALL 14 Freshman courses must be covered by the end of the week!');
    console.log('✅ Verified ALL 14 Freshman courses covered across 7 days (2 courses/day × 5 Qs = 10/day)!');

    // 6. Verify Sunday evening (2030-01-13, >= 2 mins after quiz) triggers automatic Sunday chapter vote polls!
    sentCalls.length = 0;
    adsEngine.getEatNowParts = () => origEatParts(Date.parse('2030-01-13T16:50:00.000Z')); // Sun 19:50 EAT
    // Ensure last_posted_at is > 2 mins ago
    await db
      .prepare("UPDATE telegram_daily_quiz_config SET last_posted_at = ? WHERE id = 'default'")
      .run(new Date(Date.now() - 5 * 60 * 1000).toISOString());

    const sundayPollTick = await quizEngine.runScheduledCheck();
    assert.strictEqual(sundayPollTick.sundayPollsPosted, true, 'Sunday tick after daily quiz should auto-post next week chapter votes!');
    assert.strictEqual(sundayPollTick.pollsCount, 14);
    console.log('✅ Verified automatic Sunday chapter-vote trigger for next week!');
  } finally {
    adsEngine.getConfig = origGetConfig;
    adsEngine.callTelegram = origCallTg;
    adsEngine.getEatNowParts = origEatParts;

    // Clean up synthetic test schedule weeks & history
    await db.prepare("DELETE FROM telegram_weekly_schedule WHERE week_key IN ('2030-01-07', '2030-01-14')").run();
    const afterHistRows = await db.prepare('SELECT id FROM telegram_daily_quiz_history').all();
    for (const r of afterHistRows) {
      if (!prevHistIds.has(r.id)) {
        await db.prepare('DELETE FROM telegram_daily_quiz_history WHERE id = ?').run(r.id);
      }
    }

    await db
      .prepare("UPDATE telegram_ad_config SET active_campaign_id = ?, pending_action_json = NULL WHERE id = 'default'")
      .run(realAdsCfg ? (realAdsCfg.active_campaign_id || null) : null);

    // Restore original production Tutor Bot credentials + set requested autonomous schedule!
    await db
      .prepare(`
        UPDATE telegram_daily_quiz_config
        SET status = ?, target_chat = ?, topic_id = ?, topic_name = ?,
            post_time_eat = ?, questions_per_day = ?, courses_per_day = ?,
            questions_per_course = ?, weekly_rotation = ?, sunday_chapter_poll = ?,
            last_sunday_poll_date_eat = ?,
            course_id = ?, difficulty = ?, poll_mode = ?, include_intro = ?,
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
        origQuizCfg ? origQuizCfg.postTimeEat : '19:30',
        origQuizCfg ? origQuizCfg.questionsPerDay : 10,
        origQuizCfg ? origQuizCfg.coursesPerDay : 2,
        origQuizCfg ? origQuizCfg.questionsPerCourse : 5,
        origQuizCfg ? (origQuizCfg.weeklyRotation ? 1 : 0) : 1,
        origQuizCfg ? (origQuizCfg.sundayChapterPoll ? 1 : 0) : 1,
        origQuizCfg ? origQuizCfg.lastSundayPollDateEat : null,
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
    console.log('🧹 Restored clean production state & cleared test artifacts.');
  }

  console.log('\n🎉 ALL AUTONOMOUS WEEKLY CURRICULUM & SUNDAY POLL TESTS PASSED 100%!');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
