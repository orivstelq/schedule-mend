import { indexSchedule, parseSchedule, placementProblems, samePlacement, staticProblems, validateAssignments } from './model.js';

const emptyScore = [0, 0, 0, 0];
const maxBudget = 250_000;

function scorePlacement(event, placement) {
  const changed = Number(!samePlacement(event.placement, placement));
  if (placement === null) return [1, changed, 0, 0];
  const movement = event.placement === null ? 0 : Math.abs(event.placement.start - placement.start);
  const preferences = Number(event.preferredRoom !== null && placement.room !== event.preferredRoom) +
    Number(event.preferredStart !== null && placement.start !== event.preferredStart);
  return [0, changed, movement, preferences];
}

function add(a, b) {
  return a.map((part, i) => part + b[i]);
}

function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function byId(a, b) {
  return a.id < b.id ? -1 : Number(a.id > b.id);
}

function domains(model, event, requiredEventId) {
  const starts = event.allowedStarts ?? Array.from({ length: model.slots - event.duration + 1 }, (_, index) => index);
  const rooms = model.rooms.slice().sort(byId);
  const staff = event.staffOptions.slice().sort();
  const options = [];
  const reasons = new Set();
  if (!rooms.length) reasons.add('There are no rooms in the schedule.');
  if (!staff.length) reasons.add('There is no eligible staff member.');
  if (!starts.length) reasons.add('The event has no allowed start times.');
  for (const start of starts) {
    for (const room of rooms) {
      for (const person of staff) {
        const placement = { start, room: room.id, staff: person };
        const problems = staticProblems(model, event, placement);
        if (problems.length) {
          for (const problem of problems) if (reasons.size < 6) reasons.add(problem);
        } else {
          options.push({ placement, score: scorePlacement(event, placement) });
        }
      }
    }
  }
  if (event.id !== requiredEventId) options.push({ placement: null, score: scorePlacement(event, null) });
  options.sort((a, b) => compare(a.score, b.score));
  return { event, options, reasons: [...reasons] };
}

function occupancy(schedule) {
  const register = collection => new Map(collection.map(row => [row.id, new Uint16Array(schedule.slots)]));
  return { rooms: register(schedule.rooms), staff: register(schedule.staff), resources: register(schedule.resources) };
}

function fits(model, usage, event, placement) {
  if (placement === null) return true;
  const rooms = usage.rooms.get(placement.room);
  const staff = usage.staff.get(placement.staff);
  for (let slot = placement.start; slot < placement.start + event.duration; slot++) {
    if (rooms[slot] || staff[slot]) return false;
    for (const need of event.needs) {
      if (usage.resources.get(need.resource)[slot] + need.units > model.resourceById.get(need.resource).units) return false;
    }
  }
  return true;
}

function reserve(usage, event, placement, direction) {
  if (placement === null) return;
  const rooms = usage.rooms.get(placement.room);
  const staff = usage.staff.get(placement.staff);
  for (let slot = placement.start; slot < placement.start + event.duration; slot++) {
    rooms[slot] += direction;
    staff[slot] += direction;
    for (const need of event.needs) usage.resources.get(need.resource)[slot] += direction * need.units;
  }
}

export function summarize(schedule, assignments) {
  let score = emptyScore;
  for (const event of schedule.events) score = add(score, scorePlacement(event, assignments[event.id] ?? null));
  const [unassigned, changed, movement, missedPreferences] = score;
  return { unassigned, changed, movement, missedPreferences };
}

function explain(model, assignments, entries) {
  return entries.flatMap(({ event, options, reasons }) => {
    const before = event.placement;
    const after = assignments[event.id];
    if (after && samePlacement(before, after)) return [];
    if (after === null) {
      const choices = options.filter(option => option.placement !== null);
      if (!choices.length) return [{ event: event.id, reasons }];
      const blockers = new Set();
      for (const option of choices) {
        for (const problem of placementProblems(model, event, option.placement, assignments)) {
          if (blockers.size < 6) blockers.add(problem);
        }
        if (blockers.size >= 6) break;
      }
      return [{
        event: event.id,
        reasons: blockers.size ? ['Example conflicts in the proposed schedule', ...blockers] :
          ['Search stopped before every usable placement could be evaluated.'],
      }];
    }
    const problems = before ? placementProblems(model, event, before, assignments) : [];
    return [{
      event: event.id,
      reasons: !before ? ['Added an assignment for a previously unassigned event.'] :
        problems.length ? problems : ['Selected as part of the proposed repair.'],
    }];
  });
}

export function verifyRepair(schedule, assignments, requiredEventId) {
  if (!assignments || (requiredEventId !== undefined && !assignments[requiredEventId]) ||
      schedule.events.some(event => assignments[event.id] === undefined) ||
      validateAssignments(schedule, assignments).length) {
    throw new Error('The repair failed independent schedule validation.');
  }
  return summarize(schedule, assignments);
}

export function repair(input, { budget = 100_000, requiredEventId } = {}) {
  if (!Number.isInteger(budget) || budget < 0 || budget > maxBudget) throw new Error('Search budget is outside the supported range.');
  const model = indexSchedule(parseSchedule(input));
  if (requiredEventId !== undefined && !model.events.some(event => event.id === requiredEventId)) {
    throw new Error('The required event is unknown.');
  }
  const assignment = Object.fromEntries(model.events.map(event => [event.id, event.locked ? event.placement : null]));
  const issues = validateAssignments(model, assignment);
  if (issues.length) return { status: 'infeasible', completePossible: false, assignments: null, issues, attempts: 0 };

  const usage = occupancy(model);
  let fixedScore = emptyScore;
  for (const event of model.events) {
    if (!event.locked) continue;
    reserve(usage, event, event.placement, 1);
    fixedScore = add(fixedScore, scorePlacement(event, event.placement));
  }

  const entries = model.events.filter(event => !event.locked).map(event => domains(model, event, requiredEventId))
    .sort((a, b) => a.options.length - b.options.length || byId(a.event, b.event));
  // Only locks occupy the schedule here. If they block every legal choice, no search can help.
  const required = entries.find(entry => entry.event.id === requiredEventId);
  if (required && !required.options.some(option => fits(model, usage, required.event, option.placement))) {
    const reasons = required.options.length ? ['Every eligible placement conflicts with a locked assignment.'] : required.reasons;
    return { status: 'infeasible', completePossible: false, assignments: null, attempts: 0,
      issues: reasons.map(message => ({ event: requiredEventId, message })) };
  }
  const lowerBound = Array(entries.length + 1);
  lowerBound[entries.length] = emptyScore;
  for (let i = entries.length - 1; i >= 0; i--) {
    lowerBound[i] = add(lowerBound[i + 1], entries[i].options[0].score);
  }

  let bestScore = fixedScore;
  for (const { event, options } of entries) {
    const bestOption = options.find(option => fits(model, usage, event, option.placement));
    // Earlier greedy choices can block the required event. Search without an incumbent.
    if (!bestOption) {
      bestScore = null;
      break;
    }
    assignment[event.id] = bestOption.placement;
    reserve(usage, event, bestOption.placement, 1);
    bestScore = add(bestScore, bestOption.score);
  }
  let best = bestScore && { ...assignment };
  for (const { event } of entries) {
    reserve(usage, event, assignment[event.id], -1);
    assignment[event.id] = null;
  }

  let attempts = 0;
  let stopped = false;
  function search(index, score) {
    if (bestScore && compare(add(score, lowerBound[index]), bestScore) >= 0) return;
    if (index === entries.length) {
      best = { ...assignment };
      bestScore = score;
      return;
    }
    const { event, options } = entries[index];
    for (const option of options) {
      const next = add(score, option.score);
      if (bestScore && compare(add(next, lowerBound[index + 1]), bestScore) >= 0) break;
      if (attempts >= budget) {
        stopped = true;
        return;
      }
      attempts++;
      if (!fits(model, usage, event, option.placement)) continue;
      assignment[event.id] = option.placement;
      reserve(usage, event, option.placement, 1);
      search(index + 1, next);
      reserve(usage, event, option.placement, -1);
      assignment[event.id] = null;
      if (stopped) return;
    }
  }
  search(0, fixedScore);
  if (!best) {
    return { status: stopped ? 'budget_exhausted' : 'infeasible', completePossible: stopped ? null : false,
      assignments: null, issues: [], attempts };
  }
  const summary = verifyRepair(model, best, requiredEventId);
  return {
    status: stopped ? 'budget_exhausted' : 'optimal',
    completePossible: summary.unassigned === 0 ? true : stopped ? null : false,
    assignments: best,
    summary,
    explanations: explain(model, best, entries),
    issues: [],
    attempts,
  };
}
