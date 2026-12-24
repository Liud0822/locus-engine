import type { ExpansionData } from "../src/tianli/branches.ts";
// Isolated offline author, only used by explicit demo mode.
export const sample: ExpansionData[] = [
  {
    frontier: "frontier-stone",
    world: {
      places: [
        {
          id: "stone-yard",
          name: "旧磨房",
          description: "沿小路走到旧磨房，檐下挂着一块褪色的木牌。",
        },
      ],
      roads: [{ from: "stone-shed", to: "stone-yard", seconds: 4 }],
      people: [
        {
          id: "stone-worker",
          name: "缇兰",
          alias: "磨工",
          at: "stone-yard",
          intro: "一位磨工正弯腰整理旧纸。",
          background: "在旧磨房谋生。洛岑替她重刻过磨纹，旧账尚有争议。",
          related: "luocen",
          relation: "洛岑替她重刻过磨纹，旧账尚有争议",
          greeting: "我叫缇兰，在这儿做了好些年了。",
        },
      ],
      jobs: [
        {
          id: "stone-goods",
          label: "磨纹纸样",
          detail: "纸上拓着深浅不一的放射纹。",
          seller: "stone-worker",
          recipient: "luocen",
          price: 1,
          reward: 2,
          pitch: "一文一份。带去给洛岑能换两文，路费算你的。",
          done: "这份磨纹纸样我已收下，先留着和旧的比对。",
        },
      ],
      updates: [],
    },
    steps: [
      {
        key: "mark",
        speaker: "luocen",
        after: [],
        question: "这道粉线，能再指给我看吗？",
        afterIntro: "",
        answer:
          "石匠的指尖沿断面走了一截。“线是昨儿划的。你要问我每回都准不准，光看这块可不成。那天我闺女也在料桌边。要看旧磨纹，棚后头旧磨房的缇兰还留着纸样。”",
      },
      {
        key: "order",
        speaker: "fulan",
        after: ["mark"],
        question: "昨天石料试开之前，粉线就有了吗？",
        afterIntro: "",
        answer: "她停下手里的活。“先有线，后动锤。我能作证的也就是这个先后。”",
      },
      {
        key: "check",
        speaker: "luocen",
        after: ["order"],
        question: "下次若先记下你的判断，再开石对照呢？",
        afterIntro: "石匠手边摊开一块记数板，左边写着判断，右边还空着。",
        answer:
          "石匠取出记数板。“得连我瞧错的也记上。”他把两手一摊。“光捡对的说，那不叫比。”",
      },
    ],
  },
  {
    frontier: "frontier-wedges",
    world: {
      places: [
        {
          id: "wedges-yard",
          name: "柳条铺",
          description: "沿小路走到柳条铺，檐下挂着一块褪色的木牌。",
        },
      ],
      roads: [{ from: "rest-yard", to: "wedges-yard", seconds: 4 }],
      people: [
        {
          id: "wedges-worker",
          name: "代桑",
          alias: "篾匠",
          at: "wedges-yard",
          intro: "一位篾匠正弯腰整理旧纸。",
          background: "在柳条铺谋生。常替柯芮编补院中破损的筐盖。",
          related: "kerui",
          relation: "常替柯芮编补院中破损的筐盖",
          greeting: "我叫代桑，在这儿做了好些年了。",
        },
      ],
      jobs: [
        {
          id: "wedges-goods",
          label: "柳编筐盖",
          detail: "新编的细柳条还有些潮。",
          seller: "wedges-worker",
          recipient: "kerui",
          price: 1,
          reward: 2,
          pitch: "一文一份。带去给柯芮能换两文，路费算你的。",
          done: "这份柳编筐盖我已收下，先留着和旧的比对。",
        },
      ],
      updates: [],
    },
    steps: [
      {
        key: "rail",
        speaker: "kerui",
        after: [],
        question: "木楔收齐了，木栏也就修好了？",
        afterIntro: "",
        answer:
          "“东西齐了，手上的活还没做呢。”她朝院边指了指。“墙是墙，栏是栏，可别混成一桩。”",
      },
      {
        key: "wood",
        speaker: "fulan",
        after: ["rail"],
        question: "你做木楔，也跟父亲一起做石活吗？",
        afterIntro: "",
        answer:
          "“他选石，我理料记账。木头这点小活我也做。还想瞧瞧别人家的手艺。”",
      },
    ],
  },
  {
    frontier: "frontier-settlement",
    world: {
      places: [
        {
          id: "settlement-yard",
          name: "秤房",
          description: "沿小路走到秤房，檐下挂着一块褪色的木牌。",
        },
      ],
      roads: [{ from: "road-shelter", to: "settlement-yard", seconds: 4 }],
      people: [
        {
          id: "settlement-worker",
          name: "文安",
          alias: "司秤人",
          at: "settlement-yard",
          intro: "一位司秤人正弯腰整理旧纸。",
          background: "在秤房谋生。塞恩替秤房运过几趟粮，留有过秤记录。",
          related: "saien",
          relation: "塞恩替秤房运过几趟粮，留有过秤记录",
          greeting: "我叫文安，在这儿做了好些年了。",
        },
      ],
      jobs: [
        {
          id: "settlement-goods",
          label: "空白秤单",
          detail: "纸角压有半枚细印。",
          seller: "settlement-worker",
          recipient: "saien",
          price: 1,
          reward: 2,
          pitch: "一文一份。带去给塞恩能换两文，路费算你的。",
          done: "这份空白秤单我已收下，先留着和旧的比对。",
        },
      ],
      updates: [],
    },
    steps: [
      {
        key: "rent",
        speaker: "saien",
        after: [],
        question: "刚搬来时，在哪里落脚？",
        afterIntro: "",
        answer:
          "“我现在租的是柯芮院里的地方。有个住处和有自个儿的院子，差得远哩。”",
      },
      {
        key: "trust",
        speaker: "kerui",
        after: ["rent"],
        question: "租住在院里就能请你作保吗？",
        afterIntro: "",
        answer: "她摇摇头。“房钱是房钱，替人作保，那要担的是另一份心。”",
      },
    ],
  },
];

export function renewal(frontier: string, speaker: string): ExpansionData {
  const n = String(Number.parseInt(frontier.slice(6), 10));
  return {
    frontier,
    world: { places: [], roads: [], people: [], jobs: [], updates: [] },
    steps: [
      {
        key: "ledger",
        speaker,
        after: [],
        question: "旧账里第" + n + "页是谁记的？",
        afterIntro: "",
        answer: "“字迹不是我的。你得问问院里管账的人。”",
      },
      {
        key: "witness",
        speaker: "kerui",
        after: ["ledger"],
        question: "第" + n + "页的账能作凭据吗？",
        afterIntro: "",
        answer: "“先得找齐两边的凭条。只拿一边的来，谁敢认？”",
      },
    ],
  };
}
