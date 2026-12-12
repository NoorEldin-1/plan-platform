import { ProviderError } from '../types.js';
import type {
  ProviderIdentity,
  PublishOutcome,
  PublishRequest,
  TokenSet,
  ValidationResult,
} from '../types.js';
import { TargetSelectionError, baseValidation, result, str, type PublishCtx } from './common.js';
import { GoogleAdapter } from './google.js';

const ACCOUNTS = 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts';
const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1';
const V4 = 'https://mybusiness.googleapis.com/v4';
const SCOPE = 'https://www.googleapis.com/auth/business.manage';

/**
 * Google Business Profile local posts. One connection is the first location the Google account manages;
 * location selection is a follow-up. The API requires an approved Business Profile API project.
 */
export class GoogleBusinessAdapter extends GoogleAdapter {
  readonly id = 'google_business' as const;
  readonly defaultScopes = [SCOPE] as const;

  private async location(
    get: (url: string) => Promise<{ json: any }>, // eslint-disable-line @typescript-eslint/no-explicit-any
  ): Promise<{ name: string; title: string }> {
    const acc = await get(`${ACCOUNTS}`);
    if ((acc.json?.accounts?.length ?? 0) > 1)
      throw new TargetSelectionError('Business Profile account');
    const account = str(acc.json?.accounts?.[0]?.name);
    if (!account) throw new ProviderError('invalid', 'No Business Profile account was found');
    const loc = await get(`${INFO}/${account}/locations?readMask=name,title&pageSize=2`);
    if ((loc.json?.locations?.length ?? 0) > 1 || str(loc.json?.nextPageToken))
      throw new TargetSelectionError('Business Profile location');
    const l = loc.json?.locations?.[0];
    const name = str(l?.name);
    if (!name) throw new ProviderError('invalid', 'No Business Profile location was found');
    return { name: `${account}/${name}`, title: str(l.title) ?? name };
  }

  async exchangeCode(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<{ tokens: TokenSet; identity: ProviderIdentity }> {
    const tokens = await this.googleExchange(input);
    const loc = await this.location((u) =>
      this.api(u, { headers: this.bearer(tokens.accessToken) }),
    );
    return {
      tokens,
      identity: { providerAccountId: loc.name, displayName: loc.title, accountType: 'location' },
    };
  }

  validate(accountType: string, scopes: readonly string[], req: PublishRequest): ValidationResult {
    const issues = baseValidation(scopes, SCOPE, req, {
      maxText: 1500,
      maxMedia: 1,
      kinds: ['image'],
    });
    if (accountType !== 'location')
      issues.push({ code: 'account_type_unsupported', message: 'Unsupported account type' });
    if (req.text.trim().length === 0)
      issues.push({ code: 'text_required', message: 'A local post needs text' });
    return result(issues);
  }

  publish(accessToken: string, req: PublishRequest): Promise<PublishOutcome> {
    return this.publishRun(async (ctx: PublishCtx) => {
      const loc = await this.location((u) => ctx.step(u, { headers: this.bearer(accessToken) }));
      const m = req.media[0];
      const r = await ctx.final(
        `${V4}/${loc.name}/localPosts`,
        this.json(accessToken, {
          languageCode: this.opts.extra?.languageCode ?? 'en',
          summary: req.text,
          topicType: 'STANDARD',
          ...(m ? { media: [{ mediaFormat: 'PHOTO', sourceUrl: m.url }] } : {}),
        }),
      );
      const id = str(r.json?.name);
      if (!id) throw new Error('no post name');
      return {
        status: 'published',
        providerPostId: id,
        ...(str(r.json?.searchUrl) ? { url: r.json.searchUrl } : {}),
      };
    });
  }
}
