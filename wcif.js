// Lookups and edits on a WCIF object

export const allRooms = (wcif) =>
  wcif.schedule.venues.flatMap((v) =>
    v.rooms.map((room) => ({ room, timeZone: v.timezone })),
  );

export function maxActivityId(wcif) {
  const getIds = (a) => [a.id, ...a.childActivities.flatMap(getIds)];
  return Math.max(
    0,
    ...allRooms(wcif)
      .flatMap(({ room }) => room.activities)
      .flatMap(getIds),
  );
}

export function deleteAssignments(wcif, activityIds) {
  const ids = new Set(activityIds);
  for (const p of wcif.persons) {
    p.assignments = (p.assignments ?? []).filter((a) => !ids.has(a.activityId));
  }
}

// WCIF-style timestamp, rounded to the second
export const toTime = (ms) =>
  new Date(Math.round(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

// Role names used in scripts, and their WCIF codes. Other codes are used as typed.
export const CODES = {
  competitor: 'competitor',
  scramblers: 'staff-scrambler',
  judges: 'staff-judge',
  runners: 'staff-runner',
  data: 'staff-dataentry',
};

// Finds a person by WCA ID or full name
export function findPerson(wcif, text) {
  const matches = wcif.persons.filter(
    (p) => p.wcaId === text || p.name.toLowerCase() === text.toLowerCase(),
  );
  if (matches.length > 1)
    throw new Error(`more than one "${text}", use their WCA ID`);
  return matches[0];
}

export function teamMembers(wcif, teams, name, warnings) {
  // Built in: competitors without a WCA ID
  if (name === 'newcomers') {
    return wcif.persons.filter(
      (p) =>
        !p.wcaId &&
        p.registration?.status === 'accepted' &&
        p.registration.isCompeting !== false,
    );
  }
  if (!teams[name]) throw new Error(`there's no team "${name}"`);
  return teams[name].flatMap((member) => {
    const person = findPerson(wcif, member);
    if (!person) warnings.add(`nobody matches "${member}" in team ${name}`);
    return person ? [person] : [];
  });
}
