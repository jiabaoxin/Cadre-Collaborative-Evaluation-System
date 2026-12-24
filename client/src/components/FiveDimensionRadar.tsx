import { PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatScore } from '@cadre/shared';

export interface RadarValue {
  itemCode: string;
  title: string;
  shortTitle: string;
  value: number | null;
  maxScore: number;
  comments?: string[];
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: RadarValue & { name: string } }> }) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload;
  return <div className="chart-tooltip"><strong>{item.value === null ? '未评价' : `${formatScore(item.value)} 分`}</strong><span>{item.title}</span></div>;
}

export default function FiveDimensionRadar({ items, title, compact = false }: { items: RadarValue[]; title?: string; compact?: boolean }) {
  const dimensionLabel = `${items.length}维`;
  const chartTitle = title || `${dimensionLabel}评价图`;
  const complete = items.length >= 1 && items.length <= 10 && items.every((item) => item.value !== null && Number.isFinite(item.value));
  const configuredMax = items[0]?.maxScore ?? 3;
  const max = configuredMax > 0 ? configuredMax : 1;
  const data = items.map((item) => ({ ...item, name: item.shortTitle }));
  const summary = items.map((item) => `${item.shortTitle}${item.value === null ? '未评价' : `${formatScore(item.value)}分`}`).join('，');
  const titleId = `radar-${items[0]?.itemCode || 'empty'}`;

  return <section data-testid="five-dimension-radar" className={`radar-module ${compact ? 'radar-compact' : ''}`} aria-labelledby={titleId}>
    <div className="section-heading small"><div><h3 id={titleId}>{chartTitle}</h3><p>共 {items.length} 个评价维度，满分按本周期“优秀”分值计算</p></div></div>
    {!complete ? <div className="radar-incomplete" role="status">{items.length === 0 ? '当前周期尚未配置评价项。' : `全部 ${items.length} 个评价项完成后生成${dimensionLabel}雷达图，未评项目不会按 0 分展示。`}</div> : <>
      <div className="radar-canvas" role="img" aria-label={`${chartTitle}，共${items.length}个评价维度：${summary}`}>
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart data={data} cx="50%" cy="50%" outerRadius={items.length > 6 ? '62%' : '66%'} margin={{ top: 24, right: 34, bottom: 24, left: 34 }}>
            <PolarGrid stroke="#e7e7e7" strokeWidth={1} gridType="polygon" />
            <PolarAngleAxis dataKey="name" tick={{ fill: '#191919', fontSize: items.length > 6 ? 11 : 12 }} tickLine={false} />
            <PolarRadiusAxis domain={[0, max]} tick={false} axisLine={false} tickCount={4} />
            <Tooltip content={<ChartTooltip />} />
            <Radar name="得分" dataKey="value" isAnimationActive={false} stroke="#257de0" strokeWidth={2} fill="#257de0" fillOpacity={0.1}
              dot={{ r: 4, fill: '#257de0', stroke: '#ffffff', strokeWidth: 2 }} activeDot={{ r: 6, fill: '#257de0', stroke: '#ffffff', strokeWidth: 2 }} />
          </RadarChart>
        </ResponsiveContainer>
      </div>
      <div className="sr-only" tabIndex={0} aria-label={`键盘可读图表摘要：${summary}`}>图表数据已在下方列表完整列出。</div>
    </>}
    <ul className="radar-values" aria-label={`${items.length}个评价维度数值列表`}>
      {items.map((item) => <li key={item.itemCode} data-testid={`radar-value-${item.itemCode}`}>
        <span title={item.title}>{item.shortTitle}</span>
        {item.comments && item.comments.length > 0 && <div className="radar-value-comments" data-testid={`radar-comment-${item.itemCode}`}>{item.comments.map((comment, index) => <p key={index}>{comment}</p>)}</div>}
        <strong>{item.value === null ? '未评价' : formatScore(item.value)}</strong>
      </li>)}
    </ul>
  </section>;
}
