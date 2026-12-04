import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLanguage } from "../Language.js";

export interface ChartPoint {
  label: string;
  value: number;
  /** Longer label for the tooltip and table, e.g. a full date. */
  detail?: string;
}

const navy = "#4f46e5";

/** Arrow keys move the highlighted point, so tooltips work from the keyboard as well as the mouse. */
function chartKeys(count: number, hover: number | null, setHover: (index: number | null) => void) {
  return {
    tabIndex: 0,
    onFocus: () => setHover(hover ?? count - 1),
    onBlur: () => setHover(null),
    onKeyDown: (event: KeyboardEvent) => {
      const current = hover ?? count - 1;
      const next = event.key === "ArrowLeft" ? current - 1 : event.key === "ArrowRight" ? current + 1 : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : null;
      if (next === null) return;
      event.preventDefault();
      setHover(Math.max(0, Math.min(count - 1, next)));
    },
  };
}

/** Keeps an SVG drawn at its container's real width so text stays at its CSS size instead of scaling. */
function useWidth() {
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const element = plot.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.max(280, Math.round(entry.contentRect.width))); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { plot, width };
}

/** Compact rupee axis labels: ₹2.4L, ₹56k, ₹900. */
export function compactRupees(value: number): string {
  if (value >= 100_000) return `₹${(value / 100_000).toFixed(value >= 1_000_000 ? 0 : 1)}L`;
  if (value >= 1_000) return `₹${Math.round(value / 1_000)}k`;
  return `₹${Math.round(value)}`;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(candidate => candidate * power >= value) ?? 10;
  return step * power;
}

function ChartTable({ caption, points, format }: { caption: string; points: ChartPoint[]; format: (value: number) => string }) {
  const { t } = useLanguage();
  return (
    <details className="chart-table">
      <summary>{t("Show as table", "तक्त्यात पहा")}</summary>
      <table>
        <caption className="sr-only">{caption}</caption>
        <tbody>{points.map(point => <tr key={point.label}><th scope="row">{point.detail ?? point.label}</th><td>{format(point.value)}</td></tr>)}</tbody>
      </table>
    </details>
  );
}

/** Vertical bars (or a line) over a category or date axis, single series, with a hover tooltip. */
export function ColumnChart({ title, points, format, axis = compactRupees, kind = "bar", labelEvery = 1 }: {
  title: string;
  points: ChartPoint[];
  format: (value: number) => string;
  axis?: (value: number) => string;
  kind?: "bar" | "line";
  labelEvery?: number;
}) {
  const { t } = useLanguage();
  const [hover, setHover] = useState<number | null>(null);
  const { plot, width } = useWidth();
  const height = 220;
  const left = 52;
  const bottom = 26;
  const top = 10;
  const plotWidth = width - left - 8;
  const plotHeight = height - top - bottom;
  const max = niceMax(Math.max(...points.map(point => point.value), 0));
  const slot = plotWidth / Math.max(points.length, 1);
  const barWidth = Math.max(2, Math.min(36, slot - 2));
  const y = (value: number) => top + plotHeight - (value / max) * plotHeight;
  const x = (index: number) => left + index * slot + slot / 2;
  const ticks = [0, max / 2, max];
  const hovered = hover === null ? null : points[hover];
  return (
    <figure className="chart">
      <div className="chart-plot" ref={plot}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" className="chart-svg" {...chartKeys(points.length, hover, setHover)} aria-label={t(`${title}. ${points.length} values. Use the arrow keys to read each value, or Show as table.`, `${title}. ${points.length} आकडे. प्रत्येक आकडा वाचण्यासाठी बाण कळा वापरा किंवा तक्ता उघडा.`)}>
          {ticks.map(tick => (
            <g key={tick}>
              <line x1={left} x2={width - 8} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? "#94a3b8" : "#e2e8f0"} strokeWidth="1" />
              <text x={left - 8} y={y(tick) + 4} textAnchor="end" className="chart-axis">{axis(tick)}</text>
            </g>
          ))}
          {kind === "bar" ? points.map((point, index) => {
            const barTop = y(point.value);
            const h = top + plotHeight - barTop;
            const r = Math.min(4, h / 2, barWidth / 2);
            const x0 = x(index) - barWidth / 2;
            const base = top + plotHeight;
            return h > 0 ? (
              <path key={point.label} d={`M${x0},${base} V${barTop + r} Q${x0},${barTop} ${x0 + r},${barTop} H${x0 + barWidth - r} Q${x0 + barWidth},${barTop} ${x0 + barWidth},${barTop + r} V${base} Z`} fill={navy} opacity={hover === null || hover === index ? 1 : 0.45} />
            ) : null;
          }) : (
            <>
              <polyline fill="none" stroke={navy} strokeWidth="2" points={points.map((point, index) => `${x(index)},${y(point.value)}`).join(" ")} />
              {points.map((point, index) => <circle key={point.label} cx={x(index)} cy={y(point.value)} r={hover === index ? 5 : 4} fill={navy} stroke="#fff" strokeWidth="2" />)}
            </>
          )}
          {points.map((point, index) => (index % labelEvery === 0 || index === points.length - 1) && (
            <text key={`label-${point.label}`} x={x(index)} y={height - 8} textAnchor="middle" className="chart-axis">{point.label}</text>
          ))}
          {points.map((point, index) => (
            <rect key={`hit-${point.label}`} x={left + index * slot} y={top} width={slot} height={plotHeight} fill="transparent" onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)} />
          ))}
        </svg>
        {hovered && hover !== null && (
          <div className="chart-tooltip" aria-live="polite" style={{ left: `${(x(hover) / width) * 100}%`, top: `${(y(hovered.value) / height) * 100}%` }}>
            <span>{hovered.detail ?? hovered.label}</span>
            <strong>{format(hovered.value)}</strong>
          </div>
        )}
      </div>
      <ChartTable caption={title} points={points} format={format} />
    </figure>
  );
}

/** Ranked horizontal bars with the value written at the end of each bar. */
export function RankedBars({ title, rows, format }: { title: string; rows: (ChartPoint & { color?: string })[]; format: (value: number) => string }) {
  const { t } = useLanguage();
  const max = Math.max(...rows.map(row => row.value), 1);
  return (
    <figure className="chart">
      <ol className="ranked-bars" aria-label={title}>
        {rows.map(row => (
          <li key={row.label}>
            <span className="ranked-label">{row.label}</span>
            <span className="ranked-track" title={`${row.detail ?? row.label}: ${format(row.value)}`}>
              <span className="ranked-fill" style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: row.color ?? navy }} />
            </span>
            <span className="ranked-value">{format(row.value)}</span>
          </li>
        ))}
      </ol>
      {rows.length === 0 && <div className="empty">{t("No sales in this period.", "या कालावधीत विक्री नाही.")}</div>}
    </figure>
  );
}

export interface StackSeries {
  name: string;
  color: string;
}

/** Daily columns stacked by series (for example by branch), with a total in the tooltip and table. */
export function StackedColumnChart({ title, points, series, format, axis = compactRupees, labelEvery = 1 }: {
  title: string;
  points: { label: string; detail?: string; values: number[] }[];
  series: StackSeries[];
  format: (value: number) => string;
  axis?: (value: number) => string;
  labelEvery?: number;
}) {
  const { t } = useLanguage();
  const [hover, setHover] = useState<number | null>(null);
  const { plot, width } = useWidth();
  const height = 240;
  const left = 52;
  const bottom = 26;
  const top = 10;
  const plotWidth = width - left - 8;
  const plotHeight = height - top - bottom;
  const totals = points.map(point => point.values.reduce((sum, value) => sum + value, 0));
  const max = niceMax(Math.max(...totals, 0));
  const slot = plotWidth / Math.max(points.length, 1);
  const barWidth = Math.max(2, Math.min(28, slot - 3));
  const y = (value: number) => top + plotHeight - (value / max) * plotHeight;
  const x = (index: number) => left + index * slot + slot / 2;
  const hovered = hover === null ? null : points[hover];
  const tableRows = points.map((point, index) => ({ label: point.detail ?? point.label, values: point.values, total: totals[index] ?? 0 }));
  return (
    <figure className="chart">
      {series.length > 1 && (
        <div className="chart-legend" aria-hidden="true">
          {series.map(item => <span key={item.name}><span className="legend-swatch" style={{ background: item.color }} />{item.name}</span>)}
        </div>
      )}
      <div className="chart-plot" ref={plot}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" className="chart-svg" {...chartKeys(points.length, hover, setHover)} aria-label={t(`${title}. ${points.length} days. Use the arrow keys to read each day, or Show as table.`, `${title}. ${points.length} दिवस. प्रत्येक दिवस वाचण्यासाठी बाण कळा वापरा किंवा तक्ता उघडा.`)}>
          {[0, max / 2, max].map(tick => (
            <g key={tick}>
              <line x1={left} x2={width - 8} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? "#94a3b8" : "#e2e8f0"} strokeWidth="1" />
              <text x={left - 8} y={y(tick) + 4} textAnchor="end" className="chart-axis">{axis(tick)}</text>
            </g>
          ))}
          {points.map((point, index) => {
            let base = top + plotHeight;
            const x0 = x(index) - barWidth / 2;
            return (
              <g key={point.label} opacity={hover === null || hover === index ? 1 : 0.45}>
                {point.values.map((value, seriesIndex) => {
                  const h = (value / max) * plotHeight;
                  if (h <= 0) return null;
                  base -= h;
                  // A white edge keeps adjacent segments distinct even where the two colours are similar in lightness.
                  return <rect key={series[seriesIndex]?.name ?? seriesIndex} x={x0} y={base} width={barWidth} height={h} fill={series[seriesIndex]?.color ?? navy} stroke="#fff" strokeWidth={1} />;
                })}
              </g>
            );
          })}
          {points.map((point, index) => (index % labelEvery === 0 || index === points.length - 1) && (
            <text key={`label-${point.label}`} x={x(index)} y={height - 8} textAnchor="middle" className="chart-axis">{point.label}</text>
          ))}
          {points.map((point, index) => (
            <rect key={`hit-${point.label}`} x={left + index * slot} y={top} width={slot} height={plotHeight} fill="transparent" onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)} />
          ))}
        </svg>
        {hovered && hover !== null && (
          <div className="chart-tooltip" aria-live="polite" style={{ left: `${(x(hover) / width) * 100}%`, top: `${(y(totals[hover] ?? 0) / height) * 100}%` }}>
            <span>{hovered.detail ?? hovered.label}</span>
            {series.length > 1 && series.map((item, index) => <span key={item.name}>{item.name}: {format(hovered.values[index] ?? 0)}</span>)}
            <strong>{t("Total", "एकूण")} {format(totals[hover] ?? 0)}</strong>
          </div>
        )}
      </div>
      <details className="chart-table">
        <summary>{t("Show as table", "तक्त्यात पहा")}</summary>
        <table>
          <caption className="sr-only">{title}</caption>
          <thead><tr><th scope="col">{t("Day", "दिवस")}</th>{series.length > 1 && series.map(item => <th scope="col" key={item.name}>{item.name}</th>)}<th scope="col">{t("Total", "एकूण")}</th></tr></thead>
          <tbody>{tableRows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>{series.length > 1 && row.values.map((value, index) => <td key={series[index]?.name ?? index}>{format(value)}</td>)}<td>{format(row.total)}</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}

// One hue, light to dark (the app's indigo); the lightest step means "few", empty cells stay blank.
/** Pages can restyle the shades with --heat-1 … --heat-5; the demo keeps these defaults. */
const heatSteps = ["var(--heat-1, #e0e7ff)", "var(--heat-2, #a5b4fc)", "var(--heat-3, #818cf8)", "var(--heat-4, #6366f1)", "var(--heat-5, #4338ca)"];

/** Rows × columns of counts as a shaded table, e.g. bills per weekday and hour. */
export function Heatmap({ title, rows, columns, values, describe, columnsCaption }: {
  title: string;
  rows: string[];
  columns: string[];
  values: number[][];
  /** Full sentence for one cell's tooltip and screen-reader text. */
  describe: (row: number, column: number) => string;
  columnsCaption: string;
}) {
  const { t } = useLanguage();
  const [hover, setHover] = useState<{ row: number; column: number } | null>(null);
  const [showNumbers, setShowNumbers] = useState(false);
  const max = Math.max(1, ...values.flat());
  const step = (value: number) => (value === 0 ? -1 : Math.min(heatSteps.length - 1, Math.floor((value / max) * heatSteps.length - 1e-9)));
  return (
    <figure className="chart heatmap">
      <div className="heatmap-scroll">
        <table onMouseLeave={() => setHover(null)}>
          <caption className="sr-only">{title}</caption>
          <thead><tr><td />{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={row}>
                <th scope="row">{row}</th>
                {columns.map((column, columnIndex) => {
                  const value = values[rowIndex]?.[columnIndex] ?? 0;
                  const shade = step(value);
                  return (
                    <td key={column} className={`heat-cell${shade >= 3 ? " dark" : ""}${hover?.row === rowIndex && hover.column === columnIndex ? " active" : ""}`} style={shade >= 0 ? { background: heatSteps[shade] } : undefined}
                      onMouseEnter={() => setHover({ row: rowIndex, column: columnIndex })} onClick={() => setHover({ row: rowIndex, column: columnIndex })}>
                      <span className={showNumbers ? "" : "sr-only"}>{value}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="heatmap-tip" aria-live="polite">{hover ? describe(hover.row, hover.column) : t("Point at or tap a square to see its number.", "आकडा पाहण्यासाठी चौकोनावर बोट ठेवा किंवा टॅप करा.")}</p>
      <div className="heatmap-foot">
        <span>{columnsCaption}</span>
        <span className="heat-legend" aria-hidden="true">{t("Fewer", "कमी")} {heatSteps.map(color => <i key={color} style={{ background: color }} />)} {t("More bills", "जास्त बिले")}</span>
        <button type="button" className="text-button" aria-pressed={showNumbers} onClick={() => setShowNumbers(!showNumbers)}>{showNumbers ? t("Hide numbers", "आकडे लपवा") : t("Show numbers", "आकडे दाखवा")}</button>
      </div>
    </figure>
  );
}
