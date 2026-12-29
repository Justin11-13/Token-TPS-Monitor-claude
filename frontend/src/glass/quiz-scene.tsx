import { chinese, tr } from "@/lib/language";
import { useId, type CSSProperties } from "react";
import type { IntelligenceStatus, ProviderId, PuzzleActivity } from "@/lib/types";
import { fmtDuration } from "@/lib/format";
import "./quiz-scene.css";

const symbols: Record<string, string> = {
  Science: "λ", Software: "</>", Finance: "$", Health: "+", Humanities: "Aa", Law: "§",
  Calculation: "x²", Counting: "#", Logic: "∴", "Code tracing": "{ }", "State tracking": "↻", Planning: "↗",
};

const phases: Record<string, string> = {
  starting: tr("Preparing"), waiting: tr("Waiting for a reply"), reasoning: tr("Reasoning"), writing: tr("Writing the answer"),
};

const actions: Record<string, string> = {
  Science: "orbit", Software: "build", Finance: "coins", Health: "pulse", Humanities: "read", Law: "judge",
  Calculation: "calculate", Counting: "count", Logic: "weigh", "Code tracing": "type",
  "State tracking": "shuffle", Planning: "route", "rolling-die": "roll", "best-load": "pack",
};

// Decorative gestures only. They never use an answer or model thoughts.
function Task({ action, paint }: { action: string; paint: (key: string) => string }) {
  const shell = paint("shell"), ink = paint("ink"), dark = "#18344e", gold = "#ffca79";
  const hand = (x: number, y: number, motion = "", point = false) => (
    <g transform={`translate(${x} ${y})`}>
      <g className={motion} strokeLinecap="round">
        <ellipse rx="15" ry="11" fill={shell} stroke="#8299b0"/>
        {point && <path d="M-7 0l-14 8" stroke={shell} strokeWidth="8"/>}
        <path d="M-10 2l7 2m-5 2 6 2" stroke="#7894ad" strokeWidth="1.5"/>
        <path d="M-8-5q7-5 13-1" stroke="white" strokeWidth="2"/>
      </g>
    </g>
  );
  switch (action) {
    case "orbit": return <>
      <g transform="translate(147 131)">
        <circle r="28" fill={paint("light")}/>
        <g className="desk-orbit">
          {[0, 60, 120].map((angle, i) => <g key={angle} transform={`rotate(${angle})`}>
            <ellipse rx="34" ry="13" stroke={dark} strokeWidth="3.4"/>
            <ellipse rx="34" ry="13" stroke="var(--signal)" strokeWidth="1.8"/>
            <circle cx={i === 0 ? -34 : 34} r="4" fill={gold} stroke={dark}/>
          </g>)}
        </g>
        <circle r="8" fill={ink} stroke={dark} strokeWidth="1.5"/>
      </g>
      {hand(95,133,"orbit-left")}{hand(199,133,"orbit-right")}
    </>;
    case "build": return <>
      <rect x="109" y="101" width="81" height="55" rx="8" fill={dark} stroke={shell} strokeWidth="3"/>
      <path d="M117 110h2m5 0h2m5 0h2" stroke={gold} strokeWidth="3" strokeLinecap="round"/>
      <path d="M119 118h12l7 6-7 6h-12Zm0 15h23l7 6-7 6h-23Z" fill={ink}/>
      <path d="M147 125v15h30v-15Z" stroke="#86bdd4" strokeDasharray="3 3"/>
      {hand(98,138)}
      <g className="desk-build">
        <path d="M147 125h30v15h-30l7-7Z" fill={gold} stroke="#fff0bd"/>
        <path d="M166 128l-3 9m-3-7-3 3 3 2m10-5 3 3-3 2" stroke={dark} strokeWidth="1.6"/>
        {hand(187,128)}
      </g>
    </>;
    case "coins": return <>
      <path d="M114 129l15-13 12 6 28-15m-12-1 12 1-2 11" stroke={dark} strokeWidth="5" strokeLinejoin="round"/>
      <path d="M114 129l15-13 12 6 28-15m-12-1 12 1-2 11" stroke="#64deb1" strokeWidth="3" strokeLinejoin="round"/>
      {[1,2,4].map((height, i) => <g key={height} transform={`translate(${116 + i * 32} 152)`}>
        {Array.from({length: height}, (_, j) => <g key={j} transform={`translate(0 ${-6 * j})`}>
          <rect x="-13" y="-5" width="26" height="8" rx="4" fill="#c88339" stroke="#63431f"/>
          <ellipse cy="-4" rx="13" ry="3.5" fill={gold} stroke="#ffe8ac"/>
        </g>)}
      </g>)}
      {hand(88,141)}
      <g className="desk-coins">
        <ellipse cx="180" cy="124" rx="13" ry="4" fill={gold} stroke="#9e6027" strokeWidth="2"/>
        {hand(192,116)}
      </g>
    </>;
    case "pulse": return <>
      <rect x="98" y="107" width="97" height="49" rx="10" fill={dark} stroke={shell} strokeWidth="4"/>
      <path d="M105 123h82m-82 10h82m-82 10h82m-65-32v40m20-40v40m20-40v40m20-40v40" stroke="#bedcff" opacity=".18"/>
      <path className="desk-pulse" pathLength="1" d="M105 134h15l6-8 7 8h6l6-18 7 30 7-19 6 7h22" stroke="#70f3bc" strokeWidth="3" strokeLinejoin="round"/>
      <g className="pulse-heart"><path d="M216 118c-26-15-8-30 0-19 9-11 26 4 0 19Z" fill="#ff7d8c" stroke="#ffd2d9"/></g>
      {hand(93,139)}{hand(212,128,"pulse-hand")}
    </>;
    case "read": return <>
      <path d="M92 116q30-4 55 8 25-12 55-8v36q-33-4-55 7-25-10-55-7Z" fill="#835433" stroke={gold} strokeWidth="3"/>
      <path d="M98 112q24-3 49 8 25-11 49-8v35q-25-3-49 7-24-10-49-7Z" fill="#fff2cf"/>
      <path d="M105 121l33 5m-33 3 33 5m-33 3 23 4m28-15 32-5m-32 13 32-5m-32 13 22-4" stroke="#ad8565" strokeWidth="2"/>
      <path className="desk-read-page" d="M147 120q22-19 45-13v34q-19 0-45 13Z" fill="#fbd892" stroke="#c5985e"/>
      <path d="M147 120v34" stroke="#976a45" strokeWidth="2"/>
      {hand(90,135)}{hand(207,133,"page-hand")}
    </>;
    case "judge": return <>
      <rect x="99" y="148" width="67" height="9" rx="4" fill="#794831" stroke={gold}/>
      <ellipse cx="132" cy="147" rx="32" ry="5" fill="#ba7552" stroke={gold}/>
      <g className="desk-judge">
        <path d="M133 126h66" stroke="#733d27" strokeWidth="9" strokeLinecap="round"/>
        <rect x="119" y="111" width="26" height="31" rx="4" fill="#8e4d32" stroke="#68341c"/>
        <path d="M117 114h30m-30 24h30" stroke={gold} strokeWidth="5" strokeLinecap="round"/>
        {hand(186,126)}
      </g>
      <path className="judge-spark" d="M108 132l-8-8m4 16-12-2m65-6 7-6" stroke={gold} strokeWidth="3" strokeLinecap="round"/>
      {hand(86,147)}
    </>;
    case "calculate": return <>
      <rect x="103" y="105" width="86" height="54" rx="10" fill={dark}/>
      <rect x="103" y="102" width="86" height="54" rx="10" fill={shell}/>
      <rect x="111" y="107" width="69" height="12" rx="4" fill={dark}/>
      <path className="desk-display" d="M133 113h8m5 0h8m5 0h5m5 0h5" stroke={ink} strokeWidth="4" strokeLinecap="round"/>
      {Array.from({length: 12}, (_, i) => <rect key={i} x={112 + i % 4 * 17} y={122 + Math.floor(i / 4) * 10} width="14" height="8" rx="2.5" fill={i % 4 === 3 ? gold : dark}/>)}
      {hand(99,131)}{hand(191,128,"desk-tap",true)}
    </>;
    case "count": return <>
      <rect x="93" y="104" width="108" height="50" rx="9" fill={dark} stroke={shell} strokeWidth="5"/>
      {[0,1,2].map(row => <g key={row} transform={`translate(0 ${115 + row * 14})`}>
        <path d="M95 0h104" stroke="#9db5cd" strokeWidth="2"/>
        {[0,1,2,3,4].map(i => <ellipse key={i} cx={106 + i * 12 + (i > 2 ? 35 : 0)} rx="5.6" ry="6.5"
          fill={row === 1 ? gold : ink} className={row === 1 && i === 2 ? "desk-slide" : ""}/>)}
      </g>)}
      {hand(93,143)}{hand(156,121,"desk-slide",true)}
    </>;
    case "weigh": return <>
      <g className="desk-weigh">{hand(74,118)}<circle cx="74" cy="94" r="13" fill={ink} stroke="#b9faff"/></g>
      <g className="desk-weigh opposite">{hand(218,118)}<path d="M204 106l14-24 14 24Z" stroke="#ffe2b0" strokeWidth="2" strokeLinejoin="round" fill={gold}/></g>
    </>;
    case "type": return <>
      <rect x="204" y="87" width="60" height="49" rx="8" fill={dark} stroke={ink} strokeWidth="2"/>
      <path d="M213 95h1m5 0h1m5 0h1" stroke={gold} strokeWidth="3" strokeLinecap="round"/>
      <path d="M214 105h18m-12 7h30m-30 7h19m-25 7h11" stroke="#90bcd4" strokeWidth="3" strokeLinecap="round"/>
      <rect className="desk-scan" x="209" y="101" width="49" height="8" rx="3" fill="var(--signal)" opacity=".5"/>
      <path d="M101 133h92l20 23H81Z" fill={dark} stroke={shell} strokeWidth="3" strokeLinejoin="round"/>
      <path d="M104 138h86m-92 6h98m-104 6h110" stroke={ink} strokeWidth="4" strokeDasharray="8 3"/>
      {hand(120,129,"desk-type")}{hand(174,129,"desk-type opposite")}
    </>;
    case "shuffle": return <>{[0,1,2].map(i => (
      <g key={i} transform={`translate(${104 + i * 43} 151)`}>
        <g className={["desk-front", "", "desk-back"][i]}>
          <path d="M-16 0l5-28q11-5 22 0l5 28q-16 6-32 0Z" fill={[gold, ink, shell][i]} stroke={dark} strokeWidth="1.5"/>
          <path d="M-16-2q16 5 32 0" stroke="white" strokeWidth="3" strokeLinecap="round"/>
          {i !== 1 && hand(0,-32)}
        </g>
      </g>))}</>;
    case "roll": return <>
      {hand(91,134,"desk-push")}{hand(202,134,"desk-push opposite")}
      <g transform="translate(119 137)"><g className="desk-roll">
        <rect x="-15" y="-14" width="30" height="32" rx="6" fill="var(--accent-ink)"/>
        <rect x="-15" y="-16" width="30" height="30" rx="6" fill={shell} stroke="#ecfbff"/>
        <path d="M-8-9h.1M-8 7h.1M8-9h.1M8 7h.1M0-1h.1" stroke={dark} strokeWidth="5" strokeLinecap="round"/>
      </g></g>
    </>;
    case "route": return <>
      <path d="M87 125l40-8 44 8 31-7 20 31-44 9-50-7-54 7Z" fill={shell} stroke="white"/>
      <path d="M127 117l44 8 7 33-50-7Z" fill="#7294ad" opacity=".45"/>
      <path d="M109 145l29-16 24 12 26-11" stroke={dark} strokeWidth="2" strokeDasharray="3 4"/>
      <path className="desk-route" d="M109 145l29-16 24 12 26-11" stroke="var(--accent-ink)" strokeWidth="4" pathLength="1"/>
      <circle cx="109" cy="145" r="4" fill={dark}/><circle cx="188" cy="130" r="5" fill={gold} stroke={dark}/>
      {hand(81,133)}{hand(130,137,"desk-trace",true)}
    </>;
    case "pack": return <>
      {[0,1,2].map(i => <g key={i} transform={`translate(${109 + i * 37} 129)`}>
        <g className={i === 2 ? "desk-pack" : ""}>
          <rect width="34" height="26" rx="4" fill={i === 2 ? gold : ink} stroke={dark} strokeWidth="1.5"/>
          <path d="M14 1h6v10l-3-2-3 2Z" fill="#fff6de"/>
          <path d="M6 20h9" stroke={dark} strokeWidth="2" strokeLinecap="round"/>
          {i === 2 && hand(30,0)}
        </g>
      </g>)}
      {hand(99,137)}
    </>;
    default: return <>{hand(96,134)}{hand(198,134)}</>;
  }
}

function Desk({ symbol, finished, action }: { symbol: string; finished: boolean; action: string }) {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg className="quiz-desk" viewBox="0 0 320 184" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id + "-shell"} x1=".2" y1="0" x2=".66" y2="1">
          <stop stopColor="#fff" /><stop offset=".36" stopColor="#eaf5ff" /><stop offset=".8" stopColor="#9fb5ca" /><stop offset="1" stopColor="#61788e" />
        </linearGradient>
        <linearGradient id={id + "-mask"} x2=".28" y2="1">
          <stop stopColor="#3d5770" /><stop offset=".44" stopColor="#142d46" /><stop offset="1" stopColor="#07131f" />
        </linearGradient>
        <linearGradient id={id + "-ink"} x1="0" y1="0" x2="1" y2=".7">
          <stop stopColor="#fff" /><stop offset=".4" stopColor="var(--signal)" /><stop offset="1" stopColor="var(--accent-ink)" />
        </linearGradient>
        <radialGradient id={id + "-light"}>
          <stop stopColor="var(--signal)" stopOpacity=".45"/><stop offset="1" stopColor="var(--signal)" stopOpacity="0"/>
        </radialGradient>
      </defs>
      <ellipse cx="156" cy="96" rx="143" ry="92" fill={paint("light")} opacity=".42"/>
      <g stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
        <path opacity=".27" strokeDasharray="2 7" d="M27 128C-11 16 168 98 230 38S326 95 284 125"/>
        <path opacity=".58" d="M49 66v10m-5-5h10M239 96v10m-5-5h10M193 15v7m-3.5-3.5h7"/>
        <circle cx="61" cy="101" r="3"/><circle cx="282" cy="75" r="2"/>
      </g>
      <g className="quiz-symbol">
        <path d="M209 31a17 17 0 0 1 17-17h23a17 17 0 0 1 17 17v12a17 17 0 0 1-17 17h-22l-14 9 2-13a17 17 0 0 1-6-13Z" fill="var(--plot-surface)" fillOpacity=".8" stroke="currentColor" strokeOpacity=".6"/>
        <text x="237" y="45" textAnchor="middle" fontSize="24" fontWeight="650" fill="currentColor">{symbol}</text>
      </g>
      <path d="M105 136q-1-40 32-42h18q33 2 34 42" fill={paint("shell")} />
      <path d="M119 99q21 23 43 0" stroke="#56728c" strokeWidth="9" />
      <path d={action === "weigh" ? "M119 116Q96 149 75 118M176 116Q199 149 218 118" : "M119 116Q79 121 98 136L122 129M176 116Q215 121 196 136L172 129"} stroke={paint("shell")} strokeWidth="16" strokeLinecap="round"/>
      <g className="quiz-head">
        <path d="M121 38l-6-16" stroke="#9db8cc" strokeWidth="4"/>
        <circle cx="114" cy="19" r="13" fill={paint("light")}/><circle cx="114" cy="19" r="5" fill={paint("ink")} stroke="#fff" strokeWidth="1.5"/>
        <rect x="80" y="60" width="24" height="34" rx="12" fill={paint("shell")}/>
        <rect x="88" y="30" width="113" height="81" rx="34" fill={paint("shell")} stroke="#e5f6ff" strokeWidth="1.4"/>
        <path d="M107 43q27-16 68-4" stroke="white" strokeWidth="3" strokeLinecap="round" opacity=".8"/>
        <rect x="103" y="45" width="91" height="57" rx="25" fill={paint("mask")} stroke="#688199" strokeWidth="2.6" />
        <path d="M111 68q3-18 25-18h25q-34 5-46 27Z" fill="white" opacity=".12"/>
        <rect x="191" y="60" width="16" height="32" rx="8" fill={paint("shell")} />
        <path d="M200 69v13" stroke="var(--accent-ink)" strokeWidth="4.5" strokeLinecap="round"/>
        <g className="quiz-eyes">
          <ellipse cx="134" cy="77" rx="18" ry="19" fill={paint("light")}/>
          <ellipse cx="169" cy="77" rx="18" ry="19" fill={paint("light")}/>
          {finished
            ? <path d="M127 79q7-13 14 0m21 0q7-13 14 0" stroke="var(--signal)" strokeWidth="5" strokeLinecap="round"/>
            : <g fill="var(--signal)"><rect x="129" y="68" width="9" height="17" rx="4.5"/><rect x="164" y="68" width="9" height="17" rx="4.5"/></g>}
        </g>
        <path d="M147 88q4 4 9 0" stroke="var(--signal)" strokeWidth="2.2" strokeLinecap="round"/>
      </g>
      <ellipse cx="147" cy="164" rx="102" ry="8" fill="#051827" opacity=".18"/>
      <path d="M33 135h218l35 26H8Z" fill="currentColor" opacity=".15" />
      <path d="M9 161h276" stroke="currentColor" strokeOpacity=".55" strokeLinecap="round"/>
      <g key={action} className="desk-task"><Task action={action} paint={paint}/></g>
    </svg>
  );
}

type SceneProps = { status: IntelligenceStatus; provider: ProviderId; stopping: boolean };

export function QuizScene(props: SceneProps) {
  const { running, run } = props.status;
  const active = running ? run?.activities ?? (run?.activity ? [run.activity] : []) : [];
  return (
    <div className="quiz-desks" data-parallel={active.length > 1}>
      {active.length ? active.map((activity) =>
        <Puzzle key={activity.question_id} {...props} activity={activity} />
      ) : <Puzzle {...props} />}
    </div>
  );
}

function Puzzle({ status, provider, stopping, activity }: SceneProps & { activity?: PuzzleActivity }) {
  const { running, questions } = status;
  const run = status.run?.provider === provider ? status.run : null;
  const done = !running && run?.status === "done" && run.answers.length > 0;
  if (!questions.length) return null;
  const count = run?.answers.length ?? 0;
  const index = activity ? questions.findIndex(q => q.id === activity.question_id) : count;
  const q = running && (activity || !run?.activities) ? questions[index] : undefined;
  const category = q?.category;
  const action = q && !stopping ? actions[q.id] ?? actions[q.category] ?? "rest" : "rest";
  const phase = stopping ? tr("Stopping") : !q ? tr("Finishing") : phases[activity?.phase ?? "starting"] ?? "Working";
  const correct = run?.answers.filter((a) => a.outcome === "correct").length;
  const domainLabel: Record<string, string> = { Science: "科学", Software: "软件工程", Finance: "金融", Health: "健康", Humanities: "人文社科", Law: "法律", Calculation: "计算", Counting: "计数", Logic: "逻辑", "State tracking": "状态追踪", "Code tracing": "代码追踪", Planning: "规划" };
  const label = (name: string) => chinese ? domainLabel[name] ?? name : name;
  const title = running ? q?.title ?? "Checking results" : done ? tr("Test complete") : tr("Ready to solve");
  const accent = `var(--${provider})`;
  const skills = [...new Set(questions.map((question) => question.category))];
  return (
    <div className="quiz-scene" data-action={action}
      data-provider={provider} style={{ "--accent-ink": accent } as CSSProperties}>
      <Desk action={action} symbol={category ? symbols[category] ?? "?" : done ? "✓" : "?"} finished={done} />
      <div className="quiz-copy">
        <div className="quiz-caption">
          {q ? `${chinese ? "题目" : "Question"} ${index + 1} / ${questions.length}` : running ? tr("Scoring") : done ? `${correct} correct · ${count} replies` : chinese ? `${questions.length} 题 · ${skills.length} 个领域` : `${questions.length} questions · ${skills.length} skills`}
          {category && <span>{label(category)}{q?.id.startsWith("aa-") && ` · AA #${q.id.slice(3)}`}</span>}
        </div>
        <h3 key={title}>{title}</h3>
        {activity && <div className="quiz-body" key={activity.question_id} tabIndex={0} role="region" aria-label={tr("Current puzzle")}>{activity.body}</div>}
        {running ? (
          <div className="quiz-phase">
            <span className="quiz-bars" aria-hidden="true"><i/><i/><i/><i/></span>
            {phase}{activity && <span className="num">{fmtDuration(activity.elapsed_ms / 1000)}</span>}
          </div>
        ) : <p className="g-quiet">{skills.map(label).join("  ·  ")}</p>}
      </div>
    </div>
  );
}
