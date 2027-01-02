export { ProjectsModule } from './projects.module.js';
export { ProjectsService } from './projects.service.js';
export {
  canLeadProject,
  canReadProject,
  capabilitiesFor,
  projectResource,
} from './projects.access.js';
export { PROJECT_ERROR } from './projects.errors.js';
export type { ProjectDto, ProjectDetailDto } from './projects.dto.js';
export { ProjectCloseHooks, isProjectDeleted } from './project-close.hooks.js';
export { ProjectCreateHooks, type CreatedProject } from './project-create.hooks.js';
