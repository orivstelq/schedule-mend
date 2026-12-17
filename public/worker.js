import { repair } from './solver.js';

self.addEventListener('message', ({ data }) => {
  try {
    const { schedule, requiredEventId } = data;
    self.postMessage({ result: repair(schedule, { requiredEventId }) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
