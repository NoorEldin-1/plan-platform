import type { NewStage, StageSuggestion } from '../../lib/api/procedures';

/** A stage in the drawer: a suggestion the person may change, or one they are writing. */
export interface DraftStage extends StageSuggestion {
  id: string;
  picked: boolean;
  own: boolean;
}

type Locale = 'en' | 'ar';

export const nameOf = (s: Pick<DraftStage, 'name' | 'nameAr'>, locale: Locale): string =>
  locale === 'ar' ? s.nameAr : s.name;

/** Renames in the language on screen; a stage the person writes uses the same name in both. */
export function rename(s: DraftStage, value: string, locale: Locale): Partial<DraftStage> {
  if (s.own) return { name: value, nameAr: value };
  return locale === 'ar' ? { nameAr: value } : { name: value };
}

export function blankStage(afterCode: string, id: string): DraftStage {
  return {
    id,
    picked: true,
    own: true,
    name: '',
    nameAr: '',
    afterCode,
    ownerRole: 'project_owner',
    criteria: [],
    outputs: [],
    tasks: [],
    reason: '',
  };
}

/** What is sent to the API: trimmed, without the drawer's own fields. A written stage gets one closing check. */
export function readyToAdd(s: DraftStage): NewStage {
  const name = s.name.trim() || s.nameAr.trim();
  const nameAr = s.nameAr.trim() || name;
  return {
    name,
    nameAr,
    afterCode: s.afterCode,
    ownerRole: s.ownerRole,
    criteria: s.criteria.length
      ? s.criteria
      : [{ text: 'The work of this stage is finished', textAr: 'اكتمل عمل هذه المرحلة' }],
    outputs: s.outputs,
    tasks: s.tasks
      .map((x) => x.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 10),
  };
}
