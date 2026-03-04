export type PriorityLevel = 'high' | 'medium' | 'low';

export const PRIORITY_COLORS: Record<PriorityLevel, string> = {
  high: 'text-rose-300 border-rose-300 bg-rose-300/15',
  medium: 'text-pink-300 border-pink-300 bg-pink-300/15',
  low: 'text-pink-200 border-pink-200 bg-pink-200/15',
};

export const PRIORITY_DOT_COLORS: Record<PriorityLevel, string> = {
  high: 'bg-rose-300',
  medium: 'bg-pink-300',
  low: 'bg-pink-200',
};

// Priority pink range is reserved for priority semantics only.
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
