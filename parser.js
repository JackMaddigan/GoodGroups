import fs from 'fs';

const args = process.argv.slice(2);
const codePath = args[0];
const wcifPath = args[1] ?? 'working.json';

let wcif = JSON.parse(fs.readFileSync(wcifPath, 'utf-8'));

const state = {
  rooms: new Map(), // room ID -> stage names
  activityCode: null,
};

// Helpers
function selectedRooms() {
  return wcif.schedule.venues
    .flatMap((v) => v.rooms)
    .filter((r) => state.rooms.has(r.id));
}

function deleteAssignments(activityIds, assignmentCodes = []) {
  for (const p of wcif.persons) {
    p.assignments = p.assignments.filter(
      (a) =>
        !(
          activityIds.includes(a.activityId) &&
          (!assignmentCodes.length ||
            assignmentCodes.includes(a.assignmentCode))
        ),
    );
  }
}

// Get e.g. all the 333-r1 activities across the selected rooms
function selectedActivities() {
  return selectedRooms().flatMap((r) =>
    r.activities.filter((a) => state.activityCode === a.activityCode),
  );
}

function maxActivityId() {
  const getIds = (a) => [a.id, ...a.childActivities.flatMap(getIds)];
  return Math.max(
    0,
    ...wcif.schedule.venues
      .flatMap((v) => v.rooms)
      .flatMap((r) => r.activities)
      .flatMap(getIds),
  );
}

// WCIF-style timestamp, rounded to the second
const toTime = (ms) =>
  new Date(Math.round(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

// Commands
function setStages(configs) {
  state.rooms = new Map(
    configs.map(({ venue, room, stages = [] }) => {
      const match = wcif.schedule.venues
        .find((v) => v.name === venue)
        ?.rooms.find((r) => r.name === room);
      if (!match) throw new Error(`Room not found: ${venue} / ${room}`);
      return [match.id, stages];
    }),
  );
}

function setGroups(count) {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('Group count must be a positive integer!');
  }
  const activities = selectedActivities();
  if (!activities.length) {
    throw new Error('No activities selected!');
  }
  if (activities.some((a) => a.childActivities.length)) {
    throw new Error('Groups already exist!');
  }

  // Find the earliest start and latest end, divide into "count" intervals
  const earliestStart = Math.min(
    ...activities.map((a) => Date.parse(a.startTime)),
  );
  const latestEnd = Math.max(...activities.map((a) => Date.parse(a.endTime)));
  const groupDuration = (latestEnd - earliestStart) / count;

  let nextId = maxActivityId() + 1;

  for (let g = 0; g < count; g++) {
    const startTime = toTime(earliestStart + g * groupDuration);
    const endTime = toTime(earliestStart + (g + 1) * groupDuration);

    for (const activity of activities) {
      // Skip if the group doesn't fit within this activity's scheduled time
      if (
        Date.parse(startTime) < Date.parse(activity.startTime) ||
        Date.parse(endTime) > Date.parse(activity.endTime)
      ) {
        continue;
      }

      const room = selectedRooms().find((r) => r.activities.includes(activity));
      const stages = state.rooms.get(room.id);
      const groupNames = stages.length
        ? stages.map((s) => `${activity.name}, ${s} ${g + 1}`)
        : [`${activity.name}, Group ${g + 1}`];

      for (const name of groupNames) {
        activity.childActivities.push({
          id: nextId++,
          name,
          activityCode: `${activity.activityCode}-g${g + 1}`,
          startTime,
          endTime,
          childActivities: [],
          // scrambleSetId: null,
          extensions: [],
        });
      }
    }
  }
}

function clearGroups() {
  // Get all activityIds before deleting so can remove assignments
  const activities = selectedActivities();
  const groupActivityIds = activities.flatMap((a) =>
    a.childActivities.map((g) => g.id),
  );
  deleteAssignments(groupActivityIds);
  for (const activity of activities) {
    activity.childActivities = [];
  }
}

const commands = {
  selectActivityCode: (code) => {
    state.activityCode = code;
  },
  setStages,
  setGroups,
  clearGroups,
};

function parseLine(line) {
  const match = line.match(/^(\w+)\((.*)\)$/s);
  if (!match) throw new Error(`Syntax error: ${line}`);
  const [, name, rawArgs] = match;
  if (!Object.hasOwn(commands, name)) {
    throw new Error(`Unknown command: ${name}`);
  }

  commands[name](...JSON.parse(`[${rawArgs}]`));
}

const statements = fs
  .readFileSync(codePath, 'utf-8')
  .split('\n')
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n')
  .split(/;\s*(?:\n|$)/)
  .map((s) => s.trim())
  .filter(Boolean);

statements.forEach(parseLine);
fs.writeFileSync(wcifPath, JSON.stringify(wcif, null, 2));
