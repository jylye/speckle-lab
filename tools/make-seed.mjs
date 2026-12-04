// Builds src/seed.json from the Session 2 report and the first calibration photos.
import fs from 'fs';
await import('../public/speckle.js');
const S = globalThis.Speckle;
const sp = (n, g, size = 1.2) => ({ name: n, g, size });
const T11 = () => [sp('Terrain', 100), sp('White', 100), sp('Black', 15)];
const docs = [];
const put = (path, data) => docs.push({ path, data });
put('settings/main', { title: 'Noise X Plastic Panel Prototyping', project: 'Eastern Freeway: Tram to Springvale Road', client: 'TSA', palette: { bases: S.BASES, speckles: S.SPECKLES } });
put('sessions/s2', { name: 'Session #2', date: '2026-11-27', location: 'Melro', produced: 12, order: 2, notes: 'Initial testing of base colours and speckle on single axis cylinders. Tests 7, 9, 10 and 11 selected, Test 12 also good.',
  images: [['s2-initial.jpg', 'Initial testing of base colours'], ['s2-selected.jpg', 'Selected base and speckle colour'], ['s2-img1.jpg', ''], ['s2-img2.jpg', ''], ['s2-img3.jpg', ''], ['s2-img4.jpg', ''], ['s2-img5.jpg', ''], ['s2-img6.jpg', '']].map(([f, c]) => ({ asset: 'seed-' + f, thumb: 'seed-th-' + f, caption: c })) });
put('sessions/s3d', { name: '3D shape trial', date: '', location: '', produced: 2, order: 3, notes: 'Multi axis rotation on the 3D scale shape. Test 11 run pre-mixed and non-mixed.', images: [{ asset: 'seed-t11-3d-overview.jpg', thumb: 'seed-th-t11-3d-overview.jpg', caption: 'T11 pre-mixed (left) and non-mixed (right)' }] });
put('sessions/s3', { name: 'Session #3 (planned)', date: '', location: '', produced: 0, order: 4, notes: 'Recommended mixes to define base and speckle colour.', images: [] });
put('sessions/ref', { name: 'Supplier references', date: '', location: '', produced: 0, order: 9, notes: 'Reference panels from another package, for comparison.', images: [] });
const tests = [
  ['t1', 'Test 1', 'Nile Clay', [sp('Black', 37), sp('Clay Pipe', 37)]],
  ['t2', 'Test 2', 'Toffee Fingers', [sp('Clay Pipe', 37), sp('White', 37)]],
  ['t3', 'Test 3', 'Nile Clay', [sp('Toffee Fingers', 37)]],
  ['t4', 'Test 4', 'Nile Clay', [sp('Natural', 150)], 'Recorded as "Natural 150" with no unit; grams assumed.'],
  ['t5', 'Test 5', 'Clay Dust', [sp('Terrain', 37), sp('Toffee Fingers', 37)]],
  ['t6', 'Test 6', 'Clay Pipe', [sp('Nile Clay', 70), sp('Black', 10)]],
  ['t7', 'Test 7', 'Toffee Fingers', [sp('Terrain', 80), sp('Black', 15)], '', 'selected'],
  ['t8', 'Test 8', 'Beige', [sp('Black', 15), sp('Nile Clay', 100)]],
  ['t9', 'Test 9', 'Nile Clay', [sp('Black', 15), sp('White', 200)], '', 'selected'],
  ['t10', 'Test 10', 'Clay Dust', [sp('Terrain', 200), sp('Nile Clay', 100), sp('Black', 5)], '', 'selected'],
  ['t11', 'Test 11', 'Nile Clay', T11(), '', 'selected'],
  ['t12', 'Test 12', 'Clay Pipe', [sp('Terrain', 100), sp('Black', 20)], 'Recorded as "Terracing 100g"; assumed to be Terrain.', 'selected'],
];
tests.forEach(([id, name, base, spk, notes, status], i) => put('tests/' + id, { name, sessionId: 's2', baseA: base, baseB: '', blend: 50, speckles: spk, status: status || 'trialled', notes: notes || '', order: i + 1 }));
const planned = [
  ['a1', 'A1 Clay Pipe + T11 speckle', 'Clay Pipe', T11(), 'Same speckle on every base to isolate base colour.'],
  ['a2', 'A2 Toffee Fingers + T11 speckle', 'Toffee Fingers', T11(), 'Same speckle on every base to isolate base colour.'],
  ['a3', 'A3 Clay Dust + T11 speckle', 'Clay Dust', T11(), 'Same speckle on every base to isolate base colour.'],
  ['a4', 'A4 Nile Clay + T11 speckle', 'Nile Clay', T11(), 'Control (Test 11).'],
  ['b1', 'B1 Test 7, more terrain', 'Toffee Fingers', [sp('Terrain', 120), sp('Black', 15)], 'Test 7 with about 40% more speckle.'],
  ['b2', 'B2 Test 7 lifted with white', 'Toffee Fingers', [sp('Terrain', 80), sp('White', 50), sp('Black', 15)], ''],
  ['b3', 'B3 Test 9 at 31% white', 'Nile Clay', [sp('White', 300), sp('Black', 15)], 'Does white read externally at 31%?'],
  ['b4', 'B4 Test 10 tamed', 'Clay Dust', [sp('Terrain', 120), sp('Nile Clay', 100), sp('White', 50), sp('Black', 5)], 'Calms the red internal mottle.'],
  ['c1', 'C1 Clay Pipe, more terrain', 'Clay Pipe', [sp('Terrain', 150), sp('Black', 20)], 'Lightest option.'],
  ['c2', 'C2 Clay Pipe, Nile Clay depth', 'Clay Pipe', [sp('Terrain', 100), sp('Nile Clay', 100), sp('Black', 20)], ''],
  ['d1', 'D 50/50 Toffee Fingers + Clay Dust', 'Toffee Fingers', T11(), 'Blended base between Tests 7 and 10.', 'Clay Dust'],
];
planned.forEach(([id, name, base, spk, notes, baseB], i) => put('tests/' + id, { name, sessionId: 's3', baseA: base, baseB: baseB || '', blend: 50, speckles: spk, status: 'planned', notes, order: i + 1 }));
put('tests/t16', { name: 'T16 (supplier)', sessionId: 'ref', baseA: 'Terracotta (ref)', baseB: '', blend: 50, speckles: [sp('Black', 35.7), sp('White', 35.7)], status: 'reference', notes: 'Supplier ratio: 28kg base, 1kg black, 1kg white (about 7% load). Final panels in recycled plastic look crisper than the new plastic prototype.', order: 1 });

const smp = (id, file, d) => put('samples/' + id, Object.assign({ asset: 'seed-' + file, thumb: 'seed-th-' + file, testId: '', sessionId: '', face: 'external', method: 'single', date: '', notes: '', ppm: 0, crop: null, wb: null, measure: null, exclude: false, created: Date.parse('2026-12-04T03:00:00Z') }, d));
[['t7', 7], ['t9', 9], ['t10', 10], ['t11', 11]].forEach(([t]) => {
  smp(t + '-proto', t + '-proto.jpg', { testId: t, face: 'prototype', method: 'single', date: '2026-11-27', notes: 'From the Session 2 report.' });
  smp(t + '-ext', t + '-ext.jpg', { testId: t, face: 'external', method: 'single', date: '2026-11-27', notes: 'From the Session 2 report. No scale in frame.' });
  smp(t + '-int', t + '-int.jpg', { testId: t, face: 'internal', method: 'single', date: '2026-11-27', notes: 'From the Session 2 report. No scale in frame.' });
});
smp('t9-cyl', 't9-cyl-ext.jpg', { testId: 't9', face: 'external', method: 'single', date: '2026-12-04', notes: 'No scale in frame.' });
smp('t12-cyl', 't12-cyl-ext.jpg', { testId: 't12', face: 'external', method: 'single', date: '2026-12-04', notes: 'No scale in frame.' });
smp('t12-int', 't12-int.jpg', { testId: 't12', face: 'internal', method: 'single', date: '2026-12-04', notes: 'Assumed to be the T12 internal face (light base with terrain and black). Please confirm.' });

// Scaled photos: measured with the same analyser the app uses.
const { createRequire } = await import('module');
const scaled = [
  ['t11-3d-mixed', 't11-3d-mixed.jpg', 'multimix', 18.2, [2650, 1100, 1000, 600], [214, 214, 212], 'Pre-mixed. Ruler in frame.'],
  ['t11-3d-nonmixed', 't11-3d-nonmixed.jpg', 'multinon', 18.3, [2800, 950, 950, 700], [212, 211, 206], 'Non-mixed. Ruler in frame.'],
  ['t11-3d-ruler2', 't11-3d-ruler2.jpg', 'other', 12, [490, 1300, 510, 700], [223, 214, 215], 'Mixing not recorded, so left out of the calibration until it is set.'],
];
const raw = JSON.parse(fs.readFileSync('/tmp/seedraw.json', 'utf8'));
for (const [id, file, method, ppm, c, neutral, notes] of scaled) {
  const px = new Uint8Array(fs.readFileSync('/tmp/' + id + '.raw'));
  const wb = neutral.map((v) => +(240 / v).toFixed(4));
  const m = S.analyse(px, c[2], c[3], ppm, { wb }); delete m.mask;
  smp(id, file, { testId: 't11', face: 'external', method, date: '2026-12-04', notes, ppm, crop: { x: c[0], y: c[1], w: c[2], h: c[3] }, wb, measure: m, exclude: method === 'other' });
}
smp('t11-3d-overview', 't11-3d-overview.jpg', { testId: 't11', face: 'overview', method: 'other', date: '2026-12-04', notes: 'Pre-mixed (left) and non-mixed (right) on the 3D shape.' });
smp('un-fine', 'un-fine.jpg', { face: 'external', method: 'other', sessionId: 's3d', notes: 'Fine grey speckle. Test not recorded: assign it to a test.' });
smp('un-3d-scales', 'un-3d-scales.jpg', { face: 'external', method: 'other', sessionId: 's3d', notes: '3D shape close-up. Test and mixing not recorded.' });
smp('ref-t16', 'ref-t16.jpg', { testId: 't16', face: 'overview', method: 'other', notes: 'Supplier T16: final recycled panels and new plastic prototype.' });
smp('ref-grid', 'ref-grid.jpg', { face: 'external', method: 'other', sessionId: 'ref', notes: 'Supplier sample grid (T8 to T23).' });
fs.writeFileSync('src/seed.json', JSON.stringify(docs));
console.log('docs', docs.length, fs.statSync('src/seed.json').size);
const st = docs.filter((d) => d.path.startsWith('samples/')).map((d) => Object.assign({ id: d.path.split('/')[1] }, d.data));
const tt = docs.filter((d) => d.path.startsWith('tests/')).map((d) => Object.assign({ id: d.path.split('/')[1] }, d.data));
const M = S.fit(st, tt);
for (const k in M) console.log(k, M[k].status, M[k].n, 'covL', M[k].covL.toFixed(2), 'covD', M[k].covD.toFixed(2), 'size', M[k].size.toFixed(2), 'alpha', M[k].alpha.toFixed(2));
