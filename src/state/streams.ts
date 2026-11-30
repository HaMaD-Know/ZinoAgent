import { create } from 'zustand';

export interface LiveTurn {
  chatId: string;
  messageId: string | null;
  text: string;
  reasoning: string;
  status: string;
  toolActivity: string | null;
  startedAt: number;
}

interface StreamState {
  live: Record<string, LiveTurn>;
  controllers: Record<string, AbortController>;
}

export const useStreams = create<StreamState>(() => ({ live: {}, controllers: {} }));

export const streams = {
  begin(chatId: string, ctl: AbortController) {
    useStreams.setState((s) => ({
      live: { ...s.live, [chatId]: { chatId, messageId: null, text: '', reasoning: '', status: 'Thinking…', toolActivity: null, startedAt: Date.now() } },
      controllers: { ...s.controllers, [chatId]: ctl },
    }));
  },
  patch(chatId: string, p: Partial<LiveTurn>) {
    useStreams.setState((s) => (s.live[chatId] ? { live: { ...s.live, [chatId]: { ...s.live[chatId], ...p } } } : s));
  },
  append(chatId: string, field: 'text' | 'reasoning', t: string) {
    useStreams.setState((s) => (s.live[chatId] ? { live: { ...s.live, [chatId]: { ...s.live[chatId], [field]: s.live[chatId][field] + t } } } : s));
  },
  end(chatId: string) {
    useStreams.setState((s) => {
      const live = { ...s.live };
      const controllers = { ...s.controllers };
      delete live[chatId];
      delete controllers[chatId];
      return { live, controllers };
    });
  },
  isActive: (chatId: string) => !!useStreams.getState().live[chatId],
  cancel(chatId: string) {
    useStreams.getState().controllers[chatId]?.abort();
  },
};
