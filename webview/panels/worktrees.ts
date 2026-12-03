import { renderWorktreesPanel } from '../render/git';
import { simplePanel } from './mount';

export const panel = simplePanel('worktrees', 'Worktrees', renderWorktreesPanel);
