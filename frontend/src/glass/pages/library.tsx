import { useQuery } from "@tanstack/react-query";
import { ArrowRight, BookOpen, ChevronDown, Layers, Library, Search, Telescope } from "lucide-react";
import { useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { get } from "@/lib/api";
import { chinese, tr } from "@/lib/language";
import { counts, modes, purpose } from "@/lib/question-sets";
import type { QuizSuite } from "@/lib/types";
import { Button, Loading, PageHead, Pane, Picker, Problem, Section } from "../ui";
import { PAGE_SIZE, Pagination } from "../pagination";
import "./library.css";

type Item = { id: string; category: string; title: string; body: string; suites: QuizSuite[] };
const icons = { standard: BookOpen, advanced: Layers, professional: Telescope, full: Library };
const names: Record<string, string> = {
  Calculation: "计算", Counting: "计数", Logic: "逻辑", "Code tracing": "代码追踪", "State tracking": "状态追踪",
  Planning: "规划", Science: "科学", Software: "软件工程", Finance: "金融", Health: "健康", Humanities: "人文社科", Law: "法律",
};
const label = (category: string) => chinese ? names[category] ?? category : category;

export function LibraryPage() {
  const { data, error } = useQuery({
    queryKey: ["question-library"], queryFn: () => get<Item[]>("library"), staleTime: Infinity,
  });
  const [suite, setSuite] = useState<QuizSuite | null>(null);
  const [domain, setDomain] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const listTop = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { search } = useLocation();
  if (error) return <Problem error={error} />;
  if (!data) return <Loading />;
  const pool = suite ? data.filter(q => q.suites.includes(suite)) : data;
  const domains = Array.from(new Set(pool.map(q => q.category)));
  const term = query.trim().toLowerCase();
  const aa = /^aa\s*[-#\uFF03]?\s*(\d+)$/.exec(term);
  const matches = pool.filter(q => (!domain || q.category === domain) &&
    (aa ? q.id === "aa-" + Number(aa[1]) :
      [q.id, q.title, q.category, label(q.category), q.body].some(s => s.toLowerCase().includes(term))));
  const start = (page - 1) * PAGE_SIZE;
  const goTo = (next: number) => {
    if (next === page) return;
    setPage(next);
    requestAnimationFrame(() => {
      listTop.current?.focus({ preventScroll: true });
      listTop.current?.scrollIntoView({ block: "start" });
    });
  };
  const select = (next: QuizSuite | null) => {
    setSuite(next);
    setDomain("");
    setQuery("");
    setPage(1);
  };
  const placeholder = chinese ? "搜索题目、关键词或 AA 编号" : "Search questions, keywords or AA IDs";
  const selected = suite ?? "advanced";
  return <>
    <PageHead title={tr("Library")} actions={
      <Button variant="ink" onClick={() => navigate({ pathname: "/intelligence", search }, { state: { suite: selected } })}>
        {chinese ? "前往智能测试 · " : "Open test · "}{counts[selected]}<ArrowRight aria-hidden="true" />
      </Button>
    }>
      {data.length}{chinese ? " 道独立题目 · 浏览不消耗额度" : " unique questions · Browsing uses no quota"}
    </PageHead>
    <div className="library-sets">
      {modes.map(({ value, label: title }) => {
        const Icon = icons[value];
        return <button key={value} type="button" className="g-plate" data-lit data-press aria-pressed={suite === value}
          onClick={() => select(value === suite ? null : value)}>
          <Pane /><Icon aria-hidden="true" />
          <strong>{title}</strong><span className="g-quiet">{purpose[value]}</span>
        </button>;
      })}
    </div>
    <Section className="library-sheet">
      <div className="library-tools" ref={listTop} tabIndex={-1}>
        <label><Search aria-hidden="true" /><input type="search" value={query} aria-label={placeholder}
          placeholder={placeholder} onChange={e => { setQuery(e.target.value); setPage(1); }} /></label>
        <Picker label={chinese ? "领域" : "Domain"} value={domain} onChange={v => { setDomain(v); setPage(1); }}
          groups={[{ options: [{ value: "", label: chinese ? "全部领域" : "All domains" },
            ...domains.map(value => ({ value, label: label(value) }))] }]} />
      </div>
      <div className="library-stats">
        <strong aria-live="polite">{matches.length > 0 && <>{start + 1}–{Math.min(start + PAGE_SIZE, matches.length)} / </>}{matches.length}{chinese ? " 题" : " questions"}</strong>
        {(suite || domain || query) && <button className="g-link" onClick={() => select(null)}>{chinese ? "显示全部" : "Show all"}</button>}
        <a className="g-link" href="https://huggingface.co/datasets/ArtificialAnalysis/AA-Omniscience-Public-v1.1" target="_blank" rel="noreferrer">AA-Omniscience v1.1 ↗</a>
      </div>
      {!matches.length && <p className="g-quiet">{chinese ? "未找到匹配的题目。试试英文关键词或切换领域。" : "No matches. Try another keyword or domain."}</p>}
      {matches.slice(start, start + PAGE_SIZE).map(q => <details key={q.id}>
        <summary>
          <span>{label(q.category)}</span><strong>{q.title}</strong>
          <small>{q.id.startsWith("aa-") ? "AA #" + q.id.slice(3) : chinese ? "推理" : "Reasoning"}</small>
          <ChevronDown aria-hidden="true" />
        </summary>
        <p lang="en">{q.body}</p>
        <div className="g-quiet">{modes.filter(m => q.suites.includes(m.value)).map(m => m.label).join("　/　")}</div>
      </details>)}
      <Pagination className="library-pages" page={page} count={matches.length}
        label={chinese ? "题库分页" : "Question pages"} onChange={goTo} />
    </Section>
  </>;
}
