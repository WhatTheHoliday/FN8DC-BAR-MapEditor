import { sculptSpline, splinePath, visitSplineCopies } from '/brush.js';
import { symmetryPoint, symmetryTransforms } from '/mirror.js';

let map, baseline;

self.addEventListener('message', ({ data }) => {
  if (data.baseline) {
    ({ map, baseline } = data);
    return;
  }
  try {
    const { plan, paint, exact } = data;
    const tolerance = map.heightStep / (exact ? 4 : 2);
    const path = splinePath(plan.knots, plan.settings.interpolation, tolerance,
      plan.settings.heightMode === 'knots', exact ? 32 : 8);
    const copies = [{ path }, ...symmetryTransforms(map, plan.mirror).map(transform => ({
      path: path.map(point => symmetryPoint(point, transform)), transform,
    }))];
    const heights = baseline.slice();
    const terrain = sculptSpline(heights, map, path, plan.settings, copies);
    const sampled = [];
    const paintBounds = paint ? visitSplineCopies(map, copies, plan.settings, (x, z, opacity, transition) => {
      sampled.push(z * map.cellsX + x, opacity, transition);
    }, true) : null;
    const footprint = Float32Array.from(sampled);
    self.postMessage({ path, heights, bounds: terrain.bounds, footprint, paintBounds }, [heights.buffer, footprint.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
