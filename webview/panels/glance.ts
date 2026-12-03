import { renderGlance } from '../render/glance';
import { simplePanel } from './mount';

export const panel = simplePanel('glance', 'At a glance', renderGlance, { activity: true });
