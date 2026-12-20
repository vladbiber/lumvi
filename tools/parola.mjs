// Forgotten password, run on the server: node tools/parola.mjs Ana
// Clears the password, logs that profile out everywhere and prints the code for the next login. Data stays.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newClaim } from '../server/access.mjs';

const db = new DatabaseSync(path.join(process.env.LUMVI_DATA || path.join(import.meta.dirname, '../data'), 'lumvi.db'));
const name = process.argv[2] || '', p = db.prepare('SELECT * FROM profiles WHERE name=? OR id=?').get(name, name.toLowerCase());
if (!p) { console.error('Profiluri: ' + db.prepare('SELECT name FROM profiles').all().map((x) => x.name).join(', ')); process.exit(1); }
const claim = newClaim();
db.prepare('UPDATE profiles SET pass=NULL, strong=0, claim=? WHERE id=?').run(claim, p.id);
db.prepare('DELETE FROM sessions WHERE profile=?').run(p.id);
console.log(`${p.name}: cod pentru intrare ${claim}`);
