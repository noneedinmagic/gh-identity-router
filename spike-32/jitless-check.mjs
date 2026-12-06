// SPIKE ONLY, not for merge. Does zod run generated code (the Function constructor) while
// validating, and does its `jitless` switch stop that? Counts Function-constructor calls
// while the differential corpus runs.
//   node spike-32/jitless-check.mjs              default settings
//   node spike-32/jitless-check.mjs --jitless    z.config({ jitless: true }) first
import { z } from "zod";

const jitless = process.argv.includes("--jitless");

if (jitless) {
  z.config({ jitless: true });
}

const RealFunction = globalThis.Function;
let constructorCalls = 0;
const counting = (target, args, newTarget) => {
  constructorCalls += 1;
  return newTarget ? Reflect.construct(target, args, newTarget) : Reflect.apply(target, undefined, args);
};
globalThis.Function = new Proxy(RealFunction, { construct: counting, apply: (target, _this, args) => counting(target, args) });

// The prototype and the corpus are imported only after the switch and the counter are set.
await import("./diff.mjs");

console.log(`\nFunction constructor calls while validating (jitless=${jitless}): ${constructorCalls}`);
