"use client";

import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { succeeded, type Deployment } from "../lib/models";

const dayName = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });

function dayKey(date: Date) { return [date.getFullYear(), date.getMonth(), date.getDate()].join("-"); }

export default function ReleaseTrend({ data }: { data: Deployment[] }) {
  const days = useMemo(() => {
    const today = new Date();
    const timeline = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(today);
      day.setDate(today.getDate() - 6 + index);
      return { id: dayKey(day), label: dayName.format(day), successful: 0, remaining: 0 };
    });
    const lookup = new Map(timeline.map(day => [day.id, day]));
    data.forEach(item => {
      if (!item.createdAt) return;
      const day = lookup.get(dayKey(new Date(item.createdAt)));
      if (day) {
        if (succeeded(item.status)) day.successful++;
        else day.remaining++;
      }
    });
    return timeline;
  }, [data]);

  return <div className="chart" aria-label="近七天每日发布数">
    <ResponsiveContainer width="100%" height="100%" minWidth={1} initialDimension={{ width: 360, height: 146 }}>
      <BarChart data={days} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} maxBarSize={31}>
        <CartesianGrid vertical={false} stroke="var(--line)" />
        <XAxis dataKey="label" axisLine={false} tickLine={false} tickMargin={6} tick={{ fill: "var(--muted)", fontSize: 11 }} height={22} />
        <YAxis width={24} axisLine={false} tickLine={false} tick={{ fill: "var(--muted)", fontSize: 11 }} allowDecimals={false} domain={[0, value => Math.max(1, value)]} />
        <Tooltip cursor={{ fill: "var(--subtle)" }} contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", color: "var(--text)", borderRadius: 8 }} />
        <Bar dataKey="successful" name="发布成功" stackId="activity" fill="var(--chart-success)" isAnimationActive={false} />
        <Bar dataKey="remaining" name="其他发布" stackId="activity" fill="var(--chart-other)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
