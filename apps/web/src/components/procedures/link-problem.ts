import type { OutputLink } from '../../lib/api/procedures';

/** Why an output link cannot be saved yet (a `procedures.tab` key), or null when it may be sent. */
export function linkProblem(
  kind: OutputLink['linkKind'],
  value: string,
): 'linkEmpty' | 'linkHttps' | null {
  if (!value) return 'linkEmpty';
  if (kind === 'url' && !/^https:\/\/\S+$/i.test(value)) return 'linkHttps';
  return null;
}
