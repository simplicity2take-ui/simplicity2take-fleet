const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');

test('the admin portal loads each available vehicle module once before startup', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const scripts = Array.from(html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi),
    ([, src]) => new URL(src, 'https://fleet.test/').href.split(/[?#]/)[0]);
  const startup = scripts.indexOf('https://fleet.test/app.js');
  assert.ok(startup >= 0, 'Missing app.js');
  const modules = ['vehicle-maintenance.js', 'cartrack-odometer.js', 'vehicle-acquisition.js',
    'vehicle-manual-odometer.js', 'shift-mileage.js', 'native-shifts.js', 'native-shift-ui.js',
    'trip-conference.js', 'trip-conference-ui.js'];
  for (const file of modules) {
    // The feature branches can be reviewed independently or together.
    if (!fs.existsSync(path.join(root, file))) continue;
    const url = 'https://fleet.test/' + file;
    const index = scripts.indexOf(url);
    assert.ok(index >= 0 && index < startup, file + ' must load before app.js');
    assert.equal(scripts.lastIndexOf(url), index, file + ' appears more than once');
  }
});
