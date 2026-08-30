export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface Leg {
  minutes: number;
  miles: number;
}

/**
 * Travel between two points, priced at the time you actually leave.
 *
 * The previous build computed one matrix for the whole day, which made an 8 AM
 * run to Alpharetta score identically to a 4:30 PM one. That is not true on GA
 * 400 and it hid real money: sending the southern cluster out early is worth
 * something, and the optimizer could not see it.
 *
 * `departAt` is minutes after midnight. Implementations interpolate between a
 * small number of sampled departure buckets rather than pricing every minute,
 * because the difference between 2:05 and 2:11 is noise and the API calls are not.
 */
export interface TravelMatrix {
  readonly size: number;
  /** Minutes from i to j, leaving at `departAt`. */
  minutes(i: number, j: number, departAt: number): number;
  /** Miles from i to j. Distance does not depend on departure time. */
  miles(i: number, j: number): number;
  readonly providerName: string;
  /** True when this came from a live traffic-aware source. */
  readonly trafficAware: boolean;
  /** Departure buckets sampled, minutes after midnight. */
  readonly buckets: readonly number[];
  /** Worst-to-best spread across the day, for reporting. 1.0 = no variation. */
  peakSpread(i: number, j: number): number;
  /**
   * True when a live provider was requested but failed and this matrix is the
   * estimator standing in. The plan must say so — a mock route that looks
   * authoritative is worse than an honest estimate.
   */
  degraded?: boolean;
}

/** One leg of a final road route. */
export interface RouteLeg {
  minutes: number;
  miles: number;
  /** Encoded polyline for this leg, empty when the provider has no geometry. */
  polyline: string;
}

/**
 * The actual road route through an ordered stop sequence — geometry for the
 * map, and leg-level durations priced at the real departure time. This is the
 * display/refinement layer; the optimizer's search never touches it.
 */
export interface RouteGeometry {
  polyline: string;
  totalMinutes: number;
  totalMiles: number;
  legs: RouteLeg[];
  trafficAware: boolean;
  provider: string;
}

export interface RoutingProvider {
  readonly name: string;
  readonly trafficAware: boolean;
  /**
   * A dense matrix for one departure bucket. Callers request several buckets to
   * build a time-dependent matrix. This is search fuel: cheap, chunked, cached.
   */
  matrix(
    points: GeoPoint[],
    departAt: number,
    date: string,
  ): Promise<{ minutes: number[][]; miles: number[][] }>;
  /**
   * A rectangular block: every origin to every destination. This is what makes
   * partial cache fills honest — when one customer is added to a warm day, the
   * builder asks for that point's rows and columns, not the whole grid again.
   */
  matrixBetween(
    origins: GeoPoint[],
    destinations: GeoPoint[],
    departAt: number,
    date: string,
  ): Promise<{ minutes: number[][]; miles: number[][] }>;
  /**
   * The real road route for one ordered sequence, priced at its planned
   * departure. Optional: the mock provider synthesises straight-line geometry
   * so development still renders something, clearly labelled as schematic.
   */
  finalRoute?(
    sequence: GeoPoint[],
    departAt: number,
    date: string,
  ): Promise<RouteGeometry>;
}

/**
 * Build a time-dependent matrix from samples taken at several departure times.
 * Between buckets we interpolate linearly; outside the range we clamp.
 */
export function buildTimeDependentMatrix(
  samples: Array<{ bucketMin: number; minutes: number[][]; miles: number[][] }>,
  providerName: string,
  trafficAware: boolean,
): TravelMatrix {
  if (samples.length === 0) throw new Error("A travel matrix needs at least one sample.");

  const sorted = [...samples].sort((a, b) => a.bucketMin - b.bucketMin);
  const buckets = sorted.map((s) => s.bucketMin);
  const size = sorted[0].minutes.length;
  // Distance is time-independent; take it from the first sample.
  const miles = sorted[0].miles;

  function lookup(i: number, j: number, departAt: number): number {
    if (sorted.length === 1) return sorted[0].minutes[i][j];

    if (departAt <= buckets[0]) return sorted[0].minutes[i][j];
    const last = sorted.length - 1;
    if (departAt >= buckets[last]) return sorted[last].minutes[i][j];

    let hi = 1;
    while (hi < last && buckets[hi] < departAt) hi++;
    const lo = hi - 1;

    const span = buckets[hi] - buckets[lo];
    const t = span === 0 ? 0 : (departAt - buckets[lo]) / span;
    return sorted[lo].minutes[i][j] * (1 - t) + sorted[hi].minutes[i][j] * t;
  }

  return {
    size,
    minutes: lookup,
    miles: (i, j) => miles[i][j],
    providerName,
    trafficAware,
    buckets,
    peakSpread(i, j) {
      let min = Infinity;
      let max = 0;
      for (const s of sorted) {
        const v = s.minutes[i][j];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      return min > 0 ? max / min : 1;
    },
  };
}

/** A matrix with no time variation. Used by tests and by simple fixtures. */
export function buildStaticMatrix(
  minutes: number[][],
  miles: number[][],
  providerName: string,
): TravelMatrix {
  return buildTimeDependentMatrix(
    [{ bucketMin: 0, minutes, miles }],
    providerName,
    false,
  );
}
