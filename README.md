# Schedule Mend

Schedule Mend repairs a venue or workshop timetable after a room closure, a resource shortage, or a staff absence. It keeps the published schedule on screen while it searches for a valid proposal and explains the changes.

![Proposed timetable after a room closure](docs/screenshots/repaired-desktop.png)

[Compare assignments on a narrow screen](docs/screenshots/comparison-mobile.png).

## Start locally

Use Node.js 24 or later. The editor has no runtime packages.

```sh
git clone https://github.com/orivstelq/schedule-mend.git
cd schedule-mend
npm start
```

Open [the editor](http://127.0.0.1:8076). To change the loopback port, run `PORT=8090 npm start`. You can also serve the `public/` folder from a static host.

## Repair a schedule

The Harbor Forum sample opens on the first visit. In **Disruptions**, select **Dock Studio**, mark the room out of service, and save. Select **Repair schedule** and open **Changes** to compare the two affected events with the baseline. Check **Event** to lock an original assignment or make a manual move.

Export the proposal to carry its assignments into another session. **Adopt as baseline** uses the accepted placements as the reference for future repairs. An imported file can set up your rooms, staff, resource inventories and scheduling constraints using the [version 1 JSON format](docs/format.md).

## What if this event must fit?

Run `npm start`, open [the editor](http://127.0.0.1:8076), and use **Import JSON** to load [Studio morning](docs/must-fit.json). Select **Repair schedule**. In **Proposed** or **Changes**, choose **What if this event must fit?** beside Printmaking.

Printmaking gets the Studio with Jo from 09:30 to 10:30 UTC. Drawing loses its assignment and Portfolio review moves from 10:00 to 09:00. One event still lacks a placement. Compared with the proposal, the alternate changes three more baseline assignments, adds 60 minutes of movement and misses one more preference. Lock Drawing’s original placement and repair again to see why Printmaking can no longer fit.

The comparison is read-only. **Export proposal** and **Adopt as baseline** still use the current proposal. The search keeps the same constraints and priorities, with one extra requirement that the selected event receive a placement.

- **Optimal alternate** means the search proved the best score with that event assigned.
- **Proven infeasible** means no valid placement exists under the current constraints and locks.
- **Feasible** means the search reached its limit with a verified alternate. A better score may exist.
- **Unknown** means the search reached its limit without a verified alternate. The event might still fit.

## How repair works

The planner first minimizes unassigned events, then the number of changed assignments, total time movement, and missed preferences. Capacity, event windows, room and staff availability, shared inventory, and locks are hard constraints. The exact search runs in a dedicated browser worker. When the search reaches its budget, the interface reports the best proposal it has verified and shows that optimality remains open. See [the constraint model and solver design](docs/design.md).

The planning horizon supports up to 32 events, 12 rooms, and 64 slots. Each event schedules one eligible staff member. UTC timestamps, fixed-size slots, and integral inventory keep the model explicit. Recurring events, shifts spanning discontinuous time grids, and simultaneous multi-person staffing are outside the format. Reloading restores the last saved baseline and disruptions. Export a proposal to keep it across reloads.

## Verify

```sh
npm ci
npm test
npx playwright install chromium
npm run test:browser
```

The unit suite compares the optimizer with a separate exhaustive oracle on small schedules. The browser suite uses a real loopback server and exercises file import, repair, export, keyboard interactions, and accessibility checks at 1440 and 390 pixels.

Schedule data is processed in the browser. The local server serves only the application files. Saved schedules are readable to other scripts with access to the same browser origin, so serve the app on a dedicated origin.

[MIT license](LICENSE)
