import { h } from '../render/dom';
import { emptyNote } from '../render/ctx';
import { renderBoardGrid } from '../render/board';
import { simplePanel } from './mount';

export const panel = simplePanel('board', 'Sessions', (ctx) => ctx.board && ctx.board.panes.length
  ? h('div', { class: 'board board-in-dock', 'data-scroll': 'board-panel' }, renderBoardGrid(ctx.board, ctx.prefs, ctx.post))
  : h('div', { class: 'state-pad' }, emptyNote('One session tracked', 'Track another session to see them side by side here.')));
