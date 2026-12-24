import { allRooms } from '../wcif.js';
import { targets } from './make.js';
import { peopleIn, BY_SINGLE } from './assign.js';

const CODES = {
  scramblers: 'staff-scrambler',
  judges: 'staff-judge',
  runners: 'staff-runner',
  data: 'staff-dataentry',
};

const eventOf = (activity) => activity.activityCode.split('-')[0];
const stageOf = (group) => group.name.replace(/ \d+$/, '');
const overlaps = (a, b) =>
  Date.parse(a.startTime) < Date.parse(b.endTime) &&
  Date.parse(b.startTime) < Date.parse(a.endTime);

export function staff(wcif, roomDefs, cmd, teams) {
  const warnings = new Set();
  const event = cmd.round.split('-')[0];
  const roles = Object.keys(cmd.need);
  const sources = cmd.sources.length
    ? cmd.sources
    : [{ type: 'previousGroup' }];

  // The groups to staff, each with its room's stages and time zone
  const zones = new Map(allRooms(wcif).map((r) => [r.room, r.timeZone]));
  const groups = targets(wcif, roomDefs, cmd)
    .flatMap(({ room, activities, stages }) =>
      activities.flatMap((a) =>
        a.childActivities
          .filter(
            (g) =>
              !cmd.on ||
              stages.some((s) => g.name.startsWith(`${a.name}, ${s} `)),
          )
          .map((g) => ({ activity: g, room, timeZone: zones.get(room) })),
      ),
    )
    .sort((a, b) => a.activity.startTime.localeCompare(b.activity.startTime));
  if (!groups.length) throw new Error('no groups to staff, is "make" missing?');

  // Look up any activity, and the round activity it belongs to
  const rounds = allRooms(wcif).flatMap(({ room }) => room.activities);
  const byId = new Map();
  const roundOf = new Map();
  const index = (a, round) => {
    byId.set(a.id, a);
    roundOf.set(a.id, round);
    a.childActivities.forEach((child) => index(child, round));
  };
  rounds.forEach((a) => index(a, a));

  // Replace only the roles named on this line
  const ids = new Set(groups.map((g) => g.activity.id));
  const codes = roles.map((r) => CODES[r] ?? r);
  for (const p of wcif.persons) {
    p.assignments = (p.assignments ?? []).filter(
      (a) => !(ids.has(a.activityId) && codes.includes(a.assignmentCode)),
    );
  }

  const competes = (p, test) =>
    p.assignments.some(
      (a) =>
        a.assignmentCode === 'competitor' &&
        byId.has(a.activityId) &&
        test(a.activityId),
    );
  const isFree = (p, group) =>
    !p.assignments.some(
      (a) => byId.has(a.activityId) && overlaps(byId.get(a.activityId), group),
    );
  const load = (p) =>
    p.assignments.filter((a) => a.assignmentCode.startsWith('staff-')).length;

  const excluded = new Set(cmd.exclude.flatMap((r) => peopleIn(wcif, r)));
  const inRound = new Set(peopleIn(wcif, cmd.round));

  const limit = cmd.scramblerLimit;
  const canScramble = (p) => {
    if (!limit) return true;
    const type = BY_SINGLE.includes(limit.event) ? 'single' : 'average';
    const best = p.personalBests?.find(
      (b) => b.eventId === limit.event && b.type === type,
    )?.best;
    return best > 0 && best < limit.seconds * 100;
  };

  function team(name) {
    const members = teams[name];
    if (!members) throw new Error(`there's no team "${name}"`);
    const found = members.map((member) => {
      const person = wcif.persons.find(
        (p) =>
          p.wcaId === member || p.name.toLowerCase() === member.toLowerCase(),
      );
      if (!person) warnings.add(`nobody matches "${member}" in team ${name}`);
      return person;
    });
    return new Set(found.filter(Boolean));
  }

  // Returns a test for whether a person can come from this source
  function matcher(source, { activity, room, timeZone }) {
    if (source.type === 'team') {
      const members = team(source.name);
      return (p) => members.has(p);
    }
    if (source.type === 'previousGroup') {
      // same room and stage, wrapping from the first group to the last
      const same = groups.filter(
        (g) => g.room === room && stageOf(g.activity) === stageOf(activity),
      );
      const previous = same.at(
        same.findIndex((g) => g.activity === activity) - 1,
      ).activity;
      return (p) => competes(p, (id) => id === previous.id);
    }
    if (source.type === 'today') {
      const day = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone });
      return (p) =>
        !inRound.has(p) &&
        competes(
          p,
          (id) => day(byId.get(id).startTime) === day(activity.startTime),
        );
    }
    const finished = rounds
      .filter(
        (a) => !a.activityCode.startsWith('other') && eventOf(a) !== event,
      )
      .filter((a) => Date.parse(a.endTime) <= Date.parse(activity.startTime))
      .sort((a, b) => Date.parse(b.endTime) - Date.parse(a.endTime));
    const recent = [...new Set(finished.map(eventOf))].slice(0, source.count);
    return (p) =>
      !inRound.has(p) &&
      competes(p, (id) => recent.includes(eventOf(roundOf.get(id))));
  }

  for (const group of groups) {
    const need = { ...cmd.need };
    for (const source of sources) {
      const match = matcher(source, group);
      const pool = wcif.persons
        .filter(
          (p) => !excluded.has(p) && match(p) && isFree(p, group.activity),
        )
        .sort((a, b) => load(a) - load(b));
      for (const p of pool) {
        // scramblers are filled first, as fewer people can do it
        const role = [...roles]
          .sort((a, b) => (b === 'scramblers') - (a === 'scramblers'))
          .find((r) => need[r] > 0 && (r !== 'scramblers' || canScramble(p)));
        if (!role) continue;
        p.assignments.push({
          activityId: group.activity.id,
          assignmentCode: CODES[role] ?? role,
          stationNumber: null,
        });
        need[role]--;
      }
    }
    const short = roles
      .filter((r) => need[r] > 0)
      .map((r) => `${need[r]} ${r}`);
    if (short.length)
      warnings.add(`${group.activity.name} is short ${short.join(', ')}`);
  }
  return [...warnings];
}
