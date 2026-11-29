const { app } = require('electron');
app.whenReady().then(() => {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    const v = db.prepare('select sqlite_version() v').get().v;
    db.exec('PRAGMA journal_mode=WAL');
    console.log('OK electron', process.versions.electron, 'node', process.versions.node, 'sqlite', v);
  } catch (e) { console.log('FAIL', e.message); }
  app.quit();
});
