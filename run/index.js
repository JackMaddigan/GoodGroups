import { allRooms } from '../wcif.js';
import { make } from './make.js';
import { assign } from './assign.js';
import { staff } from './staff.js';
import { stations } from './stations.js';
import { clear } from './clear.js';

const runners = { make, assign, staff, stations, clear };

// Runs every command on a copy, so a failure leaves nothing half done
export function run(original, { rooms, teams, commands }) {
  const wcif = structuredClone(original);
  const warnings = [];

  for (const def of rooms) {
    if (!allRooms(wcif).some(({ room }) => room.name === def.name)) {
      throw new Error(`Line ${def.line}: no room called "${def.name}"`);
    }
  }

  for (const cmd of commands) {
    const runner = runners[cmd.type];
    if (!runner) {
      warnings.push(
        `Line ${cmd.line}: skipped, "${cmd.type}" isn't written yet`,
      );
      continue;
    }
    try {
      for (const w of runner(wcif, rooms, cmd, teams)) {
        warnings.push(`Line ${cmd.line}: ${w}`);
      }
    } catch (e) {
      throw new Error(`Line ${cmd.line}: ${e.message}`, { cause: e });
    }
  }
  return { wcif, warnings };
}
