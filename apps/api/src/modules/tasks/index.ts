export { TasksModule } from './tasks.module.js';
export { TasksService, type LoadedTask } from './tasks.service.js';
export { taskCapabilities, taskResource, type TaskCapabilities } from './tasks.access.js';
export {
  projectTaskProgress,
  projectsTaskProgress,
  type ProjectProgress,
} from './tasks.progress.js';
export { TASK_ERROR } from './tasks.errors.js';
export type { TaskDto, TaskDetailDto, PersonDto } from './tasks.dto.js';
export { RequireTaskScope } from './tasks.guard.js';
