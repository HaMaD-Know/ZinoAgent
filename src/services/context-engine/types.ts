import type { ChatMessage } from '@/types';

export interface Batch {
  id: string;
  chatId: string;
  messageIds: string[];
  firstSeq: number;
  lastSeq: number;
  tokenCount: number;
}

export interface Summary {
  id: string;
  chatId: string;
  batchId: string | null;
  level: number;
  parentSummaryIds: string[];
  originalMessageIds: string[];
  content: string;
  tokenCount: number;
  verified: boolean;
  verificationNotes: string | null;
  supersededBy: string | null;
  createdAt: number;
}

export interface MemoryRecord {
  id: string;
  scope: 'global' | 'chat';
  chatId: string | null;
  kind: 'instruction' | 'preference' | 'fact' | 'decision' | 'project';
  content: string;
  pinned: boolean;
  sourceMessageIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ContextBreakdown {
  capacity: number;
  reservedOutput: number;
  system: number;
  tools: number;
  memory: number;
  summaries: number;
  retrieved: number;
  recent: number;
  toolResults: number;
  total: number;
  exact: boolean;
  compactionThreshold: number;
  summaryCount: number;
  retrievedBatchIds: string[];
  /** Messages represented by summaries (originals preserved in the DB). */
  summarizedMessageCount: number;
  /** Uncompacted total if every original message were sent verbatim. */
  fullHistoryTokens: number;
}

export interface AssembledContext {
  system: string;
  messages: ChatMessage[];
  breakdown: ContextBreakdown;
  needsCompaction: boolean;
}
