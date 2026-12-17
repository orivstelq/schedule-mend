import { baseline, indexSchedule, limits, parseSchedule, placementProblems, samePlacement, timeLabel, validateAssignments } from './model.js';
import { sample } from './sample.js';
import { summarize, verifyRepair } from './solver.js';

const storageKey = 'schedule-mend-v1';
const $ = id => document.getElementById(id);
let schedule = readSaved();
let view = 'original';
let panel = 'disruptions';
let selected = schedule.events[0]?.id;
let disruption = ['room', schedule.rooms[0]?.id];
let proposed = null;
let alternateId = null;
let worker;
let message = '';
let isError = false;
let fieldSequence = 0;

function readSaved() {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw && raw.length <= limits.fileBytes) return parseSchedule(JSON.parse(raw));
  } catch {
    // Loading from a file remains available when browser storage is inaccessible.
  }
  return parseSchedule(sample);
}

function remember() {
  try { localStorage.setItem(storageKey, JSON.stringify(schedule)); }
  catch { announce('Browser storage is unavailable. Export a schedule file to save your work.', true); }
}

function announce(text, error = false) {
  message = text;
  isError = error;
  $('message').hidden = !text;
  $('message').classList.toggle('problem', error);
  $('message').classList.toggle('sr', Boolean(proposed && text === statusText(proposed)));
  $('message').textContent = text;
}

function node(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2).toLowerCase(), value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children.flat().filter(child => child != null && child !== false));
  return element;
}

function button(text, onClick, attrs = {}) {
  return node('button', { ...attrs, type: 'button', onClick }, text);
}

function select(name, options, value, onChange) {
  const input = node('select', { name, onChange }, options.map(([id, label]) => node('option', { value: id }, label)));
  input.value = String(value ?? '');
  return input;
}

function field(label, input, explanation) {
  const id = 'label-' + ++fieldSequence;
  input.setAttribute('aria-labelledby', id);
  if (explanation) input.setAttribute('aria-describedby', id + '-help');
  return node('label', { class: 'field' }, node('span', { id }, label), input,
    explanation && node('small', { id: id + '-help' }, explanation));
}

function stopRepair() {
  worker?.terminate();
  worker = null;
  alternateId = null;
  $('alternate').hidden = true;
  $('comparison').replaceChildren();
}

function dismissAlternate() {
  if (alternateId) stopRepair();
}

function changeSchedule(next, notice) {
  const parsed = parseSchedule(next);
  stopRepair();
  schedule = parsed;
  proposed = null;
  view = 'original';
  if (!schedule.events.some(event => event.id === selected)) selected = schedule.events[0]?.id;
  announce(notice);
  remember();
  render();
}

function chooseEvent(id) {
  dismissAlternate();
  selected = id;
  panel = 'event';
  render();
  $('event-select')?.focus();
}

function dateText() {
  return new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(schedule.start));
}

function timeRange(placement, duration) {
  return `${timeLabel(schedule, placement.start)}–${timeLabel(schedule, placement.start + duration)}`;
}

function placementText(event, placement) {
  if (!placement) return 'Unassigned';
  const room = schedule.rooms.find(row => row.id === placement.room);
  const person = schedule.staff.find(row => row.id === placement.staff);
  return `${timeRange(placement, event.duration)} · ${room.name} · ${person.name}`;
}

function statusText(result) {
  switch (result.status) {
    case 'optimal': return result.completePossible ? 'Optimal repair' : 'Best possible coverage · full schedule infeasible';
    case 'infeasible': return 'Repair infeasible · locked assignments conflict';
    case 'budget_exhausted': return result.completePossible ? 'Complete proposal · search limit reached' : 'Partial proposal · search limit reached';
    default: return result.issues.length ? 'Manual draft · conflicts remain' : 'Validated manual proposal';
  }
}

function render() {
  $('title').textContent = schedule.title;
  $('calendar-date').textContent = dateText();
  $('range').textContent = `${timeLabel(schedule, 0)}–${timeLabel(schedule, schedule.slots)} UTC · ${schedule.events.length} events`;
  $('repair').textContent = worker && !alternateId ? 'Cancel repair' : 'Repair schedule';
  $('export').textContent = proposed?.assignments ? 'Export proposal' : 'Export schedule';
  $('export').disabled = Boolean(proposed?.assignments && proposed.issues.length);
  $('editor-title').textContent = panel === 'event' ? 'Event details' : 'Disruptions';
  for (const tab of document.querySelectorAll('[data-view]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
    tab.disabled = tab.dataset.view !== 'original' && proposed === null;
  }
  for (const tab of document.querySelectorAll('[data-panel]')) tab.setAttribute('aria-pressed', String(tab.dataset.panel === panel));
  $('plan').replaceChildren(
    ...(proposed ? [renderResultStatus()] : []),
    view === 'changes' ? renderChanges() : renderGrid(view === 'proposed' && proposed?.assignments ? proposed.assignments : baseline(schedule)),
  );
  $('editor').replaceChildren(panel === 'disruptions' ? renderDisruptions() : renderEvent());
  announce(message, isError);
}

function renderResultStatus() {
  const result = proposed;
  return node('section', { class: 'result', 'aria-label': 'Repair summary' },
    node('div', {}, node('strong', {}, statusText(result)),
      result.summary && node('p', {},
        `${result.summary.changed} changed · ${result.summary.unassigned} unassigned · ${result.summary.movement * schedule.slotMinutes} minutes moved`)),
    result.assignments && !result.issues.length && button('Adopt as baseline', adoptProposal),
  );
}

function renderGrid(assignments) {
  if (view === 'proposed' && !proposed?.assignments) return renderIssues(proposed.issues);
  if (!schedule.events.length) return node('p', { class: 'empty' }, 'Import or add an event to start a schedule.');
  const sorted = schedule.events.slice().sort((a, b) =>
    (assignments[a.id]?.start ?? Infinity) - (assignments[b.id]?.start ?? Infinity) || a.name.localeCompare(b.name));
  const roomById = new Map(schedule.rooms.map(room => [room.id, room]));
  const staffById = new Map(schedule.staff.map(person => [person.id, person]));
  const currentIssues = validateAssignments(schedule, assignments);
  const affected = new Set(currentIssues.map(entry => entry.event));
  const body = sorted.map(event => {
    const placement = assignments[event.id];
    const changed = !samePlacement(event.placement, placement);
    const unavailable = affected.has(event.id);
    return node('tr', { class: selected === event.id && panel === 'event' ? 'selected' : undefined },
      node('td', { class: 'time' }, placement ? timeRange(placement, event.duration) : '—'),
      node('th', { scope: 'row' }, button(event.name, () => chooseEvent(event.id), { class: 'event-link' }),
        event.locked && node('span', { class: 'flag' }, 'Locked'),
        view === 'proposed' && !placement && alternateButton(event)),
      node('td', {}, placement ? roomById.get(placement.room).name : '—'),
      node('td', {}, placement ? staffById.get(placement.staff).name : '—'),
      node('td', {}, unavailable ? node('span', { class: 'flag danger' }, 'Conflict') :
        !placement ? node('span', { class: 'flag danger' }, 'Unassigned') : changed ? node('span', { class: 'flag changed' }, 'Moved') : '—'),
    );
  });
  const heading = ['Time (UTC)', 'Event', 'Room', 'Staff', 'Status'];
  return node('div', { class: 'table-wrap', tabindex: 0, role: 'region', 'aria-label': 'Scrollable timetable' },
    node('table', {}, node('caption', { class: 'sr' }, view === 'proposed' ? 'Proposed timetable' : 'Original timetable'),
      node('thead', {}, node('tr', {}, heading.map(text => node('th', { scope: 'col' }, text)))),
      node('tbody', {}, body)));
}

function renderIssues(issues) {
  return node('ul', { class: 'issues' }, issues.map(item => node('li', {},
    node('strong', {}, schedule.events.find(event => event.id === item.event)?.name ?? item.event),
    node('span', {}, item.message))));
}

function placementChange(event, before, after, from, to) {
  return node('dl', { class: 'change-times' },
    node('div', {}, node('dt', {}, from), node('dd', {}, placementText(event, before))),
    node('div', {}, node('dt', {}, to), node('dd', {}, placementText(event, after))));
}

function renderChanges() {
  if (!proposed.assignments) return renderIssues(proposed.issues);
  const explanation = new Map((proposed.explanations ?? []).map(item => [item.event, item.reasons]));
  const model = indexSchedule(schedule);
  const changes = schedule.events.filter(event => !samePlacement(event.placement, proposed.assignments[event.id]) || !proposed.assignments[event.id]);
  if (!changes.length) return node('p', { class: 'empty' }, 'Every original assignment can stay in place.');
  return node('ul', { class: 'change-list' }, changes.map(event => {
    const before = event.placement;
    const after = proposed.assignments[event.id];
    let reasons = explanation.get(event.id) ?? [];
    if (proposed.status === 'manual') {
      if (proposed.edited.includes(event.id)) reasons = ['Edited by the planner.'];
      else if (before) reasons = placementProblems(model, event, before, proposed.assignments);
      if (!reasons.length) reasons = ['Carried forward from the earlier proposal.'];
    }
    return node('li', {},
      node('div', { class: 'change-title' }, button(event.name, () => chooseEvent(event.id), { class: 'event-link' }),
        node('span', { class: `flag ${after ? 'changed' : 'danger'}` }, after ? 'Changed' : 'Unassigned')),
      placementChange(event, before, after, 'Before', 'After'),
      reasons.length ? node('ul', { class: 'reason-list' }, reasons.map(reason => node('li', {}, reason))) : null,
      !after && alternateButton(event));
  }));
}

function alternateButton(event) {
  return button('What if this event must fit?', () => checkAlternate(event), {
    id: 'fit-' + event.id, class: 'fit', disabled: worker && !alternateId,
    'aria-label': `What if this event must fit? ${event.name}`, 'aria-controls': 'alternate',
  });
}

function checkAlternate(event) {
  dismissAlternate();
  alternateId = event.id;
  const status = $('alternate-status');
  $('alternate').hidden = false;
  $('alternate-title').textContent = `Read-only alternate · ${event.name}`;
  status.classList.remove('problem');
  status.textContent = 'Searching for an assignment…';
  $('dismiss').textContent = 'Cancel';
  $('alternate-title').focus();
  runRepair(event.id, ({ result, error }) => {
    $('dismiss').textContent = 'Close';
    try {
      if (error) throw new Error(error);
      if (result.status === 'infeasible') {
        status.textContent = 'Proven infeasible · no valid schedule can include this event.';
        if (result.issues.length) $('comparison').append(renderIssues(result.issues));
        return;
      }
      const limited = result.status === 'budget_exhausted';
      if (limited && !result.assignments) {
        status.textContent = 'Unknown · search limit reached without a verified alternate.';
        return;
      }
      const summary = verifyRepair(schedule, result.assignments, event.id);
      $('comparison').append(...compareAlternate(event, result.assignments, summary));
      status.textContent = limited ? 'Feasible · search limit reached, optimality unproven.' : 'Optimal alternate';
    } catch (problem) {
      status.classList.add('problem');
      status.textContent = problem.message;
    }
  });
}

function compareAlternate(event, assignments, summary) {
  const metrics = [
    ['Unassigned', 'unassigned'], ['Changed', 'changed'],
    ['Minutes moved', 'movement', schedule.slotMinutes], ['Missed preferences', 'missedPreferences'],
  ];
  const scores = node('dl', { class: 'scores' }, metrics.map(([label, key, scale = 1]) => {
    const before = proposed.summary[key] * scale;
    const after = summary[key] * scale;
    const delta = after - before;
    return node('div', {}, node('dt', {}, label),
      node('dd', {}, `${before} → ${after} (${delta > 0 ? '+' : ''}${delta})`));
  }));
  const others = schedule.events.filter(row => row.id !== event.id &&
    !samePlacement(proposed.assignments[row.id], assignments[row.id]));
  const changes = node('ul', { class: 'change-list' }, others.map(row => {
    const before = proposed.assignments[row.id];
    const after = assignments[row.id];
    return node('li', {},
      node('div', { class: 'change-title' }, node('strong', {}, row.name),
        node('span', { class: `flag ${after ? 'changed' : 'danger'}` }, !after ? 'Unassigned' : before ? 'Moved' : 'Assigned')),
      placementChange(row, before, after, 'Proposal', 'Alternate'));
  }));
  return [
    node('strong', {}, placementText(event, assignments[event.id])),
    node('p', {}, 'Score differences from the current proposal'), scores,
    others.length ? changes : node('p', {}, 'No other assignments change.'),
  ];
}

function renderDisruptions() {
  const collections = { room: 'rooms', staff: 'staff', resource: 'resources' };
  const [kind, chosen] = disruption;
  const entries = schedule[collections[kind]];
  const entry = entries.find(row => row.id === chosen) ?? entries[0];
  const type = select('kind', [['room', 'Room'], ['staff', 'Staff'], ['resource', 'Shared resource']], kind, event => {
    disruption = [event.target.value, null];
    render();
    $('editor').querySelector('[name=kind]')?.focus();
  });
  const projectEntry = select('entry', entries.map(row => [row.id, row.name]), entry?.id, event => {
    disruption = [kind, event.target.value];
    render();
    $('editor').querySelector('[name=entry]')?.focus();
  });
  const container = node('div', { class: 'editor-body' }, field('Disruption type', type));
  if (!entry) {
    container.append(node('p', { class: 'empty compact' }, 'There are no entries of this type in this schedule.'));
    return container;
  }
  container.append(field(`Select ${kind}`, projectEntry));
  const slotInput = node('input', {
    name: 'unavailable', type: 'text', value: entry.unavailable.join(', '), autocomplete: 'off',
    placeholder: 'e.g. 2, 3', maxlength: 220, 'aria-describedby': 'slot-help',
  });
  const quick = button('Block all slots', () => {
    slotInput.value = Array.from({ length: schedule.slots }, (_, i) => i).join(', ');
    slotInput.focus();
  }, { class: 'quiet' });
  const closed = node('input', { name: 'closed', type: 'checkbox', checked: kind === 'room' && entry.closed });
  const units = node('input', { name: 'units', type: 'number', min: 0, max: 100, value: entry.units, required: true });
  const form = node('form', { onSubmit: event => {
    event.preventDefault();
    try {
      const draft = structuredClone(schedule);
      const target = draft[collections[kind]].find(row => row.id === entry.id);
      target.unavailable = parseSlots(slotInput.value);
      if (kind === 'room') target.closed = closed.checked;
      if (kind === 'resource') target.units = units.valueAsNumber;
      changeSchedule(draft, `${entry.name} availability updated.`);
      $('repair').focus();
    } catch (error) { announce(error.message, true); }
  } },
    kind === 'room' && node('label', { class: 'toggle' }, closed, 'Room out of service'),
    kind === 'resource' && field('Available units', units, 'Set to zero to cancel this resource.'),
    field('Unavailable slots', slotInput),
    node('small', { class: 'hint', id: 'slot-help' }, `Slots start at 0 (${timeLabel(schedule, 0)}). Separate slot numbers with commas.`),
    node('div', { class: 'form-actions' }, node('button', { class: 'primary', type: 'submit' }, 'Save disruption'), quick));
  container.append(form);
  const affected = schedule.events.filter(event => kind === 'room' ? event.placement?.room === entry.id :
    kind === 'staff' ? event.placement?.staff === entry.id : event.needs.some(need => need.resource === entry.id));
  if (affected.length) container.append(node('h3', { class: 'related-heading' }, 'Original assignments'),
    node('ul', { class: 'related' }, affected.map(event => node('li', {}, button(event.name, () => chooseEvent(event.id), { class: 'event-link' })))));
  return container;
}

function parseSlots(text) {
  if (!text.trim()) return [];
  const values = text.split(',').map(part => part.trim());
  if (values.some(value => !/^\d+$/.test(value))) throw new Error('Enter integer slot numbers separated by commas.');
  return values.map(Number);
}

function renderEvent() {
  const event = schedule.events.find(row => row.id === selected);
  const entry = node('div', { class: 'editor-body' });
  if (!event) {
    entry.append(node('p', { class: 'empty compact' }, 'Add an event or import a schedule.'));
    entry.append(button('Add event', addEvent));
    return entry;
  }
  const eventPick = select('event', schedule.events.map(row => [row.id, row.name]), event.id, change => chooseEvent(change.target.value));
  eventPick.id = 'event-select';
  entry.append(field('Select event', eventPick), node('p', { class: 'event-meta' },
    `${event.attendees} attendees · ${event.duration * schedule.slotMinutes} minutes`));
  const position = proposed?.assignments ? proposed.assignments[event.id] : event.placement;
  const start = select('start', Array.from({ length: schedule.slots }, (_, i) => [i, timeLabel(schedule, i)]), position?.start ?? 0);
  const room = select('room', schedule.rooms.map(row => [row.id, row.name]), position?.room ?? schedule.rooms[0]?.id);
  const staff = select('staff', schedule.staff.filter(row => event.staffOptions.includes(row.id)).map(row => [row.id, row.name]), position?.staff ?? event.staffOptions[0]);
  const locked = node('input', { type: 'checkbox', checked: event.locked, disabled: !event.locked && !event.placement,
    onChange: update => changeSchedule({ ...schedule, events: schedule.events.map(row => row.id === event.id ? { ...row, locked: update.target.checked } : row) },
      update.target.checked ? 'Original placement locked.' : 'Original placement unlocked.') });
  entry.append(node('label', { class: 'toggle' }, locked, 'Lock original placement'));
  const form = node('form', { onSubmit: submission => {
    submission.preventDefault();
    savePlacement(event, { start: Number(start.value), room: room.value, staff: staff.value });
  } }, field('Start', start), field('Room', room), field('Staff', staff),
    node('div', { class: 'form-actions' },
      node('button', { type: 'submit', class: 'primary', disabled: event.locked || !room.value || !staff.value }, 'Set placement'),
      button('Unassign', () => savePlacement(event, null), { disabled: event.locked }),
    ));
  entry.append(form, node('div', { class: 'editor-tools' },
    button('Edit event', () => editEvent(event)), button('Add event', addEvent)));
  return entry;
}

function savePlacement(event, next) {
  const assignments = { ...(proposed?.assignments ?? baseline(schedule)), [event.id]: next };
  const problems = next === null ? [] : placementProblems(indexSchedule(schedule), event, next, assignments);
  if (event.locked || problems.length) return announce(problems.join(' ') || 'Unlock this event before changing its placement.', true);
  stopRepair();
  const edited = [...new Set([...(proposed?.edited ?? []), event.id])];
  proposed = { status: 'manual', assignments, edited, summary: summarize(schedule, assignments), issues: validateAssignments(schedule, assignments) };
  view = 'proposed';
  announce(next === null ? `${event.name} is unassigned.` : `${event.name} placement updated.`);
  render();
  $('event-select')?.focus();
}

function editEvent(previous) {
  const name = node('input', { required: true, maxlength: 100, value: previous.name });
  const attendees = node('input', { type: 'number', min: 1, max: 10000, required: true, value: previous.attendees });
  const duration = node('input', { type: 'number', min: 1, max: Math.min(schedule.slots, 16), required: true, value: previous.duration });
  const eligible = node('fieldset', {},
    node('legend', {}, 'Eligible staff'), schedule.staff.map(person =>
      node('label', { class: 'toggle' }, node('input', { name: 'staff', type: 'checkbox', value: person.id, checked: previous.staffOptions.includes(person.id) }), person.name)));
  const restricted = previous.allowedStarts != null;
  const allowed = node('input', { maxlength: 220, value: previous.allowedStarts?.join(', ') ?? '', disabled: !restricted });
  const limitStarts = node('input', { type: 'checkbox', checked: restricted,
    onChange: event => { allowed.disabled = !event.target.checked; } });
  const dialog = node('dialog', { 'aria-labelledby': 'edit-title' });
  const error = node('p', { role: 'alert', class: 'problem' });
  dialog.append(node('h2', { id: 'edit-title' }, previous.id ? 'Edit event' : 'Add event'),
    node('form', { onSubmit: submit => {
      submit.preventDefault();
      try {
        const next = {
          ...previous,
          id: previous.id ?? `event-${crypto.randomUUID()}`.slice(0, 40),
          name: name.value, attendees: attendees.valueAsNumber, duration: duration.valueAsNumber,
          staffOptions: new FormData(submit.target).getAll('staff'),
          allowedStarts: limitStarts.checked ? parseSlots(allowed.value) : null,
        };
        const events = previous.id ? schedule.events.map(event => event.id === previous.id ? next : event) : [...schedule.events, next];
        const updated = parseSchedule({ ...schedule, events });
        selected = next.id;
        changeSchedule(updated, 'Event saved.');
        dialog.close();
        $('event-select')?.focus();
      } catch (problem) { error.textContent = problem.message; }
    } }, field('Event name', name), field('Attendees', attendees), field('Duration in slots', duration),
    node('label', { class: 'toggle' }, limitStarts, 'Limit start slots'),
    field('Allowed start slots', allowed, 'An empty list permits no start time.'), eligible, error,
    node('div', { class: 'form-actions' }, node('button', { class: 'primary', type: 'submit' }, 'Save event'), button('Cancel', () => dialog.close()))));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  name.focus();
}

function addEvent() {
  if (schedule.events.length >= limits.events) return announce('This schedule has reached the event limit.', true);
  editEvent({ name: '', attendees: 1, duration: 1, staffOptions: [], placement: null });
}

function adoptProposal() {
  if (!proposed?.assignments || proposed.issues.length) return;
  const events = schedule.events.map(event => ({ ...event, placement: proposed.assignments[event.id] }));
  changeSchedule({ ...schedule, events }, 'Proposal adopted as the new baseline.');
}

function runRepair(requiredEventId, done) {
  const active = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker = active;
  function finish(data) {
    if (worker !== active) return;
    active.terminate();
    worker = null;
    done(data);
  }
  active.addEventListener('message', ({ data }) => finish(data));
  active.addEventListener('error', () => finish({ error: 'The repair worker could not start. Reload the schedule and try again.' }));
  active.postMessage({ schedule, requiredEventId });
}

$('dismiss').addEventListener('click', () => {
  const trigger = $('fit-' + alternateId);
  dismissAlternate();
  trigger?.focus();
});

$('repair').addEventListener('click', () => {
  dismissAlternate();
  if (worker) {
    stopRepair();
    announce('Repair cancelled.');
    render();
    return;
  }
  runRepair(undefined, data => {
    if (data.error) announce(data.error, true);
    else {
      proposed = data.result;
      view = proposed.assignments ? 'proposed' : 'changes';
      announce(statusText(proposed), !proposed.assignments);
    }
    render();
  });
  announce('Repairing the schedule…');
  render();
});

document.querySelectorAll('[data-view]').forEach(tab => tab.addEventListener('click', () => {
  dismissAlternate();
  view = tab.dataset.view;
  render();
}));
document.querySelectorAll('[data-panel]').forEach(tab => tab.addEventListener('click', () => { panel = tab.dataset.panel; render(); }));
$('sample').addEventListener('click', () => {
  if (!confirm('Replace the current schedule with the Harbor Forum sample? Export it first if you need a copy.')) return;
  changeSchedule(sample, 'Sample loaded.');
});
$('import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > limits.fileBytes) throw new Error('The schedule file exceeds the 200 KB limit.');
    changeSchedule(JSON.parse(await file.text()), 'Schedule imported.');
  } catch (error) { announce(error.message, true); }
  finally { event.target.value = ''; }
});
$('export').addEventListener('click', () => {
  try {
    const assignments = proposed?.assignments ?? baseline(schedule);
    const exported = { ...schedule, events: schedule.events.map(event => ({ ...event, placement: assignments[event.id] })) };
    const blob = new Blob([JSON.stringify(exported, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = node('a', { href: url, download: proposed?.assignments ? 'repaired-schedule.json' : 'schedule.json' });
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce('Schedule exported.');
  } catch (error) {
    announce(error.message, true);
  }
});

render();
