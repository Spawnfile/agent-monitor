import { renderSessionInfo } from '../render/agents';
import { simplePanel } from './mount';

export const panel = simplePanel('sessionInfo', 'Session info', renderSessionInfo);
