const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDatabase } = require('../database/dbManager');
const { resolveCourse, validateCourseAliases } = require('../storage/courseAliases');

const GROUP = '100@g.us';
const OTHER_GROUP = '200@g.us';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vclass-course-aliases-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, database: createDatabase(directory) };
}

test('explicit aliases resolve whole case/space-insensitive names without guessing or modifying mappings', () => {
  const aliases = Object.freeze([
    Object.freeze({ alias: 'BD', matkul: 'Basis Data' }),
    Object.freeze({ alias: 'Prak BD', matkul: 'Praktikum Basis Data' })
  ]);
  assert.equal(resolveCourse('  bD  ', aliases), 'Basis Data');
  assert.equal(resolveCourse(' PRAK   bd ', aliases), 'Praktikum Basis Data');
  assert.equal(resolveCourse('  Basis   Data  ', aliases), 'Basis   Data');
  assert.equal(resolveCourse('  tugas BD  ', aliases), 'tugas BD');
  assert.equal(resolveCourse('  basis  ', aliases), 'basis');
  assert.equal(resolveCourse('  Statistika  '), 'Statistika');
  assert.equal(resolveCourse('  BD  ', []), 'BD');
});

test('aliases persist across restarts while group settings, PJ and announcement routes merge independently', (t) => {
  const { directory, database } = fixture(t);
  const pj = [{ matkul: 'Basis Data', jids: ['62811111111@s.whatsapp.net'] }];
  const aliases = [{ alias: 'BD', matkul: 'Basis Data' }];
  database.setGroupSettings(GROUP, {
    label: 'Kelas A', academicAccess: 'onlypj', announcementGroup: OTHER_GROUP, pj
  });
  database.setGroupSettings(GROUP, { courseAliases: aliases });
  database.setGroupSettings(OTHER_GROUP, {
    academicAccess: 'onlyadmin', courseAliases: [{ alias: 'BD', matkul: 'Big Data' }]
  });
  const restarted = createDatabase(directory);
  assert.deepEqual(restarted.getGroupSettings(GROUP), {
    pj, academicAccess: 'onlypj', announcementGroup: OTHER_GROUP,
    label: 'Kelas A', courseAliases: aliases
  });
  assert.equal(resolveCourse('bd', restarted.getGroupSettings(GROUP).courseAliases), 'Basis Data');
  assert.equal(resolveCourse('bd', restarted.getGroupSettings(OTHER_GROUP).courseAliases), 'Big Data');
  restarted.setGroupSettings(GROUP, { academicAccess: 'onlyadmin' });
  assert.deepEqual(createDatabase(directory).getGroupSettings(GROUP).courseAliases, aliases);
  restarted.setGroupSettings(GROUP, { courseAliases: [] });
  assert.equal(resolveCourse('BD', createDatabase(directory).getGroupSettings(GROUP).courseAliases), 'BD');
  assert.equal(resolveCourse('BD', createDatabase(directory).getGroupSettings(OTHER_GROUP).courseAliases), 'Big Data');
});

test('legacy and untouched group settings keep the exact existing defaults without a new alias field', (t) => {
  const { directory, database } = fixture(t);
  const defaults = { pj: [], academicAccess: 'standar', announcementGroup: null };
  assert.deepEqual(database.getGroupSettings(GROUP), defaults);
  fs.writeFileSync(path.join(directory, 'group-settings.json'), JSON.stringify({
    [GROUP]: { label: 'Kelas lama' }
  }));
  assert.deepEqual(createDatabase(directory).getGroupSettings(GROUP), { ...defaults, label: 'Kelas lama' });
  database.setGroupSettings(GROUP, { academicAccess: 'onlypj' });
  assert.deepEqual(createDatabase(directory).getGroupSettings(GROUP), {
    ...defaults, label: 'Kelas lama', academicAccess: 'onlypj'
  });
  assert.deepEqual(database.getGroupSettings(OTHER_GROUP), defaults);
});

test('invalid and unsafe alias updates reject atomically without altering either group or the settings file', (t) => {
  const { directory, database } = fixture(t);
  database.setGroupSettings(GROUP, {
    label: 'Tetap', academicAccess: 'onlypj',
    courseAliases: [{ alias: 'BD', matkul: 'Basis Data' }]
  });
  database.setGroupSettings(OTHER_GROUP, {
    courseAliases: [{ alias: 'BD', matkul: 'Big Data' }]
  });
  const original = database.getGroupSettings(GROUP);
  const other = database.getGroupSettings(OTHER_GROUP);
  const file = path.join(directory, 'group-settings.json');
  const bytes = fs.readFileSync(file, 'utf8');
  const invalid = [
    null, {}, 'BD', 1, true, [null], [[]], ['BD'], [{}],
    [{ alias: 'BD' }], [{ matkul: 'Basis Data' }],
    [{ alias: '', matkul: 'Basis Data' }], [{ alias: 'BD', matkul: '  ' }],
    [{ alias: 1, matkul: 'Basis Data' }], [{ alias: 'BD', matkul: false }],
    [{ alias: 'A'.repeat(81), matkul: 'Basis Data' }],
    [{ alias: 'BD', matkul: 'A'.repeat(161) }],
    Array.from({ length: 201 }, (_, index) => ({ alias: `Alias ${index}`, matkul: 'Basis Data' })),
    [{ alias: '  BASIS   data ', matkul: 'Basis Data' }],
    [{ alias: 'Prak BD', matkul: 'Basis Data' }, { alias: ' PRAK   bd ', matkul: 'Statistika' }],
    [{ alias: 'BD', matkul: 'Basis Data' }, { alias: 'Basis Data', matkul: 'Database' }],
    [{ alias: 'A', matkul: 'B' }, { alias: ' b ', matkul: 'C' }, { alias: 'C', matkul: 'D' }],
    [{ alias: 'A', matkul: 'B' }, { alias: 'B', matkul: 'A' }],
    [{ alias: 'A', matkul: 'B' }, { alias: 'B', matkul: 'C' }, { alias: 'C', matkul: 'A' }],
    JSON.parse('[{"alias":"BD","matkul":"Basis Data","__proto__":{"polluted":true}}]'),
    [{ alias: 'BD', matkul: 'Basis Data', constructor: 'unsafe' }],
    [Object.assign(Object.create({ polluted: true }), { alias: 'BD', matkul: 'Basis Data' })]
  ];
  for (const name of ['__proto__', ' CONSTRUCTOR ', 'Prototype']) {
    invalid.push([{ alias: name, matkul: 'Basis Data' }], [{ alias: 'BD', matkul: name }]);
  }
  for (const unsafe of ['|', '\u0000', '\n', '\r', '\t', '\u001f', '\u007f', '\u0085', '\u009f']) {
    invalid.push(
      [{ alias: `B${unsafe}D`, matkul: 'Basis Data' }],
      [{ alias: 'BD', matkul: `Basis${unsafe}Data` }]
    );
  }
  for (const courseAliases of invalid) {
    assert.throws(() => validateCourseAliases(courseAliases), /alias|aman/i);
    assert.throws(() => database.setGroupSettings(GROUP, {
      label: 'Jangan tersimpan', academicAccess: 'onlyadmin', courseAliases
    }), /alias|aman/i);
    assert.deepEqual(database.getGroupSettings(GROUP), original);
    assert.deepEqual(createDatabase(directory).getGroupSettings(OTHER_GROUP), other);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  }
  assert.equal({}.polluted, undefined);
});

test('the alias limits are inclusive and multiple aliases may refer to one literal canonical course', (t) => {
  const { directory, database } = fixture(t);
  const aliases = [
    { alias: 'A'.repeat(80), matkul: 'M'.repeat(160) },
    ...Array.from({ length: 199 }, (_, index) => ({ alias: `Alias ${index}`, matkul: 'Basis Data' }))
  ];
  validateCourseAliases(aliases);
  database.setGroupSettings(GROUP, { courseAliases: aliases });
  const stored = createDatabase(directory).getGroupSettings(GROUP).courseAliases;
  assert.equal(stored.length, 200);
  assert.equal(resolveCourse('A'.repeat(80), stored), 'M'.repeat(160));
  assert.equal(resolveCourse('alias 0', stored), 'Basis Data');
  assert.equal(resolveCourse('ALIAS 198', stored), 'Basis Data');
});

test('invalid alias data on disk fails closed on reads and writes without replacing the file', (t) => {
  const { directory, database } = fixture(t);
  const file = path.join(directory, 'group-settings.json');
  for (const courseAliases of [
    [{ alias: 'BD', matkul: 'BD' }],
    [{ alias: 'A', matkul: 'B' }, { alias: 'B', matkul: 'Basis Data' }],
    [{ alias: 'A', matkul: 'B' }, { alias: 'B', matkul: 'A' }]
  ]) {
    const bytes = JSON.stringify({ [GROUP]: { courseAliases } });
    fs.writeFileSync(file, bytes);
    assert.throws(() => createDatabase(directory).getGroupSettings(GROUP), /alias/i);
    assert.throws(() => database.setGroupSettings(OTHER_GROUP, { label: 'Tidak boleh ditulis' }), /alias/i);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  }
});
