// بيرفض أي نشرة فيها أكتر من رقم نسخة: app.js هو المصدر الوحيد للرقم.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const m = app.match(/const APP_VERSION = '([^']+)'/);
if (!m) { console.error('APP_VERSION مش موجود في app.js'); process.exit(1); }
const v = m[1];
const files = ['index.html', 'app.html', 'sw.js'];
let bad = 0;
files.forEach((f) => {
  const p = path.join(root, f);
  if (!fs.existsSync(p)) return;
  const s = fs.readFileSync(p, 'utf8');
  const refs = s.match(/v=\d+\.\d+\.\d+/g) || [];
  refs.forEach((r) => {
    if (r !== 'v=' + v) { console.error(f + ': ' + r + ' != v=' + v); bad++; }
  });
  const cacheVer = s.match(/doctory-v\d+\.\d+\.\d+/g) || [];
  cacheVer.forEach((c) => {
    if (c !== 'doctory-v' + v) { console.error(f + ': ' + c + ' != doctory-v' + v); bad++; }
  });
});
if (bad) { console.error('نسخ مش متطابقة: ' + bad); process.exit(1); }
console.log('version ok: ' + v);
