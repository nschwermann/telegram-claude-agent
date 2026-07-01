import type { DB } from '../index.js';
import { ChatSessionsRepo } from './chatSessions.js';
import { CheckpointRepo } from './checkpoint.js';
import { DocumentsRepo } from './documents.js';
import { MessagesRepo } from './messages.js';
import { NotesWrittenRepo } from './notesWritten.js';
import { PostsRepo } from './posts.js';
import { ReviewItemsRepo } from './reviewItems.js';

export interface Repos {
  checkpoint: CheckpointRepo;
  messages: MessagesRepo;
  documents: DocumentsRepo;
  posts: PostsRepo;
  notesWritten: NotesWrittenRepo;
  reviewItems: ReviewItemsRepo;
  chatSessions: ChatSessionsRepo;
}

export function makeRepos(db: DB): Repos {
  return {
    checkpoint: new CheckpointRepo(db),
    messages: new MessagesRepo(db),
    documents: new DocumentsRepo(db),
    posts: new PostsRepo(db),
    notesWritten: new NotesWrittenRepo(db),
    reviewItems: new ReviewItemsRepo(db),
    chatSessions: new ChatSessionsRepo(db),
  };
}

export {
  ChatSessionsRepo,
  CheckpointRepo,
  DocumentsRepo,
  MessagesRepo,
  NotesWrittenRepo,
  PostsRepo,
  ReviewItemsRepo,
};
