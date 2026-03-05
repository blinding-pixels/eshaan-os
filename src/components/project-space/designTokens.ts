export type PriorityLevel = 'high' | 'medium' | 'low';

export const PRIORITY_COLORS: Record<PriorityLevel, string> = {
  high: 'rgb(220 80 100)',
  medium: 'rgb(245 168 80)',
  low: 'rgb(130 190 160)',
};

export const PRIORITY_TINT_COLORS: Record<PriorityLevel, string> = {
  high: 'rgb(220 80 100 / 0.15)',
  medium: 'rgb(245 168 80 / 0.15)',
  low: 'rgb(130 190 160 / 0.15)',
};

export const PRIORITY_DOT_COLORS: Record<PriorityLevel, string> = PRIORITY_COLORS;

// Priority colors are reserved for priority semantics only.
export const COLLABORATOR_TONES = [
  'bg-sky-400',
  'bg-emerald-300',
  'bg-orange-300',
  'bg-violet-300',
  'bg-amber-300',
  'bg-slate-400',
] as const;

export const CATEGORY_TONES: Record<string, string> = {
  youtube: 'bg-sky-400/20 border-sky-400 text-sky-300',
  writing: 'bg-emerald-300/20 border-emerald-300 text-emerald-200',
  design: 'bg-violet-300/20 border-violet-300 text-violet-200',
  marketing: 'bg-amber-300/20 border-amber-300 text-amber-200',
};
