import { examples } from "../fixtures/examples.ts";
import { valid } from "./contracts/index.ts";
for (const key of Object.keys(examples) as (keyof typeof examples)[]) {
  for (const [index, value] of examples[key].entries())
    if (!valid(key, value)) throw Error(key + " #" + index);
}
console.log(Object.keys(examples).length, "contract groups validated");
