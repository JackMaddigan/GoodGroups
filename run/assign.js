import { allRooms, CODES, findPerson, teamMembers } from '../wcif.js';
import { targets } from './make.js';

// People already placed by name or team in this run, per copy of the WCIF
const pins = new WeakMap();

const registeredFor = (p, event) =>
  p.registration?.status === 'accepted' &&
  p.registration.isCompeting !== false &&
  p.registration.eventIds.includes(event);

const findRound = (wcif, roundId) =>
  wcif.events
    ?.find((e) => e.id === roundId.split('-r')[0])
    ?.rounds.find((r) => r.id === roundId);

// Who is in a round. Once it's opened, its results list everyone in it (with no
// times yet). Before that, it's only known for rounds filled from registrations:
// round 1, and the second round of a dual round.
export function peopleIn(wcif, roundId) {
  const [event, number] = roundId.split('-r');
  const round = findRound(wcif, roundId);
  if (!round) throw new Error(`there's no round ${roundId}`);

  if (round.results?.length) {
    const ids = new Set(round.results.map((r) => r.personId));
    return wcif.persons.filter((p) => ids.has(p.registrantId));
  }
  const source = round.participationRuleset?.participationSource?.type;
  if (number !== '1' && source !== 'registrations') {
    throw new Error(`${roundId} has no competitors yet, has it been opened?`);
  }
  return wcif.persons.filter((p) => registeredFor(p, event));
}

function competitorsInGroup(wcif, { round, group, stage, room }) {
  const code = `${round}-g${group}`;
  const ids = new Set(
    allRooms(wcif)
      .filter((r) => !room || r.room.name === room)
      .flatMap((r) => r.room.activities)
      .flatMap((a) => a.childActivities)
      .filter((g) => g.activityCode === code)
      .filter((g) => !stage || g.name.endsWith(`, ${stage} ${group}`))
      .map((g) => g.id),
  );
  if (!ids.size) {
    const where = [room, stage].filter(Boolean).join(', ');
    throw new Error(`there's no group ${code}${where ? ` in ${where}` : ''}`);
  }
  return wcif.persons.filter((p) =>
    p.assignments?.some(
      (a) => a.assignmentCode === 'competitor' && ids.has(a.activityId),
    ),
  );
}

// Events ranked by single rather than average
export const BY_SINGLE = ['333bf', '444bf', '555bf', '333mbf'];

// Returns a sort function, fastest first. Later rounds use results from the
// round(s) they are filled from. Round 1, or no results yet, uses personal bests.
export function bySpeed(wcif, roundId, pbOnly = false) {
  const [event, number] = roundId.split('-r');
  const single = BY_SINGLE.includes(event);
  const valid = (n) => (n > 0 ? n : Infinity); // DNF, DNS and missing go last
  const compareKeys = (x, y) =>
    x[0] !== y[0]
      ? x[0] < y[0]
        ? -1
        : 1
      : x[1] !== y[1]
        ? x[1] < y[1]
          ? -1
          : 1
        : 0;

  const pb = (p, type) => {
    const found = p.personalBests?.find(
      (b) => b.eventId === event && b.type === type,
    );
    return found?.value ?? found?.best; // "value" in WCIF 2, "best" before
  };
  let keyFor = (p) =>
    [pb(p, single ? 'single' : 'average'), pb(p, 'single')].map(valid);

  if (!pbOnly && number !== '1') {
    const source = findRound(wcif, roundId)?.participationRuleset
      ?.participationSource;
    const ids =
      source?.type === 'linkedRounds'
        ? source.roundIds
        : source?.type === 'round'
          ? [source.roundId]
          : [`${event}-r${number - 1}`];
    const byPerson = new Map(); // best key across those rounds
    for (const id of ids) {
      for (const r of findRound(wcif, id)?.results ?? []) {
        const key = [single ? r.best : r.average, r.best].map(valid);
        const old = byPerson.get(r.personId);
        if (!old || compareKeys(key, old) < 0) byPerson.set(r.personId, key);
      }
    }
    if ([...byPerson.values()].some((key) => key[1] < Infinity)) {
      keyFor = (p) => byPerson.get(p.registrantId) ?? [Infinity, Infinity];
    }
  }

  // The second value (single) separates people without an average
  return (a, b) => compareKeys(keyFor(a), keyFor(b));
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

export function assign(wcif, roomDefs, cmd, teams) {
  const notes = new Set();
  if (!pins.has(wcif)) pins.set(wcif, new Set());
  const pinned = pins.get(wcif);
  const pinKey = (p) => `${cmd.round}:${p.registrantId}`;
  // People listed by name, WCA ID or team
  const named = new Set([
    ...(cmd.people ?? []).map((text) => {
      const person = findPerson(wcif, text);
      if (!person) throw new Error(`nobody called "${text}"`);
      return person;
    }),
    ...(cmd.teams ?? []).flatMap((name) =>
      teamMembers(wcif, teams, name, notes),
    ),
  ]);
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

  // Seeds are positions in the round, 1 being the fastest
  const byName = new Set(
    (cmd.people ?? []).map((text) => findPerson(wcif, text)),
  );
  for (const { first, last, fromEnd, byPr } of cmd.seeds ?? []) {
    const seeded = byPr
      ? [...everyone].sort(bySpeed(wcif, cmd.round, true))
      : everyone;
    const chosen = fromEnd
      ? seeded.slice(-last)
      : seeded.slice(first - 1, last);
    chosen.forEach((p) => named.add(p));
  }

  // Competitors in particular groups of another round. Those not in this round
  // are skipped without a warning.
  const fromGroups = new Set();
  for (const source of cmd.fromGroups ?? []) {
    const found = competitorsInGroup(wcif, source);
    if (!found.length) {
      notes.add(
        `nobody is competing in ${source.round}-g${source.group}${source.stage ? ` on ${source.stage}` : ''}`,
      );
    }
    for (const p of found) {
      if (!named.has(p)) fromGroups.add(p);
    }
  }
  fromGroups.forEach((p) => named.add(p));

  // "limit" keeps only some of a list that is in speed order
  const pick = (list) => {
    if (!cmd.limit) return [...list];
    const { count, mode } = cmd.limit;
    if (mode === 'fastest') return list.slice(0, count);
    if (mode === 'slowest') return list.slice(-count);
    return shuffle([...list])
      .slice(0, count)
      .sort((a, b) => rank.get(a) - rank.get(b));
  };

  const from = cmd.from && new Set(cmd.from.flatMap((r) => peopleIn(wcif, r)));

  if (cmd.as !== 'competitor') {
    const staffers = [...new Set([...named, ...(from ?? [])])].sort(
      (a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity),
    );
    if (!staffers.length) throw new Error('say who to assign as staff');
    return [
      ...notes,
      ...assignStaff(wcif, slots, pick(staffers), CODES[cmd.as] ?? cmd.as),
    ];
  }

  // Who is already in this round
  const roundIds = new Set(
    allRooms(wcif)
      .flatMap(({ room }) => room.activities)
      .filter((a) => a.activityCode === cmd.round)
      .flatMap((a) => a.childActivities.map((g) => g.id)),
  );
  const competing = (p) =>
    (p.assignments ?? []).filter((a) => a.assignmentCode === 'competitor');
  const inThisRound = (p) =>
    competing(p).some((a) => roundIds.has(a.activityId));

  for (const p of named) {
    if (!rank.has(p) && !fromGroups.has(p))
      notes.add(`${p.name} isn't in ${cmd.round}`);
  }
  const anyone =
    !from && !cmd.people && !cmd.teams && !cmd.seeds && !cmd.fromGroups;
  // Placed people are only moved if listed. A team or seed range doesn't move
  // someone an earlier line already put somewhere by name, team or seed.
  const people = pick(
    everyone.filter((p) => {
      if (!(anyone || named.has(p) || from?.has(p))) return false;
      if (!inThisRound(p)) return true;
      return named.has(p) && (byName.has(p) || !pinned.has(pinKey(p)));
    }),
  );
  for (const p of people) {
    p.assignments = (p.assignments ?? []).filter(
      (a) => !(a.assignmentCode === 'competitor' && roundIds.has(a.activityId)),
    );
  }

  for (const slot of slots) slot.count = 0;
  for (const p of everyone) {
    for (const a of competing(p)) {
      const slot = slots.find((s) => s.activity.id === a.activityId);
      if (slot) slot.count++;
    }
  }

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

  const warnings = [...notes];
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
      // the smallest slot. On a tie, balanced deals from the last group
      // backwards, visiting every group before moving to its next stage.
      const min = Math.min(...free.map((s) => s.count));
      const tied = free.filter((s) => s.count === min);
      const size = (group) =>
        slots
          .filter((s) => s.group === group)
          .reduce((sum, s) => sum + s.count, 0);
      slot =
        cmd.order === 'random'
          ? shuffle(tied)[0]
          : tied.sort(
              (a, b) => size(a.group) - size(b.group) || b.group - a.group,
            )[0];
    }
    slot.count++;
    p.assignments ??= [];
    p.assignments.push({
      activityId: slot.activity.id,
      assignmentCode: 'competitor',
      stationNumber: null,
    });
  }
  for (const p of people) if (named.has(p)) pinned.add(pinKey(p));

  // People this line placed automatically, who may be swapped around
  const movable = new Set(
    people.filter((p) => !named.has(p) && !pinned.has(pinKey(p))),
  );
  return [...warnings, ...spreadDelegates(wcif, slots, movable, rank, isFree)];
}

// Manual staffing: every listed person gets the role in every selected group
function assignStaff(wcif, slots, people, code) {
  const byId = new Map();
  const index = (x) => {
    byId.set(x.id, x);
    x.childActivities.forEach(index);
  };
  allRooms(wcif)
    .flatMap(({ room }) => room.activities)
    .forEach(index);

  const warnings = [];
  for (const p of people) {
    for (const { activity } of slots) {
      p.assignments ??= [];
      const here = p.assignments.filter((x) => x.activityId === activity.id);
      if (here.some((x) => x.assignmentCode === 'competitor')) {
        warnings.push(
          `${p.name} competes in ${activity.name}, not added as staff`,
        );
        continue;
      }
      // replaces any other staff role they had in this group
      p.assignments = p.assignments.filter((x) => x.activityId !== activity.id);
      if (
        p.assignments.some(
          (x) =>
            byId.has(x.activityId) &&
            overlaps(byId.get(x.activityId), activity),
        )
      ) {
        warnings.push(`${p.name} is now double-booked during ${activity.name}`);
      }
      p.assignments.push({
        activityId: activity.id,
        assignmentCode: code,
        stationNumber: null,
      });
    }
  }
  return warnings;
}

// Keeps delegates from all competing at once, by swapping them into groups
// that have none. The slowest are moved first, so the fastest keep their group.
function spreadDelegates(wcif, slots, movable, rank, isFree) {
  const delegates = wcif.persons.filter((p) => p.roles?.includes('delegate'));
  if (delegates.length < 2) return [];

  const byId = new Map();
  const index = (x) => {
    byId.set(x.id, x);
    x.childActivities.forEach(index);
  };
  allRooms(wcif)
    .flatMap(({ room }) => room.activities)
    .forEach(index);

  const competingAt = (activity) =>
    delegates.filter((p) =>
      p.assignments?.some(
        (a) =>
          a.assignmentCode === 'competitor' &&
          byId.has(a.activityId) &&
          overlaps(byId.get(a.activityId), activity),
      ),
    ).length;
  const placeOf = (p) =>
    p.assignments.find(
      (a) =>
        a.assignmentCode === 'competitor' &&
        slots.some((s) => s.activity.id === a.activityId),
    );
  // Whether p could move from one place to another without a clash
  const canMove = (p, from, slot) => {
    const all = p.assignments;
    p.assignments = all.filter((a) => a !== from);
    const free = isFree(p, slot);
    p.assignments = all;
    return free;
  };

  const slowestFirst = delegates
    .filter((p) => movable.has(p))
    .sort((a, b) => rank.get(b) - rank.get(a));

  for (const delegate of slowestFirst) {
    const mine = placeOf(delegate);
    if (!mine) continue;
    const current = slots.find((s) => s.activity.id === mine.activityId);
    const targets = slots
      .filter(
        (s) => competingAt(s.activity) <= competingAt(current.activity) - 2,
      )
      .filter((s) => canMove(delegate, mine, s))
      .sort(
        (a, b) =>
          competingAt(a.activity) - competingAt(b.activity) ||
          Math.abs(a.group - current.group) - Math.abs(b.group - current.group),
      );
    const target = targets[0];
    if (!target) continue;

    // Swap with the closest non-delegate in speed, so group sizes stay the same
    const partner = [...movable]
      .filter((p) => !delegates.includes(p))
      .filter((p) => placeOf(p)?.activityId === target.activity.id)
      .filter((p) => canMove(p, placeOf(p), current))
      .sort(
        (a, b) =>
          Math.abs(rank.get(a) - rank.get(delegate)) -
          Math.abs(rank.get(b) - rank.get(delegate)),
      )[0];
    if (partner) placeOf(partner).activityId = current.activity.id;
    mine.activityId = target.activity.id;
  }

  return slots
    .filter((s) => competingAt(s.activity) === delegates.length)
    .map((s) => `every delegate is competing during ${s.activity.name}`);
}
