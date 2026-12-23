const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Every chat call the browser may make, nothing else of the API is reachable through `/rt/chat`. */
const ALLOWED: readonly [method: string, path: RegExp][] = [
  ['GET', /^channels(\/browse)?$/],
  ['GET', /^(people|presence|search|tasks)$/],
  ['POST', /^(channels|conversations)$/],
  ['GET', new RegExp(`^channels/${ID}(/(messages|members|changes|pins|files))?$`, 'i')],
  ['PATCH', new RegExp(`^channels/${ID}$`, 'i')],
  [
    'POST',
    new RegExp(
      `^channels/${ID}/(messages|members|read|join|leave|mute|project-updates|summary)$`,
      'i',
    ),
  ],
  ['DELETE', new RegExp(`^channels/${ID}/members/${ID}$`, 'i')],
  ['GET', new RegExp(`^messages/${ID}(/(replies|history))?$`, 'i')],
  ['POST', new RegExp(`^messages/${ID}/(reactions|pin|tasks)$`, 'i')],
  ['PATCH', new RegExp(`^messages/${ID}$`, 'i')],
  ['DELETE', new RegExp(`^messages/${ID}$`, 'i')],
];

export function isChatCall(method: string, path: string): boolean {
  return ALLOWED.some(([m, re]) => m === method && re.test(path));
}
