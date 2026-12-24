import { allRooms, maxActivityId, deleteAssignments, toTime } from '../wcif.js';

// The rooms (and their stages) that a command applies to
export function targets(wcif, roomDefs, cmd) {
  const scheduled = allRooms(wcif)
    .map(({ room }) => ({
      room,
      activities: room.activities.filter((a) => a.activityCode === cmd.round),
      stages: roomDefs.find((d) => d.name === room.name)?.stages ?? [],
    }))
    .filter((t) => t.activities.length);

  for (const name of cmd.in ?? []) {
    if (!scheduled.some((t) => t.room.name === name)) {
      throw new Error(`${cmd.round} isn't scheduled in "${name}"`);
    }
  }
  const chosen = scheduled.filter(
    (t) => !cmd.in || cmd.in.includes(t.room.name),
  );
  if (!chosen.length) throw new Error(`${cmd.round} isn't in the schedule`);
  if (!cmd.on) return chosen;

  for (const stage of cmd.on) {
    if (!chosen.some((t) => t.stages.includes(stage))) {
      throw new Error(`No room for ${cmd.round} has a stage "${stage}"`);
    }
  }
  return chosen
    .map((t) => ({
      ...t,
      stages: t.stages.filter((s) => cmd.on.includes(s)),
      keep: t.stages.filter((s) => !cmd.on.includes(s)),
    }))
    .filter((t) => t.stages.length);
}

export function make(wcif, roomDefs, cmd) {
  const chosen = targets(wcif, roomDefs, cmd);
  const activities = chosen.flatMap((t) => t.activities);
  const warnings = [];

  // Replace existing groups, keeping only those on stages excluded by "on"
  const removed = [];
  for (const { activities, keep = [] } of chosen) {
    for (const activity of activities) {
      const replace = (g) =>
        !keep.some((s) => g.name.startsWith(`${activity.name}, ${s} `));
      removed.push(
        ...activity.childActivities.filter(replace).map((g) => g.id),
      );
      activity.childActivities = activity.childActivities.filter(
        (g) => !replace(g),
      );
    }
  }
  const lost = wcif.persons
    .flatMap((p) => p.assignments ?? [])
    .filter((a) => removed.includes(a.activityId)).length;
  if (lost) warnings.push(`removed ${lost} assignment(s) from replaced groups`);

  // Divide the time from earliest start to latest end into equal intervals
  const start = Math.min(...activities.map((a) => Date.parse(a.startTime)));
  const end = Math.max(...activities.map((a) => Date.parse(a.endTime)));
  const duration = (end - start) / cmd.count;

  let nextId = maxActivityId(wcif) + 1;
  // Done after picking nextId so that old IDs aren't reused
  deleteAssignments(wcif, removed);

  for (let g = 1; g <= cmd.count; g++) {
    const startTime = toTime(start + (g - 1) * duration);
    const endTime = toTime(start + g * duration);
    let added = false;

    for (const { room, activities, stages } of chosen) {
      for (const activity of activities) {
        // The group must fit entirely within the scheduled time
        if (
          Date.parse(startTime) < Date.parse(activity.startTime) ||
          Date.parse(endTime) > Date.parse(activity.endTime)
        ) {
          continue;
        }
        added = true;
        for (const stage of stages.length ? stages : ['Group']) {
          activity.childActivities.push({
            id: nextId++,
            name: `${activity.name}, ${stage} ${g}`,
            activityCode: `${activity.activityCode}-g${g}`,
            startTime,
            endTime,
            childActivities: [],
            extensions: [],
          });
        }
      }
    }
    if (!added) throw new Error(`Group ${g} doesn't fit in any scheduled time`);
  }

  for (const { room, activities } of chosen) {
    const numbers = new Set(
      activities.flatMap((a) => a.childActivities.map((g) => g.activityCode)),
    );
    if (numbers.size < cmd.count) {
      warnings.push(
        `${room.name} only has ${numbers.size} of ${cmd.count} groups`,
      );
    }
  }
  return warnings;
}
