import type { Contracts as C } from "../src/contracts/index.ts";
const source = "e014bd93ee6605255c349487b948af3b59dc5de7";
const unknown = { state: "UNKNOWN" } as const;
const version = "1.1" as const;
const location = (id: string, name: string) =>
  ({
    kind: "Location",
    id,
    name,
    schemaVersion: version,
    environment: unknown,
  }) as const;
function actor(id: string, name: string, location: string): C["Entity"] {
  return {
    kind: "Actor",
    id,
    name,
    location,
    schemaVersion: version,
    body: unknown,
    skills: [],
    goals: [],
    schedule: [],
  };
}
const graph = {
  graphId: "work",
  version: 1,
  entries: [{ target: "ask", condition: "present", priority: 1 }],
  fallback: "end",
  nodes: [
    {
      nodeId: "ask",
      kind: "CHOICE",
      condition: "present",
      edges: ["end"],
      effects: [],
      line: "你问的是河埠吗？",
    },
    { nodeId: "end", kind: "END", condition: "always", edges: [], effects: [] },
  ],
} satisfies C["Patch"]["future"];
const base = { source, round: 48, conversion: 1 } as const;
const a: C["Scenario"] = {
  ...base,
  roadmapFacts: ["何叔已点清三捆布，自家不用短工，知道河埠曾临时雇人。"],
  testOnly: [
    location("yard", "收布院"),
    location("market", "街左集场"),
    actor("he", "何叔", "yard"),
    actor("visitor", "来人", "yard"),
    {
      kind: "Route",
      id: "path",
      schemaVersion: version,
      from: "yard",
      to: "market",
      distanceCm: 800,
      seconds: 10,
      condition: "clear",
      cost: 0,
      discovery: "visible",
    },
    {
      kind: "Knowledge",
      id: "local",
      schemaVersion: version,
      topic: "work",
      statement: "自家不用短工",
      verified: unknown,
      related: [],
      condition: "present",
    },
    {
      kind: "Knowledge",
      id: "dock",
      schemaVersion: version,
      topic: "work",
      statement: "河埠曾临时雇人",
      verified: unknown,
      related: [],
      condition: "trust-60-and-evidence",
    },
    {
      kind: "Item",
      id: "cloth",
      schemaVersion: version,
      type: "bundle",
      quantity: 3,
      owner: "he",
      holder: "he",
      grams: 100,
      quality: 40,
    },
    {
      kind: "Event",
      id: "bell",
      schemaVersion: version,
      actors: ["he"],
      condition: "always",
      due: 30,
      priority: 1,
      phase: "PLANNED",
      effects: [],
    },
    {
      kind: "Dialogue",
      id: "talk",
      schemaVersion: version,
      topic: "work",
      graph,
    },
  ],
};
const b: C["Scenario"] = {
  ...base,
  roadmapFacts: ["来人在田尾农舍门槛外，屋内女人刚应声。补筐后收菜仍是计划。"],
  testOnly: [
    location("farm", "田尾农舍"),
    location("room", "远户前间"),
    location("field", "屋后田地"),
    location("outside", "门槛外"),
    actor("lin", "林婶", "room"),
    actor("visitor", "来人", "outside"),
  ],
};
const common = {
  version,
  expectedRevision: 0,
  requestId: "ask",
  mode: "STRUCTURED",
} as const;
const structured = {
  ...common,
  action: "GATHER_INFORMATION",
  parameters: { topic: "WORK", durationLimit: 1800, budget: 0 },
} satisfies C["Request"];
const free = {
  ...common,
  mode: "FREE",
  requestId: "free",
  text: "  等旁人走远再问何叔，河埠上次是谁雇人？若不方便就算了。  ",
} satisfies C["Request"];
const perception = [
  { type: "AUDITORY" as const, text: "屋内传来女人的应声。" },
];
const result = {
  version,
  requestId: "ask",
  revision: 0,
  status: "UNSUPPORTED",
  elapsedSeconds: 0,
  perception: [],
} satisfies C["Response"];
const versions = { content: 1, rules: 1, impression: 1, graph: 1 };
const range = {
  jobId: "refresh",
  scope: { instance: "a", speaker: "he", listener: "visitor", topic: "work" },
  throughSeq: 1,
  baseVersions: versions,
};
const holding = {
  actor: "he",
  knowledge: "local",
  source: "personal",
  clock: 0,
  confidence: 90,
  verified: true,
};
const receipt = {
  request: structured,
  fingerprint: "test-a",
  before: 0,
  after: 0,
  versions,
  canon: "0".repeat(40),
  engine: "fixture",
  seed: 1,
  events: [],
  decision: { rules: [] },
  result,
  published: false,
};
export const examples = {
  Scenario: [a, b],
  Entity: [
    {
      kind: "World",
      id: "demo",
      schemaVersion: version,
      clock: 0,
      calendar: "demo",
      root: "yard",
      contentVersion: 1,
      ruleVersion: 1,
      canon: receipt.canon,
      seed: 1,
    },
    {
      kind: "Facility",
      id: "shed",
      schemaVersion: version,
      location: "yard",
      status: "open",
      capacity: 1,
      actions: [],
    },
    {
      kind: "Faction",
      id: "group",
      schemaVersion: version,
      region: "yard",
      members: [],
      sources: [],
    },
    {
      kind: "Relationship",
      id: "pair",
      schemaVersion: version,
      from: "he",
      to: "visitor",
      relation: "visitor",
      familiarity: 0,
      affinity: 0,
      trust: 59,
      suspicion: 0,
      debt: 0,
      history: [],
    },
    {
      kind: "Skill",
      id: "craft",
      schemaVersion: version,
      maxLevel: 10,
      growth: "practice",
    },
    {
      kind: "Authority",
      id: "demo-power",
      schemaVersion: version,
      source: "demo",
      requires: [],
      effects: [],
      cost: 0,
    },
    {
      kind: "Effect",
      id: "walk",
      schemaVersion: version,
      change: { op: "MOVE", actor: "he", to: "market" },
      expires: 50,
      stack: "REPLACE",
    },
  ],
  Catalog: [
    { version: "1.3", actions: ["WORK"], free: true },
    { version: "1.2", actions: ["BUY", "PICKUP"], free: true },
    {
      version,
      actions: [
        "OBSERVE",
        "WAIT",
        "MOVE",
        "TALK",
        "GATHER_INFORMATION",
        "DIALOGUE_SELECT",
        "DIALOGUE_END",
      ],
      free: true,
    },
  ],
  Request: [
    structured,
    free,
    {
      ...common,
      version: "1.3",
      requestId: "work",
      action: "WORK",
      parameters: { months: 3 },
    },
    {
      ...common,
      version: "1.2",
      requestId: "buy",
      action: "BUY",
      parameters: { label: "布", quantity: 1, budget: 5 },
    },
    {
      ...common,
      version: "1.2",
      requestId: "pickup",
      action: "PICKUP",
      parameters: { label: "包袱", quantity: 1 },
    },
    {
      ...common,
      requestId: "reply",
      action: "DIALOGUE_SELECT",
      parameters: { reply: "是河埠。" },
    },
    {
      ...common,
      action: "TALK",
      parameters: { target: "屋内的女人", topic: "WORK" },
    },
    { ...common, action: "MOVE", parameters: { destination: "街左集场" } },
    { ...common, action: "WAIT", parameters: { seconds: 1 } },
    { ...common, action: "OBSERVE", parameters: {} },
    { ...common, action: "DIALOGUE_END", parameters: {} },
  ],
  Response: [result, { ...result, requestId: "reply", status: "PENDING" }],
  View: [{ perception }],
  Receipt: [
    receipt,
    {
      ...receipt,
      request: free,
      fingerprint: "test-b",
      result: { ...result, requestId: "free", status: "PENDING" },
    },
  ],
  Candidate: [
    {
      requestId: "free",
      revision: 0,
      versions,
      steps: [{ seconds: 2, changes: [], perception: [] }],
    },
  ],
  Session: [
    {
      sessionId: "internal",
      speakerId: "he",
      listenerId: "visitor",
      graphVersion: 1,
      cursor: "ask",
      status: "ACTIVE",
      choices: [{ reply: "是河埠。", target: "end" }],
      revision: 0,
    },
  ],
  Progress: [
    {
      speaker: "he",
      listener: "visitor",
      topic: "work",
      said: [],
      effects: [],
      lastClock: 0,
    },
  ],
  Holding: [holding],
  Interaction: [
    {
      eventId: "heard",
      seq: 1,
      revision: 1,
      clock: 2,
      requestId: "free",
      actors: ["he", "visitor"],
      witnesses: [],
      contacts: [],
      effects: [],
    },
  ],
  Impression: [
    {
      observer: "he",
      subject: "visitor",
      tags: ["asked"],
      evidence: ["heard"],
      throughSeq: 1,
      version: 1,
    },
  ],
  Job: [{ ...range, fromSeqExclusive: 0, status: "READY", retries: 0 }],
  Patch: [{ ...range, evidence: ["heard"], addTags: ["asked"], future: graph }],
  Deferred: [
    unknown,
    { state: "NOT_APPLICABLE" },
    { state: "UNBUILT" },
    { state: "KNOWN", value: 0 },
    { state: "KNOWN", value: false },
    { state: "KNOWN", value: [] },
  ],
  Change: [{ op: "CONTACT", actor: "visitor", knowledge: "local" }],
} satisfies { [K in keyof C]: C[K][] };
