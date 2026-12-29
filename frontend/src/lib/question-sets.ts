import { chinese } from "./language";
import type { QuizSuite } from "./types";

export const counts = { standard: 24, advanced: 60, professional: 120, full: 300 };
export const modes = [
  { value: "standard", label: chinese ? "标准 · 24" : "Standard · 24" },
  { value: "advanced", label: chinese ? "进阶 · 60" : "Advanced · 60" },
  { value: "professional", label: chinese ? "专业 · 120" : "Professional · 120" },
  { value: "full", label: chinese ? "完整 · 300" : "Full · 300" },
] satisfies { value: QuizSuite; label: string }[];
export const purpose = chinese
  ? { standard: "日常检测", advanced: "推荐综合评测", professional: "深度评测", full: "完整公开知识题库" }
  : { standard: "Daily check", advanced: "Recommended", professional: "In-depth assessment", full: "Full public bank" };
