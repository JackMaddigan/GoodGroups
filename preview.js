import fs from 'node:fs';

const ROLES = {
  'staff-scrambler': 'Scramblers',
  'staff-judge': 'Judges',
  'staff-runner': 'Runners',
  'staff-dataentry': 'Data entry',
};

export function writePreview(path, wcif, { warnings, changed }) {
  const lines = [];
  const add = (depth, text) => lines.push('  '.repeat(depth) + text);

  // Who has which job in each activity
  const byActivity = new Map();
  for (const person of wcif.persons) {
    for (const a of person.assignments ?? []) {
      if (!byActivity.has(a.activityId)) byActivity.set(a.activityId, []);
      byActivity.get(a.activityId).push({ person, ...a });
    }
  }

  // Every activity and group, with its room
  const entries = [];
  for (const venue of wcif.schedule.venues) {
    for (const room of venue.rooms) {
      const visit = (activity) => {
        const assigned = byActivity.get(activity.id) ?? [];
        // A round with groups is covered by its groups, unless staffed itself
        if (!activity.childActivities.length || assigned.length) {
          entries.push({ activity, venue, room, assigned });
        }
        activity.childActivities.forEach(visit);
      };
      room.activities.forEach(visit);
    }
  }
  entries.sort(
    (a, b) =>
      a.activity.startTime.localeCompare(b.activity.startTime) ||
      a.activity.name.localeCompare(b.activity.name),
  );

  add(0, wcif.name ?? wcif.id);
  add(0, `Changed: ${changed.join(', ') || 'nothing'}`);
  if (warnings.length) {
    add(0, '');
    add(0, 'Warnings');
    warnings.forEach((w) => add(1, w));
  }

  let day;
  for (const { activity, venue, room, assigned } of entries) {
    const format = (t, options) =>
      new Date(t).toLocaleString('en-NZ', {
        timeZone: venue.timezone,
        ...options,
      });
    const date = format(activity.startTime, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    if (date !== day) {
      day = date;
      add(0, '');
      add(0, day);
    }

    const time = (t) =>
      format(t, { hour: '2-digit', minute: '2-digit', hour12: false });
    add(0, '');
    add(
      1,
      `${time(activity.startTime)}–${time(activity.endTime)}  ${activity.name}`,
    );
    add(2, `${venue.name}, ${room.name}`);

    const competitors = assigned
      .filter((a) => a.assignmentCode === 'competitor')
      .sort(
        (a, b) =>
          (a.stationNumber ?? Infinity) - (b.stationNumber ?? Infinity) ||
          a.person.name.localeCompare(b.person.name),
      );
    const label = ({ person, stationNumber }) =>
      (stationNumber ? `${stationNumber}. ` : '') +
      person.name +
      (person.roles?.includes('delegate') ? ' (delegate)' : '');
    if (competitors.length) {
      add(2, `Competitors (${competitors.length})`);
      competitors.forEach((a) => add(3, label(a)));
    }

    const staff = assigned.filter((a) => a.assignmentCode !== 'competitor');
    for (const code of [
      ...new Set(staff.map((a) => a.assignmentCode)),
    ].sort()) {
      const people = staff
        .filter((a) => a.assignmentCode === code)
        .sort((a, b) => a.person.name.localeCompare(b.person.name));
      add(2, `${ROLES[code] ?? code} (${people.length})`);
      people.forEach((a) => add(3, label(a)));
    }
  }

  // How the work is shared out
  const busy = wcif.persons
    .filter((p) => p.assignments?.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (busy.length) {
    add(0, '');
    add(0, 'Jobs per person');
    for (const p of busy) {
      const count = (test) =>
        p.assignments.filter((a) => test(a.assignmentCode)).length;
      const main = ['competitor', 'staff-scrambler', 'staff-judge'];
      const [competing, scrambling, judging] = main.map((code) =>
        count((c) => c === code),
      );
      const other = count((c) => !main.includes(c));
      add(
        1,
        `${p.name}: competing ${competing}, scrambling ${scrambling}, judging ${judging}, other ${other}`,
      );
    }
  }

  fs.writeFileSync(path, lines.join('\n') + '\n');
}
