import { deleteAssignments } from '../wcif.js';
import { targets } from './make.js';

// "clear groups" removes groups and their assignments.
// "clear assignments" keeps the groups.
export function clear(wcif, roomDefs, cmd) {
  const ids = [];
  for (const { activities, stages } of targets(wcif, roomDefs, cmd)) {
    for (const activity of activities) {
      const selected = activity.childActivities.filter(
        (g) =>
          !cmd.on ||
          stages.some((s) => g.name.startsWith(`${activity.name}, ${s} `)),
      );
      ids.push(...selected.map((g) => g.id));
      if (!cmd.on) ids.push(activity.id); // assignments to the round itself
      if (cmd.what === 'groups') {
        activity.childActivities = activity.childActivities.filter(
          (g) => !selected.includes(g),
        );
      }
    }
  }
  deleteAssignments(wcif, ids);
  return [];
}
