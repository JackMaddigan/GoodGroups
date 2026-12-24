// Turns the line tree into plain command objects. Never touches the WCIF.

const fail = (node, message) => {
  throw new Error(`Line ${node.line}: ${message} ("${node.text}")`);
};

const list = (text) =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const words = (text) => text.split(/[\s,]+/).filter(Boolean);
const ROUND = /^\w+-r\d+$/;
const ROLES = ['scramblers', 'judges', 'runners', 'data'];

// Removes an optional ending such as "on Black" from the end of a line
function peel(text, word) {
  const match = text.match(new RegExp(`^(.*?)(?:^| )${word} (.+)$`));
  return match ? [match[1], match[2]] : [text, undefined];
}

// Match each child against the rules allowed under its parent
function apply(nodes, rules, context) {
  for (const node of nodes) {
    const rule = rules.find(([regex]) => regex.test(node.text));
    if (!rule) fail(node, "don't understand this here");
    const [regex, handler] = rule;
    handler(node, node.text.match(regex).slice(1), context);
  }
}

const noChildren = (node) => {
  if (node.children.length)
    fail(node.children[0], 'nothing can be indented here');
};

const roomRules = [
  [
    /^stages (.+)$/,
    (node, [names], room) => {
      noChildren(node);
      if (room.stages.length) fail(node, 'stages already set for this room');
      room.stages = list(names);
    },
  ],
];

const staffRules = [
  [
    /^from previous group$/,
    (node, _, cmd) => {
      noChildren(node);
      cmd.sources.push({ type: 'previousGroup' });
    },
  ],
  [
    /^from last (\d+) events?$/,
    (node, [count], cmd) => {
      noChildren(node);
      cmd.sources.push({ type: 'lastEvents', count: Number(count) });
    },
  ],
  [
    /^from today$/,
    (node, _, cmd) => {
      noChildren(node);
      cmd.sources.push({ type: 'today' });
    },
  ],
  [
    /^from team (.+)$/,
    (node, [name], cmd) => {
      noChildren(node);
      cmd.sources.push({ type: 'team', name });
    },
  ],
  [
    /^not from newcomers$/,
    (node, _, cmd) => {
      noChildren(node);
      cmd.excludeTeams.push('newcomers');
    },
  ],
  [
    /^not from team (.+)$/,
    (node, [name], cmd) => {
      noChildren(node);
      cmd.excludeTeams.push(name);
    },
  ],
  [
    /^not from (\w+-r\d+)$/,
    (node, [round], cmd) => {
      noChildren(node);
      cmd.exclude.push(round);
    },
  ],
  [
    /^scramblers(?: (\w+))? under ([\d.]+)s?$/,
    (node, [event, seconds], cmd) => {
      noChildren(node);
      cmd.scramblerLimit = {
        event: event ?? cmd.round.split('-')[0],
        seconds: Number(seconds),
      };
    },
  ],
];

const roundRules = [
  [
    /^assign(?: (.+))?$/,
    (node, [args = ''], { round, result }) => {
      noChildren(node);
      let rest = args;
      let on, order, as, groups, limit;
      [rest, on] = peel(rest, 'on');
      [rest, limit] = peel(rest, 'limit');
      [rest, order = 'random'] = peel(rest, 'order');
      [rest, as = 'competitor'] = peel(rest, 'as');
      [rest, groups] = peel(rest, 'to groups?');
      if (!['balanced', 'fastest', 'slowest', 'random'].includes(order)) {
        fail(node, `unknown order "${order}"`);
      }
      const role = /^(judge|scrambler|runner)$/.test(as) ? `${as}s` : as;
      if (
        !['competitor', ...ROLES].includes(role) &&
        !/^staff-[\w-]+$/.test(role)
      ) {
        fail(node, `unknown role "${as}"`);
      }

      // Comma separated: rounds, "team <name>", or a person's name or WCA ID
      const from = [];
      const teams = [];
      const people = [];
      const seeds = [];
      const fromGroups = [];
      for (const item of list(rest)) {
        const seed = item.match(
          /^(?:(top|bottom) (\d+)|seeds (\d+)-(\d+))( by pr)?$/,
        );
        // e.g. 777-r1-g1, 777-r1-g1/Black or 777-r1-g1/Side Hall/Black
        const source = item.match(/^(\w+-r\d+)-g(\d+)(?:\/(.+))?$/);
        if (source) {
          const [, sourceRound, group, path] = source;
          const parts = path ? path.split('/').map((s) => s.trim()) : [];
          if (parts.length > 2) fail(node, 'write it as 777-r1-g1/Room/Stage');
          const stage = parts.pop();
          fromGroups.push({
            round: sourceRound,
            group: Number(group),
            stage,
            room: parts[0],
          });
        } else if (seed) {
          const [, end, count, first, last, byPr] = seed;
          const range = {
            first: Number(first ?? 1),
            last: Number(last ?? count),
          };
          if (range.first < 1 || range.last < range.first)
            fail(node, 'bad seed range');
          seeds.push({
            ...range,
            fromEnd: end === 'bottom',
            byPr: Boolean(byPr),
          });
        } else if (item.split(/\s+/).every((word) => ROUND.test(word)))
          from.push(...item.split(/\s+/));
        else if (item.startsWith('team ')) teams.push(item.slice(5).trim());
        else people.push(item);
      }

      const max = limit?.match(/^([1-9]\d*)(?: (fastest|slowest|random))?$/);
      if (limit && !max)
        fail(node, 'write it as "limit 12" or "limit 12 fastest"');

      const numbers = groups && words(groups).map(Number);
      if (numbers?.some((n) => !Number.isInteger(n) || n < 1)) {
        fail(node, 'groups must be numbers');
      }
      result.commands.push({
        type: 'assign',
        line: node.line,
        ...round,
        order,
        as: role,
        ...(from.length && { from }),
        ...(teams.length && { teams }),
        ...(people.length && { people }),
        ...(seeds.length && { seeds }),
        ...(fromGroups.length && { fromGroups }),
        ...(max && {
          limit: { count: Number(max[1]), mode: max[2] ?? 'random' },
        }),
        ...(numbers && { groups: numbers }),
        ...(on && { on: list(on) }),
      });
    },
  ],
  [
    /^clear (groups|assignments)(?: on (.+))?$/,
    (node, [what, on], { round, result }) => {
      noChildren(node);
      result.commands.push({
        type: 'clear',
        line: node.line,
        ...round,
        what,
        ...(on && { on: list(on) }),
      });
    },
  ],
  [
    /^staff (.+)$/,
    (node, [args], { round, result }) => {
      let rest = args;
      let on;
      [rest, on] = peel(rest, 'on');
      if (!/^\d+ [\w-]+(,? \d+ [\w-]+)*$/.test(rest))
        fail(node, "can't read the staff counts");
      const need = {};
      for (const [, count, role] of rest.matchAll(/(\d+) ([\w-]+)/g)) {
        // Custom codes need the "staff-" prefix, so that typos are still caught
        if (!ROLES.includes(role) && !/^staff-[\w-]+$/.test(role)) {
          fail(
            node,
            `unknown role "${role}", custom codes start with "staff-"`,
          );
        }
        need[role] = Number(count);
      }
      const cmd = {
        type: 'staff',
        line: node.line,
        ...round,
        need,
        sources: [],
        exclude: [],
        excludeTeams: [],
        ...(on && { on: list(on) }),
      };
      apply(node.children, staffRules, cmd);
      result.commands.push(cmd);
    },
  ],
  [
    /^stations (seeded|reversed|random)$/,
    (node, [order], { round, result }) => {
      noChildren(node);
      result.commands.push({
        type: 'stations',
        line: node.line,
        ...round,
        order,
      });
    },
  ],
  [
    /^make (\d+) groups?(?: on (.+))?$/,
    (node, [count, on], { round, result }) => {
      noChildren(node);
      if (Number(count) < 1) fail(node, 'need at least 1 group');
      result.commands.push({
        type: 'make',
        line: node.line,
        ...round,
        count: Number(count),
        ...(on && { on: list(on) }),
      });
    },
  ],
];

const topRules = [
  [
    /^competition (\w+)$/,
    (node, [id], result) => {
      noChildren(node);
      if (result.competition) fail(node, 'competition set twice');
      result.competition = id;
    },
  ],
  [
    /^team (.+?): (.+)$/,
    (node, [name, members], result) => {
      noChildren(node);
      if (name === 'newcomers') fail(node, '"newcomers" is built in');
      if (result.teams[name]) fail(node, 'team defined twice');
      result.teams[name] = list(members);
    },
  ],
  [
    /^room (.+)$/,
    (node, [name], result) => {
      if (result.rooms.some((r) => r.name === name))
        fail(node, 'room defined twice');
      const room = { line: node.line, name, stages: [] };
      result.rooms.push(room);
      apply(node.children, roomRules, room);
    },
  ],
  [
    /^round (.+)$/,
    (node, [rest], result) => {
      let on, rooms;
      [rest, on] = peel(rest, 'on');
      [rest, rooms] = peel(rest, 'in');
      on &&= list(on);
      rooms &&= list(rooms);
      if (!ROUND.test(rest)) fail(node, `"${rest}" isn't a round like 333-r1`);
      if (!node.children.length) fail(node, 'indent commands under the round');

      const round = {
        round: rest,
        ...(rooms && { in: rooms }),
        ...(on && { on }),
      };
      apply(node.children, roundRules, { round, result });
    },
  ],
];

export function parseCommands(tree) {
  const result = { rooms: [], teams: {}, commands: [] };
  apply(tree, topRules, result);
  return result;
}
