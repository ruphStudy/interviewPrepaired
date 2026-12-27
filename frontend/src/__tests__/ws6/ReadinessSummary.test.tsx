import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import ReadinessSummary, { type ReadinessSummaryData } from '../../components/ReadinessSummary';
import { useSettingsStore } from '../../store';

const SUMMARY: ReadinessSummaryData = {
  totalStudents: 10,
  studentsAssessed: 7,
  insufficientData: 3,
  averageReadinessScore: 63.6,
  needsFoundation: 1,
  developing: 2,
  interviewReady: 2,
  strong: 1,
  excellent: 1,
};

const tile = (label: string) => (screen.getByText(label).nextElementSibling as HTMLElement).textContent;

afterEach(() => {
  act(() => useSettingsStore.setState({ theme: 'light' }));
});

describe('ReadinessSummary (M07 readiness tiles and distribution)', () => {
  it('[TC-FE-INST-137] shows the four tiles computed only from the summary: assessed/total, rounded average, ready-or-above and insufficient data', () => {
    render(<ReadinessSummary summary={SUMMARY} />);
    expect(tile('Students assessed')).toBe('7 / 10');
    expect(tile('Avg readiness')).toBe('64');
    expect(tile('Interview ready or above')).toBe('4');
    expect(tile('Insufficient data')).toBe('3');
  });

  it('[TC-FE-INST-138] the distribution bar is labelled with every level and count, and segment widths are each level share of levelled students', () => {
    render(<ReadinessSummary summary={{ ...SUMMARY, strong: 0 }} />);
    const bar = screen.getByRole('img');
    expect(bar).toHaveAccessibleName('Needs Foundation: 1, Developing: 2, Interview Ready: 2, Strong: 0, Excellent: 1');
    const segments = Array.from(bar.children) as HTMLElement[];
    expect(segments.map((s) => s.title)).toEqual(['Needs Foundation: 1', 'Developing: 2', 'Interview Ready: 2', 'Excellent: 1']);
    expect(segments.map((s) => s.style.width)).toEqual(['16.666666666666664%', '33.33333333333333%', '33.33333333333333%', '16.666666666666664%']);
    const legend = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(legend).toEqual(['Needs Foundation1', 'Developing2', 'Interview Ready2', 'Strong0', 'Excellent1']);
  });

  it('[TC-FE-INST-139] with no levelled student it explains that levels appear later and shows a dash for a missing average', () => {
    render(
      <ReadinessSummary
        summary={{ ...SUMMARY, studentsAssessed: 0, averageReadinessScore: null, needsFoundation: 0, developing: 0, interviewReady: 0, strong: 0, excellent: 0, insufficientData: 10 }}
      />
    );
    expect(screen.getByText(/No student in this batch has a readiness level yet/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(tile('Avg readiness')).toBe('—');
    expect(tile('Students assessed')).toBe('0 / 10');
    expect(tile('Interview ready or above')).toBe('0');
  });

  it('[TC-FE-INST-140] segment colours follow the light and dark chart palettes (ordinal, lowest level first)', () => {
    render(<ReadinessSummary summary={SUMMARY} />);
    const first = () => (screen.getByRole('img').children[0] as HTMLElement).style.backgroundColor;
    expect(first()).toBe('rgb(194, 65, 12)');
    act(() => useSettingsStore.setState({ theme: 'dark' }));
    expect(first()).toBe('rgb(240, 138, 93)');
  });
});
