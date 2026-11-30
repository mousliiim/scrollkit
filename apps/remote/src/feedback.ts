/** Transient UI feedback and requests awaiting confirmation from the desktop player. */
import type { PostAction } from '@scrollkit/protocol';
import { create } from 'zustand';

export interface PendingDiscovery {
  id: string;
  command: 'search' | 'shuffle';
  topic?: string | undefined;
  started: number;
}

export interface PendingPost {
  id?: string;
  postId: string;
  kind: PostAction;
  started: number;
}

interface FeedbackState {
  notice: string;
  playbackFeedback: string;
  commentsFeedback: string;
  postFeedback: string;
  discovery: PendingDiscovery | undefined;
  discoverySending: boolean;
  posts: Map<string, PendingPost>;
  set(values: Partial<Omit<FeedbackState, 'set'>>): void;
}

export const useFeedback = create<FeedbackState>(set => ({
  notice: '',
  playbackFeedback: '',
  commentsFeedback: '',
  postFeedback: '',
  discovery: undefined,
  discoverySending: false,
  posts: new Map(),
  set: values => set(values),
}));
