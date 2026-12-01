/**
 * Method registry — maps each FairValueMethod name to its pure compute fn.
 * The orchestrator iterates this; a throw in one method is isolated and
 * does not stop the others (design §8.1 step 2).
 */

import type { FairValueMethod, MethodFn } from "../types";
import { analystRange } from "./analyst-range";
import { dcfForward, dcfReverse } from "./dcf";
import { fcfYield } from "./fcf-yield";
import { historicalPeBand } from "./historical-pe-band";
import {
  evEbitdaVsPeers,
  pbVsPeers,
  peVsPeers,
  psVsPeers,
} from "./multiples";
import { peg } from "./peg";

export const METHOD_REGISTRY: Record<FairValueMethod, MethodFn> = {
  analyst_range: analystRange,
  dcf_forward: dcfForward,
  dcf_reverse: dcfReverse,
  pe_vs_peers: peVsPeers,
  ev_ebitda_vs_peers: evEbitdaVsPeers,
  ps_vs_peers: psVsPeers,
  pb_vs_peers: pbVsPeers,
  peg,
  fcf_yield: fcfYield,
  historical_pe_band: historicalPeBand,
};
