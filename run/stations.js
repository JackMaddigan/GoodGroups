import { targets } from './make.js';
import { bySpeed } from './assign.js';

// Numbers competitors from 1 in each group (and so on each stage).
// seeded: fastest is station 1. reversed: slowest is station 1.
export function stations(wcif, roomDefs, cmd) {
  const groups = targets(wcif, roomDefs, cmd).flatMap(
    ({ activities, stages }) =>
      activities.flatMap((a) =>
        a.childActivities.filter(
          (g) =>
            !cmd.on ||
            stages.some((s) => g.name.startsWith(`${a.name}, ${s} `)),
        ),
      ),
  );
  if (!groups.length)
    throw new Error('no groups to number, is "make" missing?');

  const compare = bySpeed(wcif, cmd.round);
  const warnings = [];

  for (const group of groups) {
    const competitors = [];
    for (const person of wcif.persons) {
      const assignment = person.assignments?.find(
        (a) => a.activityId === group.id && a.assignmentCode === 'competitor',
      );
      if (assignment) competitors.push({ person, assignment });
    }
    if (!competitors.length) {
      warnings.push(`nobody is competing in ${group.name}`);
      continue;
    }

    if (cmd.order === 'random') {
      for (let i = competitors.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [competitors[i], competitors[j]] = [competitors[j], competitors[i]];
      }
    } else {
      competitors.sort((a, b) => compare(a.person, b.person));
      if (cmd.order === 'reversed') competitors.reverse();
    }

    competitors.forEach(
      ({ assignment }, i) => (assignment.stationNumber = i + 1),
    );
  }
  return warnings;
}
