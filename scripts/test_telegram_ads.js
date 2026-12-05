const db = require('../db/client');
const engine = require('../telegramAdsEngine');
const assert = require('assert');

async function main() {
  console.log('🧪 Running Telegram Ad Automation End-to-End Test...');
  engine.init(db);
  await engine.ensureReady();

  // 1. Test Target Group & Topic Link Parsing
  console.log('\n--- TEST 1: Group & Topic URL Parsing ---');
  const p1 = engine.parseTargetInput('https://t.me/CLNfreshman444');
  assert.strictEqual(p1.targetChat, '@CLNfreshman444');
  assert.strictEqual(p1.topicId, null);

  const p2 = engine.parseTargetInput('https://t.me/CLNfreshman444/45');
  assert.strictEqual(p2.targetChat, '@CLNfreshman444');
  assert.strictEqual(p2.topicId, 45);

  const p3 = engine.parseTargetInput('https://t.me/c/2199887766/18/204');
  assert.strictEqual(p3.targetChat, '-1002199887766');
  assert.strictEqual(p3.topicId, 18);
  console.log('✅ Passed URL & Topic ID parsing!');

  // 2. Test Ethiopian Time (UTC+3) Conversion
  console.log('\n--- TEST 2: EAT Timezone (UTC+3) ---');
  // 2026-12-07 10:00:00Z (Monday) == 13:00 EAT (Monday)
  const mon1300EatMs = Date.parse('2026-12-07T10:00:00.000Z');
  const eatParts = engine.getEatNowParts(mon1300EatMs);
  assert.strictEqual(eatParts.dateStr, '2026-12-07');
  assert.strictEqual(eatParts.hhmm, '13:00');
  assert.strictEqual(eatParts.dayOfWeek, 1); // Monday
  console.log('✅ Passed EAT conversion:', eatParts);

  // 3. Test Payload Extraction for Text, Image, PDF/Doc, Video
  console.log('\n--- TEST 3: Media Payload Extraction ---');
  const textPayload = engine._extractMessagePayload({
    text: 'Check out Business A!',
    entities: [{ type: 'bold', offset: 0, length: 5 }]
  });
  assert.strictEqual(textPayload.kind, 'text');
  assert.strictEqual(textPayload.entities.length, 1);

  const photoPayload = engine._extractMessagePayload({
    photo: [{ file_id: 'small_1' }, { file_id: 'large_99' }],
    caption: 'Promo poster!'
  });
  assert.strictEqual(photoPayload.kind, 'photo');
  assert.strictEqual(photoPayload.file_id, 'large_99');

  const pdfPayload = engine._extractMessagePayload({
    document: { file_id: 'doc_pdf_1', file_name: 'brochure.pdf' },
    caption: 'Course guide'
  });
  assert.strictEqual(pdfPayload.kind, 'document');
  assert.strictEqual(pdfPayload.file_name, 'brochure.pdf');

  const videoPayload = engine._extractMessagePayload({
    video: { file_id: 'vid_1' },
    caption: 'Promo video'
  });
  assert.strictEqual(videoPayload.kind, 'video');
  console.log('✅ Passed Text, Photo, PDF/Doc, Video extraction!');

  // 4. Test Campaign DB Lifecycle + Repeating / Updating / Atomic Scheduler
  console.log('\n--- TEST 4: DB Campaign Creation, Update & Scheduled Repeat ---');
  const created = await engine.createCampaign({
    businessName: '__TEST_CAMPAIGN_DELETE_ME__',
    targetChat: 'https://t.me/CLNfreshman444/77',
    topicName: 'Selling fish money preparation',
    daysOfWeek: [1, 3, 5],
    postTimeEat: '13:00',
    startDate: '2026-12-01',
    endDate: '2027-01-05',
    initialText: 'Initial Ad v1 (Monday)'
  });
  assert.strictEqual(created.targetChat, '@CLNfreshman444');
  assert.strictEqual(created.topicId, 77);
  assert.deepStrictEqual(created.daysOfWeek, [1, 3, 5]);
  assert.strictEqual(created.postTimeEat, '13:00');
  assert.strictEqual(created.adPayload.text, 'Initial Ad v1 (Monday)');

  // Mock callTelegram + getConfig for dry-run scheduler verification
  const origGetConfig = engine.getConfig.bind(engine);
  const origCallTg = engine.callTelegram.bind(engine);
  const origEatParts = engine.getEatNowParts.bind(engine);
  const sentCalls = [];

  engine.getConfig = async () => ({
    id: 'default',
    bot_token: 'TEST_TOKEN',
    bot_username: 'test_bot',
    owner_telegram_id: '999999',
    active_campaign_id: created.id
  });
  engine.callTelegram = async (token, method, body) => {
    sentCalls.push({ method, body });
    return { message_id: 500 + sentCalls.length };
  };

  try {
    // A. Simulate Sunday 13:00 EAT (NOT Mon/Wed/Fri) -> should NOT post
    engine.getEatNowParts = () => origEatParts(Date.parse('2026-12-06T10:00:00.000Z'));
    let rep = await engine.runScheduledCheck();
    assert.strictEqual(rep.posted.filter(p => p.id === created.id).length, 0);

    // B. Simulate Monday 12:30 EAT (before 13:00) -> should NOT post yet
    engine.getEatNowParts = () => origEatParts(Date.parse('2026-12-07T09:30:00.000Z'));
    rep = await engine.runScheduledCheck();
    assert.strictEqual(rep.posted.filter(p => p.id === created.id).length, 0);

    // C. Simulate Monday 13:05 EAT -> SHOULD post Ad v1!
    engine.getEatNowParts = () => origEatParts(Date.parse('2026-12-07T10:05:00.000Z'));
    rep = await engine.runScheduledCheck();
    assert.strictEqual(rep.posted.filter(p => p.id === created.id).length, 1);
    const monMsg = sentCalls.find(c => c.body.chat_id === '@CLNfreshman444');
    assert.ok(monMsg);
    assert.strictEqual(monMsg.body.message_thread_id, 77);
    assert.strictEqual(monMsg.body.text, 'Initial Ad v1 (Monday)');

    // D. Simulate Monday 13:20 EAT (15 mins later) -> MUST NOT double-post!
    sentCalls.length = 0;
    engine.getEatNowParts = () => origEatParts(Date.parse('2026-12-07T10:20:00.000Z'));
    rep = await engine.runScheduledCheck();
    assert.strictEqual(rep.posted.filter(p => p.id === created.id).length, 0);

    // E. Simulate Wednesday 13:05 EAT with NO update -> MUST repeat Monday's Ad v1!
    sentCalls.length = 0;
    engine.getEatNowParts = () => origEatParts(Date.parse('2026-12-09T10:05:00.000Z'));
    rep = await engine.runScheduledCheck();
    assert.strictEqual(rep.posted.filter(p => p.id === created.id).length, 1);
    const wedMsg = sentCalls.find(c => c.body.chat_id === '@CLNfreshman444');
    assert.strictEqual(wedMsg.body.text, 'Initial Ad v1 (Monday)');

    // F. Simulate owner forwarding a PDF Ad update via Bot -> then Friday 13:05 EAT MUST post PDF Ad!
    sentCalls.length = 0;
    await engine._handleIncomingMessage(await engine.getConfig(), {
      from: { id: 999999 },
      chat: { id: 999999, type: 'private' },
      document: { file_id: 'pdf_v2_file_id', file_name: 'new_ad.pdf' },
      caption: 'Updated Friday PDF Ad!'
    });
    engine.getEatNowParts = () => origEatParts(Date.parse('2026-12-11T10:05:00.000Z'));
    rep = await engine.runScheduledCheck();
    assert.strictEqual(rep.posted.filter(p => p.id === created.id).length, 1);
    const friMsg = sentCalls.find(c => c.body.chat_id === '@CLNfreshman444');
    assert.strictEqual(friMsg.method, 'sendDocument');
    assert.strictEqual(friMsg.body.document, 'pdf_v2_file_id');
    assert.strictEqual(friMsg.body.caption, 'Updated Friday PDF Ad!');

    console.log('✅ Passed full Mon (post v1) -> Mon retry (blocked) -> Wed (auto-repeat v1) -> Bot PDF update -> Fri (post PDF v2) simulation!');
  } finally {
    engine.getConfig = origGetConfig;
    engine.callTelegram = origCallTg;
    engine.getEatNowParts = origEatParts;

    // Clean up test records from Turso DB
    await db.prepare('DELETE FROM telegram_ad_logs WHERE campaign_id = ?').run(created.id);
    await db.prepare("DELETE FROM telegram_ad_drafts WHERE telegram_user_id = '999999'").run();
    await engine.deleteCampaign(created.id);
    console.log('🧹 Cleaned up temporary test data from Turso DB.');
  }

  console.log('\n🎉 ALL TELEGRAM AD AUTOMATION TESTS PASSED 100%!');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
