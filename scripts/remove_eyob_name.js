const fs = require('fs');
const path = require('path');
const db = require('../db/client');

const rootDir = path.join(__dirname, '..');

async function main() {
  console.log('🧹 Removing "Eyob" from the website and database...');

  // ==========================================
  // 1. UPDATE public/index.html
  // ==========================================
  const indexPath = path.join(rootDir, 'public', 'index.html');
  let indexHtml = fs.readFileSync(indexPath, 'utf8');

  // Replace Account Name in CBE card
  indexHtml = indexHtml.replace(
    /<div style="font-size:1\.05rem; font-weight:800; color:var\(--navy\); margin-top:2px;">EYOB<\/div>/g,
    '<div style="font-size:1.05rem; font-weight:800; color:var(--navy); margin-top:2px;">CLN Questions</div>'
  );

  // Replace CBE transfer instruction
  indexHtml = indexHtml.replace(
    /1000253063452 \(EYOB\)/g,
    '1000253063452'
  );

  fs.writeFileSync(indexPath, indexHtml, 'utf8');
  console.log('✅ public/index.html updated: EYOB replaced with CLN Questions / removed.');

  // ==========================================
  // 2. UPDATE server.js
  // ==========================================
  const serverPath = path.join(rootDir, 'server.js');
  let serverJs = fs.readFileSync(serverPath, 'utf8');

  // Replace accountName in PAYMENT_INFO
  serverJs = serverJs.replace(/accountName:\s*'EYOB'/g, "accountName: 'CLN Questions'");

  // Replace messages in server.js
  serverJs = serverJs.replace(/1000253063452 \(EYOB\)/g, '1000253063452');

  fs.writeFileSync(serverPath, serverJs, 'utf8');
  console.log('✅ server.js updated: EYOB replaced with CLN Questions / removed.');

  // ==========================================
  // 3. UPDATE DATABASE (Turso Cloud SQLite)
  // ==========================================
  // A. Update user full_name for personal admin account
  const resUser = await db.prepare(`
    UPDATE users 
    SET full_name = 'CLN Admin' 
    WHERE id = 'u_1790607497686_179'
  `).run();
  console.log('✅ Database users table updated:', resUser);

  // B. Update any arena_participants entries with personal user_name
  const resPart = await db.prepare(`
    UPDATE arena_participants 
    SET user_name = 'CLN Admin' 
    WHERE user_id = 'u_1790607497686_179' OR user_name = 'eyoba7619'
  `).run();
  console.log('✅ Database arena_participants table updated:', resPart);

  console.log('\n🎉 ALL OCCURRENCES OF "EYOB" REMOVED SUCCESSFULLY!');
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
