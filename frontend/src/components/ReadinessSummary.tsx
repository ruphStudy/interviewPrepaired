import React from 'react';
import { useChartTheme } from '../config/chartTheme';

/**
 * Batch readiness summary (UI-5, after the 08-institute-dashboard mockup).
 * Shared by the institute-management and trainer batch readiness pages,
 * which receive the same summary shape from the backend. Shows only the
 * counts the API returns: no derived percentages beyond each level's share
 * of the students that have a level, and every segment is also labelled
 * with its name and count so meaning never depends on colour alone.
 */
export interface ReadinessSummaryData {
  totalStudents: number;
  studentsAssessed: number;
  insufficientData: number;
  averageReadinessScore: number | null;
  needsFoundation: number;
  developing: number;
  interviewReady: number;
  strong: number;
  excellent: number;
}

const LEVELS: Array<{ key: keyof ReadinessSummaryData; label: string }> = [
  { key: 'needsFoundation', label: 'Needs Foundation' },
  { key: 'developing', label: 'Developing' },
  { key: 'interviewReady', label: 'Interview Ready' },
  { key: 'strong', label: 'Strong' },
  { key: 'excellent', label: 'Excellent' },
];

const ReadinessSummary: React.FC<{ summary: ReadinessSummaryData }> = ({ summary }) => {
  const chart = useChartTheme();
  const levels = LEVELS.map((level, index) => ({
    ...level,
    count: summary[level.key] as number,
    color: chart.readiness[index],
  }));
  const leveled = levels.reduce((total, level) => total + level.count, 0);

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        <div className="card-flat p-4">
          <div className="text-xs font-medium text-mentor-text-muted">Students assessed</div>
          <div className="mt-1 text-2xl font-bold text-mentor-text">
            {summary.studentsAssessed}
            <span className="text-base font-semibold text-mentor-text-muted"> / {summary.totalStudents}</span>
          </div>
        </div>
        <div className="card-flat p-4">
          <div className="text-xs font-medium text-mentor-text-muted">Avg readiness</div>
          <div className="mt-1 text-2xl font-bold text-primary-600 dark:text-future-violet">
            {summary.averageReadinessScore !== null ? summary.averageReadinessScore.toFixed(0) : '—'}
          </div>
        </div>
        <div className="card-flat p-4">
          <div className="text-xs font-medium text-mentor-text-muted">Interview ready or above</div>
          <div className="mt-1 text-2xl font-bold text-mentor-text">{summary.interviewReady + summary.strong + summary.excellent}</div>
        </div>
        <div className="card-flat p-4">
          <div className="text-xs font-medium text-mentor-text-muted">Insufficient data</div>
          <div className="mt-1 text-2xl font-bold text-mentor-text">{summary.insufficientData}</div>
        </div>
      </div>

      <div className="card mb-6">
        <h2 className="section-title mb-3">Readiness distribution</h2>
        {leveled === 0 ? (
          <p className="text-sm text-mentor-text-secondary">
            No student in this batch has a readiness level yet. Levels appear once students complete enough scored interviews.
          </p>
        ) : (
          <>
            <div
              className="flex h-3.5 w-full overflow-hidden rounded-full bg-mentor-surface dark:bg-future-elevated"
              role="img"
              aria-label={levels.map((level) => `${level.label}: ${level.count}`).join(', ')}
            >
              {levels
                .filter((level) => level.count > 0)
                .map((level) => (
                  <div
                    key={level.key}
                    style={{ width: `${(level.count / leveled) * 100}%`, backgroundColor: level.color }}
                    title={`${level.label}: ${level.count}`}
                  />
                ))}
            </div>
            {/* QA-BL-250: five columns only where each has room (>=1280px); labels wrap inside their cell. */}
            <ul className="mt-4 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-x-4 gap-y-2">
              {levels.map((level) => (
                <li key={level.key} className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: level.color }} aria-hidden />
                  <span className="min-w-0 break-words text-mentor-text-secondary">{level.label}</span>
                  <span className="ml-auto font-semibold text-mentor-text sm:ml-1">{level.count}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
};

export default ReadinessSummary;
