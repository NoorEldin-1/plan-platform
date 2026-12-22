'use client';

import { createContext, useContext } from 'react';

/** Native drag-and-drop payload of a backlog row dropped on a stage. */
export const TASK_DRAG_TYPE = 'application/x-plan-task';

export interface WorkStageContext {
  /** The stage picked in the rail: new tasks join it. Null when every task is shown. */
  stage: string | null;
  /** Moves a task to a stage (null: to no stage). Absent when the project has no procedure or is read-only. */
  assign: ((task: { id: string; version: number }, stage: string | null) => Promise<void>) | null;
}

const Ctx = createContext<WorkStageContext>({ stage: null, assign: null });
export const WorkStageProvider = Ctx.Provider;
export const useWorkStage = (): WorkStageContext => useContext(Ctx);
