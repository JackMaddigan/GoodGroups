import { allRooms } from '../wcif.js';
import { targets } from './make.js';

const registeredFor = (p, event) =>
  p.registration?.status === 'accepted' &&
  p.registration.isCompeting !== false &&
  p.registration.eventIds.includes(event);

// Who is in a round. Once it's opened, its results list everyone in it
// (with no times yet). Before that, only round 1 is known, from registrations.
export function peopleIn(wcif, roundId) {
  const [event, number] = roundId.split('-r');
  const round = wcif.events
    ?.find((e) => e.id === event)
    ?.rounds.find((r) => r.id === roundId);
  if (!round) throw new Error(`there's no round ${roundId}`);

  if (round.results?.length) {
    const ids = new Set(round.results.map((r) => r.personId));
    return wcif.persons.filter((p) => ids.has(p.registrantId));
  }
  if (number !== '1') {
    throw new Error(`${roundId} has no competitors yet, has it been opened?`);
  }
  return wcif.persons.filter((p) => registeredFor(p, event));
}

// Events ranked by single rather than average
export const BY_SINGLE = ['333bf', '444bf', '555bf', '333mbf'];

// Returns a sort function, fastest first. Round 1 uses personal bests,
// later rounds use the previous round's results.
export function bySpeed(wcif, roundId) {
  const [event, number] = roundId.split('-r');
  const single = BY_SINGLE.includes(event);
  const valid = (n) => (n > 0 ? n : Infinity); // DNF, DNS and missing go last

  let keyFor;
  if (number === '1') {
    const pb = (p, type) =>
      p.personalBests?.find((b) => b.eventId === event && b.type === type)
        ?.best;
    keyFor = (p) => [pb(p, single ? 'single' : 'average'), pb(p, 'single')];
  } else {
    const previousId = `${event}-r${number - 1}`;
    const results = wcif.events
      .find((e) => e.id === event)
      .rounds.find((r) => r.id === previousId)?.results;
    const byPerson = new Map(results?.map((r) => [r.personId, r]));
    keyFor = (p) => {
      const r = byPerson.get(p.registrantId);
      return [single ? r?.best : r?.average, r?.best];
    };
  }

  // The second value (single) separates people without an average
  return (a, b) => {
    const [x, y] = [keyFor(a).map(valid), keyFor(b).map(valid)];
    if (x[0] !== y[0]) return x[0] < y[0] ? -1 : 1;
    if (x[1] !== y[1]) return x[1] < y[1] ? -1 : 1;
    return 0;
  };
}

const overlaps = (a, b) =>
  Date.parse(a.startTime) < Date.parse(b.endTime) &&
  Date.parse(b.startTime) < Date.parse(a.endTime);

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function assign(wcif, roomDefs, cmd) {
  const event = cmd.round.split('-')[0];

  // One slot per group and stage
  const slots = targets(wcif, roomDefs, cmd)
    .flatMap(({ activities, stages }) =>
      activities.flatMap((a) =>
        a.childActivities.filter(
          (g) =>
            !cmd.on ||
            stages.some((s) => g.name.startsWith(`${a.name}, ${s} `)),
        ),
      ),
    )
    .map((activity) => ({
      activity,
      group: Number(activity.activityCode.match(/-g(\d+)/)[1]),
    }))
    .filter((s) => !cmd.groups || cmd.groups.includes(s.group))
    .sort((a, b) => a.group - b.group);
  if (!slots.length)
    throw new Error('no groups to assign to, is "make" missing?');
  for (const n of cmd.groups ?? []) {
    if (!slots.some((s) => s.group === n))
      throw new Error(`there's no group ${n}`);
  }

  const everyone = peopleIn(wcif, cmd.round).sort(bySpeed(wcif, cmd.round));
  const rank = new Map(everyone.map((p, i) => [p, i]));

  // Count who is already in each slot, and who is already in this round
  const roundIds = new Set(
    allRooms(wcif)
      .flatMap(({ room }) => room.activities)
      .filter((a) => a.activityCode === cmd.round)
      .flatMap((a) => a.childActivities.map((g) => g.id)),
  );
  const competing = (p) =>
    (p.assignments ?? []).filter((a) => a.assignmentCode === 'competitor');
  const placed = new Set();
  for (const slot of slots) {
    slot.count = 0;
    slot.rankSum = 0;
  }
  for (const p of everyone) {
    for (const a of competing(p)) {
      if (roundIds.has(a.activityId)) placed.add(p);
      const slot = slots.find((s) => s.activity.id === a.activityId);
      if (slot) {
        slot.count++;
        slot.rankSum += rank.get(p);
      }
    }
  }

  const from = cmd.from && new Set(cmd.from.flatMap((r) => peopleIn(wcif, r)));
  const people = everyone.filter(
    (p) => !placed.has(p) && (!from || from.has(p)),
  );

  // Times each person is already competing elsewhere
  const activityById = new Map();
  const index = (a) => {
    activityById.set(a.id, a);
    a.childActivities.forEach(index);
  };
  allRooms(wcif)
    .flatMap(({ room }) => room.activities)
    .forEach(index);
  const isFree = (p, slot) =>
    !competing(p).some((a) => {
      const other = activityById.get(a.activityId);
      return other && overlaps(other, slot.activity);
    });

  // For fastest/slowest: how many each slot should get to even out the sizes
  const ordered = cmd.order === 'fastest' || cmd.order === 'slowest';
  if (ordered) {
    const sizes = slots.map((s) => ({ slot: s, size: s.count }));
    slots.forEach((s) => (s.quota = 0));
    for (let i = 0; i < people.length; i++) {
      const smallest = sizes.reduce((a, b) => (b.size < a.size ? b : a));
      smallest.size++;
      smallest.slot.quota++;
    }
  }
  if (cmd.order === 'slowest') people.reverse();
  if (cmd.order === 'random') shuffle(people);

  const warnings = [];
  if (from && !everyone.some((p) => from.has(p))) {
    warnings.push(`nobody from ${cmd.from.join(', ')} is in ${cmd.round}`);
  }
  for (const p of people) {
    const free = slots.filter((s) => isFree(p, s));
    if (!free.length) {
      warnings.push(`no free group for ${p.name}`);
      continue;
    }
    let slot;
    if (ordered) {
      // earliest group with space, then the emptier stage within it
      const open = free.filter((s) => s.quota > 0);
      const pool = open.length ? open : free;
      slot = pool
        .filter((s) => s.group === pool[0].group)
        .reduce((a, b) => (b.quota > a.quota ? b : a));
      slot.quota--;
    } else {
      // smallest slot; on a tie, balanced gives it to the one with the faster people
      const min = Math.min(...free.map((s) => s.count));
      const tied = free.filter((s) => s.count === min);
      slot =
        cmd.order === 'random'
          ? shuffle(tied)[0]
          : tied.reduce((a, b) => (b.rankSum < a.rankSum ? b : a));
    }
    slot.count++;
    slot.rankSum += rank.get(p);
    p.assignments ??= [];
    p.assignments.push({
      activityId: slot.activity.id,
      assignmentCode: 'competitor',
      stationNumber: null,
    });
  }
  return warnings;
}
