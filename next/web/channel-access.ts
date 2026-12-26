import type { Channel } from '../shared/contracts.ts';
import { createContext } from 'react';

export const ChannelAccess = createContext({ member: false, demo: false, added: (_channel:Channel) => {} });
