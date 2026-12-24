import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import readline from 'node:readline/promises';
import { parseTree } from './parse/tree.js';
import { parseCommands } from './parse/grammar.js';
import { run } from './run/index.js';
import { allRooms } from './wcif.js';
import { getWcif, patchWcif } from './wca.js';

const args = process.argv.slice(2);
const push = args.includes('--push');
const offline = args.includes('--offline');
const codePath = args.find((a) => !a.startsWith('--'));

const write = (path, data) =>
  fs.writeFileSync(path, JSON.stringify(data, null, 2));
// Compares one top level part of two WCIFs. For persons, returns only the
// people who differ; for anything else, the whole part, or undefined if same.
function changes(before, after, key) {
  if (key !== 'persons') {
    return isDeepStrictEqual(before[key], after[key]) ? undefined : after[key];
  }
  const old = new Map(before.persons.map((p) => [p.wcaUserId, p]));
  const changed = after.persons.filter(
    (p) => !isDeepStrictEqual(old.get(p.wcaUserId), p),
  );
  return changed.length ? changed : undefined;
}

async function confirm(question) {
  const prompt = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await prompt.question(`${question} (y/N) `);
  prompt.close();
  return answer.trim().toLowerCase() === 'y';
}

function preview(wcif, commands) {
  const rounds = new Set(commands.map((c) => c.round));
  for (const { room, timeZone } of allRooms(wcif)) {
    const format = (t) =>
      new Date(t).toLocaleString('en-NZ', {
        timeZone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
    const groups = room.activities
      .filter((a) => rounds.has(a.activityCode))
      .flatMap((a) => a.childActivities);
    if (!groups.length) continue;
    console.log(`\n${room.name}`);
    const stationed = commands.some((c) => c.type === 'stations');
    const count = (group, code) =>
      wcif.persons.filter((p) =>
        p.assignments?.some(
          (a) => a.activityId === group.id && a.assignmentCode === code,
        ),
      ).length;
    // Any other staff codes get a column named after the code
    const standard = ['judge', 'scrambler', 'runner', 'dataentry'].map(
      (r) => `staff-${r}`,
    );
    const ids = new Set(groups.map((g) => g.id));
    const custom = new Set(
      wcif.persons
        .flatMap((p) => p.assignments ?? [])
        .filter(
          (a) => ids.has(a.activityId) && a.assignmentCode.startsWith('staff-'),
        )
        .map((a) => a.assignmentCode)
        .filter((code) => !standard.includes(code)),
    );
    console.table(
      groups.map((g) => ({
        name: g.name,
        start: format(g.startTime),
        end: format(g.endTime),
        competitors: count(g, 'competitor'),
        scramblers: count(g, 'staff-scrambler'),
        judges: count(g, 'staff-judge'),
        runners: count(g, 'staff-runner'),
        data: count(g, 'staff-dataentry'),
        ...Object.fromEntries(
          [...custom].map((code) => [code, count(g, code)]),
        ),
      })),
    );
    if (!stationed) continue;
    for (const g of groups) {
      const list = wcif.persons
        .flatMap((p) =>
          (p.assignments ?? [])
            .filter((a) => a.activityId === g.id && a.stationNumber)
            .map((a) => ({ name: p.name, station: a.stationNumber })),
        )
        .sort((a, b) => a.station - b.station)
        .map((c) => `${c.station}. ${c.name}`);
      console.log(`${g.name}: ${list.join(', ')}`);
    }
  }
}

try {
  if (!codePath)
    throw new Error('Usage: node cli.js <file.gg> [--push] [--offline]');
  if (push && offline) throw new Error("--push can't be used with --offline");
  const program = parseCommands(parseTree(fs.readFileSync(codePath, 'utf-8')));
  const id = program.competition;

  let original;
  if (offline) {
    original = JSON.parse(fs.readFileSync('reference_wcif.json', 'utf-8'));
  } else {
    if (!id)
      throw new Error('Add a line like "competition MyComp2027" to the script');
    original = await getWcif(id);
    write('reference_wcif.json', original);
  }

  const { wcif, warnings } = run(original, program);
  write('working_wcif.json', wcif);
  preview(wcif, program.commands);
  warnings.forEach((w) => console.warn(w));

  // Only what changed gets sent
  const body = { formatVersion: wcif.formatVersion, id: wcif.id };
  const changed = [];
  for (const key of Object.keys(wcif)) {
    const value = changes(original, wcif, key);
    if (value === undefined) continue;
    body[key] = value;
    changed.push(key);
  }
  write('writing.json', body);
  const people = body.persons ? ` (${body.persons.length} people)` : '';
  console.log(`Changed: ${changed.join(', ') || 'nothing'}${people}`);

  if (!push) {
    console.log('Preview only. Add --push to upload.');
  } else if (changed.length && (await confirm(`Upload to ${id}?`))) {
    // Don't overwrite edits made on the website while we were working
    const latest = await getWcif(id);
    const stale = changed.filter(
      (key) => !isDeepStrictEqual(latest[key], original[key]),
    );
    if (stale.length)
      throw new Error(`${stale.join(', ')} changed on the website, run again`);
    await patchWcif(id, body);
    console.log('Uploaded.');
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
