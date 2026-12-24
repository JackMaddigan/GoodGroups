import { allRooms, CODES, teamMembers } from '../wcif.js';
import { targets } from './make.js';
import { peopleIn, BY_SINGLE } from './assign.js';

// Scrambler score weights: how much past scrambling and overall load count
// against being faster than the rest of the round
const SCRAMBLE_WEIGHT = 0.5;
const LOAD_WEIGHT = 0.25;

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
  // Staff jobs per competing job: the lowest gets picked first. On a tie,
  // whoever competes more goes first.
  const jobs = (p, test) =>
    p.assignments.filter((a) => test(a.assignmentCode)).length;
  const staffed = (p) => jobs(p, (code) => code.startsWith('staff-'));
  const competed = (p) => jobs(p, (code) => code === 'competitor');
  const ratio = (p) => staffed(p) / Math.max(competed(p), 1);
  const fairness = (a, b) => ratio(a) - ratio(b) || competed(b) - competed(a);

  const excluded = new Set([
    ...cmd.exclude.flatMap((r) => peopleIn(wcif, r)),
    ...cmd.excludeTeams.flatMap((name) =>
      teamMembers(wcif, teams, name, warnings),
    ),
  ]);
  const inRound = new Set(peopleIn(wcif, cmd.round));

  const limit = cmd.scramblerLimit;
  const speedEvent = limit?.event ?? event;
  const timeOf = (p) => {
    const type = BY_SINGLE.includes(speedEvent) ? 'single' : 'average';
    const pb = p.personalBests?.find(
      (b) => b.eventId === speedEvent && b.type === type,
    );
    const best = pb?.value ?? pb?.best;
    return best > 0 ? best : undefined;
  };
  const canScramble = (p) => !limit || timeOf(p) < limit.seconds * 100;

  const times = [...inRound]
    .map(timeOf)
    .filter(Boolean)
    .sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)];
  // Higher is better: fast for this round, without having scrambled much
  const scramblerScore = (p) => {
    const time = timeOf(p);
    const skill = time && median ? Math.max((median - time) / median, -1) : -1;
    const scrambled = jobs(p, (code) => code === 'staff-scrambler');
    const judged = jobs(p, (code) => code === 'staff-judge');
    return (
      skill -
      SCRAMBLE_WEIGHT * (scrambled / (scrambled + judged + 1)) -
      LOAD_WEIGHT * Math.min(ratio(p), 2)
    );
  };

  // Returns a test for whether a person can come from this source
  function matcher(source, { activity, room, timeZone }) {
    if (source.type === 'team') {
      const members = new Set(teamMembers(wcif, teams, source.name, warnings));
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
        .sort(fairness);
      const give = (p, role) => {
        p.assignments.push({
          activityId: group.activity.id,
          assignmentCode: CODES[role] ?? role,
          stationNumber: null,
        });
        need[role]--;
      };
      // scramblers are chosen first, as fewer people can do it
      const scramblers = pool
        .filter(canScramble)
        .map((p) => ({ p, score: scramblerScore(p) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, need.scramblers ?? 0)
        .map(({ p }) => p);
      scramblers.forEach((p) => give(p, 'scramblers'));
      for (const p of pool) {
        if (scramblers.includes(p)) continue;
        const role = roles.find((r) => r !== 'scramblers' && need[r] > 0);
        if (role) give(p, role);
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
