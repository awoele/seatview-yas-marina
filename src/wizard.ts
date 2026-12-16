/**
 * E5: 座位推荐向导 —— 按预算和偏好推荐最佳座位
 *
 * 步进式全屏问卷（3步），每步实时更新 3D 视角到推荐区域。
 * 结果页推荐 Top 3 区域，每个带数据和一句话评价。
 */
import type { Dataset, Grandstand, Section } from "./types";
import type { VenueHeatmap } from "./heatmap";
import { nearestSeat } from "./seats";

/** 预算档位 */
export type Budget = "economy" | "standard" | "premium";
/** 偏好标签 */
export type Pref = "overtake" | "pitlane" | "start" | "screen" | "shade" | "access";
/** 人群 */
export type Crowd = "family" | "couple" | "hardcore" | "firsttime";

export interface WizardAnswers {
  budget: Budget | null;
  prefs: Set<Pref>;
  crowd: Crowd | null;
}

export interface WizardResult {
  stand: Grandstand;
  sec: Section;
  row: number;
  seat: number;
  score: number;
  pct: number;      // 可见赛道 %
  priceRange: string;
  tagline: string;
}

/** 看台预设的基础推荐属性 */
interface StandProfile {
  id: string;
  budgetTier: Budget;
  tags: Pref[];
  crowds: Crowd[];
  priceLabel: string;
  baseScore: number;
  tagline: string;
}

const PROFILES: StandProfile[] = [
  {
    id: "YMC-MAIN",
    budgetTier: "premium",
    tags: ["pitlane", "start", "screen"],
    crowds: ["hardcore", "couple"],
    priceLabel: "官网 2026 购票页当前未列出",
    baseScore: 85,
    tagline: "正对发车格与维修区出口，日落时分金色光线洒满看台",
  },
  {
    id: "YMC-NORTH",
    budgetTier: "standard",
    tags: ["start", "overtake", "screen", "shade"],
    crowds: ["hardcore", "firsttime"],
    priceLabel: "AED 2,595 起（官网 2026）",
    baseScore: 82,
    tagline: "环绕 T5 发夹弯，重刹超车一览无遗，全场最佳动态视角",
  },
  {
    id: "YMC-WEST",
    budgetTier: "standard",
    tags: ["overtake", "screen", "shade"],
    crowds: ["hardcore", "couple"],
    priceLabel: "AED 3,695 起（West Club，官网 2026）",
    baseScore: 78,
    tagline: "L 形布局正对 1.2 km 长直道末端与 T6/T7 组合重刹弯，超车密集且全程遮荫",
  },
  {
    id: "YMC-MARINA",
    budgetTier: "economy",
    tags: ["access", "shade", "screen"],
    crowds: ["family", "firsttime", "couple"],
    priceLabel: "AED 1,995 起（官网 2026）",
    baseScore: 72,
    tagline: "俯瞰亚斯游艇港湾与跨赛道 W 酒店，全场遮荫、氛围轻松，适合第一次来的朋友",
  },
  {
    id: "YMC-SOUTH",
    budgetTier: "economy",
    tags: ["overtake", "shade", "screen", "access"],
    crowds: ["family", "firsttime"],
    priceLabel: "AED 2,095 起（官网 2026）",
    baseScore: 70,
    tagline: "环抱 T9 高速弯并远望游艇码头与 W 酒店，全程遮荫、夜赛灯效开阔",
  },
  {
    id: "YMC-NSTRAIGHT",
    budgetTier: "standard",
    tags: ["overtake", "screen", "shade"],
    crowds: ["hardcore", "firsttime"],
    priceLabel: "AED 2,595 起（Club，官网 2026）",
    baseScore: 66,
    tagline: "5 号弯出弯后的长直道起点，近距离感受全油门加速；单层临时看台，高度为估算",
  },
  {
    id: "YMC-WSTRAIGHT",
    budgetTier: "economy",
    tags: ["overtake", "screen", "shade"],
    crowds: ["hardcore", "firsttime"],
    priceLabel: "AED 2,395 起（官网 2026）",
    baseScore: 64,
    tagline: "长直道末端、6 号弯重刹区之前；单层临时看台，高度为估算",
  },
];

/** 创建空问卷 */
export function createWizardAnswers(): WizardAnswers {
  return { budget: null, prefs: new Set(), crowd: null };
}

/** 根据问卷打分所有看台，返回排序后的 Top N 推荐 */
export function computeRecommendations(
  answers: WizardAnswers,
  ds: Dataset,
  heatmap: VenueHeatmap | null,
  topN = 3,
): WizardResult[] {
  const results: WizardResult[] = [];
  for (const profile of PROFILES) {
    const stand = ds.stands.grandstands.find((g) => g.id === profile.id);
    if (!stand) continue;

    let score = profile.baseScore;

    // 预算匹配
    if (answers.budget) {
      if (answers.budget === profile.budgetTier) score += 15;
      else if (
        (answers.budget === "economy" && profile.budgetTier === "premium") ||
        (answers.budget === "premium" && profile.budgetTier === "economy")
      ) score -= 20;
    }

    // 偏好匹配
    for (const pref of answers.prefs) {
      if (profile.tags.includes(pref)) score += 10;
    }

    // 人群匹配
    if (answers.crowd && profile.crowds.includes(answers.crowd)) score += 12;

    // 从热力图找最佳分区和排
    let bestSec = stand.sections[Math.floor(stand.sections.length / 2)];
    let bestRow = Math.floor(bestSec.rows / 2);
    let bestPct = 0;

    if (heatmap) {
      let topVal = 0;
      for (const st of heatmap.byKey.values()) {
        if (st.stand !== stand) continue;
        if (st.bestLen > topVal) {
          topVal = st.bestLen;
          bestSec = st.sec;
          bestRow = st.bestRow;
          bestPct = st.bestPct;
        }
      }
      // 可见度越高额外加分（全场 0–15 分）
      score += Math.min(15, bestPct * 0.25);
    }

    // 「要遮阳」偏好：优先顶棚覆盖的后排
    if (answers.prefs.has("shade") && stand.roof?.exists) {
      bestRow = Math.max(bestRow, bestSec.rows - Math.max(1, stand.roof.covers_rows_from_back));
    }
    const bestSeat = nearestSeat(bestSec, bestRow, Math.floor(bestSec.seats_per_row / 2));

    results.push({
      stand,
      sec: bestSec,
      row: bestRow,
      seat: bestSeat,
      score,
      pct: bestPct > 0 ? bestPct : (profile.baseScore / 100) * 60 + 15,
      priceRange: profile.priceLabel,
      tagline: profile.tagline,
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, topN);
}

/** 向导步骤定义 */
export const WIZARD_STEPS = [
  {
    id: "budget",
    title: "预算范围",
    subtitle: "选择你的票价承受区间",
    options: [
      { value: "economy" as Budget, label: "经济型", desc: "AED 2,000–2,500", icon: "TIER 1" },
      { value: "standard" as Budget, label: "标准型", desc: "AED 2,500–4,000", icon: "TIER 2" },
      { value: "premium" as Budget, label: "豪华型", desc: "AED 4,000+", icon: "TIER 3" },
    ],
  },
  {
    id: "prefs",
    title: "你最想看什么",
    subtitle: "可多选，我们帮你匹配最佳看台",
    options: [
      { value: "overtake" as Pref, label: "看超车", icon: "BRAKING" },
      { value: "pitlane" as Pref, label: "看进站", icon: "PIT LANE" },
      { value: "start" as Pref, label: "看发车", icon: "GRID" },
      { value: "screen" as Pref, label: "看巨幕", icon: "SCREEN" },
      { value: "shade" as Pref, label: "要遮阳", icon: "SHADE" },
      { value: "access" as Pref, label: "近入口", icon: "ACCESS" },
    ],
  },
  {
    id: "crowd",
    title: "和谁一起去",
    subtitle: "帮你推荐最合适的氛围区域",
    options: [
      { value: "family" as Crowd, label: "家庭出游", icon: "FAMILY" },
      { value: "couple" as Crowd, label: "情侣约会", icon: "COUPLE" },
      { value: "hardcore" as Crowd, label: "硬核车迷", icon: "PRO FAN" },
      { value: "firsttime" as Crowd, label: "第一次来", icon: "FIRST GP" },
    ],
  },
] as const;
