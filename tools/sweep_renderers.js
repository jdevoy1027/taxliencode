#!/usr/bin/env node
/*
 * Render every row of every parcel-attribute index through the functions that
 * actually draw it, and fail on anything a reader would see as a defect.
 *
 *     node tools/sweep_renderers.js            # every index
 *     node tools/sweep_renderers.js far-oc     # just one
 *
 * WHY THIS EXISTS
 *
 * The indexes are compact positional arrays -- [3, lot, fmin, fmax, ...] --
 * and the renderers read them by offset. A row shape that no parcel happened
 * to have when a branch was written produces "undefined sq ft" or "NaN units"
 * in a popup rather than an error anywhere, so nothing catches it except a
 * person clicking that one parcel. Sweeping every row through the real
 * renderer turns that into a build-time check.
 *
 * It has already earned its keep. The mixed-use work added a capacity with no
 * density behind it -- Newport Beach states a minimum site area per dwelling
 * unit rather than a du/ac figure -- and both renderers gated the unit count
 * on a density being present, so the basis promised a number the popup never
 * printed.
 *
 * WHY IT LIVES HERE NOW. It spent its working life in /tmp, where it was
 * cleaned up twice, and the second time a popup renderer shipped on a direct
 * parse check instead of a sweep. A test that evaporates is not a test.
 *
 * WHAT COUNTS AS A FAILURE
 *
 *   - the renderer throws
 *   - the output contains "undefined", "NaN", or "[object Object]"
 *   - a row that should render returns nothing
 *
 * Variants matter as much as rows. Each FAR row is drawn against four
 * built/improvement/year combinations, because a floored capacity of zero
 * means opposite things on a vacant lot and a built one, and against several
 * zoning rows including the awkward ones: a zone with no description, one
 * with no code link, and one with no building area.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FAULTS = path.join(ROOT, 'faults');

/* Pull a named function out of a page by brace matching. The renderers live
 * inline in the HTML and are not modules; copying them here would mean
 * sweeping a copy rather than the thing that ships. */
function grab(file, start) {
  const s = fs.readFileSync(file, 'utf8');
  const m = new RegExp('^' + start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'm').exec(s);
  if (!m) throw new Error('not found in ' + path.basename(file) + ': ' + start);
  let d = 0, k = s.indexOf('{', m.index);
  for (; k < s.length; k++) {
    if (s[k] === '{') d++;
    else if (s[k] === '}') { d--; if (!d) { k++; break; } }
  }
  return s.slice(m.index, k);
}

const INDEX = path.join(FAULTS, 'index.html');
const REPORT = path.join(FAULTS, 'mf-report.html');

/* The helpers the renderers close over at run time, TAKEN FROM THE PAGE.
 *
 * These used to be defined here, two one-liners that looked too trivial to be
 * worth sourcing properly. That was the hole. tbHtml and dqHtml both called
 * num(), the page never defined it, and this harness supplied one -- so the
 * sweep reported 2,400,737 rows clean while every one of those parcels threw
 * ReferenceError: num is not defined in the browser and the popup block
 * silently vanished. A harness that fabricates the environment is not testing
 * the thing that ships; it is testing a copy that happens to be more complete.
 *
 * Grabbing them means a renderer that reaches for a helper the page does not
 * have fails HERE, at the grab, with the name in the message. */
const esc = eval('(' + grab(INDEX, 'function esc') + ')');
const num = eval('(' + grab(INDEX, 'function num') + ')');
global.esc = esc;
global.num = num;

/* Every bare identifier a renderer calls must resolve against the page, not
 * against node. Checked before anything is swept, because the failure it
 * guards is a renderer that works here and throws in the browser. */
function checkHelpers(src, where) {
  // Comments and string literals first. Without this, prose matches: the word
  // "layout" in a farHtml comment is followed by " (which", and the call
  // pattern happily reads that as a call to an undefined layout().
  src = src.replace(/\/\*[\s\S]*?\*\//g, ' ')
           .replace(/\/\/[^\n]*/g, ' ')
           .replace(/'(?:\\.|[^'\\])*'/g, "''")
           .replace(/"(?:\\.|[^"\\])*"/g, '""');
  const CALLS = new Set();
  const re = /(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
  let m; while ((m = re.exec(src))) CALLS.add(m[1]);
  const BUILTIN = new Set(['if', 'for', 'while', 'switch', 'catch', 'return',
    'function', 'typeof', 'Number', 'String', 'Boolean', 'Array', 'Object',
    'Math', 'JSON', 'parseInt', 'parseFloat', 'isFinite', 'isNaN', 'eval',
    'RegExp', 'Date', 'encodeURIComponent', 'decodeURIComponent']);
  // A helper the renderer declares itself (farHtml's own sq()) resolves fine.
  const page = fs.readFileSync(INDEX, 'utf8') + '\n' + src;
  const missing = [...CALLS].filter(n => !BUILTIN.has(n) &&
    !new RegExp('function\\s+' + n + '\\s*\\(').test(page) &&
    !new RegExp('\\b(?:var|let|const)\\s+' + n + '\\s*=').test(page) &&
    !new RegExp('\\b' + n + '\\s*[:=]\\s*function').test(page));
  if (missing.length) {
    console.log('FAILED: ' + where + ' calls ' + missing.join(', ') +
                ' -- not defined in ' + path.basename(INDEX) +
                '. It will throw ReferenceError in the browser.');
    process.exit(1);
  }
}

const farHtml = eval('(' + grab(INDEX, 'function farHtml') + ')');
const farRows = eval('(' + grab(REPORT, 'function farRows') + ')');
const dqHtml = eval('(' + grab(INDEX, 'function dqHtml') + ')');
const tbHtml = eval('(' + grab(INDEX, 'function tbHtml') + ')');

for (const [name, where] of [['farHtml', 'farHtml'], ['dqHtml', 'dqHtml'],
                             ['tbHtml', 'tbHtml']]) {
  checkHelpers(grab(INDEX, 'function ' + name), where);
}

const BAD = /undefined|NaN|\[object /;

function check(out, where, problems) {
  if (out == null) return;
  const s = String(out);
  if (BAD.test(s)) {
    if (problems.length < 12) problems.push(where + ' -> ' + s.slice(0, 160));
    return true;
  }
  return false;
}

/* Zoning rows to draw each FAR row against, including the ones most likely to
 * break a renderer: no description, no code link, no building area. */
function zoneVariants() {
  const p = path.join(FAULTS, 'zoning-oc', 'meta.json');
  const out = [null];
  if (!fs.existsSync(p)) return out;
  const zm = JSON.parse(fs.readFileSync(p, 'utf8'));
  const pick = [0, 1, zm.zones.length - 1,
    zm.zones.findIndex(z => !z[1]),
    zm.zones.findIndex(z => z[4] == null || z[4] < 0)]
    .filter(i => i >= 0 && i < zm.zones.length);
  for (const i of new Set(pick)) {
    const z = zm.zones[i];
    const link = (z[4] != null && z[4] >= 0) ? zm.links[z[4]] : null;
    out.push({ code: z[0], desc: z[1], link, bldg: 0 });
    out.push({ code: z[0], desc: z[1], link, bldg: 12345 });
  }
  return out;
}

// built sq ft, improvement value, year built
const BUILTS = [[null, null, null], [5000, null, null],
                [null, 250000, null], [8000, 500000, 1985]];

function sweepFar(dir) {
  const d = path.join(FAULTS, dir);
  if (!fs.existsSync(path.join(d, 'meta.json'))) return null;
  const meta = JSON.parse(fs.readFileSync(path.join(d, 'meta.json'), 'utf8'));
  const zvars = zoneVariants();
  const byType = {};
  let rows = 0, problems = [], fails = 0;
  for (const fn of fs.readdirSync(d)) {
    if (!fn.endsWith('.json') || fn === 'meta.json') continue;
    const sh = JSON.parse(fs.readFileSync(path.join(d, fn), 'utf8'));
    for (const k in sh) {
      const row = sh[k];
      if (!Array.isArray(row)) continue;
      rows++;
      byType[row[0]] = (byType[row[0]] || 0) + 1;
      for (const [b, i, y] of BUILTS) {
        for (const z of zvars) {
          try {
            if (check(farHtml(row, meta, b, i, y, z),
                      dir + ' farHtml row[0]=' + row[0], problems)) fails++;
          } catch (e) {
            fails++;
            if (problems.length < 12) problems.push(dir + ' farHtml THREW: ' + e.message);
          }
        }
      }
      try {
        const o = farRows({ row, meta }, { co: dir.endsWith('-oc') ? 'OC' : 'LA', apn: '0' });
        if (o && o.rows) {
          for (const r of o.rows) {
            if (check(r[1], dir + ' farRows ' + r[0], problems)) fails++;
          }
        }
      } catch (e) {
        fails++;
        if (problems.length < 12) problems.push(dir + ' farRows THREW: ' + e.message);
      }
    }
  }
  return { rows, byType, fails, problems,
           variants: BUILTS.length * zvars.length };
}

function sweepDelinq() {
  const d = path.join(FAULTS, 'delinq');
  if (!fs.existsSync(path.join(d, 'meta.json'))) return null;
  const meta = JSON.parse(fs.readFileSync(path.join(d, 'meta.json'), 'utf8'));
  let rows = 0, fails = 0, problems = [];
  const shapes = { balance: 0, auction: 0, both: 0, neither: 0 };
  for (const fn of fs.readdirSync(d)) {
    if (!fn.endsWith('.json') || fn === 'meta.json') continue;
    const sh = JSON.parse(fs.readFileSync(path.join(d, fn), 'utf8'));
    for (const k in sh) {
      const row = sh[k];
      rows++;
      const owes = row.b > 0, sale = !!row.s;
      shapes[owes && sale ? 'both' : owes ? 'balance' : sale ? 'auction' : 'neither']++;
      try {
        const h = dqHtml({ row, meta });
        if (check(h, 'delinq dqHtml', problems)) fails++;
        // A row that reaches the index must say something; an empty block
        // would leave a bare separator in the popup.
        if (!h || h.length < 40) {
          fails++;
          if (problems.length < 12) problems.push('delinq dqHtml empty for ' + JSON.stringify(row));
        }
      } catch (e) {
        fails++;
        if (problems.length < 12) problems.push('delinq dqHtml THREW: ' + e.message);
      }
    }
  }
  return { rows, fails, problems, shapes };
}

function sweepTaxbill() {
  const d = path.join(FAULTS, 'taxbill');
  if (!fs.existsSync(path.join(d, 'meta.json'))) return null;
  const meta = JSON.parse(fs.readFileSync(path.join(d, 'meta.json'), 'utf8'));
  let rows = 0, fails = 0, problems = [];
  // The shapes that actually differ in the renderer: a bill with and without
  // a direct assessment, and each payment state.
  const shapes = { withDA: 0, noDA: 0, paid: 0, partPaid: 0, unpaid: 0, other: 0 };
  for (const fn of fs.readdirSync(d)) {
    if (!fn.endsWith('.json') || fn === 'meta.json') continue;
    const sh = JSON.parse(fs.readFileSync(path.join(d, fn), 'utf8'));
    for (const k in sh) {
      const row = sh[k];
      rows++;
      shapes[row[2] > 0 ? 'withDA' : 'noDA']++;
      shapes[row[4] === '03' ? 'paid' : row[4] === '02' ? 'partPaid'
             : row[4] === '00' ? 'unpaid' : 'other']++;
      try {
        const h = tbHtml({ row, meta });
        if (check(h, 'taxbill tbHtml', problems)) fails++;
        if (!h || h.length < 40) {
          fails++;
          if (problems.length < 12) problems.push('taxbill tbHtml empty for ' + JSON.stringify(row));
        }
      } catch (e) {
        fails++;
        if (problems.length < 12) problems.push('taxbill tbHtml THREW: ' + e.message);
      }
    }
  }
  return { rows, fails, problems, shapes };
}

function main() {
  const only = process.argv[2];
  let bad = 0;
  const dirs = ['far', 'far-oc'].filter(d => !only || d === only);
  for (const dir of dirs) {
    const r = sweepFar(dir);
    if (!r) { console.log(dir + ': no index'); continue; }
    console.log(dir + ': ' + r.rows.toLocaleString() + ' rows x ' + r.variants +
                ' variants   by type: ' + JSON.stringify(r.byType));
    console.log('   problems: ' + r.fails);
    r.problems.forEach(p => console.log('     ' + p));
    bad += r.fails;
  }
  if (!only || only === 'taxbill') {
    const r = sweepTaxbill();
    if (r) {
      console.log('taxbill: ' + r.rows.toLocaleString() + ' rows   shapes: ' +
                  JSON.stringify(r.shapes));
      console.log('   problems: ' + r.fails);
      r.problems.forEach(p => console.log('     ' + p));
      bad += r.fails;
    }
  }
  if (!only || only === 'delinq') {
    const r = sweepDelinq();
    if (r) {
      console.log('delinq: ' + r.rows.toLocaleString() + ' rows   shapes: ' +
                  JSON.stringify(r.shapes));
      console.log('   problems: ' + r.fails);
      r.problems.forEach(p => console.log('     ' + p));
      bad += r.fails;
    }
  }
  console.log(bad ? '\nFAILED: ' + bad + ' problems' : '\nclean');
  process.exit(bad ? 1 : 0);
}

main();
