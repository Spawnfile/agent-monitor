// Every dock panel, in the order Customize view lists them.
import type { ViewPrefs } from '../../src/shared/types';
import type { PanelDef } from './types';
import { panel as glance } from './glance';
import { panel as graph } from './graph';
import { panel as agents } from './agents';
import { panel as inspector } from './inspector';
import { panel as activity } from './activity';
import { panel as worktrees } from './worktrees';
import { panel as commits } from './commits';
import { panel as sessionInfo } from './sessionInfo';
import { panel as board } from './board';

export type SectionKey = keyof ViewPrefs['sections'];

export const PANELS: PanelDef[] = [glance, graph, agents, inspector, activity, worktrees, commits, sessionInfo, board];
export const PANEL_BY_ID = new Map(PANELS.map((p) => [p.id, p]));
