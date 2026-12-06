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
  const realCfgBefore = await origGetConfig();
  const sentCalls = [];
  let created2 = null;
  let expiredCamp = null;

  engine.getConfig = async () => {
    const live = await origGetConfig();
    return {
      ...live,
      bot_token: 'TEST_TOKEN',
      bot_username: 'test_bot',
      owner_telegram_id: '999999'
    };
  };
  engine.callTelegram = async (token, method, body) => {
    sentCalls.push({ method, body });
    return { message_id: 500 + sentCalls.length };
  };

  try {
    // Make sure test starts without unrelated active/pending contamination
    await db.prepare("UPDATE telegram_ad_config SET active_campaign_id = ?, pending_action_json = NULL WHERE id = 'default'").run(created.id);

    // 3B. Test Time & End Date Parsers
    console.log('\n--- TEST 3B: Time & End Date Parsers ---');
    assert.strictEqual(engine._parseTimeInput('13:00').hhmm, '13:00');
    assert.strictEqual(engine._parseTimeInput('1:30 PM').hhmm, '13:30');
    assert.strictEqual(engine._parseTimeInput('9:05 am').hhmm, '09:05');
    assert.strictEqual(engine._parseTimeInput('2000').hhmm, '20:00');
    assert.strictEqual(engine._parseTimeInput('25:99').ok, false);

    assert.strictEqual(engine._parseEndDateInput('2027-01-15', '2026-12-05').dateStr, '2027-01-15');
    assert.strictEqual(engine._parseEndDateInput('+10', '2026-12-05').dateStr, '2026-12-15');
    assert.strictEqual(engine._parseEndDateInput('2026-02-30', '2026-12-05').ok, false);
    console.log('✅ Passed time & date parser tests!');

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

    // F. Now test MULTI-CLIENT safety (create 2nd client, plus note existing live campaign if any)
    console.log('\n--- TEST 5: Multi-Client Bot Customer Picker & Per-Customer Edits ---');
    created2 = await engine.createCampaign({
      businessName: '__TEST_CLIENT_2_DELETE_ME__',
      targetChat: 'https://t.me/CLNfreshman444/88',
      daysOfWeek: [2, 4],
      postTimeEat: '15:00',
      startDate: '2026-12-01',
      endDate: '2027-01-10',
      initialText: 'Client 2 Original Ad'
    });

    // Owner forwards PDF ad WITHOUT picking a customer first -> MUST ask with 1-tap buttons & NOT overwrite created or created2!
    sentCalls.length = 0;
    await engine._handleIncomingMessage(await engine.getConfig(), {
      from: { id: 999999 },
      chat: { id: 999999, type: 'private' },
      document: { file_id: 'pdf_v2_file_id', file_name: 'new_ad.pdf' },
      caption: 'Updated Friday PDF Ad!'
    });

    const pickerMsg = sentCalls.find(c => c.method === 'sendMessage' && String(c.body.chat_id) === '999999');
    assert.ok(pickerMsg && pickerMsg.body.reply_markup, 'Expected 1-tap customer picker keyboard');
    const c1AfterForward = await engine.getCampaignById(created.id);
    const c2AfterForward = await engine.getCampaignById(created2.id);
    assert.strictEqual(c1AfterForward.adPayload.text, 'Initial Ad v1 (Monday)', 'Client 1 must NOT be overwritten!');
    assert.strictEqual(c2AfterForward.adPayload.text, 'Client 2 Original Ad', 'Client 2 must wait until tapped!');

    // Owner taps the button for Client 2 (`apply:<draftId>:<created2.id>`)
    const flatButtons = pickerMsg.body.reply_markup.inline_keyboard.flat();
    const client2Btn = flatButtons.find(b => b.callback_data.endsWith(`:${created2.id}`));
    assert.ok(client2Btn, 'Expected button for Client 2');

    sentCalls.length = 0;
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_apply_2',
      from: { id: 999999 },
      data: client2Btn.callback_data,
      message: { chat: { id: 999999 }, message_id: 700 }
    });

    const c2Updated = await engine.getCampaignById(created2.id);
    assert.strictEqual(c2Updated.adPayload.kind, 'document');
    assert.strictEqual(c2Updated.adPayload.file_id, 'pdf_v2_file_id');
    assert.strictEqual((await engine.getCampaignById(created.id)).adPayload.text, 'Initial Ad v1 (Monday)');

    // Test changing time via quick button (`ts:<id>:1800`) and custom typed time (`tt:<id>` -> `'7:45 PM'`)
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_ts',
      from: { id: 999999 },
      data: `ts:${created2.id}:1800`,
      message: { chat: { id: 999999 }, message_id: 701 }
    });
    assert.strictEqual((await engine.getCampaignById(created2.id)).postTimeEat, '18:00');

    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_tt',
      from: { id: 999999 },
      data: `tt:${created2.id}`,
      message: { chat: { id: 999999 }, message_id: 702 }
    });
    await engine._handleIncomingMessage(await engine.getConfig(), {
      from: { id: 999999 },
      chat: { id: 999999, type: 'private' },
      text: '7:45 PM'
    });
    assert.strictEqual((await engine.getCampaignById(created2.id)).postTimeEat, '19:45');

    // Test changing end date via custom typed date (`et:<id>` -> `'2027-02-20'`)
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_et',
      from: { id: 999999 },
      data: `et:${created2.id}`,
      message: { chat: { id: 999999 }, message_id: 703 }
    });
    await engine._handleIncomingMessage(await engine.getConfig(), {
      from: { id: 999999 },
      chat: { id: 999999, type: 'private' },
      text: '2027-02-20'
    });
    assert.strictEqual((await engine.getCampaignById(created2.id)).endDate, '2027-02-20');

    // Test toggling day Saturday (`dt:<id>:6`)
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_dt',
      from: { id: 999999 },
      data: `dt:${created2.id}:6`,
      message: { chat: { id: 999999 }, message_id: 704 }
    });
    assert.deepStrictEqual((await engine.getCampaignById(created2.id)).daysOfWeek, [2, 4, 6]);

    // Test Rename (`rn:<id>`)
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_rn',
      from: { id: 999999 },
      data: `rn:${created2.id}`,
      message: { chat: { id: 999999 }, message_id: 705 }
    });
    await engine._handleIncomingMessage(await engine.getConfig(), {
      from: { id: 999999 },
      chat: { id: 999999, type: 'private' },
      text: '__TEST_CLIENT_2_RENAMED__'
    });
    assert.strictEqual((await engine.getCampaignById(created2.id)).businessName, '__TEST_CLIENT_2_RENAMED__');

    // Test Cleanup of Ended Deals
    console.log('\n--- TEST 6: Cleanup Ended / Completed Deals ---');
    expiredCamp = await engine.createCampaign({
      businessName: '__TEST_EXPIRED_DELETE_ME__',
      targetChat: 'https://t.me/CLNfreshman444',
      daysOfWeek: [1, 3, 5],
      postTimeEat: '13:00',
      startDate: '2026-10-01',
      endDate: '2026-11-01',
      initialText: 'Old ended ad'
    });
    const cleanRes = await engine.cleanupCompletedCampaigns();
    assert.ok(cleanRes.deletedNames.includes('__TEST_EXPIRED_DELETE_ME__'), 'Expected expired deal to be deleted');
    assert.strictEqual(await engine.getCampaignById(expiredCamp.id), null);
    assert.ok(await engine.getCampaignById(created2.id), 'Active client must NOT be deleted by cleanup');

    console.log('✅ Passed full multi-client picker, bot per-customer edits, and ended-deal cleanup tests!');

    // Test 7: Forwarded Channel Message & Forwarded Album Preservation (`forwardMessage` / `forwardMessages`)
    console.log('\n--- TEST 7: Native Forwarded Channel Post & Album Preservation ---');
    // Tap "Update Ad" (`up:<created2.id>`) then forward a post from @ClientPromoChannel
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_up_fwd',
      from: { id: 999999 },
      data: `up:${created2.id}`,
      message: { chat: { id: 999999 }, message_id: 706 }
    });

    await engine._handleIncomingMessage(await engine.getConfig(), {
      message_id: 5510,
      from: { id: 999999 },
      chat: { id: 999999, type: 'private' },
      forward_origin: {
        type: 'channel',
        chat: { id: -1001122334455, title: 'Client Promo Channel', username: 'ClientPromoChannel' },
        message_id: 88,
        date: 1796540000
      },
      photo: [{ file_id: 'fwd_photo_small' }, { file_id: 'fwd_photo_hd' }],
      caption: 'Join @ClientPromoChannel for discounts!'
    });

    const fwdCamp = await engine.getCampaignById(created2.id);
    assert.strictEqual(fwdCamp.adPayload.kind, 'forward');
    assert.strictEqual(fwdCamp.adPayload.source_label, '@ClientPromoChannel');
    assert.ok(fwdCamp.adSummary.includes('Forwarded from @ClientPromoChannel'));

    // Posting this campaign MUST call Telegram `forwardMessage` (preserving "Forwarded from @ClientPromoChannel"!)
    sentCalls.length = 0;
    await engine.postCampaignNow(created2.id, { isScheduled: false });
    const fwdCall = sentCalls.find((c) => c.method === 'forwardMessage');
    assert.ok(fwdCall, 'Expected Telegram forwardMessage API call');
    assert.strictEqual(fwdCall.body.chat_id, '@CLNfreshman444');
    assert.strictEqual(fwdCall.body.message_thread_id, 88);
    assert.strictEqual(fwdCall.body.from_chat_id, '999999');
    assert.strictEqual(fwdCall.body.message_id, 5510);

    // Also test a forwarded 2-photo Album (`forwardMessages`)
    await engine._handleCallbackQuery(await engine.getConfig(), {
      id: 'cb_up_fwd_alb',
      from: { id: 999999 },
      data: `up:${created2.id}`,
      message: { chat: { id: 999999 }, message_id: 707 }
    });
    const mgId = 'mg_fwd_999';
    for (const mId of [5521, 5522]) {
      await engine._handleIncomingMessage(await engine.getConfig(), {
        message_id: mId,
        media_group_id: mgId,
        from: { id: 999999 },
        chat: { id: 999999, type: 'private' },
        forward_origin: {
          type: 'channel',
          chat: { id: -1001122334455, title: 'Client Promo Channel', username: 'ClientPromoChannel' },
          message_id: mId - 5000,
          date: 1796540010
        },
        photo: [{ file_id: 'alb_' + mId }],
        caption: mId === 5521 ? 'Album ad promo!' : ''
      });
    }
    const albCamp = await engine.getCampaignById(created2.id);
    assert.strictEqual(albCamp.adPayload.kind, 'forward_group');
    assert.deepStrictEqual(albCamp.adPayload.message_ids, [5521, 5522]);

    sentCalls.length = 0;
    await engine.postCampaignNow(created2.id, { isScheduled: false });
    const fwdsCall = sentCalls.find((c) => c.method === 'forwardMessages');
    assert.ok(fwdsCall, 'Expected Telegram forwardMessages API call for forwarded album');
    assert.deepStrictEqual(fwdsCall.body.message_ids, [5521, 5522]);
    assert.strictEqual(fwdsCall.body.message_thread_id, 88);

    console.log('✅ Passed native forwardMessage & forwardMessages preservation tests!');
  } finally {
    engine.getConfig = origGetConfig;
    engine.callTelegram = origCallTg;
    engine.getEatNowParts = origEatParts;

    // Restore original config pointers
    await db
      .prepare("UPDATE telegram_ad_config SET active_campaign_id = ?, pending_action_json = NULL WHERE id = 'default'")
      .run(realCfgBefore ? (realCfgBefore.active_campaign_id || null) : null);

    // Clean up test records from Turso DB
    const idsToClean = [created.id, created2 && created2.id, expiredCamp && expiredCamp.id].filter(Boolean);
    for (const tid of idsToClean) {
      await db.prepare('DELETE FROM telegram_ad_logs WHERE campaign_id = ?').run(tid);
      await engine.deleteCampaign(tid);
    }
    await db.prepare("DELETE FROM telegram_ad_drafts WHERE telegram_user_id = '999999'").run();
    console.log('🧹 Cleaned up temporary test data from Turso DB.');
  }

  console.log('\n🎉 ALL TELEGRAM AD AUTOMATION TESTS PASSED 100%!');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
