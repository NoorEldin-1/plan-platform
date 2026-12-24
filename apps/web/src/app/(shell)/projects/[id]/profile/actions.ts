'use server';

import { toActionResult, type ActionResult } from '../../../../../lib/api/org';
import type {
  CredentialInput,
  EnvironmentCredential,
  EnvironmentInput,
  ProfileItem,
  ProfileItemInput,
  ProjectEnvironment,
} from '../../../../../lib/api/procedures';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';

/** Project profile commands. They run with the session's token; the API authorizes and audits. */
export async function createEnvironmentAction(
  projectId: string,
  body: EnvironmentInput,
): Promise<ActionResult<ProjectEnvironment>> {
  return toActionResult(async () => (await getProceduresApi()).createEnvironment(projectId, body));
}

export async function updateEnvironmentAction(
  projectId: string,
  envId: string,
  body: EnvironmentInput,
): Promise<ActionResult<ProjectEnvironment>> {
  return toActionResult(async () =>
    (await getProceduresApi()).updateEnvironment(projectId, envId, body),
  );
}

/** Adds an item to a profile section, or changes one that was added by hand. */
export async function saveProfileItemAction(
  projectId: string,
  itemId: string | null,
  body: ProfileItemInput,
): Promise<ActionResult<ProfileItem>> {
  return toActionResult(async () => {
    const api = await getProceduresApi();
    return itemId
      ? api.updateProfileItem(projectId, itemId, body)
      : api.createProfileItem(projectId, body);
  });
}

export async function deleteProfileItemAction(
  projectId: string,
  itemId: string,
): Promise<ActionResult<null>> {
  return toActionResult(async () => {
    await (await getProceduresApi()).deleteProfileItem(projectId, itemId);
    return null;
  });
}

export async function deleteEnvironmentAction(
  projectId: string,
  envId: string,
): Promise<ActionResult<null>> {
  return toActionResult(async () => {
    await (await getProceduresApi()).deleteEnvironment(projectId, envId);
    return null;
  });
}

export async function createCredentialAction(
  projectId: string,
  envId: string,
  body: CredentialInput,
): Promise<ActionResult<EnvironmentCredential>> {
  return toActionResult(async () =>
    (await getProceduresApi()).createCredential(projectId, envId, body),
  );
}

export async function deleteCredentialAction(
  projectId: string,
  envId: string,
  credId: string,
): Promise<ActionResult<null>> {
  return toActionResult(async () => {
    await (await getProceduresApi()).deleteCredential(projectId, envId, credId);
    return null;
  });
}

/** The one action that returns a secret: it is shown briefly in the browser and never stored. */
export async function revealCredentialAction(
  projectId: string,
  envId: string,
  credId: string,
): Promise<ActionResult<{ secret: string }>> {
  return toActionResult(async () =>
    (await getProceduresApi()).revealCredential(projectId, envId, credId),
  );
}
