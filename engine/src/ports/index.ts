import type { Contracts as C } from "../contracts/index.ts";
export interface Store {
  commit(
    expectedRevision: number,
    changes: readonly C["Change"][],
    receipt: C["Receipt"],
    events: readonly C["Interaction"][],
    jobs: readonly C["Job"][],
  ): Promise<void>;
}
export interface Client {
  submit(request: C["Request"]): Promise<C["Response"]>;
}
export interface Presenter {
  project(response: C["Response"]): C["View"];
}
export interface Tianli {
  adjudicate(request: C["Request"], revision: number): Promise<C["Candidate"]>;
  refresh(job: C["Job"]): Promise<C["Patch"]>;
}
